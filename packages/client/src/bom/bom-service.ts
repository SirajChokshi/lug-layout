import { PART_BUNDLE_LOADER, type IPartBundleLoader } from "@brr/catalog";
import { isCustomPartId, type BundleLod, type NotDrawnSection } from "@brr/schema/bundle";
import {
  brickLinkWantedListXml,
  catalogOf,
  EXACT_PARTS_ONLY,
  isPieceOfPart,
  RealSetInputs,
  ownVsBuy,
  partsLedger,
  plainBomCsv,
  rebrickableCsv,
  resolveLines,
  sheetCopies,
  soldAssembled,
  withSheetCopies,
  type BomCounter,
  type BudgetCost,
  type PartsLedger,
  type BomLine,
  type CatalogBom,
  type CatalogSystem,
  type Crosswalk,
  type FileColorRef,
  type OwnBuyLine,
  type OwnedEquivalents,
  type OwnedParts,
  type PlacementRegion,
  type RepeatedModel,
  type ResolvedLine,
  type SheetCopies,
  type SoldAssembled,
  type StickerFold,
  type TableNeeds,
  type UncountedItem,
  type UncountedWhy,
  type UnknownOwnedPart,
} from "@brr/domain";
import type { LsynthElementLine } from "@brr/import";
import { inject, injectable } from "inversify";
import { partItemId } from "../edit/placeable.ts";
import { partLabel } from "./part-labels.ts";
import type { ShoppingGroup, ShoppingList } from "./shopping-list.ts";

export type BomScope =
  | { readonly kind: "world" }
  | { readonly kind: "region"; readonly region: PlacementRegion }
  | { readonly kind: "selection" }
  | { readonly kind: "plan"; readonly planId: string }
  | { readonly kind: "builder"; readonly builder: number | null };

export interface LsynthInput {
  readonly sourceId: string;
  readonly source: string;
  readonly shortSource: string;
  readonly label: string;
  readonly ldrawColor: number;
  readonly colorName: string;
  readonly quantity: number;
  readonly segments: ReadonlyArray<BomLine>;
  readonly unverified?: boolean;
}

export interface LsynthLine {
  readonly sourceId: string;
  readonly source: string;
  readonly shortSource: string;
  readonly label: string;
  readonly ldrawColor: number;
  readonly colorName: string;
  readonly quantity: number;
  readonly segmentsNotCounted: number;
  readonly unverified?: boolean;
}

export interface LsynthModel {
  readonly id: string;
  readonly label: string;
  readonly shortName: string;
}

export function lsynthInputs(
  model: LsynthModel,
  lines: ReadonlyArray<LsynthElementLine>,
  placements: number,
  colorName: (ldrawColor: number) => string,
): ReadonlyArray<LsynthInput> {
  return lines.map((line) => ({
    sourceId: model.id,
    source: model.label,
    shortSource: model.shortName,
    label: line.label,
    ldrawColor: line.ldrawColor,
    colorName: colorName(line.ldrawColor),
    quantity: line.count * placements,
    ...(line.unverified ? { unverified: true } : {}),
    segments: line.segments.map((segment) => ({
      part: segment.partId,
      ldrawColor: segment.ldrawColor,
      quantity: segment.instances * placements,
    })),
  }));
}

export interface PlacedModel {
  readonly sourceId: string;
  readonly source: string;
  readonly shortSource: string;
  readonly copies: number;
  readonly lines: () => ReadonlyArray<BomLine>;
}

export interface PieceLine {
  readonly sourceId: string;
  readonly source: string;
  readonly shortSource: string;
  readonly part: string;
  readonly ldrawColor: number;
  readonly quantity: number;
}

export interface UnloadedLine {
  readonly ref: string;
  readonly ldrawColor?: number;
  readonly label: string;
  readonly quantity: number;
}

export type LeftOutPiece = Omit<LeftOutLine, "quantity">;

