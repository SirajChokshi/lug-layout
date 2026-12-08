import {
  BUNDLE_BASE_URL,
  PART_BUNDLE_LOADER,
  undrawnPart,
  type IPartBundleLoader,
  type ModelRecord,
  type PartBundle,
  type PartAsset,
  type PartConnectors,
  type PartMesh,
  type PartModel,
  type PartShapeAsset,
  type PartShapeRecord,
} from "@brr/catalog";
import { BundlePartUnloaded } from "@brr/catalog/part-library-failures";
import type { PlacementTarget } from "@brr/domain";
import type {
  CompiledSource,
  ImportedTrack,
  ImportReport,
  ImportResult,
  LayoutPart,
  LsynthElementLine,
  ModelBake,
  PlacedImport,
  PlacementBake,
  PlacementListener,
  RefusedConnectorRecord,
  StudioReport,
} from "@brr/import";
import { STUD_LDU } from "@brr/math";
import { SCENE_BACKEND, type ChunkInstances, type ISceneBackend } from "@brr/render";
import {
  isCustomPartId,
  type BundleColor,
  type BundleIndex,
  type BundleLod,
  type BundleModelEntry,
  type NotDrawnSection,
  type Vec3,
} from "@brr/schema/bundle";
import { IMPORT_REF_PREFIX, importRef, type ImportedFile } from "@brr/schema/world";
import type { LibraryImport } from "@brr/storage";
import { inject, injectable } from "inversify";
import { originFramedOffsetLdu, type FrameSource } from "../edit/frame-variant.ts";
import { MergedParts } from "../edit/merged-parts.ts";
import { NO_MESHES, type MeshCounts, type MeshProgress } from "../edit/mesh-progress.ts";
import { PLAIN_NUMBER, numberedText, type NumberedName } from "../edit/numbered-name.ts";
import { PartMeshStream } from "../edit/part-mesh-stream.ts";
import {
  IDENTITY_MATRIX,
  NO_VARIANT_OFFSET,
  modelPlaceable,
  partOfItem,
  partPlaceable,
  type Placeable,
  type PlacementModel,
} from "../edit/placeable.ts";
import type { ImportPartCredits } from "../credits/credits-view.ts";
import {
  diagnosedPart,
  type DiagnosedPart,
  type RollingDiagnosticsView,
} from "../inspect/rolling-diagnostics.ts";
import { ImportCancelled } from "../import/import-cancelled.ts";
import type { IModelImporter } from "../import/worker-model-importer.ts";
import { playModel, type PlayModel } from "../play/play-models.ts";
import { boxOfInstances, studPrimitiveBoxes } from "../running-gear/instance-boxes.ts";
import { withStuds } from "../scene/stud-stream.ts";
import { ColorTable, ldrawColors, type ModelCredit } from "../scene/viewer-scene.ts";
import { MODEL_IMPORTER } from "../tokens.ts";
import { catalogItemOf, importListing, type CatalogListing } from "./catalog-listing.ts";
import { importPartCredits } from "./custom-part-credits.ts";
import { PartSolids, type IPartSolids } from "./part-solids.ts";
import { YOUR_MODELS, bundleShelving, type LibraryShelf } from "./library-shelves.ts";
import { modelLabel, withoutYear } from "./model-label.ts";
import { OMR_SETS_LOD, omrModelLabel, pinnedOmrModel } from "./omr-set-index.ts";
import { TRACK_PIECE_PREFIX } from "../edit/track-edit-session.ts";
import { RequestOrder } from "./request-order.ts";
import { itemThumbnail, studPrimitiveMeshes, type ItemThumbnail } from "./thumbnail-scene.ts";
import { thumbnailUrls } from "./thumbnail-urls.ts";
import {
  CORE_REASON,
  ReasonError,
  reasonFor,
  reasonOfError,
  type Reason,
} from "@brr/schema/outcome";
import { REASON, REMEDY } from "../outcomes/outcome-codes.ts";

export interface CatalogColorView {
  readonly code: number;
  readonly name: string;
  readonly rgb: string;
}

export interface CatalogItemView {
  readonly id: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly group: string;
  readonly groupLabel: string;
  readonly color: CatalogColorView | null;
  readonly kind: Placeable["kind"] | "track";
  readonly parts: number;
  readonly studsWide: number;
  readonly studsDeep: number;
  readonly thumbnail: string | null;
  readonly aliases: ReadonlyArray<string>;
  readonly elements: ReadonlyArray<string>;
  readonly displayColor: boolean;
  readonly draggable: boolean;
  readonly toggleable: boolean;
  readonly listedUnder: string | null;
  readonly customParts: number;
  readonly shelf: LibraryShelf | null;
  readonly thirdPartyVendor?: string;
  readonly unverified?: true;
  readonly numbered?: NumberedName;
  readonly officialSet?: true;
  readonly trackBrushes?: ReadonlyArray<string>;
  readonly listing?: CatalogListing;
  readonly theme?: ReadonlyArray<string>;
  readonly planSketch?: string;
}

export interface SkippedCatalogModel {
  readonly item: CatalogItemView;
  readonly reason: string;
}

export interface StartedCatalog {
  readonly items: ReadonlyArray<CatalogItemView>;
  readonly skipped: ReadonlyArray<SkippedCatalogModel>;
  readonly credits: ReadonlyArray<ModelCredit>;
}

interface ImportReports {
  readonly report: ImportReport;
  readonly studio: StudioReport | null;
  readonly instanceReference: Uint32Array;
}

export type CheckedStuds =
  | (ImportReports & { readonly kind: "checked"; readonly placeable: Placeable })
  | {
      readonly kind: "failed";
      readonly failure: Reason;
      readonly report: ImportReport | null;
      readonly studio: StudioReport | null;
      readonly instanceReference: Uint32Array | null;
    };

export type ImportOutcome =
  | (ImportReports & {
      readonly kind: "placeable";
      readonly item: CatalogItemView;
      readonly credit: ModelCredit;
    })
  | {
      readonly kind: "checking";
      readonly item: CatalogItemView;
      readonly credit: ModelCredit;
      readonly pending: Placeable;
      readonly checked: Promise<CheckedStuds>;
    }
  | {
      readonly kind: "refused";
      readonly refusal: Reason;
      readonly lattice: boolean;
      readonly report: ImportReport | null;
      readonly studio: StudioReport | null;
      readonly instanceReference: Uint32Array | null;
    };

export type PartConnectorRecord =
  | { readonly kind: "record"; readonly connectors: PartConnectors }
  | { readonly kind: "missing"; readonly reason: string };

