import { inject, injectable } from "inversify";
import type { ICatalogSearch } from "../catalog/catalog-search.ts";
import type { ILibraryPartSearch } from "../catalog/library-part-search.ts";
import { LibraryQuery } from "../catalog/library-query.ts";
import type { IOmrSetSearch } from "../catalog/omr-set-search.ts";
import type { IPaletteCatalog } from "../catalog/palette-catalog.ts";
import type { IPaletteMemory } from "../catalog/palette-memory.ts";
import type { IEditor } from "../edit/editor.ts";
import {
  COMMAND_CATALOG_SEARCH,
  COMMAND_LIBRARY_PART_SEARCH,
  COMMAND_OMR_SET_SEARCH,
  EDITOR,
  PALETTE_CATALOG,
  PALETTE_MEMORY,
} from "../tokens.ts";
import { searchPalette, type PaletteResult } from "./command-search.ts";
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
    const parsed = LibraryQuery.parse(query);
    this.catalogSearch.search(parsed.remoteText);
    const { offeredParts, itemIds } = this.catalog.snapshot();
    this.library.search(parsed, offeredParts);
    this.omrSets.search(parsed, itemIds);
  }

  private update(): void {
    this.state = this.searched();
    for (const listener of this.listeners) listener();
  }

  private searched(): CommandPaletteSnapshot {
    const { catalog, findIndex: index, rowOfPart, assemblies } = this.catalog.snapshot();
    const sources = {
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
