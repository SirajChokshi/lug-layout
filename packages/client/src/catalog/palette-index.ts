import { ldrawColorText } from "@brr/catalog";
import { termWords, type LibraryQuery, type QueryTerm } from "./library-query.ts";
import type { CatalogColorView, CatalogItemView } from "./placeable-catalog.ts";
import { sizeText } from "../edit/size-labels.ts";
import { MODEL_KINDS } from "./library-shelves.ts";
import {
  asNamed,
  continuesNumber,
  initials,
  joinedWords,
  normalizedSearchText,
  qualityRank,
  scoredQuality,
  searchWords,
  stem,
  weaker,
  withSizeForms,
  withSpellings,
  withSpellingsAndStems,
  withStems,
  type MatchQuality,
} from "./search-text.ts";

export type PaletteCategory = "track" | "baseplates" | "road" | "sets";
export type PaletteFilter = PaletteCategory | "all";

export const PALETTE_CATEGORIES: ReadonlyArray<PaletteCategory> = [
  "track",
  "baseplates",
  "road",
  "sets",
];

export type PaletteTab = PaletteFilter | "favorites" | "parts";

export const PALETTE_TABS: ReadonlyArray<PaletteTab> = [
  "all",
  "favorites",
  ...PALETTE_CATEGORIES,
  "parts",
];

export interface PaletteEntry {
  readonly key: string;
  readonly category: PaletteCategory;
  readonly title: string;
  readonly partNumber: string | null;
  readonly size: string;
  readonly items: ReadonlyArray<CatalogItemView>;
}

export interface PaletteHit {
  readonly entry: PaletteEntry;
  readonly items: ReadonlyArray<CatalogItemView>;
  readonly score: number;
  readonly quality: MatchQuality;
}

export interface PaletteTerms {
  readonly entryKey: string;
  readonly terms: ReadonlyArray<string>;
}

interface IndexedEntry {
  readonly entry: PaletteEntry;
  readonly order: number;
  readonly extra: ReadonlyArray<string>;
  readonly numbers: ReadonlyArray<string>;
  readonly words: ReadonlyArray<string>;
  readonly phrases: ReadonlyArray<ReadonlyArray<string>>;
  readonly colorWords: ReadonlyArray<ReadonlyArray<string>>;
  readonly kindWords: ReadonlyArray<string>;
  readonly shelf: ReadonlyArray<string>;
  readonly titleWords: ReadonlyArray<string>;
  readonly ownWords: ReadonlyArray<string>;
  readonly shelfWords: ReadonlyArray<string>;
  readonly leadWord: string | undefined;
  readonly headWord: string | undefined;
}

interface TokenMatch {
  readonly score: number;
  readonly colors: ReadonlySet<number> | null;
}

const EXACT_NUMBER = 120;
const EXACT_WORD = 100;
const LEAD_WORD_BONUS = 10;
const SHELF_WORD = EXACT_WORD + LEAD_WORD_BONUS + 1;
const NAMED_ON_SHELF = 1;
const PREFIX = 80;
const SUBSTRING = 50;
const SUBSEQUENCE = 30;
const TYPO = 25;
const LONGER_NUMBER = 20;
const MIN_SUBSTRING = 2;
const MIN_SUBSEQUENCE = 3;
const ONE_TYPO_FROM = 4;
const TWO_TYPOS_FROM = 8;

const CATEGORY_OF: Readonly<Record<CatalogItemView["kind"], PaletteCategory>> = {
  track: "track",
  baseplate: "baseplates",
  "road-plate": "road",
  model: "sets",
};

export const CATEGORY_LABEL: Readonly<Record<PaletteCategory, string>> = {
  track: "Track",
  baseplates: "Baseplates",
  road: "Road",
  sets: "Sets",
};

const KIND_WORDS: Readonly<Record<PaletteCategory, string>> = {
  track: "track rail train",
  baseplates: "baseplate plate ground",
  road: "road plate street",
  sets: "set model",
};

export function colorDisplayName(name: string): string {
  return name.replaceAll("_", " ");
}

export function colorNamer(
  colors: ReadonlyArray<{ readonly code: number; readonly name: string }>,
): (ldrawColor: number) => string {
  const names = new Map(colors.map(({ code, name }) => [code, colorDisplayName(name)]));
  return (ldrawColor) => names.get(ldrawColor) ?? `LDraw colour ${ldrawColorText(ldrawColor)}`;
}

