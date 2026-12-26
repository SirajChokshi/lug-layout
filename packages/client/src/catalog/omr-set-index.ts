import type { BundleLod, OmrSetsFile } from "@brr/schema/bundle";
import { importRef } from "@brr/schema/world";
import { termWords, type LibraryQuery, type QueryTerm } from "./library-query.ts";
import {
  joinedWords,
  ownOrFiledQuality,
  phraseScore,
  searchWords,
  spaced,
  textScore,
  weaker,
  withSizeForms,
  withSpellingsAndStems,
  type MatchQuality,
  type MatchScores,
  type OwnAndFiledScore,
} from "./search-text.ts";
import { joinedAfterWhole } from "./joined-matches.ts";
import { Vocabulary } from "./spelling.ts";
import { tallied, WordIndex, type WordLookup } from "./word-index.ts";

export interface OmrModelView {
  readonly item: string;
  readonly file: string;
  readonly variant: string | null;
  readonly sha256: string;
  readonly bytes: number;
  readonly url: string;
}

export interface OmrSetView {
  readonly number: string;
  readonly name: string;
  readonly year: number;
  readonly theme: ReadonlyArray<string>;
  readonly parts: number;
  readonly models: ReadonlyArray<OmrModelView>;
}

export interface OmrSetHit extends OmrSetView {
  readonly quality: MatchQuality;
  readonly identified?: true;
  readonly namedInFull?: true;
}

export interface OmrSetMatches {
  readonly hits: ReadonlyArray<OmrSetHit>;
  readonly total: number;
  readonly withoutModel: number;
}

export interface OmrSetFilter {
  readonly modelledOnly: boolean;
  readonly theme: ReadonlyArray<string>;
}

export interface OmrThemeChoice {
  readonly theme: ReadonlyArray<string>;
  readonly sets: number;
  readonly modelled: number;
}

export const ANY_OMR_SET: OmrSetFilter = { modelledOnly: false, theme: [] };

function inTheme(set: Pick<OmrSetView, "theme">, theme: ReadonlyArray<string>): boolean {
  return theme.every((name, depth) => set.theme[depth] === name);
}

function byNewestModelledFirst(a: OmrSetView, b: OmrSetView): number {
  return (
    Number(b.models.length > 0) - Number(a.models.length > 0) ||
    b.year - a.year ||
    a.name.localeCompare(b.name, THEME_LOCALE)
  );
}

export interface PinnedOmrModel {
  readonly set: OmrSetView;
  readonly model: OmrModelView;
}

interface Ranked {
  readonly set: number;
  readonly score: number;
  readonly quality: MatchQuality;
  readonly models: ReadonlyArray<OmrModelView>;
  readonly identified: boolean;
  readonly namedInFull: boolean;
}

interface RankedSets {
  readonly ranked: ReadonlyArray<Ranked>;
  readonly withoutModel: number;
}

interface Scored {
  readonly score: number;
  readonly quality: MatchQuality;
  readonly byName: boolean;
}

export const OMR_SETS_LOD: BundleLod = "standard";
const THEME_LOCALE = "en";

const LONGER_NUMBER = 1;
const NUMBER: MatchScores = { exact: 12, prefix: 6, longerNumber: LONGER_NUMBER };
const NAME_WORD: MatchScores = { exact: 10, prefix: 4, longerNumber: LONGER_NUMBER };
const TAG: MatchScores = { exact: 8, prefix: 2, longerNumber: LONGER_NUMBER };
const NAMED_AND_FILED = 3;
const DIGIT = /\d/u;

function lookup(term: QueryTerm): WordLookup {
  const [first = ""] = termWords(term);
  return { word: first, whole: term.kind === "phrase" && term.words.length > 1 };
}

function totalScore({ own, filed }: OwnAndFiledScore, term: QueryTerm): number {
  return term.kind === "word" && own > 0 && filed >= TAG.exact
    ? own + NAMED_AND_FILED
    : Math.max(own, filed);
}

function modelView(file: OmrSetsFile, index: number): OmrModelView {
  const modelFile = file.models.file[index] ?? "";
  const sha256 = file.models.sha256[index] ?? "";
  return {
    item: importRef(sha256),
    file: modelFile,
    variant: file.models.variant[index] || null,
    sha256,
    bytes: file.models.bytes[index] ?? 0,
    url: `${file.baseUrl}${encodeURIComponent(modelFile)}`,
  };
}