export interface LeftOutLine {
  readonly layout: string;
  readonly name: string;
  readonly reason: string;
  readonly quantity: number;
}

export function leftOutKey({ layout, name, reason }: LeftOutPiece): string {
  return JSON.stringify([layout, name, reason]);
}

export function groupedLeftOut(pieces: Iterable<LeftOutPiece>): ReadonlyArray<LeftOutLine> {
  const lines = new Map<string, LeftOutLine>();
  for (const { layout, name, reason } of pieces) {
    const key = leftOutKey({ layout, name, reason });
    const known = lines.get(key);
    lines.set(key, { layout, name, reason, quantity: (known?.quantity ?? 0) + 1 });
  }
  return [...lines.values()];
}

export interface BroughtModel {
  readonly name: string;
  readonly model: string;
  readonly quantity: number;
}

export interface BroughtTables {
  readonly what: string;
  readonly names: ReadonlyArray<string>;
}

export interface BomInput {
  readonly name: string;
  readonly broughtTables?: ReadonlyArray<BroughtTables>;
  readonly brought?: ReadonlyArray<BroughtModel>;
  readonly layout?: string;
  readonly lod: BundleLod;
  readonly placements: number;
  readonly vehicles: number;
  readonly counter: BomCounter;
  readonly repeated?: ReadonlyArray<RepeatedModel>;
  readonly uncounted: ReadonlyArray<UncountedItem>;
  readonly lsynth: ReadonlyArray<LsynthInput>;
  readonly models?: ReadonlyArray<PlacedModel>;
  readonly unloaded: ReadonlyArray<UnloadedLine>;
  readonly leftOut: ReadonlyArray<LeftOutLine>;
  readonly shopping: ShoppingList | null;
  readonly tables: TableNeeds | null;
  readonly names: PartNames;
}

const UNLOADED_SOURCE = "world file";
const UNLOADED_REASON =
  "couldn't be loaded: the catalog has no such part or colour, so its parts aren't counted";

function unloadedItems(unloaded: ReadonlyArray<UnloadedLine>): ReadonlyArray<UncountedItem> {
  return unloaded.map((line) => ({
    source: UNLOADED_SOURCE,
    item: line.ref,
    ldrawColor: line.ldrawColor ?? null,
    quantity: line.quantity,
    why: "notLoaded" as const,
    reason: UNLOADED_REASON,
  }));
}

function leftOutItems(leftOut: ReadonlyArray<LeftOutLine>): ReadonlyArray<UncountedItem> {
  return leftOut.map((line) => ({
    source: line.layout,
    item: line.name,
    ldrawColor: null,
    quantity: line.quantity,
    why: "leftOut" as const,
    reason: `left out of its layout, so its parts aren't counted: ${line.reason}`,
  }));
}

function countedColors(
  section: NotDrawnSection,
): ReadonlyArray<{ readonly color: number; readonly instances: number }> {
  switch (section.kind) {
    case "customPart":
      return section.colors ?? [];
    case "looseGeometry":
      return [];
    default: {
      const unhandled: never = section;
      throw new Error(`unhandled not-drawn section ${JSON.stringify(unhandled)}`);
    }
  }
}

const NOT_DRAWN_WHY: Readonly<Record<NotDrawnSection["kind"], UncountedWhy>> = {
  customPart: "drawnInFile",
  looseGeometry: "looseGeometry",
};

export interface PartNames {
  part(partId: string): string | null;
  color(ldrawColor: number): string | null;
  fileColor(ldrawColor: number): FileColorRef | null;
}

export const NO_PART_NAMES: PartNames = {
  part: () => null,
  color: () => null,
  fileColor: () => null,
};

