import { inject, injectable } from "inversify";
import type {
  CatalogColorView,
  CatalogItemView,
  SkippedCatalogModel,
} from "./placeable-catalog.ts";
import { idleTime } from "../edit/idle-time.ts";
import {
  CATALOG_SEARCH,
  LIBRARY_FILTER_STORE,
  LIBRARY_PART_INDEX_SOURCE,
  LIBRARY_PART_SEARCH,
  OMR_SET_SEARCH,
  PALETTE_CATALOG,
  PALETTE_MEMORY,
} from "../tokens.ts";
import type { CatalogSearchStatus, ICatalogSearch } from "./catalog-search.ts";
import {
  rankedRows,
  type CatalogRow,
  type RankedItem as PaletteRow,
  type RankedSources,
} from "./catalog-results.ts";
import { closestRows, ENOUGH_MATCHES } from "./closest-matches.ts";
import { understoodQuery } from "./understood-query.ts";
import { catalogIndexes, wordSources, stillLoading } from "./catalog-words.ts";
import type { ILibraryFilterStore, LibraryFilters } from "./library-filters.ts";
import type { ILibraryPartIndexSource } from "./library-part-index-source.ts";
import type { ILibraryPartSearch, LibrarySearchView } from "./library-part-search.ts";
import type { LibraryPartIndex, LibraryPartShelf } from "./library-part-index.ts";
import { OTHER_SETS, compareShelves, type LibraryShelf } from "./library-shelves.ts";
import { LibraryQuery } from "./library-query.ts";
import { ANY_OMR_SET, type OmrSetFilter } from "./omr-set-index.ts";
import type { IOmrSetSearch, OmrSetSearchView } from "./omr-set-search.ts";
import type { IPaletteCatalog, PaletteCatalogSnapshot } from "./palette-catalog.ts";
import type { TrackBrushChoice } from "../edit/track-edit-session.ts";
import type { IPaletteMemory } from "./palette-memory.ts";
import {
  PALETTE_CATEGORIES,
  itemInColor,
  type PaletteFilter,
  type PaletteCategory,
  type PaletteColorChoice,
  type PaletteEntry,
  type PaletteHit,
  type PaletteIndex,
  type PaletteTab,
} from "./palette-index.ts";
import { paletteResults, withoutExcludedParts } from "./palette-results.ts";

export type { RankedItem as PaletteRow } from "./catalog-results.ts";

export interface PaletteTrackCategories {
  readonly chosen: TrackBrushChoice | null;
}

export interface PaletteColors {
  readonly choices: ReadonlyArray<PaletteColorChoice>;
  readonly current: number | null;
}

export interface PaletteShelf {
  readonly shelf: string;
  readonly label: string;
  readonly rows: ReadonlyArray<PaletteRow>;
  readonly unplaceable: ReadonlyArray<SkippedCatalogModel>;
}

export interface PalettePartShelf extends LibraryPartShelf {
  readonly colors: PaletteColors;
}

export interface PaletteSection {
  readonly category: PaletteCategory;
  readonly colors: PaletteColors;
  readonly rows: ReadonlyArray<PaletteRow>;
  readonly unmade: ReadonlyArray<PaletteRow>;
  readonly shelves: ReadonlyArray<PaletteShelf>;
  readonly track: PaletteTrackCategories | null;
}

export interface HiddenThirdPartyMatches {
  readonly count: number;
  readonly vendors: ReadonlyArray<string>;
}

export interface ElsewhereMatches {
  readonly tab: PaletteTab;
  readonly rows: ReadonlyArray<CatalogRow>;
}

export interface PaletteSearchSnapshot {
  readonly query: string;
  readonly searching: boolean;
  readonly tab: PaletteTab;
  readonly color: number | null;
  readonly sections: ReadonlyArray<PaletteSection>;
  readonly hits: ReadonlyArray<PaletteRow>;
  readonly unplaceable: ReadonlyArray<SkippedCatalogModel>;
  readonly ranked: ReadonlyArray<CatalogRow>;
  readonly colors: PaletteColors;
  readonly partShelves: ReadonlyArray<PalettePartShelf>;
  readonly closest: ReadonlyArray<CatalogRow>;
  readonly elsewhereRows: ReadonlyArray<ElsewhereMatches>;
  readonly counts: ReadonlyMap<PaletteTab, number>;
  readonly elsewhere: ReadonlyArray<PaletteTab>;
  readonly status: CatalogSearchStatus;
  readonly library: LibrarySearchView | null;
  readonly omrSets: OmrSetSearchView | null;
  readonly setFilter: OmrSetFilter;
  readonly browsingSets: boolean;
  readonly hiddenThirdParty: HiddenThirdPartyMatches | null;
}