function setView(file: OmrSetsFile, set: number, models: ReadonlyArray<OmrModelView>): OmrSetView {
  return {
    number: file.sets.number[set] ?? "",
    name: file.sets.name[set] ?? "",
    year: file.sets.year[set] ?? 0,
    theme: file.themes[file.sets.theme[set] ?? 0] ?? [],
    parts: file.sets.parts[set] ?? 0,
    models,
  };
}

export function pinnedOmrModel(file: OmrSetsFile, sha256: string): PinnedOmrModel | null {
  const index = file.models.sha256.indexOf(sha256);
  if (index < 0) return null;
  const model = modelView(file, index);
  return { set: setView(file, file.models.set[index] ?? 0, [model]), model };
}

function paletteModel(file: OmrSetsFile, index: number): PinnedOmrModel {
  const palette = file.palette;
  const modelFile = palette.file[index] ?? "";
  const sha256 = palette.sha256[index] ?? "";
  const model: OmrModelView = {
    item: importRef(sha256),
    file: modelFile,
    variant: palette.variant[index] || null,
    sha256,
    bytes: 0,
    url: `${file.baseUrl}${encodeURIComponent(modelFile)}`,
  };
  return {
    set: {
      number: palette.set[index] ?? "",
      name: palette.name[index] ?? "",
      year: palette.year[index] ?? 0,
      theme: file.themes[palette.theme[index] ?? 0] ?? [],
      parts: 0,
      models: [model],
    },
    model,
  };
}

export interface ShapeIndex {
  readonly bySha256: (sha256: string) => PinnedOmrModel | null;
  readonly byShape: (shape: string | null) => PinnedOmrModel | null;
}

const shapeIndexes = new WeakMap<OmrSetsFile, ShapeIndex>();

export function shapeIndex(file: OmrSetsFile): ShapeIndex {
  const cached = shapeIndexes.get(file);
  if (cached !== undefined) return cached;
  const palette = file.palette.file.map((_, index) => ({
    shape: file.palette.shape[index] ?? null,
    pinned: paletteModel(file, index),
  }));
  const offered = file.models.sha256.flatMap((sha256, index) => {
    const pinned = pinnedOmrModel(file, sha256);
    return pinned === null ? [] : [{ shape: file.models.shape[index] ?? null, pinned }];
  });
  const bySha = new Map<string, PinnedOmrModel>();
  const byShape = new Map<string, PinnedOmrModel | null>();
  for (const { shape, pinned } of [...palette, ...offered]) {
    bySha.set(pinned.model.sha256, pinned);
    if (shape === null) continue;
    const seen = byShape.get(shape);
    if (seen === undefined) byShape.set(shape, pinned);
    else if (seen !== null && seen.set.number !== pinned.set.number) byShape.set(shape, null);
  }
  const index: ShapeIndex = {
    bySha256: (sha256) => bySha.get(sha256) ?? null,
    byShape: (shape) => (shape === null ? null : (byShape.get(shape) ?? null)),
  };
  shapeIndexes.set(file, index);
  return index;
}

export function omrModelTitle(set: OmrSetView, model: OmrModelView): string {
  return `${set.number} ${set.name}${model.variant === null ? "" : `, ${model.variant}`}`;
}

export function omrModelLabel({ set, model }: PinnedOmrModel): string {
  return `${omrModelTitle(set, model)} (${set.year})`;
}

export class OmrSetIndex {
  private readonly sets: ReadonlyArray<OmrSetView>;
  private readonly numberText: string[] = [];
  private readonly nameText: string[] = [];
  private readonly tagText: string[] = [];
  private readonly nameStems: string[] = [];
  private readonly tagStems: string[] = [];
  private readonly themeChoices = new Map<string, ReadonlyArray<OmrThemeChoice>>();
  private readonly nameWords: Uint16Array;
  private readonly words = new WordIndex();
  private spelling: Vocabulary | null = null;
  readonly modelled: number;

  constructor(file: OmrSetsFile) {
    const count = file.sets.number.length;
    const models: OmrModelView[][] = Array.from({ length: count }, () => []);
    file.models.file.forEach((_, index) => {
      models[file.models.set[index] ?? 0]?.push(modelView(file, index));
    });
    this.sets = models.map((own, i) => setView(file, i, own));
    this.nameWords = new Uint16Array(count);
    this.modelled = models.filter((own) => own.length > 0).length;
  }

  get searchable(): boolean {
    return this.numberText.length === this.sets.length;
  }

