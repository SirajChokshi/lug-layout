import { decode } from "@brr/schema/decode";
import {
  LEGACY_LIBRARY_FILTERS_VERSION,
  LIBRARY_FILTERS_VERSION,
  StoredLibraryFilters,
  type LibraryFilter,
  type LibraryFilters as LibraryFiltersRecord,
} from "@brr/schema/palette";
import { injectable } from "inversify";
import { PALETTE_TABS, type PaletteTab } from "./palette-index.ts";

export type { LibraryFilter } from "@brr/schema/palette";

export const NO_FILTER: LibraryFilter = { query: "", color: null };

function isPaletteTab(tab: string): tab is PaletteTab {
  return (PALETTE_TABS as ReadonlyArray<string>).includes(tab);
}

function sameFilter(a: LibraryFilter, b: LibraryFilter): boolean {
  return a.query === b.query && a.color === b.color;
}

function shownFilter(record: StoredLibraryFilters): LibraryFilter {
  switch (record.version) {
    case LIBRARY_FILTERS_VERSION:
      return record.filter;
    case LEGACY_LIBRARY_FILTERS_VERSION:
      return record.scope === "shared" ? record.shared : (record.tabs[record.tab] ?? NO_FILTER);
    default: {
      const unhandled: never = record;
      throw new Error(`unhandled library filters ${JSON.stringify(unhandled)}`);
    }
  }
}

export class LibraryFilters {
  static readonly DEFAULT = new LibraryFilters("all", NO_FILTER);

  private constructor(
    readonly tab: PaletteTab,
    private readonly filter: LibraryFilter,
  ) {}

  static fromRecord(record: StoredLibraryFilters): LibraryFilters {
    return new LibraryFilters(isPaletteTab(record.tab) ? record.tab : "all", shownFilter(record));
  }

  current(): LibraryFilter {
    return this.filter;
  }

  withTab(tab: PaletteTab): LibraryFilters {
    if (tab === this.tab) return this;
    return new LibraryFilters(tab, this.filter);
  }

  withQuery(query: string): LibraryFilters {
    return this.withFilter({ ...this.filter, query });
  }

  withColor(color: number | null): LibraryFilters {
    return this.withFilter({ ...this.filter, color });
  }

  toRecord(): LibraryFiltersRecord {
    return { version: LIBRARY_FILTERS_VERSION, tab: this.tab, filter: this.filter };
  }

  private withFilter(filter: LibraryFilter): LibraryFilters {
    if (sameFilter(filter, this.filter)) return this;
    return new LibraryFilters(this.tab, filter);
  }
}

export function readLibraryFilters(raw: string | null): LibraryFilters {
  if (raw === null) return LibraryFilters.DEFAULT;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return LibraryFilters.DEFAULT;
  }
  const decoded = decode(StoredLibraryFilters, parsed);
  return decoded.ok ? LibraryFilters.fromRecord(decoded.value) : LibraryFilters.DEFAULT;
}

export interface ILibraryFilterStore {
  load(): LibraryFilters;
  save(filters: LibraryFilters): void;
}

const STORAGE_KEY = "brr.library-filters";

function storedLibraryFilters(): string | null {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

@injectable()
export class LocalStorageLibraryFilterStore implements ILibraryFilterStore {
  load(): LibraryFilters {
    return readLibraryFilters(storedLibraryFilters());
  }

  save(filters: LibraryFilters): void {
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(filters.toRecord()));
    } catch {
      return;
    }
  }
}
