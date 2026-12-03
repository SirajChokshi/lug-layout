import type { LibraryPartList } from "@brr/catalog";
import type { LibraryQuery, QueryTerm } from "./library-query.ts";
import type { CatalogColorView } from "./placeable-catalog.ts";
import {
  normalizedSearchText,
  phraseScore,
  scoredQuality,
  searchWords,
  spaced,
  textScore,
  weaker,
  withSpellings,
  withStems,
  type MatchQuality,
  type MatchScores,
} from "./search-text.ts";

export interface LibraryPartView {
  readonly id: string;
  readonly title: string;
  readonly category: string;
  readonly group: string | null;
  readonly uses: number;
  readonly rebrickable: string;
  readonly colors: ReadonlyArray<CatalogColorView>;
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

function keywordNumber(keyword: string): string | null {
  return CATALOG_NUMBER_KEYWORD.exec(keyword.trim())?.[1] ?? null;
}

function termLength(term: QueryTerm): number {
  return term.kind === "phrase" ? Math.max(term.words.length, 1) : 1;
}

function byUses(a: LibraryPartView, b: LibraryPartView): number {
  return b.uses - a.uses || a.title.localeCompare(b.title, SHELF_LOCALE);
}

function byShelfName(a: LibraryPartShelf, b: LibraryPartShelf): number {
  if (a.group === null || b.group === null)
    return Number(a.group === null) - Number(b.group === null);
  return a.group.localeCompare(b.group, SHELF_LOCALE);
}

function withSwappedSizes(words: ReadonlyArray<string>): ReadonlyArray<string> {
  return words.flatMap((word) => {
    const size = LATTICE_SIZE.exec(word);
    return size && size[1] !== size[2] ? [word, `${size[2]}x${size[1]}`] : [word];
  });
}

export class LibraryPartIndex {
  private readonly parts: ReadonlyArray<LibraryPartView>;
  private readonly titleText: ReadonlyArray<string>;
  private readonly tagText: ReadonlyArray<string>;
  private readonly titlePhrase: ReadonlyArray<string>;
  private readonly tagPhrase: ReadonlyArray<string>;
  private readonly numberText: ReadonlyArray<string>;
  private readonly leadWord: ReadonlyArray<string>;
  private readonly titleWords: Uint16Array;
  private readonly colorText = new Map<number, ColorText>();
  private readonly byId = new Map<string, number>();

  constructor({ file, colors }: LibraryPartList) {
    const colorViews = new Map<number, CatalogColorView>();
    for (const color of colors) {
      colorViews.set(color.code, { code: color.code, name: color.name, rgb: color.rgb });
      const words = searchWords(color.name);
      this.colorText.set(color.code, {
        words: spaced(withSpellings(words)),
        phrase: spaced(words),
      });
    }
    const { id, title, category, keywords, rebrickable, group, uses, colorCount } = file.parts;
    const parts: LibraryPartView[] = [];
    const titleText: string[] = [];
    const tagText: string[] = [];
    const titlePhrase: string[] = [];
    const tagPhrase: string[] = [];
    const numberText: string[] = [];
    const leadWord: string[] = [];
    this.titleWords = new Uint16Array(id.length);
    let colorAt = 0;
    for (let i = 0; i < id.length; i++) {
      const count = colorCount[i] ?? 0;
      const produced = file.parts.colors
        .slice(colorAt, colorAt + count)
        .flatMap((code) => colorViews.get(code) ?? []);
      colorAt += count;
      const groupIndex = group[i];
      const part: LibraryPartView = {
        id: id[i] ?? "",
        title: (title[i] ?? "").replace(/\s+/gu, SPACE).trim(),
        category: file.categories[category[i] ?? 0] ?? "",
        group:
          groupIndex === null || groupIndex === undefined
            ? null
            : (file.groups[groupIndex] ?? null),
        uses: uses[i] ?? 0,
        rebrickable: rebrickable[i] ?? "",
        colors: produced,
      };
      const ownTitle = searchWords(part.title);
      const ownKeywords = keywords[i] ?? [];
      const keywordNumbers = ownKeywords.flatMap((keyword) => keywordNumber(keyword) ?? []);
      const tags = [
        searchWords(part.category),
        searchWords(part.group ?? ""),
        ...ownKeywords.filter((keyword) => keywordNumber(keyword) === null).map(searchWords),
      ];
      parts.push(part);
      titleText.push(spaced(withStems(withSpellings(withSwappedSizes(ownTitle)))));
      tagText.push(spaced(withStems(withSpellings(withSwappedSizes(tags.flat())))));
      titlePhrase.push(spaced(ownTitle));
      tagPhrase.push(tags.map(spaced).join(PHRASE_BREAK));
      numberText.push(
        spaced([part.id, part.rebrickable, ...keywordNumbers].map(normalizedSearchText)),
      );
      leadWord.push(ownTitle[0] ?? "");
      this.titleWords[i] = ownTitle.length;
      this.byId.set(part.id, i);
    }
    this.parts = parts;
    this.titleText = titleText;
    this.tagText = tagText;
    this.titlePhrase = titlePhrase;
    this.tagPhrase = tagPhrase;
    this.numberText = numberText;
    this.leadWord = leadWord;
  }

  get size(): number {
    return this.parts.length;
  }

  part(id: string): LibraryPartView | undefined {
    const index = this.byId.get(id);
    return index === undefined ? undefined : this.parts[index];
  }

  shelves(): ReadonlyArray<LibraryPartShelf> {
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
    ranked.sort(
      (a, b) =>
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

  private ownScore(index: number, term: QueryTerm): number {
    switch (term.kind) {
      case "word": {
        const own = Math.max(
          textScore(this.numberText[index] ?? "", term.word, NUMBER),
          textScore(this.titleText[index] ?? "", term.word, TITLE_WORD),
        );
        const tag = textScore(this.tagText[index] ?? "", term.word, TAG);
        return own > 0 && tag >= TAG.exact ? own + NAMED_AND_FILED : Math.max(own, tag);
      }
      case "number":
        return textScore(this.numberText[index] ?? "", term.number, NUMBER);
      case "phrase":
        return Math.max(
          phraseScore(this.titlePhrase[index] ?? "", term.words, TITLE_WORD),
          phraseScore(this.tagPhrase[index] ?? "", term.words, TAG),
        );
      default: {
        const unhandled: never = term;
        throw new Error(`unhandled query term ${String(unhandled)}`);
      }
    }
  }

  private names(color: CatalogColorView, term: QueryTerm, match: ColorWordMatch): boolean {
    const text = this.colorText.get(color.code);
    if (text === undefined) return false;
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
      const own = this.ownScore(index, term);
      const named = colors.filter((color) => this.names(color, term, "start"));
      const namedWhole = named.some((color) => this.names(color, term, "whole"));
      if (term.negated) {
        if (own > 0) return null;
        colors = colors.filter((color) => !named.includes(color));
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