  indexForSearch(count: number): void {
    const end = Math.min(this.sets.length, this.numberText.length + count);
    for (let i = this.numberText.length; i < end; i++) {
      const set = this.sets[i];
      if (set === undefined) break;
      const ownName = searchWords(set.name);
      const tags = [
        String(set.year),
        ...set.theme.flatMap(searchWords),
        ...set.models.flatMap((model) => searchWords(model.variant ?? "")),
      ];
      this.numberText.push(spaced(searchWords(set.number)));
      this.nameText.push(spaced(ownName));
      this.tagText.push(spaced(tags));
      this.nameStems.push(
        spaced(withSpellingsAndStems(withSizeForms([...ownName, ...joinedWords(set.name)]))),
      );
      this.tagStems.push(
        spaced(withSpellingsAndStems([...tags, ...set.theme.flatMap(joinedWords)])),
      );
      this.nameWords[i] = ownName.length;
      this.words.add(i, this.numberText[i] ?? "");
      this.words.add(i, this.nameStems[i] ?? "");
      this.words.add(i, this.tagStems[i] ?? "");
    }
  }

  get size(): number {
    return this.sets.length;
  }

  themes(within: ReadonlyArray<string>): ReadonlyArray<OmrThemeChoice> {
    const key = JSON.stringify(within);
    const known = this.themeChoices.get(key);
    if (known !== undefined) return known;
    const choices = this.countedThemes(within);
    this.themeChoices.set(key, choices);
    return choices;
  }

  private countedThemes(within: ReadonlyArray<string>): ReadonlyArray<OmrThemeChoice> {
    const depth = within.length;
    const choices = new Map<string, { sets: number; modelled: number }>();
    for (const set of this.sets) {
      const name = set.theme[depth];
      if (name === undefined || !inTheme(set, within)) continue;
      const choice = choices.get(name) ?? { sets: 0, modelled: 0 };
      choice.sets++;
      if (set.models.length > 0) choice.modelled++;
      choices.set(name, choice);
    }
    return [...choices]
      .map(([name, counts]) => ({ theme: [...within, name], ...counts }))
      .toSorted((a, b) => (a.theme.at(-1) ?? "").localeCompare(b.theme.at(-1) ?? "", THEME_LOCALE));
  }

  browse(filter: OmrSetFilter, limit: number, inCatalog: ReadonlySet<string>): OmrSetMatches {
    const found: OmrSetHit[] = [];
    let withoutModel = 0;
    for (const set of this.sets) {
      if (!inTheme(set, filter.theme)) continue;
      const models = this.offered(set.models, inCatalog);
      if (models === null) continue;
      if (models.length === 0 && filter.modelledOnly) {
        withoutModel++;
        continue;
      }
      found.push({ ...set, models, quality: "exact" });
    }
    found.sort(byNewestModelledFirst);
    return { hits: found.slice(0, limit), total: found.length, withoutModel };
  }

  private offered(
    own: ReadonlyArray<OmrModelView>,
    inCatalog: ReadonlySet<string>,
  ): ReadonlyArray<OmrModelView> | null {
    if (own.length === 0) return own;
    const models = own.filter((model) => !inCatalog.has(model.item));
    return models.length === 0 ? null : models;
  }

  search(
    query: LibraryQuery,
    limit: number,
    inCatalog: ReadonlySet<string>,
    filter: OmrSetFilter = ANY_OMR_SET,
  ): OmrSetMatches {
    if (!query.includesAnything) return { hits: [], total: 0, withoutModel: 0 };
    this.indexForSearch(this.sets.length);
    const { ranked, withoutModel } = this.withCompounds(query, inCatalog, filter);
    return {
      hits: ranked.slice(0, limit).flatMap(({ set, models, quality, identified, namedInFull }) => {
        const view = this.sets[set];
        if (view === undefined) return [];
        return [
          {
            ...view,
            models,
            quality,
            ...(identified ? { identified } : {}),
            ...(namedInFull ? { namedInFull } : {}),
          },
        ];
      }),
      total: ranked.length,
      withoutModel,
    };
  }

