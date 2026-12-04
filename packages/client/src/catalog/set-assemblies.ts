import type { DirectAssembly } from "@brr/domain";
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

  constructor(private readonly assemblies: ReadonlyArray<SetAssemblyView>) {
    this.titleText = assemblies.map(({ title }) => spaced(searchWords(title)));
    this.titleStems = assemblies.map(({ title }) => spaced(withStems(searchWords(title))));
    this.setText = assemblies.map(({ setLabel }) => spaced(searchWords(setLabel)));
    this.setStems = assemblies.map(({ setLabel }) => spaced(withStems(searchWords(setLabel))));
  }

  get size(): number {
    return this.assemblies.length;
  }

  search(query: LibraryQuery): ReadonlyArray<SetAssemblyHit> {
    if (!query.includesAnything) return [];
    const hits: Array<SetAssemblyHit & { readonly score: number }> = [];
    this.assemblies.forEach((assembly, index) => {
      let score = 0;
      let quality: MatchQuality = "exact";
      for (const term of query.terms) {
        const own = this.termScore(index, term);
        if (term.negated ? own > 0 : own === 0) return;
        if (term.negated) continue;
        score += own;
        const words = term.kind === "phrase" ? Math.max(term.words.length, 1) : 1;
        quality = weaker(quality, scoredQuality(own / words, SET_WORD.exact, SET_WORD.prefix));
      }
      if (score > 0) hits.push({ assembly, quality, score });
    });
    return hits
      .toSorted((a, b) => b.score - a.score || a.assembly.title.localeCompare(b.assembly.title))
      .map(({ assembly, quality }) => ({ assembly, quality }));
  }

  private termScore(index: number, term: QueryTerm): number {
    switch (term.kind) {
      case "word":
        return Math.max(
          textScore(this.titleStems[index] ?? "", term.word, TITLE_WORD),
          textScore(this.setStems[index] ?? "", term.word, SET_WORD),
        );
      case "number":
        return Math.max(
          textScore(this.titleText[index] ?? "", term.number, TITLE_WORD),
          textScore(this.setText[index] ?? "", term.number, SET_WORD),
        );
      case "phrase":
        return Math.max(
          phraseScore(this.titleText[index] ?? "", term.words, TITLE_WORD),
          phraseScore(this.setText[index] ?? "", term.words, SET_WORD),
        );
      default: {
        const unhandled: never = term;
        throw new Error(`unhandled query term ${String(unhandled)}`);
      }
    }
  }
}