export interface IPaletteSearch {
  subscribe(listener: () => void): () => void;
  snapshot(): PaletteSearchSnapshot;
  setQuery(query: string): void;
  setTab(tab: PaletteTab): void;
  chooseColor(code: number | null): void;
  setSetFilter(filter: OmrSetFilter): void;
}

type FavoriteTest = (hit: { readonly entry: PaletteEntry }) => boolean;

const NARROWEST_TAB_FIRST: ReadonlyArray<PaletteTab> = [
  ...PALETTE_CATEGORIES,
  "parts",
  "favorites",
  "all",
];

const OTHER_TABS: ReadonlyArray<PaletteTab> = [...PALETTE_CATEGORIES, "parts"];
const FEW_MATCHES = 5;

function tabsMatching(
  counts: ReadonlyMap<PaletteTab, number>,
  open: PaletteTab,
): ReadonlyArray<PaletteTab> {
  if (open === "all") return [];
  return NARROWEST_TAB_FIRST.filter((option) => option !== open && (counts.get(option) ?? 0) > 0);
}

function listsOnDemandSets(tab: PaletteTab): boolean {
  return tab === "all" || tab === "sets";
}

function listsLibraryParts(tab: PaletteTab): boolean {
  return tab === "all" || tab === "parts";
}

function paletteFilter(tab: PaletteTab): PaletteFilter {
  return tab === "favorites" || tab === "parts" ? "all" : tab;
}

function shownCategories(tab: PaletteTab): ReadonlyArray<PaletteCategory> {
  if (tab === "all") return PALETTE_CATEGORIES;
  return tab === "favorites" || tab === "parts" ? [] : [tab];
}

function ownRow(tab: PaletteTab, row: CatalogRow): boolean {
  return tab === "parts" ? row.kind === "part" : row.kind === "item" || row.kind === "unplaceable";
}

function shownOn(tab: PaletteTab, row: CatalogRow): boolean {
  switch (row.kind) {
    case "item":
      return tab === "all" || row.row.entry.category === tab;
    case "part":
      return listsLibraryParts(tab);
    case "assembly":
    case "set":
    case "unplaceable":
      return listsOnDemandSets(tab);
    default: {
      const unhandled: never = row;
      throw new Error(`unhandled catalog row ${String(unhandled)}`);
    }
  }
}

function libraryCount(library: LibrarySearchView, searching: boolean): number | null {
  if (searching) return library.status === "ready" ? library.total : null;
  return library.parts > 0 ? library.parts : null;
}

type BrushNames = ReadonlyMap<string, string>;

function brushNameOf(names: BrushNames, items: ReadonlyArray<CatalogItemView>): string | null {
  const brush = items[0]?.trackBrushes?.[0];
  return brush === undefined ? null : (names.get(brush) ?? null);
}

function browseRow(
  index: PaletteIndex,
  entry: PaletteEntry,
  current: number | null,
  names: BrushNames,
): PaletteRow {
  const chosen =
    current === null ? index.defaultItem(entry.items, null) : itemInColor(entry, current);
  return {
    entry,
    items: entry.items,
    chosen,
    preview: chosen ?? index.defaultItem(entry.items, null),
    trackBrush: brushNameOf(names, entry.items),
  };
}

function rankedItems(
  index: PaletteIndex,
  color: number | null,
  names: BrushNames,
  hits: ReadonlyArray<PaletteHit>,
): RankedSources["items"] {
  return hits.map(({ entry, items, quality }) => {
    const chosen = index.defaultItem(items, color);
    const trackBrush = brushNameOf(names, items);
    return { row: { entry, items, chosen, preview: chosen, trackBrush }, quality };
  });
}

