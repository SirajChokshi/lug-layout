import type { BundleSearchHit } from "@brr/schema/catalog-api";
import type { CatalogItemView } from "./placeable-catalog.ts";
import type { CatalogSearchStatus, CatalogSearchView } from "./catalog-search.ts";
import type { LibraryQuery } from "./library-query.ts";
import type { MatchQuality } from "./search-text.ts";
import {
  PALETTE_CATEGORIES,
  type PaletteEntry,
  type PaletteFilter,
  type PaletteHit,
  type PaletteIndex,
} from "./palette-index.ts";

const REMOTE_QUALITY: MatchQuality = "prefix";

export interface PaletteResults {
  readonly hits: ReadonlyArray<PaletteHit>;
  readonly allHits: ReadonlyArray<PaletteHit>;
  readonly counts: ReadonlyMap<PaletteFilter, number>;
  readonly status: CatalogSearchStatus;
}

interface Located {
  readonly entry: PaletteEntry;
  readonly item: CatalogItemView;
}

function locate(index: PaletteIndex): ReadonlyMap<string, Located> {
  const byId = new Map<string, Located>();
  for (const entry of index.entries("all")) {
    for (const item of entry.items) byId.set(item.id, { entry, item });
  }
  return byId;
}

export function workerHitsFor(
  query: LibraryQuery,
  remote: CatalogSearchView,
): ReadonlyArray<BundleSearchHit> | null {
  return remote.query === query.remoteText ? remote.hits : null;
}

function merged(
  index: PaletteIndex,
  query: LibraryQuery,
  remote: ReadonlyArray<BundleSearchHit>,
): ReadonlyArray<PaletteHit> {
  const byId = locate(index);
  const hits = new Map<string, PaletteHit>(
    index.search(query, "all").map((hit) => [hit.entry.key, hit]),
  );
  for (const hit of remote) {
    const located = byId.get(hit.id);
    if (located === undefined || !index.admits(hit.id, query)) continue;
    const existing = hits.get(located.entry.key);
    if (existing?.items.some((item) => item.id === hit.id)) continue;
    hits.set(located.entry.key, {
      entry: located.entry,
      items: [...(existing?.items ?? []), located.item],
      score: existing?.score ?? 0,
      quality: existing?.quality ?? REMOTE_QUALITY,
    });
  }
  return [...hits.values()];
}

function inFilter(category: PaletteFilter, filter: PaletteFilter): boolean {
  return filter === "all" || category === filter;
}

export function paletteResults(
  index: PaletteIndex,
  query: LibraryQuery,
  filter: PaletteFilter,
  remote: CatalogSearchView,
): PaletteResults {
  const workerHits = workerHitsFor(query, remote);
  const all = merged(index, query, workerHits ?? []);
  const counts = new Map<PaletteFilter, number>([
    ["all", all.length],
    ...PALETTE_CATEGORIES.map(
      (category) =>
        [category, all.filter((hit) => hit.entry.category === category).length] as const,
    ),
  ]);
  return {
    hits: all.filter((hit) => inFilter(hit.entry.category, filter)),
    allHits: all,
    counts,
    status: workerHits !== null || remote.status === "off" ? remote.status : "idle",
  };
}
