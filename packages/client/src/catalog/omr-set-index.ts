import type { BundleLod, OmrSetsFile } from "@brr/schema/bundle";
import { importRef } from "@brr/schema/world";
import type { LibraryQuery, QueryTerm } from "./library-query.ts";
import {
  phraseScore,
  scoredQuality,
  searchWords,
  spaced,
  weaker,
  withStems,
  type MatchQuality,
  type MatchScores,
} from "./search-text.ts";
import { namedAndFiledScores, WordIndex } from "./word-index.ts";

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
}

interface ScoredTerm {
  readonly term: QueryTerm;
  readonly scores: Uint16Array;
}

interface Scored {
  readonly score: number;
  readonly quality: MatchQuality;
}

export const OMR_SETS_LOD: BundleLod = "standard";
const THEME_LOCALE = "en";

const LONGER_NUMBER = 1;
const NUMBER: MatchScores = { exact: 12, prefix: 6, longerNumber: LONGER_NUMBER };
const NAME_WORD: MatchScores = { exact: 10, prefix: 4, longerNumber: LONGER_NUMBER };
const TAG: MatchScores = { exact: 8, prefix: 2, longerNumber: LONGER_NUMBER };
const NAMED_AND_FILED = 3;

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

export function omrModelTitle(set: OmrSetView, model: OmrModelView): string {
  return `${set.number} ${set.name}${model.variant === null ? "" : `, ${model.variant}`}`;
}

export function omrModelLabel({ set, model }: PinnedOmrModel): string {
  return `${omrModelTitle(set, model)} (${set.year})`;
}

export class OmrSetIndex {
  private readonly sets: ReadonlyArray<OmrSetView>;
  private readonly numberIndex = new WordIndex();
  private readonly nameWordIndex = new WordIndex();
  private readonly tagWordIndex = new WordIndex();
  private readonly nameText: string[] = [];
  private readonly tagText: string[] = [];
  private readonly themeChoices = new Map<string, ReadonlyArray<OmrThemeChoice>>();
  private readonly nameWords: Uint16Array;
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
    return this.nameText.length === this.sets.length;
  }

  indexForSearch(count: number): void {
    const end = Math.min(this.sets.length, this.nameText.length + count);
    for (let i = this.nameText.length; i < end; i++) {
      const set = this.sets[i];
      if (set === undefined) break;
      const ownName = searchWords(set.name);
      const tags = [
        String(set.year),
        ...set.theme.flatMap(searchWords),
        ...set.models.flatMap((model) => searchWords(model.variant ?? "")),
      ];
      this.numberIndex.add(i, searchWords(set.number));
      this.nameText.push(spaced(ownName));
      this.tagText.push(spaced(tags));
      this.nameWordIndex.add(i, withStems(ownName));
      this.tagWordIndex.add(i, withStems(tags));
      this.nameWords[i] = ownName.length;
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
    const terms = query.terms.map((term) => ({ term, scores: this.termScores(term) }));
    const ranked: Ranked[] = [];
    let withoutModel = 0;
    for (let i = 0; i < this.sets.length; i++) {
      const scored = this.score(i, terms);
      if (scored === null) continue;
      const set = this.sets[i];
      if (set === undefined || !inTheme(set, filter.theme)) continue;
      const models = this.offered(set.models, inCatalog);
      if (models === null) continue;
      if (models.length === 0 && filter.modelledOnly) {
        withoutModel++;
        continue;
      }
      ranked.push({ set: i, ...scored, models });
    }
    ranked.sort(
      (a, b) =>
        Number(b.models.length > 0) - Number(a.models.length > 0) ||
        b.score - a.score ||
        (this.nameWords[a.set] ?? 0) - (this.nameWords[b.set] ?? 0) ||
        a.set - b.set,
    );
    return {
      hits: ranked.slice(0, limit).flatMap(({ set, models, quality }) => {
        const view = this.sets[set];
        return view ? [{ ...view, models, quality }] : [];
      }),
      total: ranked.length,
      withoutModel,
    };
  }

  private termScores(term: QueryTerm): Uint16Array {
    const own = new Uint16Array(this.sets.length);
    switch (term.kind) {
      case "word": {
        const tags = new Uint16Array(this.sets.length);
        this.numberIndex.raiseScores(term.word, NUMBER, own);
        this.nameWordIndex.raiseScores(term.word, NAME_WORD, own);
        this.tagWordIndex.raiseScores(term.word, TAG, tags);
        return namedAndFiledScores(own, tags, TAG.exact, NAMED_AND_FILED);
      }
      case "number":
        this.numberIndex.raiseScores(term.number, NUMBER, own);
        return own;
      case "phrase":
        return own.map((_, index) =>
          Math.max(
            phraseScore(this.nameText[index] ?? "", term.words, NAME_WORD),
            phraseScore(this.tagText[index] ?? "", term.words, TAG),
          ),
        );
      default: {
        const unhandled: never = term;
        throw new Error(`unhandled query term ${String(unhandled)}`);
      }
    }
  }

  private score(index: number, terms: ReadonlyArray<ScoredTerm>): Scored | null {
    let score = 0;
    let quality: MatchQuality = "exact";
    for (const { term, scores } of terms) {
      const own = scores[index] ?? 0;
      if (term.negated ? own > 0 : own === 0) return null;
      if (term.negated) continue;
      score += own;
      const words = term.kind === "phrase" ? Math.max(term.words.length, 1) : 1;
      quality = weaker(quality, scoredQuality(own / words, TAG.exact, TAG.prefix));
    }
    return score > 0 ? { score, quality } : null;
  }
}
