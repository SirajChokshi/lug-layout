import { inject, injectable } from "inversify";
import type { EditorSnapshot, IEditor } from "../edit/editor.ts";
import { defaultTrackTool } from "../edit/track-edit-session.ts";
import { EDITOR } from "../tokens.ts";
import { listedInFind, listedOnItsOwn } from "./catalog-listing.ts";
import { PaletteIndex } from "./palette-index.ts";
import { AssemblyIndex, assembliesOf } from "./set-assemblies.ts";

export interface PaletteCatalogSnapshot {
  readonly catalog: EditorSnapshot["catalog"];
  readonly index: PaletteIndex;
  readonly findIndex: PaletteIndex;
  readonly skipped: EditorSnapshot["catalogSkipped"];
  readonly unplaceable: PaletteIndex;
  readonly offeredParts: ReadonlySet<string>;
  readonly itemIds: ReadonlySet<string>;
  readonly assemblies: AssemblyIndex;
}

export interface IPaletteCatalog {
  subscribe(listener: () => void): () => void;
  snapshot(): PaletteCatalogSnapshot;
}

interface IndexedCatalog extends PaletteCatalogSnapshot {
  readonly trackTerms: string;
}

const ELEMENT_NAMESPACE = /^[a-z]+:/u;
const LDRAW_GROUP = "ldraw:";

function offeredParts(catalog: EditorSnapshot["catalog"]): ReadonlySet<string> {
  return new Set(
    catalog.flatMap((item) =>
      item.group.startsWith(LDRAW_GROUP) ? [item.group.slice(LDRAW_GROUP.length)] : [],
    ),
  );
}

function trackTerms(track: EditorSnapshot["track"]): ReadonlyArray<string> {
  return (track?.bom ?? []).flatMap((line) => [
    line.piece.replace(ELEMENT_NAMESPACE, ""),
    line.title,
  ]);
}

function indexCatalog(
  { catalog, catalogSkipped, track, trackTools }: EditorSnapshot,
  previous: IndexedCatalog | null,
): IndexedCatalog {
  const terms = trackTerms(track);
  const tool = defaultTrackTool(trackTools);
  const key = [tool, ...terms].join("\n");
  const sameSkipped = previous?.skipped === catalogSkipped;
  if (previous?.catalog === catalog && previous.trackTerms === key && sameSkipped) return previous;
  const trackTool = tool === null ? [] : [{ entryKey: tool, terms }];
  return {
    catalog,
    trackTerms: key,
    index: new PaletteIndex(catalog.filter(listedOnItsOwn), trackTool),
    findIndex: new PaletteIndex(catalog.filter(listedInFind), trackTool),
    skipped: catalogSkipped,
    unplaceable:
      previous && sameSkipped
        ? previous.unplaceable
        : new PaletteIndex(catalogSkipped.map((model) => model.item)),
    offeredParts: previous?.catalog === catalog ? previous.offeredParts : offeredParts(catalog),
    itemIds:
      previous?.catalog === catalog ? previous.itemIds : new Set(catalog.map((item) => item.id)),
    assemblies:
      previous?.catalog === catalog
        ? previous.assemblies
        : new AssemblyIndex(assembliesOf(catalog)),
  };
}

@injectable()
export class PaletteCatalog implements IPaletteCatalog {
  private readonly listeners = new Set<() => void>();
  private indexed: IndexedCatalog;
  private indexedFrom: EditorSnapshot;

  constructor(@inject(EDITOR) private readonly editor: Pick<IEditor, "snapshot" | "subscribe">) {
    this.indexedFrom = editor.snapshot();
    this.indexed = indexCatalog(this.indexedFrom, null);
    editor.subscribe(() => this.reindex());
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): PaletteCatalogSnapshot {
    return this.indexed;
  }

  private reindex(): void {
    const snapshot = this.editor.snapshot();
    const from = this.indexedFrom;
    if (
      snapshot.catalog === from.catalog &&
      snapshot.catalogSkipped === from.catalogSkipped &&
      snapshot.track === from.track &&
      snapshot.trackTools === from.trackTools
    ) {
      return;
    }
    this.indexedFrom = snapshot;
    const next = indexCatalog(snapshot, this.indexed);
    if (next === this.indexed) return;
    this.indexed = next;
    for (const listener of this.listeners) listener();
  }
}
