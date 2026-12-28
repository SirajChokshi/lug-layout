import { inject, injectable } from "inversify";
import type { EditorSnapshot, IEditor } from "../edit/editor.ts";
import { subscribePacedWhileOpening } from "../edit/opening-pace.ts";
import { defaultTrackTool } from "../edit/track-edit-session.ts";
import { EDITOR } from "../tokens.ts";
import { listedInFind, listedOnItsOwn } from "./catalog-listing.ts";
import { PaletteIndex, type PaletteTerms } from "./palette-index.ts";
import { AssemblyIndex, assembliesOf } from "./set-assemblies.ts";

export interface PaletteCatalogSnapshot {
  readonly catalog: EditorSnapshot["catalog"];
  readonly index: PaletteIndex;
  readonly findIndex: PaletteIndex;
  readonly skipped: EditorSnapshot["catalogSkipped"];
  readonly unplaceable: PaletteIndex;
  readonly offeredParts: ReadonlySet<string>;
  readonly rowOfPart: ReadonlyMap<string, string>;
  readonly itemIds: ReadonlySet<string>;
  readonly assemblies: AssemblyIndex;
  readonly trackBrushes: EditorSnapshot["trackBrushes"];
  readonly trackCategory: EditorSnapshot["trackCategory"];
  readonly thirdParty: PaletteIndex;
  readonly allowThirdParty: boolean;
}

export interface IPaletteCatalog {
  subscribe(listener: () => void): () => void;
  snapshot(): PaletteCatalogSnapshot;
}

interface IndexedCatalog extends PaletteCatalogSnapshot {
  readonly trackTerms: string;
  readonly thirdPartyCatalog: EditorSnapshot["thirdPartyCatalog"];
}

const ELEMENT_NAMESPACE = /^[a-z]+:/u;
const LDRAW_GROUP = "ldraw:";

function rowOfPart(catalog: EditorSnapshot["catalog"]): ReadonlyMap<string, string> {
  return new Map([
    ...catalog.flatMap((item) =>
      item.group.startsWith(LDRAW_GROUP)
        ? [[item.group.slice(LDRAW_GROUP.length), item.color ? item.group : item.id] as const]
        : [],
    ),
    ...catalog.flatMap(({ id, laysParts = [] }) =>
      laysParts.map((part) => [part.replace(ELEMENT_NAMESPACE, ""), id] as const),
    ),
  ]);
}

function offeredParts(catalog: EditorSnapshot["catalog"]): ReadonlySet<string> {
  return new Set(rowOfPart(catalog).keys());
}

function trackTerms(track: EditorSnapshot["track"]): ReadonlyArray<string> {
  return (track?.bom ?? []).flatMap((line) => [
    line.piece.replace(ELEMENT_NAMESPACE, ""),
    line.title,
  ]);
}

function brushTerms({ catalog, trackBrushes }: EditorSnapshot): ReadonlyArray<PaletteTerms> {
  const terms = new Map(trackBrushes.map((brush) => [brush.brush, [brush.name, ...brush.aliases]]));
  return catalog.flatMap((item) => {
    const found = (item.trackBrushes ?? []).flatMap((brush) => terms.get(brush) ?? []);
    return found.length > 0 ? [{ entryKey: item.id, terms: [...new Set(found)] }] : [];
  });
}

function listingIndexes(
  { catalog, trackTools }: EditorSnapshot,
  extraTerms: ReadonlyArray<PaletteTerms>,
  previous: IndexedCatalog | null,
): Pick<PaletteCatalogSnapshot, "index" | "findIndex"> {
  const tools = new Set(trackTools.map((tool) => tool.item));
  return {
    index: new PaletteIndex(
      catalog.filter((item) => listedOnItsOwn(item) && !tools.has(item.id)),
      extraTerms,
      previous?.index,
    ),
    findIndex: new PaletteIndex(catalog.filter(listedInFind), extraTerms, previous?.findIndex),
  };
}

function indexCatalog(snapshot: EditorSnapshot, previous: IndexedCatalog | null): IndexedCatalog {
  const {
    catalog,
    catalogSkipped,
    track,
    trackTools,
    trackBrushes,
    trackCategory,
    thirdPartyCatalog,
    allowThirdParty,
  } = snapshot;
  const terms = trackTerms(track);
  const tool = defaultTrackTool(trackTools);
  const key = [tool, ...trackTools.map((candidate) => candidate.item), "", ...terms].join("\n");
  const sameSkipped = previous?.skipped === catalogSkipped;
  const sameIndex =
    previous?.catalog === catalog &&
    previous.trackTerms === key &&
    previous.trackBrushes === trackBrushes;
  const sameThirdParty = previous?.thirdPartyCatalog === thirdPartyCatalog;
  if (
    sameIndex &&
    sameSkipped &&
    sameThirdParty &&
    previous.trackCategory === trackCategory &&
    previous.allowThirdParty === allowThirdParty
  ) {
    return previous;
  }
  return {
    catalog,
    trackTerms: key,
    trackBrushes,
    trackCategory,
    thirdPartyCatalog,
    allowThirdParty,
    thirdParty:
      previous && sameThirdParty ? previous.thirdParty : new PaletteIndex(thirdPartyCatalog),
    ...(sameIndex && previous
      ? { index: previous.index, findIndex: previous.findIndex }
      : listingIndexes(
          snapshot,
          [...(tool === null ? [] : [{ entryKey: tool, terms }]), ...brushTerms(snapshot)],
          previous,
        )),
    skipped: catalogSkipped,
    unplaceable:
      previous && sameSkipped
        ? previous.unplaceable
        : new PaletteIndex(catalogSkipped.map((model) => model.item)),
    offeredParts: previous?.catalog === catalog ? previous.offeredParts : offeredParts(catalog),
    rowOfPart: previous?.catalog === catalog ? previous.rowOfPart : rowOfPart(catalog),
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
    subscribePacedWhileOpening(editor, () => this.reindex());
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
      snapshot.trackTools === from.trackTools &&
      snapshot.trackBrushes === from.trackBrushes &&
      snapshot.trackCategory === from.trackCategory &&
      snapshot.thirdPartyCatalog === from.thirdPartyCatalog &&
      snapshot.allowThirdParty === from.allowThirdParty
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