function trackCategories(
  category: PaletteCategory,
  { trackBrushes, trackCategory, allowThirdParty }: PaletteCatalogSnapshot,
): PaletteTrackCategories | null {
  if (category !== "track" || trackBrushes.length === 0) return null;
  const available = trackBrushes.filter(
    (brush) => allowThirdParty || brush.thirdPartyVendor === null,
  );
  return {
    chosen:
      available.find((brush) => brush.brush === trackCategory) ??
      available.find((brush) => brush.active) ??
      available[0] ??
      null,
  };
}

function inTrackCategory(row: PaletteRow, track: PaletteTrackCategories | null): boolean {
  if (track === null) return true;
  const chosen = track.chosen?.brush;
  return (
    chosen !== undefined && row.entry.items.some((item) => item.trackBrushes?.includes(chosen))
  );
}

function shelfOf(item: CatalogItemView | undefined): LibraryShelf {
  return item?.shelf ?? OTHER_SETS;
}

function shelves(
  rows: ReadonlyArray<PaletteRow>,
  skipped: ReadonlyArray<SkippedCatalogModel>,
): ReadonlyArray<PaletteShelf> {
  const shown = new Map(
    [
      ...rows.map((row) => shelfOf(row.entry.items[0])),
      ...skipped.map((model) => shelfOf(model.item)),
    ].map((shelf) => [shelf.id, shelf]),
  );
  return [...shown.values()].toSorted(compareShelves).map((shelf) => ({
    shelf: shelf.id,
    label: shelf.label,
    rows: rows.filter((row) => shelfOf(row.entry.items[0]).id === shelf.id),
    unplaceable: skipped.filter((model) => shelfOf(model.item).id === shelf.id),
  }));
}

const shelfChoices = new WeakMap<object, ReadonlyArray<PaletteColorChoice>>();

function offeredColors(
  choices: ReadonlyArray<PaletteColorChoice>,
  color: number | null,
): PaletteColors {
  return { choices, current: choices.some((choice) => choice.color.code === color) ? color : null };
}

function shelfColorChoices(
  index: PaletteIndex,
  shelf: LibraryPartShelf,
): ReadonlyArray<PaletteColorChoice> {
  const cached = shelfChoices.get(shelf.parts);
  if (cached) return cached;
  const choices = index.colorChoices(shelf.parts.map((part) => part.colors));
  shelfChoices.set(shelf.parts, choices);
  return choices;
}

function rankedColors(row: CatalogRow): ReadonlyArray<Iterable<CatalogColorView | null>> {
  switch (row.kind) {
    case "item":
      return [row.row.items.map((item) => item.color)];
    case "part":
      return [row.hit.colors];
    case "unplaceable":
    case "assembly":
    case "set":
      return [];
    default: {
      const unhandled: never = row;
      throw new Error(`unhandled catalog row ${String(unhandled)}`);
    }
  }
}

function section(
  catalog: PaletteCatalogSnapshot,
  category: PaletteCategory,
  color: number | null,
  names: BrushNames,
): PaletteSection {
  const { index, skipped } = catalog;
  const choices = index.colorChoices(category);
  const current = choices.some((option) => option.color.code === color) ? color : null;
  const track = trackCategories(category, catalog);
  const rows = index
    .entries(category)
    .map((entry) => browseRow(index, entry, current, names))
    .filter((row) => inTrackCategory(row, track));
  const shown = current === null ? rows : rows.filter((row) => row.chosen !== undefined);
  return {
    category,
    colors: { choices, current },
    rows: shown,
    unmade: current === null ? [] : rows.filter((row) => row.chosen === undefined),
    shelves: category === "sets" ? shelves(shown, skipped) : [],
    track,
  };
}

function hiddenMatches(
  { thirdParty }: PaletteCatalogSnapshot,
  query: LibraryQuery,
  filter: PaletteFilter,
  parts: LibraryPartIndex | null,
): HiddenThirdPartyMatches | null {
  const hits = withoutExcludedParts(thirdParty.search(query, filter), query, parts);
  if (hits.length === 0) return null;
  const vendors = hits.flatMap(({ items }) => items.flatMap((item) => item.thirdPartyVendor ?? []));
  return { count: hits.length, vendors: [...new Set(vendors)] };
}