export interface PaletteColorChoice {
  readonly color: CatalogColorView;
  readonly parts: number;
}

const HEX_RGB = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/iu;
const GREY_SATURATION = 0.12;
const NEAR_BLACK = 0.18;
const NEAR_WHITE = 0.95;
const DEGREES = 360;
const HEXTET = 255;

interface Hsl {
  readonly hue: number;
  readonly saturation: number;
  readonly lightness: number;
}

function hslOf(rgb: string): Hsl {
  const match = HEX_RGB.exec(rgb);
  if (!match) return { hue: 0, saturation: 0, lightness: 0 };
  const channel = (group: number): number => parseInt(match[group] ?? "0", 16) / HEXTET;
  const red = channel(1);
  const green = channel(2);
  const blue = channel(3);
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const lightness = (max + min) / 2;
  const chroma = max - min;
  if (chroma === 0) return { hue: 0, saturation: 0, lightness };
  const saturation = chroma / (1 - Math.abs(2 * lightness - 1));
  let sector: number;
  if (max === red) sector = ((green - blue) / chroma + 6) % 6;
  else if (max === green) sector = (blue - red) / chroma + 2;
  else sector = (red - green) / chroma + 4;
  return { hue: (sector * DEGREES) / 6, saturation, lightness };
}

function isNeutral({ saturation, lightness }: Hsl): boolean {
  return saturation < GREY_SATURATION || lightness < NEAR_BLACK || lightness > NEAR_WHITE;
}

interface ColorKey {
  readonly code: number;
  readonly neutral: boolean;
  readonly hue: number;
  readonly lightness: number;
}

function colorKey(color: CatalogColorView): ColorKey {
  const hsl = hslOf(color.rgb);
  return { code: color.code, neutral: isNeutral(hsl), hue: hsl.hue, lightness: hsl.lightness };
}

function byColorKey(a: ColorKey, b: ColorKey): number {
  if (a.neutral !== b.neutral) return a.neutral ? 1 : -1;
  if (a.neutral) return b.lightness - a.lightness || a.code - b.code;
  return a.hue - b.hue || b.lightness - a.lightness || a.code - b.code;
}

function colorRanks(items: ReadonlyArray<CatalogItemView>): ReadonlyMap<number, number> {
  const keys = new Map<number, ColorKey>();
  for (const { color } of items) {
    if (color && !keys.has(color.code)) keys.set(color.code, colorKey(color));
  }
  return new Map([...keys.values()].toSorted(byColorKey).map((key, rank) => [key.code, rank]));
}

type ProducedColors = Iterable<Iterable<CatalogColorView | null>>;

export function itemInColor(entry: PaletteEntry, code: number): CatalogItemView | undefined {
  return entry.items.find((item) => item.color?.code === code);
}

function partNumberOf(group: string): string | null {
  const colon = group.indexOf(":");
  if (colon < 0) return null;
  const namespace = group.slice(0, colon);
  return namespace === "ldraw" ? group.slice(colon + 1) : null;
}

function isSubsequence(token: string, word: string): boolean {
  if (word[0] !== token[0]) return false;
  let at = 0;
  for (const char of word) {
    if (char === token[at]) at++;
    if (at === token.length) return true;
  }
  return false;
}

function editDistanceWithin(a: string, b: string, limit: number): boolean {
  if (Math.abs(a.length - b.length) > limit) return false;
  let previous2: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const substitution = a[i - 1] === b[j - 1] ? 0 : 1;
      let cost = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + substitution,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        cost = Math.min(cost, (previous2[j - 2] ?? 0) + 1);
      }
      current.push(cost);
      rowMin = Math.min(rowMin, cost);
    }
    if (rowMin > limit) return false;
    previous2 = previous;
    previous = current;
  }
  return (previous[b.length] ?? limit + 1) <= limit;
}

function typoLimit(token: string): number {
  if (token.length >= TWO_TYPOS_FROM) return 2;
  return token.length >= ONE_TYPO_FROM ? 1 : 0;
}

const HAS_DIGIT = /\d/u;

