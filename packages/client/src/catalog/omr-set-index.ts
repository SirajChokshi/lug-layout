import type { BundleLod, OmrSetsFile } from "@brr/schema/bundle";
import { importRef } from "@brr/schema/world";
import type { LibraryQuery, QueryTerm } from "./library-query.ts";
import {
  phraseScore,
  scoredQuality,
  searchWords,
  spaced,
  textScore,
  weaker,
  withStems,
  type MatchQuality,
  type MatchScores,
} from "./search-text.ts";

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

interface Scored {
  readonly score: number;
  readonly quality: MatchQuality;
}

export const OMR_SETS_LOD: BundleLod = "standard";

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
  private readonly numberText: ReadonlyArray<string>;
  private readonly nameText: ReadonlyArray<string>;
  private readonly tagText: ReadonlyArray<string>;
  private readonly nameStems: ReadonlyArray<string>;
  private readonly tagStems: ReadonlyArray<string>;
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
    const nameStems: string[] = [];
    const tagStems: string[] = [];
    this.nameWords = new Uint16Array(count);
    for (let i = 0; i < count; i++) {
      const set = setView(file, i, models[i] ?? []);
      const ownName = searchWords(set.name);
      sets.push(set);
      numberText.push(spaced(searchWords(set.number)));
      const tags = [
        String(set.year),
        ...set.theme.flatMap(searchWords),
        ...set.models.flatMap((model) => searchWords(model.variant ?? "")),
      ];
      nameText.push(spaced(ownName));
      tagText.push(spaced(tags));
      nameStems.push(spaced(withStems(ownName)));
      tagStems.push(spaced(withStems(tags)));
      this.nameWords[i] = ownName.length;
    }
    this.sets = sets;
    this.numberText = numberText;
    this.nameText = nameText;
    this.tagText = tagText;
    this.nameStems = nameStems;
    this.tagStems = tagStems;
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
      const scored = this.score(i, query.terms);
      if (scored !== null) ranked.push({ set: i, ...scored, models });
    }
    ranked.sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.models.length > 0) - Number(a.models.length > 0) ||
        (this.nameWords[a.set] ?? 0) - (this.nameWords[b.set] ?? 0) ||
        a.set - b.set,
    );
    return {
      hits: ranked.slice(0, limit).flatMap(({ set, models, quality }) => {
        const view = this.sets[set];
        return view ? [{ ...view, models, quality }] : [];
      }),
      total: ranked.length,
    };
  }

  private termScore(index: number, term: QueryTerm): number {
    const numbers = this.numberText[index] ?? "";
    const name = this.nameText[index] ?? "";
    const tags = this.tagText[index] ?? "";
    switch (term.kind) {
      case "word": {
        const own = Math.max(
          textScore(numbers, term.word, NUMBER),
          textScore(this.nameStems[index] ?? "", term.word, NAME_WORD),
        );
        const tag = textScore(this.tagStems[index] ?? "", term.word, TAG);
        return own > 0 && tag >= TAG.exact ? own + NAMED_AND_FILED : Math.max(own, tag);
      }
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

  private score(index: number, terms: ReadonlyArray<QueryTerm>): Scored | null {
    let score = 0;
    let quality: MatchQuality = "exact";
    for (const term of terms) {
      const own = this.termScore(index, term);
      if (term.negated ? own > 0 : own === 0) return null;
      if (term.negated) continue;
      score += own;
      const words = term.kind === "phrase" ? Math.max(term.words.length, 1) : 1;
      quality = weaker(quality, scoredQuality(own / words, TAG.exact, TAG.prefix));
    }
    return score > 0 ? { score, quality } : null;
  }
}
