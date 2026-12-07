import type { LibraryQuery } from "./library-query.ts";
import {
  PALETTE_CATEGORIES,
  type PaletteFilter,
  type PaletteHit,
  type PaletteIndex,
} from "./palette-index.ts";

export interface PaletteResults {
  readonly hits: ReadonlyArray<PaletteHit>;
  readonly counts: ReadonlyMap<PaletteFilter, number>;
}

function inFilter(category: PaletteFilter, filter: PaletteFilter): boolean {
  return filter === "all" || category === filter;
}

export function paletteResults(
  index: PaletteIndex,
  query: LibraryQuery,
  filter: PaletteFilter,
): PaletteResults {
  const all = index.search(query, "all");
  const counts = new Map<PaletteFilter, number>([
    ["all", all.length],
    ...PALETTE_CATEGORIES.map(
      (category) =>
        [category, all.filter((hit) => hit.entry.category === category).length] as const,
    ),
  ]);
  return {
    hits: all.filter((hit) => inFilter(hit.entry.category, filter)),
    counts,
  };
}
