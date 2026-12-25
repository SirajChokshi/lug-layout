import type { LibraryPartList } from "@brr/catalog";
import type { LibraryQuery, QueryTerm } from "./library-query.ts";
import type { CatalogColorView } from "./placeable-catalog.ts";
import {
  normalizedSearchText,
  phraseScore,
  scoredQuality,
  searchWords,
  spaced,
  weaker,
  withSpellings,
  withSpellingsAndStems,
  type MatchQuality,
  type MatchScores,
} from "./search-text.ts";
import { namedAndFiledScores, WordIndex } from "./word-index.ts";

export interface LibraryPartView {
  readonly id: string;
  readonly title: string;
  readonly category: string;
  readonly group: string | null;
  readonly uses: number;
  readonly rebrickable: string;
  readonly colors: ReadonlyArray<CatalogColorView>;
  readonly unplaceable?: true;
}

export interface LibraryPartShelf {
  readonly group: string | null;
  readonly parts: ReadonlyArray<LibraryPartView>;
}

export interface LibraryPartHit {
  readonly part: LibraryPartView;
  readonly colors: ReadonlyArray<CatalogColorView>;
  readonly quality: MatchQuality;
}

export interface LibraryPartMatches {
  readonly hits: ReadonlyArray<LibraryPartHit>;
  readonly total: number;
}

interface Ranked {
  readonly part: number;
  readonly score: number;
  readonly quality: MatchQuality;
  readonly colors: ReadonlyArray<CatalogColorView>;
}

interface ColorText {
  readonly words: string;
  readonly phrase: string;
}

type ColorWordMatch = "start" | "whole";

interface TermMatches {
  readonly scores: Uint16Array;
  readonly namedColors: ReadonlySet<number>;
  readonly wholeColors: ReadonlySet<number>;
}

const LONGER_NUMBER = 1;
const NUMBER: MatchScores = { exact: 12, prefix: 6, longerNumber: LONGER_NUMBER };
const TITLE_WORD: MatchScores = { exact: 10, prefix: 4, longerNumber: LONGER_NUMBER };
const TAG: MatchScores = { exact: 8, prefix: 2, longerNumber: LONGER_NUMBER };
const PRODUCED_COLOR: Pick<MatchScores, "exact" | "prefix"> = {
  exact: TITLE_WORD.exact,
  prefix: TITLE_WORD.prefix,
};
const NAMED_AND_FILED = 3;
const LEAD_WORD = 1;
const LATTICE_SIZE = /^(\d+)x(\d+)$/u;
const SPACE = " ";
const PHRASE_BREAK = "|";
const CATALOG_NUMBER_KEYWORD = /^(?:bricklink|rebrickable)\s+(\S+)$/iu;
const SHELF_LOCALE = "en";
const PARTS_PER_PAUSE = 64;
const NO_COLORS: ReadonlyArray<CatalogColorView> = [];

function keywordNumber(keyword: string): string | null {
  return CATALOG_NUMBER_KEYWORD.exec(keyword.trim())?.[1] ?? null;
}

function termLength(term: QueryTerm): number {
  return term.kind === "phrase" ? Math.max(term.words.length, 1) : 1;
}

function byUses(a: LibraryPartView, b: LibraryPartView): number {
  return (
    Number(a.unplaceable === true) - Number(b.unplaceable === true) ||
    b.uses - a.uses ||
    a.title.localeCompare(b.title, SHELF_LOCALE)
  );
}

function byShelfName(a: LibraryPartShelf, b: LibraryPartShelf): number {
  if (a.group === null || b.group === null)
    return Number(a.group === null) - Number(b.group === null);
  return a.group.localeCompare(b.group, SHELF_LOCALE);
}

function withSwappedSizes(words: ReadonlyArray<string>): ReadonlyArray<string> {
  const swapped: string[] = [];
  for (const word of words) {
    swapped.push(word);
    const size = LATTICE_SIZE.exec(word);
    if (size && size[1] !== size[2]) swapped.push(`${size[2]}x${size[1]}`);
  }
  return swapped;
}

class LibraryPartRows {
  readonly parts: LibraryPartView[] = [];
  readonly titleWordIndex = new WordIndex();
  readonly tagWordIndex = new WordIndex();
  readonly numberIndex = new WordIndex();
  readonly titlePhrase: string[] = [];
  readonly tagPhrase: string[] = [];
  readonly leadWord: string[] = [];
  readonly titleWords: Uint16Array;
  readonly colorText = new Map<number, ColorText>();
  readonly byId = new Map<string, number>();
  private readonly colorViews = new Map<number, CatalogColorView>();
  private readonly unplaceable: ReadonlySet<string>;
  private colorAt = 0;

  static filled(list: LibraryPartList): LibraryPartRows {
    const rows = new LibraryPartRows(list);
    for (let i = 0; i < rows.count; i++) rows.addNext();
    return rows;
  }