export function notDrawnItems(
  source: string,
  sections: ReadonlyArray<NotDrawnSection>,
  placements: number,
): UncountedItem[] {
  if (placements === 0) return [];
  return sections.flatMap((section): UncountedItem[] => {
    const reason = `${section.kind}: ${section.reason}`;
    const why = NOT_DRAWN_WHY[section.kind];
    const colors = countedColors(section);
    if (colors.length === 0) {
      return [{ source, item: section.section, ldrawColor: null, quantity: null, why, reason }];
    }
    return colors.map(({ color, instances }) => ({
      source,
      item: section.section,
      ldrawColor: color,
      quantity: instances * placements,
      why,
      reason,
    }));
  });
}

export interface ItemParts {
  readonly lines: ReadonlyArray<BomLine>;
  readonly lsynth: ReadonlyArray<LsynthInput>;
  readonly unresolved: number;
  readonly singlePart: boolean;
}

export interface PlacedParts {
  readonly lod: BundleLod;
  readonly counts: ReadonlyMap<string, number>;
  partsOf(holder: string): ItemParts;
}

export interface IBomSource {
  bomInput(scope: BomScope): BomInput;
  bomRevision(kind: BomScope["kind"]): string;
  placedPartsRevision(): number;
  placedParts(): PlacedParts;
  itemParts(itemId: string): Promise<ItemParts | null>;
  bomWorld(): number;
  exportName(): string;
}

export interface BudgetedItem {
  readonly lines: ReadonlyArray<BomLine>;
  readonly unresolved: number;
  readonly singlePart: boolean;
}

export interface LibraryBudget {
  itemParts(itemId: string): Promise<BudgetedItem | null>;
  costOf(item: BudgetedItem): BudgetCost | null;
}

export interface LibraryBudgetLedger {
  current(): Promise<LibraryBudget>;
}

export interface BomFiles {
  readonly rebrickableCsv: string;
  readonly brickLinkXml: string;
  readonly plainCsv: string;
}

export interface BomTotals {
  readonly parts: number;
  readonly lines: number;
}

interface ShopSheetCopies {
  readonly rebrickable: SheetCopies;
  readonly bricklink: SheetCopies;
}

export interface BillOfMaterials {
  readonly name: string;
  readonly scope: BomScope;
  readonly brought: ReadonlyArray<BroughtModel>;
  readonly broughtTables: ReadonlyArray<BroughtTables>;
  readonly layout: string;
  readonly disclaimer: string;
  readonly lod: BundleLod;
  readonly placements: number;
  readonly vehicles: number;
  readonly parts: number;
  readonly splitAssemblies: number;
  readonly splitParts: number;
  readonly soldAssembled: SoldAssembled;
  readonly soldWhole: number;
  readonly ldraw: ReadonlyArray<BomLine>;
  readonly sheetCopies: ShopSheetCopies;
  readonly listed: BomTotals;
  readonly uncounted: ReadonlyArray<UncountedItem>;
  readonly notCounted: ReadonlyArray<UncountedItem>;
  readonly unloaded: ReadonlyArray<UnloadedLine>;
  readonly leftOut: ReadonlyArray<LeftOutLine>;
  readonly rebrickable: CatalogBom;
  readonly bricklink: CatalogBom;
  readonly files: BomFiles;
  readonly lsynth: ReadonlyArray<LsynthLine>;
  readonly pieces: ReadonlyArray<PieceLine>;
  readonly shopping: ShoppingList | null;
  readonly tables: TableNeeds | null;
  readonly names: PartNames;
}

interface ToBuyCounts {
  readonly rebrickable: number;
  readonly bricklink: number;
}

export interface LeftOutOfFile {
  readonly noId: number;
  readonly thirdParty: number;
}

interface ToBuyLeftOut {
  readonly rebrickable: LeftOutOfFile;
  readonly bricklink: LeftOutOfFile;
}

export interface ToBuyFolds {
  readonly rebrickable: StickerFold;
  readonly bricklink: StickerFold;
}

