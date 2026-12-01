import type { BundleLod, OmrSetsFile } from "@brr/schema/bundle";
import { importRef } from "@brr/schema/world";
import type { LibraryQuery, QueryTerm } from "./library-query.ts";
import { phraseScore, searchWords, spaced, textScore, type MatchScores } from "./search-text.ts";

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

export interface OmrSetMatches {
  readonly hits: ReadonlyArray<OmrSetView>;
  readonly total: number;
}

export interface PinnedOmrModel {
  readonly set: OmrSetView;
  readonly model: OmrModelView;
}

interface Ranked {
  readonly set: number;
  readonly score: number;
  readonly models: ReadonlyArray<OmrModelView>;
}

export const OMR_SETS_LOD: BundleLod = "standard";

const LONGER_NUMBER = 1;
const NUMBER: MatchScores = { exact: 12, prefix: 6, longerNumber: LONGER_NUMBER };
const NAME_WORD: MatchScores = { exact: 10, prefix: 4, longerNumber: LONGER_NUMBER };
const TAG: MatchScores = { exact: 8, prefix: 2, longerNumber: LONGER_NUMBER };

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
  private readonly numberText: ReadonlyArray<string>;
  private readonly nameText: ReadonlyArray<string>;
  private readonly tagText: ReadonlyArray<string>;
  private readonly nameWords: Uint16Array;
  readonly modelled: number;

  constructor(file: OmrSetsFile) {
    const count = file.sets.number.length;
    const models: OmrModelView[][] = Array.from({ length: count }, () => []);
    file.models.file.forEach((_, index) => {
      models[file.models.set[index] ?? 0]?.push(modelView(file, index));
    });
    const sets: OmrSetView[] = [];
    const numberText: string[] = [];
    const nameText: string[] = [];
    const tagText: string[] = [];
    this.nameWords = new Uint16Array(count);
    for (let i = 0; i < count; i++) {
      const set = setView(file, i, models[i] ?? []);
      const ownName = searchWords(set.name);
      sets.push(set);
      numberText.push(spaced(searchWords(set.number)));
      nameText.push(spaced(ownName));
      tagText.push(
        spaced([
          String(set.year),
          ...set.theme.flatMap(searchWords),
          ...set.models.flatMap((model) => searchWords(model.variant ?? "")),
        ]),
      );
      this.nameWords[i] = ownName.length;
    }
    this.sets = sets;
    this.numberText = numberText;
    this.nameText = nameText;
    this.tagText = tagText;
    this.modelled = models.filter((own) => own.length > 0).length;
  }

  get size(): number {
    return this.sets.length;
  }

  search(query: LibraryQuery, limit: number, inCatalog: ReadonlySet<string>): OmrSetMatches {
    if (!query.includesAnything) return { hits: [], total: 0 };
    const ranked: Ranked[] = [];
    for (let i = 0; i < this.sets.length; i++) {
      const own = this.sets[i]?.models ?? [];
      const models = own.length === 0 ? own : own.filter((model) => !inCatalog.has(model.item));
      if (own.length > 0 && models.length === 0) continue;
      const score = this.score(i, query.terms);
      if (score > 0) ranked.push({ set: i, score, models });
    }
    ranked.sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.models.length > 0) - Number(a.models.length > 0) ||
        (this.nameWords[a.set] ?? 0) - (this.nameWords[b.set] ?? 0) ||
        a.set - b.set,
    );
    return {
      hits: ranked.slice(0, limit).flatMap(({ set, models }) => {
        const view = this.sets[set];
        return view ? [{ ...view, models }] : [];
      }),
      total: ranked.length,
    };
  }

  private termScore(index: number, term: QueryTerm): number {
    const numbers = this.numberText[index] ?? "";
    const name = this.nameText[index] ?? "";
    const tags = this.tagText[index] ?? "";
    switch (term.kind) {
      case "word":
        return Math.max(
          textScore(numbers, term.word, NUMBER),
          textScore(name, term.word, NAME_WORD),
          textScore(tags, term.word, TAG),
        );
      case "number":
        return textScore(numbers, term.number, NUMBER);
      case "phrase":
        return Math.max(
          phraseScore(name, term.words, NAME_WORD),
          phraseScore(tags, term.words, TAG),
        );
      default: {
        const unhandled: never = term;
        throw new Error(`unhandled query term ${String(unhandled)}`);
      }
    }
  }

  private score(index: number, terms: ReadonlyArray<QueryTerm>): number {
    let score = 0;
    for (const term of terms) {
      const own = this.termScore(index, term);
      if (term.negated ? own > 0 : own === 0) return 0;
      score += own;
    }
    return score;
  }
}
