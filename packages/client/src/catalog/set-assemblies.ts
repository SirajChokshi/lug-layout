import type { DirectAssembly } from "@brr/domain";
import type { LibraryQuery, QueryTerm } from "./library-query.ts";
import {
  ownOrFiledQuality,
  phraseScore,
  searchWords,
  spaced,
  textScore,
  weaker,
  withSizeForms,
  withStems,
  type MatchQuality,
  type MatchScores,
  type OwnAndFiledScore,
} from "./search-text.ts";
import { Vocabulary } from "./spelling.ts";
import { tallied, termsHeld, type WordLookup } from "./word-index.ts";

export interface SetAssemblies {
  readonly sha256: string;
  readonly listed: ReadonlyArray<DirectAssembly>;
}

export interface SetAssemblyView {
  readonly item: string;
  readonly set: string;
  readonly setLabel: string;
  readonly name: string;
  readonly title: string;
  readonly parts: number;
}

export interface SetAssemblyHit {
  readonly assembly: SetAssemblyView;
  readonly quality: MatchQuality;
}

export interface AssemblySet {
  readonly id: string;
  readonly label: string;
  readonly assemblies?: SetAssemblies;
}

const LDRAW_EXTENSION = /\.(?:ldr|dat|mpd)$/iu;
const LONGER_NUMBER = 1;
const SPACE = " ";
const TITLE_WORD: MatchScores = { exact: 10, prefix: 4, longerNumber: LONGER_NUMBER };
const SET_WORD: MatchScores = { exact: 8, prefix: 2, longerNumber: LONGER_NUMBER };

export function assemblyItemId(set: string, name: string): string {
  return `${set}/${name}`;
}

export function assemblyTitle(name: string): string {
  return name.replace(LDRAW_EXTENSION, "");
}

export function assemblyFromSetLabel(title: string, setLabel: string): string {
  return `${title}, from ${setLabel}`;
}

export function assembliesOf(sets: ReadonlyArray<AssemblySet>): ReadonlyArray<SetAssemblyView> {
  return sets.flatMap(({ id, label, assemblies }) => {
    if (assemblies === undefined) return [];
    return assemblies.listed.map(({ name, parts }) => ({
      item: assemblyItemId(id, name),
      set: id,
      setLabel: label,
      name,
      title: assemblyTitle(name),
      parts,
    }));
  });
}

export class AssemblyIndex {
  private readonly titleText: ReadonlyArray<string>;
  private readonly titleStems: ReadonlyArray<string>;
  private readonly setText: ReadonlyArray<string>;
  private readonly setStems: ReadonlyArray<string>;
  private spelling: Vocabulary | null = null;

  constructor(private readonly assemblies: ReadonlyArray<SetAssemblyView>) {
    this.titleText = assemblies.map(({ title }) => spaced(searchWords(title)));
    this.titleStems = assemblies.map(({ title }) =>
      spaced(withStems(withSizeForms(searchWords(title)))),
    );
    this.setText = assemblies.map(({ setLabel }) => spaced(searchWords(setLabel)));
    this.setStems = assemblies.map(({ setLabel }) =>
      spaced(withStems(withSizeForms(searchWords(setLabel)))),
    );
  }

  get size(): number {
    return this.assemblies.length;
  }

  coverage(words: ReadonlyArray<WordLookup>): ReadonlyMap<number, number> {
    return tallied(
      this.titleStems.map((title, index) =>
        termsHeld([title.split(SPACE), (this.setStems[index] ?? "").split(SPACE)], words),
      ),
    );
  }

  vocabulary(): Vocabulary {
    this.spelling ??= Vocabulary.counting(this.titleStems.map((title) => title.split(SPACE)));
    return this.spelling;
  }

  search(query: LibraryQuery): ReadonlyArray<SetAssemblyHit> {
    if (!query.includesAnything) return [];
    const hits: Array<SetAssemblyHit & { readonly score: number }> = [];
    this.assemblies.forEach((assembly, index) => {
      let score = 0;
      let quality: MatchQuality = "named";
      for (const term of query.terms) {
        const scores = this.termScore(index, term);
        const best = Math.max(scores.own, scores.filed);
        if (term.negated ? best > 0 : best === 0) return;
        if (term.negated) continue;
        score += best;
        const words = term.kind === "phrase" ? Math.max(term.words.length, 1) : 1;
        quality = weaker(quality, ownOrFiledQuality(scores, words, TITLE_WORD, SET_WORD));
      }
      if (score > 0) hits.push({ assembly, quality, score });
    });
    return hits
      .toSorted((a, b) => b.score - a.score || a.assembly.title.localeCompare(b.assembly.title))
      .map(({ assembly, quality }) => ({ assembly, quality }));
  }

  private termScore(index: number, term: QueryTerm): OwnAndFiledScore {
    switch (term.kind) {
      case "word":
        return {
          own: textScore(this.titleStems[index] ?? "", term.word, TITLE_WORD),
          filed: textScore(this.setStems[index] ?? "", term.word, SET_WORD),
        };
      case "number":
        return {
          own: textScore(this.titleText[index] ?? "", term.number, TITLE_WORD),
          filed: textScore(this.setText[index] ?? "", term.number, SET_WORD),
        };
      case "phrase":
        return {
          own: phraseScore(this.titleText[index] ?? "", term.words, TITLE_WORD),
          filed: phraseScore(this.setText[index] ?? "", term.words, SET_WORD),
        };
      default: {
        const unhandled: never = term;
        throw new Error(`unhandled query term ${String(unhandled)}`);
      }
    }
  }
}