export interface OwnVsBuyReport {
  readonly lines: ReadonlyArray<OwnBuyLine>;
  readonly own: number;
  readonly buy: number;
  readonly inFiles: ToBuyCounts;
  readonly leftOut: ToBuyLeftOut;
  readonly folded: ToBuyFolds;
  readonly soldWhole: number;
  readonly plainParts: number;
  readonly unmatched: number;
  readonly custom: number;
  readonly unknown: ReadonlyArray<UnknownOwnedPart>;
  readonly equivalentsRead: boolean;
  readonly shortfall: BomFiles;
}

export interface IBomService {
  billOfMaterials(source: IBomSource, scope: BomScope): Promise<BillOfMaterials>;
  ownVsBuy(bom: BillOfMaterials, owned: OwnedParts): Promise<OwnVsBuyReport>;
  libraryBudget(source: IBomSource, owned: OwnedParts): LibraryBudgetLedger;
}

const NOTHING_UNCOUNTED: ReadonlyArray<UncountedItem> = [];
const NOTHING_BROUGHT: ReadonlyArray<BroughtModel> = [];
const NO_TABLES_BROUGHT: ReadonlyArray<BroughtTables> = [];
const NOTHING_REPEATED: ReadonlyArray<RepeatedModel> = [];
const NO_MODELS: ReadonlyArray<PlacedModel> = [];
const PLACED_ALONE = "placed on its own";
const NO_MODEL = "";

function lineKey(part: string, ldrawColor: number): string {
  return `${part}\u0000${ldrawColor}`;
}

function catalogSells(part: string, crosswalk: Crosswalk): boolean {
  if (isCustomPartId(part)) return false;
  const entry = crosswalk.parts.get(part);
  return (
    entry !== undefined &&
    (entry.rebrickable !== null || entry.bricklink !== null || (entry.components?.length ?? 0) > 0)
  );
}

interface RemovedSegment {
  readonly sourceId: string;
  readonly part: string;
  readonly ldrawColor: number;
  readonly quantity: number;
}

interface WithoutSegments {
  readonly lines: ReadonlyArray<BomLine>;
  readonly lsynth: ReadonlyArray<LsynthLine>;
  readonly removed: ReadonlyArray<RemovedSegment>;
}

function withoutLsynthSegments(
  lines: ReadonlyArray<BomLine>,
  lsynth: ReadonlyArray<LsynthInput>,
  crosswalk: Crosswalk,
): WithoutSegments {
  const removedByLine = new Map<string, number>();
  const removed: RemovedSegment[] = [];
  const listed = lsynth.flatMap(({ segments, ...element }): LsynthLine[] => {
    let segmentsNotCounted = 0;
    for (const segment of segments) {
      if (catalogSells(segment.part, crosswalk)) continue;
      const key = lineKey(segment.part, segment.ldrawColor);
      removedByLine.set(key, (removedByLine.get(key) ?? 0) + segment.quantity);
      removed.push({ sourceId: element.sourceId, ...segment });
      segmentsNotCounted += segment.quantity;
    }
    return segmentsNotCounted === 0 ? [] : [{ ...element, segmentsNotCounted }];
  });
  const kept = lines.flatMap((line) => {
    const quantity = line.quantity - (removedByLine.get(lineKey(line.part, line.ldrawColor)) ?? 0);
    return quantity > 0 ? [{ ...line, quantity }] : [];
  });
  return { lines: kept, lsynth: listed, removed };
}

function countedLines({ lines, lsynth }: ItemParts, crosswalk: Crosswalk): ReadonlyArray<BomLine> {
  return withoutLsynthSegments(lines, lsynth, crosswalk).lines.filter(
    (line) => !isPieceOfPart(line.part, crosswalk),
  );
}

interface WithoutPieces {
  readonly lines: ReadonlyArray<BomLine>;
  readonly pieces: ReadonlyArray<PieceLine>;
}

