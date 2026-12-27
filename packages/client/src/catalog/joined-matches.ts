import { qualityRank, type MatchQuality } from "./search-text.ts";

const WHOLE_WORDS = qualityRank("exact");

export function joinedAfterWhole<M extends { readonly quality: MatchQuality }>(
  asTyped: ReadonlyArray<M>,
  joined: ReadonlyArray<M>,
  keyOf: (match: M) => number,
): ReadonlyArray<M> {
  if (joined.length === 0) return asTyped;
  const whole = asTyped.filter(({ quality }) => qualityRank(quality) >= WHOLE_WORDS);
  const found = new Map<number, M>();
  for (const match of [...whole, ...joined, ...asTyped]) {
    if (!found.has(keyOf(match))) found.set(keyOf(match), match);
  }
  return [...found.values()];
}