export interface ICatalogAssets {
  meshProgress(): MeshProgress;
  subscribe(listener: () => void): () => void;
  requestMeshes(partIndices: Iterable<number>): void;
  startFarTier(): Promise<void>;
  claimFarModel(placeable: Placeable): Promise<number | null>;
}

export interface IPlaceableCatalog extends ICatalogAssets {
  start(index: BundleIndex): Promise<StartedCatalog>;
  parts(): ReadonlyArray<PartAsset>;
  studPrimitiveBoxes(): ReadonlyArray<Float64Array>;
  colors(): ColorTable;
  placeables(): ReadonlyArray<Placeable | null>;
  itemRefId(itemId: string): number | null;
  refs(): ReadonlyArray<string>;
  resolveRef(ref: string, color: number): PlacementTarget | null;
  movedRef(ref: string): string | null;
  load(refId: number): Promise<Placeable>;
  itemThumbnail(itemId: string, retry: boolean): Promise<ItemThumbnail | null>;
  instancesThumbnail(model: ChunkInstances, retry: boolean): Promise<ItemThumbnail>;
  warmImports(): void;
  prepareImport(file: ImportedFile): void;
  cancelImports(): void;
  addImported(file: LibraryImport): Promise<ImportOutcome>;
  importedTrack(placeable: Placeable): ImportedTrack | null;
  layoutParts(name: string, bytes: Uint8Array): Promise<ReadonlyArray<LayoutPart>>;
  frameSource(file: ImportedFile): Promise<FrameSource>;
  rollingDiagnostics(itemId: string): Promise<RollingDiagnosticsView | null>;
  playModel(placeable: Placeable): PlayModel | null;
  vehicleIssue(placeable: Placeable): string | null;
  rollingStock(): Promise<ReadonlyArray<PlayModel>>;
  notDrawn(placeable: Placeable): ReadonlyArray<NotDrawnSection>;
  lsynth(placeable: Placeable): ReadonlyArray<LsynthElementLine>;
  shortName(placeable: Placeable): string;
  importParts(placeable: Placeable): ImportPartCredits | null;
  baked(placeable: Placeable): Pick<PartModel, "lattice" | "cells" | "glyph"> | null;
  partConnectorRecord(placeableId: string, partIndex: number): Promise<PartConnectorRecord>;
  partSolids(): IPartSolids;
  loadPartSolids(partIndices: ReadonlySet<number>): Promise<void>;
}

interface CatalogSlot {
  readonly id: string;
  readonly group: string;
  readonly worldColor: number;
  readonly view: CatalogItemView;
  readonly model: string | null;
  readonly credit: ModelCredit | null;
}

interface ImportNaming {
  readonly label: string;
  readonly shortName: string;
  readonly officialSet: boolean;
  readonly theme?: ReadonlyArray<string>;
}

interface ResolvedListing {
  readonly label: string;
  readonly shortLabel: string | null;
  readonly color: CatalogColorView | null;
  readonly numbered: NumberedName | null;
  readonly officialSet: boolean;
  readonly listing?: CatalogListing;
  readonly theme?: ReadonlyArray<string>;
}

interface SkippedModel extends SkippedCatalogModel {
  readonly credit: ModelCredit;
}

const FAR_LOD: BundleLod = "far";
export const OFF_GRID: Reason = reasonFor(CORE_REASON.offGrid);
const OFF_GRID_LABEL = "off the stud grid";
const STUDIO_FILE = /\.io$/iu;
const STUDIO_LAYOUT: Reason = {
  code: REASON.studioLayout,
  subjects: [],
  remedies: [{ code: REMEDY.exportAsLdraw, subjects: [] }],
};
const STUDIO_LAYOUT_MESSAGE = "a Studio .io imports as one model, not as a layout";
const IMPORTED_SOURCE = "imported file";
const NOT_IN_BUNDLE_RECORDS = "the bundle's connector packages don't list it";
const NOT_IN_IMPORT_RECORDS = "the import found no connector record for it";
const PREPARED_IMPORTS_KEPT = 8;

interface StartedImport {
  readonly placement: Promise<PlacedImport>;
  readonly imported: Promise<ImportResult>;
}

class AdoptionCancelled extends ImportCancelled {}

class AdoptionCancel {
  private cancelled = false;
  private readonly signal = Promise.withResolvers<never>();

  constructor() {
    this.signal.promise.catch(() => undefined);
  }

  cancel(): void {
    this.cancelled = true;
    this.signal.reject(new AdoptionCancelled());
  }

  async until<T>(work: Promise<T>): Promise<T> {
    this.check();
    const done = await Promise.race([work, this.signal.promise]);
    this.check();
    return done;
  }

  check(): void {
    if (this.cancelled) throw new AdoptionCancelled();
  }
}

interface AddedPlaceable {
  readonly placeable: Placeable;
  readonly model: PlacementModel;
  readonly credit: ModelCredit;
  readonly slot: CatalogSlot;
}

type ImportedParts = Pick<ImportResult, "partIds" | "compiled"> & {
  readonly fileInstanceCount: number;
};

type PlacedSource = Pick<
  PlacedImport,
  | "sections"
  | "bake"
  | "instanceCount"
  | "partIndex"
  | "ldrawColor"
  | "matrices"
  | "partTransforms"
  | "submodels"
>;

function placedModel(placed: PlacedSource): PlacementModel {
  return {
    sections: placed.sections,
    lattice: placed.bake.lattice,
    studCover: null,
    cells: placed.bake.cells,
    instanceCount: placed.instanceCount,
    partIndex: Uint16Array.from(placed.partIndex),
    ldrawColor: placed.ldrawColor,
    matrices: placed.matrices,
    partTransforms: placed.partTransforms,
    submodels: placed.submodels,
    vehicles: placed.bake.vehicles,
  };
}

function withGlyph<M extends PlacementModel>(model: M, bake: Pick<ModelBake, "glyph">): M {
  return bake.glyph === null ? model : { ...model, glyph: bake.glyph };
}

type RefusedImport = Extract<ImportOutcome, { readonly kind: "refused" }>;

function refusedFile(error: unknown): RefusedImport {
  const refusal = reasonOfError(error);
  if (refusal === null) throw error;
  return {
    kind: "refused",
    refusal,
    lattice: false,
    report: null,
    studio: null,
    instanceReference: null,
  };
}

function isRefusedImport(value: object): value is RefusedImport {
  return "refusal" in value;
}

function latticeRefusal(
  bake: Pick<ModelBake, "latticeReason" | "latticeIssue"> | null | undefined,
): Reason | null {
  const reason = bake?.latticeReason ?? null;
  const issue = bake?.latticeIssue ?? null;
  return reason === null || issue === null ? reason : { ...reason, detail: issue };
}