function withoutPieces(
  lines: ReadonlyArray<BomLine>,
  models: ReadonlyArray<PlacedModel>,
  segments: ReadonlyArray<RemovedSegment>,
  crosswalk: Crosswalk,
): WithoutPieces {
  const left = new Map<string, number>();
  for (const line of lines) {
    if (isPieceOfPart(line.part, crosswalk)) {
      left.set(lineKey(line.part, line.ldrawColor), line.quantity);
    }
  }
  if (left.size === 0) return { lines, pieces: [] };
  const asSegments = new Map<string, number>();
  for (const segment of segments) {
    const key = `${segment.sourceId}\u0000${lineKey(segment.part, segment.ldrawColor)}`;
    asSegments.set(key, (asSegments.get(key) ?? 0) + segment.quantity);
  }
  const pieces: PieceLine[] = [];
  for (const { lines: partsOf, copies, ...model } of models) {
    for (const { part, ldrawColor, quantity } of partsOf()) {
      const key = lineKey(part, ldrawColor);
      const drawn = quantity * copies - (asSegments.get(`${model.sourceId}\u0000${key}`) ?? 0);
      const taken = Math.min(drawn, left.get(key) ?? 0);
      if (taken <= 0) continue;
      left.set(key, (left.get(key) ?? 0) - taken);
      pieces.push({ ...model, part, ldrawColor, quantity: taken });
    }
  }
  for (const line of lines) {
    const quantity = left.get(lineKey(line.part, line.ldrawColor)) ?? 0;
    if (quantity <= 0) continue;
    pieces.push({
      ...line,
      quantity,
      sourceId: NO_MODEL,
      source: PLACED_ALONE,
      shortSource: PLACED_ALONE,
    });
  }
  return { lines: lines.filter((line) => !isPieceOfPart(line.part, crosswalk)), pieces };
}

function withoutExpandedSegments(
  groups: ReadonlyArray<ShoppingGroup>,
  removed: ReadonlyArray<RemovedSegment>,
): ReadonlyArray<ShoppingGroup> {
  const modelLines = new Set(groups.flatMap((group) => group.lines.map((line) => line.id)));
  const expanded = new Map<string, number>();
  for (const segment of removed) {
    if (modelLines.has(segment.sourceId)) continue;
    const id = partItemId(segment.part, segment.ldrawColor);
    expanded.set(id, (expanded.get(id) ?? 0) + segment.quantity);
  }
  if (expanded.size === 0) return groups;
  return groups.flatMap((group) => {
    const lines = group.lines.flatMap((line) => {
      const quantity = line.quantity - (expanded.get(line.id) ?? 0);
      return quantity > 0 ? [{ ...line, quantity }] : [];
    });
    return lines.length > 0 ? [{ ...group, lines }] : [];
  });
}

function shoppingWithoutSegments(
  shopping: ShoppingList | null,
  removed: ReadonlyArray<RemovedSegment>,
): ShoppingList | null {
  if (shopping === null || removed.length === 0) return shopping;
  const segments = new Map<string, number>();
  for (const segment of removed) {
    segments.set(segment.sourceId, (segments.get(segment.sourceId) ?? 0) + segment.quantity);
  }
  const counted = (groups: ShoppingList["asSets"]): ShoppingList["asSets"] =>
    groups.map((group) => ({
      ...group,
      lines: group.lines.map((line) => {
        const notCounted = segments.get(line.id);
        return notCounted === undefined || line.quantity === 0
          ? line
          : { ...line, partsEach: line.partsEach - notCounted / line.quantity };
      }),
    }));
  return {
    ...shopping,
    asSets: withoutExpandedSegments(counted(shopping.asSets), removed),
    asParts: withoutExpandedSegments(counted(shopping.asParts), removed),
  };
}

function totalsOf(lines: ReadonlyArray<BomLine>): BomTotals {
  return { parts: quantityOf(lines), lines: lines.length };
}

