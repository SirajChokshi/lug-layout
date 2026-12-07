import { PART_BUNDLE_LOADER, type IPartBundleLoader } from "@brr/catalog";
import type { BundleLod, NotDrawnSection } from "@brr/schema/bundle";
import {
  brickLinkWantedListXml,
  catalogOf,
  ownVsBuy,
  plainBomCsv,
  rebrickableCsv,
  resolveLines,
  type BomCounter,
  type BomLine,
  type CatalogBom,
  type Crosswalk,
  type OwnBuyLine,
  type OwnedParts,
  type PlacementRegion,
  type ResolvedLine,
  type StickerFold,
  type TableNeeds,
  type UncountedItem,
  type UncountedWhy,
  type UnknownOwnedPart,
} from "@brr/domain";
import { inject, injectable } from "inversify";
import type { ShoppingList } from "./shopping-list.ts";

export type BomScope =
  | { readonly kind: "world" }
  | { readonly kind: "region"; readonly region: PlacementRegion }
  | { readonly kind: "selection" }
  | { readonly kind: "plan"; readonly planId: string };

export function sceneRegion(scope: BomScope): PlacementRegion | null {
  switch (scope.kind) {
    case "world":
      return null;
    case "region":
      return scope.region;
    case "selection":
      throw new Error("this scene has no selection; choose World or Region");
    case "plan":
      throw new Error("this scene has no plans; choose World or Region");
    default: {
      const unhandled: never = scope;
      throw new Error(`unhandled scope ${String(unhandled)}`);
    }
  }
}

export interface UnloadedLine {
  readonly ref: string;
  readonly ldrawColor: number;
  readonly label: string;
  readonly quantity: number;
}

export interface LeftOutLine {
  readonly layout: string;
  readonly name: string;
  readonly reason: string;
}

export interface BomInput {
  readonly name: string;
  readonly lod: BundleLod;
  readonly placements: number;
  readonly vehicles: number;
  readonly counter: BomCounter;
  readonly uncounted: ReadonlyArray<UncountedItem>;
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
    ldrawColor: line.ldrawColor,
    quantity: line.quantity,
    why: "notLoaded" as const,
    reason: UNLOADED_REASON,
  }));
}

const LEFT_OUT_QUANTITY = 1;

function leftOutItems(leftOut: ReadonlyArray<LeftOutLine>): ReadonlyArray<UncountedItem> {
  return leftOut.map((line) => ({
    source: line.layout,
    item: line.name,
    ldrawColor: null,
    quantity: LEFT_OUT_QUANTITY,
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
}

export const NO_PART_NAMES: PartNames = { part: () => null, color: () => null };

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

export interface IBomSource {
  bomInput(scope: BomScope): BomInput;
  bomRevision(): number;
}

export interface BomFiles {
  readonly rebrickableCsv: string;
  readonly brickLinkXml: string;
  readonly plainCsv: string;
}

export interface BillOfMaterials {
  readonly name: string;
  readonly scope: BomScope;
  readonly lod: BundleLod;
  readonly placements: number;
  readonly vehicles: number;
  readonly parts: number;
  readonly splitAssemblies: number;
  readonly splitParts: number;
  readonly ldraw: ReadonlyArray<BomLine>;
  readonly uncounted: ReadonlyArray<UncountedItem>;
  readonly unloaded: ReadonlyArray<UnloadedLine>;
  readonly leftOut: ReadonlyArray<LeftOutLine>;
  readonly rebrickable: CatalogBom;
  readonly bricklink: CatalogBom;
  readonly files: BomFiles;
  readonly shopping: ShoppingList | null;
  readonly tables: TableNeeds | null;
  readonly names: PartNames;
}

export interface ToBuyCounts {
  readonly rebrickable: number;
  readonly bricklink: number;
}

export interface LeftOutOfFile {
  readonly noId: number;
  readonly thirdParty: number;
}

export interface ToBuyLeftOut {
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
  readonly plainParts: number;
  readonly unmatched: number;
  readonly custom: number;
  readonly unknown: ReadonlyArray<UnknownOwnedPart>;
  readonly shortfall: BomFiles;
}

export interface IBomService {
  billOfMaterials(source: IBomSource, scope: BomScope): Promise<BillOfMaterials>;
  ownVsBuy(bom: BillOfMaterials, owned: OwnedParts): Promise<OwnVsBuyReport>;
}

const NOTHING_UNCOUNTED: ReadonlyArray<UncountedItem> = [];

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

function catalogViews(
  resolved: ReadonlyArray<ResolvedLine>,
  uncounted: ReadonlyArray<UncountedItem>,
  crosswalk: Crosswalk,
  disclaimer: string,
): Pick<BillOfMaterials, "rebrickable" | "bricklink" | "files"> {
  const rebrickable = catalogOf(resolved, crosswalk, "rebrickable");
  const bricklink = catalogOf(resolved, crosswalk, "bricklink");
  return {
    rebrickable,
    bricklink,
    files: {
      rebrickableCsv: rebrickableCsv(rebrickable.lines),
      brickLinkXml: brickLinkWantedListXml(bricklink.lines, disclaimer),
      plainCsv: plainBomCsv(resolved, crosswalk, uncounted, disclaimer),
    },
  };
}

@injectable()
export class BomService implements IBomService {
  constructor(@inject(PART_BUNDLE_LOADER) private readonly loader: IPartBundleLoader) {}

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
    const ldraw = input.counter.lines();
    const resolved = resolveLines(ldraw, crosswalk);
    const parts = input.counter.total();
    return {
      name: input.name,
      scope,
      lod: input.lod,
      placements: input.placements,
      vehicles: input.vehicles,
      parts,
      splitAssemblies: splitAssemblies(ldraw, crosswalk),
      splitParts: quantityOf(resolved) - parts,
      ldraw,
      uncounted: input.uncounted,
      unloaded: input.unloaded,
      leftOut: input.leftOut,
      shopping: input.shopping,
      tables: input.tables,
      names: input.names,
      ...catalogViews(
        resolved,
        [...input.uncounted, ...unloadedItems(input.unloaded), ...leftOutItems(input.leftOut)],
        crosswalk,
        disclaimer,
      ),
    };
  }

  async ownVsBuy(bom: BillOfMaterials, owned: OwnedParts): Promise<OwnVsBuyReport> {
    const { crosswalk, disclaimer } = await this.crosswalkOf(bom.lod);
    const compared = ownVsBuy(resolveLines(bom.ldraw, crosswalk), crosswalk, owned);
    const shortfall = catalogViews(compared.shortfall, NOTHING_UNCOUNTED, crosswalk, disclaimer);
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
      plainParts: compared.buy,
      unmatched: compared.unmatched,
      custom: compared.custom,
      unknown: compared.unknown,
      shortfall: shortfall.files,
    };
  }
}
