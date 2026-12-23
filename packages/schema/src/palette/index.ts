import * as v from "valibot";

export const PALETTE_MEMORY_VERSION = 2;
const LEGACY_PALETTE_MEMORY_VERSION = 1;

export const PaletteMemory = v.strictObject({
  version: v.literal(PALETTE_MEMORY_VERSION),
  favorites: v.array(v.string()),
  recents: v.array(v.string()),
});
export type PaletteMemory = v.InferOutput<typeof PaletteMemory>;

export const PaletteMemoryV1 = v.pipe(
  v.strictObject({
    version: v.literal(LEGACY_PALETTE_MEMORY_VERSION),
    favorites: v.array(v.string()),
    recents: v.array(v.string()),
  }),
  v.description(
    "palette memory from before track systems were named after their pieces; its track entries may name tools that no longer exist",
  ),
);
export type PaletteMemoryV1 = v.InferOutput<typeof PaletteMemoryV1>;

export const StoredPaletteMemory = v.variant("version", [PaletteMemory, PaletteMemoryV1]);
export type StoredPaletteMemory = v.InferOutput<typeof StoredPaletteMemory>;

export const LIBRARY_FILTERS_VERSION = 2;
export const LEGACY_LIBRARY_FILTERS_VERSION = 1;

export const LibraryFilter = v.strictObject({
  query: v.string(),
  color: v.nullable(v.pipe(v.number(), v.integer())),
});
export type LibraryFilter = v.InferOutput<typeof LibraryFilter>;

export const LibraryFilters = v.strictObject({
  version: v.literal(LIBRARY_FILTERS_VERSION),
  tab: v.string(),
  filter: LibraryFilter,
});
export type LibraryFilters = v.InferOutput<typeof LibraryFilters>;

export const LibraryFiltersV1 = v.pipe(
  v.strictObject({
    version: v.literal(LEGACY_LIBRARY_FILTERS_VERSION),
    scope: v.picklist(["shared", "per-tab"]),
    tab: v.string(),
    shared: LibraryFilter,
    tabs: v.record(v.string(), LibraryFilter),
  }),
  v.description(
    "library filters from when each tab could keep its own search; the search the open tab showed is the one kept",
  ),
);
export type LibraryFiltersV1 = v.InferOutput<typeof LibraryFiltersV1>;

export const StoredLibraryFilters = v.variant("version", [LibraryFilters, LibraryFiltersV1]);
export type StoredLibraryFilters = v.InferOutput<typeof StoredLibraryFilters>;

export const HOTBAR_VERSION = 1;

export const StoredHotbar = v.strictObject({
  version: v.literal(HOTBAR_VERSION),
  clock: v.pipe(v.number(), v.integer(), v.minValue(0)),
  slots: v.array(
    v.strictObject({
      item: v.pipe(v.string(), v.minLength(1)),
      pick: v.pipe(v.string(), v.minLength(1)),
      lastUsed: v.pipe(v.number(), v.integer(), v.minValue(0)),
      pinned: v.boolean(),
    }),
  ),
});
export type StoredHotbar = v.InferOutput<typeof StoredHotbar>;
