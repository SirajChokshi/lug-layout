import type { LibraryQuery } from "./library-query.ts";
import { stem } from "./search-text.ts";
import { rowsCovering, totalCoverage, type WordSource } from "./word-coverage.ts";

type Spelling = ReadonlyArray<string>;

const MOST_WORDS = 12;
const MOST_SPELLINGS = 31;
const RESPELT_AT_ONCE = 2;
const SPELLINGS = 3;

function fewestWordsFirst(a: Spelling, b: Spelling): number {
  return a.length - b.length;
}

function spellingsOf(typed: string, sources: ReadonlyArray<WordSource>): ReadonlyArray<Spelling> {
  const split = sources
    .flatMap((source): ReadonlyArray<Spelling> => {
      const words = source.vocabulary().split(typed);
      return words === null ? [] : [words.map(stem)];
    })
    .toSorted(fewestWordsFirst)
    .slice(0, 1);
  const near = sources
    .flatMap((source) =>
      source
        .vocabulary()
        .near(typed)
        .map(({ word, distance, uses }) => ({ word, distance, share: uses / source.size })),
    )
    .toSorted((a, b) => a.distance - b.distance || b.share - a.share)
    .map(({ word }) => word);
  return [...split, ...[...new Set(near)].slice(0, SPELLINGS).map((word) => [word])];
}

function choices(
  spelt: ReadonlyArray<ReadonlyArray<Spelling>>,
): ReadonlyArray<ReadonlyArray<Spelling>> {
  const open = spelt.filter((options) => options.length > 1).length <= RESPELT_AT_ONCE;
  let chosen: ReadonlyArray<ReadonlyArray<Spelling>> = [[]];
  for (const options of spelt) {
    const offered = open ? options : options.slice(0, 1);
    chosen = chosen.flatMap((before) => offered.map((option) => [...before, option]));
  }
  return chosen;
}

interface HeldWords {
  rowsWith(word: string): number;
  inOneRow(words: ReadonlyArray<string>): boolean;
}

function heldWords(
  words: ReadonlyArray<string>,
  whole: boolean,
  sources: ReadonlyArray<WordSource>,
): HeldWords {
  const asked = [...new Set(words)];
  const bitOf = new Map(asked.map((word, bit) => [word, bit]));
  const coverage = totalCoverage(
    asked.map((word) => ({ word, whole })),
    sources,
  );
  const held = [...coverage.keys()];
  return {
    rowsWith: (word) => rowsCovering(coverage, bitOf.get(word) ?? 0),
    inOneRow: (together) => {
      const wanted = together.reduce((bits, word) => bits | (1 << (bitOf.get(word) ?? 0)), 0);
      return held.some((terms) => (terms & wanted) === wanted);
    },
  };
}

function sameWords(chosen: ReadonlyArray<Spelling>, words: ReadonlyArray<string>): boolean {
  return chosen.every((spelling, nth) => spelling.length === 1 && spelling[0] === words[nth]);
}

export interface Respelling {
  readonly respellsKnown: boolean;
}

export function respelling(
  query: LibraryQuery,
  sources: ReadonlyArray<WordSource>,
  { respellsKnown }: Respelling,
): LibraryQuery | null {
  const { words } = query;
  if (words.length === 0 || words.length > MOST_WORDS) return null;
  const typed = heldWords(words, true, sources);
  const spelt = words.map((word): ReadonlyArray<Spelling> => {
    const known = typed.rowsWith(word) > 0;
    if (known && !respellsKnown) return [[word]];
    const others = spellingsOf(word, sources);
    return known ? [[word], ...others] : [...others, [word]];
  });
  const offered = [...new Set(spelt.flat(2))];
  if (offered.length === words.length || offered.length > MOST_SPELLINGS) return null;
  const held = heldWords(offered, true, sources);
  const found = choices(spelt).find(
    (chosen) => !sameWords(chosen, words) && held.inOneRow(chosen.flat()),
  );
  return found === undefined ? null : query.withWords(found);
}

export function understoodQuery(
  query: LibraryQuery,
  sources: ReadonlyArray<WordSource>,
  correct = true,
): LibraryQuery {
  const understood = correct ? correctedQuery(query, sources) : query;
  const words = [
    ...new Set(
      [understood.terms, ...understood.compounds].flatMap((terms) =>
        terms.flatMap((term) => (term.kind === "word" && !term.negated ? [term.word] : [])),
      ),
    ),
  ];
  if (words.length === 0 || words.length > MOST_WORDS * 2) return understood;
  const whole = heldWords(words, true, sources);
  const vocabularies = sources.map((source) => source.vocabulary());
  return understood.withKnownWords(
    new Set(words.filter((word) => whole.rowsWith(word) > 0)),
    (word) => vocabularies.some((vocabulary) => vocabulary.has(word)),
  );
}

function correctedQuery(query: LibraryQuery, sources: ReadonlyArray<WordSource>): LibraryQuery {
  const { words } = query;
  if (words.length === 0 || words.length > MOST_WORDS) return query;
  const readings = [words, ...query.joinedWords];
  const started = heldWords(readings.flat(), false, sources);
  if (readings.some((reading) => started.inOneRow(reading))) return query;
  const respelt = respelling(query, sources, { respellsKnown: false });
  if (respelt !== null) return respelt;
  const typed = heldWords(words, true, sources);
  return query.withWords(
    words.map((word) => {
      const [nearest = [word]] = typed.rowsWith(word) > 0 ? [] : spellingsOf(word, sources);
      return nearest;
    }),
  );
}
