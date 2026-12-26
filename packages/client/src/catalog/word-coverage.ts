import type { Vocabulary } from "./spelling.ts";
import type { WordLookup } from "./word-index.ts";

export interface WordSource {
  readonly size: number;
  coverage(words: ReadonlyArray<WordLookup>): ReadonlyMap<number, number>;
  vocabulary(): Vocabulary;
}

export function covers(terms: number, nth: number): boolean {
  return (terms & (1 << nth)) !== 0;
}

export function totalCoverage(
  words: ReadonlyArray<WordLookup>,
  sources: ReadonlyArray<WordSource>,
): ReadonlyMap<number, number> {
  const total = new Map<number, number>();
  for (const source of sources) {
    for (const [terms, rows] of source.coverage(words)) {
      total.set(terms, (total.get(terms) ?? 0) + rows);
    }
  }
  return total;
}

export function rowsCovering(coverage: ReadonlyMap<number, number>, nth: number): number {
  let rows = 0;
  for (const [terms, count] of coverage) if (covers(terms, nth)) rows += count;
  return rows;
}
