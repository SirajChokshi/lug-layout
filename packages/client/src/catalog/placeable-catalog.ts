import {
  BUNDLE_BASE_URL,
  INHERIT_COLOR,
  PART_BUNDLE_LOADER,
  PART_CELL_HEIGHT_INTS,
  PART_CELL_PLAN_INTS,
  directColorCode,
  undrawnPart,
  type IPartBundleLoader,
  type ModelPartCells,
  type ModelRecord,
  type PartBundle,
  type PartAsset,
  type PartConnectors,
  type PartMesh,
  type PartModel,
  type PartShapeAsset,
  type PartShapeRecord,
  type StudPrimitiveAsset,
  type PartVehicle,
  type UndrawnParts,
} from "@brr/catalog";
import { BundlePartUnloaded } from "@brr/catalog/part-library-failures";
import {
  ASSEMBLY_ROOT,
  directAssemblies,
  ModelAssembly,
  NO_NODE,
  RealSetInputs,
  type AssemblyVehicle,
  type PlacementTarget,
} from "@brr/domain";
import type {
  BlueBrickLayout,
  BlueBrickPartPlacements,
  BlueBrickPartTarget,
  CompiledSource,
  ImportedTrack,
  ImportReport,
  ImportResult,
  LayoutFileInput,
  LayoutFramePiece,
  LayoutFrames,
  LayoutPart,
  LsynthElementLine,
  ModelBake,
  OriginFrame,
  PartResolution,
  PartReach,
  PlacedImport,
  PlacementBake,
  ImportProgressListener,
  BundlePartsListener,
  PlacementListener,
  RefusedConnectorRecord,
  StudioReport,
} from "@brr/import";
import { ldrawFileText } from "@brr/catalog/ldraw-file-text";
import { SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import { colorDisplayName } from "./palette-index.ts";
import { SCENE_BACKEND, type ChunkInstances, type ISceneBackend } from "@brr/render";
import {
  CUSTOM_PART_NAMESPACE,
  isCustomPartId,
  recordedIdentification,
  type AssembledFileText,
  type BundleColor,
  type BundleIndex,
  type BundleLod,
  type BundleModelEntry,
  type ModelErratum,
  type ChosenFileText,
  type RealSetMatch,
  type NotDrawnSection,
  type OmrSetsFile,
  type Vec3,
} from "@brr/schema/bundle";
import {
  IMPORT_REF_PREFIX,
  importRef,
  importedSha256,
  pieceOfRef,
  pieceRef,
  setCopyRef,
  WHOLE_FILE_PIECE,
  type ImportedFile,
  type PieceOfFile,
  type PieceSpec,
} from "@brr/schema/world";
import { ASSET_CACHE, contentSha256, type IAssetCache, type LibraryImport } from "@brr/storage";
import { inject, injectable } from "inversify";
import { assemblyLabel } from "../edit/assembly-labels.ts";
import { idleTime } from "../edit/idle-time.ts";
import {
  cachedUndrawnParts,
  compiledUndrawnParts,
  keepUndrawnParts,
  undrawnCacheKey,
  type CompiledUndrawnParts,
} from "./undrawn-part-cache.ts";
import { errorText } from "../edit/error-text.ts";
import { learnedPiers, NO_LEARNED_PIERS, type LearnedPierCourses } from "../edit/learned-piers.ts";
import { identificationInFrameVariant, type FrameSource } from "../edit/frame-variant.ts";
import { MergedParts } from "../edit/merged-parts.ts";
import { ownTitle } from "../edit/module-update.ts";
import { NO_MESHES, type MeshCounts, type MeshProgress } from "../edit/mesh-progress.ts";
import { PLAIN_NUMBER, numberedText, type NumberedName } from "../edit/numbered-name.ts";
import { PartMeshStream } from "../edit/part-mesh-stream.ts";
import { placeableLines } from "../edit/placeable-lines.ts";
import {
  IDENTITY_MATRIX,
  NO_VARIANT_OFFSET,
  modelPlaceable,
  partOfItem,
  partPlaceable,
  type Placeable,
  type PlacementModel,
} from "../edit/placeable.ts";
import { NO_SIZE, type ItemSize, type StudPair } from "../edit/size-labels.ts";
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
import {
  fileColorCodes,
  recolored,
  recoloredParts,
  withFileColorCodes,
  type FileColorCodes,
  type FileColored,
} from "../scene/file-colors.ts";
import { recoloredStuds, withStuds } from "../scene/stud-stream.ts";
import { ColorTable, type ModelCredit } from "../scene/viewer-scene.ts";
import { isLayoutPending, type LayoutLink } from "../layout/layout-link.ts";
import type { RoadSurfaces } from "../layout/road-index.ts";
import { LAYOUT_LINK, MODEL_IMPORTER } from "../tokens.ts";
import { catalogItemOf, importListing, type CatalogListing } from "./catalog-listing.ts";
import { importGaps, type ImportGap } from "../bom/import-gaps.ts";
import { importPartCredits } from "./custom-part-credits.ts";
import { PartSolids, type IPartSolids } from "./part-solids.ts";
import {
  YOUR_MODELS,
  bundleShelving,
  type LibraryShelf,
  type ShelvedModel,
} from "./library-shelves.ts";
import { modelLabel, withoutYear } from "./model-label.ts";
import { OMR_SETS_LOD, omrModelLabel, shapeIndex } from "./omr-set-index.ts";
import {
  assemblyFromSetLabel,
  assemblyItemId,
  assemblyTitle,
  type SetAssemblies,
} from "./set-assemblies.ts";
import { TRACK_PIECE_PREFIX } from "../edit/track-edit-session.ts";
import { RequestOrder } from "./request-order.ts";
import {
  correctedCopyText,
  framedCopyText,
  pinnedOmrText,
  type FramedPinnedFile,
  type RecordedCorrections,
} from "./recorded-corrections.ts";
import { itemThumbnail, studPrimitiveMeshes, type ItemThumbnail } from "./thumbnail-scene.ts";
import { thumbnailUrls } from "./thumbnail-urls.ts";
import {
  CORE_REASON,
  ReasonError,
  reasonFor,
  reasonOfError,
  type Reason,
  type Subject,
} from "@brr/schema/outcome";
import { REASON, REMEDY } from "../outcomes/outcome-codes.ts";
import { unreadConnectorParts } from "../outcomes/import-outcome.ts";
import { reasonText } from "../outcomes/reason-text.ts";
import { ImportProgressRelay, type ImportProgressWatcher } from "./import-progress-relay.ts";
import type { BuilderSwatch } from "../contributors/builder-paint.ts";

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
  readonly size: ItemSize;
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
  readonly title?: string;
  readonly officialSet?: true;
  readonly trackBrushes?: ReadonlyArray<string>;
  readonly laysParts?: ReadonlyArray<string>;
  readonly listing?: CatalogListing;
  readonly theme?: ReadonlyArray<string>;
  readonly assemblies?: SetAssemblies;
  readonly fileSha256?: string;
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

export interface StudRecheck {
  readonly pending: Placeable;
  readonly checked: Promise<CheckedStuds>;
}

export interface RealSetUnread {
  readonly set: string;
  readonly reason: string;
}

export type ConnectorNeed = "required" | "optional";

export type ImportOutcome =
  | (ImportReports & {
      readonly kind: "placeable";
      readonly item: CatalogItemView;
      readonly credit: ModelCredit;
      readonly realSetUnread: RealSetUnread | null;
    })
  | {
      readonly kind: "checking";
      readonly item: CatalogItemView;
      readonly credit: ModelCredit;
      readonly realSetUnread: RealSetUnread | null;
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

export type PieceOutcome =
  | { readonly kind: "piece"; readonly refId: number; readonly placeable: Placeable }
  | { readonly kind: "empty" }
  | { readonly kind: "refused"; readonly reason: string };

const DOWNLOADABLE_PROTOCOLS = new Set(["https:", "http:"]);

function bundleLsynth(
  model: PartModel,
  parts: ReadonlyArray<PartShapeRecord>,
): ReadonlyArray<LsynthElementLine> {
  const lines = new Map<string, LsynthElementLine>();
  for (const element of model.lsynth ?? []) {
    const key = `${element.label}\u0000${element.color}`;
    const before = lines.get(key);
    const segments = new Map(
      (before?.segments ?? []).map((segment) => [
        `${segment.partId}\u0000${segment.ldrawColor}`,
        segment,
      ]),
    );
    for (const instance of element.instances) {
      const part = parts[model.partIndex[instance] ?? -1];
      if (part === undefined) continue;
      const ldrawColor = model.ldrawColor[instance] ?? element.color;
      const at = `${part.id}\u0000${ldrawColor}`;
      segments.set(at, {
        partId: part.id,
        ldrawColor,
        instances: (segments.get(at)?.instances ?? 0) + 1,
      });
    }
    const provenance = [...new Set([...(before?.provenance ?? []), ...element.provenance])];
    lines.set(key, {
      label: element.label,
      ldrawColor: element.color,
      count: (before?.count ?? 0) + 1,
      segments: [...segments.values()],
      ...(element.unverified || before?.unverified ? { unverified: true } : {}),
      ...(provenance.length > 0 ? { provenance } : {}),
    });
  }
  return [...lines.values()];
}

function drawnModel(...args: Parameters<typeof modelPlaceable>): Placeable & FileColored {
  return { ...modelPlaceable(...args), inheritedColor: INHERIT_COLOR };
}

function pinnedSource(entry: BundleModelEntry): ModelSource | null {
  if (!URL.canParse(entry.source)) return null;
  const url = new URL(entry.source);
  if (!DOWNLOADABLE_PROTOCOLS.has(url.protocol)) return null;
  const file = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
  return file === "" ? null : { model: entry.name, file, url: entry.source, sha256: entry.sha256 };
}

export interface ModelSource {
  readonly model: string;
  readonly file: string;
  readonly url: string;
  readonly sha256: string;
  readonly bytes?: Uint8Array;
}

export type PartConnectorRecord =
  | { readonly kind: "record"; readonly connectors: PartConnectors }
  | { readonly kind: "missing"; readonly reason: string };

export interface ICatalogAssets {
  meshProgress(): MeshProgress;
  subscribe(listener: () => void): () => void;
  requestMeshes(partIndices: Iterable<number>): void;
  retryMeshes(): void;
  startFarTier(): Promise<void>;
  claimFarModel(placeable: Placeable, claimed: (claim: FarModelClaim) => void): void;
}

export interface FarModelClaim {
  readonly farModel: number;
  readonly loaded: Promise<boolean>;
}

export interface CatalogStartFiles {
  readonly studPrimitives: ReadonlyArray<StudPrimitiveAsset>;
  readonly shapes: ReadonlyArray<PartShapeRecord>;
}

export interface IPlaceableCatalog extends ICatalogAssets {
  readStartFiles(index: BundleIndex): Promise<CatalogStartFiles>;
  start(index: BundleIndex, files?: CatalogStartFiles): Promise<StartedCatalog>;
  parts(): ReadonlyArray<PartAsset>;
  studPrimitiveBoxes(): ReadonlyArray<Float64Array>;
  colors(): ColorTable;
  drawColors(srgbs: ReadonlyArray<number>): ReadonlyArray<BuilderSwatch>;
  placeables(): ReadonlyArray<Placeable | null>;
  itemRefId(itemId: string): number | null;
  realSetOf(ref: string): RealSetMatch | null;
  pinnedSetOf(ref: string): string | null;
  itemIds(): ReadonlyArray<string>;
  itemView(id: string): CatalogItemView | undefined;
  refs(): ReadonlyArray<string>;
  resolveRef(ref: string, color: number): PlacementTarget | null;
  movedRef(ref: string): string | null;
  load(refId: number): Promise<Placeable>;
  merged(placeable: Placeable): Promise<Placeable>;
  onSwap(listener: PlaceableSwap): () => void;
  onUndrawnFailure(listener: (message: string) => void): () => void;
  itemThumbnail(itemId: string, retry: boolean): Promise<ItemThumbnail | null>;
  instancesThumbnail(model: ChunkInstances, retry: boolean): Promise<ItemThumbnail>;
  warmImports(reach: PartReach): void;
  prepareImport(file: ImportedFile): void;
  prefetchImports(files: ReadonlyArray<ImportedFile>): () => void;
  detachedPlaceable(name: string, bytes: Uint8Array): Promise<Placeable | null>;
  cancelImports(): void;
  dispose(): void;
  addImported(
    file: LibraryImport,
    onProgress?: ImportProgressWatcher,
    connectors?: ConnectorNeed,
  ): Promise<ImportOutcome>;
  renumberImports(numbers: ReadonlyMap<string, number>): ReadonlyMap<string, CatalogItemView>;
  importedTrack(placeable: Placeable): ImportedTrack | null;
  pierCourses(): LearnedPierCourses;
  pinnedOmrErrata(): Promise<Readonly<Record<string, ReadonlyArray<ModelErratum>>>>;
  layoutParts(name: string, bytes: Uint8Array): Promise<ReadonlyArray<LayoutPart>>;
  layoutFrames(pieces: ReadonlyArray<LayoutFramePiece>): Promise<LayoutFrames>;
  assemblePartFiles(
    files: ReadonlyArray<ChosenFileText>,
  ): Promise<ReadonlyArray<AssembledFileText>>;
  blueBrickLayout(bytes: Uint8Array): Promise<BlueBrickLayout>;
  blueBrickParts(
    bytes: Uint8Array,
    targets: ReadonlyArray<BlueBrickPartTarget>,
  ): Promise<BlueBrickPartPlacements>;
  offersPart(ref: string): boolean;
  colorName(code: number): string;
  frameSource(file: ImportedFile, copyOf: string | null): Promise<FrameSource>;
  rollingDiagnostics(itemId: string): Promise<RollingDiagnosticsView | null>;
  playModel(placeable: Placeable): PlayModel | null;
  standingModel(placeable: Placeable): PlayModel | null;
  savedTrainModel(placeable: Placeable): PlayModel | null;
  savedTrainIssue(placeable: Placeable): string | null;
  vehicleIssue(placeable: Placeable): string | null;
  placeableSize(placeable: Placeable): ItemSize;
  rollingStock(): Promise<ReadonlyArray<PlayModel>>;
  notDrawn(placeable: Placeable): ReadonlyArray<NotDrawnSection>;
  importGaps(placeable: Placeable): ReadonlyArray<ImportGap>;
  lsynth(placeable: Placeable): ReadonlyArray<LsynthElementLine>;
  unresolved(placeable: Placeable): number;
  shortName(placeable: Placeable): string;
  importParts(placeable: Placeable): ImportPartCredits | null;
  recheckStuds(itemId: string): StudRecheck | null;
  baked(
    placeable: Placeable,
  ): Pick<PartModel, "lattice" | "cells" | "glyph" | "offGridInstances"> | null;
  assembly(placeable: Placeable): ModelAssembly;
  piece(whole: Placeable, spec: PieceSpec): Promise<PieceOutcome>;
  wholeFile(ref: string, color: number): Promise<Placeable | string>;
  modelSource(placeable: Placeable): ModelSource | null;
  importedFile(placeable: Placeable): ImportedFile | null;
  importedPalettePart(
    placeable: Placeable,
  ): { readonly item: string; readonly color: number } | null;
  ldrawCatalog(): Promise<LdrawCatalog>;
  writeLayout(layout: LayoutFileInput): Promise<string>;
  ensurePieces(placed: Iterable<{ readonly ref: string; readonly color: number }>): Promise<void>;
  partConnectorRecord(placeableId: string, partIndex: number): Promise<PartConnectorRecord>;
  refusedConnectorRead(placeable: Placeable): Promise<string | null>;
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
  readonly realSet: RealSetMatch | null;
  readonly pinnedSet: string | null;
}

interface ImportNaming {
  readonly label: string;
  readonly shortName: string;
  readonly officialSet: boolean;
  readonly set: string | null;
  readonly theme?: ReadonlyArray<string>;
  readonly knownSha256?: string;
}

function fileNaming(file: ImportedFile): ImportNaming {
  return { label: file.name, shortName: file.name, officialSet: false, set: null };
}

function namingOf(
  file: ImportedFile,
  sets: OmrSetsFile | null,
  shape: string | null,
): ImportNaming {
  if (sets === null) return fileNaming(file);
  const known = shapeIndex(sets);
  const pinned = known.bySha256(file.sha256) ?? known.byShape(shape);
  if (pinned === null) return fileNaming(file);
  return {
    label: omrModelLabel(pinned),
    shortName: pinned.set.number,
    officialSet: true,
    set: pinned.set.number,
    theme: pinned.set.theme,
    knownSha256: pinned.model.sha256,
  };
}

interface ResolvedListing {
  readonly palettePart?: { readonly item: string; readonly color: number };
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

type BakedStructure = Pick<
  PartModel,
  "lattice" | "cells" | "glyph" | "instanceCount" | "submodels" | "vehicles" | "offGridInstances"
>;

function importedAssemblies(
  sha256: string,
  name: string,
  model: Pick<PartModel, "instanceCount" | "submodels">,
): SetAssemblies {
  const { instanceCount, submodels } = model;
  const assembly = ModelAssembly.of({ name, instanceCount, submodels, vehicles: [] });
  return { sha256, listed: directAssemblies(assembly) };
}

function importAuthor(sections: ModelCredit["sections"]): string {
  return sections[0]?.author.trim() ?? "";
}

function numberedImport(name: string, number: number, author: string): NumberedName | null {
  if (number === PLAIN_NUMBER) return null;
  return { name, number, ...(author === "" ? {} : { author }) };
}

interface FileOfWhole {
  readonly sha256: string;
  readonly copyOf: string | null;
}

interface PieceCut {
  readonly copyOf: string | null;
  readonly frame: Vec3 | null;
}

function undrawnCustomInstances(sections: ReadonlyArray<NotDrawnSection>): number {
  return sections.reduce(
    (sum, section) => sum + (section.kind === "customPart" ? (section.instances ?? 0) : 0),
    0,
  );
}

const WHOLE_FILE: PieceSpec = { keep: WHOLE_FILE_PIECE, without: [] };

interface BakedImport {
  readonly bake: PlacementBake;
  readonly model: FileColoredModel;
  readonly set: PartBundle;
}

interface UndrawnSet {
  readonly record: ModelRecord;
  readonly compiled: ReadonlyArray<PartAsset>;
  readonly file: LibraryImport;
  readonly parts: CompiledUndrawnParts;
  readonly frame: Vec3 | null;
}

function customRestMatters(undrawn: UndrawnParts): boolean {
  const footing = undrawn.cells?.footing.instance;
  if (footing === undefined) return false;
  return (
    footing.length === 0 || footing.some((instance) => drawnIndexOf(instance, undrawn.at) === null)
  );
}

function restStandIns(template: PartShapeAsset, undrawn: UndrawnParts): PartShapeAsset[] {
  return undrawn.rest.map((shape, index) => ({
    ...template,
    id: `rest:${index}`,
    boundsMin: shape.boundsMin,
    boundsMax: shape.boundsMax,
    studPrimitiveIndex: new Uint8Array(shape.studMatrices.length / MATRIX_WIDTH),
    studColors: new Uint32Array(shape.studMatrices.length / MATRIX_WIDTH),
    studMatrices: shape.studMatrices,
    technic: null,
    rolling: null,
    topSurface: null,
    outline: null,
  }));
}

export type PlaceableSwap = (previous: Placeable, next: Placeable) => Promise<void> | void;

const MATRIX_WIDTH = 12;
const UNDRAWN_MAIN = "undrawn-parts.ldr";
const UNDRAWN_END = "undrawn-end.ldr";
const UNDRAWN_SPACING_LDU = 20 * STUD_LDU;

function lastSection(text: string): string {
  const opens = [...text.matchAll(/^0\s+FILE\s/gimu)];
  return text.slice(opens.at(-1)?.index ?? 0);
}

function undrawnPartsText(undrawn: UndrawnParts, source: string): string {
  const placed = undrawn.names.map(
    (name, index) =>
      `1 ${INHERIT_COLOR} ${index * UNDRAWN_SPACING_LDU} 0 0 1 0 0 0 1 0 0 0 1 ${name}`,
  );
  const head = [`0 FILE ${UNDRAWN_MAIN}`, `0 Name: ${UNDRAWN_MAIN}`, ...placed, "0 NOFILE", ""];
  if (lastSection(source) === lastSection(undrawn.sections)) {
    return `${head.join("\n")}${undrawn.sections}`;
  }
  const sections = undrawn.sections.endsWith("\n") ? undrawn.sections : `${undrawn.sections}\n`;
  return `${head.join("\n")}${sections}0 FILE ${UNDRAWN_END}\n0 NOFILE\n`;
}

function customPartOf(partIds: ReadonlyArray<string>, name: string): string | null {
  return (
    partIds.find(
      (id) => isCustomPartId(id) && id.slice(id.indexOf("/") + 1).toLowerCase() === name,
    ) ?? null
  );
}

function undrawnIds(undrawn: UndrawnParts, parts: CompiledUndrawnParts): string[] | null {
  const ids: string[] = [];
  for (const name of undrawn.names) {
    const id = customPartOf(parts.partIds, name);
    if (id === null) return null;
    if (parts.connectors.length !== parts.partIds.length) return null;
    ids.push(id);
  }
  return ids;
}

function mergedColumns<T extends Float32Array | Float64Array | Uint32Array | Int32Array>(
  drawn: T,
  undrawn: T,
  at: Uint32Array,
  width: number,
  make: (length: number) => T,
): T {
  const whole = make(drawn.length + undrawn.length);
  let fromDrawn = 0;
  let fromUndrawn = 0;
  for (let index = 0; index < whole.length / width; index++) {
    const target = index * width;
    if (at[fromUndrawn] === index) {
      whole.set(undrawn.subarray(fromUndrawn * width, (fromUndrawn + 1) * width), target);
      fromUndrawn++;
    } else {
      whole.set(drawn.subarray(fromDrawn * width, (fromDrawn + 1) * width), target);
      fromDrawn++;
    }
  }
  return whole;
}

function wholeIndexOf(drawn: number, at: Uint32Array): number {
  let index = drawn;
  for (const undrawnAt of at) {
    if (undrawnAt <= index) index++;
    else break;
  }
  return index;
}

function mergedUndrawnModel(model: PartModel, undrawn: UndrawnParts): PartModel {
  const { at } = undrawn;
  const count = model.instanceCount + at.length;
  const partIndex = new Uint16Array(count);
  let drawn = 0;
  let added = 0;
  for (let index = 0; index < count; index++) {
    if (at[added] === index) {
      partIndex[index] = undrawn.part[added] ?? 0;
      added++;
    } else {
      partIndex[index] = model.partIndex[drawn] ?? 0;
      drawn++;
    }
  }
  const whole = (instances: Uint32Array): Uint32Array =>
    Uint32Array.from(instances, (instance) => wholeIndexOf(instance, at));
  const coupler = (end: PartVehicle["frontCoupler"]): PartVehicle["frontCoupler"] =>
    end === null ? null : { ...end, instance: wholeIndexOf(end.instance, at) };
  return {
    ...model,
    lattice: undrawn.lattice,
    studCover: undrawn.studCover,
    cells: undrawn.cells,
    instanceCount: count,
    partIndex,
    ldrawColor: mergedColumns(
      model.ldrawColor,
      undrawn.ldrawColor,
      at,
      1,
      (n) => new Uint32Array(n),
    ),
    matrices: mergedColumns(
      model.matrices,
      undrawn.matrices,
      at,
      MATRIX_WIDTH,
      (n) => new Float32Array(n),
    ),
    partTransforms: mergedColumns(
      model.partTransforms,
      undrawn.partTransforms,
      at,
      MATRIX_WIDTH,
      (n) => new Float64Array(n),
    ),
    submodels: {
      ...model.submodels,
      ofPart: mergedColumns(
        model.submodels.ofPart,
        undrawn.submodel,
        at,
        1,
        (n) => new Int32Array(n),
      ),
    },
    vehicles: model.vehicles.map((vehicle) => ({
      ...vehicle,
      body: whole(vehicle.body),
      bogies: vehicle.bogies.map((bogie) => ({ ...bogie, instances: whole(bogie.instances) })),
      wheelsets: vehicle.wheelsets.map((wheelset) => ({
        ...wheelset,
        instance: wholeIndexOf(wheelset.instance, at),
      })),
      frontCoupler: coupler(vehicle.frontCoupler),
      rearCoupler: coupler(vehicle.rearCoupler),
    })),
  };
}

function drawnIndexOf(whole: number, at: Uint32Array): number | null {
  let drawn = whole;
  for (const undrawnAt of at) {
    if (undrawnAt === whole) return null;
    if (undrawnAt < whole) drawn--;
    else break;
  }
  return drawn;
}

function wholeFramedModel(model: PartModel, undrawn: UndrawnParts): PartModel {
  const cells = undrawn.cells;
  if (cells === null) return { ...model, lattice: undrawn.lattice };
  const footingInstance: number[] = [];
  const footingCell: number[] = [];
  cells.footing.instance.forEach((instance, k) => {
    const drawn = drawnIndexOf(instance, undrawn.at);
    if (drawn === null) return;
    footingInstance.push(drawn);
    footingCell.push(cells.footing.cell[k] ?? 0);
  });
  return {
    ...model,
    lattice: undrawn.lattice,
    cells: {
      ...cells,
      footing: { instance: Uint32Array.from(footingInstance), cell: Uint32Array.from(footingCell) },
      partCells: cells.partCells === null ? null : drawnPartCells(cells.partCells, undrawn.at),
    },
  };
}

function drawnPartCells(cells: ModelPartCells, at: Uint32Array): ModelPartCells {
  const kept: number[] = [];
  const start = new Int32Array(cells.start.length);
  for (let cell = 0; cell + 1 < cells.start.length; cell++) {
    start[cell] = kept.length;
    for (let k = cells.start[cell] ?? 0; k < (cells.start[cell + 1] ?? 0); k++) {
      if (drawnIndexOf(cells.instance[k] ?? 0, at) !== null) kept.push(k);
    }
  }
  start[cells.start.length - 1] = kept.length;
  const cellBox = new Int16Array(kept.length * PART_CELL_PLAN_INTS);
  const heightBox = new Int32Array(kept.length * PART_CELL_HEIGHT_INTS);
  kept.forEach((k, to) => {
    cellBox.set(
      cells.cellBox.subarray(k * PART_CELL_PLAN_INTS, (k + 1) * PART_CELL_PLAN_INTS),
      to * PART_CELL_PLAN_INTS,
    );
    heightBox.set(
      cells.heightBox.subarray(k * PART_CELL_HEIGHT_INTS, (k + 1) * PART_CELL_HEIGHT_INTS),
      to * PART_CELL_HEIGHT_INTS,
    );
  });
  return {
    start,
    instance: Uint32Array.from(kept, (k) => drawnIndexOf(cells.instance[k] ?? 0, at) ?? 0),
    cellBox,
    heightBox,
  };
}

function fileOfWhole(id: string): FileOfWhole | null {
  const sha256 = importedSha256(id);
  if (sha256 === null) return null;
  if (id === importRef(sha256)) return { sha256, copyOf: null };
  const copyOf = pieceOfRef(id)?.copyOf ?? null;
  return copyOf !== null && id === setCopyRef(sha256, copyOf) ? { sha256, copyOf } : null;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, at) => byte === b[at]);
}

function pieceInstances(assembly: ModelAssembly, spec: PieceSpec): number[] | null {
  const keep = spec.keep === WHOLE_FILE_PIECE ? ASSEMBLY_ROOT : assembly.nodeWithToken(spec.keep);
  const without = spec.without.map((token) => assembly.nodeWithToken(token));
  if (keep === NO_NODE || without.includes(NO_NODE)) return null;
  const dropped = new Set(without.flatMap((node) => [...assembly.instances(node)]));
  return [...assembly.instances(keep)].filter((instance) => !dropped.has(instance));
}

function vehicleAssembly(vehicle: PartVehicle): AssemblyVehicle {
  return {
    instances: [...vehicle.body, ...vehicle.bogies.flatMap((bogie) => [...bogie.instances])],
  };
}

const FAR_LOD: BundleLod = "far";
export const OFF_GRID: Reason = reasonFor(CORE_REASON.offGrid);
const OFF_GRID_LABEL = "off the stud grid";
const STUDIO_FILE = /\.io$/iu;
const LDRAW_ID_PREFIX = "ldraw:";

export type LdrawModelFile =
  | { readonly kind: "part"; readonly path: string }
  | {
      readonly kind: "original";
      readonly key: string;
      readonly name: string;
      readonly text: string;
    }
  | {
      readonly kind: "drawn";
      readonly key: string;
      readonly name: string;
      readonly notes: ReadonlyArray<string>;
      readonly source: string | null;
    };

export interface LdrawCatalog {
  partPath(partId: string): string;
  isCustom(partId: string): boolean;
  isThirdParty(partId: string): boolean;
  modelFile(refId: number): Promise<LdrawModelFile>;
}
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
const NONE_KNOWN: ReadonlyArray<never> = [];
const IMPORTS_LOOKED_AHEAD = 8;

interface LookAhead {
  readonly wanted: ReadonlySet<string>;
  readonly waiting: Map<string, ImportedFile>;
  readonly endBatch: () => void;
}

interface StartedImport {
  readonly placement: Promise<PlacedImport>;
  readonly imported: Promise<ImportResult>;
  readonly progress: ImportProgressRelay;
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

export class ConnectorsUnread extends ReasonError {
  constructor(parts: ReadonlyArray<Subject>) {
    const reason = { code: REASON.connectorsUnread, subjects: [...parts] };
    super(reason, reasonText(reason));
  }
}

function requireConnectors(imported: Pick<ImportReport, "refusedConnectorRecords">): void {
  const unread = unreadConnectorParts(imported);
  if (unread.length > 0) throw new ConnectorsUnread(unread);
}

interface AddedPlaceable {
  readonly placeable: Placeable;
  readonly model: PlacementModel;
  readonly credit: ModelCredit;
  readonly slot: CatalogSlot;
  readonly realSetUnread: RealSetUnread | null;
}

interface UncheckedImport {
  readonly file: LibraryImport;
  readonly placeable: Placeable;
  readonly model: PlacementModel;
}

type RealSetLoad =
  | { readonly kind: "loaded"; readonly inputs: RealSetInputs | null }
  | { readonly kind: "unread"; readonly reason: string };

const NO_REAL_SET_INPUTS: RealSetLoad = { kind: "loaded", inputs: null };

type ImportedParts = Pick<ImportResult, "partIds" | "compiled" | "fileColors" | "shape"> & {
  readonly fileInstanceCount: number;
  readonly vehicleIssue?: string | null;
  readonly savedVehicles?: ReadonlyArray<PartVehicle>;
  readonly savedVehicleIssue?: string | null;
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
    offGridInstances: placed.bake.offGridInstances ?? [],
    submodels: placed.submodels,
    vehicles: placed.bake.vehicles,
  };
}

type FileColoredModel = PlacementModel & FileColored;

function inFileColors(model: PlacementModel, codes: FileColorCodes): FileColoredModel {
  if (codes.size === 0) return model;
  return { ...model, ldrawColor: recolored(model.ldrawColor, codes), fileColorCodes: codes };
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

type OnGrid<Bake extends PlacementBake> = Bake & {
  readonly lattice: NonNullable<Bake["lattice"]>;
  readonly cells: NonNullable<Bake["cells"]>;
};

function onGrid<Bake extends PlacementBake>(bake: Bake | null): bake is OnGrid<Bake> {
  return bake !== null && bake.lattice !== null && bake.cells !== null;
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

function entrySize({ lattice, cover }: BundleModelEntry): ItemSize {
  if (lattice === null) return NO_SIZE;
  const { min, max } = lattice.aabb;
  return {
    kind: "field",
    studs: cover.cells?.fieldStuds ?? null,
    reachLdu: [max[0] - min[0], max[2] - min[2]],
  };
}

function fieldSize(studs: StudPair | null, { box }: Pick<Placeable, "box">): ItemSize {
  return { kind: "field", studs, reachLdu: [box.max[0] - box.min[0], box.max[2] - box.min[2]] };
}

export function baseOrReach(size: ItemSize): StudPair {
  if (size.kind !== "field") return [0, 0];
  return (
    size.studs ?? [Math.round(size.reachLdu[0] / STUD_LDU), Math.round(size.reachLdu[1] / STUD_LDU)]
  );
}

function catalogItem(
  placeable: Placeable,
  size: ItemSize,
  colors: ReadonlyArray<BundleColor>,
  thumbnails: ReadonlyMap<string, string>,
  part: PartShapeAsset | undefined,
): CatalogItemView {
  const colored = placeable.kind === "baseplate" || placeable.kind === "road-plate";
  const produced = part?.producedColors;
  const ldrawNumber = placeable.group.replace(/^ldraw:/u, "");
  const [studsWide, studsDeep] = baseOrReach(size);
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
    size,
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
  size: ItemSize,
  colors: ReadonlyArray<BundleColor>,
  thumbnails: ReadonlyMap<string, string>,
  part: PartShapeAsset | undefined,
): CatalogSlot {
  return {
    id: placeable.id,
    group: placeable.group,
    worldColor: placeable.worldColor,
    view: catalogItem(placeable, size, colors, thumbnails, part),
    model: null,
    credit: placeable.credit,
    realSet: null,
    pinnedSet: null,
  };
}

function lazySlot(
  entry: BundleModelEntry,
  thumbnails: ReadonlyMap<string, string>,
  shelf: LibraryShelf,
): CatalogSlot {
  const id = `${entry.origin}:${entry.name}`;
  const label = modelLabel(entry);
  const size = entrySize(entry);
  const [studsWide, studsDeep] = baseOrReach(size);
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
      parts: entry.instances + undrawnCustomInstances(entry.notDrawn ?? []),

      studsWide,
      studsDeep,
      size,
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
      fileSha256: entry.sha256,
      ...(entry.assemblies === undefined
        ? {}
        : { assemblies: { sha256: entry.sha256, listed: entry.assemblies } }),
    },
    model: entry.name,
    credit: { name: entry.name, source: entry.source, sections: entry.sections },
    realSet: entry.realSet ?? null,
    pinnedSet: entry.realSet?.set ?? null,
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

function resolvedPart(part: PartResolution): boolean {
  switch (part.kind) {
    case "bundle":
    case "compiled":
    case "custom":
      return true;
    case "customRefused":
    case "notInLibrary":
    case "missingSubfile":
    case "rejected":
    case "inlineDiffers":
    case "malformed":
    case "tooLarge":
    case "failed":
      return false;
    default: {
      const unhandled: never = part;
      throw new Error(`unhandled part resolution ${JSON.stringify(unhandled)}`);
    }
  }
}

function unresolvedInstances(report: ImportReport): number {
  let count = 0;
  for (const part of report.parts) if (!resolvedPart(part)) count += part.instances;
  for (const color of report.unknownColors) count += color.instances;
  return count;
}

@injectable()
export class PlaceableCatalog implements IPlaceableCatalog {
  private readonly listeners = new Set<() => void>();
  private lod: BundleLod = "standard";
  private bundleVersion = "";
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
    requestedMeshFailed: false,
  };
  private slots: CatalogSlot[] = [];
  private refsOf: CatalogSlot[] | null = null;
  private refList: ReadonlyArray<string> = [];
  private realSetInputs: Promise<RealSetInputs | null> | null = null;
  private movedRefs: ReadonlyMap<string, string> = new Map();
  private trackPieceParts: ReadonlyMap<string, ItemPart> = new Map();
  private trackPartIds: ReadonlySet<string> = new Set();
  private shelfOf: (model: ShelvedModel) => LibraryShelf = bundleShelving([]);
  private studBoxes: ReadonlyArray<Float64Array> = [];
  private studMeshes: ReadonlyArray<PartMesh> = [];
  private trainRefIds: ReadonlyArray<number> = [];
  private placeablesByRefId: Array<Placeable | null> = [];
  private readonly loads = new Map<number, Promise<Placeable>>();
  private disposed = false;
  private readonly undrawnMerges = new Map<number, Promise<void>>();
  private readonly undrawnReady = new Map<number, UndrawnSet>();
  private readonly failedUndrawn = new Map<number, [ModelRecord, string, UndrawnParts]>();
  private readonly retriedUndrawn = new Set<number>();
  private readonly unswapped = new Map<number, Placeable>();
  private readonly undrawnFailureListeners = new Set<(message: string) => void>();
  private readonly swapListeners = new Set<PlaceableSwap>();
  private readonly modelNames = new Map<Placeable, string>();
  private readonly notDrawnSections = new Map<Placeable, ReadonlyArray<NotDrawnSection>>();
  private readonly importPartsById = new Map<string, ImportPartCredits | null>();
  private readonly importGapsById = new Map<string, ReadonlyArray<ImportGap>>();
  private readonly lsynthById = new Map<string, ReadonlyArray<LsynthElementLine>>();
  private readonly unresolvedById = new Map<string, number>();
  private readonly shortNamesById = new Map<string, string>();
  private readonly variantOffsets = new Map<string, Vec3>();
  private readonly importedTracks = new WeakMap<Placeable, ImportedTrack>();
  private learnedPierCourses: LearnedPierCourses = NO_LEARNED_PIERS;
  private readonly playModels = new Map<string, PlayModel>();
  private readonly standingModels = new Map<string, PlayModel>();
  private readonly savedTrainModels = new Map<
    string,
    { readonly model: PlayModel; readonly issue: string | null }
  >();
  private readonly vehicleIssues = new Map<string, string>();
  private readonly sizes = new WeakMap<Placeable, ItemSize>();
  private readonly bakes = new Map<string, BakedStructure>();
  private readonly assemblies = new WeakMap<Placeable, ModelAssembly>();
  private readonly importSources = new Map<string, LibraryImport>();
  private readonly modelSources = new Map<string, ModelSource>();
  private readonly pieces = new Map<string, Promise<PieceOutcome>>();
  private readonly corrections = new Map<string, Promise<RecordedCorrections>>();
  private readonly requests = new RequestOrder();
  private readonly compiledSources = new Map<string, CompiledSource>();
  private readonly farModelIndex = new Map<string, number>();
  private readonly farModelClaims = new Map<string, FarModelClaim>();
  private readonly farModelOwners = new Map<string, Placeable>();
  private readonly importRecords = new Map<string, ReadonlyMap<string, PartConnectorRecord>>();
  private readonly broughtRecords = new Map<string, PartConnectors>();
  private readonly prepared = new Map<string, StartedImport>();
  private readonly adoptionCancels = new Set<AdoptionCancel>();
  private readonly finishedImports = new WeakMap<StartedImport, ImportResult>();
  private readonly importing = new Set<string>();
  private readonly failedChecks = new Map<string, UncheckedImport>();
  private readonly adopting = new Set<string>();
  private readonly lookedAhead = new Set<string>();
  private preparing = 0;
  private readonly warmed = new Set<PartReach>();
  private nextPrepared: ImportedFile | null = null;
  private lookAheads: ReadonlyArray<LookAhead> = [];
  private farReady = false;
  private farModelNames: ReadonlySet<string> = new Set();

  constructor(
    @inject(PART_BUNDLE_LOADER) private readonly loader: IPartBundleLoader,
    @inject(SCENE_BACKEND) private readonly backend: ISceneBackend,
    @inject(BUNDLE_BASE_URL) private readonly bundleBaseUrl: string,
    @inject(MODEL_IMPORTER) private readonly importer: IModelImporter,
    @inject(LAYOUT_LINK) private readonly layout: LayoutLink,
    @inject(ASSET_CACHE) private readonly assets: IAssetCache,
  ) {}

  private get roads(): RoadSurfaces {
    return this.layout;
  }

  async readStartFiles(index: BundleIndex): Promise<CatalogStartFiles> {
    const [studPrimitives, shapes] = await Promise.all([
      this.loader.loadStudPrimitives(index.lod),
      this.loader.loadPartShapes(index.lod, index.catalogParts),
    ]);
    return { studPrimitives, shapes };
  }

  async start(index: BundleIndex, files?: CatalogStartFiles): Promise<StartedCatalog> {
    await this.layout.start();
    return this.settledLayout(() => this.startNow(index, files));
  }

  private async settledLayout<T>(compute: () => T | Promise<T>): Promise<T> {
    for (;;) {
      try {
        return await compute();
      } catch (error) {
        if (!isLayoutPending(error)) throw error;
        this.layout.flush();
        await this.layout.idle();
      }
    }
  }

  private async startNow(index: BundleIndex, files?: CatalogStartFiles): Promise<StartedCatalog> {
    this.lod = index.lod;
    this.bundleVersion = index.bundleVersion;
    this.bundleColors = index.colors;
    const colorSource = { colors: index.colors, parts: [] };
    const colors = new ColorTable(colorSource);
    for (const color of index.colors) colors.indexOfCode(color.code);
    this.colorTable = colors;
    const { studPrimitives, shapes } = files ?? (await this.readStartFiles(index));
    const palette = new MergedParts(shapes.map(undrawnPart), (added) =>
      this.backend.addParts(added),
    );
    this.palette = palette;
    this.trackPieceParts = trackPieceParts(index);
    this.trackPartIds = new Set(index.trackCatalog.pieces.map((piece) => piece.part));
    this.shelfOf = bundleShelving(index.models);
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
      ldrawColors: colors.ldrawColors(),
    });
    this.installedColors = colors.size;
    void this.loader.prefetchPartConnectors(index.lod).catch(() => undefined);
    this.mergeUndrawnWhenIdle(index.models);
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
      const partIndex = palette.indexOf(part.id);
      let first: Placeable | null = null;
      return produced.map(({ ldraw: code }) => {
        const colorName = colorDisplayName(colorOf(index.colors, code).name);
        if (first === null) {
          first = partPlaceable(
            this.roads,
            part,
            partIndex,
            code,
            colorName,
            palette.parts,
            colors,
            index.tablePlane.depthBelowTopLdu,
          );
          return first;
        }
        const colorIndex = colors.indexOfCode(code);
        return {
          ...first,
          id: `${part.id}@${code}`,
          label: `${first.groupLabel}, ${colorName}`,
          worldColor: code,
          parts: { ...first.parts, colorIndex: Uint16Array.of(colorIndex) },
          studs: recoloredStuds(first.studs, palette.parts[partIndex], colorIndex),
        };
      });
    });
    const slots: CatalogSlot[] = placeables.flatMap((placeable) => {
      if (!placeable) return [];
      const part = shapeOf(placeable.group);
      const size = fieldSize(part.cells?.fieldStuds ?? null, placeable);
      return [placeableSlot(placeable, size, index.colors, thumbnails, part)];
    });
    const skipped: SkippedModel[] = [];
    const trains: number[] = [];
    const shelfOf = this.shelfOf;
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

  drawColors(srgbs: ReadonlyArray<number>): ReadonlyArray<BuilderSwatch> {
    const colors = this.colors();
    const swatches = srgbs.map((srgb) => {
      const code = directColorCode(srgb);
      return { index: colors.indexOfCode(code), code };
    });
    if (this.installedColors !== 0 && colors.size !== this.installedColors) {
      this.installedColors = colors.size;
      this.backend.setColors(colors.toPaletteColors(), colors.ldrawColors());
    }
    return swatches;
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

  realSetOf(ref: string): RealSetMatch | null {
    return this.slots.find((slot) => slot.group === ref)?.realSet ?? null;
  }

  pinnedSetOf(ref: string): string | null {
    return this.slots.find((slot) => slot.group === ref)?.pinnedSet ?? null;
  }

  itemIds(): ReadonlyArray<string> {
    return this.slots.map((slot) => slot.id);
  }

  itemView(id: string): CatalogItemView | undefined {
    return this.slots.find((slot) => slot.id === id)?.view;
  }

  refs(): ReadonlyArray<string> {
    const slots = this.slots;
    if (this.refsOf !== slots || this.refList.length !== slots.length) {
      this.refsOf = slots;
      this.refList = slots.map((slot) => slot.group);
    }
    return this.refList;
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
    const loading = this.requests.adopt(this.loader.loadModelRecord(this.lod, model), (record) =>
      this.settledLayout(() => {
        const ready = this.undrawnReady.get(refId);
        const placeable =
          this.placeablesByRefId[refId] ??
          (ready === undefined
            ? record.undrawn === null
              ? this.modelPlaceableFrom(record)
              : this.modelPlaceableFrom(
                  { ...record, model: wholeFramedModel(record.model, record.undrawn) },
                  [],
                  this.wholeRestFrame(record, record.undrawn),
                )
            : this.undrawnSetPlaceable(ready));
        this.placeablesByRefId[refId] = placeable;
        if (ready === undefined && record.undrawnSource !== null && record.undrawn !== null) {
          this.mergeUndrawn(refId, record, record.undrawnSource, record.undrawn);
        }
        return placeable;
      }),
    );
    this.loads.set(refId, loading);
    loading.then(
      () => this.loads.delete(refId),
      () => this.loads.delete(refId),
    );
    return loading;
  }

  onSwap(listener: PlaceableSwap): () => void {
    this.swapListeners.add(listener);
    return () => this.swapListeners.delete(listener);
  }

  async merged(placeable: Placeable): Promise<Placeable> {
    const refId = this.itemRefId(placeable.id);
    if (refId === null) return placeable;
    const current = await this.load(refId);
    const failed = this.failedUndrawn.get(refId);
    const merging =
      this.undrawnMerges.get(refId) ??
      (failed === undefined ? undefined : this.mergeUndrawn(refId, ...failed));
    await merging?.catch(() => undefined);
    return this.placeablesByRefId[refId] ?? current;
  }

  private mergeUndrawnWhenIdle(models: ReadonlyArray<BundleModelEntry>): void {
    const undrawn = models.filter((entry) => undrawnCustomInstances(entry.notDrawn ?? []) > 0);
    if (undrawn.length === 0 || typeof requestIdleCallback !== "function") return;
    void idleTime()
      .then(async () => {
        for (const entry of undrawn) {
          if (this.disposed) return;
          const refId = this.itemRefId(`${entry.origin}:${entry.name}`);
          if (refId === null || this.undrawnMerges.has(refId)) continue;
          const record = await this.loader.loadModelRecord(this.lod, entry.name).catch(() => null);
          if (record === null || record.undrawnSource === null || record.undrawn === null) continue;
          await this.mergeUndrawn(refId, record, record.undrawnSource, record.undrawn).catch(
            () => undefined,
          );
        }
      })
      .catch(() => undefined);
  }

  private mergeUndrawn(
    refId: number,
    record: ModelRecord,
    source: string,
    undrawn: UndrawnParts,
  ): Promise<void> {
    const known = this.undrawnMerges.get(refId);
    if (known) return known;
    if (this.disposed) return Promise.resolve();
    const merging = this.importUndrawnParts(record, source, undrawn).then(async (set) => {
      if (this.disposed) return;
      this.undrawnReady.set(refId, set);
      const previous = this.unswapped.get(refId) ?? this.placeablesByRefId[refId];
      if (!previous) return;
      const heldBake = this.bakes.get(previous.id);
      this.assembly(previous);
      const next = await this.settledLayout(() => this.undrawnSetPlaceable(set));
      const swap = () =>
        this.disposed
          ? Promise.resolve([])
          : Promise.all([...this.swapListeners].map((listener) => listener(previous, next)));
      try {
        await swap().catch(() => idleTime().then(swap));
        this.placeablesByRefId[refId] = next;
      } catch (error) {
        this.placeablesByRefId[refId] = previous;
        this.unswapped.set(refId, previous);
        this.undrawnReady.delete(refId);
        if (heldBake !== undefined) this.bakes.set(previous.id, heldBake);
        throw error;
      }
      this.unswapped.delete(refId);
    });
    this.undrawnMerges.set(refId, merging);
    this.failedUndrawn.delete(refId);
    merging.catch((error: unknown) => {
      this.undrawnMerges.delete(refId);
      if (this.disposed) return;
      this.failedUndrawn.set(refId, [record, source, undrawn]);
      if (this.retriedUndrawn.has(refId)) {
        if (this.placeablesByRefId[refId]) this.reportUndrawnFailure(record, error);
        return;
      }
      this.retriedUndrawn.add(refId);
      void idleTime()
        .then(() => this.mergeUndrawn(refId, record, source, undrawn))
        .catch(() => undefined);
    });
    return merging;
  }

  private reportUndrawnFailure(record: Pick<ModelRecord, "entry">, error: unknown): void {
    const message = `${modelLabel(record.entry)}'s custom parts can't be added, so it shows only the parts its bundle draws: ${errorText(error)}`;
    for (const listener of this.undrawnFailureListeners) listener(message);
  }

  onUndrawnFailure(listener: (message: string) => void): () => void {
    this.undrawnFailureListeners.add(listener);
    return () => this.undrawnFailureListeners.delete(listener);
  }

  private wholeRestFrame(record: ModelRecord, undrawn: UndrawnParts): Vec3 | null {
    const template = record.parts[0];
    if (template === undefined || !customRestMatters(undrawn)) return null;
    const offset = record.parts.length;
    const model = mergedUndrawnModel(record.model, {
      ...undrawn,
      part: Uint16Array.from(undrawn.part, (part) => part + offset),
    });
    const parts = [...record.parts, ...restStandIns(template, undrawn)];
    return modelPlaceable(
      this.roads,
      `${record.entry.origin}:${record.entry.name}`,
      record.entry.name,
      record.entry.name,
      model,
      { name: record.entry.name, source: record.entry.source, sections: model.sections },
      parts,
      this.colors(),
      null,
    ).frameShift;
  }

  private modelPlaceableFrom(
    record: ModelRecord,
    compiled: ReadonlyArray<PartAsset> = [],
    frame: Vec3 | null = null,
  ): Placeable {
    const palette = this.requirePalette();
    const colors = this.colors();
    const { entry, model } = record;
    const parts = [...record.parts.map(undrawnPart), ...compiled];
    const merged = palette.remap(model, parts);
    for (const part of record.parts) this.meshes?.register(palette.indexOf(part.id), part.meshFile);
    for (const part of compiled) this.meshes?.provide(palette.indexOf(part.id));
    const placeable = drawnModel(
      this.roads,
      `${entry.origin}:${entry.name}`,
      entry.name,
      modelLabel(entry),
      merged,
      { name: entry.name, source: entry.source, sections: model.sections },
      palette.parts,
      colors,
      null,
      NO_VARIANT_OFFSET,
      frame,
    );
    if (model.vehicleIssue !== undefined) this.vehicleIssues.set(placeable.id, model.vehicleIssue);
    if (model.lsynth !== undefined && model.lsynth.length > 0) {
      this.lsynthById.set(placeable.id, bundleLsynth(model, record.parts));
    }
    if (model.vehicles.length > 0 || model.vehicleIssue !== undefined) {
      const identity = {
        name: entry.name,
        label: modelLabel(entry),
        sha256: entry.sha256,
        catalog: entry.origin === "omr" && (entry.notDrawn ?? []).length === 0,
        ...(entry.origin === "generated"
          ? { catalogWarning: "generated catalog model" }
          : (entry.notDrawn ?? []).length > 0
            ? { catalogWarning: "catalog model with parts not drawn" }
            : {}),
      };
      const rolling = playModel(identity, model, { parts }, palette, colors, this.studBoxes);
      if (model.vehicles.length > 0) this.playModels.set(placeable.id, rolling);
      else this.standingModels.set(placeable.id, rolling);
    }
    this.installMerged(palette);
    this.modelNames.set(placeable, entry.name);
    if (compiled.length === 0) {
      this.notDrawnSections.set(placeable, entry.notDrawn ?? []);
    } else {
      this.notDrawnSections.set(
        placeable,
        (entry.notDrawn ?? []).filter((section) => section.kind !== "customPart"),
      );
      this.shortNamesById.set(placeable.id, entry.name);
    }
    const source = pinnedSource(entry);
    if (source !== null) this.modelSources.set(placeable.id, source);
    this.bakes.set(placeable.id, model);
    return placeable;
  }

  private installMerged(palette: MergedParts): void {
    if (this.palette !== palette || this.installedColors === 0) return;
    this.installColors();
  }

  private installColors(): void {
    const colors = this.colors();
    if (this.installedColors === 0 || colors.size === this.installedColors) return;
    this.installedColors = colors.size;
    this.backend.setColors(colors.toPaletteColors(), colors.ldrawColors());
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

  private importedResult(
    file: ImportedFile,
    onPlaced: PlacementListener,
    onProgress: ImportProgressListener,
    onBundleParts: BundlePartsListener,
  ): Promise<ImportResult> {
    if (STUDIO_FILE.test(file.name)) {
      return this.importer.importStudio(
        file.name,
        file.bytes.slice(),
        this.lod,
        onPlaced,
        onProgress,
        onBundleParts,
      );
    }
    const text = ldrawFileText(file.bytes);
    return this.importer.importText(
      file.name,
      text,
      this.lod,
      onPlaced,
      onProgress,
      onBundleParts,
      file.sha256,
    );
  }

  private recordedCorrections(copyOf: string, sha256: string): Promise<RecordedCorrections> {
    const key = `${copyOf} ${sha256}`;
    const known = this.corrections.get(key);
    if (known) return known;
    const loading = this.loadCorrections(copyOf, sha256);
    this.corrections.set(key, loading);
    loading.catch(() => this.corrections.delete(key));
    return loading;
  }

  private async loadCorrections(copyOf: string, sha256: string): Promise<RecordedCorrections> {
    const manifest = await this.loader.loadManifest(this.lod);
    const entry = manifest.models.find((model) => model.name === copyOf);
    if (!entry) throw new Error(`this bundle has no ${copyOf} to copy its corrections from`);
    const record = await this.loader.loadModelRecord(this.lod, entry.name);
    const identification =
      record.identification === null
        ? undefined
        : recordedIdentification(
            entry.name,
            record.identification,
            (entry.notDrawn ?? []).filter(
              ({ kind }) => record.undrawn === null || kind !== "customPart",
            ),
          );
    const pinned: RecordedCorrections = {
      model: entry.name,
      errata: entry.errata ?? [],
      identification,
      framed: null,
    };
    if (entry.sha256 === sha256) return pinned;
    const framed = await this.framedPinnedFile(entry.sha256, sha256, pinned);
    if (framed === null) {
      throw new Error(`this bundle's ${copyOf} is no longer the file this copy was taken from`);
    }
    return {
      ...pinned,
      identification: identification && identificationInFrameVariant(identification),
      framed,
    };
  }

  private async framedPinnedFile(
    pinnedSha256: string,
    sha256: string,
    corrections: RecordedCorrections,
  ): Promise<FramedPinnedFile | null> {
    const pinned = this.importSources.get(pinnedSha256);
    const copy = this.importSources.get(sha256);
    if (!pinned || !copy) return null;
    const { originFrames } = await this.layoutFrames([
      {
        name: corrections.model,
        text: ldrawFileText(copy.bytes),
        moved: [0, 0, 0],
        plain: null,
        plainOffLattice: false,
        framed: null,
      },
    ]);
    const frame = originFrames[0] ?? null;
    if (frame?.wrapper !== true) return null;
    const sixteenths = frame.offset.map((axis) => axis * SIXTEENTHS_PER_LDU);
    if (!sixteenths.every(Number.isInteger)) return null;
    const offsetSixteenths = Int32Array.from(sixteenths);
    const framed = { pinned, offsetSixteenths };
    const wrapped = new TextEncoder().encode(framedCopyText(corrections, framed));
    return sameBytes(wrapped, copy.bytes) ? framed : null;
  }

  async pinnedOmrErrata(): Promise<Readonly<Record<string, ReadonlyArray<ModelErratum>>>> {
    return (await this.loader.importContext(this.lod)).omrErrata?.files ?? {};
  }

  async layoutParts(name: string, bytes: Uint8Array): Promise<ReadonlyArray<LayoutPart>> {
    if (STUDIO_FILE.test(name)) {
      await this.importer.studioSource(name, bytes.slice(), this.lod);
      throw new ReasonError(STUDIO_LAYOUT, STUDIO_LAYOUT_MESSAGE);
    }
    return this.importer.layoutParts(name, ldrawFileText(bytes), await contentSha256(bytes));
  }

  layoutFrames(pieces: ReadonlyArray<LayoutFramePiece>): Promise<LayoutFrames> {
    return this.importer.layoutFrames(pieces);
  }

  assemblePartFiles(
    files: ReadonlyArray<ChosenFileText>,
  ): Promise<ReadonlyArray<AssembledFileText>> {
    return this.importer.assemblePartFiles(files);
  }

  blueBrickLayout(bytes: Uint8Array): Promise<BlueBrickLayout> {
    return this.importer.blueBrickLayout(bytes.slice());
  }

  blueBrickParts(
    bytes: Uint8Array,
    targets: ReadonlyArray<BlueBrickPartTarget>,
  ): Promise<BlueBrickPartPlacements> {
    return this.importer.blueBrickParts(bytes.slice(), targets);
  }

  offersPart(ref: string): boolean {
    return this.slots.some((slot) => slot.group === ref);
  }

  colorName(code: number): string {
    const color = this.bundleColors.find((entry) => entry.code === code);
    return color ? colorDisplayName(color.name) : String(code);
  }

  async frameSource(file: ImportedFile, copyOf: string | null): Promise<FrameSource> {
    if (copyOf !== null) {
      const corrections = await this.recordedCorrections(copyOf, file.sha256);
      const text = correctedCopyText(ldrawFileText(file.bytes), corrections);
      return { text, customFiles: [] };
    }
    if (!STUDIO_FILE.test(file.name)) {
      const text = ldrawFileText(file.bytes);
      return {
        text: pinnedOmrText(file, text, (await this.loader.importContext(this.lod)).omrErrata),
        customFiles: [],
      };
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

  pierCourses(): LearnedPierCourses {
    return this.learnedPierCourses;
  }

  warmImports(reach: PartReach): void {
    if (this.warmed.has(reach)) return;
    this.warmed.add(reach);
    this.importer.warmCompiler(reach).catch(() => {
      this.warmed.delete(reach);
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const { endBatch } of this.lookAheads) endBatch();
  }

  cancelImports(): void {
    this.nextPrepared = null;
    this.dropLookedAhead((sha256) => {
      const started = this.prepared.get(sha256);
      return started === undefined || !this.finishedImports.has(started);
    });
    this.importer.cancelImports();
    for (const adoption of this.adoptionCancels) adoption.cancel();
  }

  prefetchImports(files: ReadonlyArray<ImportedFile>): () => void {
    const waiting = files.filter(({ sha256 }) => this.itemRefId(importRef(sha256)) === null);
    this.importer.prefetchRecords(waiting, this.lod).catch(() => undefined);
    const bySha256 = new Map(waiting.map((file) => [file.sha256, file] as const));
    const list = {
      wanted: new Set(bySha256.keys()),
      waiting: bySha256,
      endBatch: this.importer.batchImports?.(bySha256.size) ?? (() => undefined),
    };
    this.lookAheads = [...this.lookAheads, list];
    this.prepareNext();
    return () => {
      list.endBatch();
      this.lookAheads = this.lookAheads.filter((other) => other !== list);
      this.dropLookedAhead((sha256) => !this.lookAheads.some(({ wanted }) => wanted.has(sha256)));
      this.prepareNext();
    };
  }

  private dropLookedAhead(unwanted: (sha256: string) => boolean): void {
    for (const sha256 of this.lookedAhead) {
      if (!unwanted(sha256)) continue;
      this.lookedAhead.delete(sha256);
      this.prepared.delete(sha256);
    }
  }

  prepareImport(file: ImportedFile): void {
    if (this.importBegun(file)) return;
    this.nextPrepared = file;
    this.prepareNext();
  }

  private importBegun({ sha256 }: ImportedFile): boolean {
    return (
      this.prepared.has(sha256) ||
      this.adopting.has(sha256) ||
      this.importing.has(sha256) ||
      this.itemRefId(importRef(sha256)) !== null
    );
  }

  private prepareNext(): void {
    const lanes = this.importer.importLanes?.() ?? 1;
    if (this.preparing >= lanes) return;
    const file = this.nextPrepared ?? this.nextLookedAhead();
    this.nextPrepared = null;
    if (file === null) return;
    if (this.importBegun(file)) {
      this.prepareNext();
      return;
    }
    const started = this.startImport(file);
    this.prepared.set(file.sha256, started);
    this.dropOldPrepared();
    const settled = started.imported.then(
      () => undefined,
      () => {
        if (this.prepared.get(file.sha256) !== started) return;
        this.prepared.delete(file.sha256);
        this.lookedAhead.delete(file.sha256);
      },
    );
    this.preparing++;
    void settled.then(() => {
      this.preparing--;
      this.prepareNext();
    });
    if (lanes > 1) this.prepareNext();
  }

  async detachedPlaceable(name: string, bytes: Uint8Array): Promise<Placeable | null> {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice()));
    const sha256 = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const known = this.itemRefId(importRef(sha256));
    if (known !== null) return this.load(known);
    const file = { sha256, name, bytes };
    const result = await this.importedResult(
      file,
      () => undefined,
      () => undefined,
      () => undefined,
    ).catch(() => null);
    const bake = result?.bake;
    if (!result || !bake || bake.lattice === null || bake.cells === null) return null;
    const set = await this.loader.loadPartSet(this.lod, result.partIds, result.compiled);
    const palette = this.requirePalette();
    const before = palette.parts.length;
    const model = inFileColors(
      {
        ...placedModel({ ...result, sections: result.report.sections, bake }),
        studCover: bake.studCover,
      },
      fileColorCodes(result.fileColors, this.colors()),
    );
    const remapped = palette.remap(model, set.parts);
    for (let index = before; index < palette.parts.length; index++) this.meshes?.provide(index);
    this.keepOriginFrame(sha256, bake.originFrame ?? null);
    return withFileColorCodes(
      drawnModel(
        this.roads,
        importRef(sha256),
        name,
        name,
        remapped,
        { name, source: `${IMPORTED_SOURCE} ${name}`, sections: model.sections },
        palette.parts,
        this.colors(),
        null,
        this.variantOffsets.get(importRef(sha256)) ?? NO_VARIANT_OFFSET,
      ),
      remapped,
    );
  }

  private nextLookedAhead(): ImportedFile | null {
    for (const { wanted, waiting } of this.lookAheads.toReversed()) {
      const held = [...this.lookedAhead].filter((sha256) => wanted.has(sha256)).length;
      for (const [sha256, file] of waiting) {
        if (held >= IMPORTS_LOOKED_AHEAD) return null;
        waiting.delete(sha256);
        if (this.importBegun(file)) continue;
        this.lookedAhead.add(sha256);
        return file;
      }
    }
    return null;
  }

  private dropOldPrepared(): void {
    for (const sha256 of this.prepared.keys()) {
      if (this.prepared.size - this.lookedAhead.size <= PREPARED_IMPORTS_KEPT) return;
      if (!this.lookedAhead.has(sha256)) this.prepared.delete(sha256);
    }
  }

  private startImport(file: ImportedFile): StartedImport {
    let announce: PlacementListener | null = null;
    const placement = new Promise<PlacedImport>((resolve) => {
      announce = resolve;
    });
    const progress = new ImportProgressRelay();
    const imported = this.importedResult(
      file,
      (placed) => announce?.(placed),
      progress.report,
      (partIds) => void this.loader.loadPartSet(this.lod, partIds, []).catch(() => undefined),
    );
    const started = { placement, imported, progress };
    imported.then(
      (result) => {
        this.finishedImports.set(started, result);
        this.learnedPierCourses = learnedPiers(this.learnedPierCourses, result.pierCourses);
      },
      () => undefined,
    );
    return started;
  }

  private takePrepared(file: ImportedFile): StartedImport {
    const prepared = this.prepared.get(file.sha256);
    if (prepared === undefined) return this.startImport(file);
    this.prepared.delete(file.sha256);
    if (this.lookedAhead.delete(file.sha256)) this.prepareNext();
    return prepared;
  }

  async addImported(
    file: LibraryImport,
    onProgress?: ImportProgressWatcher,
    connectors: ConnectorNeed = "optional",
  ): Promise<ImportOutcome> {
    this.importSources.set(file.sha256, file);
    if (this.nextPrepared?.sha256 === file.sha256) this.nextPrepared = null;
    this.adopting.add(file.sha256);
    for (const { waiting } of this.lookAheads) waiting.delete(file.sha256);
    try {
      return await this.takeImport(file, onProgress, connectors);
    } finally {
      this.adopting.delete(file.sha256);
    }
  }

  private async takeImport(
    file: LibraryImport,
    onProgress: ImportProgressWatcher | undefined,
    connectors: ConnectorNeed,
  ): Promise<ImportOutcome> {
    const started = this.takePrepared(file);
    if (onProgress !== undefined) started.progress.watch(onProgress);
    try {
      return await this.adoptImport(file, started, connectors);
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

  private async adoptImport(
    file: LibraryImport,
    started: StartedImport,
    connectors: ConnectorNeed,
  ): Promise<ImportOutcome> {
    const adoption = new AdoptionCancel();
    this.adoptionCancels.add(adoption);
    try {
      return await this.adoptCancellably(file, started, adoption, connectors);
    } finally {
      this.adoptionCancels.delete(adoption);
    }
  }

  private async adoptCancellably(
    file: LibraryImport,
    started: StartedImport,
    adoption: AdoptionCancel,
    connectors: ConnectorNeed,
  ): Promise<ImportOutcome> {
    const { placement, imported } = started;
    const sets = this.loader.loadOmrSets(OMR_SETS_LOD).catch(() => null);
    void sets.then((loaded) => this.realSetInputsFor(namingOf(file, loaded, null)));
    this.importing.add(file.sha256);
    const settled = (): void => {
      this.importing.delete(file.sha256);
    };
    imported.then(settled, settled);
    const finished = this.finishedImports.get(started)?.bake ?? null;
    const first = onGrid(finished)
      ? null
      : await adoption
          .until(Promise.race([placement, imported.then(() => null)]))
          .catch((error: unknown) => refusedFile(error));
    if (first !== null && isRefusedImport(first)) return first;
    if (first === null || !onGrid(first.bake)) {
      const result = await adoption.until(imported).catch((error: unknown) => refusedFile(error));
      if (isRefusedImport(result)) return result;
      if (connectors === "required") requireConnectors(result.report);
      return this.completeImport(file, result, await adoption.until(sets), adoption);
    }
    if (connectors === "required") requireConnectors(first);
    this.keepImportedRecords(file, first, first.refusedConnectorRecords);
    this.keepOriginFrame(file.sha256, first.bake.originFrame ?? null);
    const added = await this.addPlaceable(
      file,
      placedModel(first),
      {
        ...first,
        vehicleIssue: first.bake.vehicleIssue,
        ...(first.bake.savedVehicles === undefined
          ? {}
          : {
              savedVehicles: first.bake.savedVehicles,
              savedVehicleIssue: first.bake.savedVehicleIssue ?? null,
            }),
      },
      await adoption.until(sets),
      adoption,
    );
    this.lsynthById.set(added.placeable.id, first.lsynth);
    this.learnedPierCourses = learnedPiers(this.learnedPierCourses, first.pierCourses);
    this.unresolvedById.set(
      added.placeable.id,
      Math.max(0, first.fileInstanceCount - first.instanceCount),
    );
    this.noteVehicleIssue(added.placeable, first.bake);
    return {
      kind: "checking",
      item: added.slot.view,
      credit: added.credit,
      realSetUnread: added.realSetUnread,
      pending: added.placeable,
      checked: this.studCheck({ file, placeable: added.placeable, model: added.model }, imported),
    };
  }

  private studCheck(
    unchecked: UncheckedImport,
    imported: Promise<ImportResult>,
  ): Promise<CheckedStuds> {
    const { placeable, model } = unchecked;
    const noted = (checked: CheckedStuds): CheckedStuds => {
      if (checked.kind === "failed") this.failedChecks.set(placeable.id, unchecked);
      return checked;
    };
    return imported.then(
      (result) => this.settledLayout(() => this.checkStuds(placeable, model, result)).then(noted),
      (error: unknown) =>
        noted({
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
    );
  }

  recheckStuds(itemId: string): StudRecheck | null {
    const failed = this.failedChecks.get(itemId);
    if (failed === undefined) return null;
    this.failedChecks.delete(itemId);
    const { imported } = this.startImport(failed.file);
    return { pending: failed.placeable, checked: this.studCheck(failed, imported) };
  }

  private async completeImport(
    file: LibraryImport,
    result: ImportResult,
    sets: OmrSetsFile | null,
    adoption: AdoptionCancel,
  ): Promise<ImportOutcome> {
    this.keepImportedRecords(file, result, result.report.refusedConnectorRecords);
    const reports = {
      report: result.report,
      studio: result.studio ?? null,
      instanceReference: result.instanceReference,
    };
    const { bake } = result;
    this.keepOriginFrame(file.sha256, bake?.originFrame ?? null);
    if (!onGrid(bake)) {
      const { bakeIssue } = result.report;
      if (bakeIssue !== null)
        return { ...reports, kind: "refused", refusal: bakeIssue, lattice: false };
      const refusal = latticeRefusal(bake) ?? noLatticeReason(result.report);
      return { ...reports, kind: "refused", refusal, lattice: true };
    }
    const placed = { ...result, sections: result.report.sections, bake };
    const model: PartModel = withGlyph({ ...placedModel(placed), studCover: bake.studCover }, bake);
    const parts = {
      ...result,
      fileInstanceCount: result.report.instanceCount,
      vehicleIssue: bake.vehicleIssue,
      ...(bake.savedVehicles === undefined
        ? {}
        : {
            savedVehicles: bake.savedVehicles,
            savedVehicleIssue: bake.savedVehicleIssue ?? null,
          }),
    };
    const added = await this.addPlaceable(file, model, parts, sets, adoption);
    this.noteVehicleIssue(added.placeable, bake);
    this.importedTracks.set(added.placeable, result.track);
    this.importPartsById.set(added.placeable.id, importPartCredits(result.report));
    this.importGapsById.set(added.placeable.id, importGaps(result.report));
    this.lsynthById.set(added.placeable.id, result.lsynth);
    this.unresolvedById.set(added.placeable.id, unresolvedInstances(result.report));
    return {
      ...reports,
      kind: "placeable",
      item: added.slot.view,
      credit: added.credit,
      realSetUnread: added.realSetUnread,
    };
  }

  private addPlaceable(
    file: LibraryImport,
    model: PlacementModel,
    parts: ImportedParts,
    sets: OmrSetsFile | null,
    adoption: AdoptionCancel,
  ): Promise<AddedPlaceable> {
    const naming = namingOf(file, sets, parts.partIds.some(isCustomPartId) ? null : parts.shape);
    this.shortNamesById.set(importRef(file.sha256), naming.shortName);
    return this.requests.adopt(
      adoption.until(
        Promise.all([
          this.loader.loadPartSet(this.lod, parts.partIds, parts.compiled),
          this.realSetInputsFor(naming),
        ]),
      ),
      ([set, realSets]) => {
        adoption.check();
        return this.settledLayout(() =>
          this.adoptPlaceable(file, model, parts, set, naming, realSets),
        );
      },
    );
  }

  private realSetInputsFor({ set }: ImportNaming): Promise<RealSetLoad> {
    if (set === null) return Promise.resolve(NO_REAL_SET_INPUTS);
    const loading = (this.realSetInputs ??= Promise.all([
      this.loader.loadRealSetInputs(OMR_SETS_LOD),
      this.loader.loadCrosswalk(this.lod),
    ]).then(([file, crosswalk]) => (file === null ? null : new RealSetInputs(file, crosswalk))));
    return loading.then(
      (inputs): RealSetLoad => ({ kind: "loaded", inputs }),
      (error: unknown): RealSetLoad => {
        if (this.realSetInputs === loading) this.realSetInputs = null;
        return { kind: "unread", reason: errorText(error) };
      },
    );
  }

  private adoptPlaceable(
    file: LibraryImport,
    authored: PlacementModel,
    parts: ImportedParts,
    set: PartBundle,
    naming: ImportNaming,
    realSets: RealSetLoad,
  ): AddedPlaceable {
    const { set: officialSetNumber } = naming;
    for (const { partId, source } of parts.compiled) this.compiledSources.set(partId, source);
    const palette = this.requirePalette();
    const before = palette.parts.length;
    const model = inFileColors(authored, fileColorCodes(parts.fileColors, this.colors()));
    this.installColors();
    const remapped = palette.remap(model, recoloredParts(set.parts, model));
    const credit = {
      name: file.name,
      source: `${IMPORTED_SOURCE} ${file.name}`,
      sections: model.sections,
    };
    for (let index = before; index < palette.parts.length; index++) this.meshes?.provide(index);
    const listing = this.listingOf(file, model, parts, set, naming);
    if (listing.palettePart !== undefined) {
      this.importedPaletteParts.set(importRef(file.sha256), listing.palettePart);
    } else {
      this.importedPaletteParts.delete(importRef(file.sha256));
    }
    const { numbered } = listing;
    const title = listing.listing === undefined ? ownTitle(credit) : null;
    const listed = numbered === null ? listing.label : numberedText(numbered);
    const id = importRef(file.sha256);
    const placeable = this.importedPlaceable(id, listed, remapped, credit);
    const identity = {
      name: file.name,
      label: listed,
      sha256: file.sha256,
      catalog: naming.knownSha256 === file.sha256 && officialSetNumber !== null,
    };
    const rolling = playModel(identity, model, set, palette, this.colors(), this.studBoxes);
    if (model.vehicles.length > 0) this.playModels.set(placeable.id, rolling);
    else if (parts.vehicleIssue != null || model.vehicleIssue !== undefined)
      this.standingModels.set(placeable.id, rolling);
    if (parts.savedVehicles !== undefined) {
      this.savedTrainModels.set(placeable.id, {
        model: playModel(
          identity,
          { ...model, vehicles: parts.savedVehicles },
          set,
          palette,
          this.colors(),
          this.studBoxes,
        ),
        issue: parts.savedVehicleIssue ?? null,
      });
    }
    this.installMerged(palette);
    this.bakes.set(placeable.id, remapped);
    this.importPartsById.set(placeable.id, null);
    this.placeablesByRefId.push(placeable);
    const plain = placeableSlot(
      placeable,
      this.placeableSize(placeable),
      this.bundleColors,
      new Map(),
      undefined,
    );
    const view: CatalogItemView = {
      ...plain.view,
      customParts: parts.partIds.filter(isCustomPartId).length,
      shelf: this.importedShelf(listing, model, parts),
      ...(listing.shortLabel === null ? {} : { shortLabel: listing.shortLabel }),
      ...(listing.color === null ? {} : { color: listing.color }),
      ...(listing.listing === undefined ? {} : { listing: listing.listing }),
      ...(numbered === null ? {} : { numbered }),
      ...(title === null ? {} : { title }),
      ...(listing.officialSet ? { officialSet: true } : {}),
      ...(listing.theme === undefined ? {} : { theme: listing.theme }),
      ...(listing.listing === undefined
        ? { assemblies: importedAssemblies(file.sha256, listed, model) }
        : {}),
    };
    const inputs = realSets.kind === "loaded" ? realSets.inputs : null;
    const realSet =
      inputs === null || officialSetNumber === null
        ? null
        : inputs.match(officialSetNumber, placeableLines(placeable, this.parts(), this.colors()));
    const realSetUnread =
      realSets.kind === "unread" && officialSetNumber !== null
        ? { set: officialSetNumber, reason: realSets.reason }
        : null;
    const pinnedSet = naming.knownSha256 === file.sha256 ? officialSetNumber : null;
    const slot = { ...plain, view, realSet, pinnedSet };
    this.slots.push(slot);
    return { placeable, model: remapped, credit, slot, realSetUnread };
  }

  renumberImports(numbers: ReadonlyMap<string, number>): ReadonlyMap<string, CatalogItemView> {
    const renumbered = new Map<string, CatalogItemView>();
    this.slots = this.slots.map((slot, refId) => {
      const { listing } = slot.view;
      const item = listing?.kind === "variant" ? listing.item : slot.id;
      const number = numbers.get(item);
      if (number === undefined) return slot;
      const name = slot.view.numbered?.name ?? slot.view.label;
      const source = this.placeablesByRefId[this.itemRefId(item) ?? refId];
      const numbered = numberedImport(name, number, importAuthor(source?.credit?.sections ?? []));
      const label = numbered === null ? name : numberedText(numbered);
      const { numbered: _replaced, ...kept } = this.relabelled(slot, refId, label);
      const view: CatalogItemView = { ...kept, ...(numbered === null ? {} : { numbered }) };
      renumbered.set(slot.id, view);
      return { ...slot, view };
    });
    this.slots = this.slots.map((slot, refId) => {
      const piece = pieceOfRef(slot.id);
      if (piece === null) return slot;
      const file = importRef(piece.sha256);
      if (!renumbered.has(file)) return slot;
      const whole = this.placeablesByRefId[this.itemRefId(file) ?? -1];
      if (!whole) return slot;
      const { label, name } = this.pieceLabels(whole, piece.keep);
      const view = this.listedPiece(this.relabelled(slot, refId, label), piece.sha256, piece, name);
      renumbered.set(slot.id, view);
      return { ...slot, view };
    });
    return renumbered;
  }

  private relabelled(slot: CatalogSlot, refId: number, label: string): CatalogItemView {
    const placeable: { label: string; groupLabel: string } | null =
      this.placeablesByRefId[refId] ?? null;
    if (placeable !== null) {
      placeable.label = label;
      placeable.groupLabel = label;
    }
    const trains: ReadonlyArray<{ label: string } | undefined> = [
      this.playModels.get(slot.id),
      this.standingModels.get(slot.id),
      this.savedTrainModels.get(slot.id)?.model,
    ];
    for (const train of trains) if (train !== undefined) train.label = label;
    return { ...slot.view, label, groupLabel: label, shortLabel: withoutYear(label) };
  }

  private pieceLabels(
    whole: Placeable,
    keep: string,
  ): { readonly label: string; readonly name: string | null } {
    const assembly = this.assembly(whole);
    const kept = assembly.nodeWithToken(keep);
    if (kept === NO_NODE) return { label: whole.label, name: null };
    const label = `${assemblyLabel(assembly, kept, whole.label)} (${whole.label})`;
    return { label, name: assembly.nameOf(kept) };
  }

  private importedShelf(
    listing: ResolvedListing,
    model: PlacementModel,
    parts: ImportedParts,
  ): LibraryShelf | null {
    if (listing.listing !== undefined) return null;
    if (!listing.officialSet) return YOUR_MODELS;
    let trackPieces = 0;
    for (let at = 0; at < model.instanceCount; at++) {
      const part = parts.partIds[model.partIndex[at] ?? -1];
      if (part !== undefined && this.trackPartIds.has(part)) trackPieces++;
    }
    return this.shelfOf({
      set: { theme: listing.theme },
      vehicles: model.vehicles.length,
      trackPieces,
    });
  }

  private listingOf(
    file: LibraryImport,
    model: PlacementModel,
    parts: ImportedParts,
    set: PartBundle,
    naming: ImportNaming,
  ): ResolvedListing {
    const originalSha = naming.knownSha256 ?? file.sha256;
    const original = this.slots.find((slot) => slot.view.fileSha256 === originalSha)?.view;
    if (original !== undefined) {
      return {
        label: original.label,
        shortLabel: original.shortLabel ?? null,
        color: null,
        numbered: null,
        officialSet: true,
        listing: { kind: "copy", item: original.id },
        ...(original.theme === undefined ? {} : { theme: original.theme }),
      };
    }
    const titles = new Map(set.parts.map((part) => [part.id, part.title]));
    const facts = importListing({
      text: STUDIO_FILE.test(file.name) ? null : ldrawFileText(file.bytes),
      partIds: parts.partIds,
      instanceCount: parts.fileInstanceCount,
      ldrawColor: model.ldrawColor,
      titleOf: (partId) => titles.get(partId),
      colorOf: (code) => this.bundleColors.find((color) => color.code === code),
    });
    const asFile = (label: string): ResolvedListing => ({
      label,
      shortLabel: null,
      color: null,
      numbered: numberedImport(label, file.number, importAuthor(model.sections)),
      officialSet: naming.officialSet,
      ...(naming.theme === undefined ? {} : { theme: naming.theme }),
    });
    switch (facts.kind) {
      case "file":
        return asFile(naming.label);
      case "part":
        if (this.slots.some((slot) => slot.id === facts.item)) {
          return {
            ...asFile(naming.label),
            palettePart: { item: facts.item, color: facts.color.code },
          };
        }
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
    model: FileColoredModel,
    credit: ModelCredit,
  ): Placeable {
    const palette = this.requirePalette();
    const placeable = drawnModel(
      this.roads,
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
    return withFileColorCodes(placeable, model);
  }

  private checkStuds(
    pending: Placeable,
    model: FileColoredModel,
    result: Omit<ImportResult, "shape">,
  ): CheckedStuds {
    const reports = {
      report: result.report,
      studio: result.studio ?? null,
      instanceReference: result.instanceReference,
    };
    this.importPartsById.set(pending.id, importPartCredits(result.report));
    this.importGapsById.set(pending.id, importGaps(result.report));
    this.lsynthById.set(pending.id, result.lsynth);
    this.unresolvedById.set(pending.id, unresolvedInstances(result.report));
    const { bake } = result;
    if (!bake) {
      return { ...reports, kind: "failed", failure: result.report.bakeIssue ?? OFF_GRID };
    }
    const refId = this.placeablesByRefId.indexOf(pending);
    const { credit } = pending;
    if (refId < 0 || credit === null) {
      throw new Error(`${pending.label} left the catalog before its studs were checked`);
    }
    const unseatable = bake.cells?.unseatable;
    const covered = withGlyph(
      {
        ...model,
        studCover: bake.studCover,
        cells: model.cells && unseatable ? { ...model.cells, unseatable } : model.cells,
      },
      bake,
    );
    const checked = this.importedPlaceable(pending.id, pending.label, covered, credit);
    this.importedTracks.set(checked, result.track);
    this.placeablesByRefId[refId] = checked;
    this.bakes.set(checked.id, withGlyph({ ...model, cells: covered.cells }, bake));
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

  async refusedConnectorRead(placeable: Placeable): Promise<string | null> {
    const own = this.importRecords.get(placeable.id);
    const parts = this.parts();
    const { partIndex: partIndices, count } = placeable.partTransforms;
    const used = new Set<number>();
    for (let i = 0; i < count; i++) used.add(partIndices[i] ?? 0);
    for (const partIndex of used) {
      const part = parts[partIndex];
      if (!part || this.broughtRecords.has(part.id)) continue;
      const record = own?.get(part.id);
      if (record?.kind === "record") continue;
      if (record && record.reason !== NOT_IN_IMPORT_RECORDS) return record.reason;
      const loaded = await this.loader.readPartConnectors(this.lod, part.id);
      if (loaded.kind === "refused") return loaded.reason;
    }
    return null;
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

  standingModel(placeable: Placeable): PlayModel | null {
    return this.standingModels.get(placeable.id) ?? null;
  }

  savedTrainModel(placeable: Placeable): PlayModel | null {
    return this.savedTrainModels.get(placeable.id)?.model ?? this.playModel(placeable);
  }

  savedTrainIssue(placeable: Placeable): string | null {
    const saved = this.savedTrainModels.get(placeable.id);
    return saved === undefined ? this.vehicleIssue(placeable) : saved.issue;
  }

  placeableSize(placeable: Placeable): ItemSize {
    const known = this.sizes.get(placeable);
    if (known !== undefined) return known;
    const palette = this.palette;
    const cells =
      this.bakes.get(placeable.id)?.cells ??
      palette?.parts[palette.indexOf(placeable.group)]?.cells ??
      null;
    const size = fieldSize(cells?.fieldStuds ?? null, placeable);
    this.sizes.set(placeable, size);
    return size;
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
    return this.notDrawnSections.get(placeable) ?? NONE_KNOWN;
  }

  lsynth(placeable: Placeable): ReadonlyArray<LsynthElementLine> {
    return this.lsynthById.get(placeable.id) ?? NONE_KNOWN;
  }

  unresolved(placeable: Placeable): number {
    return this.unresolvedById.get(placeable.id) ?? 0;
  }

  importGaps(placeable: Placeable): ReadonlyArray<ImportGap> {
    return this.importGapsById.get(placeable.id) ?? NONE_KNOWN;
  }

  shortName(placeable: Placeable): string {
    return (
      this.shortNamesById.get(placeable.id) ?? this.modelNames.get(placeable) ?? placeable.label
    );
  }

  importParts(placeable: Placeable): ImportPartCredits | null {
    return this.importPartsById.get(placeable.id) ?? null;
  }

  baked(
    placeable: Placeable,
  ): Pick<PartModel, "lattice" | "cells" | "glyph" | "offGridInstances"> | null {
    return this.bakes.get(placeable.id) ?? null;
  }

  private keepOriginFrame(sha256: string, frame: OriginFrame | null): void {
    if (frame?.wrapper === true) this.variantOffsets.set(importRef(sha256), [...frame.offset]);
  }

  piece(whole: Placeable, spec: PieceSpec): Promise<PieceOutcome> {
    const ref = this.pieceRefOf(whole, spec);
    if (typeof ref !== "string") return Promise.resolve(ref);
    const copyOf = fileOfWhole(whole.id)?.copyOf ?? null;
    return this.cutOnce(whole, spec, ref, { copyOf, frame: whole.frameShift });
  }

  async wholeFile(ref: string, color: number): Promise<Placeable | string> {
    const sha256 = importedSha256(ref);
    const target = sha256 === null ? null : this.resolveRef(importRef(sha256), color);
    if (sha256 === null || !target) return `${ref}'s file isn't open in this world`;
    const file = await this.load(target.refId);
    const copyOf = pieceOfRef(ref)?.copyOf ?? null;
    if (copyOf === null) return file;
    const cut = { copyOf, frame: null };
    const copy = await this.cutOnce(file, WHOLE_FILE, setCopyRef(sha256, copyOf), cut);
    switch (copy.kind) {
      case "piece":
        return copy.placeable;
      case "refused":
        return copy.reason;
      case "empty":
        return `${file.label} draws nothing`;
      default: {
        const unhandled: never = copy;
        throw new Error(`unhandled piece outcome ${String(unhandled)}`);
      }
    }
  }

  private cutOnce(
    whole: Placeable,
    spec: PieceSpec,
    ref: string,
    cut: PieceCut,
  ): Promise<PieceOutcome> {
    const known = this.resolveRef(ref, whole.worldColor);
    const placed = known && this.placeablesByRefId[known.refId];
    if (known && placed) {
      return Promise.resolve({ kind: "piece", refId: known.refId, placeable: placed });
    }
    const pending = this.pieces.get(ref);
    if (pending) return pending;
    const loading = this.settledLayout(() => this.loadPiece(whole, spec, ref, cut)).catch(
      (error: unknown): PieceOutcome => ({
        kind: "refused",
        reason: errorText(error),
      }),
    );
    this.pieces.set(ref, loading);
    void loading.then((outcome) => {
      if (outcome.kind === "refused") this.pieces.delete(ref);
    });
    return loading;
  }

  async ensurePieces(
    placed: Iterable<{ readonly ref: string; readonly color: number }>,
  ): Promise<void> {
    const wanted = new Map<
      string,
      { readonly ref: string; readonly piece: PieceOfFile; readonly color: number }
    >();
    for (const { ref, color } of placed) {
      const piece = pieceOfRef(ref);
      if (piece !== null) wanted.set(`${ref} ${color}`, { ref, piece, color });
    }
    await Promise.all(
      [...wanted.values()].map(async ({ ref, piece, color }) => {
        const whole = await this.wholeFile(ref, color);
        if (typeof whole === "string") return;
        await this.piece(whole, piece);
      }),
    );
  }

  modelSource(placeable: Placeable): ModelSource | null {
    return this.modelSources.get(placeable.id) ?? null;
  }

  importedFile(placeable: Placeable): ImportedFile | null {
    const sha256 = importedSha256(placeable.id);
    return sha256 === null ? null : (this.importSources.get(sha256) ?? null);
  }

  private readonly importedPaletteParts = new Map<
    string,
    { readonly item: string; readonly color: number }
  >();

  importedPalettePart(
    placeable: Placeable,
  ): { readonly item: string; readonly color: number } | null {
    return this.importedPaletteParts.get(placeable.id) ?? null;
  }

  private partPaths: ReadonlyMap<string, string> = new Map();

  private libraryPath(partId: string): string {
    if (isCustomPartId(partId)) {
      const path = partId.slice(CUSTOM_PART_NAMESPACE.length);
      return path.slice(path.indexOf("/") + 1);
    }
    const known = this.partPaths.get(partId);
    if (known !== undefined) return known;
    const stem = partId.startsWith(LDRAW_ID_PREFIX) ? partId.slice(LDRAW_ID_PREFIX.length) : "";
    if (stem === "") throw new Error(`${partId} has no LDraw file name`);
    return partId;
  }

  async ldrawCatalog(): Promise<LdrawCatalog> {
    const manifest = await this.loader.loadManifest(this.lod);
    const paths = new Map(manifest.parts.map((part) => [part.id, part.path]));
    for (const part of manifest.catalogParts) paths.set(part.id, part.path);
    this.partPaths = paths;
    const thirdParty = new Set(
      manifest.parts.filter((part) => part.thirdParty !== undefined).map((part) => part.id),
    );
    return {
      partPath: (partId) => this.libraryPath(partId),
      isCustom: isCustomPartId,
      isThirdParty: (partId) => thirdParty.has(partId),
      modelFile: (refId) => this.ldrawModelFile(refId),
    };
  }

  writeLayout(layout: LayoutFileInput): Promise<string> {
    return this.importer.writeLayout(layout);
  }

  private async ldrawModelFile(refId: number): Promise<LdrawModelFile> {
    const slot = this.slots[refId];
    const placeable = this.placeablesByRefId[refId];
    if (!slot || !placeable) throw new Error(`placement ref id ${refId} isn't loaded`);
    if (slot.model === null && importedSha256(slot.group) === null) {
      return {
        kind: "part",
        path: this.libraryPath(slot.group),
      };
    }
    const piece = pieceOfRef(slot.group);
    const sha256 = importedSha256(slot.group);
    if (sha256 !== null) {
      const file = this.importSources.get(sha256);
      if (!file) throw new Error(`${placeable.label}'s file isn't open in this world`);
      const frame = await this.frameSource(file, piece?.copyOf ?? null);
      const text = [
        frame.text,
        ...frame.customFiles.flatMap((custom) => [`0 FILE ${custom.name}`, custom.text]),
      ].join("\n");
      const name = file.name.replace(STUDIO_FILE, ".ldr");
      const whole =
        piece === null || (piece.keep === WHOLE_FILE_PIECE && piece.without.length === 0);
      return whole
        ? { kind: "original", key: `file:${slot.group}`, name, text }
        : {
            kind: "drawn",
            key: `piece:${slot.group}`,
            name: `${placeable.label}.ldr`,
            notes: [`Taken from ${name}.`],
            source: text,
          };
    }
    const credit = placeable.credit;
    const notes = (credit?.sections ?? [])
      .slice(0, 1)
      .map(
        (section) =>
          `${section.name}: ${section.title} by ${section.author || "an unnamed author"}, ${section.license ?? "no licence stated"}`,
      );
    return {
      kind: "drawn",
      key: `bundle:${slot.group}`,
      name: `${credit?.name ?? placeable.label}.ldr`,
      notes: [
        "Modified from LDraw: the parts of this model as Brick Railroad places them.",
        ...notes,
      ],
      source: null,
    };
  }

  private pieceRefOf(whole: Placeable, spec: PieceSpec): string | PieceOutcome {
    const file = fileOfWhole(whole.id);
    if (file === null) {
      return { kind: "refused", reason: `${whole.label} isn't a file imported into this world` };
    }
    const instances = pieceInstances(this.assembly(whole), spec);
    if (instances === null) return { kind: "refused", reason: `${whole.label} has no such piece` };
    return instances.length === 0 ? { kind: "empty" } : pieceRef(file.sha256, spec, file.copyOf);
  }

  private async bakedImport(result: ImportResult): Promise<BakedImport | { reason: string }> {
    const { bake } = result;
    if (!bake || bake.lattice === null || bake.cells === null) {
      const refusal =
        result.report.bakeIssue ?? latticeRefusal(bake) ?? noLatticeReason(result.report);
      return { reason: reasonText(refusal) };
    }
    const placed = { ...result, sections: result.report.sections, bake };
    const model = inFileColors(
      withGlyph({ ...placedModel(placed), studCover: bake.studCover }, bake),
      fileColorCodes(result.fileColors, this.colors()),
    );
    const set = await this.loader.loadPartSet(this.lod, result.partIds, result.compiled);
    for (const { partId, source: from } of result.compiled) this.compiledSources.set(partId, from);
    return { bake, model, set };
  }

  private async importUndrawnParts(
    record: ModelRecord,
    source: string,
    undrawn: UndrawnParts,
  ): Promise<UndrawnSet> {
    const { entry } = record;
    const bytes = new TextEncoder().encode(source);
    if ((await contentSha256(bytes)) !== entry.sha256) {
      throw new Error(`${entry.name}'s carried file isn't the file its SHA-256 pins`);
    }
    const text = undrawnPartsText(undrawn, source);
    const compiler = (await this.importer.compilerIdentity?.().catch(() => null)) ?? null;
    const key =
      compiler === null
        ? null
        : await undrawnCacheKey(compiler, this.bundleVersion, this.lod, text);
    const cached = key === null ? null : await cachedUndrawnParts(this.assets, key);
    if (this.disposed) throw new ImportCancelled();
    const parts =
      cached !== null && undrawnIds(undrawn, cached) !== null
        ? cached
        : compiledUndrawnParts(await this.importer.importText(UNDRAWN_MAIN, text, this.lod));
    const ids = undrawnIds(undrawn, parts);
    if (ids === null) {
      throw new Error(`${entry.name}'s parts left out of its bundle can't be drawn`);
    }
    if (key !== null && parts !== cached) keepUndrawnParts(this.assets, key, parts);
    if (this.disposed) throw new ImportCancelled();
    const compiled = parts.compiled.filter((part) => ids.includes(part.partId));
    const set = await this.loader.loadPartSet(this.lod, ids, compiled);
    for (const { partId, source: from } of compiled) this.compiledSources.set(partId, from);
    const offset = record.parts.length;
    const model = mergedUndrawnModel(record.model, {
      ...undrawn,
      part: Uint16Array.from(undrawn.part, (part) => part + offset),
    });
    const name = pinnedSource(entry)?.file ?? `${entry.name}.mpd`;
    return {
      record: { ...record, model },
      compiled: set.parts,
      file: { name, sha256: entry.sha256, bytes, number: PLAIN_NUMBER },
      parts,
      frame: this.wholeRestFrame(record, undrawn),
    };
  }

  private undrawnSetPlaceable({ record, compiled, file, parts, frame }: UndrawnSet): Placeable {
    this.keepImportedRecords(file, parts, parts.refusedConnectorRecords);
    const placeable = this.modelPlaceableFrom(record, compiled, frame);
    const pinned = pinnedSource(record.entry) ?? {
      model: record.entry.name,
      file: record.entry.file.split("/").at(-1) ?? record.entry.file,
      url: record.entry.source,
      sha256: record.entry.sha256,
    };
    this.modelSources.set(placeable.id, { ...pinned, bytes: file.bytes });
    this.importPartsById.set(placeable.id, parts.credits);
    return placeable;
  }

  private async loadPiece(
    whole: Placeable,
    spec: PieceSpec,
    ref: string,
    cut: PieceCut,
  ): Promise<PieceOutcome> {
    const sha256 = importedSha256(whole.id) ?? "";
    const source = this.importSources.get(sha256);
    if (!source) {
      return { kind: "refused", reason: `${whole.label}'s file isn't open in this world` };
    }
    const assembly = this.assembly(whole);
    const instances = pieceInstances(assembly, spec) ?? [];
    const recorded =
      cut.copyOf === null ? null : await this.recordedCorrections(cut.copyOf, sha256);
    const bytes =
      recorded === null
        ? source.bytes.slice()
        : new TextEncoder().encode(correctedCopyText(ldrawFileText(source.bytes), recorded));
    const result = await this.importer.importPiece(
      source.name,
      bytes,
      { instances, drawn: whole.parts.count, seat: spec.seat ?? "set" },
      this.lod,
      recorded?.identification,
    );
    const baked = await this.bakedImport(result);
    if ("reason" in baked) return { kind: "refused", reason: baked.reason };
    const { bake, model, set } = baked;
    const palette = this.requirePalette();
    const before = palette.parts.length;
    this.installColors();
    const remapped = palette.remap(model, recoloredParts(set.parts, model));
    for (let index = before; index < palette.parts.length; index++) this.meshes?.provide(index);
    const { label, name } = this.pieceLabels(whole, spec.keep);
    const credit = whole.credit ?? {
      name: source.name,
      source: `${IMPORTED_SOURCE} ${source.name}`,
      sections: model.sections,
    };
    const placeable = withFileColorCodes(
      drawnModel(
        this.roads,
        ref,
        label,
        label,
        remapped,
        credit,
        palette.parts,
        this.colors(),
        null,
        NO_VARIANT_OFFSET,
        spec.seat === "own" ? null : cut.frame,
      ),
      model,
    );
    const wholeModel =
      this.playModels.get(whole.id) ??
      this.standingModels.get(whole.id) ??
      this.savedTrainModels.get(whole.id)?.model;
    const catalogWarning = wholeModel?.catalogWarning;
    const identity = {
      name: source.name,
      label,
      sha256,
      catalog: wholeModel?.catalog === true,
      ...(catalogWarning !== undefined ? { catalogWarning } : {}),
    };
    const rolling = playModel(identity, model, set, palette, this.colors(), this.studBoxes);
    if (model.vehicles.length > 0) this.playModels.set(placeable.id, rolling);
    else if (bake.vehicleIssue != null || model.vehicleIssue !== undefined)
      this.standingModels.set(placeable.id, rolling);
    if (bake.savedVehicles !== undefined) {
      this.savedTrainModels.set(placeable.id, {
        model: playModel(
          identity,
          { ...model, vehicles: bake.savedVehicles },
          set,
          palette,
          this.colors(),
          this.studBoxes,
        ),
        issue: bake.savedVehicleIssue ?? null,
      });
    }
    this.noteVehicleIssue(placeable, bake);
    this.installMerged(palette);
    this.bakes.set(placeable.id, remapped);
    this.importedTracks.set(placeable, result.track);
    this.learnedPierCourses = learnedPiers(this.learnedPierCourses, result.pierCourses);
    this.importPartsById.set(placeable.id, importPartCredits(result.report));
    if (spec.keep === WHOLE_FILE_PIECE) {
      this.importGapsById.set(placeable.id, importGaps(result.report));
    }
    this.lsynthById.set(placeable.id, result.lsynth);
    const refId = this.placeablesByRefId.length;
    this.placeablesByRefId.push(placeable);
    const pieceSlot = placeableSlot(
      placeable,
      this.placeableSize(placeable),
      this.bundleColors,
      new Map(),
      undefined,
    );
    this.slots.push({
      ...pieceSlot,
      view: this.listedPiece(pieceSlot.view, sha256, spec, name),
      worldColor: whole.worldColor,
    });
    return { kind: "piece", refId, placeable };
  }

  private listedPiece(
    view: CatalogItemView,
    sha256: string,
    spec: PieceSpec,
    name: string | null,
  ): CatalogItemView {
    if (name === null || spec.seat !== "own" || spec.without.length > 0) return view;
    const set = this.slots.find(
      ({ view: listed }) =>
        listed.assemblies?.sha256 === sha256 &&
        listed.assemblies.listed.some((assembly) => assembly.name === name),
    )?.view;
    if (set === undefined) return view;
    const title = assemblyTitle(name);
    return {
      ...view,
      label: assemblyFromSetLabel(title, set.label),
      shortLabel: title,
      shelf: null,
      listing: { kind: "assembly", item: assemblyItemId(set.id, name) },
    };
  }

  assembly(placeable: Placeable): ModelAssembly {
    const known = this.assemblies.get(placeable);
    if (known) return known;
    const baked = this.bakes.get(placeable.id);
    const assembly =
      baked && baked.instanceCount === placeable.parts.count
        ? ModelAssembly.of({
            name: placeable.label,
            instanceCount: baked.instanceCount,
            submodels: baked.submodels,
            vehicles: baked.vehicles.map(vehicleAssembly),
          })
        : ModelAssembly.whole(placeable.label, placeable.parts.count);
    this.assemblies.set(placeable, assembly);
    return assembly;
  }

  requestMeshes(partIndices: Iterable<number>): void {
    this.meshes?.request(partIndices);
  }

  retryMeshes(): void {
    this.meshes?.retryRequested();
  }

  async startFarTier(): Promise<void> {
    const [studPrimitives, farFiles, { models }] = await Promise.all([
      this.loader.loadStudPrimitives(FAR_LOD),
      this.loader.loadPartFiles(FAR_LOD),
      this.loader.loadIndex(FAR_LOD),
    ]);
    this.backend.setFarStuds(studPrimitives);
    this.meshes?.useFarFiles(farFiles);
    this.farModelNames = new Set(models.flatMap((model) => (model.farMesh ? [model.name] : [])));
    this.farReady = true;
  }

  claimFarModel(placeable: Placeable, claimed: (claim: FarModelClaim) => void): void {
    if (this.meshes?.whenResumed(() => this.claimFarModel(placeable, claimed))) return;
    if (!this.farReady) return;
    const name = this.modelNames.get(placeable);
    if (name === undefined) return;
    if (this.farModelIndex.has(name)) {
      const claim = this.farModelClaims.get(name);
      const owner = this.farModelOwners.get(name);
      if (claim === undefined || owner === undefined || owner === placeable) return;
      this.farModelOwners.set(name, placeable);
      claimed(claim);
      return;
    }
    this.farModelOwners.set(name, placeable);
    const farModel = this.farModelIndex.size;
    this.farModelIndex.set(name, farModel);
    this.countFarModelMesh("wanted");
    if (!this.farModelNames.has(name)) {
      this.countFarModelMesh("absent");
      return;
    }
    const claim = { farModel, loaded: this.farModelLoaded(name, farModel) };
    this.farModelClaims.set(name, claim);
    claimed(claim);
  }

  private async farModelLoaded(name: string, farModel: number): Promise<boolean> {
    try {
      const mesh = await this.loader.loadFarModelMesh(name, "high");
      if (!mesh) {
        this.countFarModelMesh("absent");
        this.farModelClaims.delete(name);
        return false;
      }
      this.backend.setFarModelMesh(farModel, mesh);
      this.countFarModelMesh("loaded");
      return true;
    } catch (error) {
      this.countFarModelMesh("failed");
      this.farModelClaims.delete(name);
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