function noLatticeReason({ refusedConnectorRecords: { length } }: ImportReport): Reason {
  return length === 0 ? OFF_GRID : { ...OFF_GRID, count: length };
}

function colorOf(colors: ReadonlyArray<BundleColor>, code: number): BundleColor {
  const color = colors.find((c) => c.code === code);
  if (!color) throw new Error(`LDConfig has no colour ${code}`);
  return color;
}

function footprintArea(part: PartShapeAsset): number {
  return (part.boundsMax[0] - part.boundsMin[0]) * (part.boundsMax[2] - part.boundsMin[2]);
}

function studsAcross(min: number, max: number): number {
  return Math.round((max - min) / STUD_LDU);
}

function catalogItem(
  placeable: Placeable,
  colors: ReadonlyArray<BundleColor>,
  thumbnails: ReadonlyMap<string, string>,
  part: PartShapeAsset | undefined,
): CatalogItemView {
  const colored = placeable.kind === "baseplate" || placeable.kind === "road-plate";
  const produced = part?.producedColors;
  const ldrawNumber = placeable.group.replace(/^ldraw:/u, "");
  const studsWide = Math.round((placeable.box.max[0] - placeable.box.min[0]) / STUD_LDU);
  const studsDeep = Math.round((placeable.box.max[2] - placeable.box.min[2]) / STUD_LDU);
  return {
    id: placeable.id,
    label: placeable.label,
    shortLabel: colored
      ? `${placeable.group.replace(/^[a-z]+:/u, "")} ${studsWide}×${studsDeep}`
      : withoutYear(placeable.label),
    group: placeable.group,
    groupLabel: placeable.groupLabel,
    color: colored ? colorOf(colors, placeable.worldColor) : null,
    kind: placeable.kind,
    parts: placeable.parts.count,
    studsWide,
    studsDeep,
    thumbnail: thumbnails.get(placeable.id) ?? null,
    aliases: produced && produced.rebrickable !== ldrawNumber ? [produced.rebrickable] : [],
    elements:
      produced?.colors.find((color) => color.ldraw === placeable.worldColor)?.elements ?? [],
    displayColor: part !== undefined && part.producedColor === placeable.worldColor,
    draggable: true,
    toggleable: false,
    listedUnder: null,
    customParts: 0,
    shelf: null,
  };
}

function placeableSlot(
  placeable: Placeable,
  colors: ReadonlyArray<BundleColor>,
  thumbnails: ReadonlyMap<string, string>,
  part: PartShapeAsset | undefined,
): CatalogSlot {
  return {
    id: placeable.id,
    group: placeable.group,
    worldColor: placeable.worldColor,
    view: catalogItem(placeable, colors, thumbnails, part),
    model: null,
    credit: placeable.credit,
  };
}

function lazySlot(
  entry: BundleModelEntry,
  thumbnails: ReadonlyMap<string, string>,
  shelf: LibraryShelf,
): CatalogSlot {
  const id = `${entry.origin}:${entry.name}`;
  const label = modelLabel(entry);
  const aabb = entry.lattice?.aabb;
  return {
    id,
    group: id,
    worldColor: 0,
    view: {
      id,
      label,
      shortLabel: withoutYear(label),
      group: id,
      groupLabel: label,
      color: null,
      kind: "model",
      parts: entry.instances,
      studsWide: aabb ? studsAcross(aabb.min[0], aabb.max[0]) : 0,
      studsDeep: aabb ? studsAcross(aabb.min[2], aabb.max[2]) : 0,
      thumbnail: thumbnails.get(id) ?? null,
      aliases: [],
      elements: [],
      displayColor: false,
      draggable: true,
      toggleable: false,
      listedUnder: null,
      customParts: 0,
      shelf,
      ...(entry.set?.theme === undefined ? {} : { theme: entry.set.theme }),
    },
    model: entry.name,
    credit: { name: entry.name, source: entry.source, sections: entry.sections },
  };
}

type ItemPart = NonNullable<ReturnType<typeof partOfItem>>;

function trackPieceParts({
  catalogParts,
  trackCatalog,
}: Pick<BundleIndex, "catalogParts" | "trackCatalog">): ReadonlyMap<string, ItemPart> {
  const laidColor = new Map(catalogParts.map((part) => [part.id, part.displayColor?.ldraw]));
  return new Map(
    trackCatalog.pieces.flatMap((piece) => {
      const ldrawColor = laidColor.get(piece.part);
      if (ldrawColor === undefined) return [];
      return [[`${TRACK_PIECE_PREFIX}${piece.id}`, { partId: piece.part, ldrawColor }]];
    }),
  );
}

@injectable()
export class PlaceableCatalog implements IPlaceableCatalog {
  private readonly listeners = new Set<() => void>();
  private lod: BundleLod = "standard";
  private bundleColors: ReadonlyArray<BundleColor> = [];
  private palette: MergedParts | null = null;
  private colorTable: ColorTable | null = null;
  private installedColors = 0;
  private meshes: PartMeshStream | null = null;
  private solids: PartSolids | null = null;
  private progress: MeshProgress = {
    detailedPartMeshes: NO_MESHES,
    farPartMeshes: NO_MESHES,
    farModelMeshes: NO_MESHES,
    undrawnParts: [],
  };
  private slots: CatalogSlot[] = [];
  private movedRefs: ReadonlyMap<string, string> = new Map();
  private trackPieceParts: ReadonlyMap<string, ItemPart> = new Map();
  private studBoxes: ReadonlyArray<Float64Array> = [];
  private studMeshes: ReadonlyArray<PartMesh> = [];
  private trainRefIds: ReadonlyArray<number> = [];
  private placeablesByRefId: Array<Placeable | null> = [];
  private readonly loads = new Map<number, Promise<Placeable>>();
  private readonly modelNames = new Map<Placeable, string>();
  private readonly notDrawnSections = new Map<Placeable, ReadonlyArray<NotDrawnSection>>();
  private readonly importPartsById = new Map<string, ImportPartCredits | null>();
  private readonly lsynthById = new Map<string, ReadonlyArray<LsynthElementLine>>();
  private readonly shortNamesById = new Map<string, string>();
  private readonly variantOffsets = new Map<string, Vec3>();
  private readonly importedTracks = new WeakMap<Placeable, ImportedTrack>();
  private readonly playModels = new Map<string, PlayModel>();
  private readonly vehicleIssues = new Map<string, string>();
  private readonly bakes = new Map<string, Pick<PartModel, "lattice" | "cells" | "glyph">>();
  private readonly requests = new RequestOrder();
  private readonly compiledSources = new Map<string, CompiledSource>();
  private readonly farModelIndex = new Map<string, number>();
  private readonly importRecords = new Map<string, ReadonlyMap<string, PartConnectorRecord>>();
  private readonly broughtRecords = new Map<string, PartConnectors>();
  private readonly prepared = new Map<string, StartedImport>();
  private readonly adoptionCancels = new Set<AdoptionCancel>();
  private readonly finishedImports = new WeakSet<StartedImport>();
  private readonly importing = new Set<string>();
  private preparing: Promise<unknown> | null = null;
  private warmed = false;
  private nextPrepared: ImportedFile | null = null;
  private farReady = false;