  constructor(private readonly list: LibraryPartList) {
    for (const color of list.colors) {
      this.colorViews.set(color.code, { code: color.code, name: color.name, rgb: color.rgb });
      const words = searchWords(color.name);
      this.colorText.set(color.code, {
        words: spaced(withSpellings(words)),
        phrase: spaced(words),
      });
    }
    this.titleWords = new Uint16Array(this.count);
    this.unplaceable = new Set(list.file.unplaceable ?? []);
  }

  get count(): number {
    return this.list.file.parts.id.length;
  }

  addNext(): void {
    const { file } = this.list;
    const { id, title, category, keywords, rebrickable, group, uses, colorCount } = file.parts;
    const i = this.parts.length;
    const count = colorCount[i] ?? 0;
    const produced: CatalogColorView[] = [];
    for (let at = this.colorAt; at < this.colorAt + count; at++) {
      const view = this.colorViews.get(file.parts.colors[at] ?? -1);
      if (view !== undefined) produced.push(view);
    }
    this.colorAt += count;
    const groupIndex = group[i];
    const part: LibraryPartView = {
      id: id[i] ?? "",
      title: (title[i] ?? "").replace(/\s+/gu, SPACE).trim(),
      category: file.categories[category[i] ?? 0] ?? "",
      group:
        groupIndex === null || groupIndex === undefined ? null : (file.groups[groupIndex] ?? null),
      uses: uses[i] ?? 0,
      rebrickable: rebrickable[i] ?? "",
      colors: produced,
      ...(this.unplaceable.has(id[i] ?? "") ? { unplaceable: true as const } : {}),
    };
    const ownTitle = searchWords(part.title);
    const ownKeywords = keywords[i] ?? [];
    const keywordNumbers = ownKeywords.flatMap((keyword) => keywordNumber(keyword) ?? []);
    const tags = [
      searchWords(part.category),
      searchWords(part.group ?? ""),
      ...ownKeywords.filter((keyword) => keywordNumber(keyword) === null).map(searchWords),
    ];
    this.parts.push(part);
    this.titleWordIndex.add(i, withSpellingsAndStems(withSwappedSizes(ownTitle)));
    this.tagWordIndex.add(i, withSpellingsAndStems(withSwappedSizes(tags.flat())));
    this.titlePhrase.push(spaced(ownTitle));
    this.tagPhrase.push(tags.map(spaced).join(PHRASE_BREAK));
    this.numberIndex.add(
      i,
      [part.id, part.rebrickable, ...keywordNumbers].flatMap((number) =>
        normalizedSearchText(number).split(SPACE),
      ),
    );
    this.leadWord.push(ownTitle[0] ?? "");
    this.titleWords[i] = ownTitle.length;
    this.byId.set(part.id, i);
  }
}

export class LibraryPartIndex {
  private readonly parts: ReadonlyArray<LibraryPartView>;
  private readonly titleWordIndex: WordIndex;
  private readonly tagWordIndex: WordIndex;
  private readonly numberIndex: WordIndex;
  private readonly termMatches = new WeakMap<QueryTerm, TermMatches>();
  private readonly titlePhrase: ReadonlyArray<string>;
  private readonly tagPhrase: ReadonlyArray<string>;
  private readonly leadWord: ReadonlyArray<string>;
  private readonly titleWords: Uint16Array;
  private readonly colorText: ReadonlyMap<number, ColorText>;
  private readonly byId: ReadonlyMap<string, number>;
  private shelved: ReadonlyArray<LibraryPartShelf> | null = null;

  static async inSlices(
    list: LibraryPartList,
    pause: () => Promise<void>,
  ): Promise<LibraryPartIndex> {
    const rows = new LibraryPartRows(list);
    for (let i = 0; i < rows.count; i++) {
      rows.addNext();
      if ((i + 1) % PARTS_PER_PAUSE === 0) await pause();
    }
    return new LibraryPartIndex(rows);
  }

  constructor(source: LibraryPartList | LibraryPartRows) {
    const rows = source instanceof LibraryPartRows ? source : LibraryPartRows.filled(source);
    this.parts = rows.parts;
    this.titleWordIndex = rows.titleWordIndex;
    this.tagWordIndex = rows.tagWordIndex;
    this.numberIndex = rows.numberIndex;
    this.titlePhrase = rows.titlePhrase;
    this.tagPhrase = rows.tagPhrase;
    this.leadWord = rows.leadWord;
    this.titleWords = rows.titleWords;
    this.colorText = rows.colorText;
    this.byId = rows.byId;
  }

  get size(): number {
    return this.parts.length;
  }

  part(id: string): LibraryPartView | undefined {
    const index = this.byId.get(id);
    return index === undefined ? undefined : this.parts[index];
  }

  shelves(): ReadonlyArray<LibraryPartShelf> {
    this.shelved ??= this.grouped();
    return this.shelved;
  }

  private grouped(): ReadonlyArray<LibraryPartShelf> {
    const grouped = new Map<string | null, LibraryPartView[]>();
    for (const part of this.parts) {
      const shelf = grouped.get(part.group);
      if (shelf) shelf.push(part);
      else grouped.set(part.group, [part]);
    }
    return [...grouped]
      .map(([group, parts]) => ({ group, parts: parts.toSorted(byUses) }))
      .toSorted(byShelfName);
  }

