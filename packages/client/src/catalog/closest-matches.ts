import { rankedRows, type CatalogRow, type RankedSources } from "./catalog-results.ts";
import { wordSources, type CatalogIndexes } from "./catalog-words.ts";
import type { LibraryPartHit } from "./library-part-index.ts";
import type { LibraryQuery } from "./library-query.ts";
import type { OmrSetFilter } from "./omr-set-index.ts";
import type { PaletteHit } from "./palette-index.ts";
import { paletteHits } from "./palette-results.ts";
import { qualityRank } from "./search-text.ts";
import { respelling } from "./understood-query.ts";
import { covers, rowsCovering, totalCoverage, type WordSource } from "./word-coverage.ts";

export const ENOUGH_MATCHES = 8;
const LEAST_SHARE = 0.35;
const TIERS = 8;
const MOST_WORDS = 16;
const HEAD_WORD = 1.25;
const NAMING = /^\p{L}{3,}$/u;

export function closestQueries(
  query: LibraryQuery,
  sources: ReadonlyArray<WordSource>,
): ReadonlyArray<LibraryQuery> {
  const { words } = query;
  if (words.length < 2 || words.length > MOST_WORDS) return [];
  const coverage = totalCoverage(
    words.map((word) => ({ word, whole: true })),
    sources,
  );
  const rows = sources.reduce((sum, { size }) => sum + size, 0);
  const head = words.findLastIndex(
    (word, nth) => NAMING.test(word) && rowsCovering(coverage, nth) > 0,
  );
  const told = words.map((_, nth) => {
    const count = rowsCovering(coverage, nth);
    if (count === 0) return 0;
    return Math.log2((rows + 1) / count) * (nth === head ? HEAD_WORD : 1);
  });
  const all = told.reduce((sum, weight) => sum + weight, 0);
  const share = (covered: number): number =>
    told.reduce((sum, weight, nth) => (covers(covered, nth) ? sum + weight : sum), 0) / all;
  return [...coverage.keys()]
    .map((covered) => ({ covered, share: share(covered) }))
    .filter((tier) => tier.share >= LEAST_SHARE)
    .toSorted((a, b) => b.share - a.share || a.covered - b.covered)
    .slice(0, TIERS)
    .map(({ covered }) =>
      query.withWords(words.map((word, nth) => (covers(covered, nth) ? [word] : []))),
    );
}

export interface ClosestSources extends CatalogIndexes {
  readonly items: (
    hits: ReadonlyArray<PaletteHit>,
    parts: ReadonlyArray<LibraryPartHit>,
  ) => RankedSources["items"];
  readonly accepts: (row: CatalogRow) => boolean;
  readonly rowOfPart: ReadonlyMap<string, string>;
  readonly offeredParts: ReadonlySet<string>;
  readonly itemIds: ReadonlySet<string>;
  readonly setFilter: OmrSetFilter;
}

const ROWS = 30;
const WHOLE_WORDS = qualityRank("exact");
const NAMED = qualityRank("named");

export function closestRows(
  query: LibraryQuery,
  sources: ClosestSources,
  listed: ReadonlyArray<CatalogRow>,
): ReadonlyArray<CatalogRow> {
  const { index, parts, sets, assemblies } = sources;
  const searched = wordSources(sources);
  const respelt = respelling(query, searched, { respellsKnown: true });
  const queries = [
    ...(respelt === null ? [] : [{ closest: respelt, most: ENOUGH_MATCHES }]),
    ...closestQueries(query, searched).map((closest) => ({ closest, most: ROWS })),
  ];
  const seen = new Set(listed.map((row) => row.key));
  const listedParts = listed.flatMap((row) => (row.kind === "part" ? [row.hit] : []));
  const rows: CatalogRow[] = [];
  for (const { closest, most } of queries) {
    if (rows.length >= ROWS) break;
    const { hits: partHits = [], offered = [] } =
      parts?.search(closest, ROWS, sources.offeredParts) ?? {};
    const hits = paletteHits(index, closest, {
      entryOfPart: sources.rowOfPart,
      hits: offered,
      parts,
    });
    const found = rankedRows({
      items: sources.items(hits, [...listedParts, ...partHits]),
      unplaceable: [],
      parts: partHits,
      assemblies: assemblies.search(closest).filter(({ quality }) => qualityRank(quality) >= NAMED),
      sets: sets?.search(closest, ROWS, sources.itemIds, sources.setFilter).hits ?? [],
    });
    const upTo = Math.min(rows.length + most, ROWS);
    for (const row of found) {
      if (rows.length >= upTo) break;
      const whole = qualityRank(row.quality) >= WHOLE_WORDS;
      if (!whole || seen.has(row.key) || !sources.accepts(row)) continue;
      seen.add(row.key);
      rows.push(row);
      if (row.kind === "part") listedParts.push(row.hit);
    }
  }
  return rows;
}
