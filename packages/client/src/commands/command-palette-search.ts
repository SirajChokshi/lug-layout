import { inject, injectable } from "inversify";
import type { CatalogRow } from "../catalog/catalog-results.ts";
import {
  catalogIndexes,
  wordSources,
  stillLoading,
  type CatalogIndexes,
} from "../catalog/catalog-words.ts";
import type { ICatalogSearch } from "../catalog/catalog-search.ts";
import { closestRows } from "../catalog/closest-matches.ts";
import type { ILibraryPartSearch } from "../catalog/library-part-search.ts";
import { LibraryQuery } from "../catalog/library-query.ts";
import { ANY_OMR_SET } from "../catalog/omr-set-index.ts";
import type { IOmrSetSearch } from "../catalog/omr-set-search.ts";
import type { IPaletteCatalog } from "../catalog/palette-catalog.ts";
import type { IPaletteMemory } from "../catalog/palette-memory.ts";
import { understoodQuery } from "../catalog/understood-query.ts";
import type { IEditor } from "../edit/editor.ts";
import {
  COMMAND_CATALOG_SEARCH,
  COMMAND_LIBRARY_PART_SEARCH,
  COMMAND_OMR_SET_SEARCH,
  EDITOR,
  PALETTE_CATALOG,
  PALETTE_MEMORY,
} from "../tokens.ts";
import {
  itemsNotListedAsParts,
  namesCommand,
  searchPalette,
  type PaletteResult,
} from "./command-search.ts";
import type { CommandId } from "./editor-commands.ts";

type PaletteFind = (
  query: string,
  enabled: (id: CommandId) => boolean,
) => ReadonlyArray<PaletteResult>;

export interface CommandPaletteSnapshot {
  readonly find: PaletteFind;
}

export interface ICommandPaletteSearch {
  subscribe(listener: () => void): () => void;
  snapshot(): CommandPaletteSnapshot;
  open(): void;
  search(query: string): void;
}

interface ClosestAnswer {
  readonly asked: ReadonlyArray<unknown>;
  readonly rows: ReadonlyArray<CatalogRow>;
}

@injectable()
export class CommandPaletteSearch implements ICommandPaletteSearch {
  private readonly listeners = new Set<() => void>();
  private state: CommandPaletteSnapshot;
  private typed = LibraryQuery.parse("");
  private query = LibraryQuery.parse("");
  private searching = false;
  private lastClosest: ClosestAnswer = { asked: [], rows: [] };

  constructor(
    @inject(PALETTE_CATALOG)
    private readonly catalog: Pick<IPaletteCatalog, "snapshot" | "subscribe">,
    @inject(COMMAND_CATALOG_SEARCH) private readonly catalogSearch: ICatalogSearch,
    @inject(PALETTE_MEMORY) private readonly memory: Pick<IPaletteMemory, "snapshot" | "subscribe">,
    @inject(COMMAND_LIBRARY_PART_SEARCH) private readonly library: ILibraryPartSearch,
    @inject(COMMAND_OMR_SET_SEARCH) private readonly omrSets: IOmrSetSearch,
    @inject(EDITOR) private readonly editor: Pick<IEditor, "placedCopies" | "namedGroups">,
  ) {
    this.state = this.searched();
    catalog.subscribe(() => this.update());
    catalogSearch.subscribe(() => this.update());
    memory.subscribe(() => this.update());
    library.subscribe(() => this.update());
    omrSets.subscribe(() => this.update());
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): CommandPaletteSnapshot {
    return this.state;
  }

  open(): void {
    this.library.open();
    this.omrSets.open();
  }

  search(query: string): void {
    this.searchFor(LibraryQuery.parse(query));
  }

  private searchFor(typed: LibraryQuery): void {
    const parsed = this.understood(typed);
    this.typed = typed;
    this.query = parsed;
    this.searching = true;
    this.catalogSearch.search(parsed.remoteText);
    const { offeredParts, itemIds } = this.catalog.snapshot();
    this.library.search(parsed, offeredParts);
    this.omrSets.search(parsed, itemIds);
    this.searching = false;
    this.publish();
  }

  private indexes(): CatalogIndexes {
    const { findIndex: index, assemblies } = this.catalog.snapshot();
    return catalogIndexes({ index, assemblies }, this.library, this.omrSets);
  }

  private understood(typed: LibraryQuery): LibraryQuery {
    return namesCommand(typed.text) ? typed : understoodQuery(typed, wordSources(this.indexes()));
  }

  private closest(
    query: LibraryQuery,
    listed: ReadonlyArray<CatalogRow>,
  ): ReadonlyArray<CatalogRow> {
    if (namesCommand(query.text) || stillLoading(this.library) || stillLoading(this.omrSets)) {
      return [];
    }
    const indexes = this.indexes();
    const catalog = this.catalog.snapshot();
    const asked = [
      catalog,
      indexes.parts,
      indexes.sets,
      query.text,
      listed.map((row) => row.key).join(),
    ];
    if (asked.some((value, nth) => value !== this.lastClosest.asked[nth])) {
      const { rowOfPart, offeredParts, itemIds } = catalog;
      const rows = closestRows(
        query,
        {
          ...indexes,
          items: (hits, parts) => itemsNotListedAsParts(indexes.index, hits, parts),
          accepts: () => true,
          rowOfPart,
          offeredParts,
          itemIds,
          setFilter: ANY_OMR_SET,
        },
        listed,
      );
      this.lastClosest = { asked, rows };
    }
    return this.lastClosest.rows;
  }

  private update(): void {
    if (this.searching) return;
    const current = this.understood(this.typed);
    if (current.text === this.query.text) {
      this.query = current;
      this.publish();
    } else this.searchFor(this.typed);
  }

  private publish(): void {
    this.state = this.searched();
    for (const listener of this.listeners) listener();
  }

  private searched(): CommandPaletteSnapshot {
    const { catalog, findIndex: index, rowOfPart, assemblies } = this.catalog.snapshot();
    const sources = {
      understood: (query: LibraryQuery) =>
        query.text === this.typed.text ? this.query : this.understood(query),
      closest: (query: LibraryQuery, listed: ReadonlyArray<CatalogRow>) =>
        this.closest(query, listed),
      catalog,
      index,
      rowOfPart,
      assemblies,
      recent: this.memory.snapshot().recents,
      remote: this.catalogSearch.view(),
      library: this.library.view(),
      libraryParts: this.library.loaded(),
      sets: this.omrSets.view(),
      placed: this.editor.placedCopies.bind(this.editor),
      groups: this.editor.namedGroups.bind(this.editor),
    };
    return { find: (query, enabled) => searchPalette(query, { ...sources, enabled }) };
  }
}