function startScore(token: string, word: string): number {
  if (!word.startsWith(token)) return 0;
  return continuesNumber(token, word) ? LONGER_NUMBER : PREFIX;
}

type FuzzyMatch = boolean | ((prefix: string) => boolean);

function wordScore(token: string, word: string, exact: number, fuzzy: FuzzyMatch = true): number {
  if (word === token) return exact;
  if (word.startsWith(token)) return startScore(token, word);
  if (HAS_DIGIT.test(token)) return 0;
  if (typeof fuzzy === "function") {
    if (token.length >= MIN_SUBSEQUENCE && word.endsWith(token)) {
      const prefix = word.slice(0, -token.length);
      if (prefix.length >= MIN_SUBSEQUENCE && fuzzy(prefix)) return SUBSTRING;
    }
    return 0;
  }
  if (!fuzzy) return 0;
  if (token.length >= MIN_SUBSTRING && word.includes(token)) return SUBSTRING;
  if (token.length >= MIN_SUBSEQUENCE && isSubsequence(token, word)) return SUBSEQUENCE;
  const limit = typoLimit(token);
  if (limit > 0) {
    const prefix = word.slice(0, token.length);
    if (editDistanceWithin(token, word, limit) || editDistanceWithin(token, prefix, limit)) {
      return TYPO;
    }
  }
  return 0;
}

function exactOrPrefixScore(token: string, words: ReadonlyArray<string>): number {
  let best = 0;
  for (const word of words) {
    if (word === token) return EXACT_WORD;
    if (word.startsWith(token)) best = PREFIX;
  }
  return best;
}

const PARENTHESIZED = /\([^)]*\)/gu;
const FILE_EXTENSION = /\.(?:ldr|dat|mpd|io)$/iu;
const NAME_QUALIFIER = /\s(?:with|without|for|of|on|in|from)\s.*$/iu;
const GENERIC_ENDINGS = new Set(["set", "starter", "kit", "pack", "bundle"]);

function headWord(entry: PaletteEntry): string | undefined {
  if (entry.category !== "sets") return undefined;
  const name =
    entry.title.replace(PARENTHESIZED, " ").replace(FILE_EXTENSION, "").split(NAME_QUALIFIER)[0] ??
    "";
  const last = searchWords(name).findLast(
    (word) => /^\p{L}+$/u.test(word) && !GENERIC_ENDINGS.has(stem(word)),
  );
  return last === undefined ? undefined : stem(last);
}

function namesAnotherKind(
  indexed: IndexedEntry,
  token: string,
  queryWords: ReadonlyArray<string>,
): boolean {
  const head = indexed.headWord;
  return (
    MODEL_KINDS.has(token) &&
    head !== undefined &&
    MODEL_KINDS.has(head) &&
    head !== token &&
    !queryWords.includes(head)
  );
}

function namedAsKind(
  indexed: IndexedEntry,
  token: string,
  queryWords: ReadonlyArray<string>,
): boolean {
  return (
    MODEL_KINDS.has(token) &&
    indexed.headWord === token &&
    queryWords.every((word) => word === token || indexed.titleWords.includes(word))
  );
}

function shelfScore(
  indexed: IndexedEntry,
  token: string,
  queryWords: ReadonlyArray<string>,
  fuzzy: FuzzyMatch,
): number {
  if (namedAsKind(indexed, token, queryWords)) return SHELF_WORD + NAMED_ON_SHELF;
  const shelf = bestScore(token, indexed.shelfWords, SHELF_WORD, fuzzy);
  if (shelf !== SHELF_WORD) return shelf;
  if (namesAnotherKind(indexed, token, queryWords)) return EXACT_WORD;
  return indexed.titleWords.includes(token) ? shelf + NAMED_ON_SHELF : shelf;
}

function filedUnder(
  indexed: IndexedEntry,
  term: QueryTerm,
  queryWords: ReadonlyArray<string>,
): boolean {
  switch (term.kind) {
    case "word":
      return (
        namedAsKind(indexed, term.word, queryWords) ||
        (indexed.shelfWords.includes(term.word) &&
          !namesAnotherKind(indexed, term.word, queryWords))
      );
    case "phrase":
      return indexed.shelf.some(
        (_, start) =>
          start + term.words.length <= indexed.shelf.length &&
          term.words.every((word, i) => stem(indexed.shelf[start + i] ?? "") === stem(word)),
      );
    case "number":
      return false;
    default: {
      const unhandled: never = term;
      throw new Error(`unhandled query term ${String(unhandled)}`);
    }
  }
}

