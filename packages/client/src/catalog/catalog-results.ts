import type { LibraryPartHit } from "./library-part-index.ts";
import type { OmrSetHit } from "./omr-set-index.ts";
import type { PaletteEntry } from "./palette-index.ts";
import type { CatalogItemView, SkippedCatalogModel } from "./placeable-catalog.ts";
import { qualityRank, type MatchQuality } from "./search-text.ts";
import type { SetAssemblyHit, SetAssemblyView } from "./set-assemblies.ts";

export interface RankedItem {
  readonly entry: PaletteEntry;
  readonly items: ReadonlyArray<CatalogItemView>;
  readonly chosen: CatalogItemView | undefined;
  readonly preview: CatalogItemView | undefined;
  readonly trackBrush: string | null;
}

export type CatalogRow =
  | {
      readonly kind: "item";
      readonly key: string;
      readonly quality: MatchQuality;
      readonly row: RankedItem;
    }
  | {
      readonly kind: "unplaceable";
      readonly key: string;
      readonly quality: MatchQuality;
      readonly model: SkippedCatalogModel;
    }
  | {
      readonly kind: "part";
      readonly key: string;
      readonly quality: MatchQuality;
      readonly hit: LibraryPartHit;
    }
  | {
      readonly kind: "assembly";
      readonly key: string;
      readonly quality: MatchQuality;
      readonly assembly: SetAssemblyView;
    }
  | {
      readonly kind: "set";
      readonly key: string;
      readonly quality: MatchQuality;
      readonly set: OmrSetHit;
    };

export interface RankedSources {
  readonly items: ReadonlyArray<{ readonly row: RankedItem; readonly quality: MatchQuality }>;
  readonly unplaceable: ReadonlyArray<{
    readonly model: SkippedCatalogModel;
    readonly quality: MatchQuality;
  }>;
  readonly parts: ReadonlyArray<LibraryPartHit>;
  readonly assemblies?: ReadonlyArray<SetAssemblyHit>;
  readonly sets: ReadonlyArray<OmrSetHit>;
}

const PLACEABLE_NOW = 0;
const DOWNLOADED_ON_PICK = 1;
const NO_MODEL = 2;

const SOURCE_ORDER: Readonly<Record<CatalogRow["kind"], number>> = {
  item: 0,
  assembly: 1,
  part: 2,
  set: 3,
  unplaceable: 4,
};

function standing(row: CatalogRow): number {
  switch (row.kind) {
    case "item":
    case "assembly":
      return PLACEABLE_NOW;
    case "part":
      return row.hit.part.unplaceable === true ? NO_MODEL : PLACEABLE_NOW;
    case "set":
      return row.set.models.length > 0 ? DOWNLOADED_ON_PICK : NO_MODEL;
    case "unplaceable":
      return NO_MODEL;
    default: {
      const unhandled: never = row;
      throw new Error(`unhandled catalog row ${String(unhandled)}`);
    }
  }
}

function identifiedSet(row: CatalogRow): boolean {
  return row.kind === "set" && row.set.identified === true;
}

function listedLast(row: CatalogRow): number {
  return standing(row) === NO_MODEL && !identifiedSet(row) ? 1 : 0;
}

function behindSetsNamedInFull(row: CatalogRow): number {
  switch (row.kind) {
    case "item":
    case "assembly":
      return 0;
    case "set":
      return row.set.namedInFull === true && row.set.models.length > 0 ? 0 : 1;
    case "part":
    case "unplaceable":
      return 1;
    default: {
      const unhandled: never = row;
      throw new Error(`unhandled catalog row ${String(unhandled)}`);
    }
  }
}

export function rankedRows(sources: RankedSources): ReadonlyArray<CatalogRow> {
  const rows: CatalogRow[] = [
    ...sources.items.map(({ row, quality }): CatalogRow => ({
      kind: "item",
      key: `item:${row.entry.key}`,
      quality,
      row,
    })),
    ...sources.parts.map((hit): CatalogRow => ({
      kind: "part",
      key: `part:${hit.part.id}`,
      quality: hit.quality,
      hit,
    })),
    ...(sources.assemblies ?? []).map(({ assembly, quality }): CatalogRow => ({
      kind: "assembly",
      key: `assembly:${assembly.item}`,
      quality,
      assembly,
    })),
    ...sources.sets.map((set): CatalogRow => ({
      kind: "set",
      key: `set:${set.number}`,
      quality: set.quality,
      set,
    })),
    ...sources.unplaceable.map(({ model, quality }): CatalogRow => ({
      kind: "unplaceable",
      key: `unplaceable:${model.item.id}`,
      quality,
      model,
    })),
  ];
  const position = new Map(rows.map((row, at) => [row, at]));
  return rows.toSorted(
    (a, b) =>
      listedLast(a) - listedLast(b) ||
      qualityRank(b.quality) - qualityRank(a.quality) ||
      behindSetsNamedInFull(a) - behindSetsNamedInFull(b) ||
      standing(a) - standing(b) ||
      SOURCE_ORDER[a.kind] - SOURCE_ORDER[b.kind] ||
      (position.get(a) ?? 0) - (position.get(b) ?? 0),
  );
}
