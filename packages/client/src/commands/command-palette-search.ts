import { inject, injectable } from "inversify";
import { catalogIndexes, wordSources, type CatalogIndexes } from "../catalog/catalog-words.ts";
import type { ICatalogSearch } from "../catalog/catalog-search.ts";
import type { ILibraryPartSearch } from "../catalog/library-part-search.ts";
import { LibraryQuery } from "../catalog/library-query.ts";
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
import { namesCommand, searchPalette, type PaletteResult } from "./command-search.ts";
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

@injectable()
export class CommandPaletteSearch implements ICommandPaletteSearch {
  private readonly listeners = new Set<() => void>();
  private state: CommandPaletteSnapshot;
  private typed = LibraryQuery.parse("");
  private query = LibraryQuery.parse("");
  private searching = false;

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

  private update(): void {
    if (this.searching) return;
    if (this.understood(this.typed).text === this.query.text) this.publish();
    else this.searchFor(this.typed);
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
      catalog,
      index,
      rowOfPart,
      assemblies,
      recent: this.memory.snapshot().recents,
      remote: this.catalogSearch.view(),
      library: this.library.view(),
      sets: this.omrSets.view(),
      placed: this.editor.placedCopies.bind(this.editor),
      groups: this.editor.namedGroups.bind(this.editor),
    };
    return { find: (query, enabled) => searchPalette(query, { ...sources, enabled }) };
  }
}