function namesWord(ownWords: ReadonlyArray<string>, word: string): boolean {
  return ownWords.some((own) => own.startsWith(word) && !continuesNumber(word, own));
}

function namedByTitle({ ownWords }: IndexedEntry, term: QueryTerm, quality: MatchQuality): boolean {
  return termWords(term).every((word) =>
    quality === "exact" ? ownWords.includes(word) : namesWord(ownWords, word),
  );
}

function kindWordScore(token: string, words: ReadonlyArray<string>): number {
  if (words.includes(token)) return PREFIX;
  return words.some((word) => word.startsWith(token)) ? SUBSTRING : 0;
}

function bestScore(
  token: string,
  words: ReadonlyArray<string>,
  exact: number,
  fuzzy: FuzzyMatch = true,
): number {
  let best = 0;
  for (const word of words) best = Math.max(best, wordScore(token, word, exact, fuzzy));
  return best;
}

function bestNumberScore(token: string, numbers: ReadonlyArray<string>): number {
  if (numbers.includes(token)) return EXACT_NUMBER;
  return Math.max(0, ...numbers.map((number) => startScore(token, number)));
}

function sizeWords({ size }: CatalogItemView): ReadonlyArray<string> {
  if (size.kind !== "field" || size.studs === null) return [];
  const [wide, deep] = size.studs;
  return [`${wide}x${deep}`, `${deep}x${wide}`];
}

function groupEntries(items: ReadonlyArray<CatalogItemView>): ReadonlyArray<PaletteEntry> {
  const entries = new Map<string, PaletteEntry>();
  for (const item of items) {
    const key = item.color ? item.group : item.id;
    const existing = entries.get(key);
    if (existing) {
      entries.set(key, { ...existing, items: [...existing.items, item] });
      continue;
    }
    entries.set(key, {
      key,
      category: CATEGORY_OF[item.kind],
      title: item.color ? item.groupLabel : item.label,
      partNumber: partNumberOf(key),
      size: sizeText(item.size, "compact"),
      items: [item],
    });
  }
  return [...entries.values()];
}

function phraseScore(phrase: ReadonlyArray<string>, words: ReadonlyArray<string>): number {
  const last = phrase.length - 1;
  for (let start = 0; start + phrase.length <= words.length; start++) {
    const matches = phrase.every((word, i) => {
      const candidate = words[start + i] ?? "";
      return i === last ? candidate.startsWith(word) : candidate === word;
    });
    if (matches) return EXACT_WORD * phrase.length;
  }
  return 0;
}

function strictScore(token: string, words: ReadonlyArray<string>): number {
  return words.some((word) => word.startsWith(token)) ? PREFIX : 0;
}

function isLatticeSize(word: string): boolean {
  return /^\d+x\d+(?:x\d+)?$/u.test(word);
}

function termQuality(
  indexed: IndexedEntry,
  term: QueryTerm,
  matched: TokenMatch,
  queryWords: ReadonlyArray<string>,
): MatchQuality {
  if (filedUnder(indexed, term, queryWords)) return "filed";
  const quality = scoredQuality(matched.score / termWords(term).length, EXACT_WORD, PREFIX);
  return matched.colors !== null || namedByTitle(indexed, term, quality)
    ? asNamed(quality)
    : quality;
}

const NO_TERMS: ReadonlyArray<string> = [];

function sameElements<T>(a: ReadonlyArray<T>, b: ReadonlyArray<T>): boolean {
  return a === b || (a.length === b.length && a.every((element, i) => element === b[i]));
}

export class PaletteIndex {
  private readonly indexed: ReadonlyArray<IndexedEntry>;
  private readonly entryOfItem = new Map<string, IndexedEntry>();
  private readonly ranks: ReadonlyMap<number, number>;
  private readonly colorVocabulary: ReadonlyArray<string>;
  private known: ReadonlySet<string> | null = null;
  private readonly colorTokenCache = new Map<string, boolean>();
  private readonly entryCache = new Map<PaletteFilter, ReadonlyArray<PaletteEntry>>();
  private readonly choiceCache = new Map<PaletteFilter, ReadonlyArray<PaletteColorChoice>>();