function lsynthUncounted(line: LsynthLine): UncountedItem {
  const left = line.segmentsNotCounted;
  const segments = left === 1 ? "1 segment isn't" : `${left} segments aren't`;
  return {
    source: line.source,
    item: line.label,
    ldrawColor: line.ldrawColor,
    quantity: line.quantity,
    why: "lsynth",
    reason: `LSynth hose or string, listed once rather than per segment: its ${segments} counted`,
  };
}

function pieceUncounted(line: PieceLine, names: PartNames): UncountedItem {
  return {
    source: line.source,
    item: partLabel(names, line.part),
    ldrawColor: line.ldrawColor,
    quantity: line.quantity,
    why: "pieceOfPart",
    reason:
      "a piece of a hose, chain or other part that LDraw draws only as part of the whole and no shop sells alone, so it isn't counted: count the whole part yourself",
  };
}

function quantityOf(lines: ReadonlyArray<{ readonly quantity: number }>): number {
  let parts = 0;
  for (const line of lines) parts += line.quantity;
  return parts;
}

function catalogParts(catalog: CatalogBom): number {
  return quantityOf(catalog.lines);
}

function leftOutOf(catalog: CatalogBom): LeftOutOfFile {
  return { noId: quantityOf(catalog.unmapped), thirdParty: quantityOf(catalog.thirdParty) };
}

function buyable(catalog: CatalogBom): number {
  return quantityOf(catalog.lines) + quantityOf(catalog.unmapped) + quantityOf(catalog.thirdParty);
}

function splitAssemblies(ldraw: ReadonlyArray<BomLine>, crosswalk: Crosswalk): number {
  let assemblies = 0;
  for (const line of ldraw) {
    if ((crosswalk.parts.get(line.part)?.components?.length ?? 0) > 0) assemblies += line.quantity;
  }
  return assemblies;
}

interface ShopLines {
  readonly rebrickable: ReadonlyArray<ResolvedLine>;
  readonly bricklink: ReadonlyArray<ResolvedLine>;
}

function foldedAway({ folded }: CatalogBom): number {
  return folded.stickers - folded.sheets;
}

function soldWholeOnBrickLink(rebrickable: CatalogBom, bricklink: CatalogBom): number {
  const foldDifference =
    bricklink.folded.stickers === 0 ? 0 : foldedAway(bricklink) - foldedAway(rebrickable);
  return (
    buyable(rebrickable) +
    quantityOf(rebrickable.custom) -
    (buyable(bricklink) + quantityOf(bricklink.custom)) -
    foldDifference
  );
}

function catalogViews(
  lines: ShopLines,
  copies: ShopSheetCopies,
  uncounted: ReadonlyArray<UncountedItem>,
  crosswalk: Crosswalk,
  disclaimer: string,
  names: PartNames,
): Pick<BillOfMaterials, "rebrickable" | "bricklink" | "files"> {
  const viewFor = (system: CatalogSystem) =>
    withSheetCopies(catalogOf(lines[system], crosswalk, system), copies[system], crosswalk);
  const rebrickable = viewFor("rebrickable");
  const bricklink = viewFor("bricklink");
  return {
    rebrickable,
    bricklink,
    files: {
      get rebrickableCsv() {
        return rebrickableCsv(rebrickable.lines);
      },
      get brickLinkXml() {
        return brickLinkWantedListXml(bricklink.lines, disclaimer);
      },
      get plainCsv() {
        return plainBomCsv(lines.rebrickable, crosswalk, uncounted, disclaimer, (ldrawColor) =>
          names.fileColor(ldrawColor),
        );
      },
    },
  };
}

@injectable()
export class BomService implements IBomService {
  private readonly equivalents = new Map<BundleLod, Promise<OwnedEquivalents>>();

  constructor(@inject(PART_BUNDLE_LOADER) private readonly loader: IPartBundleLoader) {}

