import { inject, injectable } from "inversify";
import { errorText } from "../edit/error-text.ts";
import { nextTask } from "../sheets/next-task.ts";
import { OMR_SET_INDEX_SOURCE } from "../tokens.ts";
import type { LibrarySearchStatus } from "./library-part-search.ts";
import { LibraryQuery } from "./library-query.ts";
import type { IOmrSetIndexSource } from "./omr-set-index-source.ts";
import {
  ANY_OMR_SET,
  type OmrSetIndex,
  type OmrSetFilter,
  type OmrSetHit,
  type OmrThemeChoice,
} from "./omr-set-index.ts";

export interface OmrSetSearchView {
  readonly query: string;
  readonly status: LibrarySearchStatus;
  readonly hits: ReadonlyArray<OmrSetHit>;
  readonly total: number;
  readonly sets: number;
  readonly modelled: number;
  readonly withoutModel: number;
  readonly filter: OmrSetFilter;
  readonly browsing: boolean;
  readonly themes: ReadonlyArray<OmrThemeChoice>;
  readonly subthemes: ReadonlyArray<OmrThemeChoice>;
  readonly error: string | null;
}

export interface IOmrSetSearch {
  view(): OmrSetSearchView;
  subscribe(listener: () => void): () => void;
  search(query: LibraryQuery, inCatalog: ReadonlySet<string>, filter?: OmrSetFilter): void;
  open(): void;
  loaded(): OmrSetIndex | null;
}

const OMR_SET_RESULT_LIMIT = 500;
const NO_THEMES: ReadonlyArray<OmrThemeChoice> = [];
const MIN_QUERY_LENGTH = 2;
const SEARCH_INDEX_SLICE = 64;
const SEARCH_INDEX_BUDGET_MS = 8;
const NOTHING_IN_CATALOG: ReadonlySet<string> = new Set();

@injectable()
export class OmrSetSearch implements IOmrSetSearch {
  private readonly listeners = new Set<() => void>();
  private index: OmrSetIndex | null = null;
  private loading: Promise<void> | null = null;
  private absent = false;
  private inCatalog = NOTHING_IN_CATALOG;
  private filter = ANY_OMR_SET;
  private query = LibraryQuery.parse("");
  private state: OmrSetSearchView = {
    query: "",
    status: "idle",
    hits: [],
    total: 0,
    sets: 0,
    modelled: 0,
    withoutModel: 0,
    filter: ANY_OMR_SET,
    browsing: false,
    themes: NO_THEMES,
    subthemes: NO_THEMES,
    error: null,
  };

  constructor(@inject(OMR_SET_INDEX_SOURCE) private readonly source: IOmrSetIndexSource) {}

  view(): OmrSetSearchView {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  search(
    query: LibraryQuery,
    inCatalog: ReadonlySet<string>,
    filter: OmrSetFilter = ANY_OMR_SET,
  ): void {
    const same = query.text === this.state.query && inCatalog === this.inCatalog;
    if (same && filter === this.filter) return;
    this.inCatalog = inCatalog;
    this.query = query;
    this.filter = filter;
    const asked = query.text.length >= MIN_QUERY_LENGTH || filter.theme.length > 0;
    if (this.absent) {
      this.set({ ...this.state, query: query.text, status: "off", hits: [], total: 0 });
    } else if (this.index !== null || !asked) {
      this.set(this.searched());
    } else {
      this.set({ ...this.state, query: query.text, status: "loading", hits: [], total: 0 });
      void this.load();
    }
  }

  loaded(): OmrSetIndex | null {
    return this.index?.searchable === true ? this.index : null;
  }

  open(): void {
    if (this.index !== null || this.absent || this.loading !== null) return;
    void this.load();
  }

  private load(): Promise<void> {
    this.loading ??= this.source.index().then(
      (index) => {
        this.loading = null;
        if (index === null) {
          this.absent = true;
          this.set({ ...this.state, status: "off", hits: [], total: 0 });
          return;
        }
        this.index = index;
        this.set(this.searched());
        void this.indexForSearch(index);
      },
      (error: unknown) => {
        this.loading = null;
        this.set({
          ...this.state,
          status: "unavailable",
          hits: [],
          total: 0,
          error: errorText(error),
        });
      },
    );
    return this.loading;
  }

  private async indexForSearch(index: OmrSetIndex): Promise<void> {
    while (!index.searchable) {
      await nextTask();
      const started = performance.now();
      do index.indexForSearch(SEARCH_INDEX_SLICE);
      while (!index.searchable && performance.now() - started < SEARCH_INDEX_BUDGET_MS);
    }
    if (this.state.status === "loading") this.set(this.searched());
  }

  private searched(): OmrSetSearchView {
    const { text } = this.query;
    const { index, filter } = this;
    const [root] = filter.theme;
    const known = {
      sets: index?.size ?? 0,
      modelled: index?.modelled ?? 0,
      filter,
      themes: index?.themes([]) ?? NO_THEMES,
      subthemes: index !== null && root !== undefined ? index.themes([root]) : NO_THEMES,
      error: null,
    };
    const idle = { query: text, status: "idle", hits: [], total: 0, withoutModel: 0 } as const;
    if (index === null) return { ...idle, ...known, browsing: false };
    if (text.length >= MIN_QUERY_LENGTH) {
      if (!index.searchable) return { ...idle, ...known, status: "loading", browsing: false };
      const found = index.search(this.query, OMR_SET_RESULT_LIMIT, this.inCatalog, filter);
      return { query: text, status: "ready", ...found, ...known, browsing: false };
    }
    if (filter.theme.length === 0) return { ...idle, ...known, browsing: false };
    const browsed = index.browse(filter, OMR_SET_RESULT_LIMIT, this.inCatalog);
    return { query: text, status: "ready", ...browsed, ...known, browsing: true };
  }

  private set(next: OmrSetSearchView): void {
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}