  constructor(
    items: ReadonlyArray<CatalogItemView>,
    extraTerms: ReadonlyArray<PaletteTerms> = [],
    previous: PaletteIndex | null = null,
  ) {
    const extra = new Map<string, string[]>();
    for (const { entryKey, terms } of extraTerms) {
      extra.set(entryKey, [...(extra.get(entryKey) ?? []), ...terms]);
    }
    this.ranks = colorRanks(items);
    const rankOf = (item: CatalogItemView): number =>
      item.color ? (this.ranks.get(item.color.code) ?? 0) : 0;
    const sorted = groupEntries(items).map((entry) => ({
      ...entry,
      items: entry.items.toSorted((a, b) => rankOf(a) - rankOf(b)),
    }));
    this.indexed = sorted.map((entry, order) => {
      const added = extra.get(entry.key) ?? NO_TERMS;
      const kept = previous?.unchanged(entry, added);
      if (kept) return { ...kept, entry, order };
      const first = entry.items[0];
      const shelf = first?.shelf ? searchWords(first.shelf.label) : [];
      const named = [
        entry.title,
        CATEGORY_LABEL[entry.category],
        ...(extra.get(entry.key) ?? []),
      ].map(searchWords);
      const spelt = named.map(withSpellings);
      const joined = joinedWords(entry.title);
      const title = withSpellingsAndStems(withSizeForms([...searchWords(entry.title), ...joined]));
      const ownWords = [
        ...withStems(withSizeForms([...spelt.flat(), ...joined])),
        ...(first ? sizeWords(first) : []),
      ];
      const filed = [shelf, ...(first?.theme ?? []).map(searchWords)].map(withSpellings);
      const phrases = [...named, ...spelt, ...filed];
      const aliases = withStems((first?.aliases ?? []).map(normalizedSearchText));
      return {
        entry,
        order,
        extra: added,
        numbers: [
          ...(entry.partNumber === null ? [] : [normalizedSearchText(entry.partNumber)]),
          ...aliases,
          ...ownWords.filter((word) => /^\d/u.test(word) && !isLatticeSize(word)),
        ],
        words: [...ownWords, ...withStems(filed.flat())],
        phrases,
        headWord: headWord(entry),
        leadWord: searchWords(entry.title).find(
          (word) => entry.partNumber === null || word !== normalizedSearchText(entry.partNumber),
        ),
        ownWords: [
          ...title,
          ...(first ? sizeWords(first) : []),
          ...(entry.partNumber === null ? [] : [normalizedSearchText(entry.partNumber)]),
          ...aliases,
        ],
        colorWords: entry.items.map((item) => {
          if (item.color === null) return [];
          const color = searchWords(item.color.name);
          return [...withSpellings(color), ...initials(color), ...item.elements];
        }),
        kindWords: searchWords(KIND_WORDS[entry.category]),
        shelf,
        titleWords: title,
        shelfWords: withSpellingsAndStems(shelf),
      };
    });
    this.colorVocabulary = [
      ...new Set(this.indexed.flatMap((indexed) => indexed.colorWords.flat())),
    ].filter((word) => !HAS_DIGIT.test(word));
    for (const indexed of this.indexed) {
      for (const item of indexed.entry.items) this.entryOfItem.set(item.id, indexed);
    }
  }

  hasWord(word: string): boolean {
    if (this.known === null) {
      const known = new Set<string>();
      for (const { words, kindWords, numbers, colorWords } of this.indexed) {
        for (const list of [words, kindWords, numbers, ...colorWords]) {
          for (const item of list) known.add(item);
        }
      }
      this.known = known;
    }
    return this.known.has(word);
  }

  private unchanged(entry: PaletteEntry, extra: ReadonlyArray<string>): IndexedEntry | null {
    const first = entry.items[0];
    const known = first && this.entryOfItem.get(first.id);
    if (known?.entry.key !== entry.key || known.entry.title !== entry.title) return null;
    return sameElements(known.entry.items, entry.items) && sameElements(known.extra, extra)
      ? known
      : null;
  }