@injectable()
export class PaletteSearch implements IPaletteSearch {
  private readonly listeners = new Set<() => void>();
  private filters: LibraryFilters;
  private setFilter: OmrSetFilter = ANY_OMR_SET;
  private setFilterOffTheSetsTab: OmrSetFilter = ANY_OMR_SET;
  private state: PaletteSearchSnapshot;
  private preparing = false;
  private changing = false;
  private query: LibraryQuery;

  constructor(
    @inject(PALETTE_CATALOG)
    private readonly catalog: Pick<IPaletteCatalog, "snapshot" | "subscribe">,
    @inject(CATALOG_SEARCH) private readonly catalogSearch: ICatalogSearch,
    @inject(PALETTE_MEMORY) private readonly memory: Pick<IPaletteMemory, "snapshot" | "subscribe">,
    @inject(LIBRARY_PART_SEARCH) private readonly library: ILibraryPartSearch,
    @inject(LIBRARY_FILTER_STORE) private readonly store: ILibraryFilterStore,
    @inject(OMR_SET_SEARCH) private readonly omrSets: IOmrSetSearch,
    @inject(LIBRARY_PART_INDEX_SOURCE)
    private readonly partIndex: Pick<ILibraryPartIndexSource, "prepare">,
  ) {
    this.filters = store.load();
    this.query = LibraryQuery.parse(this.filters.current().query);
    this.state = this.searched();
    this.prepareWhenListed();
    catalog.subscribe(() => this.reindexed());
    catalogSearch.subscribe(() => this.update());
    memory.subscribe(() => this.update());
    library.subscribe(() => this.sourceChanged());
    omrSets.subscribe(() => this.sourceChanged());
    this.openTabSource();
    if (this.filters.current().query !== "") this.searchSources();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): PaletteSearchSnapshot {
    return this.state;
  }

  setQuery(query: string): void {
    this.change(this.filters.withQuery(query));
  }

  setTab(tab: PaletteTab): void {
    this.change(this.filters.withTab(tab));
    this.openTabSource();
  }

  private openTabSource(): void {
    const { tab } = this.filters;
    if (tab === "parts") this.library.open();
    if (tab === "sets") this.omrSets.open();
  }

  setSetFilter(filter: OmrSetFilter): void {
    this.setFilter = filter;
    this.setFilterOffTheSetsTab =
      filter.theme.length === 0 ? filter : { modelledOnly: filter.modelledOnly, theme: [] };
    this.updateAfter(() => this.searchLibraries(this.query));
  }

  private omrFilter(): OmrSetFilter {
    return this.filters.tab === "sets" ? this.setFilter : this.setFilterOffTheSetsTab;
  }

  private themed(item: Pick<CatalogItemView, "theme"> | undefined): boolean {
    const { theme } = this.setFilter;
    return theme.every((name, depth) => item?.theme?.[depth] === name);
  }

  private ofTheme(row: CatalogRow): boolean {
    return row.kind === "item" ? this.themed(row.row.entry.items[0]) : row.kind === "set";
  }

  chooseColor(code: number | null): void {
    this.change(this.filters.withColor(code));
  }

  private change(next: LibraryFilters): void {
    if (next === this.filters) return;
    const queryBefore = this.filters.current().query;
    const tabBefore = this.filters.tab;
    this.filters = next;
    this.store.save(next);
    this.updateAfter(() => {
      if (next.current().query !== queryBefore) this.searchSources();
      else if (next.tab !== tabBefore) this.searchLibraries(this.query);
    });
  }

  private currentQuery(): LibraryQuery {
    const typed = LibraryQuery.parse(this.filters.current().query);
    const indexes = catalogIndexes(this.catalog.snapshot(), this.library, this.omrSets);
    return understoodQuery(typed, wordSources(indexes));
  }

  private searchSources(): void {
    this.query = this.currentQuery();
    this.catalogSearch.search(this.query.remoteText);
    this.searchLibraries(this.query);
  }

