import { inject, injectable } from "inversify";
import { errorText } from "../edit/error-text.ts";
import { LIBRARY_PART_INDEX_SOURCE } from "../tokens.ts";
import type { ILibraryPartIndexSource } from "./library-part-index-source.ts";
import type {
  LibraryPartHit,
  LibraryPartIndex,
  LibraryPartShelf,
  LibraryPartView,
} from "./library-part-index.ts";
import { LibraryQuery } from "./library-query.ts";

export type LibrarySearchStatus = "off" | "idle" | "loading" | "ready" | "unavailable";

export interface LibrarySearchView {
  readonly query: string;
  readonly status: LibrarySearchStatus;
  readonly hits: ReadonlyArray<LibraryPartHit>;
  readonly offered: ReadonlyArray<LibraryPartHit>;
  readonly total: number;
  readonly parts: number;
  readonly shelves: ReadonlyArray<LibraryPartShelf>;
  readonly error: string | null;
}

export interface ILibraryPartSearch {
  view(): LibrarySearchView;
  hasWord(word: string): boolean;
  subscribe(listener: () => void): () => void;
  search(query: LibraryQuery, excluded: ReadonlySet<string>): void;
  open(): void;
  part(id: string): LibraryPartView | null;
}

const LIBRARY_RESULT_LIMIT = 200;
const MIN_QUERY_LENGTH = 2;
const NOTHING_EXCLUDED: ReadonlySet<string> = new Set();
const NO_SHELVES: ReadonlyArray<LibraryPartShelf> = [];

@injectable()
export class LibraryPartSearch implements ILibraryPartSearch {
  private readonly listeners = new Set<() => void>();
  private index: LibraryPartIndex | null = null;
  private loading: Promise<void> | null = null;
  private absent = false;
  private excluded = NOTHING_EXCLUDED;
  private query = LibraryQuery.parse("");
  private state: LibrarySearchView = {
    query: "",
    status: "idle",
    hits: [],
    offered: [],
    total: 0,
    parts: 0,
    shelves: NO_SHELVES,
    error: null,
  };

  constructor(
    @inject(LIBRARY_PART_INDEX_SOURCE) private readonly source: ILibraryPartIndexSource,
  ) {}

  view(): LibrarySearchView {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  hasWord(word: string): boolean {
    return (this.index ?? this.source.built())?.hasWord(word) ?? false;
  }

  part(id: string): LibraryPartView | null {
    return (this.index ?? this.source.built())?.part(id) ?? null;
  }

  open(): void {
    if (this.index !== null || this.absent || this.loading !== null) return;
    const built = this.source.built();
    if (built !== null) {
      this.set(this.adopted(built));
      return;
    }
    this.set({ ...this.state, status: "loading", error: null });
    void this.load();
  }

  search(query: LibraryQuery, excluded: ReadonlySet<string>): void {
    const trimmed = query.text;
    if (trimmed === this.state.query && excluded === this.excluded) return;
    this.excluded = excluded;
    this.query = query;
    if (this.absent) {
      this.set({ ...this.state, query: trimmed, status: "off", hits: [], offered: [], total: 0 });
      return;
    }
    if (trimmed.length < MIN_QUERY_LENGTH) {
      this.set({ ...this.state, query: trimmed, status: "idle", hits: [], offered: [], total: 0 });
      return;
    }
    if (this.index !== null) {
      this.set(this.searched(this.index, query));
      return;
    }
    const built = this.source.built();
    if (built !== null) {
      this.set(this.adopted(built));
      return;
    }
    this.set({
      ...this.state,
      query: trimmed,
      status: "loading",
      hits: [],
      offered: [],
      total: 0,
      error: null,
    });
    void this.load();
  }

  private adopted(index: LibraryPartIndex): LibrarySearchView {
    this.index = index;
    return { ...this.searched(index, this.query), shelves: index.shelves() };
  }

  private load(): Promise<void> {
    this.loading ??= this.source.index().then(
      (index) => {
        this.loading = null;
        if (index === null) {
          this.absent = true;
          this.set({ ...this.state, status: "off", hits: [], offered: [], total: 0 });
          return;
        }
        this.set(this.adopted(index));
      },
      (error: unknown) => {
        this.loading = null;
        this.set({
          ...this.state,
          status: "unavailable",
          hits: [],
          offered: [],
          total: 0,
          error: errorText(error),
        });
      },
    );
    return this.loading;
  }

  private searched(index: LibraryPartIndex, query: LibraryQuery): LibrarySearchView {
    const { text } = query;
    const { shelves } = this.state;
    if (text.length < MIN_QUERY_LENGTH) {
      return {
        query: text,
        status: "idle",
        hits: [],
        offered: [],
        total: 0,
        parts: index.size,
        shelves,
        error: null,
      };
    }
    const { hits, offered, total } = index.search(query, LIBRARY_RESULT_LIMIT, this.excluded);
    return {
      query: text,
      status: "ready",
      hits,
      offered,
      total,
      parts: index.size,
      shelves,
      error: null,
    };
  }

  private set(next: LibrarySearchView): void {
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}