  private isColorWordOrPrefix(token: string): boolean {
    const known = this.colorTokenCache.get(token);
    if (known !== undefined) return known;
    const found = this.colorVocabulary.some((word) => word.startsWith(token));
    this.colorTokenCache.set(token, found);
    return found;
  }

  private colorScore(token: string, words: ReadonlyArray<string>, fuzzy: FuzzyMatch): number {
    return this.isColorWordOrPrefix(token)
      ? exactOrPrefixScore(token, words)
      : bestScore(token, words, EXACT_WORD, fuzzy);
  }

  entries(filter: PaletteFilter): ReadonlyArray<PaletteEntry> {
    const cached = this.entryCache.get(filter);
    if (cached) return cached;
    const entries = this.indexed
      .map(({ entry }) => entry)
      .filter((entry) => filter === "all" || entry.category === filter);
    this.entryCache.set(filter, entries);
    return entries;
  }

  entry(key: string): PaletteEntry | undefined {
    return this.entries("all").find((entry) => entry.key === key);
  }

  defaultItem(
    items: ReadonlyArray<CatalogItemView>,
    current: number | null,
  ): CatalogItemView | undefined {
    const first = items[0];
    if (!first) return undefined;
    const common = this.commonestColor(CATEGORY_OF[first.kind]);
    return (
      items.find((item) => item.color !== null && item.color.code === current) ??
      items.find((item) => item.displayColor) ??
      items.find((item) => item.color !== null && item.color.code === common) ??
      first
    );
  }

  private commonestColor(category: PaletteCategory): number | null {
    let best: PaletteColorChoice | null = null;
    for (const choice of this.colorChoices(category)) {
      if (!best || choice.parts > best.parts) best = choice;
    }
    return best ? best.color.code : null;
  }

  colorChoices(source: PaletteFilter | ProducedColors): ReadonlyArray<PaletteColorChoice> {
    if (typeof source !== "string") return this.choicesOf(source);
    const cached = this.choiceCache.get(source);
    if (cached) return cached;
    const choices = this.choicesOf(
      this.entries(source).map((entry) => entry.items.map((item) => item.color)),
    );
    this.choiceCache.set(source, choices);
    return choices;
  }

  private choicesOf(parts: ProducedColors): ReadonlyArray<PaletteColorChoice> {
    const counts = new Map<number, { color: CatalogColorView; parts: number }>();
    for (const colors of parts) {
      for (const color of colors) {
        if (!color) continue;
        const choice = counts.get(color.code);
        if (choice) choice.parts++;
        else counts.set(color.code, { color, parts: 1 });
      }
    }
    return [...counts.values()]
      .map((choice) => ({ choice, key: colorKey(choice.color) }))
      .toSorted((a, b) => byColorKey(a.key, b.key))
      .map(({ choice }) => choice);
  }

  admits(itemId: string, query: LibraryQuery): boolean {
    const indexed = this.entryOfItem.get(itemId);
    if (indexed === undefined) return false;
    if (query.constraints.length === 0) return true;
    const hit = this.match(indexed, query.constraints, query);
    return hit !== null && hit.items.some((item) => item.id === itemId);
  }

  search(query: LibraryQuery, filter: PaletteFilter): ReadonlyArray<PaletteHit> {
    const { terms } = query;
    const pool = this.indexed.filter(({ entry }) => filter === "all" || entry.category === filter);
    if (terms.length === 0) {
      return pool.map(({ entry }) => ({ entry, items: entry.items, score: 0, quality: "exact" }));
    }
    const hits: Array<PaletteHit & { readonly order: number }> = [];
    for (const indexed of pool) {
      const hit = this.bestMatch(indexed, query);
      if (hit) hits.push({ ...hit, order: indexed.order });
    }
    return hits
      .toSorted(
        (a, b) =>
          b.score - a.score ||
          PALETTE_CATEGORIES.indexOf(a.entry.category) -
            PALETTE_CATEGORIES.indexOf(b.entry.category) ||
          a.order - b.order,
      )
      .map(({ entry, items, score, quality }) => ({ entry, items, score, quality }));
  }