  private equivalentsOf(lod: BundleLod, crosswalk: Crosswalk): Promise<OwnedEquivalents> {
    const known = this.equivalents.get(lod);
    if (known) return known;
    const loading = this.loader
      .loadRealSetInputs(lod)
      .then((file) => (file === null ? EXACT_PARTS_ONLY : new RealSetInputs(file, crosswalk)));
    this.equivalents.set(lod, loading);
    loading.catch(() => this.equivalents.delete(lod));
    return loading;
  }

  private async crosswalkOf(
    lod: BundleLod,
  ): Promise<{ readonly crosswalk: Crosswalk; readonly disclaimer: string }> {
    const [crosswalk, { disclaimer }] = await Promise.all([
      this.loader.loadCrosswalk(lod),
      this.loader.loadManifest(lod),
    ]);
    return { crosswalk, disclaimer };
  }

  async billOfMaterials(source: IBomSource, scope: BomScope): Promise<BillOfMaterials> {
    const input = source.bomInput(scope);
    const { crosswalk, disclaimer } = await this.crosswalkOf(input.lod);
    const segments = withoutLsynthSegments(input.counter.lines(), input.lsynth, crosswalk);
    const { lsynth } = segments;
    const { lines: ldraw, pieces } = withoutPieces(
      segments.lines,
      input.models ?? NO_MODELS,
      segments.removed,
      crosswalk,
    );
    const removed = [...segments.removed, ...pieces];
    const notCounted = [
      ...input.uncounted,
      ...lsynth.map(lsynthUncounted),
      ...pieces.map((line) => pieceUncounted(line, input.names)),
      ...unloadedItems(input.unloaded),
      ...leftOutItems(input.leftOut),
    ];
    const listed = totalsOf(ldraw);
    const resolved: ShopLines = {
      rebrickable: resolveLines(ldraw, crosswalk, "rebrickable"),
      bricklink: resolveLines(ldraw, crosswalk, "bricklink"),
    };
    const repeated = input.repeated ?? NOTHING_REPEATED;
    const copies: ShopSheetCopies = {
      rebrickable: sheetCopies(repeated, crosswalk, "rebrickable"),
      bricklink: sheetCopies(repeated, crosswalk, "bricklink"),
    };
    const views = catalogViews(resolved, copies, notCounted, crosswalk, disclaimer, input.names);
    const whole = soldAssembled(resolved.rebrickable);
    return {
      name: input.name,
      scope,
      brought: input.brought ?? NOTHING_BROUGHT,
      broughtTables: input.broughtTables ?? NO_TABLES_BROUGHT,
      layout: input.layout ?? input.name,
      disclaimer,
      lod: input.lod,
      placements: input.placements,
      vehicles: input.vehicles,
      parts: listed.parts,
      splitAssemblies: splitAssemblies(ldraw, crosswalk),
      splitParts: quantityOf(resolved.rebrickable) + whole.pieces - whole.parts - listed.parts,
      soldAssembled: whole,
      soldWhole: soldWholeOnBrickLink(views.rebrickable, views.bricklink),
      ldraw,
      sheetCopies: copies,
      listed,
      uncounted: input.uncounted,
      notCounted,
      unloaded: input.unloaded,
      leftOut: input.leftOut,
      lsynth,
      pieces,
      shopping: shoppingWithoutSegments(input.shopping, removed),
      tables: input.tables,
      names: input.names,
      ...views,
    };
  }