  constructor(
    @inject(PART_BUNDLE_LOADER) private readonly loader: IPartBundleLoader,
    @inject(SCENE_BACKEND) private readonly backend: ISceneBackend,
    @inject(BUNDLE_BASE_URL) private readonly bundleBaseUrl: string,
    @inject(MODEL_IMPORTER) private readonly importer: IModelImporter,
  ) {}

  async start(index: BundleIndex): Promise<StartedCatalog> {
    this.lod = index.lod;
    this.bundleColors = index.colors;
    const colorSource = { colors: index.colors, parts: [] };
    const colors = new ColorTable(colorSource);
    for (const color of index.colors) colors.indexOfCode(color.code);
    this.colorTable = colors;
    const [studPrimitives, shapes] = await Promise.all([
      this.loader.loadStudPrimitives(index.lod),
      this.loader.loadPartShapes(index.lod, index.catalogParts),
    ]);
    const palette = new MergedParts(shapes.map(undrawnPart));
    this.palette = palette;
    this.trackPieceParts = trackPieceParts(index);
    this.studBoxes = studPrimitiveBoxes(studPrimitives);
    this.studMeshes = studPrimitiveMeshes(studPrimitives);
    this.meshes = new PartMeshStream(this.loader, this.backend, palette, index.lod, (progress) => {
      this.progress = { ...progress, farModelMeshes: this.progress.farModelMeshes };
      this.notify();
    });
    this.backend.setNeededMeshListener(this.meshes);
    const meshes = this.meshes;
    this.solids = new PartSolids(
      { parts: () => palette.parts, readiness: (partIndex) => meshes.readiness(partIndex) },
      studPrimitives,
    );
    for (const shape of shapes) this.meshes.register(palette.indexOf(shape.id), shape.meshFile);
    const skipped = this.buildCatalog(index, shapes);
    this.backend.setPalette({
      detailed: { parts: palette.parts, studPrimitives },
      colors: colors.toPaletteColors(),
      ldrawColors: ldrawColors(colorSource),
    });
    this.installedColors = colors.size;
    void this.loader.prefetchPartConnectors(index.lod).catch(() => undefined);
    return {
      items: this.slots.map((slot) => slot.view),
      skipped: skipped.map(({ item, reason }) => ({ item, reason })),
      credits: [
        ...this.slots.flatMap((slot) => (slot.credit ? [slot.credit] : [])),
        ...skipped.map(({ credit }) => credit),
      ],
    };
  }

  private buildCatalog(index: BundleIndex, shapes: ReadonlyArray<PartShapeRecord>): SkippedModel[] {
    const palette = this.requirePalette();
    const colors = this.colors();
    const thumbnails = thumbnailUrls(this.bundleBaseUrl, index.lod, index.thumbnails);
    const shapeById = new Map(shapes.map((shape) => [shape.id, shape]));
    const shapeOf = (id: string): PartShapeRecord => {
      const shape = shapeById.get(id);
      if (!shape) throw new Error(`${id} has no shape in the bundle`);
      return shape;
    };
    const groundParts = index.catalogParts
      .filter((part) => part.role === "ground")
      .map((part) => shapeOf(part.id))
      .toSorted((a, b) => footprintArea(b) - footprintArea(a));
    const roadParts = index.catalogParts
      .filter((part) => part.role === "road")
      .map((part) => shapeOf(part.id));
    const placeables: Array<Placeable | null> = [...groundParts, ...roadParts].flatMap((part) => {
      const produced = part.producedColors?.colors ?? [];
      if (produced.length === 0) {
        throw new Error(`${part.id} has no produced colour in the bundle`);
      }
      return produced.map(({ ldraw: code }) =>
        partPlaceable(
          part,
          palette.indexOf(part.id),
          code,
          colorOf(index.colors, code).name,
          palette.parts,
          colors,
          index.tablePlane.depthBelowTopLdu,
        ),
      );
    });
    const slots: CatalogSlot[] = placeables.flatMap((placeable) =>
      placeable
        ? [placeableSlot(placeable, index.colors, thumbnails, shapeOf(placeable.group))]
        : [],
    );
    const skipped: SkippedModel[] = [];
    const trains: number[] = [];
    const shelfOf = bundleShelving(index.models);
    for (const entry of index.models) {
      if (entry.lattice === null) {
        skipped.push({
          item: { ...lazySlot(entry, thumbnails, shelfOf(entry)).view, draggable: false },
          reason: OFF_GRID_LABEL,
          credit: { name: entry.name, source: entry.source, sections: entry.sections },
        });
        continue;
      }
      if (entry.vehicles > 0) trains.push(slots.length);
      placeables.push(null);
      slots.push(lazySlot(entry, thumbnails, shelfOf(entry)));
    }
    this.trainRefIds = trains;
    this.slots = slots;
    this.movedRefs = new Map(
      index.catalogParts.flatMap((part) => (part.movedFrom ?? []).map((old) => [old, part.id])),
    );
    this.placeablesByRefId = placeables;
    return skipped;
  }