  private sourceChanged(): void {
    if (this.changing) return;
    const current = this.currentQuery();
    if (current.text === this.query.text) {
      this.query = current;
      this.update();
    } else this.updateAfter(() => this.searchSources());
  }

  private searchLibraries(query: LibraryQuery): void {
    const { offeredParts, itemIds } = this.catalog.snapshot();
    this.library.search(query, offeredParts);
    this.omrSets.search(query, itemIds, this.omrFilter());
  }

  private reindexed(): void {
    this.prepareWhenListed();
    this.updateAfter(() => this.searchSources());
  }

  private prepareWhenListed(): void {
    if (this.preparing || this.catalog.snapshot().catalog.length === 0) return;
    this.preparing = true;
    void idleTime().then(() => this.partIndex.prepare());
  }

  private updateAfter(change: () => void): void {
    this.changing = true;
    try {
      change();
    } finally {
      this.changing = false;
    }
    this.update();
  }

  private update(): void {
    if (this.changing) return;
    this.state = this.searched();
    for (const listener of this.listeners) listener();
  }

  private searched(): PaletteSearchSnapshot {
    const { tab } = this.filters;
    const { query, color } = this.filters.current();
    const parsed = this.query;
    const catalog = this.catalog.snapshot();
    const { index, skipped, unplaceable, assemblies } = catalog;
    const names: BrushNames = new Map(
      catalog.trackBrushes.map((brush) => [brush.brush, brush.name]),
    );
    const favorites = new Set(this.memory.snapshot().favorites);
    const isFavorite: FavoriteTest = (hit) => favorites.has(hit.entry.key);
    const filter = paletteFilter(tab);
    const libraryView = this.library.view();
    const results = paletteResults(index, parsed, filter, this.catalogSearch.view(), {
      entryOfPart: catalog.rowOfPart,
      hits: libraryView.query === parsed.text ? libraryView.offered : [],
      parts: this.library.loaded(),
    });
    const libraryParts = this.library.loaded();
    const searching = !parsed.isEmpty;
    const listed = <T extends PaletteHit>(found: ReadonlyArray<T>): ReadonlyArray<T> => {
      if (tab === "favorites") return found.filter(isFavorite);
      return searching && tab !== "parts" ? found : [];
    };
    const hits = listed(results.hits);
    const unplaceableHits = listed(
      withoutExcludedParts(unplaceable.search(parsed, filter), parsed, libraryParts),
    ).flatMap(({ entry, quality }) =>
      skipped.filter((model) => model.item.id === entry.key).map((model) => ({ model, quality })),
    );
    const unplaceableHere = unplaceableHits.map(({ model }) => model);
    const onDemandSets = this.omrSets.view();
    const assemblyHits = searching ? assemblies.search(parsed) : [];
    const counts = new Map<PaletteTab, number>([
      ...[...results.counts].map(
        ([option, count]) =>
          [
            option,
            searching && listsOnDemandSets(option)
              ? count + onDemandSets.total + assemblyHits.length
              : count,
          ] as const,
      ),
      [
        "favorites",
        favorites.size === 0
          ? 0
          : withoutExcludedParts(index.search(parsed, "all"), parsed, libraryParts).filter(
              isFavorite,
            ).length,
      ],
    ]);
    const parts = libraryCount(libraryView, searching);
    if (parts !== null) counts.set("parts", parts);
    if (parts !== null && searching) counts.set("all", (counts.get("all") ?? 0) + parts);
    const rows = rankedItems(index, color, names, hits);
    const themedSets = tab === "sets" && this.setFilter.theme.length > 0;
    const browsingSets = themedSets && !searching;
    const browsedItems = browsingSets
      ? index.entries("sets").map((entry) => {
          const chosen = index.defaultItem(entry.items, color);
          return {
            row: {
              entry,
              items: entry.items,
              chosen,
              preview: chosen,
              trackBrush: brushNameOf(names, entry.items),
            },
            quality: "exact" as const,
          };
        })
      : rows;
    const browsedUnplaceable = browsingSets
      ? skipped.map((model) => ({ model, quality: "exact" as const }))
      : unplaceableHits;
    const ranked = rankedRows({
      items: themedSets
        ? browsedItems.filter(({ row }) => this.themed(row.entry.items[0]))
        : browsedItems,
      unplaceable: themedSets
        ? browsedUnplaceable.filter(({ model }) => this.themed(model.item))
        : browsedUnplaceable,
      parts: searching && listsLibraryParts(tab) ? libraryView.hits : [],
      assemblies: listsOnDemandSets(tab) && !themedSets ? assemblyHits : [],
      sets: (searching || browsingSets) && listsOnDemandSets(tab) ? onDemandSets.hits : [],
    });
    if (themedSets) {
      const ownSets = ranked.filter((row) => row.kind === "item" || row.kind === "unplaceable");
      counts.set("sets", ownSets.length + onDemandSets.total);
    }
    const listsOwn = ranked.some((row) => ownRow(tab, row));
    const ownKeys = new Set(ranked.map((row) => row.key));
    const ownSettled =
      results.status !== "searching" && !(tab === "parts" && libraryView.status === "loading");
    const elsewhereRows: ReadonlyArray<ElsewhereMatches> =
      searching &&
      ownSettled &&
      tab !== "all" &&
      ranked.filter((row) => ownRow(tab, row)).length <= FEW_MATCHES
        ? OTHER_TABS.filter((option) => option !== tab)
            .map((option) => ({
              tab: option,
              rows: rankedRows({
                items: rankedItems(
                  index,
                  color,
                  names,
                  results.allHits.filter((hit) => hit.entry.category === option),
                ),
                unplaceable:
                  option === "parts"
                    ? []
                    : withoutExcludedParts(
                        unplaceable.search(parsed, paletteFilter(option)),
                        parsed,
                        libraryParts,
                      ).flatMap(({ entry, quality }) =>
                        skipped
                          .filter((model) => model.item.id === entry.key)
                          .map((model) => ({ model, quality })),
                      ),
                parts: option === "parts" ? libraryView.hits : [],
                assemblies: option === "sets" ? assemblyHits : [],
                sets: option === "sets" ? onDemandSets.hits : [],
              }).filter((row) => !ownKeys.has(row.key)),
            }))
            .filter((group) => group.rows.length > 0)
        : [];
    const everythingLoaded = !stillLoading(this.library) && !stillLoading(this.omrSets);
    const foundAnywhere = counts.get("all") ?? 0;
    const closest =
      searching &&
      ownSettled &&
      everythingLoaded &&
      tab !== "favorites" &&
      foundAnywhere < ENOUGH_MATCHES
        ? closestRows(
            parsed,
            {
              ...catalogIndexes(catalog, this.library, this.omrSets),
              items: (found) => rankedItems(index, color, names, found),
              accepts: (row) => shownOn(tab, row) && (!themedSets || this.ofTheme(row)),
              rowOfPart: catalog.rowOfPart,
              offeredParts: catalog.offeredParts,
              itemIds: catalog.itemIds,
              setFilter: this.omrFilter(),
            },
            ranked,
          )
        : [];
    return {
      query,
      searching,
      tab,
      color,
      sections: shownCategories(tab).map((category) => section(catalog, category, color, names)),
      hits: rows.map(({ row }) => row),
      unplaceable: unplaceableHere,
      ranked,
      colors: offeredColors(
        index.colorChoices(
          searching || browsingSets
            ? [...ranked, ...closest].flatMap(rankedColors)
            : rows.map(({ row }) => row.items.map((item) => item.color)),
        ),
        color,
      ),
      partShelves: listsLibraryParts(tab)
        ? libraryView.shelves.map((shelf) => ({
            ...shelf,
            colors: offeredColors(shelfColorChoices(index, shelf), color),
          }))
        : [],
      closest,
      elsewhereRows,
      counts,
      elsewhere: searching && !listsOwn ? tabsMatching(counts, tab) : [],
      status: results.status,
      library: listsLibraryParts(tab) ? this.library.view() : null,
      omrSets: listsOnDemandSets(tab) ? onDemandSets : null,
      setFilter: this.setFilter,
      browsingSets,
      hiddenThirdParty:
        searching && !catalog.allowThirdParty
          ? hiddenMatches(catalog, parsed, filter, libraryParts)
          : null,
    };
  }
}