  private bestMatch(indexed: IndexedEntry, query: LibraryQuery): PaletteHit | null {
    let best = this.match(indexed, query.terms, query);
    for (const terms of query.compounds) {
      const hit = this.match(indexed, terms, query);
      if (hit && (!best || qualityRank(hit.quality) > qualityRank(best.quality))) best = hit;
    }
    return best;
  }

  private match(
    indexed: IndexedEntry,
    terms: ReadonlyArray<QueryTerm>,
    query: LibraryQuery,
  ): PaletteHit | null {
    const { entry } = indexed;
    const queryWords = query.positiveWords;
    let score = 0;
    let quality: MatchQuality = "filed";
    let kept = entry.items.map((_, i) => i);
    const colorTokens: string[] = [];
    for (const term of terms) {
      const matched = this.matchTerm(indexed, term, query);
      if (term.negated) {
        if (matched && !matched.colors) return null;
        const colors = matched?.colors;
        if (colors) kept = kept.filter((i) => !colors.has(i));
      } else {
        if (!matched) return null;
        score += matched.score;
        quality = weaker(quality, termQuality(indexed, term, matched, queryWords));
        const colors = matched.colors;
        if (colors) {
          kept = kept.filter((i) => colors.has(i));
          colorTokens.push(...termWords(term));
        }
      }
      if (kept.length === 0) return null;
    }
    if (colorTokens.length > 0) {
      const unnamed = (i: number): number =>
        (indexed.colorWords[i] ?? []).filter(
          (word) => !HAS_DIGIT.test(word) && !colorTokens.some((token) => word.startsWith(token)),
        ).length;
      kept = kept.toSorted((a, b) => unnamed(a) - unnamed(b));
    }
    return {
      entry,
      items: kept.flatMap((i) => entry.items[i] ?? []),
      score,
      quality: quality === "filed" && score === 0 ? "exact" : quality,
    };
  }

  private matchTerm(
    indexed: IndexedEntry,
    term: QueryTerm,
    query: LibraryQuery,
  ): TokenMatch | null {
    const queryWords = query.positiveWords;
    const fuzzy: FuzzyMatch =
      term.kind === "word" && query.knownWords.has(term.word) && query.catalogHasWord !== null
        ? query.catalogHasWord
        : true;
    switch (term.kind) {
      case "number": {
        const score = term.negated
          ? strictScore(term.number, indexed.numbers)
          : bestNumberScore(term.number, indexed.numbers);
        return score > 0 ? { score, colors: null } : null;
      }
      case "phrase":
        return this.bestOf(
          indexed,
          Math.max(...indexed.phrases.map((words) => phraseScore(term.words, words))),
          (words) => phraseScore(term.words, words),
        );
      case "word":
        return term.negated
          ? this.bestOf(
              indexed,
              Math.max(
                strictScore(term.word, indexed.words),
                strictScore(term.word, indexed.kindWords),
                strictScore(term.word, indexed.numbers),
              ),
              (words) => strictScore(term.word, words),
            )
          : this.bestOf(
              indexed,
              Math.max(
                bestScore(term.word, indexed.numbers, EXACT_NUMBER, fuzzy),
                shelfScore(indexed, term.word, queryWords, fuzzy),
                bestScore(term.word, indexed.words, EXACT_WORD, fuzzy) +
                  (indexed.leadWord === term.word ? LEAD_WORD_BONUS : 0),
                kindWordScore(term.word, indexed.kindWords),
              ),
              (words) => this.colorScore(term.word, words, fuzzy),
            );
      default: {
        const unhandled: never = term;
        throw new Error(`unhandled query term ${String(unhandled)}`);
      }
    }
  }

  private bestOf(
    indexed: IndexedEntry,
    entryScore: number,
    colorScoreOf: (words: ReadonlyArray<string>) => number,
  ): TokenMatch | null {
    let colorScore = 0;
    const colors = new Set<number>();
    indexed.colorWords.forEach((words, i) => {
      const score = colorScoreOf(words);
      if (score === 0) return;
      if (score > colorScore) {
        colorScore = score;
        colors.clear();
      }
      if (score === colorScore) colors.add(i);
    });
    if (entryScore === 0 && colorScore === 0) return null;
    if (entryScore >= colorScore) return { score: entryScore, colors: null };
    return { score: colorScore, colors };
  }
}