  meshProgress(): MeshProgress {
    return this.progress;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  parts(): ReadonlyArray<PartAsset> {
    return this.requirePalette().parts;
  }

  studPrimitiveBoxes(): ReadonlyArray<Float64Array> {
    return this.studBoxes;
  }

  colors(): ColorTable {
    if (!this.colorTable) throw new Error("the catalog has no colour table before it starts");
    return this.colorTable;
  }

  private requirePalette(): MergedParts {
    if (!this.palette) throw new Error("the catalog has no palette before it starts");
    return this.palette;
  }

  placeables(): ReadonlyArray<Placeable | null> {
    return this.placeablesByRefId;
  }

  itemRefId(itemId: string): number | null {
    const refId = this.slots.findIndex((slot) => slot.id === itemId);
    return refId < 0 ? null : refId;
  }

  refs(): ReadonlyArray<string> {
    return this.slots.map((slot) => slot.group);
  }

  resolveRef(ref: string, color: number): PlacementTarget | null {
    return this.slotTarget(ref, color) ?? this.slotTarget(this.movedRef(ref), color);
  }

  movedRef(ref: string): string | null {
    if (this.slots.some((slot) => slot.group === ref)) return null;
    return this.movedRefs.get(ref) ?? null;
  }

  private slotTarget(ref: string | null, color: number): PlacementTarget | null {
    const refId = this.slots.findIndex((slot) => slot.group === ref && slot.worldColor === color);
    const slot = this.slots[refId];
    return slot ? { refId, colorId: slot.worldColor } : null;
  }

  load(refId: number): Promise<Placeable> {
    const loaded = this.placeablesByRefId[refId];
    if (loaded) return Promise.resolve(loaded);
    const pending = this.loads.get(refId);
    if (pending) return pending;
    const model = this.slots[refId]?.model;
    if (model === undefined || model === null) {
      return Promise.reject(new Error(`no catalog item has ref id ${refId}`));
    }
    const loading = this.requests.adopt(this.loader.loadModelRecord(this.lod, model), (record) => {
      const placeable = this.placeablesByRefId[refId] ?? this.modelPlaceableFrom(record);
      this.placeablesByRefId[refId] = placeable;
      return placeable;
    });
    this.loads.set(refId, loading);
    loading.then(
      () => this.loads.delete(refId),
      () => this.loads.delete(refId),
    );
    return loading;
  }

  private modelPlaceableFrom(record: ModelRecord): Placeable {
    const palette = this.requirePalette();
    const colors = this.colors();
    const { entry, model } = record;
    const before = palette.parts.length;
    const parts = record.parts.map(undrawnPart);
    const merged = palette.remap(model, parts);
    for (const part of record.parts) this.meshes?.register(palette.indexOf(part.id), part.meshFile);
    const placeable = modelPlaceable(
      `${entry.origin}:${entry.name}`,
      entry.name,
      modelLabel(entry),
      merged,
      { name: entry.name, source: entry.source, sections: model.sections },
      palette.parts,
      colors,
      null,
      NO_VARIANT_OFFSET,
    );
    if (model.vehicles.length > 0) {
      const identity = { name: entry.name, label: modelLabel(entry), sha256: entry.sha256 };
      this.playModels.set(
        placeable.id,
        playModel(identity, model, { parts }, palette, colors, this.studBoxes),
      );
    }
    this.installMerged(palette, before);
    this.notDrawnSections.set(placeable, entry.notDrawn ?? []);
    this.modelNames.set(placeable, entry.name);
    this.bakes.set(placeable.id, model);
    return placeable;
  }

  private installMerged(palette: MergedParts, before: number): void {
    if (this.palette !== palette || this.installedColors === 0) return;
    this.backend.addParts(palette.parts.slice(before));
    const colors = this.colors();
    if (colors.size === this.installedColors) return;
    this.installedColors = colors.size;
    this.backend.setColors(colors.toPaletteColors());
  }

  async itemThumbnail(itemId: string, retry: boolean): Promise<ItemThumbnail | null> {
    const refId = this.itemRefId(itemId);
    if (refId === null) return this.partThumbnail(itemId, retry);
    const placeable = await this.load(refId);
    await this.thumbnailMeshes(new Set(placeable.parts.partIndex), retry);
    return itemThumbnail(
      { ...placeable.parts, studs: placeable.studs },
      this.requirePalette().parts,
      this.studMeshes,
      this.colors(),
      placeable.box,
    );
  }

  async instancesThumbnail(model: ChunkInstances, retry: boolean): Promise<ItemThumbnail> {
    const { parts } = this.requirePalette();
    await this.thumbnailMeshes(new Set(model.partIndex.subarray(0, model.count)), retry);
    return itemThumbnail(
      model,
      parts,
      this.studMeshes,
      this.colors(),
      boxOfInstances(model, parts),
    );
  }

  private async partThumbnail(itemId: string, retry: boolean): Promise<ItemThumbnail | null> {
    const item = partOfItem(itemId) ?? this.trackPieceParts.get(itemId) ?? null;
    const palette = this.requirePalette();
    const partIndex = item ? palette.indexOf(item.partId) : -1;
    const part = palette.parts[partIndex];
    if (!item || !part) return null;
    await this.thumbnailMeshes(new Set([partIndex]), retry);
    const colors = this.colors();
    const instance = {
      originX: 0,
      originZ: 0,
      count: 1,
      partIndex: Uint16Array.of(partIndex),
      colorIndex: Uint16Array.of(colors.indexOfCode(item.ldrawColor)),
      matrices: IDENTITY_MATRIX,
    };
    return itemThumbnail(
      withStuds(instance, palette.parts, colors),
      palette.parts,
      this.studMeshes,
      colors,
      { min: part.boundsMin, max: part.boundsMax },
    );
  }

  private async thumbnailMeshes(partIndices: ReadonlySet<number>, retry: boolean): Promise<void> {
    const meshes = this.meshes;
    if (!meshes) return;
    if (retry) meshes.retryFailed(partIndices);
    await meshes.whenLoaded(partIndices);
    const failed = meshes.failedPart(partIndices);
    if (failed !== null) throw new Error(`the mesh of ${failed} didn't load`);
  }

  private importedResult(file: ImportedFile, onPlaced: PlacementListener): Promise<ImportResult> {
    if (STUDIO_FILE.test(file.name)) {
      return this.importer.importStudio(file.name, file.bytes.slice(), this.lod, onPlaced);
    }
    const text = new TextDecoder().decode(file.bytes);
    return this.importer.importText(file.name, text, this.lod, onPlaced);
  }

  async layoutParts(name: string, bytes: Uint8Array): Promise<ReadonlyArray<LayoutPart>> {
    if (STUDIO_FILE.test(name)) {
      await this.importer.studioSource(name, bytes.slice(), this.lod);
      throw new ReasonError(STUDIO_LAYOUT, STUDIO_LAYOUT_MESSAGE);
    }
    return this.importer.layoutParts(name, new TextDecoder().decode(bytes));
  }

  async frameSource(file: ImportedFile): Promise<FrameSource> {
    if (!STUDIO_FILE.test(file.name)) {
      return { text: new TextDecoder().decode(file.bytes), customFiles: [] };
    }
    const studio = await this.importer.studioSource(file.name, file.bytes.slice(), this.lod);
    return { text: studio.ldraw, customFiles: studio.customFiles };
  }

  async rollingDiagnostics(itemId: string): Promise<RollingDiagnosticsView | null> {
    const refId = this.itemRefId(itemId);
    if (refId === null) return null;
    const placeable = await this.load(refId);
    const parts = this.requirePalette().parts;
    const diagnosed: DiagnosedPart[] = [];
    for (const index of new Set(placeable.parts.partIndex)) {
      const part = parts[index];
      const served = part?.rolling?.unread ?? [];
      if (part === undefined || served.length === 0) continue;
      const source = this.compiledSources.get(part.id) ?? "bundle";
      diagnosed.push({ partId: part.id, title: part.title, source, served });
    }
    diagnosed.sort((a, b) => (a.partId < b.partId ? -1 : a.partId > b.partId ? 1 : 0));
    const fromBake = diagnosed.filter((part) => part.source === "library-bake");
    const [bundle, bake] = await Promise.all([
      diagnosed.some((part) => part.source === "bundle")
        ? this.loader.loadRollingDiagnostics(this.lod)
        : Promise.resolve(null),
      fromBake.length > 0
        ? this.importer.rollingDiagnostics(
            fromBake.map((part) => part.partId),
            this.lod,
          )
        : Promise.resolve({}),
    ]);
    return { item: itemId, parts: diagnosed.map((part) => diagnosedPart(part, bundle, bake)) };
  }

  importedTrack(placeable: Placeable): ImportedTrack | null {
    return this.importedTracks.get(placeable) ?? null;
  }

  warmImports(): void {
    if (this.warmed) return;
    this.warmed = true;
    this.importer.warmCompiler().catch(() => {
      this.warmed = false;
    });
  }

  cancelImports(): void {
    this.nextPrepared = null;
    this.importer.cancelImports();
    for (const adoption of this.adoptionCancels) adoption.cancel();
  }

  prepareImport(file: ImportedFile): void {
    if (
      this.prepared.has(file.sha256) ||
      this.importing.has(file.sha256) ||
      this.itemRefId(importRef(file.sha256)) !== null
    ) {
      return;
    }
    if (this.preparing !== null) {
      this.nextPrepared = file;
      return;
    }
    const started = this.startImport(file);
    this.prepared.set(file.sha256, started);
    for (const sha256 of this.prepared.keys()) {
      if (this.prepared.size <= PREPARED_IMPORTS_KEPT) break;
      this.prepared.delete(sha256);
    }
    const settled = started.imported.then(
      () => undefined,
      () => {
        if (this.prepared.get(file.sha256) === started) this.prepared.delete(file.sha256);
      },
    );
    this.preparing = settled;
    void settled.then(() => {
      this.preparing = null;
      const next = this.nextPrepared;
      this.nextPrepared = null;
      if (next !== null) this.prepareImport(next);
    });
  }

  private startImport(file: ImportedFile): StartedImport {
    let announce: PlacementListener | null = null;
    const placement = new Promise<PlacedImport>((resolve) => {
      announce = resolve;
    });
    return { placement, imported: this.importedResult(file, (placed) => announce?.(placed)) };
  }

  private takePrepared(file: ImportedFile): StartedImport {
    const prepared = this.prepared.get(file.sha256);
    if (prepared === undefined) return this.startImport(file);
    this.prepared.delete(file.sha256);
    return prepared;
  }

  async addImported(file: LibraryImport): Promise<ImportOutcome> {
    if (this.nextPrepared?.sha256 === file.sha256) this.nextPrepared = null;
    const started = this.takePrepared(file);
    started.imported.then(
      () => this.finishedImports.add(started),
      () => undefined,
    );
    try {
      return await this.adoptImport(file, started);
    } catch (error) {
      if (this.resumable(started, error)) this.keepToResume(file, started);
      throw error;
    }
  }

  private resumable(started: StartedImport, error: unknown): boolean {
    if (error instanceof BundlePartUnloaded) return true;
    return error instanceof AdoptionCancelled && this.finishedImports.has(started);
  }

  private keepToResume(file: ImportedFile, started: StartedImport): void {
    this.prepared.set(file.sha256, started);
    started.imported.catch(() => {
      if (this.prepared.get(file.sha256) === started) this.prepared.delete(file.sha256);
    });
  }

  private async adoptImport(file: LibraryImport, started: StartedImport): Promise<ImportOutcome> {
    const adoption = new AdoptionCancel();
    this.adoptionCancels.add(adoption);
    try {
      return await this.adoptCancellably(file, started, adoption);
    } finally {
      this.adoptionCancels.delete(adoption);
    }
  }

  private async adoptCancellably(
    file: LibraryImport,
    started: StartedImport,
    adoption: AdoptionCancel,
  ): Promise<ImportOutcome> {
    const { placement, imported } = started;
    const naming = this.importNaming(file).then((named) => {
      this.shortNamesById.set(importRef(file.sha256), named.shortName);
      return named;
    });
    this.importing.add(file.sha256);
    const settled = (): void => {
      this.importing.delete(file.sha256);
    };
    imported.then(settled, settled);
    const first = await adoption
      .until(Promise.race([placement, imported.then(() => null)]))
      .catch((error: unknown) => refusedFile(error));
    if (first !== null && isRefusedImport(first)) return first;
    if (first === null || first.bake.lattice === null || first.bake.cells === null) {
      const result = await adoption.until(imported).catch((error: unknown) => refusedFile(error));
      if (isRefusedImport(result)) return result;
      return this.completeImport(file, result, await adoption.until(naming), adoption);
    }
    this.keepImportedRecords(file, first, first.refusedConnectorRecords);
    const added = await this.addPlaceable(
      file,
      placedModel(first),
      first,
      await adoption.until(naming),
      adoption,
    );
    this.lsynthById.set(added.placeable.id, first.lsynth);
    this.noteVehicleIssue(added.placeable, first.bake);
    return {
      kind: "checking",
      item: added.slot.view,
      credit: added.credit,
      pending: added.placeable,
      checked: imported.then(
        (result) => this.checkStuds(added.placeable, added.model, result),
        (error: unknown) => ({
          kind: "failed",
          failure: reasonOfError(error) ?? {
            code: REASON.failed,
            subjects: [],
            detail: error instanceof Error ? error.message : String(error),
          },
          report: null,
          studio: null,
          instanceReference: null,
        }),
      ),
    };
  }

  private importNaming(file: ImportedFile): Promise<ImportNaming> {
    const asFile = { label: file.name, shortName: file.name, officialSet: false };
    return this.loader.loadOmrSets(OMR_SETS_LOD).then(
      (sets) => {
        const pinned = sets === null ? null : pinnedOmrModel(sets, file.sha256);
        if (pinned === null) return asFile;
        return {
          label: omrModelLabel(pinned),
          shortName: pinned.set.number,
          officialSet: true,
          theme: pinned.set.theme,
        };
      },
      () => asFile,
    );
  }

  private async completeImport(
    file: LibraryImport,
    result: ImportResult,
    naming: ImportNaming,
    adoption: AdoptionCancel,
  ): Promise<ImportOutcome> {
    this.keepImportedRecords(file, result, result.report.refusedConnectorRecords);
    const reports = {
      report: result.report,
      studio: result.studio ?? null,
      instanceReference: result.instanceReference,
    };
    const { bake } = result;
    if (!bake || bake.lattice === null || bake.cells === null) {
      const { bakeIssue } = result.report;
      if (bakeIssue !== null)
        return { ...reports, kind: "refused", refusal: bakeIssue, lattice: false };
      const refusal = latticeRefusal(bake) ?? noLatticeReason(result.report);
      return { ...reports, kind: "refused", refusal, lattice: true };
    }
    const placed = { ...result, sections: result.report.sections, bake };
    const model: PartModel = withGlyph({ ...placedModel(placed), studCover: bake.studCover }, bake);
    const parts = { ...result, fileInstanceCount: result.report.instanceCount };
    const added = await this.addPlaceable(file, model, parts, naming, adoption);
    this.noteVehicleIssue(added.placeable, bake);
    this.importedTracks.set(added.placeable, result.track);
    this.importPartsById.set(added.placeable.id, importPartCredits(result.report));
    this.lsynthById.set(added.placeable.id, result.lsynth);
    return { ...reports, kind: "placeable", item: added.slot.view, credit: added.credit };
  }

  private addPlaceable(
    file: LibraryImport,
    model: PlacementModel,
    parts: ImportedParts,
    naming: ImportNaming,
    adoption: AdoptionCancel,
  ): Promise<AddedPlaceable> {
    return this.requests.adopt(
      adoption.until(this.loader.loadPartSet(this.lod, parts.partIds, parts.compiled)),
      (set) => {
        adoption.check();
        return this.adoptPlaceable(file, model, parts, set, naming);
      },
    );
  }

  private adoptPlaceable(
    file: LibraryImport,
    model: PlacementModel,
    parts: ImportedParts,
    set: PartBundle,
    { label, shortName, officialSet }: ImportNaming,
  ): AddedPlaceable {
    for (const { partId, source } of parts.compiled) this.compiledSources.set(partId, source);
    const palette = this.requirePalette();
    const before = palette.parts.length;
    const remapped = palette.remap(model, set.parts);
    const credit = {
      name: file.name,
      source: `${IMPORTED_SOURCE} ${file.name}`,
      sections: model.sections,
    };
    for (let index = before; index < palette.parts.length; index++) this.meshes?.provide(index);
    const listing = this.listingOf(file, model, parts, set, { label, shortName, officialSet });
    const { numbered } = listing;
    const listed = numbered === null ? listing.label : numberedText(numbered);
    const id = importRef(file.sha256);
    const variantOffset = STUDIO_FILE.test(file.name)
      ? null
      : originFramedOffsetLdu(new TextDecoder().decode(file.bytes));
    if (variantOffset !== null) this.variantOffsets.set(id, variantOffset);
    const placeable = this.importedPlaceable(id, listed, remapped, credit);
    if (model.vehicles.length > 0) {
      const identity = { name: file.name, label: listed, sha256: file.sha256 };
      this.playModels.set(
        placeable.id,
        playModel(identity, model, set, palette, this.colors(), this.studBoxes),
      );
    }
    this.installMerged(palette, before);
    this.bakes.set(placeable.id, remapped);
    this.importPartsById.set(placeable.id, null);
    this.placeablesByRefId.push(placeable);
    const plain = placeableSlot(placeable, this.bundleColors, new Map(), undefined);
    const view: CatalogItemView = {
      ...plain.view,
      customParts: parts.partIds.filter(isCustomPartId).length,
      shelf: listing.listing === undefined ? YOUR_MODELS : null,
      ...(listing.shortLabel === null ? {} : { shortLabel: listing.shortLabel }),
      ...(listing.color === null ? {} : { color: listing.color }),
      ...(listing.listing === undefined ? {} : { listing: listing.listing }),
      ...(numbered === null ? {} : { numbered }),
      ...(listing.officialSet ? { officialSet: true } : {}),
      ...(listing.theme === undefined ? {} : { theme: listing.theme }),
    };
    const slot = { ...plain, view };
    this.slots.push(slot);
    return { placeable, model: remapped, credit, slot };
  }

  private listingOf(
    file: LibraryImport,
    model: PlacementModel,
    parts: ImportedParts,
    set: PartBundle,
    naming: ImportNaming,
  ): ResolvedListing {
    const titles = new Map(set.parts.map((part) => [part.id, part.title]));
    const facts = importListing({
      text: STUDIO_FILE.test(file.name) ? null : new TextDecoder().decode(file.bytes),
      partIds: parts.partIds,
      instanceCount: parts.fileInstanceCount,
      ldrawColor: model.ldrawColor,
      titleOf: (partId) => titles.get(partId),
      colorOf: (code) => this.bundleColors.find((color) => color.code === code),
    });
    const author = model.sections[0]?.author.trim() ?? "";
    const asFile = (label: string): ResolvedListing => ({
      label,
      shortLabel: null,
      color: null,
      numbered:
        file.number === PLAIN_NUMBER
          ? null
          : { name: label, number: file.number, ...(author === "" ? {} : { author }) },
      officialSet: naming.officialSet,
      ...(naming.theme === undefined ? {} : { theme: naming.theme }),
    });
    switch (facts.kind) {
      case "file":
        return asFile(naming.label);
      case "part":
        if (this.slots.some((slot) => slot.id === facts.item)) return asFile(naming.label);
        return {
          label: facts.label,
          shortLabel: facts.shortLabel,
          color: facts.color,
          numbered: null,
          officialSet: false,
          listing: { kind: "part", item: facts.item },
        };
      case "generated":
        return {
          label: facts.label,
          shortLabel: facts.label,
          color: null,
          numbered: null,
          officialSet: false,
          listing: { kind: "generated" },
        };
      case "variant": {
        const source = this.slots.find((slot) =>
          slot.id.startsWith(`${IMPORT_REF_PREFIX}${facts.sourceTag}`),
        )?.view;
        if (source === undefined) return asFile(facts.sourceName);
        return {
          label: source.label,
          shortLabel: source.shortLabel,
          color: source.color,
          numbered: source.numbered ?? null,
          officialSet: source.officialSet === true,
          listing: { kind: "variant", item: catalogItemOf(source) },
        };
      }
      default: {
        const unhandled: never = facts;
        throw new Error(`unhandled import listing ${String(unhandled)}`);
      }
    }
  }

  private importedPlaceable(
    id: string,
    name: string,
    model: PlacementModel,
    credit: ModelCredit,
  ): Placeable {
    const palette = this.requirePalette();
    return modelPlaceable(
      id,
      name,
      name,
      model,
      credit,
      palette.parts,
      this.colors(),
      null,
      this.variantOffsets.get(id) ?? NO_VARIANT_OFFSET,
    );
  }

  private checkStuds(
    pending: Placeable,
    model: PlacementModel,
    result: ImportResult,
  ): CheckedStuds {
    const reports = {
      report: result.report,
      studio: result.studio ?? null,
      instanceReference: result.instanceReference,
    };
    this.importPartsById.set(pending.id, importPartCredits(result.report));
    this.lsynthById.set(pending.id, result.lsynth);
    const { bake } = result;
    if (!bake) {
      return { ...reports, kind: "failed", failure: result.report.bakeIssue ?? OFF_GRID };
    }
    const refId = this.placeablesByRefId.indexOf(pending);
    const { credit } = pending;
    if (refId < 0 || credit === null) {
      throw new Error(`${pending.label} left the catalog before its studs were checked`);
    }
    const covered = withGlyph({ ...model, studCover: bake.studCover }, bake);
    const checked = this.importedPlaceable(pending.id, pending.label, covered, credit);
    this.importedTracks.set(checked, result.track);
    this.placeablesByRefId[refId] = checked;
    this.bakes.set(checked.id, withGlyph(model, bake));
    return { ...reports, kind: "checked", placeable: checked };
  }

  private keepImportedRecords(
    file: ImportedFile,
    imported: Pick<ImportResult, "partIds" | "connectors">,
    refusedRecords: ReadonlyArray<RefusedConnectorRecord>,
  ): void {
    const refused = new Map(refusedRecords.map(({ partId, reason }) => [partId, reason]));
    const own = new Map<string, PartConnectorRecord>();
    imported.partIds.forEach((partId, index) => {
      const connectors = imported.connectors[index] ?? null;
      if (connectors === null) {
        own.set(partId, { kind: "missing", reason: refused.get(partId) ?? NOT_IN_IMPORT_RECORDS });
        return;
      }
      own.set(partId, { kind: "record", connectors });
      if (!this.broughtRecords.has(partId)) this.broughtRecords.set(partId, connectors);
    });
    this.importRecords.set(importRef(file.sha256), own);
  }

  async partConnectorRecord(placeableId: string, partIndex: number): Promise<PartConnectorRecord> {
    const part = this.parts()[partIndex];
    if (!part) throw new Error(`no catalog part has index ${partIndex}`);
    const own = this.importRecords.get(placeableId)?.get(part.id);
    if (own) return own;
    const loaded = await this.loader.readPartConnectors(this.lod, part.id);
    if (loaded.kind === "loaded") return { kind: "record", connectors: loaded.connectors };
    const brought = this.broughtRecords.get(part.id);
    if (brought) return { kind: "record", connectors: brought };
    switch (loaded.kind) {
      case "unlisted":
        return { kind: "missing", reason: NOT_IN_BUNDLE_RECORDS };
      case "refused":
        return { kind: "missing", reason: loaded.reason };
      default: {
        const unhandled: never = loaded;
        throw new Error(`unhandled connector load ${String(unhandled)}`);
      }
    }
  }

  playModel(placeable: Placeable): PlayModel | null {
    return this.playModels.get(placeable.id) ?? null;
  }

  vehicleIssue(placeable: Placeable): string | null {
    return this.vehicleIssues.get(placeable.id) ?? null;
  }

  private noteVehicleIssue(placeable: Placeable, bake: Pick<PlacementBake, "vehicleIssue">): void {
    if (bake.vehicleIssue !== null) this.vehicleIssues.set(placeable.id, bake.vehicleIssue);
  }

  partSolids(): IPartSolids {
    if (!this.solids) throw new Error("the catalog has no part solids before it starts");
    return this.solids;
  }

  async loadPartSolids(partIndices: ReadonlySet<number>): Promise<void> {
    await this.meshes?.whenLoadedFirst(partIndices);
  }

  async rollingStock(): Promise<ReadonlyArray<PlayModel>> {
    await Promise.all(this.trainRefIds.map((refId) => this.load(refId)));
    return [...this.playModels.values()];
  }

  notDrawn(placeable: Placeable): ReadonlyArray<NotDrawnSection> {
    return this.notDrawnSections.get(placeable) ?? [];
  }

  lsynth(placeable: Placeable): ReadonlyArray<LsynthElementLine> {
    return this.lsynthById.get(placeable.id) ?? [];
  }

  shortName(placeable: Placeable): string {
    return (
      this.shortNamesById.get(placeable.id) ?? this.modelNames.get(placeable) ?? placeable.label
    );
  }

  importParts(placeable: Placeable): ImportPartCredits | null {
    return this.importPartsById.get(placeable.id) ?? null;
  }

  baked(placeable: Placeable): Pick<PartModel, "lattice" | "cells" | "glyph"> | null {
    return this.bakes.get(placeable.id) ?? null;
  }

  requestMeshes(partIndices: Iterable<number>): void {
    this.meshes?.request(partIndices);
  }

  async startFarTier(): Promise<void> {
    const [studPrimitives, farFiles] = await Promise.all([
      this.loader.loadStudPrimitives(FAR_LOD),
      this.loader.loadPartFiles(FAR_LOD),
    ]);
    this.backend.setFarStuds(studPrimitives);
    this.meshes?.useFarFiles(farFiles);
    this.farReady = true;
  }

  async claimFarModel(placeable: Placeable): Promise<number | null> {
    if (!this.farReady) return null;
    const name = this.modelNames.get(placeable);
    if (name === undefined || this.farModelIndex.has(name)) return null;
    const farModel = this.farModelIndex.size;
    this.farModelIndex.set(name, farModel);
    this.countFarModelMesh("wanted");
    try {
      const mesh = await this.loader.loadFarModelMesh(name, "low");
      if (!mesh) {
        this.countFarModelMesh("absent");
        return null;
      }
      this.backend.setFarModelMesh(farModel, mesh);
      this.countFarModelMesh("loaded");
      return farModel;
    } catch (error) {
      this.countFarModelMesh("failed");
      throw error;
    }
  }

  private countFarModelMesh(count: keyof MeshCounts): void {
    const farModelMeshes = this.progress.farModelMeshes;
    this.progress = {
      ...this.progress,
      farModelMeshes: { ...farModelMeshes, [count]: farModelMeshes[count] + 1 },
    };
    this.notify();
  }
}