  search(query: LibraryQuery, limit: number, excluded: ReadonlySet<string>): LibraryPartMatches {
    if (!query.includesAnything) return { hits: [], total: 0 };
    const ranked: Ranked[] = [];
    for (let i = 0; i < this.parts.length; i++) {
      const part = this.parts[i];
      if (part === undefined || excluded.has(part.id)) continue;
      const match = this.match(i, part, query.terms);
      if (match !== null) ranked.push(match);
    }
    const unplaceable = ({ part }: Ranked): number =>
      Number(this.parts[part]?.unplaceable === true);
    ranked.sort(
      (a, b) =>
        unplaceable(a) - unplaceable(b) ||
        b.score - a.score ||
        (this.parts[b.part]?.uses ?? 0) - (this.parts[a.part]?.uses ?? 0) ||
        (this.titleWords[a.part] ?? 0) - (this.titleWords[b.part] ?? 0) ||
        a.part - b.part,
    );
    return {
      hits: ranked.slice(0, limit).flatMap(({ part, colors, quality }) => {
        const view = this.parts[part];
        return view ? [{ part: view, colors, quality }] : [];
      }),
      total: ranked.length,
    };
  }

  private ownScores(term: QueryTerm): Uint16Array {
    const own = new Uint16Array(this.parts.length);
    switch (term.kind) {
      case "word": {
        const tags = new Uint16Array(this.parts.length);
        this.numberIndex.raiseScores(term.word, NUMBER, own);
        this.titleWordIndex.raiseScores(term.word, TITLE_WORD, own);
        this.tagWordIndex.raiseScores(term.word, TAG, tags);
        return namedAndFiledScores(own, tags, TAG.exact, NAMED_AND_FILED);
      }
      case "number":
        this.numberIndex.raiseScores(term.number, NUMBER, own);
        return own;
      case "phrase":
        return own.map((_, index) =>
          Math.max(
            phraseScore(this.titlePhrase[index] ?? "", term.words, TITLE_WORD),
            phraseScore(this.tagPhrase[index] ?? "", term.words, TAG),
          ),
        );
      default: {
        const unhandled: never = term;
        throw new Error(`unhandled query term ${String(unhandled)}`);
      }
    }
  }

  private colorsNamed(term: QueryTerm, match: ColorWordMatch): ReadonlySet<number> {
    return new Set(
      [...this.colorText].filter(([, text]) => this.names(text, term, match)).map(([code]) => code),
    );
  }

  private names(text: ColorText, term: QueryTerm, match: ColorWordMatch): boolean {
    const end = match === "whole" ? SPACE : "";
    switch (term.kind) {
      case "word":
        return text.words.includes(`${SPACE}${term.word}${end}`);
      case "phrase":
        return text.phrase.includes(`${SPACE}${term.words.join(SPACE)}${end}`);
      case "number":
        return false;
      default: {
        const unhandled: never = term;
        throw new Error(`unhandled query term ${String(unhandled)}`);
      }
    }
  }

  private matchesOf(term: QueryTerm): TermMatches {
    const known = this.termMatches.get(term);
    if (known !== undefined) return known;
    const named = this.colorsNamed(term, "start");
    const matches: TermMatches = {
      scores: this.ownScores(term),
      namedColors: named,
      wholeColors: named.size === 0 ? named : this.colorsNamed(term, "whole"),
    };
    this.termMatches.set(term, matches);
    return matches;
  }

  private match(
    index: number,
    part: LibraryPartView,
    terms: ReadonlyArray<QueryTerm>,
  ): Ranked | null {
    let score = 0;
    let ownMatches = 0;
    let quality: MatchQuality = "exact";
    let colors = part.colors;
    for (const term of terms) {
      const { scores, namedColors, wholeColors } = this.matchesOf(term);
      const own = scores[index] ?? 0;
      const named =
        namedColors.size === 0 ? NO_COLORS : colors.filter((color) => namedColors.has(color.code));
      const namedWhole = named.some((color) => wholeColors.has(color.code));
      if (term.negated) {
        if (own > 0) return null;
        if (named.length > 0) colors = colors.filter((color) => !named.includes(color));
      } else if (namedWhole) {
        colors = named;
        score += Math.max(own, PRODUCED_COLOR.exact);
        if (own > 0) ownMatches++;
      } else if (own > 0) {
        if (named.length > 0) colors = named;
        const lead = term.kind === "word" && this.leadWord[index] === term.word;
        score += own + (lead ? LEAD_WORD : 0);
        quality = weaker(quality, scoredQuality(own / termLength(term), TAG.exact, TAG.prefix));
        ownMatches++;
      } else if (named.length > 0) {
        colors = named;
        score += PRODUCED_COLOR.prefix;
        quality = weaker(quality, "prefix");
      } else {
        return null;
      }
      if (colors.length === 0) return null;
    }
    return ownMatches === 0 ? null : { part: index, score, quality, colors };
  }
}