  private ranked(
    terms: ReadonlyArray<QueryTerm>,
    inCatalog: ReadonlySet<string>,
    filter: OmrSetFilter,
  ): RankedSets {
    const ranked: Ranked[] = [];
    const words = terms.filter((term) => !term.negated).flatMap(termWords);
    const typed = new Set(words);
    const repeated = typed.size < words.length;
    let withoutModel = 0;
    const included = terms.filter((term) => !term.negated);
    for (const i of this.words.rowsWithEvery(included.map(lookup))) {
      const set = this.sets[i];
      if (set === undefined || !inTheme(set, filter.theme)) continue;
      const models = this.offered(set.models, inCatalog);
      if (models === null) continue;
      const scored = this.score(i, terms);
      if (scored === null) continue;
      if (models.length === 0 && filter.modelledOnly) {
        withoutModel++;
        continue;
      }
      const { score, quality, byName } = scored;
      const namedInFull = byName && !repeated && typed.size === this.nameWords[i];
      const identified =
        quality === "named" && ((namedInFull && typed.size > 1) || this.numbered(i, typed));
      ranked.push({ set: i, score, quality, models, identified, namedInFull });
    }
    ranked.sort(
      (a, b) =>
        Number(b.models.length > 0) - Number(a.models.length > 0) ||
        Number(b.namedInFull) - Number(a.namedInFull) ||
        b.score - a.score ||
        (this.nameWords[a.set] ?? 0) - (this.nameWords[b.set] ?? 0) ||
        a.set - b.set,
    );
    return { ranked, withoutModel };
  }

  private withCompounds(
    query: LibraryQuery,
    inCatalog: ReadonlySet<string>,
    filter: OmrSetFilter,
  ): RankedSets {
    const asTyped = this.ranked(query.terms, inCatalog, filter);
    const compounded = query.compounds.map((terms) => this.ranked(terms, inCatalog, filter));
    const joined = compounded.flatMap(({ ranked }) => ranked);
    const withoutModel = Math.max(
      asTyped.withoutModel,
      ...compounded.map((found) => found.withoutModel),
    );
    return { ranked: joinedAfterWhole(asTyped.ranked, joined, ({ set }) => set), withoutModel };
  }

  coverage(words: ReadonlyArray<WordLookup>): ReadonlyMap<number, number> {
    return tallied(this.words.covered(words));
  }

  vocabulary(): Vocabulary {
    this.spelling ??= new Vocabulary(this.words.uses());
    return this.spelling;
  }

  private numbered(index: number, typed: ReadonlySet<string>): boolean {
    const number = this.numberText[index] ?? "";
    return [...typed].some((word) => DIGIT.test(word) && number.startsWith(spaced([word])));
  }

  private termScore(index: number, term: QueryTerm): OwnAndFiledScore {
    const numbers = this.numberText[index] ?? "";
    const name = this.nameText[index] ?? "";
    const tags = this.tagText[index] ?? "";
    switch (term.kind) {
      case "word":
        return {
          own: Math.max(
            textScore(numbers, term.word, NUMBER),
            textScore(this.nameStems[index] ?? "", term.word, NAME_WORD),
          ),
          filed: textScore(this.tagStems[index] ?? "", term.word, TAG),
        };
      case "number":
        return { own: textScore(numbers, term.number, NUMBER), filed: 0 };
      case "phrase":
        return {
          own: phraseScore(name, term.words, NAME_WORD),
          filed: phraseScore(tags, term.words, TAG),
        };
      default: {
        const unhandled: never = term;
        throw new Error(`unhandled query term ${String(unhandled)}`);
      }
    }
  }

  private score(index: number, terms: ReadonlyArray<QueryTerm>): Scored | null {
    let score = 0;
    let quality: MatchQuality = "named";
    let byName = true;
    for (const term of terms) {
      const scores = this.termScore(index, term);
      const own = totalScore(scores, term);
      if (term.negated ? own > 0 : own === 0) return null;
      if (term.negated) continue;
      score += own;
      const words = term.kind === "phrase" ? Math.max(term.words.length, 1) : 1;
      quality = weaker(quality, ownOrFiledQuality(scores, words, NAME_WORD, TAG));
      byName &&= this.inName(index, term);
    }
    return score > 0 ? { score, quality, byName } : null;
  }

  private inName(index: number, term: QueryTerm): boolean {
    switch (term.kind) {
      case "word":
        return textScore(this.nameStems[index] ?? "", term.word, NAME_WORD) === NAME_WORD.exact;
      case "phrase":
        return phraseScore(this.nameText[index] ?? "", term.words, NAME_WORD) > 0;
      case "number":
        return false;
      default: {
        const unhandled: never = term;
        throw new Error(`unhandled query term ${String(unhandled)}`);
      }
    }
  }
}