  libraryBudget(source: IBomSource, owned: OwnedParts): LibraryBudgetLedger {
    const counted = new Map<
      string,
      { readonly count: number; readonly lines: ReadonlyArray<ResolvedLine> }
    >();
    const holderLines = new WeakMap<ItemParts, ReadonlyArray<ResolvedLine>>();
    let loaded: Promise<{
      readonly crosswalk: Crosswalk;
      readonly ledger: PartsLedger;
    }> | null = null;
    const start = (lod: BundleLod) =>
      (loaded ??= this.crosswalkOf(lod).then(async ({ crosswalk }) => {
        const equivalents = await this.equivalentsOf(lod, crosswalk).catch(() => EXACT_PARTS_ONLY);
        return { crosswalk, ledger: partsLedger(crosswalk, owned, equivalents) };
      }));
    const itemParts = async (itemId: string): Promise<BudgetedItem | null> => {
      const item = await source.itemParts(itemId);
      if (!item || !loaded) return null;
      const { crosswalk } = await loaded;
      return {
        lines: countedLines(item, crosswalk),
        unresolved: item.unresolved,
        singlePart: item.singlePart,
      };
    };
    return {
      current: async () => {
        const placed = source.placedParts();
        const { crosswalk, ledger } = await start(placed.lod);
        const holdersOf = (holder: string): ReadonlyArray<ResolvedLine> => {
          const parts = placed.partsOf(holder);
          const known = holderLines.get(parts);
          if (known) return known;
          const resolved = resolveLines(countedLines(parts, crosswalk), crosswalk);
          holderLines.set(parts, resolved);
          return resolved;
        };
        for (const [holder, count] of placed.counts) {
          const before = counted.get(holder);
          const lines = holdersOf(holder);
          if (before?.lines === lines) {
            if (before.count !== count) {
              ledger.use(lines, count - before.count);
              counted.set(holder, { count, lines });
            }
            continue;
          }
          if (before) ledger.use(before.lines, -before.count);
          ledger.use(lines, count);
          counted.set(holder, { count, lines });
        }
        for (const [holder, before] of counted) {
          if (placed.counts.has(holder)) continue;
          ledger.use(before.lines, -before.count);
          counted.delete(holder);
        }
        const budget = ledger.budget();
        return {
          itemParts,
          costOf: (item) =>
            budget.costOf(resolveLines(item.lines, crosswalk), item.unresolved, item.singlePart),
        };
      },
    };
  }

  async ownVsBuy(bom: BillOfMaterials, owned: OwnedParts): Promise<OwnVsBuyReport> {
    const { crosswalk, disclaimer } = await this.crosswalkOf(bom.lod);
    const read = await this.equivalentsOf(bom.lod, crosswalk).catch(() => null);
    const equivalents = read ?? EXACT_PARTS_ONLY;
    const comparedFor = (system: CatalogSystem) =>
      ownVsBuy(
        resolveLines(bom.ldraw, crosswalk, system),
        crosswalk,
        owned,
        equivalents,
        bom.sheetCopies[system],
      );
    const compared = comparedFor("rebrickable");
    const onBrickLink = comparedFor("bricklink");
    const shortfall = catalogViews(
      { rebrickable: compared.shortfall, bricklink: onBrickLink.shortfall },
      { rebrickable: compared.sheetsShort, bricklink: onBrickLink.sheetsShort },
      NOTHING_UNCOUNTED,
      crosswalk,
      disclaimer,
      bom.names,
    );
    const buy = buyable(shortfall.rebrickable);
    return {
      lines: compared.lines,
      own: buyable(bom.rebrickable) - buy,
      buy,
      inFiles: {
        rebrickable: catalogParts(shortfall.rebrickable),
        bricklink: catalogParts(shortfall.bricklink),
      },
      leftOut: {
        rebrickable: leftOutOf(shortfall.rebrickable),
        bricklink: leftOutOf(shortfall.bricklink),
      },
      folded: {
        rebrickable: shortfall.rebrickable.folded,
        bricklink: shortfall.bricklink.folded,
      },
      soldWhole: soldWholeOnBrickLink(shortfall.rebrickable, shortfall.bricklink),
      plainParts: compared.buy,
      unmatched: compared.unmatched,
      custom: compared.custom,
      unknown: compared.unknown,
      equivalentsRead: read !== null,
      shortfall: shortfall.files,
    };
  }
}
