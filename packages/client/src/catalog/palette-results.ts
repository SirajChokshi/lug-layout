import type { BundleSearchHit } from "@brr/schema/catalog-api";
import type { CatalogItemView } from "./placeable-catalog.ts";
import type { CatalogSearchStatus, CatalogSearchView } from "./catalog-search.ts";
import type { LibraryPartHit, LibraryPartIndex } from "./library-part-index.ts";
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
  readonly remoteOnly: ReadonlyArray<BundleSearchHit>;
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

export interface LaidMatches {
  readonly entryOfPart: ReadonlyMap<string, string>;
  readonly hits: ReadonlyArray<LibraryPartHit>;
  readonly parts?: LibraryPartIndex | null;
}

const LDRAW = "ldraw:";

export function excludesPaletteItem(
  item: CatalogItemView,
  query: LibraryQuery,
  parts: LibraryPartIndex | null | undefined,
): boolean {
  if (!parts) return false;
  if (
    item.group.startsWith(LDRAW) &&
    parts.excludesOtherWords(item.group.slice(LDRAW.length), query)
  )
    return true;
  return (item.laysParts ?? []).some(
    (part) => part.startsWith(LDRAW) && parts.excludesOtherWords(part.slice(LDRAW.length), query),
  );
}

export function withoutExcludedParts(
  hits: ReadonlyArray<PaletteHit>,
  query: LibraryQuery,
  parts: LibraryPartIndex | null | undefined,
): ReadonlyArray<PaletteHit> {
  if (!parts || !query.terms.some((term) => term.negated && term.kind === "word")) return hits;
  return hits.flatMap((hit) => {
    const items = hit.items.filter((item) => !excludesPaletteItem(item, query, parts));
    if (items.length === hit.items.length) return [hit];
    return items.length === 0 ? [] : [{ ...hit, items }];
  });
}

const NOTHING_LAID: LaidMatches = { entryOfPart: new Map(), hits: [] };

export function paletteHits(
  index: PaletteIndex,
  query: LibraryQuery,
  laid: LaidMatches,
): ReadonlyArray<PaletteHit> {
  const own = withoutExcludedParts(index.search(query, "all"), query, laid.parts);
  const listed = new Set(own.map((hit) => hit.entry.key));
  const added = laid.hits.flatMap(({ part, quality }): PaletteHit[] => {
    const entry = index.entry(laid.entryOfPart.get(part.id) ?? "");
    if (entry === undefined || listed.has(entry.key)) return [];
    listed.add(entry.key);
    return [{ entry, items: entry.items, score: 0, quality }];
  });
  return [...own, ...withoutExcludedParts(added, query, laid.parts)];
}

function merged(
  index: PaletteIndex,
  query: LibraryQuery,
  remote: ReadonlyArray<BundleSearchHit>,
  laid: LaidMatches,
): {
  readonly hits: ReadonlyArray<PaletteHit>;
  readonly remoteOnly: ReadonlyArray<BundleSearchHit>;
} {
  const byId = locate(index);
  const hits = new Map<string, PaletteHit>(
    paletteHits(index, query, laid).map((hit) => [hit.entry.key, hit]),
  );
  const remoteOnly: BundleSearchHit[] = [];
  for (const hit of remote) {
    const located = byId.get(hit.id);
    if (located === undefined) {
      remoteOnly.push(hit);
      continue;
    }
    if (!index.admits(hit.id, query)) continue;
    if (excludesPaletteItem(located.item, query, laid.parts)) continue;
    const existing = hits.get(located.entry.key);
    if (existing?.items.some((item) => item.id === hit.id)) continue;
    hits.set(located.entry.key, {
      entry: located.entry,
      items: [...(existing?.items ?? []), located.item],
      score: existing?.score ?? 0,
      quality: existing?.quality ?? REMOTE_QUALITY,
    });
  }
  return { hits: [...hits.values()], remoteOnly };
}

function inFilter(category: PaletteFilter, filter: PaletteFilter): boolean {
  return filter === "all" || category === filter;
}

export function paletteResults(
  index: PaletteIndex,
  query: LibraryQuery,
  filter: PaletteFilter,
  remote: CatalogSearchView,
  laid: LaidMatches = NOTHING_LAID,
): PaletteResults {
  const workerHits = workerHitsFor(query, remote);
  const all = merged(index, query, workerHits ?? [], laid);
  const counts = new Map<PaletteFilter, number>([
    ["all", all.hits.length],
    ...PALETTE_CATEGORIES.map(
      (category) =>
        [category, all.hits.filter((hit) => hit.entry.category === category).length] as const,
    ),
  ]);
  return {
    hits: all.hits.filter((hit) => inFilter(hit.entry.category, filter)),
    allHits: all.hits,
    counts,
    remoteOnly: all.remoteOnly.filter((hit) => inFilter(hit.section, filter)),
    status: workerHits !== null || remote.status === "off" ? remote.status : "idle",
  };
}
