import type { LibraryPartList } from "@brr/catalog";
import { joinedAfterWhole } from "./joined-matches.ts";
import type { LibraryQuery, QueryTerm } from "./library-query.ts";
import type { CatalogColorView } from "./placeable-catalog.ts";
import {
  initials,
  joinedWords,
  normalizedSearchText,
  ownOrFiledQuality,
  phraseScore,
  searchWords,
  spaced,
  textScore,
  weaker,
  withSpellings,
  withSizeForms,
  withSpellingsAndStems,
  type MatchQuality,
  type MatchScores,
  type OwnAndFiledScore,
} from "./search-text.ts";
import { Vocabulary } from "./spelling.ts";
import { tallied, widest, WordIndex, type WordLookup } from "./word-index.ts";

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
  readonly offered: ReadonlyArray<LibraryPartHit>;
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

interface RankedParts {
  readonly ranked: ReadonlyArray<Ranked>;
  readonly offered: ReadonlyArray<LibraryPartHit>;
}

interface NamedColors {
  readonly start: ReadonlySet<number>;
  readonly whole: ReadonlySet<number>;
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
const SPACE = " ";
const PHRASE_BREAK = "|";
const CATALOG_NUMBER_KEYWORD = /^(?:bricklink|rebrickable)\s+(\S+)$/iu;
const SHELF_LOCALE = "en";
const PARTS_PER_PAUSE = 64;
const NO_COLORS_NAMED: NamedColors = { start: new Set(), whole: new Set() };
const VERSIONED_NUMBER = /^(\d+)\p{L}$/u;
const PRINT_NAMED = /\bpatt(?:ern\b|\.)/iu;
const PRINT_INTRODUCED = /\s(?:with|w\/|w\.)\s/giu;

interface PrintedTitle {
  readonly moulded: string;
  readonly printed: string;
}

function printedTitle(title: string): PrintedTitle {
  const named = PRINT_NAMED.exec(title);
  if (named === null) return { moulded: title, printed: "" };
  const introduced = [...title.slice(0, named.index).matchAll(PRINT_INTRODUCED)].at(-1);
  if (introduced === undefined) return { moulded: title, printed: "" };
  return { moulded: title.slice(0, introduced.index), printed: title.slice(introduced.index) };
}

function keywordNumber(keyword: string): string | null {
  return CATALOG_NUMBER_KEYWORD.exec(keyword.trim())?.[1] ?? null;
}

function termLength(term: QueryTerm): number {
  return term.kind === "phrase" ? Math.max(term.words.length, 1) : 1;
}

function lookup(term: QueryTerm): WordLookup {
  switch (term.kind) {
    case "word":
      return { word: term.word, whole: false };
    case "number":
      return { word: term.number, whole: false };
    case "phrase":
      return { word: term.words[0] ?? "", whole: term.words.length > 1 };
    default: {
      const unhandled: never = term;
      throw new Error(`unhandled query term ${String(unhandled)}`);
    }
  }
}

function versionless(id: string): ReadonlyArray<string> {
  const [, design] = VERSIONED_NUMBER.exec(id) ?? [];
  return design === undefined ? [] : [design];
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

class LibraryPartRows {
  readonly parts: LibraryPartView[] = [];
  readonly titleText: string[] = [];
  readonly tagText: string[] = [];
  readonly otherText: string[] = [];
  readonly shelfText: string[] = [];
  readonly titlePhrase: string[] = [];
  readonly tagPhrase: string[] = [];
  readonly numberText: string[] = [];
  readonly leadWord: string[] = [];
  readonly words = new WordIndex();
  readonly titleWords: Uint16Array;
  readonly colorText = new Map<number, ColorText>();
  readonly byId = new Map<string, number>();
  readonly producedIn = new Map<number, number[]>();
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
        words: spaced([...withSpellings(words), ...initials(words)]),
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
    const { id, title, otherWords, category, keywords, rebrickable, group, uses, colorCount } =
      file.parts;
    const i = this.parts.length;
    const count = colorCount[i] ?? 0;
    const produced: CatalogColorView[] = [];
    for (let at = this.colorAt; at < this.colorAt + count; at++) {
      const view = this.colorViews.get(file.parts.colors[at] ?? -1);
      if (view === undefined) continue;
      produced.push(view);
      const rows = this.producedIn.get(view.code);
      if (rows === undefined) this.producedIn.set(view.code, [i]);
      else rows.push(i);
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
    const { moulded, printed } = printedTitle(part.title);
    const ownTitle = searchWords(moulded);
    const printedWords = searchWords(printed);
    const ownKeywords = keywords[i] ?? [];
    const keywordNumbers = ownKeywords.flatMap((keyword) => keywordNumber(keyword) ?? []);
    const shelved = [searchWords(part.category), searchWords(part.group ?? "")];
    const tags = [
      ...shelved,
      ...ownKeywords.filter((keyword) => keywordNumber(keyword) === null).map(searchWords),
      printedWords,
    ];
    this.parts.push(part);
    this.titleText.push(
      spaced(withSpellingsAndStems(withSizeForms([...ownTitle, ...joinedWords(moulded)]))),
    );
    this.tagText.push(spaced(withSpellingsAndStems(withSizeForms(tags.flat()))));
    this.otherText.push(spaced(withSpellingsAndStems(searchWords(otherWords[i] ?? ""))));
    this.shelfText.push(spaced(withSpellingsAndStems(shelved.flat())));
    this.titlePhrase.push(spaced(ownTitle));
    this.tagPhrase.push(tags.map(spaced).join(PHRASE_BREAK));
    this.numberText.push(
      spaced(
        [part.id, ...versionless(part.id), part.rebrickable, ...keywordNumbers].map(
          normalizedSearchText,
        ),
      ),
    );
    this.leadWord.push(ownTitle[0] ?? "");
    this.titleWords[i] = ownTitle.length + printedWords.length;
    this.byId.set(part.id, i);
    this.words.add(i, this.numberText[i] ?? "");
    this.words.add(i, this.titleText[i] ?? "");
    this.words.add(i, this.tagText[i] ?? "");
    this.words.add(i, this.otherText[i] ?? "");
  }
}

export class LibraryPartIndex {
  private readonly parts: ReadonlyArray<LibraryPartView>;
  private readonly titleText: ReadonlyArray<string>;
  private readonly tagText: ReadonlyArray<string>;
  private readonly otherText: ReadonlyArray<string>;
  private readonly shelfText: ReadonlyArray<string>;
  private readonly titlePhrase: ReadonlyArray<string>;
  private readonly tagPhrase: ReadonlyArray<string>;
  private readonly numberText: ReadonlyArray<string>;
  private readonly leadWord: ReadonlyArray<string>;
  private readonly words: WordIndex;
  private readonly titleWords: Uint16Array;
  private readonly colorText: ReadonlyMap<number, ColorText>;
  private readonly byId: ReadonlyMap<string, number>;
  private readonly producedIn: ReadonlyMap<number, ReadonlyArray<number>>;
  private shelved: ReadonlyArray<LibraryPartShelf> | null = null;
  private spelling: Vocabulary | null = null;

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
    this.titleText = rows.titleText;
    this.tagText = rows.tagText;
    this.otherText = rows.otherText;
    this.shelfText = rows.shelfText;
    this.titlePhrase = rows.titlePhrase;
    this.tagPhrase = rows.tagPhrase;
    this.numberText = rows.numberText;
    this.leadWord = rows.leadWord;
    this.words = rows.words;
    this.titleWords = rows.titleWords;
    this.colorText = rows.colorText;
    this.byId = rows.byId;
    this.producedIn = rows.producedIn;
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
    if (!query.includesAnything) return { hits: [], offered: [], total: 0 };
    const { ranked: asTyped, offered } = this.ranked(query.terms, excluded);
    const ranked = this.withCompounds(query, asTyped, excluded);
    return {
      hits: ranked.slice(0, limit).flatMap(({ part, colors, quality }) => {
        const view = this.parts[part];
        return view ? [{ part: view, colors, quality }] : [];
      }),
      offered,
      total: ranked.length,
    };
  }

  coverage(words: ReadonlyArray<WordLookup>): ReadonlyMap<number, number> {
    const covered = this.words.covered(words);
    const inColor = new Map<number, number>();
    words.forEach(({ word, whole }, nth) => {
      const named = this.namedColors({ kind: "word", word, negated: false });
      for (const code of whole ? named.whole : named.start) {
        inColor.set(code, (inColor.get(code) ?? 0) | (1 << nth));
      }
    });
    const colored = new Map<number, number[]>();
    for (const [code, terms] of inColor) {
      for (const row of this.producedIn.get(code) ?? []) {
        const held = colored.get(row) ?? [];
        if (held.length === 0) colored.set(row, held);
        held.push((covered[row] ?? 0) | terms);
      }
    }
    for (const row of colored.keys()) covered[row] = 0;
    return tallied(covered, [...colored.values()].flatMap(widest));
  }

  vocabulary(): Vocabulary {
    this.spelling ??= new Vocabulary([
      ...this.words.uses(),
      ...[...this.colorText.values()].flatMap(({ words }) =>
        words.split(SPACE).map((word): [string, number] => [word, 0]),
      ),
    ]);
    return this.spelling;
  }

  private withCompounds(
    query: LibraryQuery,
    asTyped: ReadonlyArray<Ranked>,
    excluded: ReadonlySet<string>,
  ): ReadonlyArray<Ranked> {
    const joined = query.compounds.flatMap((terms) => this.ranked(terms, excluded).ranked);
    return joinedAfterWhole(asTyped, joined, ({ part }) => part);
  }

  private ranked(terms: ReadonlyArray<QueryTerm>, excluded: ReadonlySet<string>): RankedParts {
    const ranked: Ranked[] = [];
    const offered: LibraryPartHit[] = [];
    const named = terms.map((term) => this.namedColors(term));
    for (const i of this.candidates(terms, named)) {
      const part = this.parts[i];
      if (part === undefined) continue;
      const match = this.match(i, part, terms, named);
      if (match === null) continue;
      if (excluded.has(part.id)) {
        offered.push({ part, colors: match.colors, quality: match.quality });
      } else {
        ranked.push(match);
      }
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
    return { ranked, offered };
  }

  private totalScore(index: number, { own, filed }: OwnAndFiledScore, term: QueryTerm): number {
    if (term.kind !== "word" || own === 0) return Math.max(own, filed);
    const shelved = textScore(this.shelfText[index] ?? "", term.word, TAG) >= TAG.exact;
    return shelved ? own + NAMED_AND_FILED : Math.max(own, filed);
  }

  private termScore(index: number, term: QueryTerm): OwnAndFiledScore {
    switch (term.kind) {
      case "word":
        return {
          own: Math.max(
            textScore(this.numberText[index] ?? "", term.word, NUMBER),
            textScore(this.titleText[index] ?? "", term.word, TITLE_WORD),
          ),
          filed: textScore(this.tagText[index] ?? "", term.word, TAG),
        };
      case "number":
        return { own: textScore(this.numberText[index] ?? "", term.number, NUMBER), filed: 0 };
      case "phrase":
        return {
          own: phraseScore(this.titlePhrase[index] ?? "", term.words, TITLE_WORD),
          filed: phraseScore(this.tagPhrase[index] ?? "", term.words, TAG),
        };
      default: {
        const unhandled: never = term;
        throw new Error(`unhandled query term ${String(unhandled)}`);
      }
    }
  }

  excludesOtherWords(id: string, query: LibraryQuery): boolean {
    const index = this.byId.get(id);
    return (
      index !== undefined &&
      query.terms.some((term) => term.negated && this.otherScore(index, term) > 0)
    );
  }

  private otherScore(index: number, term: QueryTerm): number {
    return term.kind === "word" ? textScore(this.otherText[index] ?? "", term.word, TAG) : 0;
  }

  private candidates(
    terms: ReadonlyArray<QueryTerm>,
    named: ReadonlyArray<NamedColors>,
  ): ReadonlyArray<number> {
    const included = terms.flatMap((term, at) => (term.negated ? [] : [{ term, at }]));
    const worded = included.filter(({ at }) => named[at]?.start.size === 0);
    return worded.length > 0
      ? this.words.rowsWithEvery(worded.map(({ term }) => lookup(term)))
      : this.words.rowsWithAny(included.map(({ term }) => lookup(term)));
  }

  private namedColors(term: QueryTerm): NamedColors {
    const start = new Set<number>();
    const whole = new Set<number>();
    if (term.kind === "number") return { start, whole };
    const typed = term.kind === "word" ? term.word : term.words.join(SPACE);
    for (const [code, text] of this.colorText) {
      const within = term.kind === "word" ? text.words : text.phrase;
      if (!within.includes(`${SPACE}${typed}`)) continue;
      start.add(code);
      if (within.includes(`${SPACE}${typed}${SPACE}`)) whole.add(code);
    }
    return { start, whole };
  }

  private match(
    index: number,
    part: LibraryPartView,
    terms: ReadonlyArray<QueryTerm>,
    namedColors: ReadonlyArray<NamedColors>,
  ): Ranked | null {
    let score = 0;
    let ownMatches = 0;
    let quality: MatchQuality = "named";
    let colors = part.colors;
    for (const [at, term] of terms.entries()) {
      const scores = this.termScore(index, term);
      const own = this.totalScore(index, scores, term);
      const { start, whole } = namedColors[at] ?? NO_COLORS_NAMED;
      const named = start.size === 0 ? [] : colors.filter((color) => start.has(color.code));
      const namedWhole = named.some((color) => whole.has(color.code));
      if (term.negated) {
        if (own > 0 || this.otherScore(index, term) > 0) return null;
        colors = colors.filter((color) => !named.includes(color));
      } else if (namedWhole) {
        colors = named;
        score += Math.max(own, PRODUCED_COLOR.exact);
        if (own > 0) ownMatches++;
      } else if (own > 0) {
        if (named.length > 0) colors = named;
        const lead = term.kind === "word" && this.leadWord[index] === term.word;
        score += own + (lead ? LEAD_WORD : 0);
        quality = weaker(quality, ownOrFiledQuality(scores, termLength(term), TITLE_WORD, TAG));
        ownMatches++;
      } else if (named.length > 0) {
        colors = named;
        score += PRODUCED_COLOR.prefix;
        quality = weaker(quality, "named-prefix");
      } else {
        const other = this.otherScore(index, term);
        if (other === 0) return null;
        score += other;
        quality = weaker(quality, other >= TAG.exact ? "exact" : "prefix");
        ownMatches++;
      }
      if (colors.length === 0) return null;
    }
    return ownMatches === 0 ? null : { part: index, score, quality, colors };
  }
}
