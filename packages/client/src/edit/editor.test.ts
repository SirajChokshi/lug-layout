import {
  ASSET_FETCHER,
  BUNDLE_LODS,
  DEFAULT_BUNDLE_MANIFEST_FILE,
  PART_BUNDLE_LOADER,
  type BricklinkPartCandidates,
  type CatalogCrosswalk,
  type CompiledPartGlb,
  type FetchPriority,
  type IAssetFetcher,
  type ImportContext,
  type IPartBundleLoader,
  type ModelBundle,
  type ModelRecord,
  type PartAsset,
  type PartBundle,
  type PartFilter,
  type PartMesh,
  type PartShapeAsset,
  type PartShapeRecord,
  type StudPrimitiveAsset,
  type PackageAttribution,
  type ConnectorLoad,
  type PartConnectors,
} from "@brr/catalog";
import type {
  BundleIndex,
  BundleLod,
  BundleManifest,
  BundleModelEntry,
  CatalogPart,
  ElementExistenceFile,
  LibraryPartsFile,
  OmrSetsFile,
  RollingDiagnosticsFile,
} from "@brr/schema/bundle";
import {
  CAMERA_FOV_DEGREES,
  GHOST_PART_LIFTED,
  GHOST_PART_PLAIN,
  GHOST_PART_REFUSED,
  GHOST_PART_WARNED,
  SCENE_BACKEND,
  INSTANCE_MATRIX_FLOATS,
  SIDE_MARK_PIN,
  RAY_NDC_X,
  RAY_NDC_Y,
  type BackendInfo,
  type BufferMemory,
  type ChunkInstances,
  type ChunkTier,
  type EdgeMarker,
  type FarModelPlacement,
  type GhostGlyphs,
  type GhostSideMarks,
  type GhostVerdict,
  type GroundSettings,
  type ISceneBackend,
  type LookSettings,
  type NeededMeshListener,
  type PaletteLevel,
  type PartMeshUpdate,
  type PartPalette,
  type RebaseEvent,
  type TrackEndMarker,
} from "@brr/render";
import {
  CandidatePoses,
  MateReport,
  modelEnd,
  ProposalProgress,
  NOTHING_BESIDE,
  RoadNetwork,
  levelCrossings,
  type CrossingTrack,
  type RoadSurroundings,
  type LduRect,
  type RampPart,
  type RoadPlacement,
} from "@brr/domain";
import { isCustomPartId, LevelCrossingFacts } from "@brr/schema/bundle";
import { decode, decodedOrThrow, issueText } from "@brr/schema/decode";
import crossingJson from "../../../../docs/verified-facts/level-crossing.json" with { type: "json" };
import geometryFacts from "../../../../docs/verified-facts/geometry.json" with { type: "json" };
import {
  PLATE_LDU,
  SIXTEENTHS_PER_LDU,
  STUD_LDU,
  isRot90,
  pose16,
  rot90Cos,
  rot90Sin,
  zeta16,
  zeta16ToStuds,
  ZETA16_ZERO,
} from "@brr/math";
import { Container } from "inversify";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { CHUNK_LDU, ZETA16_ORDER, lduFromMm } from "@brr/math";
import type { Decoded } from "@brr/schema/decode";
import type { PlanArchive } from "@brr/schema/plan";
import {
  BASE_LAYER_ID,
  CREDITS_FILE,
  noteShardEntry,
  noteShards,
  shardEntry,
  shardName,
  worldArchiveFiles,
  worldHeader,
  worldManifest,
  type ConsistRecordV1,
  type LayerRecordV2,
  type NoteRecordV2,
  type NoteShardV2,
  type TrackRecordV2,
  type WorldArchive,
  type WorldHeader,
  type WorldIndexEntry,
  type WorldManifestV2,
  type WorldShardV2,
} from "@brr/schema/world";
import { STARTER_SHELF_FILE, starterFilePath } from "@brr/schema/starters";
import {
  WORLD_LOCKS,
  WORLD_SAVES,
  INDEXED_DB,
  WORLD_REPOSITORY,
  type IWorldLocks,
  type IWorldRepository,
  type LibraryImport,
  type StoredImport,
  type WorldLease,
  type StoredWorld,
  type WorldChange,
} from "@brr/storage";
import { readZip } from "@brr/storage/zip";
import { eventDraft } from "../event/event-details.ts";
import { WHOLE_PLAN_SELECTION, type ISheetSets } from "../sheets/sheet-sets.ts";
import { MAIN_PLAN_LAYERS } from "../sheets/sheet-sets.ts";
import { ROOM_AREA } from "../sheets/sheet-areas.ts";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FOOTPRINT_FLOATS, FRAME_MARGIN } from "../camera/editor-camera.ts";
import { mainThreadModules } from "../client.module.ts";
import {
  commandEnabled,
  commandForKey,
  pickPlacement,
  runEditorAction,
  type CommandId,
} from "../commands/editor-commands.ts";
import { toolHints } from "../commands/tool-hints.ts";
import { HOTBAR_SLOTS } from "../commands/hotbar.ts";
import { modelImportText, modelImportWarns, replaceOfferText } from "./notices.ts";
import { DEFAULT_NOTE_STYLE } from "../notes/note-edit-session.ts";
import type {
  FetchFunction,
  ImportResult,
  LayoutPart,
  PlacedImport,
  PlacementListener,
  RollingDiagnosticsRows,
  StudioSource,
} from "@brr/import";
import type { IModelImporter } from "../import/worker-model-importer.ts";
import {
  ANNOTATION_SERVICE,
  BOM_SERVICE,
  EVENT_DETAILS,
  CONNECTION_SOLVER,
  NOTE_EDIT_SESSION,
  CONNECTOR_TABLES,
  EDITOR,
  ENGINE_MODULE_SOURCES,
  EDITOR_CAMERA,
  HOTBAR,
  INPUT_CONTROLLER,
  MODEL_IMPORTER,
  NOTICES,
  PLACEABLE_CATALOG,
  TRACK_WORLD,
  PLACEMENT_SEARCH,
  LAYER_SERVICE,
  PLAN_SERVICE,
  PLAN_SHEET_SERVICE,
  SHEET_SETS,
  RAIL_YARD,
  RUNNING_GEAR,
  RUNNING_GEAR_OVERRIDES,
  SHOWCASE,
  SIM_CLIENT,
  SMART_TRACK_STORE,
  SNAP_SHAPES,
  SPARSE_CONNECTOR_FINDER,
  STARTER_FILES,
  STARTER_WORLDS,
  SWITCH_ROUTES,
  TABLE_GROUND,
  TRACK_BRUSH_STORE,
  TRAIN_PLAY,
  WORLD_SESSION,
} from "../tokens.ts";
import type { GroundView, ITableGround } from "../ground/table-ground.ts";
import { LAYOUT_FOCUS, type KeyFocus } from "../input/key-focus.ts";
import type { IInputController, InputShell, PointerInput } from "../input/input-controller.ts";
import type { IStarterFiles } from "../starters/starter-files.ts";
import type { IStarterWorlds } from "../starters/starter-worlds.ts";
import { MemoryOverrideStore } from "../running-gear/memory-override-store.test-support.ts";
import type { IRunningGear } from "../running-gear/running-gear-editor.ts";
import {
  InThreadModelImporter,
  pinnedMirror,
  pinnedOmrModel,
  servedConnectors,
  wholeLibraryImporter,
} from "../import/in-thread-importer.test-support.ts";
import { InThreadSim } from "../sim/in-thread-sim.test-support.ts";
import { LAYOUT_PROTOCOL, TRACK_SEGMENT, WRITE_ADD, type PlanDelta } from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import type { BomScope } from "../bom/bom-service.ts";
import type { ShoppingGroup } from "../bom/shopping-list.ts";
import type { IConnectorTables, PlaceableConnectorTables } from "../connect/connector-tables.ts";
import { loadCatalogItem } from "../catalog/catalog-item.test-support.ts";
import { chainedPoses, instancesAt } from "../connect/track-instances.test-support.ts";
import { BOX_FLOATS } from "./local-box.ts";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import type { EditorSnapshot, IEditor } from "./editor.ts";
import { ANY_SELECTION, type SelectionFilter } from "./selection-filter.ts";
import { TRACK_PIECE_PREFIX, blueprintId, trackToolId } from "./track-edit-session.ts";
import type { ITrackBrushStore } from "./track-brush-store.ts";
import type { IAnnotationService } from "../notes/annotation-service.ts";
import { DEFAULT_TABLE_HEIGHT_MM, type IPlanService } from "../plan/plan-service.ts";
import type { SheetDownload } from "../plan/plan-sheet-service.ts";
import type { SheetFile } from "../sheets/sheet-document.ts";
import {
  UNCHECKED_PLAN_RULES,
  blockingIssueCount,
  blocksBuilding,
  buildableAsPlanned,
} from "../plan/plan-verdict.ts";
import { realSetsText } from "../plan/real-elements-text.ts";
import { fixtureBundleLoader } from "./fixture-model.test-support.ts";
import { onePixelGlyph } from "./plan-scene.test-support.ts";
import type { TrackEndView, TrackRouteView } from "./track-drawing.ts";
import type { ExtensionTurn } from "./track-extension.ts";
import { meshesSettled } from "./mesh-progress.ts";
import { posedBox } from "./placed-chunks.ts";
import { chosen, settledChoice } from "./editor-choice.test-support.ts";
import {
  TYPED_ARRAYS,
  constructedDuring,
  typedArraysConstructedDuring,
} from "../connect/typed-arrays.test-support.ts";
import { mateCounts } from "./placement-hover-view.ts";
import { lineText, placementFeedback } from "./placement-feedback.ts";
import type { PlacementHover, PlacementMode } from "./placement-hover.ts";
import { placementModeSwitchEnabled } from "./placement-mode.ts";
import type { PlaySnapshot } from "../play/train-play.ts";
import { ViewCamera } from "../camera/view-camera.ts";
import { MemoryKits } from "./memory-kits.test-support.ts";
import type { ISmartTrackStore } from "./smart-track-store.ts";

const TRACK_SYSTEM = "ldraw:74746";
const MAPPING_WARNINGS: ReadonlySet<string> = new Set(["bomMapping", "realElementsUnverifiable"]);
const TRACK_ITEM_ID = trackToolId(TRACK_SYSTEM);

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const PLACEABLE_SET = "7936-1";
const PLAIN_MODULE_MODEL = "terrain-module";
const USER_FILE_MODELS: ReadonlyArray<string> = [PLAIN_MODULE_MODEL];

function sheetRefusals(outcome: SheetDownload): ReadonlyArray<string> {
  return outcome.ok ? [] : outcome.refused;
}

function written(outcome: SheetDownload): SheetFile {
  if (!outcome.ok) throw new Error(outcome.refused.join("\n"));
  return outcome.file;
}

function isUserFileModel(name: string): boolean {
  return USER_FILE_MODELS.includes(name);
}
const OPEN_TABLE_X = 2_560;
const RAY_HEIGHT_LDU = 10_000;
const NO_LATTICE_REASON = "off the stud grid";
const NDC_SPAN_LDU = 4_000;
const STUD = 20;
const STUDLESS_SET = "10016-1";
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const BASEPLATE = "ldraw:3811@2";
const USER_BRICK = "brick-2x4";
const HELD_BRICK = `omr:${USER_BRICK}`;
const DUAL_CARRIAGEWAY = "ldraw:30225b@72";

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

class CatalogWithoutColor extends BundleDirectoryFetcher {
  constructor(
    private readonly shapeFile: string,
    private readonly ldraw: number,
  ) {
    super();
  }

  override async text(path: string): Promise<string> {
    const text = await super.text(path);
    if (!path.endsWith(`/${this.shapeFile}`)) return text;
    const shape: { producedColors: { colors: ReadonlyArray<{ ldraw: number }> } } =
      JSON.parse(text);
    return JSON.stringify({
      ...shape,
      producedColors: {
        ...shape.producedColors,
        colors: shape.producedColors.colors.filter((color) => color.ldraw !== this.ldraw),
      },
    });
  }
}

class PublishedBeforeTrackBrushes extends BundleDirectoryFetcher {
  override async text(path: string): Promise<string> {
    const text = await super.text(path);
    if (!path.endsWith(`/${DEFAULT_BUNDLE_MANIFEST_FILE}`)) return text;
    const manifest: Record<string, unknown> = JSON.parse(text);
    return JSON.stringify(
      Object.fromEntries(Object.entries(manifest).filter(([key]) => key !== "trackBrushes")),
    );
  }
}

class InFlightFetcher implements IAssetFetcher {
  inFlight = 0;
  maxInFlight = 0;
  requests = 0;
  readonly paths: string[] = [];

  constructor(
    private readonly files: IAssetFetcher,
    private readonly failing: (path: string) => boolean = () => false,
  ) {}

  private async track<T>(path: string, read: () => Promise<T>): Promise<T> {
    this.requests++;
    this.paths.push(path);
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      await new Promise((resolve) => setTimeout(resolve, 1));
      if (this.failing(path)) throw new TypeError("Failed to fetch");
      return await read();
    } finally {
      this.inFlight--;
    }
  }

  bytes(path: string): Promise<ArrayBuffer> {
    return this.track(path, () => this.files.bytes(path));
  }

  text(path: string): Promise<string> {
    return this.track(path, () => this.files.text(path));
  }
}

function importedByUser(entry: BundleModelEntry): BundleModelEntry {
  return { ...entry, origin: "omr" };
}

class ModelSubsetLoader implements IPartBundleLoader {
  constructor(
    private readonly loader: IPartBundleLoader,
    private readonly models: ReadonlyArray<string>,
    private readonly userModels: ReadonlyArray<string> = [],
    private readonly userLoader: IPartBundleLoader | null = null,
  ) {}

  loadManifestFile(): Promise<string> {
    return this.loader.loadManifestFile();
  }

  async loadIndex(lod: BundleLod): Promise<BundleIndex> {
    const index = await this.loader.loadIndex(lod);
    const imported = this.userLoader
      ? (await this.userLoader.loadIndex(lod)).models
          .filter((m) => this.userModels.includes(m.name))
          .map(importedByUser)
      : [];
    return {
      ...index,
      models: [...index.models.filter((m) => this.models.includes(m.name)), ...imported],
    };
  }

  loadStudPrimitives(lod: BundleLod): Promise<ReadonlyArray<StudPrimitiveAsset>> {
    return this.loader.loadStudPrimitives(lod);
  }

  loadPartShape(lod: BundleLod, part: CatalogPart): Promise<PartShapeRecord> {
    return this.loader.loadPartShape(lod, part);
  }

  async loadModelRecord(lod: BundleLod, name: string): Promise<ModelRecord> {
    if (!this.userLoader || !this.userModels.includes(name)) {
      return this.loader.loadModelRecord(lod, name);
    }
    const record = await this.userLoader.loadModelRecord(lod, name);
    return { ...record, entry: importedByUser(record.entry) };
  }

  loadPartMesh(lod: BundleLod, file: string, priority: FetchPriority): Promise<PartMesh> {
    return this.loader.loadPartMesh(lod, file, priority);
  }

  setPartMeshPriority(lod: BundleLod, file: string, priority: FetchPriority): void {
    this.loader.setPartMeshPriority(lod, file, priority);
  }

  loadFarModelMesh(name: string, priority: FetchPriority): Promise<PartMesh | null> {
    return this.loader.loadFarModelMesh(name, priority);
  }

  loadPartFiles(lod: BundleLod): Promise<ReadonlyMap<string, string>> {
    return this.loader.loadPartFiles(lod);
  }

  loadManifest(lod: BundleLod): Promise<BundleManifest> {
    return this.loader.loadManifest(lod);
  }

  async load(lod: BundleLod, include: PartFilter): Promise<PartBundle> {
    const bundle = await this.loader.load(lod, include);
    return { ...bundle, models: bundle.models.filter((m) => this.models.includes(m.name)) };
  }

  loadModel(lod: BundleLod, name: string): Promise<ModelBundle> {
    return this.loader.loadModel(lod, name);
  }

  importContext(lod: BundleLod): Promise<ImportContext> {
    return this.loader.importContext(lod);
  }

  loadPartConnectors(lod: BundleLod, partId: string): Promise<PartConnectors | null> {
    return this.loader.loadPartConnectors(lod, partId);
  }

  readPartConnectors(lod: BundleLod, partId: string): Promise<ConnectorLoad> {
    return this.loader.readPartConnectors(lod, partId);
  }

  prefetchPartConnectors(lod: BundleLod): Promise<void> {
    return this.loader.prefetchPartConnectors(lod);
  }

  loadConnectivityAttribution(lod: BundleLod): Promise<PackageAttribution> {
    return this.loader.loadConnectivityAttribution(lod);
  }

  loadSectionVocabularyAttribution(lod: BundleLod): Promise<PackageAttribution | null> {
    return this.loader.loadSectionVocabularyAttribution(lod);
  }

  loadPartSet(
    lod: BundleLod,
    partIds: ReadonlyArray<string>,
    compiled: ReadonlyArray<CompiledPartGlb>,
  ): Promise<PartBundle> {
    return this.loader.loadPartSet(lod, partIds, compiled);
  }

  loadCrosswalk(lod: BundleLod): Promise<CatalogCrosswalk> {
    return this.loader.loadCrosswalk(lod);
  }

  loadBricklinkParts(lod: BundleLod): Promise<BricklinkPartCandidates> {
    return this.loader.loadBricklinkParts(lod);
  }

  loadRollingDiagnostics(lod: BundleLod): Promise<RollingDiagnosticsFile | null> {
    return this.loader.loadRollingDiagnostics(lod);
  }

  loadLibraryParts(lod: BundleLod): Promise<LibraryPartsFile | null> {
    return this.loader.loadLibraryParts(lod);
  }

  loadOmrSets(lod: BundleLod): Promise<OmrSetsFile | null> {
    return this.loader.loadOmrSets(lod);
  }

  loadElementExistence(lod: BundleLod): Promise<ElementExistenceFile | null> {
    return this.loader.loadElementExistence(lod);
  }
}

interface AimedBackend {
  aim(x: number, z: number, slope?: number): void;
}

class HeadlessBackend implements ISceneBackend {
  async init(): Promise<BackendInfo> {
    return {
      requestedApi: "webgl2",
      activeApi: "webgl2",
      adapter: "none",
      backgroundSrgb: 0,
      shadows: false,
      look: NO_LOOK,
    };
  }
  readonly partIds: string[] = [];
  readonly chunks = new Map<number, ChunkInstances>();
  readonly chunksSet: number[] = [];
  readonly farModels = new Map<number, FarModelPlacement>();
  private readonly detailedMeshes: PartMesh[] = [];
  setPalette(palette: PartPalette): void {
    this.partIds.splice(0, this.partIds.length, ...palette.detailed.parts.map((part) => part.id));
    this.detailedMeshes.splice(
      0,
      this.detailedMeshes.length,
      ...palette.detailed.parts.map((part) => part.mesh),
    );
  }
  addParts(parts: ReadonlyArray<PartAsset>): void {
    this.partIds.push(...parts.map((part) => part.id));
    this.detailedMeshes.push(...parts.map((part) => part.mesh));
  }
  setPartMeshes(updates: ReadonlyArray<PartMeshUpdate>): void {
    for (const { index, level, part } of updates) {
      if (level === "detailed") this.detailedMeshes[index] = part.mesh;
    }
  }
  trianglesOf(partId: string): number {
    const mesh = this.detailedMeshes[this.partIds.indexOf(partId)];
    return mesh?.groups.reduce((sum, group) => sum + group.indices.length / 3, 0) ?? 0;
  }
  setFarStuds(): void {}
  setFarModelMesh(): void {}
  setColors(): void {}
  setChunk(key: number, chunk: ChunkInstances): void {
    this.chunks.set(key, chunk);
    this.chunksSet.push(key);
  }
  deleteChunk(key: number): void {
    this.chunks.delete(key);
  }
  setNeededMeshListener(): void {}
  ghostInstances = 0;
  ghostPlanSprite: number | null = null;
  ghostSides: GhostSideMarks | null = null;
  ghostColors: ReadonlyArray<number> = [];
  ghostMarks: ReadonlyArray<number> = [];
  ghostStudMarks: ReadonlyArray<number> = [];
  ghostStudColors: ReadonlyArray<number> = [];
  ghost: { readonly x: number; readonly z: number; readonly rot: number } | null = null;
  readonly ghostPose: number[] = [];
  setGhost(
    model: ChunkInstances | null,
    planSprite?: number | null,
    glyphs?: GhostGlyphs | null,
    sides?: GhostSideMarks | null,
  ): void {
    this.ghostInstances = model?.count ?? 0;
    this.ghostMarks = glyphs?.parts ? Array.from(glyphs.parts) : [];
    this.ghostStudMarks = glyphs?.studs ? Array.from(glyphs.studs) : [];
    this.ghostStudColors = model
      ? Array.from(model.studs.colorIndex.subarray(0, model.studs.count))
      : [];
    this.ghostPlanSprite = planSprite ?? null;
    this.ghostSides = sides ?? null;
    this.ghostColors = model ? Array.from(model.colorIndex.subarray(0, model.count)) : [];
    this.ghost = null;
  }
  placeGhost(x: number, yLdu: number, z: number, rot: number): void {
    this.ghost = { x, z, rot };
    this.ghostPose.splice(0, this.ghostPose.length, x, yLdu, z, rot);
  }
  selectionBoxes = 0;
  setSelectionBoxes(boxes: ReadonlyArray<unknown>): void {
    this.selectionBoxes = boxes.length;
  }
  verdict: GhostVerdict | null = null;
  setGhostVerdict(verdict: GhostVerdict | null): void {
    this.verdict = verdict;
  }
  setPlanOverlays(): void {}
  markers: ReadonlyArray<EdgeMarker> = [];
  setMarkers(markers: ReadonlyArray<EdgeMarker>): void {
    this.markers = markers;
  }
  trackEnds: ReadonlyArray<TrackEndMarker> = [];
  private heldTrackEnds: ReadonlyArray<TrackEndMarker> | null = null;
  setTrackEnds(markers: ReadonlyArray<TrackEndMarker>): void {
    if (markers === this.heldTrackEnds) return;
    this.heldTrackEnds = markers;
    this.trackEnds = markers.map((marker) => ({ ...marker }));
  }
  setShadows(): void {}
  ground: GroundSettings | null = null;
  setGround(ground: GroundSettings | null): void {
    this.ground = ground;
  }
  readonly vehicles = new Map<number, ReadonlyArray<number>>();
  readonly vehicleModels = new Map<number, ChunkInstances>();
  setVehicle(vehicle: number, model: ChunkInstances): void {
    this.vehicles.set(vehicle, []);
    this.vehicleModels.set(vehicle, model);
  }
  setVehiclePose(vehicle: number, x: number, y: number, z: number, yaw: number): void {
    this.vehicles.set(vehicle, [x, y, z, yaw]);
  }
  deleteVehicle(vehicle: number): void {
    this.vehicles.delete(vehicle);
    this.vehicleModels.delete(vehicle);
  }
  setIssueBoxes(): void {}
  setGuides(): void {}
  setNoteShapes(): void {}
  projectToNdc(x: number, _y: number, z: number, out: Float64Array, offset: number): void {
    out[offset] = (x - this.aimX) / this.viewHalfWidthLdu;
    out[offset + 1] = (this.aimZ + this.aimSlope * RAY_HEIGHT_LDU - z) / NDC_SPAN_LDU;
  }
  private aimX = 0;
  private aimZ = 0;
  private aimSlope = 0;
  viewHalfWidthLdu = NDC_SPAN_LDU;
  aim(x: number, z: number, slope = 0): void {
    this.aimX = x;
    this.aimZ = z;
    this.aimSlope = slope;
  }
  camera: ViewCamera | null = null;
  rayThroughNdc(ndc: Float64Array, out: Float64Array): void {
    const ndcX = ndc[RAY_NDC_X] ?? 0;
    const ndcY = ndc[RAY_NDC_Y] ?? 0;
    if (this.camera) {
      this.camera.rayThrough(ndcX, ndcY, out);
      return;
    }
    const back = this.aimSlope * RAY_HEIGHT_LDU;
    out[0] = this.aimX + ndcX * this.viewHalfWidthLdu;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = this.aimZ - ndcY * NDC_SPAN_LDU + back;
    out[3] = 0;
    out[4] = -1;
    out[5] = -this.aimSlope;
  }
  rayThrough(ndcX: number, ndcY: number, out: Float64Array): void {
    if (this.camera) {
      this.camera.rayThrough(ndcX, ndcY, out);
      return;
    }
    const back = this.aimSlope * RAY_HEIGHT_LDU;
    out[0] = this.aimX + ndcX * this.viewHalfWidthLdu;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = this.aimZ - ndcY * NDC_SPAN_LDU + back;
    out[3] = 0;
    out[4] = -1;
    out[5] = -this.aimSlope;
  }
  setView(): void {}
  resize(): void {}
  onRender: (() => void) | null = null;
  renderFrame(): void {
    this.onRender?.();
  }
  needsFrame(): boolean {
    return true;
  }
  async waitForGpu(): Promise<void> {}
  rebaseLog(): ReadonlyArray<RebaseEvent> {
    return [];
  }
  bufferMemory(): BufferMemory {
    return { vertexIndexBytes: 0, otherBytes: 0 };
  }
  forceTier(): void {}
  setFarModel(id: number, placement: FarModelPlacement | null): void {
    if (placement) this.farModels.set(id, placement);
    else this.farModels.delete(id);
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type FrameSlot = (callback: FrameRequestCallback) => void;

const frameSlotOfCallback = new WeakMap<FrameRequestCallback, FrameSlot>();

function layoutModuleSettled(editor: IEditor): Promise<void> {
  return new Promise((resolve) => {
    const settled = () => editor.snapshot().engine.layout.state !== "loading";
    if (settled()) {
      resolve();
      return;
    }
    const unsubscribe = editor.subscribe(() => {
      if (!settled()) return;
      unsubscribe();
      resolve();
    });
  });
}

async function startEditor(
  models: ReadonlyArray<string> | null = [PLACEABLE_SET, STUDLESS_SET],
  fetcher: IAssetFetcher = new BundleDirectoryFetcher(),
  userModels: ReadonlyArray<string> = [],
  rebind: (container: Container) => void = () => undefined,
) {
  const backend = new HeadlessBackend();
  let scheduled: FrameRequestCallback | null = null;
  const ownSlot: FrameSlot = (callback) => {
    scheduled = callback;
  };
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const slot = frameSlotOfCallback.get(callback) ?? ownSlot;
    frameSlotOfCallback.set(callback, slot);
    slot(callback);
    return 1;
  });
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(fetcher);
  const realLoader = container.get(PART_BUNDLE_LOADER);
  if (models !== null) {
    const userFiles = [...new Set([...userModels, ...models.filter(isUserFileModel)])];
    container
      .rebind(PART_BUNDLE_LOADER)
      .toConstantValue(
        new ModelSubsetLoader(
          realLoader,
          models,
          userFiles,
          userFiles.length > 0 ? fixtureBundleLoader() : null,
        ),
      );
  }
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const shippedEngine = { layout: { bytes: await engineModuleBytes("layout") }, compiler: null };
  container.rebind(ENGINE_MODULE_SOURCES).toConstantValue(shippedEngine);
  rebind(container);
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;

  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  if (container.get(ENGINE_MODULE_SOURCES) === shippedEngine) await layoutModuleSettled(editor);
  const frame = async (): Promise<void> => {
    const callback = scheduled;
    if (!callback) throw new Error("no frame is scheduled");
    scheduled = null;
    callback(performance.now());
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return {
    editor,
    backend,
    container,
    catalog: container.get(PLACEABLE_CATALOG),
    manifest: await realLoader.loadManifest("standard"),
    frame,
  };
}

function snapshotWhen(
  editor: IEditor,
  ready: (snapshot: EditorSnapshot) => boolean,
): Promise<EditorSnapshot> {
  return new Promise((resolve) => {
    const check = (): void => {
      const snapshot = editor.snapshot();
      if (!ready(snapshot)) return;
      unsubscribe();
      resolve(snapshot);
    };
    const unsubscribe = editor.subscribe(check);
    check();
  });
}

function farTierSettled(editor: IEditor): Promise<EditorSnapshot> {
  return snapshotWhen(editor, (snapshot) => snapshot.farTier !== "loading");
}

async function studPrimitivePaths(): Promise<ReadonlySet<string>> {
  const files = new BundleDirectoryFetcher();
  const paths = await Promise.all(
    BUNDLE_LODS.map(async (lod) => {
      const index: { studPrimitives: ReadonlyArray<{ file: string }> } = JSON.parse(
        await files.text(`${lod}/manifest.json`),
      );
      return index.studPrimitives.map((primitive) => `${lod}/${primitive.file}`);
    }),
  );
  return new Set(paths.flat());
}

async function partMeshes(paths: ReadonlyArray<string>, lod: BundleLod): Promise<string[]> {
  const studs = await studPrimitivePaths();
  return paths.filter(
    (path) => path.startsWith(`${lod}/`) && path.endsWith(".glb") && !studs.has(path),
  );
}

it("starts from the index and part shapes, fetching no model record and no part mesh, and at most 16 files at once", async () => {
  const fetcher = new InFlightFetcher(new BundleDirectoryFetcher());
  const { editor, manifest } = await startEditor(null, fetcher);

  expect(editor.snapshot().error).toBeNull();
  expect(editor.snapshot().status).toBe("ready");
  const settled = await farTierSettled(editor);
  expect(settled.farTier).toBe("ready");
  expect(settled.farTierError).toBeNull();
  expect(await partMeshes(fetcher.paths, "standard")).toEqual([]);
  expect(await partMeshes(fetcher.paths, "far")).toEqual([]);
  expect(fetcher.paths.filter((path) => path.startsWith("standard/shape-"))).toHaveLength(
    manifest.catalogParts.length,
  );
  const fetchedModels = manifest.models.filter((model) =>
    fetcher.paths.includes(`standard/${model.file}`),
  );
  expect(fetchedModels.map((model) => model.name)).toEqual([]);
  expect(fetcher.maxInFlight).toBeLessThanOrEqual(16);
}, 300_000);

it("loads a set's record only once it is picked, places a click made while it loads once it has loaded, and fetches its meshes once placed", async () => {
  const fetcher = new InFlightFetcher(new BundleDirectoryFetcher());
  const { editor, backend, manifest } = await startEditor([PLACEABLE_SET], fetcher);
  const set = `omr:${PLACEABLE_SET}`;
  const record = `standard/${manifest.models.find((model) => model.name === PLACEABLE_SET)?.file}`;
  const placeNow = placerNow(editor, backend);

  expect(fetcher.paths).not.toContain(record);
  const whileLoading = { ...placeNow(set, 640, 640), ...queuedOf(editor) };
  await settledChoice(editor);
  expect(fetcher.paths).toContain(record);

  expect({ whileLoading, loaded: editor.snapshot() }).toMatchObject({
    whileLoading: { placements: 0, refusedClicks: 0, queuedPlacement: { item: set } },
    loaded: { placements: 1, refusedClicks: 0, queuedPlacement: null },
  });
  await vi.waitFor(() => {
    const { detailedPartMeshes } = editor.snapshot().meshes;
    expect(detailedPartMeshes.wanted).toBeGreaterThan(0);
    expect(detailedPartMeshes.loaded).toBe(detailedPartMeshes.wanted);
  });
  expect(await partMeshes(fetcher.paths, "standard")).toHaveLength(
    editor.snapshot().meshes.detailedPartMeshes.wanted,
  );
}, 120_000);

it("starts without the far tier when its files cannot be fetched", async () => {
  const fetcher = new InFlightFetcher(new BundleDirectoryFetcher(), (path) =>
    path.startsWith("far/"),
  );
  const { editor } = await startEditor([PLACEABLE_SET], fetcher);

  expect(editor.snapshot().status).toBe("ready");
  const snapshot = await farTierSettled(editor);
  expect(snapshot.error).toBeNull();
  expect(snapshot.farTier).toBe("unavailable");
  expect(snapshot.farTierError).toContain("Failed to fetch");
  expect(snapshot.catalog.map((item) => item.id)).toContain(`omr:${PLACEABLE_SET}`);
}, 120_000);

it("reaches ready while the layout module's fetch never answers, shows the module loading, and shows it loaded once the fetch answers", async () => {
  const layoutUrl = "/assets/brick-layout-hanging.wasm";
  const fetched: string[] = [];
  const response = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", (url: string) => {
    fetched.push(url);
    return response.promise;
  });
  const { editor } = await startEditor([PLACEABLE_SET], new BundleDirectoryFetcher(), [], (bound) =>
    bound
      .rebind(ENGINE_MODULE_SOURCES)
      .toConstantValue({ layout: { url: layoutUrl }, compiler: null }),
  );

  expect(fetched).toEqual([layoutUrl]);
  expect(editor.snapshot().status).toBe("ready");
  expect(editor.snapshot().engine.layout).toEqual({ state: "loading" });
  const settled = new Promise((resolve) => {
    const unsubscribe = editor.subscribe(() => {
      const layout = editor.snapshot().engine.layout;
      if (layout.state === "loading") return;
      unsubscribe();
      resolve(layout);
    });
  });
  response.resolve(new Response(await engineModuleBytes("layout")));
  expect(await settled).toEqual(
    expect.objectContaining({ state: "loaded", protocol: LAYOUT_PROTOCOL }),
  );
  expect(editor.snapshot().status).toBe("ready");
}, 120_000);

it("says track snapping is off while a track piece is held, when the layout module fails to load", async () => {
  const notAModule = Uint8Array.of(0, 0x61, 0x73, 0x6d, 0xff, 0xff, 0xff, 0xff);
  const { editor, backend } = await startEditor([], new BundleDirectoryFetcher(), [], (bound) =>
    bound
      .rebind(ENGINE_MODULE_SOURCES)
      .toConstantValue({ layout: { bytes: notAModule }, compiler: null }),
  );
  await layoutModuleSettled(editor);
  editor.chooseItem(`${TRACK_PIECE_PREFIX}ldraw:74747`);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  const { tone, detail } = toolHints(editor.snapshot());

  expect({ layout: editor.snapshot().engine.layout.state, tone, detail }).toEqual({
    layout: "failed",
    tone: "caution",
    detail: "Track snapping is off: the layout engine didn't load",
  });
}, 120_000);

it("a failure after the editor is ready says it stopped and to reload, not that it couldn't start", async () => {
  const { editor, backend, frame } = await startEditor([PLACEABLE_SET]);
  expect(editor.snapshot().status).toBe("ready");

  backend.onRender = () => {
    throw new RangeError("pose NaN, NaN, 0 is not on integer LDU");
  };
  await frame();

  const { tone, title, detail } = toolHints(editor.snapshot());
  expect({ status: editor.snapshot().status, tone, title, detail }).toEqual({
    status: "stopped",
    tone: "warn",
    title: "The editor stopped: reload the page to reopen the world from its last save",
    detail: "RangeError: pose NaN, NaN, 0 is not on integer LDU",
  });
}, 120_000);

it("starts with a stud-less set in the bundle, leaving it out of the catalog and reporting it as skipped", async () => {
  const { editor } = await startEditor();

  const snapshot = editor.snapshot();
  expect(snapshot.error).toBeNull();
  expect(snapshot.status).toBe("ready");
  const ids = snapshot.catalog.map((item) => item.id);
  expect(ids).toContain(`omr:${PLACEABLE_SET}`);
  expect(ids).not.toContain(`omr:${STUDLESS_SET}`);
  expect(
    snapshot.catalogSkipped.map(({ item, reason }) => ({ id: item.id, label: item.label, reason })),
  ).toEqual([
    {
      id: `omr:${STUDLESS_SET}`,
      label: `${STUDLESS_SET} Tanker (2001)`,
      reason: NO_LATTICE_REASON,
    },
  ]);
  expect(snapshot.credits?.models.map((credit) => credit.name)).toContain(STUDLESS_SET);
}, 120_000);

const LOCOMOTIVE = "omr:10133-1";
const LOCOMOTIVE_LABEL = "10133-1 Burlington Northern Santa Fe Locomotive (2004)";
const LOCOMOTIVE_NAME = "10133-1 Burlington Northern Santa Fe Locomotive";
const CABOOSE = "omr:10014-1";
const CABOOSE_NAME = "10014-1 Caboose";
const MY_OWN_TRAIN = "omr:10205-1";
const DRAG_STEPS = 8;
const TRAIN_SPEED_LDU_PER_S = 200;
const RUN_TICKS = 180;
const SAME_POSE_LDU = 1e-9;
const SHIFT_SLACK_LDU = 1e-6;
const MOVE_OVAL_HALF_STRAIGHT_LDU = 1600;
const MOVE_OVAL_FAR_STRAIGHT_Z = 1600;
const PIVOT_SHIFT_LDU = 8;

function onLattice(ldu: number): number {
  return Math.round(ldu / STUD_LDU) * STUD_LDU;
}

function drawOval(
  editor: IEditor,
  backend: AimedBackend,
  tool = TRACK_ITEM_ID,
  halfStraightLdu = 400,
): void {
  editor.chooseItem(tool);
  const drag = (from: { x: number; z: number }, to: { x: number; z: number }) => {
    backend.aim(from.x, from.z);
    editor.dragStart(0, 0);
    for (let step = 1; step <= DRAG_STEPS; step++) {
      const t = step / DRAG_STEPS;
      backend.aim(from.x + (to.x - from.x) * t, from.z + (to.z - from.z) * t);
      editor.dragMove(0, 0);
    }
    editor.dragEnd(0, 0, 0);
  };
  drag({ x: -halfStraightLdu, z: 0 }, { x: halfStraightLdu, z: 0 });
  const ends = editor.dump().trackEnds;
  const east = ends.find((end) => end.heading === 0);
  const west = ends.find((end) => end.heading === ZETA16_ORDER / 2);
  if (!east || !west) throw new Error(`a straight run has two ends: ${JSON.stringify(ends)}`);
  drag(
    { x: onLattice(east.xLdu), z: onLattice(east.zLdu) },
    { x: onLattice(west.xLdu), z: onLattice(west.zLdu) },
  );
  if (editor.dump().trackEnds.length > 0) throw new Error("the oval did not close");
  editor.chooseItem(null);
}

const PLASTIC_SYSTEM = "ldraw:53401";
const PLASTIC_TRACK = trackToolId(PLASTIC_SYSTEM);
const NINE_VOLT_BRUSH = "rebrickable-theme:236";
const PLASTIC_BRUSH = "rebrickable-theme:66";

function activeTool(editor: IEditor): string {
  const tool = editor.snapshot().trackTools.find((candidate) => candidate.active)?.item;
  if (tool === undefined) throw new Error("no track tool is active");
  return tool;
}

function activeBrush(editor: IEditor): string | null {
  return editor.snapshot().trackBrushes.find((choice) => choice.active)?.brush ?? null;
}

class MemoryTrackBrushStore implements ITrackBrushStore {
  brush: string | null = null;

  load(): string | null {
    return this.brush;
  }

  save(brush: string): void {
    this.brush = brush;
  }
}

it("a piece of another system is held and laid without changing the system the track tool draws with, the held piece names its system, the open end it leaves extends in the tool's system and joins exactly, and a new editor draws with the system last picked", async () => {
  const store = new MemoryTrackBrushStore();
  const remembering = (container: Container) => {
    container.rebind(TRACK_BRUSH_STORE).toConstantValue(store);
  };
  const { editor, backend, container } = await startEditor([], undefined, [], remembering);
  const camera = container.get(EDITOR_CAMERA);
  const opened = activeBrush(editor);
  editor.chooseItem(TRACK_ITEM_ID);
  editor.chooseItem(`${TRACK_PIECE_PREFIX}ldraw:53401`);
  const heldPlastic = editor.snapshot().track?.held?.otherBrush ?? null;
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const whileLaying = activeBrush(editor);
  runEditorAction(editor, camera, "select-tool", 0);
  const [end] = editor.dump().trackEnds;
  if (!end) throw new Error("the laid plastic straight has no open end");
  backend.aim(end.xLdu, end.zLdu);
  editor.pointerMove(0, 0);
  editor.extendTrack("straight", 0);
  const laid = editor.dump().laidTrack.map(({ ref }) => ref);
  const joins = editor.snapshot().track?.joins;
  editor.chooseItem(`${TRACK_PIECE_PREFIX}ldraw:32087`);
  const heldCrossing = editor.snapshot().track?.held?.otherBrush ?? null;
  editor.chooseItem(null);
  editor.chooseTrackBrush(PLASTIC_BRUSH);
  const chosenOutsideTheTool = { brush: activeBrush(editor), mode: editor.snapshot().mode };
  const reopened = await startEditor([], undefined, [], remembering);

  expect({ opened, heldPlastic, whileLaying, heldCrossing, chosenOutsideTheTool }).toEqual({
    opened: NINE_VOLT_BRUSH,
    heldPlastic: "RC / Powered Up track, not the 9V you draw with",
    whileLaying: NINE_VOLT_BRUSH,
    heldCrossing: null,
    chosenOutsideTheTool: { brush: PLASTIC_BRUSH, mode: "select" },
  });
  expect({ laid, joins }).toEqual({ laid: ["ldraw:53401", "ldraw:74746"], joins: 1 });
  expect({ brush: activeBrush(reopened.editor), tool: activeTool(reopened.editor) }).toEqual({
    brush: PLASTIC_BRUSH,
    tool: PLASTIC_TRACK,
  });
}, 120_000);

it("turns a held 9V switch onto a laid curve's 22.5 degree open end by whichever of its ends is nearest, R moves another of its ends onto that open end, it lets go out of reach, and a click lays it joined", async () => {
  const { editor, backend, container } = await startEditor([]);
  const bundle = await container
    .get(PART_BUNDLE_LOADER)
    .load("standard", (part) => part.role === "track");
  const switchEnds =
    bundle.trackCatalog.pieces.find((piece) => piece.id === "ldraw:75541-f1")?.connectors ?? [];
  editor.chooseItem(`${TRACK_PIECE_PREFIX}ldraw:74747`);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const curveEnd = editor.dump().trackEnds.find((end) => end.heading === 1);
  if (!curveEnd || switchEnds.length !== 3) throw new Error("no curve end at 22.5 degrees");
  editor.chooseItem(`${TRACK_PIECE_PREFIX}ldraw:75541-f1`);
  const heldWithEndBeside = (connector: number) => {
    const local = zeta16ToStuds(switchEnds[connector]?.pose.position ?? ZETA16_ZERO);
    backend.aim(
      nearestStud(curveEnd.xLdu - local.x * STUD_LDU),
      nearestStud(curveEnd.zLdu - local.z * STUD_LDU),
    );
    editor.pointerMove(0, 0);
    return heldSnap(editor);
  };

  const byEnd = [0, 1, 2].map(heldWithEndBeside);
  editor.rotate(0);
  const turned = heldSnap(editor);
  editor.rotate(0);
  const turnedAgain = heldSnap(editor);
  backend.aim(nearestStud(curveEnd.xLdu) - 1200, nearestStud(curveEnd.zLdu) - 1200);
  editor.pointerMove(0, 0);
  const away = heldSnap(editor);
  heldWithEndBeside(2);
  editor.click(0, 0, 1);
  const laidSwitch = editor.dump().laidTrack.find((piece) => piece.ref === "ldraw:75541-f1");

  expect({ byEnd, turned, turnedAgain, away }).toEqual({
    byEnd: [
      { snapped: true, connector: 0 },
      { snapped: true, connector: 1 },
      { snapped: true, connector: 2 },
    ],
    turned: { snapped: true, connector: 0 },
    turnedAgain: { snapped: true, connector: 1 },
    away: { snapped: false, connector: 0 },
  });
  expect({ heading: laidSwitch?.heading, joins: editor.snapshot().track?.joins }).toEqual({
    heading: (curveEnd.heading + 8 - (switchEnds[2]?.pose.heading ?? 0) + 16) % 16,
    joins: 1,
  });
}, 120_000);

it("turns my own track module held a quarter turn off onto the laid 9V end one of its ends reaches, places it there joined, and leaves it turned at the cursor out of reach", async () => {
  const { editor, backend, frame } = await startMilsEditor();
  const module = await milsModule(editor, MY_FIXED_TRACK_MODULE);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [0, CHAIN_ROW_Z], [1280, CHAIN_ROW_Z]);
  await chosen(editor, module);
  editor.rotate(0);
  const heldAt = async (x: number, z: number) => {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    const placement = (await settledHover(editor, frame))?.placement;
    return {
      at: [placement?.pose.x, placement?.pose.z],
      rot: placement?.pose.rot,
      trackJoins: placement?.trackJoins,
      hint: toolHints(editor.snapshot()).detail,
    };
  };

  const oneEndTwoStudsOff = await heldAt(1280, CHAIN_ROW_Z - 280);
  const outOfReach = await heldAt(3840, CHAIN_ROW_Z - 280);
  await heldAt(1280, CHAIN_ROW_Z - 280);
  editor.click(0, 0, 1);
  const { refs, placements } = editor.dump();
  const placed = placements.refId.flatMap((ref, i) =>
    refs[ref] === module ? [[placements.x[i], placements.z[i], placements.rot[i]]] : [],
  );

  expect({
    oneEndTwoStudsOff,
    outOfReach: {
      rot: outOfReach.rot,
      trackJoins: outOfReach.trackJoins,
      hint: outOfReach.hint,
    },
    placed,
  }).toEqual({
    oneEndTwoStudsOff: {
      at: [1600, CHAIN_ROW_Z],
      rot: 0,
      trackJoins: 1,
      hint: expect.stringMatching(/^Magnetic · 0° · /u),
    },
    outOfReach: { rot: 1, trackJoins: 0, hint: expect.stringMatching(/^Magnetic · 90° · /u) },
    placed: [[1600, CHAIN_ROW_Z, 0]],
  });
}, 120_000);

it("keeps my own plastic run where it's held beside a laid 9V run when its only join would turn it half way round onto ground it doesn't cover, and places it there with all four ends open", async () => {
  const { editor, backend, frame } = await startMilsEditor();
  const run = await importUserFile(
    editor,
    MY_PLASTIC_RUN,
    usersBricks(MY_PLASTIC_RUN, [
      "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 53401.dat",
      "1 16 160 0 0 1 0 0 0 1 0 0 0 1 53401.dat",
    ]),
  );
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [400, -160], [-240, -160]);
  const west = editor.dump().trackEnds.find((end) => end.heading === 8);
  if (!west) throw new Error("the laid run has no west end");
  const cursor = [nearestStud(west.xLdu) + 240, nearestStud(west.zLdu) + 160] as const;
  await chosen(editor, run);
  backend.aim(...cursor);
  editor.pointerMove(0, 0);
  const placement = (await settledHover(editor, frame))?.placement;
  const held = {
    at: [placement?.pose.x, placement?.pose.z],
    rot: placement?.pose.rot,
    trackJoins: placement?.trackJoins,
    hint: toolHints(editor.snapshot()).detail,
  };
  editor.click(0, 0, 1);

  expect({ held, openEnds: editor.dump().trackEnds.length }).toEqual({
    held: {
      at: [...cursor],
      rot: 0,
      trackJoins: 0,
      hint: expect.stringMatching(/^Magnetic · 0° · /u),
    },
    openEnds: 4,
  });
}, 120_000);

function heldSnap(editor: IEditor): { readonly snapped: boolean; readonly connector: number } {
  const held = editor.snapshot().track?.held;
  return { snapped: held?.snapped ?? false, connector: held?.connector ?? -1 };
}

it("draws an oval of 6-wide plastic track with the RC / Powered Up brush picked on the track tool, every end joined exactly, with no unverified poses in the plan, and lays 9V again once the 9V brush is picked", async () => {
  const { editor, backend, container } = await startEditor([]);
  const plans = container.get(PLAN_SERVICE);
  const planId = plans.createPlan({
    name: "Room",
    roomWidthMm: 4000,
    roomDepthMm: 4000,
    originChunkX: -2,
    originChunkZ: -2,
  });
  const offered = editor.snapshot();
  const tools = offered.catalog
    .filter((item) => offered.trackTools.some((tool) => tool.item === item.id))
    .map((item) => [item.id, item.label]);
  const brushes = offered.trackBrushes.map(({ name, tool, pieces }) => ({ name, tool, pieces }));
  editor.chooseItem(TRACK_ITEM_ID);
  editor.chooseTrackBrush(PLASTIC_BRUSH);
  drawOval(editor, backend, activeTool(editor));
  const plastic = editor.dump().laidTrack;
  const counts = editor.snapshot().track;
  const toolStates = editor.snapshot().trackTools;
  const warnings = plans
    .issues(planId)
    .filter((issue) => issue.rule === "trackUnverified")
    .map((issue) => issue.message);
  editor.chooseTrackBrush(NINE_VOLT_BRUSH);
  editor.chooseItem(activeTool(editor));
  dragTrack(editor, backend, [-24 * STUD, 120 * STUD], [24 * STUD, 120 * STUD]);
  const nineVolt = editor.dump().laidTrack.slice(plastic.length);
  const curves = plastic.filter((piece) => piece.ref === "ldraw:53400").length;

  expect(tools).toEqual([
    [TRACK_ITEM_ID, "Track: 9V straights and R40 curves"],
    [PLASTIC_TRACK, "Track: RC / Powered Up straights and R40 curves"],
  ]);
  expect(brushes).toEqual([
    { name: "9V", tool: TRACK_ITEM_ID, pieces: 7 },
    { name: "RC / Powered Up", tool: PLASTIC_TRACK, pieces: 2 },
    { name: "12V", tool: null, pieces: 0 },
    { name: "4.5V", tool: null, pieces: 0 },
    { name: "Fx Bricks", tool: null, pieces: 2 },
  ]);
  expect(new Set(plastic.map((piece) => piece.ref))).toEqual(
    new Set(["ldraw:53401", "ldraw:53400"]),
  );
  expect({ openEnds: counts?.openEnds, joins: counts?.joins }).toEqual({
    openEnds: 0,
    joins: plastic.length,
  });
  expect(toolStates).toEqual([
    { item: TRACK_ITEM_ID, status: "certified", active: false },
    { item: PLASTIC_TRACK, status: "certified", active: true },
  ]);
  expect(curves).toBeGreaterThan(0);
  expect(warnings).toEqual([]);
  expect(nineVolt.length).toBeGreaterThan(0);
  expect(new Set(nineVolt.map((piece) => piece.ref))).toEqual(new Set(["ldraw:74746"]));
}, 120_000);

it("on a bundle published before track brushes, offers no system picker and a track tool for each system that draws, named from its pieces, lists every piece under its own system's tool, and draws a joined oval of 6-wide plastic track with that system's tool", async () => {
  const { editor, backend } = await startEditor([], new PublishedBeforeTrackBrushes());
  const offered = editor.snapshot();
  const tools = offered.catalog
    .filter((item) => offered.trackTools.some((tool) => tool.item === item.id))
    .map((item) => [item.id, item.label]);
  const listedUnder = (piece: string) =>
    offered.catalog.find((item) => item.id === `${TRACK_PIECE_PREFIX}${piece}`)?.listedUnder;
  const pieces = ["ldraw:74746", "ldraw:53401", "ldraw:32087"].map((piece) => [
    piece,
    listedUnder(piece),
  ]);
  drawOval(editor, backend, PLASTIC_TRACK);
  const plastic = editor.dump().laidTrack;
  const counts = editor.snapshot().track;

  expect({ brushes: offered.trackBrushes, tools, pieces }).toEqual({
    brushes: [],
    tools: [
      [TRACK_ITEM_ID, "Track: 9V straights and R40 curves"],
      [PLASTIC_TRACK, "Track: 6 Studs Wide straights and R40 curves"],
    ],
    pieces: [
      ["ldraw:74746", TRACK_ITEM_ID],
      ["ldraw:53401", PLASTIC_TRACK],
      ["ldraw:32087", null],
    ],
  });
  expect(new Set(plastic.map((piece) => piece.ref))).toEqual(
    new Set(["ldraw:53401", "ldraw:53400"]),
  );
  expect({ openEnds: counts?.openEnds, joins: counts?.joins }).toEqual({
    openEnds: 0,
    joins: plastic.length,
  });
}, 120_000);

const MY_WAGONS = new URL(
  "../../../import/test-data/my-container-and-tank-wagons.ldr",
  import.meta.url,
);

function isCurve(route: TrackRouteView): boolean {
  return (route.to.heading - route.from.heading + ZETA16_ORDER) % ZETA16_ORDER !== ZETA16_ORDER / 2;
}

function curveFarthestFrom(
  editor: IEditor,
  taken: ReadonlyArray<{ readonly x: number; readonly z: number }>,
): { readonly x: number; readonly z: number } {
  const curves = editor
    .trackRoutes()
    .filter(isCurve)
    .map((route) => ({
      x: (route.from.xLdu + route.to.xLdu) / 2,
      z: (route.from.zLdu + route.to.zLdu) / 2,
    }));
  const clearance = (point: { readonly x: number; readonly z: number }) =>
    Math.min(...taken.map((other) => Math.hypot(point.x - other.x, point.z - other.z)));
  const farthest = curves.toSorted((a, b) => clearance(b) - clearance(a))[0];
  if (!farthest) throw new Error("the oval has no curve");
  return farthest;
}

async function myBlueCaboose(): Promise<Uint8Array> {
  const official = await pinnedOmrModel("10014-1.mpd");
  const custom = official
    .replaceAll("10014 - ", "my blue caboose - ")
    .split("\n")
    .map((line) => line.replace(/^1 0 /u, "1 1 "))
    .join("\n");
  return new TextEncoder().encode(custom);
}

function trainsOf(editor: IEditor) {
  return editor.snapshot().trains.map((train) => [train.item, train.onRails]);
}

function standingPoses(backend: HeadlessBackend): ReadonlyArray<ReadonlyArray<number>> {
  return [...backend.vehicles.values()].toSorted(
    (a, b) =>
      (a[0] ?? 0) - (b[0] ?? 0) ||
      (a[2] ?? 0) - (b[2] ?? 0) ||
      (a[1] ?? 0) - (b[1] ?? 0) ||
      (a[3] ?? 0) - (b[3] ?? 0),
  );
}

function sameStanding(
  a: ReadonlyArray<ReadonlyArray<number>>,
  b: ReadonlyArray<ReadonlyArray<number>>,
): boolean {
  return (
    a.length === b.length &&
    a.every((pose, i) =>
      pose.every((value, k) => Math.abs(value - (b[i]?.[k] ?? NaN)) < SAME_POSE_LDU),
    )
  );
}

it("seats a held train on the rails of a hand-drawn oval where the cursor points at them, places it as a model away from them, and couples a second train held on track a train already stands on", async () => {
  const { editor, backend, catalog } = await startEditor(
    [LOCOMOTIVE, CABOOSE].map((id) => id.slice(4)),
  );
  drawOval(editor, backend);
  for (const item of [LOCOMOTIVE, CABOOSE]) await loadCatalogItem(catalog, item);
  const place = placer(editor, backend);

  const onRails = await place(LOCOMOTIVE, 0, 0);
  const onRailsVehicles = backend.vehicles.size;
  const sameTrack = await place(CABOOSE, 100, 0);
  const farSide = await place(CABOOSE, -100, 1600);
  const awayFromRails = await place(LOCOMOTIVE, 0, 4000);

  expect(onRails).toMatchObject({ placements: 0, refusedClicks: 0 });
  expect(onRailsVehicles).toBeGreaterThan(0);
  expect(sameTrack).toMatchObject({ placements: 0, refusedClicks: 0 });
  expect(farSide).toMatchObject({ placements: 0, refusedClicks: 0 });
  expect(awayFromRails).toMatchObject({ placements: 1, refusedClicks: 0 });
  expect(editor.snapshot().trains.map((train) => [train.label, train.onRails])).toEqual([
    [`${CABOOSE_NAME} + 1`, true],
    [CABOOSE_NAME, true],
  ]);
}, 120_000);

const PAST_THE_POINTS_LDU = 8 * STUD;
const NEARER_THE_BRANCH_LDU = 12;
const NEARER_THE_STRAIGHT_LDU = 4;
const SHORT_OF_A_LEG_END_LDU = STUD;

function sameSpot(
  end: { readonly xLdu: number; readonly zLdu: number },
  view: TrackEndView,
): boolean {
  return view.xLdu === end.xLdu && view.zLdu === end.zLdu;
}

function switchLegEnds(editor: IEditor) {
  const ends = editor.dump().trackEnds;
  const branch = ends.find((end) => end.heading % (ZETA16_ORDER / 2) !== 0);
  const straight = ends.find((end) => end.heading === 0);
  if (!branch || !straight)
    throw new Error(`a laid switch has two leg ends: ${JSON.stringify(ends)}`);
  const diverging = editor
    .trackRoutes()
    .find((route) => sameSpot(branch, route.to) || sameSpot(branch, route.from));
  if (!diverging) throw new Error("the switch's branch end has no route");
  const points = sameSpot(branch, diverging.to) ? diverging.from : diverging.to;
  return { points, branch, straight, side: Math.sign(branch.zLdu - points.zLdu) };
}

function standingLeg(container: Container): string {
  const yard = container.get(RAIL_YARD);
  const rails = yard.rails();
  const [train] = yard.trains();
  if (!rails || !train) throw new Error("no train stands on the rails");
  const { graph, play } = rails;
  const placement = graph.edgePlacement[train.head.edge] ?? -1;
  const route =
    play.pieces[play.layout.piece(placement)]?.routes[graph.edgeRoute[train.head.edge] ?? 0];
  return route?.segments.every((segment) => segment.kind === "straight") ? "straight" : "branching";
}

const SAME_SPOT_LDU = 1e-6;

interface GroundSpot {
  readonly xLdu: number;
  readonly zLdu: number;
}

function legsMarked(
  container: Container,
  points: GroundSpot,
  branch: GroundSpot,
  straight: GroundSpot,
) {
  const rails = container.get(RAIL_YARD).rails();
  if (!rails) throw new Error("no track to mark");
  const xyz = rails.switchLegs().points;
  const at = (point: GroundSpot, p: number): boolean =>
    Math.abs((xyz[p * 3] ?? NaN) - point.xLdu) < SAME_SPOT_LDU &&
    Math.abs((xyz[p * 3 + 2] ?? NaN) - point.zLdu) < SAME_SPOT_LDU;
  return container
    .get(SWITCH_ROUTES)
    .view()
    .legs.map((leg) => {
      const last = leg.first + leg.count - 1;
      return {
        from: at(points, leg.first) ? "points" : "elsewhere",
        to: at(branch, last) ? "branch" : at(straight, last) ? "straight" : "elsewhere",
        set: leg.set,
      };
    })
    .toSorted((a, b) => a.to.localeCompare(b.to));
}

it("marks a switch's legs along their own routes, from the points to each leg's far end, with the leg trains take set: as laid, after a Build throw, after a Play throw, and after Play again", async () => {
  const sim = new InThreadSim();
  const { editor, backend, container, catalog } = await startEditor(
    [LOCOMOTIVE.slice(4)],
    new BundleDirectoryFetcher(),
    [],
    (bound) => bound.rebind(SIM_CLIENT).toConstantValue(sim),
  );
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-48 * STUD, 0], [0, 0]);
  editor.dropTrackEnd();
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  editor.chooseItem(null);
  await loadCatalogItem(catalog, LOCOMOTIVE);
  await placer(editor, backend)(LOCOMOTIVE, -30 * STUD, 0);
  editor.chooseItem(null);
  const unsubscribe = container.get(SWITCH_ROUTES).subscribe(() => {});
  const { points, branch, straight } = switchLegEnds(editor);
  const marked = () => legsMarked(container, points, branch, straight);
  const play = container.get(TRAIN_PLAY);

  const asLaid = marked();
  const lever = editor.snapshot().track?.switches[0];
  if (!lever) throw new Error("the laid switch has no lever");
  throwSwitchAt(editor, backend, lever.xLdu, lever.zLdu);
  editor.chooseItem(null);
  const thrownInBuild = marked();
  await play.start();
  play.throwSwitch(0);
  await vi.waitFor(() => expect(play.snapshot().switches[0]?.diverging).toBe(false));
  const thrownInPlay = marked();
  play.stop();
  const afterPlay = marked();
  unsubscribe();

  const straightSet = [
    { from: "points", to: "branch", set: false },
    { from: "points", to: "straight", set: true },
  ];
  const branchSet = [
    { from: "points", to: "branch", set: true },
    { from: "points", to: "straight", set: false },
  ];
  expect({ asLaid, thrownInBuild, thrownInPlay, afterPlay }).toEqual({
    asLaid: straightSet,
    thrownInBuild: branchSet,
    thrownInPlay: straightSet,
    afterPlay: branchSet,
  });
}, 120_000);

it("sets a train held where both legs of a switch still reach under the cursor, as just past its points, on the leg its lever is set to, and elsewhere on the leg nearer the cursor", async () => {
  const { editor, backend, container, catalog } = await startEditor([LOCOMOTIVE.slice(4)]);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-48 * STUD, 0], [0, 0]);
  editor.dropTrackEnd();
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await loadCatalogItem(catalog, LOCOMOTIVE);
  const place = placer(editor, backend);
  const { points, branch, straight, side } = switchLegEnds(editor);
  const betweenTheLegs = points.xLdu + PAST_THE_POINTS_LDU;
  const legSetAt = async (x: number, z: number) => {
    const placed = await place(LOCOMOTIVE, x, z);
    if (placed.placements !== 0 || placed.refusedClicks !== 0) {
      throw new Error(`the train didn't stand on the rails at ${x}, ${z}: ${placed.reason}`);
    }
    const leg = standingLeg(container);
    editor.undo(0);
    return leg;
  };
  const legsWith = async (farAway: { readonly x: number; readonly z: number }) => ({
    lever: editor.snapshot().track?.switches[0]?.lever,
    nearerTheBranch: await legSetAt(betweenTheLegs, points.zLdu + side * NEARER_THE_BRANCH_LDU),
    nearerTheStraight: await legSetAt(betweenTheLegs, points.zLdu + side * NEARER_THE_STRAIGHT_LDU),
    farFromTheOtherLeg: await legSetAt(farAway.x, farAway.z),
  });

  const setStraight = await legsWith({ x: branch.xLdu - SHORT_OF_A_LEG_END_LDU, z: branch.zLdu });
  const lever = editor.snapshot().track?.switches[0];
  if (!lever) throw new Error("the laid switch has no lever");
  throwSwitchAt(editor, backend, lever.xLdu, lever.zLdu);
  const setBranching = await legsWith({
    x: straight.xLdu - SHORT_OF_A_LEG_END_LDU,
    z: straight.zLdu,
  });

  expect({ setStraight, setBranching }).toEqual({
    setStraight: {
      lever: "straight",
      nearerTheBranch: "straight",
      nearerTheStraight: "straight",
      farFromTheOtherLeg: "branching",
    },
    setBranching: {
      lever: "branching",
      nearerTheBranch: "branching",
      nearerTheStraight: "branching",
      farFromTheOtherLeg: "straight",
    },
  });
}, 120_000);

interface DrawnVehicle {
  readonly instances: number;
  readonly pose: ReadonlyArray<number>;
  readonly lowestLdu: number;
}

function lowestPointOf(
  model: ChunkInstances,
  poseY: number,
  parts: ReadonlyArray<PartShapeAsset>,
): number {
  let lowest = Number.POSITIVE_INFINITY;
  for (let k = 0; k < model.count; k++) {
    const part = parts[model.partIndex[k] ?? 0];
    if (!part) continue;
    const o = k * INSTANCE_MATRIX_FLOATS;
    const m = model.matrices;
    for (let corner = 0; corner < 8; corner++) {
      const x = corner & 1 ? part.boundsMax[0] : part.boundsMin[0];
      const y = corner & 2 ? part.boundsMax[1] : part.boundsMin[1];
      const z = corner & 4 ? part.boundsMax[2] : part.boundsMin[2];
      const height =
        (m[o + 4] ?? 0) * x + (m[o + 5] ?? 0) * y + (m[o + 6] ?? 0) * z + (m[o + 7] ?? 0);
      lowest = Math.min(lowest, poseY + height);
    }
  }
  return lowest;
}

function drawnVehicles(
  backend: HeadlessBackend,
  parts: ReadonlyArray<PartShapeAsset>,
): ReadonlyArray<DrawnVehicle> {
  return [...backend.vehicleModels].map(([id, model]) => {
    const pose = backend.vehicles.get(id) ?? [];
    return { instances: model.count, pose, lowestLdu: lowestPointOf(model, pose[1] ?? 0, parts) };
  });
}

it("draws every part of a train standing on the rails, the figures that ride none of its cars standing on the ground beside it, where they stay while Play runs", async () => {
  const sim = new InThreadSim();
  const { editor, backend, container, catalog } = await startEditor(
    [LOCOMOTIVE.slice(4)],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      bound.rebind(SIM_CLIENT).toConstantValue(sim);
    },
  );
  drawOval(editor, backend);
  await loadCatalogItem(catalog, LOCOMOTIVE);
  await placer(editor, backend)(LOCOMOTIVE, 0, 0);
  editor.chooseItem(null);
  const { model } = await container
    .get(PART_BUNDLE_LOADER)
    .loadModel("standard", LOCOMOTIVE.slice(4));
  const laidAtLdu = Math.min(...editor.dump().laidTrack.map((piece) => piece.yPlates)) * PLATE_LDU;
  const parts = catalog.parts();
  const standing = drawnVehicles(backend, parts);
  const play = container.get(TRAIN_PLAY);

  await play.start();
  const playing = drawnVehicles(backend, parts);
  play.stop();
  const stoodBack = drawnVehicles(backend, parts);

  const onTheGround = (drawn: ReadonlyArray<DrawnVehicle>) =>
    drawn.filter((vehicle) => vehicle.lowestLdu === laidAtLdu);
  expect(standing.reduce((sum, vehicle) => sum + vehicle.instances, 0)).toBe(model.instanceCount);
  expect(Math.min(...standing.map((vehicle) => vehicle.lowestLdu))).toBe(laidAtLdu);
  expect(onTheGround(standing)).toHaveLength(1);
  expect(onTheGround(playing)).toEqual(onTheGround(standing));
  expect(onTheGround(stoodBack)).toEqual(onTheGround(standing));
}, 120_000);

it("couples a user's own caboose behind a set's locomotive and a user's two wagons turned round behind that, runs them as one train, undoes and redoes each coupling, and reopens the world with the train coupled", async () => {
  const sim = new InThreadSim();
  const repository = new MemoryRepository();
  const { editor, backend, container, catalog } = await startEditor(
    [LOCOMOTIVE.slice(4)],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(
          new InThreadModelImporter(
            bound.get(PART_BUNDLE_LOADER),
            servedConnectors(bound.get(PART_BUNDLE_LOADER)),
          ),
        );
      bound.rebind(SIM_CLIENT).toConstantValue(sim);
      bound.rebind(WORLD_REPOSITORY).toConstantValue(repository);
    },
  );
  drawOval(editor, backend);
  await loadCatalogItem(catalog, LOCOMOTIVE);
  await editor.importModelFile({ name: "my-blue-caboose.mpd", bytes: await myBlueCaboose() });
  const caboose = editor.snapshot().modelImport?.item ?? "";
  await editor.importModelFile({
    name: "my-container-and-tank-wagons.ldr",
    bytes: await readFile(MY_WAGONS),
  });
  const wagons = editor.snapshot().modelImport?.item ?? "";
  const labels = () => editor.snapshot().trains.map((train) => train.label);
  const hold = async (item: string, x: number, z: number, turned: boolean) => {
    await chosen(editor, item);
    if (turned) editor.rotate(0, 1);
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    const couples = editor.snapshot().hover?.couples ?? null;
    editor.click(0, 0, 0);
    return { couples, refused: editor.snapshot().lastRefusal?.reason ?? null };
  };
  await placer(editor, backend)(LOCOMOTIVE, 0, 0);
  const behindLoco = await hold(caboose, -500, 0, false);
  const behindCaboose = await hold(wagons, -550, 0, true);
  editor.chooseItem(null);
  const coupled = labels();
  const play = container.get(TRAIN_PLAY);
  await play.start();
  const running = play.snapshot().trains.map((train) => [train.label, train.vehicles]);
  play.stop();
  editor.undo(0);
  const undoneOnce = labels();
  editor.undo(0);
  const undoneTwice = labels();
  editor.redo(0);
  editor.redo(0);
  const redone = labels();
  const saved = () =>
    repository.storedConsistRecords().map((consist) => ({
      ref: consist.ref,
      coupled: consist.coupled?.map((vehicle) => [vehicle.ref, vehicle.reversed]),
    }));
  await vi.waitFor(() => expect(saved()[0]?.coupled).toHaveLength(2));
  const first = editor.snapshot().world?.id ?? "";
  await editor.newWorld("Second");
  await editor.openWorld(first);

  const whole = `${LOCOMOTIVE_NAME} + 2`;
  expect({ behindLoco, behindCaboose }).toEqual({
    behindLoco: { couples: { end: "rear", train: LOCOMOTIVE_NAME }, refused: null },
    behindCaboose: {
      couples: { end: "rear", train: `${LOCOMOTIVE_NAME} + 1` },
      refused: null,
    },
  });
  expect({ coupled, running, undoneOnce, undoneTwice, redone }).toEqual({
    coupled: [whole],
    running: [[whole, 4]],
    undoneOnce: [`${LOCOMOTIVE_NAME} + 1`],
    undoneTwice: [LOCOMOTIVE_NAME],
    redone: [whole],
  });
  expect(saved()).toEqual([
    {
      ref: LOCOMOTIVE,
      coupled: [
        [caboose, false],
        [wagons, true],
      ],
    },
  ]);
  expect(labels()).toEqual([whole]);
}, 240_000);

const MY_LOG_TRAIN = new URL("../../../import/test-data/my-log-train.ldr", import.meta.url);

it("lists every vehicle of a train under Rolling stock, a set's locomotive and the user's own two-wagon log train coupled behind it alike: in the world, in a selection of the train and in a plan it stands in, whose Rebrickable export then matches the world's, and not in a plan away from it", async () => {
  const { editor, backend, container, catalog } = await startEditor(
    [LOCOMOTIVE.slice(4)],
    new BundleDirectoryFetcher(),
    [],
    (bound) =>
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(
          new InThreadModelImporter(
            bound.get(PART_BUNDLE_LOADER),
            servedConnectors(bound.get(PART_BUNDLE_LOADER)),
          ),
        ),
  );
  const plans = container.get(PLAN_SERVICE);
  const show = plans.createPlan({
    name: "Show",
    roomWidthMm: 4000,
    roomDepthMm: 4000,
    originChunkX: -4,
    originChunkZ: -4,
  });
  const elsewhere = plans.createPlan({
    name: "Elsewhere",
    roomWidthMm: 1000,
    roomDepthMm: 1000,
    originChunkX: 40,
    originChunkZ: 40,
  });
  drawOval(editor, backend);
  await loadCatalogItem(catalog, LOCOMOTIVE);
  await editor.importModelFile({ name: "my-log-train.ldr", bytes: await readFile(MY_LOG_TRAIN) });
  const logTrain = editor.snapshot().modelImport?.item ?? "";
  await placer(editor, backend)(LOCOMOTIVE, 0, 0);
  await chosen(editor, logTrain);
  backend.aim(-700, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  editor.chooseItem(null);
  await supportChecked(editor);
  const partsOf = (item: string) =>
    editor.snapshot().catalog.find((offered) => offered.id === item)?.parts;
  const boms = container.get(BOM_SERVICE);
  const listed = async (scope: BomScope) => {
    const bom = await boms.billOfMaterials(editor, scope);
    return {
      parts: bom.parts,
      rollingStock: shoppingLines(bom.shopping?.asSets)?.find(
        ([section]) => section === "rollingStock",
      ),
      rebrickable: bom.files.rebrickableCsv,
    };
  };

  const world = await listed({ kind: "world" });
  const inShow = await listed({ kind: "plan", planId: show });
  const awayFromIt = await listed({ kind: "plan", planId: elsewhere });
  selectAt(editor, backend, 0, 0);
  const selected = editor.snapshot().selection?.primary.kind;
  const selection = await listed({ kind: "selection" });

  const rollingStock = [
    "rollingStock",
    [
      [LOCOMOTIVE_LABEL, 1, partsOf(LOCOMOTIVE)],
      ["my-log-train.ldr", 1, partsOf(logTrain)],
    ],
  ];
  expect(editor.snapshot().trains.map((train) => train.label)).toEqual([`${LOCOMOTIVE_NAME} + 1`]);
  expect(world.parts).toBe(
    (editor.snapshot().track?.pieces ?? 0) + (partsOf(LOCOMOTIVE) ?? 0) + (partsOf(logTrain) ?? 0),
  );
  expect(world.rollingStock).toEqual(rollingStock);
  expect({ selected, rollingStock: selection.rollingStock }).toEqual({
    selected: "train",
    rollingStock,
  });
  expect(inShow).toEqual(world);
  expect(awayFromIt.rollingStock).toBeUndefined();
}, 240_000);

const HOPPER = "omr:10017-1";
const FREIGHT_STATION = new URL("../../../import/test-data/4557-1.mpd", import.meta.url);
const MY_ODD_PARTS = new URL("../../../import/test-data/my-odd-parts.ldr", import.meta.url);
const MY_OLD_MINIFIG = new URL("../../../import/test-data/my-old-minifig.ldr", import.meta.url);

const CREDITS_HEADINGS = new Set([
  "LDraw Official Model Repository models",
  "Imported models",
  "Connector data",
]);

function creditsSection(credits: string, heading: string): ReadonlyArray<string> {
  const lines = credits.split("\n");
  const start = lines.indexOf(heading);
  if (start < 0) return [];
  const end = lines.findIndex((line, i) => i > start && CREDITS_HEADINGS.has(line));
  return lines.slice(start + 1, end < 0 ? undefined : end).filter((line) => line !== "");
}

function credited(credits: string) {
  return {
    models: creditsSection(credits, "LDraw Official Model Repository models").filter(
      (line) => line !== "" && !line.startsWith(" ") && !line.startsWith("Source:"),
    ),
    imported: creditsSection(credits, "Imported models"),
  };
}

it("credits every imported file a world archive or plan file carries, with the library parts compiled for it, and the models of every train, in the exported CREDITS.txt", async () => {
  const { editor, backend, container, catalog } = await startEditor(
    [LOCOMOTIVE.slice(4), HOPPER.slice(4)],
    new BundleDirectoryFetcher(),
    [],
    (bound) =>
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(
          new InThreadModelImporter(
            bound.get(PART_BUNDLE_LOADER),
            servedConnectors(bound.get(PART_BUNDLE_LOADER)),
          ),
        ),
  );
  const plans = container.get(PLAN_SERVICE);
  const show = plans.createPlan({
    name: "Show",
    roomWidthMm: 4000,
    roomDepthMm: 4000,
    originChunkX: -4,
    originChunkZ: -4,
  });
  drawOval(editor, backend);
  for (const item of [LOCOMOTIVE, HOPPER]) await loadCatalogItem(catalog, item);
  const place = placer(editor, backend);
  await place(LOCOMOTIVE, 0, 0);
  await place(HOPPER, 0, 0);
  await editor.importModelFile({ name: "4557-1.mpd", bytes: await readFile(FREIGHT_STATION) });
  const station = editor.snapshot().modelImport?.item ?? "";
  await editor.importModelFile({ name: "my-odd-parts.ldr", bytes: await readFile(MY_ODD_PARTS) });
  const oddParts = editor.snapshot().modelImport?.item ?? "";
  await place(station, 3200, 0);
  await place(oddParts, 2000, 0);
  editor.chooseItem(null);
  await supportChecked(editor);
  await vi.waitFor(() => expect(plans.unmeasuredCount(show)).toBe(0), { timeout: 60_000 });
  const repository = container.get(WORLD_REPOSITORY);
  const world = await repository.readArchive((await editor.exportWorld()).bytes);
  const plan = await editor.exportPlan(show);
  const planArchive = plan && (await repository.readPlanArchive(plan.bytes));

  expect(editor.snapshot().trains.map((train) => train.label)).toEqual([
    "10017-1 Hopper Wagon + 1",
  ]);
  const expected = {
    models: [LOCOMOTIVE_LABEL, "10017-1 Hopper Wagon (2001)"],
    imported: [
      "  4557-1.mpd (sha256 f454f0b69b518da6186a2fc3c4a71cc34eb45991e749c55b356493989e08fcf8)",
      "    Authors: TotalyWicked [TotalyWicked]",
      "    License: Redistributable under CCAL version 2.0 : see CAreadme.txt",
      "    Custom parts, compiled from this file and drawn only on the device that opens it:",
      "      4557 - ls60.dat: 4557 - LS60.dat, by Larry Pieniazek, Redistributable under CCAL version 2.0 : see CAreadme.txt",
      "    LDraw library parts compiled for this file, outside the bundle. Modified from LDraw: sub-files flattened, BFC winding resolved, studs extracted, converted to +Y up:",
      "      parts/3828.dat: ~Car Steering Wheel, by James Jessiman, Licensed under CC BY 4.0 : see CAreadme.txt",
      "      parts/3829a.dat: ~Car Steering Wheel Stand, by James Jessiman, Licensed under CC BY 4.0 : see CAreadme.txt",
      "  my-odd-parts.ldr (sha256 fb276ce1115c5511c309cb34368b280a759cdcef20402bdcba17a53f9c8e4fb8)",
      "    Authors: Siraj Chokshi's exports pass (lug-layout)",
      "    License: Licensed under CC BY 4.0 : see CAreadme.txt",
    ],
  };
  expect(world.ok && credited(world.value.credits)).toEqual(expected);
  expect(planArchive?.ok && credited(planArchive.value.credits)).toEqual(expected);
}, 480_000);

function bought(lines: ReadonlyArray<{ readonly part: string; readonly quantity: number }>) {
  return lines.map((line) => `${line.quantity}× ${line.part}`).toSorted();
}

it("buys the obsolete minifig hips and legs of a user's own file under the numbers their current LDraw files map to", async () => {
  const { editor, backend, container } = await startImportingEditor();
  await editor.importModelFile({
    name: "my-old-minifig.ldr",
    bytes: await readFile(MY_OLD_MINIFIG),
  });
  const minifig = editor.snapshot().modelImport?.item ?? "";
  await placer(editor, backend)(minifig, 0, 0);
  editor.chooseItem(null);
  const bom = await container.get(BOM_SERVICE).billOfMaterials(editor, { kind: "world" });

  expect({
    rebrickable: bought(bom.rebrickable.lines),
    bricklink: bought(bom.bricklink.lines),
    unmapped: [...bom.rebrickable.unmapped, ...bom.bricklink.unmapped],
  }).toEqual({
    rebrickable: ["1× 3022", "1× 3815", "1× 3816", "1× 3817"],
    bricklink: ["1× 3022", "1× 970", "1× 971", "1× 972"],
    unmapped: [],
  });
}, 240_000);

async function saveShiftedPivot(gear: IRunningGear, model: string): Promise<string | null> {
  gear.select(model, 0);
  const pivot = gear.snapshot().view?.pivots[0];
  if (!pivot) throw new Error(`${model} has no bogie pivot`);
  gear.setPivot(0, pivot[0] + PIVOT_SHIFT_LDU, pivot[2]);
  await gear.save();
  return gear.snapshot().error;
}

const AWAY_FROM_THE_RAILS_LDU = 400;
const SWITCH_IN_OVAL_X = 0;
const HOLD_TICKS = 60 * 60;
const LEAVING_DIRECTION = 1;

it("names the train that holds another at a switch: the held train's readout and a lever under the hold each say which train, and the lever stays marked refused until that train has left it", async () => {
  const sim = new InThreadSim();
  const { editor, backend, container, catalog } = await startEditor(
    [LOCOMOTIVE.slice(4)],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(
          new InThreadModelImporter(
            bound.get(PART_BUNDLE_LOADER),
            servedConnectors(bound.get(PART_BUNDLE_LOADER)),
          ),
        );
      bound.rebind(SIM_CLIENT).toConstantValue(sim);
    },
  );
  drawOval(editor, backend);
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`);
  backend.aim(SWITCH_IN_OVAL_X, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  editor.chooseItem(null);
  const lever = editor.snapshot().track?.switches[0];
  if (!lever) throw new Error("the switch wasn't dropped into the oval");
  await loadCatalogItem(catalog, LOCOMOTIVE);
  await editor.importModelFile({
    name: "my-container-and-tank-wagons.ldr",
    bytes: await readFile(MY_WAGONS),
  });
  const wagons = editor.snapshot().modelImport?.item ?? "";
  const place = placer(editor, backend);
  await place(wagons, lever.xLdu, lever.zLdu);
  const curve = curveFarthestFrom(editor, [{ x: lever.xLdu, z: lever.zLdu }]);
  await place(LOCOMOTIVE, curve.x, curve.z);
  editor.chooseItem(null);
  const play = container.get(TRAIN_PLAY);

  await play.start();
  const labels = play.snapshot().trains.map((train) => train.label);
  const approaching = labels.indexOf(LOCOMOTIVE_NAME);
  play.chooseDriven(approaching);
  play.drive(TRAIN_SPEED_LDU_PER_S);
  sim.advance(HOLD_TICKS);
  play.chooseDriven(approaching);
  const held = play.snapshot();
  play.throwSwitch(0);
  await vi.waitFor(() => expect(play.snapshot().notice).not.toBeNull());
  const { notice, switches } = play.snapshot();
  const onTheSwitch = labels.indexOf("my-container-and-tank-wagons.ldr");
  play.drive(0);
  play.chooseDriven(onTheSwitch);
  play.drive(LEAVING_DIRECTION * TRAIN_SPEED_LDU_PER_S);
  sim.advance(HOLD_TICKS);
  play.chooseDriven(onTheSwitch);
  const left = play.snapshot().switches[0];
  play.stop();

  expect(labels.toSorted()).toEqual([LOCOMOTIVE_NAME, "my-container-and-tank-wagons.ldr"]);
  expect([switches[0], left].map((view) => [view?.lockedBy, view?.refused])).toEqual([
    ["my-container-and-tank-wagons.ldr", true],
    [null, false],
  ]);
  expect({
    readout: [held.speedLduPerS, held.targetLduPerS, held.heldBy],
    trains: held.trains.map((train) => [train.label, train.speedLduPerS, train.heldBy]),
    notice,
  }).toEqual({
    readout: [0, TRAIN_SPEED_LDU_PER_S, "my-container-and-tank-wagons.ldr"],
    trains: expect.arrayContaining([
      [LOCOMOTIVE_NAME, 0, "my-container-and-tank-wagons.ldr"],
      ["my-container-and-tank-wagons.ldr", 0, null],
    ]),
    notice: `${switches[0]?.label ?? ""} is locked by my-container-and-tank-wagons.ldr`,
  });
}, 240_000);

const TO_THE_END_TICKS = 60 * 30;

it("stops a train driven at an open end short of it, as at a buffer stop, saying the line ends ahead, and runs it off only once Run off open ends is on", async () => {
  const sim = new InThreadSim();
  const { editor, backend, container, catalog } = await startEditor(
    [LOCOMOTIVE.slice(4)],
    new BundleDirectoryFetcher(),
    [],
    (bound) => bound.rebind(SIM_CLIENT).toConstantValue(sim),
  );
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-48 * STUD, 0], [48 * STUD, 0]);
  editor.dropTrackEnd();
  editor.chooseItem(null);
  await loadCatalogItem(catalog, LOCOMOTIVE);
  await placer(editor, backend)(LOCOMOTIVE, 0, 0);
  editor.chooseItem(null);
  const play = container.get(TRAIN_PLAY);
  const driven = () => {
    play.chooseDriven(0);
    const [train] = play.snapshot().trains;
    return [train?.speedLduPerS, train?.endAhead, (train?.derailSpeedLduPerS ?? 0) > 0];
  };

  await play.start();
  const atStart = driven();
  play.drive(TRAIN_SPEED_LDU_PER_S);
  sim.advance(TO_THE_END_TICKS);
  const atTheEnd = driven();
  play.setDerailAtOpenEnds(true);
  play.drive(TRAIN_SPEED_LDU_PER_S);
  sim.advance(TO_THE_END_TICKS);
  const runOff = driven();
  play.stop();

  expect({ atStart, atTheEnd, runOff }).toEqual({
    atStart: [0, false, false],
    atTheEnd: [0, true, false],
    runOff: [0, false, true],
  });
}, 120_000);

it("runs every train on the rails, imported ones included, from exactly where each stands on its saved running gear, two cars of one file as one coupled consist, each standing still until its throttle opens and then setting off forward at 10 studs/s, takes the throttle to whichever train is clicked on the table, and stands them back there when Play stops", async () => {
  const sim = new InThreadSim();
  const overrides = new MemoryOverrideStore();
  const { editor, backend, container, catalog } = await startEditor(
    [LOCOMOTIVE.slice(4)],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(
          new InThreadModelImporter(
            bound.get(PART_BUNDLE_LOADER),
            servedConnectors(bound.get(PART_BUNDLE_LOADER)),
          ),
        );
      bound.rebind(SIM_CLIENT).toConstantValue(sim);
      bound.rebind(RUNNING_GEAR_OVERRIDES).toConstantValue(overrides);
    },
  );
  drawOval(editor, backend);
  await loadCatalogItem(catalog, LOCOMOTIVE);
  const imported = await editor.importModelFile({
    name: "my-blue-caboose.mpd",
    bytes: await myBlueCaboose(),
  });
  const custom = editor.snapshot().modelImport?.item ?? "";
  const importedWagons = await editor.importModelFile({
    name: "my-container-and-tank-wagons.ldr",
    bytes: await readFile(MY_WAGONS),
  });
  const wagons = editor.snapshot().modelImport?.item ?? "";
  const place = placer(editor, backend);
  await place(LOCOMOTIVE, 0, 0);
  await place(custom, -100, 1600);
  const curve = curveFarthestFrom(editor, [
    { x: 0, z: 0 },
    { x: -100, z: 1600 },
  ]);
  const wagonsPlaced = await place(wagons, curve.x, curve.z);
  editor.chooseItem(null);
  const gear = container.get(RUNNING_GEAR);
  await vi.waitFor(() => expect(gear.snapshot().models).toHaveLength(3));
  const detected = standingPoses(backend);
  const saveError = await saveShiftedPivot(gear, LOCOMOTIVE.slice(4));
  await vi.waitFor(() => expect(sameStanding(standingPoses(backend), detected)).toBe(false));
  const parked = standingPoses(backend);
  const play = container.get(TRAIN_PLAY);

  await play.start();
  const started = play.snapshot();
  const playing = standingPoses(backend);
  const trainAt = () => {
    const data = sim.latestFrame()?.data ?? new Float64Array(0);
    const { trainEdgeStart, trainOffsetStart } = sim.frameLayout();
    return [0, 1, 2].map((t) => [data[trainEdgeStart + t], data[trainOffsetStart + t]]);
  };
  const before = trainAt();
  sim.advance(RUN_TICKS);
  const untouched = trainAt();
  for (let t = 0; t < started.trains.length; t++) {
    play.chooseDriven(t);
    play.drive(TRAIN_SPEED_LDU_PER_S);
  }
  sim.advance(RUN_TICKS);
  const after = trainAt();
  play.chooseDriven(0);
  const runningAt = play
    .snapshot()
    .trains.map((train) => ({ speed: train.speedLduPerS, direction: train.direction }));
  const caboose = play.snapshot().trains[1];
  if (!caboose) throw new Error("the caboose isn't running");
  backend.aim(caboose.xLdu, caboose.zLdu);
  const clickedTrain = [play.click(0, 0), play.snapshot().driven];
  backend.aim(caboose.xLdu + AWAY_FROM_THE_RAILS_LDU, caboose.zLdu + AWAY_FROM_THE_RAILS_LDU);
  const clickedGround = [play.click(0, 0), play.snapshot().driven];
  play.stop();

  expect(saveError).toBeNull();
  expect([imported, importedWagons]).toEqual([true, true]);
  expect([custom, wagons]).toEqual([
    expect.stringMatching(/^import:/u),
    expect.stringMatching(/^import:/u),
  ]);
  expect(wagonsPlaced).toMatchObject({ placements: 0, refusedClicks: 0 });
  expect(started).toMatchObject({ status: "running", error: null, targetLduPerS: 0 });
  expect(started.trains.map((train) => [train.label, train.vehicles])).toEqual([
    [LOCOMOTIVE_NAME, 1],
    ["my-blue-caboose.mpd", 1],
    ["my-container-and-tank-wagons.ldr", 2],
  ]);
  expect(parked.length).toBeGreaterThan(0);
  expect(sameStanding(playing, parked)).toBe(true);
  expect(untouched).toEqual(before);
  expect(
    after.every((position, t) => JSON.stringify(position) !== JSON.stringify(untouched[t])),
  ).toBe(true);
  const forwardAtTenStuds = { speed: TRAIN_SPEED_LDU_PER_S, direction: 1 };
  expect(runningAt).toEqual([forwardAtTenStuds, forwardAtTenStuds, forwardAtTenStuds]);
  expect({ clickedTrain, clickedGround }).toEqual({
    clickedTrain: [true, 1],
    clickedGround: [false, 1],
  });
  expect(sameStanding(standingPoses(backend), parked)).toBe(true);
}, 240_000);

const CC_BY_4 = "Licensed under CC BY 4.0 : see CAreadme.txt";

function userFileWithOwnPart(name: string, partLicense: string | null): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 FILE ${name}`,
      `0 ${name}, a user's own model`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test",
      `0 !LICENSE ${CC_BY_4}`,
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 1 0 -24 0 1 0 0 0 1 0 0 0 1 my-brick.dat",
      "0 NOFILE",
      "0 FILE my-brick.dat",
      "0 My brick, the user's own part",
      "0 Name: my-brick.dat",
      "0 Author: lug-layout test [James Jessiman]",
      "0 !LDRAW_ORG Unofficial_Part",
      ...(partLicense === null ? [] : [`0 !LICENSE ${partLicense}`]),
      "1 16 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "0 NOFILE",
      "",
    ].join("\n"),
  );
}

async function importUserFile(editor: IEditor, name: string, bytes: Uint8Array): Promise<string> {
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}

const GLOW_IN_DARK_OPAQUE = 21;
const TRANS_DARK_PINK = 37;
const REBRICKABLE_TRANS_DARK_PINK = 45;

function usersBricks(name: string, bricks: ReadonlyArray<string>): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 ${name}, a user's own model`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test",
      `0 !LICENSE ${CC_BY_4}`,
      ...bricks,
      "",
    ].join("\n"),
  );
}

async function realElementsOfImport(editor: IEditor, name: string, bytes: Uint8Array) {
  const item = await importUserFile(editor, name, bytes);
  await vi.waitFor(() => expect(editor.snapshot().modelImport?.realElements).toBeDefined());
  const shown = editor.snapshot().modelImport;
  if (shown?.item !== item || !shown.realElements) throw new Error(`${name} shows no L1 check`);
  if (shown.realElements.kind === "unchecked") return shown.realElements;
  const { level, checked, relative, neverProduced, unverifiable } = shown.realElements.result;
  const mapped = (element: (typeof relative)[number]) =>
    `${element.part} in ${element.ldrawColor}: Rebrickable ${element.rebrickablePart} in ${element.rebrickableColor}`;
  return {
    level,
    checked,
    relative: relative.map(mapped),
    neverProduced: neverProduced.map(mapped),
    unverifiable: unverifiable.map(
      (element) =>
        `${isCustomPartId(element.part) ? "custom part" : element.part} in ${element.ldrawColor}: ${element.reason}`,
    ),
  };
}

it("checks each of a user's own files for real elements: all produced is real, naming a brick produced only as a printed or mould variant, a brick in a colour it was never produced in is named, and the user's own part can't be verified", async () => {
  const { editor } = await startImportingEditor();

  const allReal = await realElementsOfImport(
    editor,
    "my-red-and-white-wall.ldr",
    usersBricks("my-red-and-white-wall.ldr", [
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 15 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 15 0 -32 0 1 0 0 0 1 0 0 0 1 3020.dat",
      `1 ${TRANS_DARK_PINK} 0 -56 0 1 0 0 0 1 0 0 0 1 3001.dat`,
    ]),
  );
  const glowing = await realElementsOfImport(
    editor,
    "my-glowing-wall.ldr",
    usersBricks("my-glowing-wall.ldr", [
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      `1 ${GLOW_IN_DARK_OPAQUE} 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat`,
    ]),
  );
  const ownPart = await realElementsOfImport(
    editor,
    "my-own-brick.mpd",
    userFileWithOwnPart("my-own-brick.mpd", CC_BY_4),
  );

  expect(allReal).toEqual({
    level: "real",
    checked: 4,
    relative: [
      `ldraw:3001 in ${TRANS_DARK_PINK}: Rebrickable 3001 in ${REBRICKABLE_TRANS_DARK_PINK}`,
    ],
    neverProduced: [],
    unverifiable: [],
  });
  expect(glowing).toEqual({
    level: "never-produced",
    checked: 1,
    relative: [],
    neverProduced: [
      `ldraw:3001 in ${GLOW_IN_DARK_OPAQUE}: Rebrickable 3001 in ${GLOW_IN_DARK_OPAQUE}`,
    ],
    unverifiable: [],
  });
  expect(ownPart).toEqual({
    level: "unverifiable",
    checked: 1,
    relative: [],
    neverProduced: [],
    unverifiable: ["custom part in 1: custom"],
  });
}, 120_000);

async function realElementsIssuesOfPlaced(name: string, bytes: Uint8Array) {
  const { editor, backend, container } = await startImportingEditor();
  const plans = container.get(PLAN_SERVICE);
  const planId = plans.createPlan({
    name: "Hall",
    roomWidthMm: 2000,
    roomDepthMm: 2000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  plans.addTable(planId, {
    name: "Bench",
    rect: { x: 0, z: 0, width: 2000, depth: 2000 },
    heightMm: 750,
  });
  const item = await importUserFile(editor, name, bytes);
  await placer(editor, backend)(item, 400, 400);
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
  return {
    issues: plans
      .issues(planId)
      .filter((issue) => issue.rule === "realElements" || issue.rule === "realElementsUnverifiable")
      .map((issue) => [issue.rule, issue.severity, issue.message]),
    blocking: blockingIssueCount(plans, planId),
  };
}

it("checks real elements of a user's own models placed in a plan: a brick in a colour it was never produced in fails the plan by name, the user's own part only warns, and an all-real wall passes", async () => {
  const allReal = await realElementsIssuesOfPlaced(
    "my-red-and-white-wall.ldr",
    usersBricks("my-red-and-white-wall.ldr", [
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 15 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    ]),
  );
  const glowing = await realElementsIssuesOfPlaced(
    "my-glowing-wall.ldr",
    usersBricks("my-glowing-wall.ldr", [
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      `1 ${GLOW_IN_DARK_OPAQUE} 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat`,
      `1 ${GLOW_IN_DARK_OPAQUE} 0 -48 0 1 0 0 0 1 0 0 0 1 3001.dat`,
    ]),
  );
  const ownPart = await realElementsIssuesOfPlaced(
    "my-own-brick.mpd",
    userFileWithOwnPart("my-own-brick.mpd", CC_BY_4),
  );

  expect(allReal).toEqual({ issues: [], blocking: 0 });
  expect(glowing).toEqual({
    issues: [
      [
        "realElements",
        "error",
        "my-glowing-wall.ldr at stud 20, 20 uses 1 part and colour pair that was never produced: 3001 in Glow In Dark Opaque ×2.",
      ],
    ],
    blocking: 1,
  });
  expect(ownPart).toEqual({
    issues: [
      [
        "realElementsUnverifiable",
        "warning",
        "my-own-brick.mpd at stud 20, 20 has 1 part and colour pair that can't be checked against real elements: my-brick.dat in Blue ×1 (a custom part).",
      ],
    ],
    blocking: 0,
  });
}, 120_000);

it("warns without blocking when a palette set's own inventory explains a never-produced pair with a part LDraw lacks in the pair's Rebrickable category, even beside an unrelated line of its colour and count, giving each model's Real set verdict beside the issues", async () => {
  const explained = "2150-1";
  const besideABriefcase = "4554-1";
  const { editor, backend, catalog, container } = await startEditor([explained, besideABriefcase]);
  const plans = container.get(PLAN_SERVICE);
  const planId = plans.createPlan({
    name: "Stations",
    roomWidthMm: 4000,
    roomDepthMm: 4000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  plans.addTable(planId, {
    name: "Board",
    rect: { x: 0, z: 0, width: 4000, depth: 4000 },
    heightMm: 750,
  });
  const place = placer(editor, backend);
  for (const [set, z] of [
    [explained, 2000],
    [besideABriefcase, 6000],
  ] as const) {
    await loadCatalogItem(catalog, `omr:${set}`);
    await place(`omr:${set}`, 4000, z);
  }
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
  const neverProduced = plans
    .issues(planId)
    .filter((issue) => issue.rule === "realElements")
    .map((issue) => [issue.severity, blocksBuilding(issue), issue.message]);
  const bothSets = plans.realSets(planId);
  const rereadUnchanged = Object.is(plans.realSets(planId), bothSets);
  editor.undo(0);
  await vi.waitFor(() => expect(plans.realSets(planId)).toHaveLength(1), { timeout: 60_000 });

  expect({
    neverProduced,
    realSet: realSetsText(bothSets),
    rereadUnchanged,
    afterUndo: realSetsText(plans.realSets(planId)),
  }).toEqual({
    neverProduced: [
      [
        "warning",
        false,
        "2150-1 Train Station (1996) at stud 200, 100 uses 1 part and colour pair that was never produced: 3897 in White ×2 (set 2150-1 lists upn0270 in White ×2, which LDraw has no part for).",
      ],
      [
        "warning",
        false,
        "4554-1 Metro Station (1991) at stud 200, 300 uses 1 part and colour pair that was never produced: 3897 in White ×2 (set 4554-1 lists upn0270 in White ×2, which LDraw has no part for).",
      ],
    ],
    realSet:
      "2150-1 Train Station (1996) at stud 200, 100: 83 pieces aren't in set 2150-1; 4554-1 Metro Station (1991) at stud 200, 300: 63 pieces aren't in set 4554-1",
    rereadUnchanged: true,
    afterUndo: "2150-1 Train Station (1996) at stud 200, 100: 83 pieces aren't in set 2150-1",
  });
}, 120_000);

const NOTES_LAYER: LayerRecordV2 = {
  id: 1,
  name: "Notes",
  kind: "notes",
  visible: true,
  locked: false,
  opacity: 100,
};
const COTTAGE_FILE = "my-cottage.mpd";

async function editorWithNotesLayer(extraNotes: ReadonlyArray<NoteRecordV2> = []) {
  const started = await startEditor([], new BundleDirectoryFetcher(), [], (bound) => {
    bound
      .rebind(MODEL_IMPORTER)
      .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
    bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  });
  const { editor, backend, container } = started;
  const repository = container.get(WORLD_REPOSITORY);
  const cottage = await importUserFile(
    editor,
    COTTAGE_FILE,
    userFileWithOwnPart(COTTAGE_FILE, CC_BY_4),
  );
  await placer(editor, backend)(cottage, 0, 0);
  const archive = await repository.readArchive((await editor.exportWorld()).bytes);
  if (!archive.ok) throw new Error(issueText(archive.issues));
  const { manifest, shards, credits, imports } = archive.value;
  const notes = noteShards(extraNotes);
  const reopened = await editor.importWorld(
    repository.packArchive({
      manifest: worldManifest(worldHeader(manifest), manifest.shards, notes.map(noteShardEntry)),
      shards,
      notes,
      credits,
      imports,
    }),
  );
  const [placed] = shards.flatMap((shard) => shard.placements);
  if (!placed) throw new Error(`${COTTAGE_FILE} wasn't placed`);
  return {
    ...started,
    reopened,
    annotations: container.get(ANNOTATION_SERVICE),
    repository,
    placed,
  };
}

function selectedBox(editor: IEditor) {
  const primary = editor.snapshot().selection?.primary;
  if (primary?.kind !== "model") throw new Error("no model is selected");
  return primary.box;
}

function rulerEnds(annotations: IAnnotationService) {
  return annotations.notes().flatMap(({ id, note }) => {
    if (note.kind !== "ruler") return [];
    const span = annotations.rulerSpan(id);
    return [{ on: note.from.on, a: [span?.ax, span?.az] }];
  });
}

describe("notes", () => {
  it("a ruler attached to a user's own imported model follows it through a move and a turn, frees its end when the model is deleted, and undo and redo walk each step", async () => {
    const { editor, backend, annotations, placed, reopened } = await editorWithNotesLayer();
    expect(reopened).toBe(true);
    selectAt(editor, backend, placed.x, placed.z);
    const placedBox = selectedBox(editor);
    const corner = { x: placedBox.minX, z: placedBox.minZ };
    const added = annotations.add({
      kind: "ruler",
      layer: NOTES_LAYER.id,
      from: modelEnd(placed, corner),
      to: { on: "point", x: corner.x + 400, z: corner.z },
      color: "#ff0000",
    });
    expect(added.ok).toBe(true);
    const depth = editor.snapshot().history.undoDepth;

    editor.moveSelectionBy(200, 0, 0);
    const movedBox = selectedBox(editor);
    const moved = rulerEnds(annotations);
    editor.turnSelectedModelTo(1, 0);
    const turnedBox = selectedBox(editor);
    const turned = rulerEnds(annotations);
    editor.deleteSelection(0);
    const freed = rulerEnds(annotations);
    const steps = editor.snapshot().history.undoDepth - depth;
    const undone = [];
    for (let step = 0; step < 3; step++) {
      editor.undo(0);
      undone.push(rulerEnds(annotations));
    }
    for (let step = 0; step < 3; step++) editor.redo(0);

    expect({ moved, turned, freed, steps }).toEqual({
      moved: [{ on: "model", a: [movedBox.minX, movedBox.minZ] }],
      turned: [{ on: "model", a: [turnedBox.minX, turnedBox.maxZ] }],
      freed: [{ on: "point", a: [turnedBox.minX, turnedBox.maxZ] }],
      steps: 3,
    });
    expect(movedBox.minX).toBe(placedBox.minX + 200);
    expect(undone).toEqual([turned, moved, [{ on: "model", a: [corner.x, corner.z] }]]);
    expect(rulerEnds(annotations)).toEqual(freed);
  }, 240_000);

  it("keeps every kind of note with the world: a reopened world gives the same notes, and an exported world imports and exports again byte for byte", async () => {
    const { editor, backend, annotations, placed } = await editorWithNotesLayer();
    const layer = NOTES_LAYER.id;
    const ids = [
      annotations.add({
        kind: "zone",
        layer,
        name: "Yard",
        color: "#88cc44",
        outline: [
          [-640, -640],
          [-640, 640],
          [640, 640],
          [640, -640],
        ],
      }),
      annotations.add({
        kind: "zone",
        layer,
        name: "Station",
        color: "#4488cc",
        outline: [
          [7000, 0],
          [7400, 0],
          [7400, 200],
          [7200, 400],
          [7000, 200],
        ],
      }),
      annotations.add({
        kind: "text",
        layer,
        text: "Ada's cottage",
        x: 0,
        z: 200,
        rot: 1,
        heightStuds: 3,
        color: "#202020",
      }),
      annotations.add({
        kind: "ruler",
        layer,
        from: modelEnd(placed, { x: placed.x + 7, z: placed.z - 3 }),
        to: { on: "point", x: 7000, z: 0 },
        color: "#ff0000",
      }),
      annotations.add({
        kind: "legend",
        layer,
        x: -1280,
        z: -1280,
        title: "Key",
        entries: [
          { color: "#88cc44", label: "Yard" },
          { color: "#4488cc", label: "Station" },
        ],
      }),
    ];
    expect(ids.map((id) => id.ok)).toEqual([true, true, true, true, true]);
    selectAt(editor, backend, placed.x, placed.z);
    editor.moveSelectionBy(0, 120, 0);
    const kept = annotations.records();
    await vi.waitFor(() => expect(editor.snapshot().world?.save).toBe("saved"));
    const id = editor.snapshot().world?.id;
    if (!id) throw new Error("no current world");

    expect(await editor.newWorld("Other")).toBe(true);
    const inOther = annotations.records();
    expect(await editor.openWorld(id)).toBe(true);
    const reopened = annotations.records();
    const exported = (await editor.exportWorld()).bytes;
    expect(await editor.deleteWorld(id)).toBe(true);
    expect(await editor.importWorld(exported)).toBe(true);
    const imported = annotations.records();
    const exportedAgain = (await editor.exportWorld()).bytes;

    expect(kept.map((note) => note.kind)).toEqual(["zone", "zone", "text", "ruler", "legend"]);
    expect(inOther).toEqual([]);
    expect(reopened).toEqual(kept);
    expect(imported).toEqual(kept);
    expect(exportedAgain).toEqual(exported);
  }, 240_000);

  it("refuses a note on a layer that isn't a notes layer or a ruler on a model the world doesn't place, and a world file whose ruler names one, changing nothing", async () => {
    const { editor, annotations, placed } = await editorWithNotesLayer();
    const depth = editor.snapshot().history.undoDepth;
    const label = {
      kind: "text",
      text: "Depot",
      x: 0,
      z: 0,
      rot: 0,
      heightStuds: 2,
      color: "#000000",
    } as const;
    const elsewhere = { ...placed, x: placed.x + 20 };
    const refusals = [
      annotations.add({ ...label, layer: 0 }),
      annotations.add({ ...label, layer: 2 }),
      annotations.add({
        kind: "ruler",
        layer: NOTES_LAYER.id,
        from: modelEnd(elsewhere, { x: 0, z: 0 }),
        to: { on: "point", x: 100, z: 0 },
        color: "#ff0000",
      }),
    ];
    const unplaced = `names "${placed.ref}" at (${elsewhere.x}, ${placed.yPlates}, ${placed.z}) turned ${placed.rot}, which the world doesn't place`;

    expect(refusals.map((refusal) => (refusal.ok ? null : refusal.issues))).toEqual([
      [{ path: "note.layer", message: "names layer 0, a parts layer, not a notes one" }],
      [{ path: "note.layer", message: "names layer 2, which the manifest doesn't list" }],
      [{ path: "note.from", message: unplaced }],
    ]);
    expect([annotations.notes(), editor.snapshot().history.undoDepth]).toEqual([[], depth]);

    const stray = await editorWithNotesLayer([
      {
        kind: "ruler",
        index: 0,
        layer: NOTES_LAYER.id,
        from: modelEnd(elsewhere, { x: 0, z: 0 }),
        to: { on: "point", x: 100, z: 0 },
        color: "#ff0000",
      },
    ]);
    expect(stray.reopened).toBe(false);
    expect(stray.editor.snapshot().fileError).toBe(`import failed: note 0.from: ${unplaced}`);
  }, 240_000);
});

const NOTE_VIEW_HALF_WIDTH_LDU = 400;

function notePress(editor: IEditor, backend: AimedBackend, [x, z]: Ground): boolean {
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  return editor.dragStart(0, 0);
}

function noteClick(editor: IEditor, backend: AimedBackend, at: Ground): void {
  expect(notePress(editor, backend, at)).toBe(true);
  editor.dragEnd(0, 0, 0);
}

function noteDrag(editor: IEditor, backend: AimedBackend, from: Ground, to: Ground): void {
  expect(notePress(editor, backend, from)).toBe(true);
  backend.aim(...to);
  editor.pointerMove(0, 0);
  editor.dragMove(0, 0);
  editor.dragEnd(0, 0, 0);
}

async function noteToolEditor() {
  const started = await editorWithNotesLayer();
  started.backend.viewHalfWidthLdu = NOTE_VIEW_HALF_WIDTH_LDU;
  return { ...started, notes: started.container.get(NOTE_EDIT_SESSION) };
}

function zones(annotations: IAnnotationService) {
  return annotations
    .records()
    .flatMap((note) =>
      note.kind === "zone" ? [{ name: note.name, layer: note.layer, outline: note.outline }] : [],
    );
}

function rulerSpans(annotations: IAnnotationService) {
  return annotations.notes().flatMap(({ id, note }) => {
    if (note.kind !== "ruler") return [];
    const span = annotations.rulerSpan(id);
    return [{ from: note.from.on, to: note.to.on, span }];
  });
}

describe("note tools", () => {
  it("draw rulers whose ends snap to a user's own imported model and attach to it, so they follow it and undo with it", async () => {
    const { editor, backend, annotations, placed } = await noteToolEditor();
    selectAt(editor, backend, placed.x, placed.z);
    const box = selectedBox(editor);
    const depth = editor.snapshot().history.undoDepth;
    editor.setNoteTool("ruler");

    noteDrag(editor, backend, [box.maxX + 3, box.minZ - 4], [box.maxX + 413, box.minZ + 7]);
    const studInside: Ground = [placed.x - 20, placed.z - 10];
    noteDrag(editor, backend, studInside, [placed.x - 20, placed.z + 611]);
    noteClick(editor, backend, [placed.x - 20, placed.z + 300]);
    const picked = editor.snapshot().noteTool?.selected?.note.kind;
    noteDrag(editor, backend, [placed.x - 20, placed.z + 610], [placed.x + 377, placed.z + 600]);
    const drawn = rulerSpans(annotations);
    const steps = editor.snapshot().history.undoDepth - depth;

    editor.setNoteTool(null);
    selectAt(editor, backend, placed.x, placed.z);
    editor.moveSelectionBy(200, 0, 0);
    const followed = rulerSpans(annotations);
    editor.undo(0);

    expect({ drawn, steps, picked }).toEqual({
      drawn: [
        {
          from: "model",
          to: "point",
          span: { ax: box.maxX, az: box.minZ, bx: box.maxX + 420, bz: box.minZ },
        },
        {
          from: "model",
          to: "point",
          span: { ax: placed.x - 20, az: placed.z, bx: placed.x + 380, bz: placed.z + 600 },
        },
      ],
      steps: 3,
      picked: "ruler",
    });
    expect(followed.map(({ span }) => [span?.ax, span?.bx])).toEqual([
      [box.maxX + 200, box.maxX + 420],
      [placed.x + 180, placed.x + 380],
    ]);
    expect(rulerSpans(annotations)).toEqual(drawn);
  }, 240_000);

  it("draw zones on whole studs as rectangles and polygons, then move, reshape and delete them, one undo step each", async () => {
    const { editor, backend, annotations } = await noteToolEditor();
    const depth = editor.snapshot().history.undoDepth;
    editor.setNoteTool("zone");

    noteDrag(editor, backend, [1013, 1007], [1295, 1161]);
    editor.cancelGesture();
    for (const corner of [
      [2000, 2000],
      [2400, 2000],
      [2400, 2200],
      [2200, 2400],
      [2005, 1995],
    ] as const) {
      noteClick(editor, backend, corner);
    }
    editor.cancelGesture();
    for (const corner of [
      [3000, 0],
      [3200, 0],
      [3200, 200],
    ] as const) {
      noteClick(editor, backend, corner);
    }
    const closable = commandEnabled("close-zone", editor.snapshot());
    editor.finishNote();
    editor.cancelGesture();
    noteClick(editor, backend, [3100, 300]);
    noteClick(editor, backend, [3100, 500]);
    editor.cancelGesture();
    const drawn = zones(annotations);
    noteDrag(editor, backend, [1160, 1080], [1373, 1039]);
    noteDrag(editor, backend, [1243, 963], [1180, 900]);
    const reshaped = zones(annotations)[0];
    editor.deleteSelection(0);
    const kept = zones(annotations).map((zone) => zone.name);
    const steps = editor.snapshot().history.undoDepth - depth;
    for (let step = 0; step < steps; step++) editor.undo(0);

    expect({ closable, drawn, reshaped, kept, steps }).toEqual({
      closable: true,
      drawn: [
        {
          name: "Zone 1",
          layer: NOTES_LAYER.id,
          outline: [
            [1020, 1000],
            [1300, 1000],
            [1300, 1160],
            [1020, 1160],
          ],
        },
        {
          name: "Zone 2",
          layer: NOTES_LAYER.id,
          outline: [
            [2000, 2000],
            [2400, 2000],
            [2400, 2200],
            [2200, 2400],
          ],
        },
        {
          name: "Zone 3",
          layer: NOTES_LAYER.id,
          outline: [
            [3000, 0],
            [3200, 0],
            [3200, 200],
          ],
        },
      ],
      reshaped: {
        name: "Zone 1",
        layer: NOTES_LAYER.id,
        outline: [
          [1180, 900],
          [1520, 960],
          [1520, 1120],
          [1240, 1120],
        ],
      },
      kept: ["Zone 2", "Zone 3"],
      steps: 6,
    });
    expect(annotations.notes()).toEqual([]);
  }, 240_000);

  it("keep a zone's corner where it is on a click near it, and move it by the whole studs dragged", async () => {
    const { editor, backend, annotations } = await noteToolEditor();
    editor.setNoteTool("zone");
    noteDrag(editor, backend, [1013, 1007], [1295, 1161]);
    const depth = editor.snapshot().history.undoDepth;

    noteClick(editor, backend, [1312, 1007]);
    const clicked = zones(annotations)[0]?.outline;
    const steps = editor.snapshot().history.undoDepth - depth;
    noteDrag(editor, backend, [1312, 1007], [1355, 1048]);

    expect({ clicked, steps, dragged: zones(annotations)[0]?.outline }).toEqual({
      clicked: [
        [1020, 1000],
        [1300, 1000],
        [1300, 1160],
        [1020, 1160],
      ],
      steps: 0,
      dragged: [
        [1020, 1000],
        [1340, 1040],
        [1300, 1160],
        [1020, 1160],
      ],
    });
  }, 240_000);

  it("place labels on whole studs, edit, turn and move them, and pick one back by clicking its text", async () => {
    const { editor, backend, annotations, notes } = await noteToolEditor();
    const depth = editor.snapshot().history.undoDepth;
    editor.setNoteTool("text");

    noteClick(editor, backend, [413, -207]);
    const placedLabel = editor.snapshot().noteTool?.selected ?? null;
    const note = placedLabel?.note;
    if (note?.kind !== "text") throw new Error("no label was placed");
    const { index: _index, ...body } = note;
    notes.updateSelected({ ...body, text: "Ada's cottage" });
    editor.rotate(0, 1);
    noteClick(editor, backend, [2000, 2000]);
    const deselected = editor.snapshot().noteTool?.selected ?? null;
    noteClick(editor, backend, [420, -300]);
    const repicked = editor.snapshot().noteTool?.selected?.id;
    noteDrag(editor, backend, [420, -200], [481, -82]);
    const moved = annotations.records();
    editor.deleteSelection(0);
    const steps = editor.snapshot().history.undoDepth - depth;

    expect({ fresh: placedLabel?.fresh, note, deselected, repicked, moved, steps }).toEqual({
      fresh: true,
      note: {
        kind: "text",
        index: 0,
        layer: NOTES_LAYER.id,
        text: "Label",
        x: 420,
        z: -200,
        rot: 0,
        heightStuds: DEFAULT_NOTE_STYLE.textHeightStuds,
        color: DEFAULT_NOTE_STYLE.textColor,
      },
      deselected: null,
      repicked: placedLabel?.id,
      moved: [
        {
          ...note,
          text: "Ada's cottage",
          rot: 1,
          x: 480,
          z: -80,
        },
      ],
      steps: 5,
    });
    expect(annotations.notes()).toEqual([]);
  }, 240_000);

  it("draws a note in a fresh world straight away, on the Notes layer every world has", async () => {
    const { editor, backend, container } = await startEditor();
    backend.viewHalfWidthLdu = NOTE_VIEW_HALF_WIDTH_LDU;
    const annotations = container.get(ANNOTATION_SERVICE);
    const depth = editor.snapshot().history.undoDepth;
    editor.setNoteTool("zone");
    const offered = editor.snapshot().noteTool;

    noteDrag(editor, backend, [0, 0], [200, 200]);

    expect({
      layers: offered?.layers,
      layer: offered?.layer,
      refusal: offered?.refusal,
      notes: annotations.notes().map(({ note }) => [note.kind, note.layer]),
      steps: editor.snapshot().history.undoDepth - depth,
      tone: toolHints(editor.snapshot()).tone,
    }).toEqual({
      layers: [NOTES_LAYER],
      layer: NOTES_LAYER.id,
      refusal: null,
      notes: [["zone", NOTES_LAYER.id]],
      steps: 1,
      tone: "place",
    });
  }, 240_000);
});

function planWithoutIds(plans: IPlanService) {
  return plans.plans().map(({ id: _plan, footprint, ...region }) => ({
    ...region,
    tables: footprint.tables.map(({ id: _table, ...table }) => table),
    rooms: footprint.rooms.map(({ id: _room, ...room }) => room),
    obstacles: footprint.obstacles.map(({ id: _obstacle, ...obstacle }) => obstacle),
    aisles: footprint.aisles.map(({ id: _aisle, ...aisle }) => aisle),
    room: [footprint.roomWidthMm, footprint.roomDepthMm],
  }));
}

function startImportingEditor(
  repository: (archives: IWorldRepository) => IWorldRepository = (archives) =>
    new MemoryRepository(archives),
  models: ReadonlyArray<string> = [],
  mirror?: FetchFunction,
) {
  return startEditor([...models], new BundleDirectoryFetcher(), [], (bound) => {
    bound
      .rebind(MODEL_IMPORTER)
      .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER), undefined, mirror));
    const archives = bound.get(WORLD_REPOSITORY);
    bound.rebind(WORLD_REPOSITORY).toConstantValue(repository(archives));
  });
}

function layeredPoses(editor: IEditor): ReadonlyArray<string> {
  const { refs, placements } = editor.dump();
  return placements.refId
    .map(
      (ref, i) =>
        `${refs[ref]} ${placements.x[i]},${placements.z[i]} y${placements.yPlates[i]} on ${placements.layer[i]}`,
    )
    .toSorted();
}

function itemsOnLayers(editor: IEditor): ReadonlyArray<string> {
  const { refs, placements } = editor.dump();
  return placements.refId.map((ref, i) => `${refs[ref]} on ${placements.layer[i]}`).toSorted();
}

describe("layers", () => {
  it("offers a notes layer made after the world opened beside the Notes layer, draws on the one chosen, falls back to an open one when it's locked, refuses once every notes layer is locked, and still refuses a note on a parts layer", async () => {
    const { editor, backend, container } = await startEditor();
    backend.viewHalfWidthLdu = NOTE_VIEW_HALF_WIDTH_LDU;
    const layers = container.get(LAYER_SERVICE);
    const annotations = container.get(ANNOTATION_SERVICE);
    const created = layers.create("Labels", "notes");
    if (!created.ok) throw new Error("the layer wasn't created");
    editor.setNoteTool("zone");
    const offered = editor.snapshot().noteTool?.layers.map((layer) => layer.name);
    container.get(NOTE_EDIT_SESSION).setLayer(created.value);
    noteDrag(editor, backend, [0, 0], [200, 200]);
    const drawn = annotations.notes().map(({ note }) => [note.kind, note.layer]);
    layers.setLocked(created.value, true);
    const fallback = editor.snapshot().noteTool?.layer;
    layers.setLocked(NOTES_LAYER.id, true);
    const lockedRefusal = editor.snapshot().noteTool?.refusal;
    noteDrag(editor, backend, [400, 0], [600, 200]);
    const label = (layer: number) =>
      annotations.add({
        kind: "text",
        layer,
        text: "Depot",
        x: 0,
        z: 0,
        rot: 0,
        heightStuds: 2,
        color: "#000000",
      }).ok;

    expect({
      offered,
      drawn,
      fallback,
      lockedRefusal,
      afterLocking: annotations.notes().length,
      onParts: label(BASE_LAYER_ID),
    }).toEqual({
      offered: ["Notes", "Labels"],
      drawn: [["zone", created.value]],
      fallback: NOTES_LAYER.id,
      lockedRefusal: "Notes layers hidden or locked",
      afterLocking: 1,
      onParts: false,
    });
  }, 120_000);

  it("snaps a saved ruler only to models on shown layers: on a user's own model whose layer is hidden its end is free, and once shown it attaches", async () => {
    const { editor, backend, annotations, placed, container } = await noteToolEditor();
    const layers = container.get(LAYER_SERVICE);
    selectAt(editor, backend, placed.x, placed.z);
    const box = selectedBox(editor);
    editor.setNoteTool("ruler");

    layers.setVisible(BASE_LAYER_ID, false);
    noteDrag(editor, backend, [placed.x - 20, placed.z - 10], [placed.x - 20, placed.z + 611]);
    layers.setVisible(BASE_LAYER_ID, true);
    noteDrag(editor, backend, [box.maxX + 3, box.minZ - 4], [box.maxX + 413, box.minZ + 7]);

    expect(rulerSpans(annotations).map(({ from }) => from)).toEqual(["point", "model"]);
  }, 240_000);

  it("puts a user's imported model on the layer active when it's placed, picks through a hidden layer, refuses to select or add to a locked one, undoes each layer change as one step, and reopens with every layer kept", async () => {
    const repository = new MemoryRepository();
    const { editor, backend, container } = await startImportingEditor(() => repository);
    const layers = container.get(LAYER_SERVICE);
    const cottage = await importUserFile(
      editor,
      "my-cottage.mpd",
      userFileWithOwnPart("my-cottage.mpd", CC_BY_4),
    );
    const place = placer(editor, backend);
    await place(BASEPLATE, 0, 0);
    const created = layers.create("Cottages", "parts");
    if (!created.ok) throw new Error("the layer wasn't created");
    const cottages = created.value;
    await place(cottage, 0, 0);
    await place(cottage, 200, 0);
    const placed = itemsOnLayers(editor);
    const poses = layeredPoses(editor);
    const selected = () => editor.snapshot().selection?.primary.item ?? null;
    const refusal = () => editor.snapshot().selectionRefusal;
    const everything: [Ground, Ground] = [
      [-400, -400],
      [400, 400],
    ];

    selectAt(editor, backend, 0, 0);
    const shown = selected();
    layers.setVisible(cottages, false);
    selectAt(editor, backend, 0, 0);
    const hidden = {
      picked: selected(),
      boxed: boxSelect(editor, backend, ...everything).selected,
    };
    layers.setVisible(cottages, true);
    layers.setLocked(cottages, true);
    selectAt(editor, backend, 200, 0);
    const { tone, detail } = toolHints(editor.snapshot());
    const lockedClick = { picked: selected(), refusal: refusal(), hint: { tone, detail } };
    const boxed = boxSelect(editor, backend, ...everything).selected;
    const lockedBox = { boxed, refusal: refusal() };
    const { placements, reason } = await place(cottage, 0, 200);
    const undoLabel = editor.snapshot().history.undoLabel;
    editor.undo(0);
    editor.undo(0);
    editor.undo(0);
    const undone = {
      cottages: layers.table().layer(cottages),
      next: editor.snapshot().history.undoLabel,
    };
    editor.redo(0);
    editor.redo(0);
    editor.redo(0);
    const storedLock = async () => {
      const [entry] = await repository.list();
      const stored = entry ? await repository.read(entry.id) : null;
      return stored?.ok
        ? stored.value.manifest.layers.find(({ id }) => id === cottages)?.locked
        : null;
    };
    await vi.waitFor(async () => expect(await storedLock()).toBe(true));
    const reopened = await startImportingEditor(() => repository);

    expect({
      placed,
      shown,
      hidden,
      lockedClick,
      lockedBox,
      lockedPlace: { placements, reason },
      undoLabel,
      undone,
    }).toEqual({
      placed: [`${cottage} on ${cottages}`, `${cottage} on ${cottages}`, `${BASEPLATE} on 0`],
      shown: cottage,
      hidden: { picked: BASEPLATE, boxed: [BASEPLATE] },
      lockedClick: {
        picked: null,
        refusal: 'Layer "Cottages" is locked',
        hint: {
          tone: "warn",
          detail: 'Layer "Cottages" is locked',
        },
      },
      lockedBox: { boxed: [BASEPLATE], refusal: "2 parts on locked layers left out." },
      lockedPlace: {
        placements: 3,
        reason: 'Layer "Cottages" is locked, so nothing can be added to it.',
      },
      undoLabel: 'lock layer "Cottages"',
      undone: {
        cottages: {
          id: cottages,
          name: "Cottages",
          kind: "parts",
          visible: true,
          locked: false,
          opacity: 100,
        },
        next: "place",
      },
    });
    expect({
      poses: layeredPoses(reopened.editor),
      layers: reopened.container.get(LAYER_SERVICE).table().layers,
    }).toEqual({ poses, layers: layers.table().layers });
  }, 240_000);

  it("lays track on the active layer, picks a laid piece only while its layer is shown, refuses to select it or throw its switch while the layer is locked, and saves each piece's layer", async () => {
    const repository = new MemoryRepository();
    const { editor, backend, container } = await startImportingEditor(() => repository);
    const layers = container.get(LAYER_SERVICE);
    const created = layers.create("Main line", "parts");
    if (!created.ok) throw new Error("the layer wasn't created");
    const line = created.value;
    editor.chooseItem(TRACK_ITEM_ID);
    dragTrack(editor, backend, [-24 * STUD, 0], [24 * STUD, 0]);
    editor.dropTrackEnd();
    editor.chooseItem(`${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`);
    backend.aim(0, 40 * STUD);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    const at = editor.snapshot().track?.switches[0];
    if (!at) throw new Error("the laid switch has no lever");
    const lever = () => editor.snapshot().track?.switches[0]?.lever;
    const throwSwitch = () => {
      editor.chooseItem(TRACK_ITEM_ID);
      backend.aim(at.xLdu, at.zLdu);
      editor.pointerMove(0, 0);
      editor.dragStart(0, 0);
      editor.dragEnd(0, 0, 0);
      return { lever: lever(), reason: editor.snapshot().lastRefusal?.reason ?? null };
    };
    const pickOrigin = () => ({
      picked: selectAt(editor, backend, 0, 0)?.kind ?? null,
      refusal: editor.snapshot().selectionRefusal,
    });

    const shown = pickOrigin();
    layers.setVisible(line, false);
    const hidden = pickOrigin();
    layers.setVisible(line, true);
    layers.setLocked(line, true);
    const locked = pickOrigin();
    const before = lever();
    const lockedThrow = throwSwitch();
    layers.setLocked(line, false);
    const unlockedThrow = throwSwitch();
    const laidLayers = new Set(editor.dump().laidTrack.map((piece) => piece.layer));
    const storedLayers = async () => {
      const [entry] = await repository.list();
      const stored = entry ? await repository.read(entry.id) : null;
      const track = stored?.ok ? stored.value.shards.flatMap((shard) => shard.track) : [];
      return new Set(track.map((piece) => piece.layer));
    };
    await vi.waitFor(async () => expect(await storedLayers()).toEqual(new Set([line])));

    expect({ shown, hidden, locked, lockedThrow, laidLayers }).toEqual({
      shown: { picked: "track", refusal: null },
      hidden: { picked: null, refusal: null },
      locked: {
        picked: null,
        refusal: 'Layer "Main line" is locked',
      },
      lockedThrow: {
        lever: before,
        reason: 'Switch is on locked layer "Main line"',
      },
      laidLayers: new Set([line]),
    });
    expect(unlockedThrow.lever).not.toBe(before);

    const spurLayer = layers.create("Spur", "parts");
    if (!spurLayer.ok) throw new Error("the layer wasn't created");
    const spur = spurLayer.value;
    editor.chooseItem(TRACK_ITEM_ID);
    dragTrack(editor, backend, [24 * STUD, 0], [72 * STUD, 0]);
    editor.chooseItem(null);
    const straightsOn = (layer: number) =>
      editor
        .dump()
        .laidTrack.filter(
          (piece) => (piece.layer ?? BASE_LAYER_ID) === layer && piece.ref === NINE_VOLT_STRAIGHT,
        ).length;
    const onSpur = straightsOn(spur);
    const onLine = straightsOn(line);
    layers.setLocked(spur, true);
    const run = pathSelected(editor, backend, [0, 0], "run");
    const runRefusal = editor.snapshot().selectionRefusal;
    const lockedPiece = pathSelected(editor, backend, [48 * STUD, 0], "run");
    const lockedRefusal = editor.snapshot().selectionRefusal;

    expect({ onSpur: onSpur > 0, run, runRefusal, lockedPiece, lockedRefusal }).toEqual({
      onSpur: true,
      run: {
        took: true,
        tally: { models: 0, pieces: onLine, trains: 0 },
        items: laidStraights(onLine),
        primary: expect.any(Array),
      },
      runRefusal: `${onSpur} ${onSpur === 1 ? "part" : "parts"} on locked layers left out.`,
      lockedPiece: { took: true, tally: null, items: [], primary: undefined },
      lockedRefusal: 'Layer "Spur" is locked',
    });
  }, 240_000);

  it("refuses to drop a held switch into straights on a locked layer, naming the layer, and once unlocked drops it on the active layer, undo giving the straights back on their own layer", async () => {
    const { editor, backend, container, at } = await runsOffUsersSwitch();
    const layers = container.get(LAYER_SERVICE);
    const laid = editor.dump().laidTrack;
    const created = layers.create("Junctions", "parts");
    if (!created.ok) throw new Error("the layer wasn't created");
    const junctions = created.value;
    layers.setLocked(BASE_LAYER_ID, true);

    const locked = holdAndClick(editor, backend, RIGHT_SWITCH, at.west);
    layers.setLocked(BASE_LAYER_ID, false);
    const dropped = holdAndClick(editor, backend, RIGHT_SWITCH, at.west);
    const onLayers = editor
      .dump()
      .laidTrack.filter((piece) => piece.layer !== undefined)
      .map(({ ref, layer }) => [ref, layer]);
    editor.undo(0);

    expect({ locked, dropped, onLayers }).toEqual({
      locked: {
        refusedClicks: expect.any(Number),
        reason: expect.stringContaining('would replace track on locked layer "Parts"'),
        pieces: laid.length,
      },
      dropped: expect.objectContaining({ pieces: laid.length - 1 }),
      onLayers: [[RIGHT_SWITCH, junctions]],
    });
    expect(editor.dump().laidTrack).toEqual(laid);
  }, 120_000);
});

function groupedPoses(editor: IEditor): ReadonlyArray<string> {
  const { refs, placements } = editor.dump();
  return placements.refId
    .map(
      (ref, i) =>
        `${refs[ref]} ${placements.x[i]},${placements.z[i]} in ${placements.group[i] ?? "none"}`,
    )
    .toSorted();
}

function groupedSelection(editor: IEditor) {
  const { selection, selectionRefusal } = editor.snapshot();
  return {
    selected: selectedItems(editor),
    groups: selection?.groups ?? [],
    loose: selection?.loose ?? 0,
    refusal: selectionRefusal,
  };
}

function inFirstGroup(groups: ReadonlyArray<number | null>) {
  return {
    inGroup: groups.filter((group) => group === 0).length,
    loose: groups.filter((group) => group === null).length,
  };
}

function laidGroups(editor: IEditor): ReadonlyArray<number | null> {
  return editor.dump().laidTrack.map((piece) => piece.group ?? null);
}

describe("groups", () => {
  it("groups a user's own models so a click on any one selects its outermost group, nests a group in a new one, ungroups one level at a time, keeps each as one undo step, moves a group whole, pastes copies ungrouped and reopens with every group kept", async () => {
    const repository = new MemoryRepository();
    const { editor, backend } = await startImportingEditor(() => repository);
    const cottage = await importUserFile(
      editor,
      "my-cottage.mpd",
      userFileWithOwnPart("my-cottage.mpd", CC_BY_4),
    );
    const place = placer(editor, backend);
    await place(BASEPLATE, 0, 0);
    await place(cottage, 0, 0);
    await place(cottage, 200, 0);
    const onBaseplate: Ground = [-240, 240];
    const label = () => editor.snapshot().history.undoLabel;

    selectAt(editor, backend, 0, 0);
    toggleAt(editor, backend, [200, 0]);
    editor.groupSelection(0);
    const grouped = { label: label(), ...groupedSelection(editor) };
    selectAt(editor, backend, ...onBaseplate);
    const baseplateAlone = groupedSelection(editor);
    selectAt(editor, backend, 200, 0);
    const cottageClick = groupedSelection(editor);
    toggleAt(editor, backend, onBaseplate);
    editor.groupSelection(0);
    const nested = { label: label(), ...groupedSelection(editor) };
    selectAt(editor, backend, 0, 0);
    const outermostClick = groupedSelection(editor);
    editor.ungroupSelection(0);
    const ungrouped = { label: label(), ...groupedSelection(editor) };
    selectAt(editor, backend, ...onBaseplate);
    const baseplateAgain = groupedSelection(editor);
    selectAt(editor, backend, 0, 0);
    editor.moveSelectionBy(0, 2 * STUD, 0);
    const moved = groupedPoses(editor);
    editor.copySelection();
    editor.pasteClipboard();
    backend.aim(100, -200);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    const pasted = groupedPoses(editor);
    const undone = [label()];
    for (let step = 0; step < 4; step++) {
      editor.undo(0);
      undone.push(label());
    }
    const firstGroupOnly = { poses: groupedPoses(editor), groups: editor.dump().groups };
    for (let step = 0; step < 4; step++) editor.redo(0);
    const redone = groupedPoses(editor);
    const groups = editor.dump().groups;
    const stored = async () => {
      const [entry] = await repository.list();
      const read = entry ? await repository.read(entry.id) : null;
      return read?.ok ? read.value.manifest.groups : null;
    };
    await vi.waitFor(async () => {
      expect(repository.storedPlacements()).toBe(5);
      expect(await stored()).toEqual(groups);
    });
    const reopened = await startImportingEditor(() => repository);
    selectAt(reopened.editor, reopened.backend, 200, 40);

    const twoCottages = [cottage, cottage];
    const all = [cottage, cottage, BASEPLATE];
    const group1 = { groups: ["Group 1"], loose: 0, refusal: null };
    expect({
      grouped,
      baseplateAlone,
      cottageClick,
      nested,
      outermostClick,
      ungrouped,
      baseplateAgain,
    }).toEqual({
      grouped: { label: 'group "Group 1"', selected: twoCottages, ...group1 },
      baseplateAlone: { selected: [BASEPLATE], groups: [], loose: 1, refusal: null },
      cottageClick: { selected: twoCottages, ...group1 },
      nested: {
        label: 'group "Group 2"',
        selected: all,
        groups: ["Group 2"],
        loose: 0,
        refusal: null,
      },
      outermostClick: { selected: all, groups: ["Group 2"], loose: 0, refusal: null },
      ungrouped: {
        label: 'ungroup "Group 2"',
        selected: all,
        groups: ["Group 1"],
        loose: 1,
        refusal: null,
      },
      baseplateAgain: { selected: [BASEPLATE], groups: [], loose: 1, refusal: null },
    });
    expect({ moved, pasted, undone, firstGroupOnly, redone }).toEqual({
      moved: [
        `${BASEPLATE} 0,0 in none`,
        `${cottage} 0,40 in 0`,
        `${cottage} 200,40 in 0`,
      ].toSorted(),
      pasted: [
        `${BASEPLATE} 0,0 in none`,
        `${cottage} 0,-200 in none`,
        `${cottage} 0,40 in 0`,
        `${cottage} 200,-200 in none`,
        `${cottage} 200,40 in 0`,
      ].toSorted(),
      undone: ["place", "move", 'ungroup "Group 2"', 'group "Group 2"', 'group "Group 1"'],
      firstGroupOnly: {
        poses: [
          `${BASEPLATE} 0,0 in none`,
          `${cottage} 0,0 in 0`,
          `${cottage} 200,0 in 0`,
        ].toSorted(),
        groups: [{ id: 0, name: "Group 1" }],
      },
      redone: pasted,
    });
    expect({
      poses: groupedPoses(reopened.editor),
      groups: reopened.editor.dump().groups,
      clicked: groupedSelection(reopened.editor),
    }).toEqual({ poses: redone, groups, clicked: { selected: twoCottages, ...group1 } });
  }, 240_000);

  it("groups laid track with a user's own baseplate, refuses a click on any member while one is on a locked or hidden layer, naming the group, leaves the group out of a box selection and out of Select everything, and deleting the group then undoing gives every member its group back", async () => {
    const { editor, backend, container } = await startImportingEditor();
    const layers = container.get(LAYER_SERVICE);
    const created = layers.create("Scenery", "parts");
    if (!created.ok) throw new Error("the layer wasn't created");
    const scenery = created.value;
    const baseplate = await importUserFile(
      editor,
      "my-baseplate.ldr",
      userRoadFile("my-baseplate.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]),
    );
    const onBaseplate: Ground = [0, 1280];
    await placer(editor, backend)(baseplate, ...onBaseplate);
    expect(layers.setActiveLayer(BASE_LAYER_ID)).toEqual([]);
    editor.chooseItem(TRACK_ITEM_ID);
    dragTrack(editor, backend, [-24 * STUD, 0], [24 * STUD, 0]);
    const laid = laidGroups(editor);

    selectAt(editor, backend, 0, 0);
    const piece = selectedItems(editor);
    toggleAt(editor, backend, onBaseplate);
    editor.groupSelection(0);
    const groupedTrack = laidGroups(editor);
    selectAt(editor, backend, ...onBaseplate);
    const together = groupedSelection(editor);
    layers.setLocked(scenery, true);
    selectAt(editor, backend, 0, 0);
    const lockedClick = groupedSelection(editor);
    boxSelect(editor, backend, [-800, -400], [800, 1800]);
    const lockedBox = groupedSelection(editor);
    editor.selectAll();
    const lockedAll = groupedSelection(editor);
    layers.setLocked(scenery, false);
    layers.setVisible(scenery, false);
    selectAt(editor, backend, 0, 0);
    const hiddenClick = groupedSelection(editor);
    layers.setVisible(scenery, true);
    selectAt(editor, backend, 0, 0);
    editor.deleteSelection(0);
    const deleted = { poses: groupedPoses(editor), track: laidGroups(editor) };
    editor.undo(0);
    const restored = { poses: groupedPoses(editor), track: laidGroups(editor) };
    selectAt(editor, backend, 0, 0);

    const otherPieces = laid.slice(1).map(() => piece[0] ?? "");
    expect({
      pieces: laid.length > 1,
      laid: inFirstGroup(laid),
      grouped: inFirstGroup(groupedTrack),
      together,
    }).toEqual({
      pieces: true,
      laid: { inGroup: 0, loose: laid.length },
      grouped: { inGroup: 1, loose: laid.length - 1 },
      together: {
        selected: [baseplate, ...piece].toSorted(),
        groups: ["Group 1"],
        loose: 0,
        refusal: null,
      },
    });
    expect(lockedAll).toEqual(lockedBox);
    expect({ lockedClick, lockedBox, hiddenClick }).toEqual({
      lockedClick: {
        selected: [],
        groups: [],
        loose: 0,
        refusal: 'Group "Group 1" has parts on locked layer "Scenery"',
      },
      lockedBox: {
        selected: otherPieces,
        groups: [],
        loose: otherPieces.length,
        refusal:
          "1 part on locked layers left out. 1 part in groups with parts on locked or hidden layers left out.",
      },
      hiddenClick: {
        selected: [],
        groups: [],
        loose: 0,
        refusal: 'Group "Group 1" has parts on hidden layer "Scenery"',
      },
    });
    expect({ deleted, restored, reselected: groupedSelection(editor) }).toEqual({
      deleted: { poses: [], track: laid.slice(1) },
      restored: { poses: [`${baseplate} 0,1280 in 0`], track: groupedTrack },
      reselected: together,
    });
  }, 240_000);

  it("places a user's own model and selects it from the keyboard alone: the arrows walk a cursor over the lattice that the ghost follows, Enter places at the cursor and selects what stands there, ] and [ step through placements, and Esc hides the cursor before it drops the part", async () => {
    const { editor, backend, container, frame } = await startImportingEditor();
    const input = container.get(INPUT_CONTROLLER);
    const baseplate = await importUserFile(
      editor,
      "my-baseplate.ldr",
      userRoadFile("my-baseplate.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]),
    );
    await placer(editor, backend)(baseplate, 0, 0);
    const brick = await importUserFile(
      editor,
      "my-brick.ldr",
      usersBricks("my-brick.ldr", ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat"]),
    );
    await chosen(editor, brick);
    const press = (key: string, shiftKey = false) =>
      input.keyDown({
        key,
        ctrlKey: false,
        metaKey: false,
        shiftKey,
        altKey: false,
        repeat: false,
        composing: false,
        timeStampMs: 0,
        focus: LAYOUT_FOCUS,
      });
    const cursor = () => editor.snapshot().keyboardCursor;
    const walkTo = (x: number, z: number) => {
      for (let guard = 0; guard < 100; guard++) {
        const at = cursor();
        if (!at || (at.x === x && at.z === z)) return;
        if (at.x !== x) press(at.x < x ? "ArrowRight" : "ArrowLeft");
        else press(at.z < z ? "ArrowDown" : "ArrowUp");
      }
    };

    const firstPress = press("ArrowRight");
    const shown = cursor();
    if (!shown) throw new Error("the first arrow showed no cursor");
    press("ArrowRight");
    press("ArrowRight");
    press("ArrowDown", true);
    const moved = cursor();
    const hover = await settledHover(editor, frame);
    const enter = press("Enter");
    await queueSettled(editor);
    const placedBrick = editor
      .dump()
      .placements.refId.map((ref, i) => ({ ref, i }))
      .filter(({ ref }) => editor.dump().refs[ref] === brick)
      .map(({ i }) => [editor.dump().placements.x[i], editor.dump().placements.z[i]]);
    press("Escape");
    const afterFirstEscape = { cursor: cursor(), mode: editor.snapshot().mode };
    press("Escape");
    const afterSecondEscape = { cursor: cursor(), mode: editor.snapshot().mode };
    press("ArrowUp");
    walkTo(moved?.x ?? 0, moved?.z ?? 0);
    press("Enter");
    const selected = editor.snapshot().selection?.primary.item ?? null;
    press("]");
    const next = editor.snapshot().selection?.primary.item ?? null;
    press("[");
    const back = editor.snapshot().selection?.primary.item ?? null;

    expect({
      firstPress,
      moved,
      ghost: hover && [hover.x, hover.z],
      enter,
      placedBrick,
      afterFirstEscape,
      afterSecondEscape,
      selected,
      next,
      back,
    }).toEqual({
      firstPress: "editor",
      moved: { x: shown.x + 2 * STUD, z: shown.z + 8 * STUD },
      ghost: [shown.x + 2 * STUD, shown.z + 8 * STUD],
      enter: "editor",
      placedBrick: [[shown.x + 2 * STUD, shown.z + 8 * STUD]],
      afterFirstEscape: { cursor: null, mode: "place" },
      afterSecondEscape: { cursor: null, mode: "select" },
      selected: brick,
      next: baseplate,
      back: brick,
    });
  }, 240_000);

  it("picks only track, only models or one layer in a box, in Select everything and on a click, takes everything past a dragged line, and a leftward box takes what it touches where a rightward one needs it fully inside", async () => {
    const { editor, backend, container } = await startImportingEditor();
    const layers = container.get(LAYER_SERVICE);
    const created = layers.create("Scenery", "parts");
    if (!created.ok) throw new Error("the layer wasn't created");
    const scenery = created.value;
    const baseplate = await importUserFile(
      editor,
      "my-baseplate.ldr",
      userRoadFile("my-baseplate.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]),
    );
    const onBaseplate: Ground = [0, 1280];
    await placer(editor, backend)(baseplate, ...onBaseplate);
    expect(layers.setActiveLayer(BASE_LAYER_ID)).toEqual([]);
    editor.chooseItem(TRACK_ITEM_ID);
    dragTrack(editor, backend, [-24 * STUD, 0], [24 * STUD, 0]);
    const picked = (): ReadonlyArray<string> =>
      (editor.snapshot().selection?.members ?? [])
        .map((member) =>
          member.kind === "track" ? `${member.item} ${member.centreX}` : member.item,
        )
        .toSorted();
    const boxed = (from: Ground, to: Ground, filter: Partial<SelectionFilter> = {}) => {
      editor.setSelectionFilter({ ...ANY_SELECTION, ...filter });
      const { inside } = boxSelect(editor, backend, from, to);
      return { rule: inside?.kind === "box" ? inside.rule : null, picked: picked() };
    };
    const filtered = (filter: Partial<SelectionFilter>) =>
      boxed([-800, -400], [800, 1800], filter).picked;
    const clicked = (filter: Partial<SelectionFilter>, at: Ground) => {
      editor.setSelectionFilter({ ...ANY_SELECTION, ...filter });
      return selectAt(editor, backend, ...at)?.item ?? null;
    };
    const everything = filtered({});
    const track = everything.filter((member) => member !== baseplate);
    const eastOf100 = track.filter((member) => Number(member.split(" ").at(-1)) > 100);
    editor.setSelectionFilter({ ...ANY_SELECTION, kinds: "track" });
    editor.selectAll();
    const allTrack = picked();

    expect({
      laid: track.length > 1 && eastOf100.length > 0 && eastOf100.length < track.length,
      trackOnly: filtered({ kinds: "track" }),
      modelsOnly: filtered({ kinds: "models" }),
      onScenery: filtered({ layer: scenery }),
      onBase: filtered({ layer: BASE_LAYER_ID }),
      allTrack,
      trackClickOnBaseplate: clicked({ kinds: "track" }, onBaseplate),
      modelsClickOnTrack: clicked({ kinds: "models" }, [0, 0]),
      clickOnBaseplate: clicked({}, onBaseplate),
      pastLineSouth: boxed([0, 600], [0, 900], { shape: "side" }),
      pastLineNorth: boxed([0, 600], [0, 300], { shape: "side" }),
      pastLineEast: boxed([100, 600], [400, 600], { shape: "side", kinds: "track" }),
      tooShort: boxed([0, 600], [0, 610], { shape: "side" }),
      rightwardPart: boxed([-100, 1100], [100, 1500]),
      leftwardPart: boxed([100, 1100], [-100, 1500]),
    }).toEqual({
      laid: true,
      trackOnly: track,
      modelsOnly: [baseplate],
      onScenery: [baseplate],
      onBase: track,
      allTrack: track,
      trackClickOnBaseplate: null,
      modelsClickOnTrack: null,
      clickOnBaseplate: baseplate,
      pastLineSouth: { rule: "side", picked: [baseplate] },
      pastLineNorth: { rule: "side", picked: track },
      pastLineEast: { rule: "side", picked: eastOf100 },
      tooShort: { rule: "side", picked: [] },
      rightwardPart: { rule: "inside", picked: [] },
      leftwardPart: { rule: "touching", picked: [baseplate] },
    });
  }, 240_000);

  it("drops a layer filter once its layer is gone, so Ctrl+A selects everything again: after Undo takes the layer back, and after opening another world, even one with a layer of the same id", async () => {
    const { editor, backend, container } = await startImportingEditor();
    const layers = container.get(LAYER_SERVICE);
    const input = container.get(INPUT_CONTROLLER);
    const baseplate = await importUserFile(
      editor,
      "my-baseplate.ldr",
      userRoadFile("my-baseplate.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]),
    );
    await placer(editor, backend)(baseplate, 0, 1280);
    editor.chooseItem(TRACK_ITEM_ID);
    dragTrack(editor, backend, [-24 * STUD, 0], [24 * STUD, 0]);
    editor.chooseItem(null);
    const picked = (): ReadonlyArray<string> =>
      (editor.snapshot().selection?.members ?? [])
        .map((member) =>
          member.kind === "track" ? `${member.item} ${member.centreX}` : member.item,
        )
        .toSorted();
    const selectAll = (): ReadonlyArray<string> => {
      input.keyDown({
        key: "a",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        repeat: false,
        composing: false,
        timeStampMs: 0,
        focus: LAYOUT_FOCUS,
      });
      return picked();
    };
    const filterLayer = () => editor.snapshot().selectionFilter.layer;
    const everything = selectAll();
    const created = layers.create("Scenery", "parts");
    if (!created.ok) throw new Error("the layer wasn't created");
    const scenery = created.value;
    editor.setSelectionFilter({ ...ANY_SELECTION, layer: scenery });
    const onEmptyLayer = { layer: filterLayer(), picked: selectAll() };
    editor.undo(0);
    const afterUndo = { layer: filterLayer(), picked: selectAll() };

    editor.redo(0);
    await vi.waitFor(() => expect(editor.snapshot().world?.save).toBe("saved"));
    const first = editor.snapshot().world?.id;
    if (!first) throw new Error("no current world");
    editor.setSelectionFilter({ ...ANY_SELECTION, layer: scenery });
    expect(await editor.newWorld("Second")).toBe(true);
    const inSecond = filterLayer();
    const trees = layers.create("Trees", "parts");
    if (!trees.ok) throw new Error("the second world's layer wasn't created");
    editor.setSelectionFilter({ ...ANY_SELECTION, layer: trees.value });
    expect(await editor.openWorld(first)).toBe(true);
    const reopened = {
      sameId: trees.value === scenery,
      sceneryBack: layers.table().layer(scenery)?.name ?? null,
      layer: filterLayer(),
      picked: selectAll(),
    };

    expect(everything.length).toBeGreaterThan(1);
    expect({ onEmptyLayer, afterUndo, inSecond, reopened }).toEqual({
      onEmptyLayer: { layer: scenery, picked: [] },
      afterUndo: { layer: null, picked: everything },
      inSecond: null,
      reopened: { sameId: true, sceneryBack: "Scenery", layer: null, picked: everything },
    });
  }, 240_000);

  it("draws a layer's models and track only while the layer is shown: hiding it, Undo, Redo and showing it again each draw the layout as it was before that layer's parts were placed, or with them", async () => {
    const { editor, backend, container } = await startImportingEditor();
    const layers = container.get(LAYER_SERVICE);
    const baseplate = await importUserFile(
      editor,
      "my-baseplate.ldr",
      userRoadFile("my-baseplate.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]),
    );
    editor.chooseItem(TRACK_ITEM_ID);
    dragTrack(editor, backend, [-24 * STUD, 0], [24 * STUD, 0]);
    editor.chooseItem(null);
    const withoutScenery = drawnChunks(backend);

    const created = layers.create("Scenery", "parts");
    if (!created.ok) throw new Error("the layer wasn't created");
    const scenery = created.value;
    await placer(editor, backend)(baseplate, 0, 1280);
    editor.chooseItem(TRACK_ITEM_ID);
    dragTrack(editor, backend, [-24 * STUD, -1280], [24 * STUD, -1280]);
    editor.chooseItem(null);
    const withScenery = drawnChunks(backend);

    expect(layers.setVisible(scenery, false)).toEqual([]);
    const hidden = drawnChunks(backend);
    editor.undo(0);
    const shownByUndo = drawnChunks(backend);
    editor.redo(0);
    const hiddenByRedo = drawnChunks(backend);
    expect(layers.setVisible(scenery, true)).toEqual([]);
    const shown = drawnChunks(backend);

    expect(withScenery).not.toBe(withoutScenery);
    expect({ hidden, shownByUndo, hiddenByRedo, shown }).toEqual({
      hidden: withoutScenery,
      shownByUndo: withScenery,
      hiddenByRedo: withoutScenery,
      shown: withScenery,
    });
  }, 240_000);

  it("a command-palette pick of a copy whose group has a part on a locked layer frames that copy and keeps the note saying it was left out", async () => {
    const { editor, backend, container } = await startImportingEditor();
    const camera = container.get(EDITOR_CAMERA);
    const layers = container.get(LAYER_SERVICE);
    const created = layers.create("Scenery", "parts");
    if (!created.ok) throw new Error("the layer wasn't created");
    const plate = await importUserFile(
      editor,
      "my-baseplate.ldr",
      userRoadFile("my-baseplate.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]),
    );
    await placer(editor, backend)(plate, 0, 1280);
    expect(layers.setActiveLayer(BASE_LAYER_ID)).toEqual([]);
    await placer(editor, backend)(plate, 0, -1280);
    editor.chooseItem(null);
    const [picked] = editor.placedCopies(new Set([plate])).toSorted((a, b) => a.z - b.z);
    if (!picked) throw new Error("no copy offered");
    const framed = () => {
      camera.frame(0);
      camera.frame(1000);
      return camera.target();
    };
    pickPlacement(editor, camera, picked.key);
    const alone = framed();
    selectAt(editor, backend, 0, 1280);
    toggleAt(editor, backend, [0, -1280]);
    editor.groupSelection(0);
    layers.setLocked(created.value, true);
    runEditorAction(editor, camera, "select-tool", 0);
    camera.fitAll();
    const away = framed();

    pickPlacement(editor, camera, picked.key);

    expect({ moved: away.z !== alone.z, ...groupedSelection(editor), target: framed() }).toEqual({
      moved: true,
      selected: [],
      groups: [],
      loose: 0,
      refusal: "1 part in groups with parts on locked or hidden layers left out.",
      target: alone,
    });
  }, 240_000);
});

function storingEditor(factory: IDBFactory) {
  return startEditor([USER_BRICK], new BundleDirectoryFetcher(), [USER_BRICK], (bound) => {
    bound
      .rebind(MODEL_IMPORTER)
      .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
    bound.rebind(INDEXED_DB).toConstantValue(factory);
  });
}

function deleteDatabase(factory: IDBFactory, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(name);
    request.addEventListener("success", () => resolve());
    request.addEventListener("error", () => reject(request.error));
  });
}

it("stores the whole world again from the open tab, with the user's own model it places, when the browser has cleared the stored copy, instead of saving only the changed shard, and says so", async () => {
  const factory = new IDBFactory();
  const { editor, backend } = await storingEditor(factory);
  const cottage = await importUserFile(
    editor,
    "my-cottage.mpd",
    userFileWithOwnPart("my-cottage.mpd", CC_BY_4),
  );
  const place = placer(editor, backend);
  await place(BASEPLATE, 0, 1280);
  await place(cottage, -200, 1280);
  await place(BASEPLATE, 10_240, 1280);
  await vi.waitFor(() =>
    expect(editor.snapshot().world).toMatchObject({ save: "saved", placements: 3 }),
  );
  const name = editor.snapshot().world?.name;
  for (const { name: stored } of await factory.databases()) {
    if (stored !== undefined && stored !== "brr-assets") await deleteDatabase(factory, stored);
  }

  await place(BASEPLATE, 0, 3200);
  await vi.waitFor(() =>
    expect(editor.snapshot().world).toMatchObject({ save: "saved", placements: 4 }),
  );
  const told = editor.snapshot().fileError;
  const edited = layeredPoses(editor);
  const reopened = await storingEditor(factory);
  await vi.waitFor(() => expect(reopened.editor.snapshot().placements).toBe(4), {
    timeout: 60_000,
  });

  expect({ told, reopened: layeredPoses(reopened.editor) }).toEqual({
    told: `This browser cleared the saved copy of ${name}. It's saved again from this tab. Export a .brr.zip to keep a copy outside the browser.`,
    reopened: edited,
  });
}, 240_000);

function clickGround(editor: IEditor, backend: AimedBackend, x: number, z: number) {
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
}

describe("kits", () => {
  it("saves a user's own baseplate, models and laid track as a kit, places it as one new group in one undo step at its saved relative poses with its track joining the laid run end to end, refuses it where its own parts would overlap or when its models are held up only from outside, and reopens with the kit's group kept", async () => {
    const factory = new IDBFactory();
    const { editor, backend, catalog } = await storingEditor(factory);
    await loadCatalogItem(catalog, HELD_BRICK);
    const brick = HELD_BRICK;
    const baseplate = await importUserFile(
      editor,
      "my-baseplate.ldr",
      userRoadFile("my-baseplate.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]),
    );
    const cottage = await importUserFile(
      editor,
      "my-cottage.mpd",
      userFileWithOwnPart("my-cottage.mpd", CC_BY_4),
    );
    const place = placer(editor, backend);
    await place(baseplate, 0, 1280);
    await place(cottage, -200, 1280);
    for (const x of [0, 200, 0, 200]) await place(brick, x, 1280);
    editor.chooseItem(TRACK_ITEM_ID);
    dragTrack(editor, backend, [-40 * STUD, 0], [40 * STUD, 0]);
    const laid = editor.dump().laidTrack.length;
    const [west, east] = editor
      .dump()
      .trackEnds.map((end) => end.xLdu)
      .toSorted((a, b) => a - b);
    if (west === undefined || east === undefined) throw new Error("the run has no two open ends");
    const start = layeredPoses(editor);

    selectAt(editor, backend, 0, 1280);
    toggleAt(editor, backend, [200, 1280]);
    const stackedOnly = selectedItems(editor);
    const outside = await editor.saveKit("Two bricks", "personal");
    const outsideError = editor.snapshot().fileError;
    const boxed = boxSelect(editor, backend, [-1000, -400], [1000, 1800]).selected;
    const pivot = editor.snapshot().selection?.pivotStuds;
    if (!pivot) throw new Error("the selection has no pivot");
    const listedParts = editor.bomInput({ kind: "selection" }).counter.total();
    expect(await editor.saveKit("Brick siding", "personal")).not.toBeNull();
    const [kit] = editor.snapshot().kits;
    if (!kit) throw new Error("the kit wasn't listed");
    const kitFile = await editor.exportKit(kit.id);
    const member = await storingEditor(new IDBFactory());
    if (!kitFile || !(await member.editor.addKitFile(kitFile.bytes))) {
      throw new Error(`the kit file wasn't added: ${member.editor.snapshot().fileError}`);
    }
    const [clubKit] = member.editor.snapshot().kits;

    expect(await editor.placeKit(kit.id)).toBe(true);
    clickGround(editor, backend, pivot.x * STUD, pivot.z * STUD);
    const overlap = { refusal: editor.snapshot().selectionRefusal, poses: layeredPoses(editor) };
    const run = east - west;
    clickGround(editor, backend, pivot.x * STUD + run, pivot.z * STUD);
    const placed = {
      label: editor.snapshot().history.undoLabel,
      poses: groupedPoses(editor),
      track: laidGroups(editor),
      ends: editor
        .dump()
        .trackEnds.map((end) => end.xLdu)
        .toSorted((a, b) => a - b),
      groups: editor.dump().groups,
      selected: groupedSelection(editor),
    };
    const copies = layeredPoses(editor).filter((pose) => !start.includes(pose));
    editor.undo(0);
    const undone = {
      poses: layeredPoses(editor),
      track: laidGroups(editor).length,
      groups: editor.dump().groups,
    };
    editor.redo(0);
    await vi.waitFor(() =>
      expect(editor.snapshot().world).toMatchObject({ save: "saved", placements: 12 }),
    );
    const reopened = await storingEditor(factory);
    await vi.waitFor(() => expect(reopened.editor.snapshot().placements).toBe(12), {
      timeout: 60_000,
    });
    selectAt(reopened.editor, reopened.backend, run - 200, 1280);

    const shifted = (pose: string) =>
      pose.replace(/ (-?\d+),/u, (_, x: string) => ` ${Number(x) + run},`);
    expect({ clubParts: clubKit?.parts, listedParts }).toEqual({
      clubParts: kit.parts,
      listedParts: (kit.parts ?? 0) + laid,
    });
    expect({ kit, stackedOnly, outside, outsideError }).toEqual({
      kit: {
        id: kit.id,
        name: "Brick siding",
        library: "personal",
        placements: 6,
        track: laid,
        parts: expect.any(Number),
      },
      stackedOnly: [brick, brick],
      outside: null,
      outsideError: `saving the kit failed: ${USER_BRICK}: isn't joined to the kit's other models and doesn't stand on the table, so placing the kit couldn't check what holds it up. Take in what it rests on, or save it as a kit of its own`,
    });
    expect(overlap.poses).toEqual(start);
    expect(overlap.refusal).toMatch(/^Can't place the kit here\. /u);
    expect({ copies: copies.toSorted(), ...placed, poses: placed.poses.length }).toEqual({
      copies: start.map(shifted).toSorted(),
      label: "place",
      poses: 12,
      track: [
        ...Array.from({ length: laid }, () => null),
        ...Array.from({ length: laid }, () => 0),
      ],
      ends: [west, east + run],
      groups: [{ id: 0, name: "Brick siding" }],
      selected: { selected: boxed, groups: ["Brick siding"], loose: 0, refusal: null },
    });
    expect(placed.poses.filter((pose) => pose.endsWith(" in 0"))).toHaveLength(6);
    expect(undone).toEqual({ poses: start, track: laid, groups: [] });
    expect({
      poses: groupedPoses(reopened.editor),
      groups: reopened.editor.dump().groups,
      clicked: groupedSelection(reopened.editor).groups,
    }).toEqual({ poses: placed.poses, groups: placed.groups, clicked: ["Brick siding"] });
  }, 240_000);
});

const MODULE_FILE = "my-module.ldr";
const SHED_FILE = "my-shed.ldr";
const PIN_FILE = "my-pin.ldr";
const MY_RED_PIN = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 2780.dat\n";
const BRICK_SOUTH = "1 4 0 0 -20 1 0 0 0 1 0 0 0 1 3001.dat";
const BRICK_NORTH = "1 4 0 0 20 1 0 0 0 1 0 0 0 1 3001.dat";
const BRICK_ON_SOUTH = "1 14 0 -24 -20 1 0 0 0 1 0 0 0 1 3001.dat";
const PLATE_NORTH = "1 4 0 16 20 1 0 0 0 1 0 0 0 1 3020.dat";

function membersModule(name: string, author: string | null, parts: ReadonlyArray<string>) {
  return new TextEncoder().encode(
    [
      `0 ${name}, a club member's own module`,
      `0 Name: ${name}`,
      ...(author === null ? [] : [`0 Author: ${author}`]),
      `0 !LICENSE ${CC_BY_4}`,
      ...parts,
      "",
    ].join("\n"),
  );
}

function startModuleEditor() {
  return startEditor([USER_BRICK], new BundleDirectoryFetcher(), [USER_BRICK], (bound) => {
    const loader = bound.get(PART_BUNDLE_LOADER);
    bound
      .rebind(MODEL_IMPORTER)
      .toConstantValue(
        new CrashingImporter(new InThreadModelImporter(loader, servedConnectors(loader))),
      );
    bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  });
}

describe("replacing an updated module", () => {
  it("offers to replace the placed copies of a newly imported file with the same name and author, never another author's file of that name, replaces each copy the new file can stand in at its pose as one undo step, keeps and names a copy whose rider it would leave floating, even a rider bridging it to a copy it doesn't touch, or overlap, and says when no author is stated", async () => {
    const { editor, backend, catalog } = await startModuleEditor();
    await loadCatalogItem(catalog, HELD_BRICK);
    const old = await importUserFile(
      editor,
      MODULE_FILE,
      membersModule(MODULE_FILE, "Alice Example", [BRICK_SOUTH, BRICK_NORTH]),
    );
    const bobs = await importUserFile(
      editor,
      MODULE_FILE,
      membersModule(MODULE_FILE, "Bob Example", [BRICK_SOUTH, BRICK_NORTH]),
    );
    const shed = await importUserFile(
      editor,
      SHED_FILE,
      membersModule(SHED_FILE, null, [BRICK_SOUTH]),
    );
    const place = placer(editor, backend);
    await place(BASEPLATE, 0, 1280);
    for (const x of [0, 400, 800]) await place(old, x, 0);
    await place(old, 0, 1280);
    editor.setPlacementMode("precise");
    for (const x of [1600, 1680, 2400, 2520]) await place(old, x, 640);
    editor.setPlacementMode("assist");
    await place(bobs, 1200, 0);
    await place(shed, 1600, 0);
    await place(HELD_BRICK, 400, -20);
    await place(HELD_BRICK, 800, 20);
    await place(HELD_BRICK, 1640, 620);
    await place(HELD_BRICK, 2460, 620);
    editor.chooseItem(null);
    const before = posesOf(editor);
    const depth = editor.snapshot().history.undoDepth;

    const updated = await importUserFile(
      editor,
      MODULE_FILE,
      membersModule(MODULE_FILE, "Alice Example", [BRICK_SOUTH, BRICK_ON_SOUTH, PLATE_NORTH]),
    );
    const offered = editor.snapshot().modelImport?.replaces;
    const heldBefore = editor.snapshot().activeItem;
    editor.replacePlacedCopies(updated, 0);
    const outcome = editor.snapshot().modelImport;
    const heldAfter = editor.snapshot().activeItem;
    const replaced = posesOf(editor);
    const history = editor.snapshot().history;
    editor.undo(0);
    const undone = posesOf(editor);
    editor.redo(0);
    const redone = posesOf(editor);
    await importUserFile(
      editor,
      SHED_FILE,
      membersModule(SHED_FILE, null, [BRICK_SOUTH, BRICK_ON_SOUTH]),
    );
    const shedOffer = editor.snapshot().modelImport?.replaces;

    const swapped = (pose: string) =>
      [`${old} 0,0 `, `${old} 0,1280 `, `${old} 1600,640 `, `${old} 2400,640 `].some((copy) =>
        pose.startsWith(copy),
      )
        ? pose.replace(old, updated)
        : pose;
    expect(offered).toEqual({ name: MODULE_FILE, copies: 8, authorStated: true });
    expect(outcome?.replaces).toBeUndefined();
    const floating = expect.stringMatching(
      /rests on it or connects through it, and the new .* wouldn't hold/u,
    );
    expect(outcome?.replaced).toEqual({
      name: MODULE_FILE,
      replaced: 4,
      kept: [
        { label: MODULE_FILE, x: 400, z: 0, reason: floating },
        { label: MODULE_FILE, x: 800, z: 0, reason: expect.stringContaining("overlap") },
        { label: MODULE_FILE, x: 1680, z: 640, reason: floating },
        { label: MODULE_FILE, x: 2520, z: 640, reason: floating },
      ],
    });
    expect({ heldBefore, heldAfter }).toEqual({ heldBefore: updated, heldAfter: null });
    expect(outcome && modelImportText(outcome)).toContain(
      `Replaced 4 placed copies of ${MODULE_FILE} with the updated file, listed as ${MODULE_FILE} (3) · Alice Example. Left 4 as they were: ${MODULE_FILE} at x 400, z 0: `,
    );
    expect(replaced).toEqual(before.map(swapped).toSorted());
    expect({ label: history.undoLabel, depth: history.undoDepth }).toEqual({
      label: "replace 4 placed copies",
      depth: depth + 1,
    });
    expect({ undone, redone }).toEqual({ undone: before, redone: replaced });
    expect(shedOffer && replaceOfferText(shedOffer)).toBe(
      `Replace 1 placed copy of ${SHED_FILE} (author not stated)`,
    );
  }, 240_000);

  it("never keeps a copy for the old version of a copy already replaced, which would lose its last mate only because the copy it hangs from is being replaced too", async () => {
    const { editor, backend } = await startModuleEditor();
    const pillars = await importUserFile(
      editor,
      "my-pillars.ldr",
      usersBricks(
        "my-pillars.ldr",
        [-80, 80].flatMap((x) =>
          [0, 1, 2, 3].map((level) => `1 4 ${x} ${-24 * level} 0 0 0 1 0 1 0 -1 0 0 3001.dat`),
        ),
      ),
    );
    const prop = await importUserFile(
      editor,
      "my-prop.ldr",
      usersBricks(
        "my-prop.ldr",
        [0, 1, 2].map((level) => `1 4 0 ${-24 * level} 0 1 0 0 0 1 0 0 0 1 3001.dat`),
      ),
    );
    const old = await importUserFile(
      editor,
      MODULE_FILE,
      membersModule(MODULE_FILE, "Alice Example", ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"]),
    );
    const place = placer(editor, backend);
    editor.setPlacementMode("precise");
    await place(pillars, 1660, 640);
    await place(prop, 1840, 640);
    for (const x of [1820, 1760, 1600]) await place(old, x, 640);
    editor.chooseItem(null);
    selectAt(editor, backend, 1870, 640);
    editor.deleteSelection(0);
    const before = posesOf(editor);

    const updated = await importUserFile(
      editor,
      MODULE_FILE,
      membersModule(MODULE_FILE, "Alice Example", ["1 4 -20 0 0 1 0 0 0 1 0 0 0 1 3003.dat"]),
    );
    editor.replacePlacedCopies(updated, 0);

    expect(before).toEqual(
      [
        `${old} 1600,640 y12`,
        `${old} 1760,640 y12`,
        `${old} 1820,640 y9`,
        `${pillars} 1660,640 y0`,
      ].toSorted(),
    );
    expect(editor.snapshot().modelImport?.replaced).toEqual({
      name: MODULE_FILE,
      replaced: 3,
      kept: [],
    });
    expect(posesOf(editor)).toEqual(
      [
        `${pillars} 1660,640 y0`,
        `${updated} 1580,640 y12`,
        `${updated} 1740,640 y12`,
        `${updated} 1800,640 y9`,
      ].toSorted(),
    );
  }, 240_000);

  it("keeps the stud check's failure in the import's line when its placed copies were replaced while the studs were still being checked", async () => {
    const { editor, backend, container } = await startModuleEditor();
    const importer = container.get(MODEL_IMPORTER);
    if (!(importer instanceof CrashingImporter))
      throw new Error("the crashing importer isn't bound");
    const old = await importUserFile(
      editor,
      MODULE_FILE,
      membersModule(MODULE_FILE, "Alice Example", [BRICK_SOUTH, BRICK_NORTH]),
    );
    const place = placer(editor, backend);
    for (const x of [0, 400]) await place(old, x, 0);
    importer.hangAfterPlacing();
    expect(
      await editor.importModelFile({
        name: MODULE_FILE,
        bytes: membersModule(MODULE_FILE, "Alice Example", [
          BRICK_SOUTH,
          BRICK_NORTH,
          BRICK_ON_SOUTH,
        ]),
      }),
    ).toBe(true);
    const checking = editor.snapshot().modelImport;
    editor.replacePlacedCopies(checking?.item ?? "", 0);
    const accepted = editor.snapshot().modelImport;
    importer.crash();
    await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
    const failed = editor.snapshot().modelImport;

    const replacedLine = `Replaced 2 placed copies of ${MODULE_FILE} with the updated file, listed as ${MODULE_FILE} (2) · Alice Example.`;
    expect({ status: checking?.status, offered: checking?.replaces?.copies }).toEqual({
      status: "checking",
      offered: 2,
    });
    expect(accepted?.replaced).toEqual({ name: MODULE_FILE, replaced: 2, kept: [] });
    expect({
      checking: accepted && modelImportText(accepted),
      failed: failed && modelImportText(failed),
      warns: failed && modelImportWarns(failed),
    }).toEqual({
      checking: `${MODULE_FILE} added, checking studs. ${replacedLine}`,
      failed: `${MODULE_FILE} added, stud check failed: ${WORKER_CRASH}. ${replacedLine}`,
      warns: true,
    });
  }, 240_000);

  it("lets go of the imported file's seating copy, which the editor held in its place over a builder's own post, when its placed copies are replaced", async () => {
    const { editor, backend } = await startModuleEditor();
    const encoder = new TextEncoder();
    const post = await importUserFile(
      editor,
      "my-technic-post.ldr",
      encoder.encode(MY_TECHNIC_POST),
    );
    const pin = await importUserFile(editor, PIN_FILE, encoder.encode(MY_PIN));
    const place = placer(editor, backend);
    await place(post, 0, 0);
    await place(pin, 800, 0);
    selectAt(editor, backend, 0, 0);
    const box = selectedBox(editor);

    const updated = await importUserFile(editor, PIN_FILE, encoder.encode(MY_RED_PIN));
    const offered = editor.snapshot().modelImport?.replaces;
    await chosen(editor, updated);
    for (
      let press = 0;
      press < QUARTER_TURN_STEPS && editor.snapshot().ghostRot !== HALF_TURN;
      press++
    ) {
      editor.rotate(0, 1);
    }
    backend.aim(box.maxX, (box.minZ + box.maxZ) / 2);
    editor.pointerMove(0, 0);
    await vi.waitFor(() => expect(editor.snapshot().activeItem).not.toBe(updated), {
      timeout: 60_000,
    });
    await settledChoice(editor);
    const seatingCopy = editor.snapshot().activeItem;
    editor.replacePlacedCopies(updated, 0);

    expect(offered).toEqual({ name: PIN_FILE, copies: 1, authorStated: false });
    expect(seatingCopy).toMatch(/^import:/u);
    expect(seatingCopy).not.toBe(updated);
    expect(editor.snapshot().modelImport?.replaced).toEqual({
      name: PIN_FILE,
      replaced: 1,
      kept: [],
    });
    expect({
      held: editor.snapshot().activeItem,
      pending: editor.snapshot().pendingItem,
    }).toEqual({ held: null, pending: null });
  }, 240_000);
});

it("lists a user's own file in the catalog by its name when a fresh editor reopens the world that places it", async () => {
  const repository = new MemoryRepository();
  const saving = await startImportingEditor(() => repository);
  const cottage = await importUserFile(
    saving.editor,
    "my-cottage.mpd",
    userFileWithOwnPart("my-cottage.mpd", CC_BY_4),
  );
  await placer(saving.editor, saving.backend)(cottage, 0, 0);
  await vi.waitFor(() => expect(repository.storedPlacements()).toBe(1));

  const reopened = await startImportingEditor(() => repository);

  expect(posesOf(reopened.editor)).toEqual(posesOf(saving.editor));
  expect(
    reopened.editor
      .snapshot()
      .catalog.filter((item) => item.id === cottage)
      .map((item) => item.label),
  ).toEqual(["my-cottage.mpd"]);
}, 240_000);

const USERS_LAYOUT = [
  "0 FILE brick-layout.ldr",
  "0 A user's layout of three towers and a brick on one of them",
  "0 Author: lug-layout test",
  "1 4 0 -48 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 16 100 0 20 0 0 1 0 1 0 -1 0 0 tower.ldr",
  "1 16 -100 -4 0 1 0 0 0 1 0 0 0 1 tower.ldr",
  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 tower.ldr",
  "0 FILE tower.ldr",
  "1 1 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 2 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "",
].join("\n");

function placedPartFrames(editor: IEditor, catalog: IPlaceableCatalog): ReadonlyArray<string> {
  const { placements } = editor.dump();
  const frames = placements.refId.flatMap((refId, i) => {
    const placeable = catalog.placeables()[refId];
    if (!placeable || placements.rot[i] !== 0) throw new Error(`placement ${i} isn't unturned`);
    const { count, matrices } = placeable.partTransforms;
    return Array.from({ length: count }, (_, k) => {
      const m = matrices.subarray(k * INSTANCE_MATRIX_FLOATS, (k + 1) * INSTANCE_MATRIX_FLOATS);
      const at: readonly [number, number, number] = [
        (placements.x[i] ?? 0) + (m[3] ?? 0),
        (placements.yPlates[i] ?? 0) * PLATE_LDU + (m[7] ?? 0),
        (placements.z[i] ?? 0) + (m[11] ?? 0),
      ];
      return { turn: [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]].join(" "), at };
    });
  });
  frames.sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1] || a.at[2] - b.at[2]);
  const [origin] = frames;
  return frames.map(
    ({ turn, at }) => `${turn} at ${at.map((v, axis) => v - (origin?.at[axis] ?? 0)).join(" ")}`,
  );
}

it("imports an LDraw file's top-level submodels as separate placements held as laid out, places them where the file puts them, and leaves out one that doesn't sit at whole plates", async () => {
  const { editor, backend, catalog } = await startImportingEditor();
  const notices = new Set<string>();
  const stopWatching = editor.subscribe(() => {
    const shown = editor.snapshot().modelImport;
    if (shown) notices.add(`${shown.file} ${shown.status}`);
  });

  const held = await editor.importLayoutFile({
    name: "brick-layout.ldr",
    bytes: new TextEncoder().encode(USERS_LAYOUT),
  });
  stopWatching();
  const notice = editor.snapshot().modelImport;
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  backend.aim(OPEN_TABLE_X, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);

  expect(held).toBe(true);
  expect([...notices]).toEqual(["brick-layout.ldr importing", "brick-layout.ldr held"]);
  expect(notice).toMatchObject({
    file: "brick-layout.ldr",
    status: "held",
    reason:
      "Left out: tower.ldr (2) · lug-layout test: its height isn't a whole number of plates from brick-layout.ldr's.",
  });
  expect(editor.snapshot()).toMatchObject({ placements: 3, refusedClicks: 0 });
  expect([...editor.dump().placements.yPlates].toSorted()).toEqual([0, 0, 6]);
  expect(placedPartFrames(editor, catalog)).toEqual([
    "1 0 0 0 1 0 0 0 1 at 0 0 0",
    "1 0 0 0 1 0 0 0 1 at 0 24 0",
    "1 0 0 0 1 0 0 0 1 at 0 48 0",
    "0 0 -1 0 1 0 1 0 0 at 100 0 -20",
    "0 0 -1 0 1 0 1 0 0 at 100 24 -20",
  ]);
}, 240_000);

function drawTable(
  editor: IEditor,
  backend: AimedBackend,
  from: readonly [number, number],
  to: readonly [number, number],
): void {
  editor.setTableTool(true);
  backend.aim(...from);
  editor.dragStart(0, 0);
  backend.aim(...to);
  editor.dragMove(0, 0);
  editor.dragEnd(0, 0, 0);
  editor.setTableTool(false);
}

async function checkedPlan(plans: IPlanService) {
  const active = plans.activePlanId() ?? "";
  await vi.waitFor(() => expect(plans.unmeasuredCount(active)).toBe(0), { timeout: 60_000 });
  return {
    plans: planWithoutIds(plans),
    active: plans.plans().find((plan) => plan.id === active)?.name,
    inside: plans.insideCount(active),
    issues: plans
      .issues(active)
      .map(({ rule, severity, message }) => ({ rule, severity, message })),
  };
}

const EMPTY_WORLD_STAGE = { minX: -CHUNK_LDU, minZ: -CHUNK_LDU, maxX: CHUNK_LDU, maxZ: CHUNK_LDU };
const STAGE_BORDER_LDU = 8 * STUD;

interface FlatRect {
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
}

function roundOnWholeStuds(rects: ReadonlyArray<FlatRect>) {
  return {
    minX: Math.floor(Math.min(...rects.map((rect) => rect.minX)) / STUD) * STUD - STAGE_BORDER_LDU,
    minZ: Math.floor(Math.min(...rects.map((rect) => rect.minZ)) / STUD) * STUD - STAGE_BORDER_LDU,
    maxX: Math.ceil(Math.max(...rects.map((rect) => rect.maxX)) / STUD) * STUD + STAGE_BORDER_LDU,
    maxZ: Math.ceil(Math.max(...rects.map((rect) => rect.maxZ)) / STUD) * STUD + STAGE_BORDER_LDU,
  };
}

function laidRoundOnWholeStuds(plans: IPlanService) {
  return roundOnWholeStuds(plans.materialize().placements.map((placement) => placement.box));
}

class StagelessGround implements ITableGround {
  view(): GroundView {
    return STAGELESS_VIEW;
  }
  subscribe(): () => void {
    return () => {};
  }
  lay(): void {}
  setShowGrid(): void {}
  stage(): null {
    return null;
  }
}

const STAGELESS_VIEW: GroundView = { showGrid: true };

function storingImportingEditor(stageless = false) {
  return startEditor([], new BundleDirectoryFetcher(), [], (bound) => {
    bound
      .rebind(MODEL_IMPORTER)
      .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
    bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
    if (stageless) bound.rebind(TABLE_GROUND).toConstantValue(new StagelessGround());
  });
}

async function editorWithUsersBaseplate(stageless = false) {
  const started = await storingImportingEditor(stageless);
  const baseplate = await importUserFile(
    started.editor,
    "my-baseplate.ldr",
    userRoadFile("my-baseplate.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]),
  );
  return { ...started, baseplate, plans: started.container.get(PLAN_SERVICE) };
}

async function reopenedHere(editor: IEditor): Promise<void> {
  expect(await editor.importWorld((await editor.exportWorld()).bytes)).toBe(true);
}

describe("display stage", () => {
  it("fits every world's stage to what's laid on every change, 8 studs to spare on whole studs, so the same world gets the same stage built up, reopened, after an undo and after a delete; two baseplates square round the origin while it's empty; its top at the bundle's table plane and its floor a table's height below, with the stud grid on it until it's hidden", async () => {
    const { editor, backend, manifest, baseplate, plans } = await editorWithUsersBaseplate();
    const topYLdu = -manifest.tablePlane.depthBelowTopLdu;
    const ground = { topYLdu, floorYLdu: topYLdu - lduFromMm(DEFAULT_TABLE_HEIGHT_MM), grid: true };
    const empty = backend.ground;
    const place = placer(editor, backend);
    await place(baseplate, 0, 0);
    const one = backend.ground;
    await place(baseplate, 1280, 0);
    editor.chooseItem(TRACK_ITEM_ID);
    dragTrack(editor, backend, [-20 * STUD, -1400], [20 * STUD, -1400]);
    const laid = laidRoundOnWholeStuds(plans);
    const builtUp = backend.ground;
    editor.undo(0);
    const withoutTrack = backend.ground;
    editor.redo(0);
    await reopenedHere(editor);
    const reopened = backend.ground;
    selectAt(editor, backend, 1280, 0);
    editor.deleteSelection(0);
    const afterDelete = laidRoundOnWholeStuds(plans);
    const deleted = backend.ground;
    await reopenedHere(editor);
    const deletedReopened = backend.ground;
    editor.setShowGrid(false);

    expect({ empty, one, builtUp, withoutTrack, reopened, deleted, deletedReopened }).toEqual({
      empty: { ...ground, table: EMPTY_WORLD_STAGE },
      one: { ...ground, table: { minX: -480, minZ: -480, maxX: 480, maxZ: 480 } },
      builtUp: { ...ground, table: laid },
      withoutTrack: { ...ground, table: { minX: -480, minZ: -480, maxX: 1760, maxZ: 480 } },
      reopened: { ...ground, table: laid },
      deleted: { ...ground, table: afterDelete },
      deletedReopened: { ...ground, table: afterDelete },
    });
    expect(laid.minZ).toBeLessThan(-480);
    expect({ ...afterDelete, maxX: laid.maxX }).toEqual(laid);
    expect(afterDelete.maxX).toBeLessThan(laid.maxX);
    expect(backend.ground).toEqual({ ...ground, grid: false, table: afterDelete });
  }, 240_000);

  it("keeps the stage under a plan's tables as well as the layout, the tables inside it with 8 studs to spare and the floor at their height, and fits it round the layout alone once they're gone", async () => {
    const { editor, backend, manifest, baseplate, plans } = await editorWithUsersBaseplate();
    const topYLdu = -manifest.tablePlane.depthBelowTopLdu;
    await placer(editor, backend)(baseplate, 0, 0);
    const laidAlone = backend.ground;
    drawTable(editor, backend, [-1600, -800], [800, 1600]);
    const planId = plans.activePlanId() ?? "";
    const [drawn] = plans.plans().find((plan) => plan.id === planId)?.footprint.tables ?? [];
    const [top] = plans.regionView(planId).tables;
    if (!drawn || !top) throw new Error("no table was drawn");
    plans.updateTable(planId, drawn.id, { heightMm: 900 });
    const withPlanTable = backend.ground;
    plans.removeTable(planId, drawn.id);

    expect({ withPlanTable, afterwards: backend.ground }).toEqual({
      withPlanTable: {
        topYLdu,
        floorYLdu: topYLdu - lduFromMm(900),
        grid: true,
        table: roundOnWholeStuds([top.surface, { minX: -320, minZ: -320, maxX: 320, maxZ: 320 }]),
      },
      afterwards: laidAlone,
    });
    expect(top.surface.minX).toBeLessThan(-480);
    expect(top.surface.maxZ).toBeGreaterThan(480);
  }, 240_000);

  it("says a user's own model held past the stage's edge is past it in the placement chip and the tool HUD's spoken verdict, never in the HUD's detail line, while one held on the stage says nothing, and placing it there grows the stage to take it", async () => {
    const { editor, backend, frame, baseplate } = await editorWithUsersBaseplate();
    await placer(editor, backend)(baseplate, 0, 0);
    const brick = await importUserFile(
      editor,
      "my-brick.ldr",
      usersBricks("my-brick.ldr", ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"]),
    );
    await chosen(editor, brick);
    const heldAt = async (x: number, z: number) => {
      backend.aim(x, z);
      editor.pointerMove(0, 0);
      await settledHover(editor, frame);
      const feedback = placementFeedback(editor.snapshot());
      const hud = toolHints(editor.snapshot());
      return {
        tone: feedback?.tone,
        pastStage: editor.snapshot().hover?.pastStage,
        said: (feedback?.lines ?? []).filter((line) => line.kind === "stage").map(lineText),
        hudDetail: hud.detail,
        spoken: hud.speech?.verdict,
      };
    };
    const onStage = await heldAt(400, 0);
    const pastEdge = await heldAt(1400, 0);
    editor.click(0, 0, 0);
    await chosen(editor, null);

    const pastStageLine = "Past the table's edge: the table grows to take it";
    expect({ onStage, pastEdge, stage: backend.ground?.table }).toEqual({
      onStage: {
        tone: "fits",
        pastStage: false,
        said: [],
        hudDetail: "Magnetic · 0°",
        spoken: "Magnetic, 0°. Fits here",
      },
      pastEdge: {
        tone: "fits",
        pastStage: true,
        said: [pastStageLine],
        hudDetail: "Magnetic · 0°",
        spoken: `Magnetic, 0°. ${pastStageLine}`,
      },
      stage: { minX: -480, minZ: -480, maxX: 1600, maxZ: 480 },
    });
  }, 240_000);
});

it("reopens a world with the tables drawn in it, its plans' limits, the active plan and a user's own model checked inside its plan, without an undo step", async () => {
  const repository = new MemoryRepository();
  const saving = await startImportingEditor(() => repository);
  const cottage = await importUserFile(
    saving.editor,
    "my-cottage.mpd",
    userFileWithOwnPart("my-cottage.mpd", CC_BY_4),
  );
  const place = placer(saving.editor, saving.backend);
  await place(BASEPLATE, 0, 0);
  await place(cottage, 0, 0);
  saving.editor.chooseItem(null);
  drawTable(saving.editor, saving.backend, [-640, -640], [640, 640]);
  const savingPlans = saving.container.get(PLAN_SERVICE);
  const show = savingPlans.activePlanId() ?? "";
  savingPlans.updatePlan(show, { name: "Show floor", maxReachMm: 900 });
  const [table] = savingPlans.plans()[0]?.footprint.tables ?? [];
  savingPlans.removeTable(show, table?.id ?? "");
  saving.editor.undo(0);
  savingPlans.createPlan({
    name: "Yard",
    roomWidthMm: 2000,
    roomDepthMm: 1000,
    originChunkX: 8,
    originChunkZ: 8,
  });
  savingPlans.activatePlan(show);
  const saved = await checkedPlan(savingPlans);
  await vi.waitFor(() =>
    expect(saving.editor.snapshot()).toMatchObject({
      unsavedEdits: false,
      world: { save: "saved" },
    }),
  );

  const reopened = await startImportingEditor(() => repository);
  const plans = reopened.container.get(PLAN_SERVICE);
  const opened = await checkedPlan(plans);
  const undo = reopened.editor.snapshot().history.undo;
  const active = plans.activePlanId() ?? "";
  const extra = plans.addTable(active, {
    name: "Extra",
    rect: { x: 0, z: 2000, width: 600, depth: 600 },
    heightMm: 750,
  });
  plans.removeTable(active, extra);

  expect(saved).toMatchObject({ active: "Show floor", inside: 2 });
  expect(saved.plans.map((plan) => [plan.name, plan.maxReachMm, plan.tables.length])).toEqual([
    ["Show floor", 900, 1],
    ["Yard", 750, 0],
  ]);
  expect({ opened, undo }).toEqual({ opened: saved, undo: null });
  expect(planWithoutIds(plans)).toEqual(saved.plans);
}, 240_000);

it("saves a plan's tables, placements, laid track and every user file it places, whatever its own parts' licences, and a fresh editor reopens them exactly as one undo step", async () => {
  const saving = await startImportingEditor();
  const cottageFile = userFileWithOwnPart("my-cottage.mpd", CC_BY_4);
  const shedFile = userFileWithOwnPart("my-shed.mpd", null);
  const cottage = await importUserFile(saving.editor, "my-cottage.mpd", cottageFile);
  const shed = await importUserFile(saving.editor, "my-shed.mpd", shedFile);
  drawOval(saving.editor, saving.backend);
  const place = placer(saving.editor, saving.backend);
  await place(BASEPLATE, 1600, 1600);
  await place(cottage, 1600, 1600);
  await place(shed, -1600, 1600);
  const inPlan = { poses: posesOf(saving.editor), track: saving.editor.dump().laidTrack };
  await place(BASEPLATE, 19_200, 19_200);
  saving.editor.chooseItem(null);
  const savingPlans = saving.container.get(PLAN_SERVICE);
  const { planId } = savingPlans.drawTable({ minX: -2560, minZ: -2560, maxX: 2560, maxZ: 2560 });
  savingPlans.updatePlan(planId, { maxOverhangMm: 16 });
  const savedPlan = planWithoutIds(savingPlans);
  await vi.waitFor(() => expect(savingPlans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
  const saved = await saving.editor.exportPlan(planId);
  if (!saved) throw new Error(`the plan wasn't saved: ${saving.editor.snapshot().fileError}`);
  const archive = await saving.container.get(WORLD_REPOSITORY).readPlanArchive(saved.bytes);
  const printable = saving.container.get(PLAN_SHEET_SERVICE).printable(saving.editor, planId);
  const partsList = await saving.container
    .get(BOM_SERVICE)
    .billOfMaterials(saving.editor, { kind: "plan", planId });
  const fresh = await startImportingEditor();
  const opened = await fresh.editor.openPlan(saved.bytes);
  const errorAfterOpen = fresh.editor.snapshot().fileError;
  const freshPlans = fresh.container.get(PLAN_SERVICE);
  const reopened = {
    poses: posesOf(fresh.editor),
    track: fresh.editor.dump().laidTrack,
    plan: planWithoutIds(freshPlans),
  };
  const freshPlanId = freshPlans.activePlanId() ?? "";
  await vi.waitFor(() => expect(freshPlans.unmeasuredCount(freshPlanId)).toBe(0), {
    timeout: 60_000,
  });
  const resaved = await fresh.editor.exportPlan(freshPlanId);
  const reread =
    resaved && (await fresh.container.get(WORLD_REPOSITORY).readPlanArchive(resaved.bytes));
  const undoLabel = fresh.editor.snapshot().history.undoLabel;
  fresh.editor.undo(0);
  const undone = { poses: posesOf(fresh.editor), track: fresh.editor.dump().laidTrack };
  const undonePlans = freshPlans.plans().length;
  fresh.editor.redo(0);

  expect(saved.fileName).toBe("World-1.plan-1.brrplan.zip");
  expect(
    archive.ok && new Map(archive.value.imports.map((file) => [file.name, file.bytes])),
  ).toEqual(
    new Map([
      ["my-cottage.mpd", cottageFile],
      ["my-shed.mpd", shedFile],
    ]),
  );
  expect(archive.ok && archive.value.outputs).toEqual({
    "plan.svg": printable,
    "parts.csv": partsList.files.plainCsv,
    "bricklink.xml": partsList.files.brickLinkXml,
    "rebrickable.csv": partsList.files.rebrickableCsv,
  });
  expect(archive.ok && archive.value.credits).toContain(
    `my-brick.dat: My brick, the user's own part, by lug-layout test [James Jessiman], ${CC_BY_4}`,
  );
  expect(opened).toBe(true);
  expect(errorAfterOpen).toBeNull();
  expect(reopened).toEqual({ ...inPlan, plan: savedPlan });
  const { outputs: savedOutputs, ...savedData } = archive.ok ? archive.value : { outputs: null };
  const { outputs: resavedOutputs, ...resavedData } = reread?.ok ? reread.value : { outputs: null };
  expect(resavedData).toEqual(savedData);
  expect(resavedOutputs?.["parts.csv"]).toBe(savedOutputs?.["parts.csv"]);
  expect(undoLabel).toBe(
    `open plan (${inPlan.poses.length} placements, ${inPlan.track.length} track pieces)`,
  );
  expect({ ...undone, plans: undonePlans }).toEqual({ poses: [], track: [], plans: 0 });
  expect({ poses: posesOf(fresh.editor), track: fresh.editor.dump().laidTrack }).toEqual(inPlan);
}, 240_000);

it("refuses a PDF whose one page is past PDF's 200 in page limit, naming its size and the ways to print it, and lets the same sheet tiled at 1:1 or as SVG through", async () => {
  const { editor, container } = await startImportingEditor();
  const planId = container.get(PLAN_SERVICE).createPlan({
    name: "Hall",
    roomWidthMm: 6000,
    roomDepthMm: 4000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  const sheets = container.get(PLAN_SHEET_SERVICE);
  const selection = {
    name: "Main plan",
    content: "placements",
    area: ROOM_AREA,
    layers: MAIN_PLAN_LAYERS,
  } as const;
  const whole = { selection, format: "pdf", layout: { kind: "whole" } } as const;
  const tiled = {
    selection,
    format: "pdf",
    layout: { kind: "tiled", paper: "a4", orientation: "auto", denominator: 1, overlapMm: 10 },
  } as const;

  expect({
    whole: sheetRefusals(await sheets.download(editor, planId, whole)),
    wholeSvg: sheetRefusals(await sheets.download(editor, planId, { ...whole, format: "svg" })),
    tiled: sheetRefusals(await sheets.download(editor, planId, tiled)),
    all: sheetRefusals(await sheets.downloadAll(editor, planId, [tiled, whole], "pdf")),
  }).toEqual({
    whole: [
      expect.stringMatching(
        /^Too big for one PDF page \(6,\d{3} × 4,\d{3} mm\): use Tiled at 1:1, or SVG\.$/u,
      ),
    ],
    wholeSvg: [],
    tiled: [],
    all: [
      expect.stringMatching(
        /^Too big for one PDF page \(Main plan, 6,\d{3} × 4,\d{3} mm\): use Tiled at 1:1, or SVG\.$/u,
      ),
    ],
  });
  expect(written(await sheets.download(editor, planId, tiled)).pages).toBeGreaterThan(1);
}, 120_000);

it("writes a plan sheet alone and all the sheets together while timers never fire, as in a background tab that throttles them", async () => {
  const { editor, container } = await startImportingEditor();
  const planId = container.get(PLAN_SERVICE).createPlan({
    name: "Hall",
    roomWidthMm: 1000,
    roomDepthMm: 1000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  const sheets = container.get(PLAN_SHEET_SERVICE);
  const sheet = {
    selection: {
      name: "Main plan",
      content: "placements",
      layers: MAIN_PLAN_LAYERS,
      area: ROOM_AREA,
    },
    format: "svg",
    layout: { kind: "whole" },
  } as const;
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "setImmediate"] });

  const alone = written(await sheets.download(editor, planId, sheet));
  const together = written(await sheets.downloadAll(editor, planId, [sheet, sheet], "svg"));

  expect({ alone: alone.pages, together: together.pages }).toEqual({ alone: 1, together: 2 });
}, 120_000);

it("names every export after the world, filesystem-safe: the world file, the plan file, a plan sheet alone and all the sheets together, and the parts lists of the world, a region, the selection and the plan", async () => {
  const { editor, backend, container } = await startImportingEditor();
  expect(await editor.newWorld("Spring Train Show: Bay Area LUG / Ölvebro")).toBe(true);
  await placer(editor, backend)(BASEPLATE, 320, 320);
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 640, maxZ: 640 });
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
  selectAt(editor, backend, 320, 320);
  const boms = container.get(BOM_SERVICE);
  const partsList = async (scope: BomScope) => (await boms.billOfMaterials(editor, scope)).name;
  const sheets = container.get(PLAN_SHEET_SERVICE);
  const fitToA3 = {
    selection: {
      name: "Main plan",
      content: "placements",
      area: ROOM_AREA,
      layers: MAIN_PLAN_LAYERS,
    },
    format: "pdf",
    layout: { kind: "fit", paper: "a3", orientation: "auto" },
  } as const;

  const named = {
    world: (await editor.exportWorld()).fileName,
    plan: (await editor.exportPlan(planId))?.fileName,
    sheet: written(await sheets.download(editor, planId, fitToA3)).fileName,
    sheets: written(await sheets.downloadAll(editor, planId, [fitToA3], "pdf")).fileName,
    worldParts: await partsList({ kind: "world" }),
    regionParts: await partsList({
      kind: "region",
      region: { minX: -640, minZ: 0, maxX: 640, maxZ: 640 },
    }),
    selectionParts: await partsList({ kind: "selection" }),
    planParts: await partsList({ kind: "plan", planId }),
  };

  const world = "Spring-Train-Show-Bay-Area-LUG-Ölvebro";
  expect(named).toEqual({
    world: `${world}.brr.zip`,
    plan: `${world}.plan-1.brrplan.zip`,
    sheet: `${world}.plan-1.main-plan-fit-a3.pdf`,
    sheets: `${world}.plan-1.sheets.pdf`,
    worldParts: world,
    regionParts: `${world}.region_-640_0_640_640`,
    selectionParts: `${world}.selection-ldraw-3811-2`,
    planParts: `${world}.plan-1`,
  });
}, 240_000);

it("saves the plan file of the plan it was asked for when plans are deleted before its save starts, and none once that plan itself is deleted", async () => {
  const { editor, container } = await startImportingEditor();
  expect(await editor.newWorld("Hall")).toBe(true);
  const plans = container.get(PLAN_SERVICE);
  const room = { roomWidthMm: 1000, roomDepthMm: 1000, originChunkX: 0, originChunkZ: 0 };
  const [yard, , harbour] = ["Yard", "Station", "Harbour"].map((name) =>
    plans.createPlan({ name, ...room }),
  );
  const savingHarbour = editor.exportPlan(harbour ?? "");
  plans.removePlan(yard ?? "");
  const harbourFile = await savingHarbour;
  const harbourArchive =
    harbourFile && (await container.get(WORLD_REPOSITORY).readPlanArchive(harbourFile.bytes));
  const stationId = plans.plans().find((plan) => plan.name === "Station")?.id ?? "";
  const savingStation = editor.exportPlan(stationId);
  plans.removePlan(stationId);
  const stationFile = await savingStation;

  expect({
    harbour: harbourArchive?.ok && harbourArchive.value.manifest.plan.name,
    station: stationFile,
    error: editor.snapshot().fileError,
  }).toEqual({
    harbour: "Harbour",
    station: null,
    error: 'saving the plan failed: "Station" is no longer open',
  });
}, 240_000);

function editedWorld(editor: IEditor) {
  return {
    poses: posesOf(editor),
    track: editor.dump().laidTrack,
    undo: editor.snapshot().history.undo,
  };
}

it("says a plan file is already in the world it was saved from, and still names a different model it would overlap where it opens", async () => {
  const saving = await startImportingEditor();
  const cottage = await importUserFile(
    saving.editor,
    "my-cottage.mpd",
    userFileWithOwnPart("my-cottage.mpd", CC_BY_4),
  );
  drawOval(saving.editor, saving.backend);
  await placer(saving.editor, saving.backend)(cottage, 1600, 1600);
  saving.editor.chooseItem(null);
  const plans = saving.container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -2560, minZ: -2560, maxX: 2560, maxZ: 2560 });
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
  const saved = await saving.editor.exportPlan(planId);
  if (!saved) throw new Error(`the plan wasn't saved: ${saving.editor.snapshot().fileError}`);
  const before = { ...editedWorld(saving.editor), plans: plans.plans().length };
  const reopened = await saving.editor.openPlan(saved.bytes);
  const after = { ...editedWorld(saving.editor), plans: plans.plans().length };

  const blocked = await startImportingEditor();
  const shed = await importUserFile(
    blocked.editor,
    "my-shed.mpd",
    userFileWithOwnPart("my-shed.mpd", CC_BY_4),
  );
  await placer(blocked.editor, blocked.backend)(shed, 1600, 1600);
  blocked.editor.chooseItem(null);
  const openedOverShed = await blocked.editor.openPlan(saved.bytes);

  expect({ reopened, error: saving.editor.snapshot().fileError, after }).toEqual({
    reopened: false,
    error: "opening the plan failed: Plan 1 is already in this world",
    after: before,
  });
  expect(before.poses.length + before.track.length).toBeGreaterThan(1);
  expect(openedOverShed).toBe(false);
  expect(blocked.editor.snapshot().fileError).toMatch(
    /^opening the plan failed: Plan 1: my-cottage\.mpd overlaps .+ in my-shed\.mpd$/u,
  );
}, 240_000);

it("saves a venue's room, aisle, door and power point in its plan file, and a fresh editor reopens them exactly", async () => {
  const saving = await startImportingEditor();
  const savingPlans = saving.container.get(PLAN_SERVICE);
  const { planId } = savingPlans.drawTable({ minX: 0, minZ: 1280, maxX: 2560, maxZ: 2560 });
  savingPlans.addVenueItem(planId, "rooms", {
    name: "Hall",
    rect: { x: 0, z: 0, width: 1600, depth: 1600 },
  });
  savingPlans.addVenueItem(planId, "aisles", {
    name: "Pit",
    rect: { x: 0, z: 0, width: 1024, depth: 512 },
    side: "crew",
  });
  savingPlans.addVenueItem(planId, "obstacles", {
    name: "Fire door",
    rect: { x: 1200, z: 1500, width: 400, depth: 100 },
    kind: "door",
  });
  savingPlans.addVenueItem(planId, "obstacles", {
    name: "Socket",
    rect: { x: 600, z: 800, width: 100, depth: 100 },
    kind: "power",
  });
  const venue = planWithoutIds(savingPlans);
  const saved = await saving.editor.exportPlan(planId);
  if (!saved) throw new Error(`the plan wasn't saved: ${saving.editor.snapshot().fileError}`);

  const fresh = await startImportingEditor();
  const opened = await fresh.editor.openPlan(saved.bytes);

  expect(opened).toBe(true);
  expect(planWithoutIds(fresh.container.get(PLAN_SERVICE))).toEqual(venue);
}, 240_000);

it.each([
  {
    held: "a brick on top resting on bricks outside the plan",
    clicks: [
      [580, 300],
      [580, 300],
      [620, 300],
    ],
    poses: [`${HELD_BRICK} 580,300 y0`, `${HELD_BRICK} 580,300 y3`, `${HELD_BRICK} 620,300 y6`],
    refusal:
      "brick-2x4: rests only on models outside the plan, so it wouldn't be held where the plan opens",
  },
  {
    held: "two bricks holding each other up off the table on a brick outside the plan",
    clicks: [
      [580, 300],
      [620, 300],
      [620, 300],
    ],
    poses: [`${HELD_BRICK} 580,300 y0`, `${HELD_BRICK} 620,300 y3`, `${HELD_BRICK} 620,300 y6`],
    refusal:
      "Plan 1: has no model standing on the table, so nothing would hold it up where it opens",
  },
])(
  "refuses to save a plan its own models and the table don't hold up, with $held, and saves it once the plan takes in what holds them",
  async ({ clicks, poses, refusal }) => {
    const { editor, backend, catalog, container } = await startEditor(
      [],
      new BundleDirectoryFetcher(),
      [USER_BRICK],
    );
    await loadCatalogItem(catalog, HELD_BRICK);
    editor.setPlacementMode("precise");
    const place = placer(editor, backend);
    for (const [x, z] of clicks) await place(HELD_BRICK, x ?? 0, z ?? 0);
    editor.chooseItem(null);
    const plans = container.get(PLAN_SERVICE);
    const { planId, tableId } = plans.drawTable({ minX: 640, minZ: 0, maxX: 1280, maxZ: 640 });
    await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
    const refused = await editor.exportPlan(planId);
    const refusalText = editor.snapshot().fileError;
    plans.placeTable(planId, tableId, { minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
    await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
    const saved = await editor.exportPlan(planId);

    expect(posesOf(editor)).toEqual(poses);
    expect(refused).toBeNull();
    expect(refusalText).toContain(refusal);
    expect(saved?.fileName).toBe("World-1.plan-1.brrplan.zip");
    expect(editor.snapshot().fileError).toBeNull();
  },
  240_000,
);

it("keeps an opened plan open, and says so, when its carried model files can't be stored afterwards", async () => {
  const saving = await startImportingEditor();
  const cottage = await importUserFile(
    saving.editor,
    "my-cottage.mpd",
    userFileWithOwnPart("my-cottage.mpd", CC_BY_4),
  );
  await placer(saving.editor, saving.backend)(cottage, 0, 0);
  saving.editor.chooseItem(null);
  const plans = saving.container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -640, minZ: -640, maxX: 640, maxZ: 640 });
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
  const saved = await saving.editor.exportPlan(planId);
  if (!saved) throw new Error(`the plan wasn't saved: ${saving.editor.snapshot().fileError}`);

  const opening = await startImportingEditor((archives) => new FileRefusingRepository(archives));
  const opened = await opening.editor.openPlan(saved.bytes);

  expect(opened).toBe(true);
  expect(opening.editor.snapshot().fileError).toMatch(
    /^the plan opened, but its model files couldn't be stored on this device \(this browser's storage for the site is full\)/u,
  );
  expect(posesOf(opening.editor)).toEqual(posesOf(saving.editor));
  expect(opening.editor.snapshot().history.undo).toBe("open-plan");
}, 240_000);

it("keeps the trains on the rails in the one undo history and in the saved world: delete, undo and redo a train, and reopen the world", async () => {
  const repository = new MemoryRepository();
  const { editor, backend, catalog } = await startEditor(
    [LOCOMOTIVE.slice(4)],
    new BundleDirectoryFetcher(),
    [],
    (bound) => bound.rebind(WORLD_REPOSITORY).toConstantValue(repository),
  );
  drawOval(editor, backend);
  await loadCatalogItem(catalog, LOCOMOTIVE);
  await placer(editor, backend)(LOCOMOTIVE, 0, 0);
  const selected = selectAt(editor, backend, 0, 0);
  editor.deleteSelection(0);
  const deleted = trainsOf(editor);
  const undoLabel = editor.snapshot().history.undo;
  editor.undo(0);
  const undone = trainsOf(editor);
  editor.redo(0);
  const redone = trainsOf(editor);
  editor.undo(0);
  await vi.waitFor(() => expect(repository.storedConsists()).toBe(1));
  const first = editor.snapshot().world?.id ?? "";
  const drawnBeforeSaving = drawnChunks(backend);
  await editor.newWorld("Second");
  const fresh = trainsOf(editor);
  await editor.openWorld(first);
  expect(drawnBeforeSaving).not.toBe("");
  expect(drawnChunks(backend)).toBe(drawnBeforeSaving);

  expect(selected?.kind).toBe("train");
  expect({ deleted, undoLabel, undone, redone, fresh }).toEqual({
    deleted: [],
    undoLabel: "remove",
    undone: [[LOCOMOTIVE, true]],
    redone: [],
    fresh: [],
  });
  expect(trainsOf(editor)).toEqual([[LOCOMOTIVE, true]]);
  expect(backend.vehicles.size).toBeGreaterThan(0);
}, 120_000);

function drawnPartCentres(
  backend: HeadlessBackend,
  parts: ReadonlyArray<PartShapeAsset>,
  groundLdu: number,
): ReadonlyArray<{ readonly x: number; readonly z: number }> {
  const centres = new Map<string, { readonly x: number; readonly z: number }>();
  for (const [id, model] of backend.vehicleModels) {
    const [x = 0, y = 0, z = 0, yaw = 0] = backend.vehicles.get(id) ?? [];
    if (lowestPointOf(model, y, parts) === groundLdu) continue;
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    for (let k = 0; k < model.count; k++) {
      const part = parts[model.partIndex[k] ?? 0];
      if (!part) continue;
      const o = k * INSTANCE_MATRIX_FLOATS;
      const m = model.matrices;
      const local = [0, 1, 2].map(
        (axis) => ((part.boundsMin[axis] ?? 0) + (part.boundsMax[axis] ?? 0)) / 2,
      );
      const row = (r: number) =>
        (m[o + 4 * r] ?? 0) * (local[0] ?? 0) +
        (m[o + 4 * r + 1] ?? 0) * (local[1] ?? 0) +
        (m[o + 4 * r + 2] ?? 0) * (local[2] ?? 0) +
        (m[o + 4 * r + 3] ?? 0);
      const lx = row(0);
      const lz = row(2);
      const centre = { x: x + cos * lx - sin * lz, z: z + sin * lx + cos * lz };
      centres.set(`${Math.round(centre.x)},${Math.round(centre.z)}`, centre);
    }
  }
  return [...centres.values()];
}

async function startTrainEditor(trains: ReadonlyArray<string>, halfStraightLdu = 400) {
  const started = await startEditor(
    trains.map((item) => item.slice(4)),
    new BundleDirectoryFetcher(),
    [],
    (bound) =>
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(
          new InThreadModelImporter(
            bound.get(PART_BUNDLE_LOADER),
            servedConnectors(bound.get(PART_BUNDLE_LOADER)),
          ),
        ),
  );
  const { editor, backend, catalog } = started;
  drawOval(editor, backend, TRACK_ITEM_ID, halfStraightLdu);
  for (const item of trains) await loadCatalogItem(catalog, item);
  const wagons = await importUserFile(
    editor,
    "my-container-and-tank-wagons.ldr",
    await readFile(MY_WAGONS),
  );
  return { ...started, wagons };
}

const LOCOMOTIVE_AND_MY_WAGONS = `${LOCOMOTIVE_NAME} + 1`;

it("selects a train rather than the track it stands on wherever its parts are drawn, a builder's own wagons coupled behind included, and refuses to delete a track piece a train stands on", async () => {
  const { editor, backend, catalog, wagons } = await startTrainEditor([LOCOMOTIVE]);
  const place = placer(editor, backend);
  await place(LOCOMOTIVE, 0, 0);
  await place(wagons, -500, 0);
  const laid = editor.snapshot().track?.pieces;
  const groundLdu = Math.min(...editor.dump().laidTrack.map((piece) => piece.yPlates)) * PLATE_LDU;
  const centres = drawnPartCentres(backend, catalog.parts(), groundLdu);
  const missed = centres.filter(({ x, z }) => selectAt(editor, backend, x, z)?.kind !== "train");
  let refusal: string | null = null;
  for (let x = -2000; x <= 600 && refusal === null; x += STUD_LDU) {
    if (selectAt(editor, backend, x, 0)?.kind !== "track") continue;
    editor.deleteSelection(0);
    refusal = editor.snapshot().selectionRefusal;
    if (refusal === null) editor.undo(0);
  }

  expect(editor.snapshot().trains.map((train) => train.label)).toEqual([LOCOMOTIVE_AND_MY_WAGONS]);
  expect(centres.length).toBeGreaterThan(0);
  expect(missed).toEqual([]);
  expect(refusal).toContain("stands on this track piece");
  expect(editor.snapshot().track?.pieces).toBe(laid);
}, 120_000);

it("a press and drag with a builder's own wagons held follows the rails and sets them where it's released, as a click there does, and never starts an area fill", async () => {
  const { editor, backend, wagons } = await startTrainEditor([]);
  await chosen(editor, wagons);
  backend.aim(-500, 0);
  editor.pointerMove(0, 0);
  const claimed = editor.dragStart(0, 0);
  backend.aim(-300, 0);
  editor.pointerMove(0, 0);
  editor.dragMove(0, 0);
  const held = {
    fillDraft: editor.snapshot().fillDraft,
    onRails: editor.snapshot().hover?.onRails,
  };
  editor.dragEnd(0, 0, 0);
  const dragged = { trains: editor.snapshot().trains.length, poses: standingPoses(backend) };
  editor.undo(0);
  await chosen(editor, wagons);
  backend.aim(-300, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const clicked = { trains: editor.snapshot().trains.length, poses: standingPoses(backend) };

  expect({ claimed, held, dragged }).toEqual({
    claimed: true,
    held: { fillDraft: null, onRails: true },
    dragged: clicked,
  });
  expect(clicked.trains).toBe(1);
}, 120_000);

function dragTrain(
  editor: IEditor,
  backend: HeadlessBackend,
  from: { readonly x: number; readonly z: number },
  to: { readonly x: number; readonly z: number },
  release: "drop" | "escape",
) {
  selectAt(editor, backend, from.x, from.z);
  backend.aim(from.x, from.z);
  const drag = editor.selectDragStart(0, 0, false);
  backend.aim(to.x, to.z);
  editor.selectDragMove(0, 0);
  const held = editor.snapshot().gesture;
  if (release === "escape") editor.cancelGesture();
  editor.selectDragEnd(0, 0, 0);
  const { selection, selectionRefusal, history } = editor.snapshot();
  return {
    drag,
    held,
    selected: selection?.primary.kind === "train" ? selection.primary.vehicles : null,
    refusal: selectionRefusal,
    undoDepth: history.undoDepth,
    poses: standingPoses(backend),
  };
}

function onNearStraight(
  poses: ReadonlyArray<ReadonlyArray<number>>,
): ReadonlyArray<ReadonlyArray<number>> {
  return poses.filter(([, , z = 0]) => z < MOVE_OVAL_FAR_STRAIGHT_Z / 2);
}

function shiftedAlike(
  before: ReadonlyArray<ReadonlyArray<number>>,
  after: ReadonlyArray<ReadonlyArray<number>>,
): boolean {
  const [x0 = 0, , z0 = 0] = after[0] ?? [];
  const [bx0 = 0, , bz0 = 0] = before[0] ?? [];
  const dx = x0 - bx0;
  const dz = z0 - bz0;
  return (
    before.length === after.length &&
    Math.hypot(dx, dz) > 0 &&
    before.every((pose, i) => {
      const [x = 0, y = 0, z = 0, yaw = 0] = pose;
      const [ax = NaN, ay = NaN, az = NaN, ayaw = NaN] = after[i] ?? [];
      return (
        Math.abs(ax - x - dx) < SHIFT_SLACK_LDU &&
        Math.abs(az - z - dz) < SHIFT_SLACK_LDU &&
        ay === y &&
        Math.abs(Math.sin(ayaw - yaw)) < SHIFT_SLACK_LDU &&
        Math.cos(ayaw - yaw) > 0
      );
    })
  );
}

it("moves a selected train, a builder's own wagons coupled behind included, by dragging it along the rails with its vehicles in order and facing the same way, refuses track another train stands on, puts it back on Escape, and undo and redo restore each pose", async () => {
  const { editor, backend, wagons } = await startTrainEditor(
    [LOCOMOTIVE, CABOOSE],
    MOVE_OVAL_HALF_STRAIGHT_LDU,
  );
  const place = placer(editor, backend);
  await place(LOCOMOTIVE, 0, 0);
  await place(wagons, -500, 0);
  await place(CABOOSE, 0, MOVE_OVAL_FAR_STRAIGHT_Z);
  editor.chooseItem(null);
  const labels = () =>
    editor
      .snapshot()
      .trains.map((train) => train.label)
      .toSorted();
  const placed = labels();
  const stood = standingPoses(backend);
  const depth = editor.snapshot().history.undoDepth;

  const escaped = dragTrain(editor, backend, { x: -500, z: 0 }, { x: -180, z: 0 }, "escape");
  const refused = dragTrain(
    editor,
    backend,
    { x: -500, z: 0 },
    { x: 0, z: MOVE_OVAL_FAR_STRAIGHT_Z },
    "drop",
  );
  const moved = dragTrain(editor, backend, { x: -500, z: 0 }, { x: -180, z: 0 }, "drop");
  const undoLabel = editor.snapshot().history.undoLabel;
  editor.undo(0);
  const undone = standingPoses(backend);
  editor.redo(0);
  const redone = standingPoses(backend);

  expect(placed).toEqual([CABOOSE_NAME, LOCOMOTIVE_AND_MY_WAGONS]);
  expect(escaped).toMatchObject({
    drag: "move",
    held: { kind: "train", onRails: true, refusal: null, trains: 1 },
    undoDepth: depth,
  });
  expect(sameStanding(escaped.poses, stood)).toBe(true);
  expect(refused).toMatchObject({
    drag: "move",
    refusal: `Can't move it there. ${LOCOMOTIVE_AND_MY_WAGONS} would stand on track that ${CABOOSE_NAME} already stands on.`,
    undoDepth: depth,
  });
  expect(sameStanding(refused.poses, stood)).toBe(true);
  expect(moved).toMatchObject({ drag: "move", selected: 3, refusal: null, undoDepth: depth + 1 });
  expect(shiftedAlike(onNearStraight(stood), onNearStraight(moved.poses))).toBe(true);
  expect(labels()).toEqual(placed);
  expect(undoLabel).toBe("move");
  expect(sameStanding(undone, stood)).toBe(true);
  expect(sameStanding(redone, moved.poses)).toBe(true);
}, 120_000);

const SET_LABEL = `${PLACEABLE_SET} Level Crossing (2010)`;
const MY_OWN_TRAIN_LABEL = "10205-1 Locomotive (2002)";
const STRAIGHT_CLEAR_OF_THE_CRANE = 2;

function halfway(route: TrackRouteView): { readonly x: number; readonly z: number } {
  return { x: (route.from.xLdu + route.to.xLdu) / 2, z: (route.from.zLdu + route.to.zLdu) / 2 };
}

it("sets a train on the track inside a placed set, and refuses to delete or turn the set while the train stands on that track", async () => {
  const { editor, backend, catalog } = await startEditor([
    PLACEABLE_SET,
    MY_OWN_TRAIN.slice(4),
    CABOOSE.slice(4),
  ]);
  const set = `omr:${PLACEABLE_SET}`;
  for (const item of [set, MY_OWN_TRAIN, CABOOSE]) await loadCatalogItem(catalog, item);
  const place = settledPlacer(editor, backend);
  await place(set, 0, 0);
  const routes = editor.trackRoutes();
  const middle = routes[0];
  const clear = routes[STRAIGHT_CLEAR_OF_THE_CRANE];
  if (!middle || !clear) throw new Error(`${set} carries no track`);
  const along = halfway(clear);
  const train = await place(CABOOSE, along.x, along.z);
  const standing = trainsOf(editor);
  const box = editor.dump().placements;
  const setAt = { x: (box.x[0] ?? 0) + 20, z: (box.z[0] ?? 0) + 20 };
  editor.chooseItem(null);
  const candidates = [-300, -100, 100, 300].flatMap((dx) =>
    [-300, -100, 100, 300].map((dz) => ({ x: setAt.x + dx, z: setAt.z + dz })),
  );
  const onSet = candidates.find(
    (point) => selectAt(editor, backend, point.x, point.z)?.item === set,
  );
  if (!onSet) throw new Error("no point selects the set");
  editor.deleteSelection(0);
  const deleteRefusal = editor.snapshot().selectionRefusal;
  editor.rotate(0);
  const turnRefusal = editor.snapshot().selectionRefusal;
  editor.undo(0);
  const refusedBefore = editor.snapshot().refusedClicks;
  const throughTheCrane = await place(MY_OWN_TRAIN, halfway(middle).x, halfway(middle).z);

  expect(train).toMatchObject({ placements: 1, refusedClicks: 0 });
  expect(standing).toEqual([[CABOOSE, true]]);
  expect(deleteRefusal).toContain("stands on its track");
  expect(turnRefusal).toContain("stands on its track");
  expect({
    refused: throughTheCrane.refusedClicks - refusedBefore,
    reason: throughTheCrane.reason,
  }).toEqual({
    refused: 1,
    reason: `${MY_OWN_TRAIN_LABEL} would run into ${SET_LABEL}`,
  });
  expect(trainsOf(editor)).toEqual([]);
  expect(editor.snapshot().placements).toBe(1);
}, 120_000);

function tableAtMm(xMm: number, zMm: number, widthMm: number, depthMm: number) {
  return {
    minX: lduFromMm(xMm),
    minZ: lduFromMm(zMm),
    maxX: lduFromMm(xMm + widthMm),
    maxZ: lduFromMm(zMm + depthMm),
  };
}

it("lists the tables a plan needs in its parts list: for each of the user's table types it places, how many are placed, owned and to borrow or buy, and drawn tables with no type by size, turned or not", async () => {
  const { editor, container } = await startEditor([]);
  const plans = container.get(PLAN_SERVICE);
  const addType = (name: string, widthMm: number, depthMm: number, owned: number): number => {
    const added = plans.addTableType({
      name,
      widthMm,
      depthMm,
      heightMm: 750,
      color: "#c8a165",
      owned,
    });
    if (!added.ok) throw new Error(`${name} wasn't added: ${JSON.stringify(added.issues)}`);
    return added.value;
  };
  const folding = addType("Folding table", 1200, 600, 4);
  const club = addType("Club board", 1600, 800, 2);
  addType("Spare trestle", 1800, 750, 1);
  for (let i = 0; i < 6; i++) {
    plans.drawTable(tableAtMm((i % 3) * 1200, Math.floor(i / 3) * 600, 1200, 600), folding);
  }
  plans.drawTable(tableAtMm(0, 1200, 1600, 800), club);
  plans.drawTable(tableAtMm(0, 2400, 1000, 500));
  plans.drawTable(tableAtMm(1200, 2400, 500, 1000));
  plans.drawTable(tableAtMm(2000, 2400, 800, 800));
  const planId = plans.activePlanId() ?? "";
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
  const boms = container.get(BOM_SERVICE);

  const planList = await boms.billOfMaterials(editor, { kind: "plan", planId });
  const worldList = await boms.billOfMaterials(editor, { kind: "world" });

  expect({ plan: planList.tables, world: worldList.tables }).toEqual({
    plan: {
      types: [
        { typeId: folding, name: "Folding table", placed: 6, owned: 4, toGet: 2 },
        { typeId: club, name: "Club board", placed: 1, owned: 2, toGet: 0 },
      ],
      untyped: [
        { widthMm: 1000, depthMm: 500, heightMm: 750, placed: 2 },
        { widthMm: 800, depthMm: 800, heightMm: 750, placed: 1 },
      ],
      toGet: 5,
    },
    world: null,
  });
}, 120_000);

const TRACK_STRAIGHT = "ldraw:74746";
const STRAIGHTS_IN_RUN = 4;

it.each([
  { scope: "world", regionStraights: null, straights: STRAIGHTS_IN_RUN, brick: 1 },
  { scope: "region", regionStraights: 2, straights: 2, brick: 0 },
] as const)(
  "counts each drawn track piece once in the $scope parts list, beside a user's model, by its part origin",
  async ({ regionStraights, straights, brick }) => {
    const userModel = "brick-2x4";
    const { editor, backend, container, catalog, manifest } = await startEditor(
      [],
      new BundleDirectoryFetcher(),
      [userModel],
    );
    const straight = manifest.catalogParts.find((part) => part.id === TRACK_STRAIGHT);
    const exit = manifest.trackCatalog.pieces.find((piece) => piece.part === TRACK_STRAIGHT)
      ?.connectors[1]?.pose.position;
    const straightLdu = (exit ? zeta16ToStuds(exit).x : 0) * STUD_LDU;
    await loadCatalogItem(catalog, `omr:${userModel}`);
    expect((await placer(editor, backend)(`omr:${userModel}`, 1600, 1600)).placements).toBe(1);
    editor.chooseItem(TRACK_ITEM_ID);
    backend.aim(0, 0);
    editor.pointerMove(0, 0);
    editor.dragStart(0, 0);
    backend.aim(STRAIGHTS_IN_RUN * straightLdu, 0);
    editor.dragMove(0, 0);
    editor.dragEnd(0, 0, 0);
    const scope: BomScope =
      regionStraights === null
        ? { kind: "world" }
        : {
            kind: "region",
            region: {
              minX: 0,
              minZ: -straightLdu,
              maxX: regionStraights * straightLdu,
              maxZ: straightLdu,
            },
          };

    const bom = await container.get(BOM_SERVICE).billOfMaterials(editor, scope);

    expect(editor.snapshot().track?.pieces).toBe(STRAIGHTS_IN_RUN);
    expect({ placements: bom.placements, parts: bom.parts, ldraw: bom.ldraw }).toEqual({
      placements: straights + brick,
      parts: straights + brick,
      ldraw: [
        ...(brick > 0 ? [{ part: "ldraw:3001", ldrawColor: 16, quantity: brick }] : []),
        { part: TRACK_STRAIGHT, ldrawColor: straight?.displayColor?.ldraw, quantity: straights },
      ],
    });
  },
  120_000,
);

const MY_FLOWER_BED = [
  "0 My flower bed",
  "0 Name: my-flower-bed.ldr",
  "0 Author: lug-layout test",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat",
  "1 4 -30 -8 0 1 0 0 0 1 0 0 0 1 3741ac01.dat",
  "1 4 -10 -8 0 1 0 0 0 1 0 0 0 1 3741ac01.dat",
  "1 14 30 -8 0 1 0 0 0 1 0 0 0 1 3741ac01.dat",
  "",
].join("\n");

it("lists each part and colour an assembly splits into once in the plain CSV, with its quantities summed, for a user's own flower bed", async () => {
  const { editor, backend, container } = await startImportingEditor();
  await editor.importModelFile({
    name: "my-flower-bed.ldr",
    bytes: new TextEncoder().encode(MY_FLOWER_BED),
  });
  await placer(editor, backend)(editor.snapshot().modelImport?.item ?? "", 0, 0);

  const bom = await container.get(BOM_SERVICE).billOfMaterials(editor, { kind: "world" });

  expect(bom.files.plainCsv.trimEnd().split("\r\n").slice(1, -1)).toEqual([
    "ldraw:3020,2,1,3020,2,3020,6,,",
    "ldraw:3741a,2,3,3741,2,3741,6,ldraw:3741ac01,",
    "ldraw:3742,4,6,3742,4,3742,5,ldraw:3741ac01,",
    "ldraw:3742,14,3,3742,14,3742,3,ldraw:3741ac01,",
  ]);
}, 120_000);

const MY_TV_VAN_STICKERS = [
  "0 My TV van's stickers",
  "0 Name: my-tv-van-stickers.ldr",
  "0 Author: lug-layout test",
  "1 15 0 -8 0 1 0 0 0 1 0 0 0 1 003672a.dat",
  "1 15 40 -8 0 1 0 0 0 1 0 0 0 1 003672a.dat",
  "1 1 80 -8 0 1 0 0 0 1 0 0 0 1 003672a.dat",
  "",
].join("\n");

function wantedListItems(xml: string): ReadonlyArray<string> {
  return [...xml.matchAll(/^ {2}<ITEM>$[\s\S]*?^ {2}<\/ITEM>$/gmu)].map(([item]) => item);
}

it("asks BrickLink for one sticker sheet at its no-colour for a user's file of stickers Rebrickable has no id for, whatever their colours, and leaves them unmapped for Rebrickable at their own colours", async () => {
  const { editor, backend, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(wholeLibraryImporter(bound.get(PART_BUNDLE_LOADER)));
    },
  );
  const stickers = await importUserFile(
    editor,
    "my-tv-van-stickers.ldr",
    new TextEncoder().encode(MY_TV_VAN_STICKERS),
  );
  await placer(editor, backend)(stickers, 0, 0);

  const bom = await container.get(BOM_SERVICE).billOfMaterials(editor, { kind: "world" });

  expect(wantedListItems(bom.files.brickLinkXml)).toEqual([
    [
      "  <ITEM>",
      "    <ITEMTYPE>P</ITEMTYPE>",
      "    <ITEMID>664stk01</ITEMID>",
      "    <COLOR>0</COLOR>",
      "    <MINQTY>1</MINQTY>",
      "    <REMARKS>BrickLink id from an LDraw keyword only</REMARKS>",
      "  </ITEM>",
    ].join("\n"),
  ]);
  expect(bom.files.plainCsv.trimEnd().split("\r\n").slice(1, -1)).toEqual([
    "ldraw:003672a,1,1,,1,664stk01,0,,BrickLink id from an LDraw keyword only",
    "ldraw:003672a,15,2,,15,664stk01,0,,BrickLink id from an LDraw keyword only",
  ]);
  expect({
    rebrickable: bom.rebrickable.lines,
    unmapped: bom.rebrickable.unmapped.map(({ part, ldrawColor, quantity, missing }) => ({
      part,
      ldrawColor,
      quantity,
      missing,
    })),
  }).toEqual({
    rebrickable: [],
    unmapped: [
      { part: "ldraw:003672a", ldrawColor: 1, quantity: 1, missing: "part" },
      { part: "ldraw:003672a", ldrawColor: 15, quantity: 2, missing: "part" },
    ],
  });
}, 120_000);

function shoppingLines(groups: ReadonlyArray<ShoppingGroup> | undefined) {
  return groups?.map(({ section, lines }) => [
    section,
    lines.map(({ label, quantity, partsEach }) => [label, quantity, partsEach]),
  ]);
}

function shoppedParts(groups: ReadonlyArray<ShoppingGroup> | undefined): number {
  const lines = groups?.flatMap((group) => group.lines) ?? [];
  return lines.reduce((sum, line) => sum + line.quantity * line.partsEach, 0);
}

it("lists a layout for a shopper by what each placement is, from its parts and where it came from: track by piece, baseplates and road plates by part and colour however they were placed, a set as one set, the user's own model as theirs and a single part as a loose part, and shows the set as its parts on request, counting every part once either way", async () => {
  const set = `omr:${PLACEABLE_SET}`;
  const { editor, backend, container } = await startImportingEditor(undefined, [PLACEABLE_SET]);
  const place = placer(editor, backend);
  const ownBaseplate = await importUserFile(
    editor,
    "my-baseplate.ldr",
    userRoadFile("my-baseplate.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]),
  );
  const cottage = await importUserFile(
    editor,
    "my-cottage.ldr",
    new TextEncoder().encode(MY_COTTAGE),
  );
  const brick = await importUserFile(
    editor,
    "my-brick.ldr",
    userRoadFile("my-brick.ldr", ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"]),
  );
  await place(BASEPLATE, 0, 0);
  await place(ownBaseplate, 960, 320);
  await place(ROAD_STRAIGHT, 0, -1280);
  await place(set, 3_200, 0);
  await place(cottage, -1280, 1280);
  await place(brick, -1600, -1600);
  editor.chooseItem(null);
  trackDrawer(editor, backend)([-480, -2560], [480, -2560]);
  editor.chooseItem(null);
  const setParts = editor.snapshot().catalog.find((item) => item.id === set)?.parts;

  const bom = await container.get(BOM_SERVICE).billOfMaterials(editor, { kind: "world" });

  const laidRun = ["74746 Train Track 9V Straight, Dark Bluish Grey", 3, 1];
  const baseplates = ["baseplates", [["3811 Baseplate 32 x 32, Green", 2, 1]]];
  const road = [
    "road",
    [
      [
        "44336p04 Baseplate 32 x 32 Road 6-Stud Straight with White Road Edge Pattern, Dark Bluish Grey",
        1,
        1,
      ],
    ],
  ];
  const models = ["models", [["my-cottage.ldr", 1, 11]]];
  expect(editor.snapshot().placements).toBe(6);
  expect(shoppingLines(bom.shopping?.asSets)).toEqual([
    ["track", [laidRun]],
    baseplates,
    road,
    ["sets", [["7936-1 Level Crossing (2010)", 1, setParts]]],
    models,
    ["parts", [["3001 Brick 2 x 4, Red", 1, 1]]],
  ]);
  expect(shoppingLines(bom.shopping?.asParts)?.slice(0, -1)).toEqual([
    ["track", [["53401 Train Track 6 Studs Wide Straight, Dark Bluish Grey", 4, 1], laidRun]],
    baseplates,
    road,
    models,
  ]);
  expect(bom.shopping?.asParts.at(-1)?.section).toBe("parts");
  const looseLabels = bom.shopping?.asParts.at(-1)?.lines.map((line) => line.label) ?? [];
  expect({
    movedNamedByCurrentNumber: looseLabels.some((label) => label.startsWith("3023b (was 3023), ")),
    rawLDrawMarks: looseLabels.filter((label) => label.includes("~")),
  }).toEqual({ movedNamedByCurrentNumber: true, rawLDrawMarks: [] });
  expect({
    asSets: shoppedParts(bom.shopping?.asSets),
    asParts: shoppedParts(bom.shopping?.asParts),
  }).toEqual({ asSets: bom.parts, asParts: bom.parts });
}, 120_000);

class MoreSetsLoader extends ModelSubsetLoader {
  constructor(
    private readonly palette: IPartBundleLoader,
    private readonly served: string,
    private readonly fileBytes: number,
  ) {
    super(palette, []);
  }

  override async loadOmrSets(lod: BundleLod): Promise<OmrSetsFile | null> {
    const [sets, index] = await Promise.all([super.loadOmrSets(lod), this.palette.loadIndex(lod)]);
    const entry = index.models.find((model) => model.name === this.served);
    if (!sets || !entry?.set?.theme) throw new Error(`the palette carries no set ${this.served}`);
    const theme = sets.themes.length;
    const set = sets.sets.number.length;
    return {
      ...sets,
      themes: [...sets.themes, entry.set.theme],
      sets: {
        number: [...sets.sets.number, entry.name],
        name: [...sets.sets.name, entry.set.name],
        year: [...sets.sets.year, entry.set.year],
        theme: [...sets.sets.theme, theme],
        parts: [...sets.sets.parts, entry.instances],
      },
      models: {
        file: [...sets.models.file, `${entry.name}.mpd`],
        variant: [...sets.models.variant, ""],
        sha256: [...sets.models.sha256, entry.sha256],
        bytes: [...sets.models.bytes, this.fileBytes],
        set: [...sets.models.set, set],
      },
    };
  }
}

function moreSetsEditor(served: string, fileBytes: number) {
  return startEditor([served], new BundleDirectoryFetcher(), [], (bound) => {
    const loader = new MoreSetsLoader(bound.get(PART_BUNDLE_LOADER), served, fileBytes);
    bound.rebind(PART_BUNDLE_LOADER).toConstantValue(loader);
    bound.rebind(MODEL_IMPORTER).toConstantValue(new InThreadModelImporter(loader));
  });
}

it("lists an official set whose file the More sets index pins, imported as that exact file, under Sets by its number and name and as its parts on request, and keeps a builder's edited copy under My models", async () => {
  const official = await pinnedOmrModel(`${PLACEABLE_SET}.mpd`);
  const bytes = new TextEncoder().encode(official);
  const { editor, backend, container } = await moreSetsEditor(PLACEABLE_SET, bytes.length);
  const set = await importUserFile(editor, `${PLACEABLE_SET}.mpd`, bytes);
  const edited = await importUserFile(
    editor,
    "my-level-crossing.mpd",
    new TextEncoder().encode(official.replace(/^1 4 /mu, "1 1 ")),
  );
  const place = placer(editor, backend);
  await place(set, 0, 0);
  await place(edited, 3_200, 0);
  editor.chooseItem(null);
  const partsOf = (id: string) => editor.snapshot().catalog.find((item) => item.id === id)?.parts;

  const bom = await container.get(BOM_SERVICE).billOfMaterials(editor, { kind: "world" });

  const mine = ["models", [["my-level-crossing.mpd", 1, partsOf(edited)]]];
  expect(shoppingLines(bom.shopping?.asSets)).toEqual([
    ["sets", [["7936-1 Level Crossing (2010)", 1, partsOf(set)]]],
    mine,
  ]);
  expect(
    shoppingLines(bom.shopping?.asParts)?.filter(
      ([section]) => section === "sets" || section === "models",
    ),
  ).toEqual([mine]);
  expect({
    asSets: shoppedParts(bom.shopping?.asSets),
    asParts: shoppedParts(bom.shopping?.asParts),
  }).toEqual({ asSets: bom.parts, asParts: bom.parts });
}, 180_000);

it("offers every baseplate and road plate in exactly the produced colours the bundle lists, placed as the kind its derived role names", async () => {
  const { editor, manifest } = await startEditor();

  const { catalog } = editor.snapshot();
  const catalogParts = manifest.parts.filter((p) => p.role === "ground" || p.role === "road");
  expect(catalogParts.length).toBeGreaterThan(0);
  const offeredOf = (id: string) => catalog.filter((item) => item.group === id);
  const offered = catalogParts.map((part) => [
    part.id,
    offeredOf(part.id).map((item) => item.color?.code),
    [...new Set(offeredOf(part.id).map((item) => item.kind))],
  ]);
  const produced = catalogParts.map((part) => [
    part.id,
    part.producedColors?.colors.map((color) => color.ldraw),
    [part.role === "road" ? "road-plate" : "baseplate"],
  ]);
  expect(offered).toEqual(produced);
}, 120_000);

interface MemoryWorld {
  header: WorldHeader;
  readonly shards: Map<string, WorldShardV2>;
  readonly notes: Map<string, NoteShardV2>;
}

class MemoryRepository extends MemoryKits implements IWorldRepository {
  private readonly worlds = new Map<string, MemoryWorld>();
  private readonly imports = new Map<string, LibraryImport>();
  private nextId = 1;

  constructor(private readonly archives: IWorldRepository | null = null) {
    super();
  }

  private planArchives(): IWorldRepository {
    if (!this.archives) throw new Error("this test packs and reads no plan files");
    return this.archives;
  }

  storedPlacements(): number {
    let count = 0;
    for (const world of this.worlds.values()) {
      for (const shard of world.shards.values()) count += shard.placements.length;
    }
    return count;
  }

  storedConsists(): number {
    return this.storedConsistRecords().length;
  }

  storedConsistRecords(): ReadonlyArray<ConsistRecordV1> {
    return [...this.worlds.values()].flatMap((world) => world.header.consists ?? []);
  }

  storedTrack(): number {
    let count = 0;
    for (const world of this.worlds.values()) {
      for (const shard of world.shards.values()) count += shard.track.length;
    }
    return count;
  }

  private entry(id: string, world: MemoryWorld): WorldIndexEntry {
    const manifest = worldManifest(world.header, [...world.shards.values()].map(shardEntry));
    return {
      id,
      name: world.header.name,
      placements: manifest.placements,
      track: manifest.track,
      shards: manifest.shards.length,
      savedAt: 0,
    };
  }

  async list(): Promise<ReadonlyArray<WorldIndexEntry>> {
    return [...this.worlds].map(([id, world]) => this.entry(id, world));
  }

  async create(
    header: WorldHeader,
    shards: ReadonlyArray<WorldShardV2>,
    notes: ReadonlyArray<NoteShardV2>,
  ): Promise<WorldIndexEntry> {
    const id = `world-${this.nextId++}`;
    this.worlds.set(id, { header, shards: new Map(), notes: new Map() });
    return this.save(id, { header, put: shards, drop: [], putNotes: notes, dropNotes: [] });
  }

  async restore(
    id: string,
    header: WorldHeader,
    shards: ReadonlyArray<WorldShardV2>,
    notes: ReadonlyArray<NoteShardV2>,
  ): Promise<WorldIndexEntry> {
    this.worlds.set(id, { header, shards: new Map(), notes: new Map() });
    return this.save(id, { header, put: shards, drop: [], putNotes: notes, dropNotes: [] });
  }

  async read(id: string): Promise<Decoded<StoredWorld>> {
    const world = this.worlds.get(id);
    if (!world) return { ok: false, issues: [{ path: id, message: "is not stored" }] };
    const shards = [...world.shards.values()];
    const notes = [...world.notes.values()];
    const manifest = worldManifest(world.header, shards.map(shardEntry), notes.map(noteShardEntry));
    return { ok: true, value: { id, manifest, shards, notes } };
  }

  async save(id: string, change: WorldChange): Promise<WorldIndexEntry> {
    const world = this.worlds.get(id) ?? {
      header: change.header,
      shards: new Map(),
      notes: new Map(),
    };
    world.header = change.header;
    for (const superChunk of change.drop) world.shards.delete(shardName(superChunk));
    for (const shard of change.put) world.shards.set(shardName(shard.superChunk), shard);
    for (const superChunk of change.dropNotes) world.notes.delete(shardName(superChunk));
    for (const shard of change.putNotes) world.notes.set(shardName(shard.superChunk), shard);
    this.worlds.set(id, world);
    return this.entry(id, world);
  }

  async remove(id: string): Promise<void> {
    this.worlds.delete(id);
  }

  async copyWith(
    id: string,
    name: string,
    extra: (placements: WorldShardV2["placements"]) => WorldShardV2["placements"],
  ): Promise<string> {
    const world = this.worlds.get(id);
    if (!world) throw new Error(`world ${id} is not stored`);
    const shards = [...world.shards.values()].map((shard) => ({
      ...shard,
      placements: [...shard.placements, ...extra(shard.placements)],
    }));
    return (await this.create({ ...world.header, name }, shards, [...world.notes.values()])).id;
  }

  async shardFiles(): Promise<never[]> {
    return [];
  }

  packArchive(): Uint8Array {
    return new Uint8Array();
  }

  async readArchive(): Promise<Decoded<WorldArchive>> {
    return { ok: false, issues: [{ path: "archive", message: "is not read in this test" }] };
  }

  async readWorldFiles(): Promise<Decoded<WorldArchive>> {
    return this.readArchive();
  }

  packPlanArchive(archive: PlanArchive): Uint8Array {
    return this.planArchives().packPlanArchive(archive);
  }

  readPlanArchive(bytes: Uint8Array): Promise<Decoded<PlanArchive>> {
    return this.planArchives().readPlanArchive(bytes);
  }

  async putImportedFiles(files: ReadonlyArray<LibraryImport>): Promise<void> {
    for (const file of files) this.imports.set(file.sha256, file);
  }

  async importedFile(sha256: string): Promise<StoredImport | undefined> {
    return this.imports.get(sha256);
  }

  async importNumbers(name: string): Promise<ReadonlyArray<number>> {
    return [...this.imports.values()].flatMap((file) => (file.name === name ? [file.number] : []));
  }
}

class FileRefusingRepository extends MemoryRepository {
  override async putImportedFiles(): Promise<void> {
    throw new DOMException("", "QuotaExceededError");
  }
}

function placerNow(editor: IEditor, backend: AimedBackend) {
  return (item: string, x: number, z: number) => {
    editor.chooseItem(item);
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    const { placements, refusedClicks, lastRefusal } = editor.snapshot();
    return { placements, refusedClicks, reason: lastRefusal?.reason ?? null };
  };
}

function queuedOf(editor: IEditor) {
  return { queuedPlacement: editor.snapshot().queuedPlacement };
}

const SETTLE_FRAMES = 10_000;

function unsettled(placement: PlacementHover | null | undefined): boolean {
  return placement?.settled === false || placement?.turnSettled === false;
}

async function settledHover(editor: IEditor, frame: () => Promise<void>) {
  for (let frames = 0; unsettled(editor.snapshot().hover?.placement); frames++) {
    if (frames >= SETTLE_FRAMES) {
      throw new Error(`the hover is still unsettled after ${SETTLE_FRAMES} frames`);
    }
    await frame();
  }
  return editor.snapshot().hover;
}

function placer(editor: IEditor, backend: AimedBackend) {
  const now = placerNow(editor, backend);
  return async (item: string, x: number, z: number) => {
    await chosen(editor, item);
    return now(item, x, z);
  };
}

async function queueSettled(editor: IEditor): Promise<void> {
  while (editor.snapshot().queuedPlacement !== null) {
    await new Promise<void>((resolve) => {
      const stop = editor.subscribe(() => {
        stop();
        resolve();
      });
    });
  }
}

function settledPlacer(editor: IEditor, backend: AimedBackend) {
  const now = placerNow(editor, backend);
  return async (item: string, x: number, z: number) => {
    await chosen(editor, item);
    now(item, x, z);
    await queueSettled(editor);
    const { placements, refusedClicks, lastRefusal } = editor.snapshot();
    return { placements, refusedClicks, reason: lastRefusal?.reason ?? null };
  };
}

it("a road plate hovered at a road baseplate's sidewalk, from one stud onto it to a stud clear of it, settles mating the sidewalk's edge studs, and the click takes exactly the pose shown", async () => {
  const { editor, backend, frame } = await startEditor([]);
  await placer(editor, backend)("ldraw:44336p04@72", 320, 320);
  await chosen(editor, "ldraw:69958@72");
  const shown = [];
  const clicked = [];
  for (const [x, z] of [
    [770, 320],
    [780, 320],
    [790, 320],
    [800, 320],
    [810, 330],
    [820, 300],
  ] as const) {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    const hover = await settledHover(editor, frame);
    const pose = hover?.placement?.pose;
    const offered = hover?.placement?.accepted === true && hover.refusal === null && pose;
    shown.push(offered ? [pose.x, pose.z, pose.yPlates] : "refused");
    const before = editor.snapshot().placements;
    editor.click(0, 0, 0);
    const placed = editor.snapshot().placements > before;
    const { x: xs, z: zs, yPlates } = editor.dump().placements;
    const last = xs.length - 1;
    clicked.push(placed ? [xs[last], zs[last], yPlates[last]] : "refused");
    if (placed) editor.undo(0);
  }
  expect(clicked).toEqual(shown);
  expect(shown).toEqual([
    [780, 320, 0],
    [780, 320, 0],
    [780, 320, 0],
    [780, 320, 0],
    [780, 340, 0],
    [780, 300, 0],
  ]);
}, 120_000);

const RECESSED_ROAD_PLATE = "ldraw:69958@72";
const BASEPLATE_32 = "ldraw:3811@2";

async function settledAt(
  editor: IEditor,
  backend: AimedBackend,
  frame: () => Promise<void>,
  x: number,
  z: number,
) {
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  const hover = await settledHover(editor, frame);
  const pose = hover?.placement?.pose;
  return { pose: pose ? [pose.x, pose.z] : null, snap: editor.snapshot().snap?.state ?? null };
}

it("snaps a road plate flush onto another on studded baseplates, from a stud short of or past each edge, since every lattice pose there mates the same studs", async () => {
  const { editor, backend, frame } = await startEditor([]);
  const place = placer(editor, backend);
  for (const [x, z] of [
    [320, 320],
    [960, 320],
    [320, 960],
    [960, 960],
  ] as const) {
    await place(BASEPLATE_32, x, z);
  }
  await place(RECESSED_ROAD_PLATE, 640, 640);
  await chosen(editor, RECESSED_ROAD_PLATE);
  const flush = [
    [960, 640],
    [320, 640],
    [640, 960],
    [640, 320],
  ] as const;
  const outcomes = [];
  for (const [x, z] of flush) {
    const normalX = Math.sign(x - 640);
    const normalZ = Math.sign(z - 640);
    for (const step of [-STUD, STUD]) {
      outcomes.push(
        await settledAt(editor, backend, frame, x + normalX * step, z + normalZ * step),
      );
    }
  }
  expect(outcomes).toEqual(
    flush.flatMap(([x, z]) => [
      { pose: [x, z], snap: "snapped" },
      { pose: [x, z], snap: "snapped" },
    ]),
  );
}, 120_000);

async function settledBesideAnOverhang(onBaseplate: boolean) {
  const { editor, backend, frame } = await startEditor([]);
  if (onBaseplate) await placer(editor, backend)(BASEPLATE_32, 320, 320);
  await placer(editor, backend)(RECESSED_ROAD_PLATE, 720, 320);
  await chosen(editor, RECESSED_ROAD_PLATE);
  editor.setSnapRoads(false);
  await settledAt(editor, backend, frame, 660, 660);
  const assisted = editor.snapshot().hover?.placement?.joints ?? 0;
  editor.setSnapRoads(true);
  const snapped = await settledAt(editor, backend, frame, 660, 660);
  const joints = editor.snapshot().hover?.placement?.joints ?? 0;
  return { ...snapped, keepsJoints: joints >= assisted };
}

it("road-snaps a plate only to a clean join that mates at least as many studs as where the assist settled, passing over the higher-ranked flush end that would mate fewer, and on the bare table to that end", async () => {
  expect(await settledBesideAnOverhang(true)).toEqual({
    pose: [560, 640],
    snap: "snapped",
    keepsJoints: true,
  });
  expect(await settledBesideAnOverhang(false)).toEqual({
    pose: [720, 640],
    snap: "snapped",
    keepsJoints: true,
  });
}, 120_000);

it("never road-snaps a modular's sidewalk across laid track: a hover clear of the rails stays at the cursor where the flush join would cross them", async () => {
  const modular = "omr:10190-1";
  const { editor, backend, frame, catalog } = await startEditor(["10190-1"]);
  await loadCatalogItem(catalog, modular);
  await placer(editor, backend)(modular, 320, 320);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [780, -320], [780, 960]);
  expect(editor.snapshot().track?.pieces).toBeGreaterThan(0);
  await chosen(editor, modular);
  expect(await settledAt(editor, backend, frame, 1260, 320)).toEqual({
    pose: [1260, 320],
    snap: "free",
  });
  editor.setPlacementMode("precise");
  expect(await settledAt(editor, backend, frame, 960, 320)).toMatchObject({ pose: [960, 320] });
  expect(editor.snapshot().hover?.refusal).toMatch(/would cross the track laid there/u);
}, 120_000);

it("keeps a road-snapped plate where it snapped while the cursor jitters within its stud, starting no new search", async () => {
  const { editor, backend, frame, container } = await startEditor([]);
  await placer(editor, backend)(RECESSED_ROAD_PLATE, 320, 320);
  await chosen(editor, RECESSED_ROAD_PLATE);
  expect(await settledAt(editor, backend, frame, 650, 320)).toEqual({
    pose: [640, 320],
    snap: "snapped",
  });
  const begin = vi.spyOn(container.get(PLACEMENT_SEARCH), "begin");
  for (const x of [655, 661, 662]) {
    backend.aim(x, 320);
    editor.pointerMove(0, 0);
    const pose = editor.snapshot().hover?.placement?.pose;
    expect({ pose: pose && [pose.x, pose.z], snap: editor.snapshot().snap?.state }).toEqual({
      pose: [640, 320],
      snap: "snapped",
    });
  }
  expect(begin).not.toHaveBeenCalled();
}, 120_000);

it.each([
  ["the placement mode", (editor: IEditor) => editor.setPlacementMode("precise")],
  ["the held precise override", (editor: IEditor) => editor.setPlacementModeOverride(true)],
] as const)(
  "switching to precise through %s after a road snap shows the cursor's pose, and the click takes it",
  async (_, toPrecise) => {
    const { editor, backend, frame } = await startEditor([]);
    await placer(editor, backend)(RECESSED_ROAD_PLATE, 320, 320);
    await chosen(editor, RECESSED_ROAD_PLATE);
    expect(await settledAt(editor, backend, frame, 660, 320)).toEqual({
      pose: [640, 320],
      snap: "snapped",
    });
    toPrecise(editor);
    const hover = await settledHover(editor, frame);
    const pose = hover?.placement?.pose;
    editor.click(0, 0, 0);
    expect({
      shown: pose && [pose.x, pose.z],
      snap: editor.snapshot().snap?.state,
      placed: placedXs(editor),
    }).toEqual({ shown: [660, 320], snap: "free", placed: [320, 660] });
  },
  120_000,
);

it("a road-snapped plate whose pointer leaves the canvas and comes back to the same stud snaps again, and the click places it there", async () => {
  const { editor, backend, frame } = await startEditor([]);
  await placer(editor, backend)(RECESSED_ROAD_PLATE, 320, 320);
  await chosen(editor, RECESSED_ROAD_PLATE);
  expect(await settledAt(editor, backend, frame, 660, 320)).toEqual({
    pose: [640, 320],
    snap: "snapped",
  });
  editor.pointerLeave();
  expect(await settledAt(editor, backend, frame, 662, 320)).toEqual({
    pose: [640, 320],
    snap: "snapped",
  });
  editor.click(0, 0, 0);
  expect({ placed: placedXs(editor), refused: editor.snapshot().refusedClicks }).toEqual({
    placed: [320, 640],
    refused: 0,
  });
}, 120_000);

it("turning road snap off after a snap shows the cursor's pose, and the click takes it", async () => {
  const { editor, backend, frame } = await startEditor([]);
  await placer(editor, backend)(RECESSED_ROAD_PLATE, 320, 320);
  await chosen(editor, RECESSED_ROAD_PLATE);
  expect(await settledAt(editor, backend, frame, 660, 320)).toEqual({
    pose: [640, 320],
    snap: "snapped",
  });
  editor.setSnapRoads(false);
  const pose = (await settledHover(editor, frame))?.placement?.pose;
  editor.click(0, 0, 0);
  expect({ shown: pose && [pose.x, pose.z], placed: placedXs(editor) }).toEqual({
    shown: [660, 320],
    placed: [320, 660],
  });
}, 120_000);

it("never pulls or turns a road plate in precise mode: a hover just clear of a road end stays at the cursor", async () => {
  const { editor, backend, frame } = await startEditor([]);
  await placer(editor, backend)(RECESSED_ROAD_PLATE, 320, 320);
  await chosen(editor, RECESSED_ROAD_PLATE);
  editor.setPlacementMode("precise");
  expect(await settledAt(editor, backend, frame, 660, 320)).toEqual({
    pose: [660, 320],
    snap: "free",
  });
}, 120_000);

it.each([
  { mode: "assist", landsAt: 640 },
  { mode: "precise", landsAt: 660 },
] as const)(
  "drags a road plate a stud short of another's road end in $mode mode, and road snap follows the mode: it lands at $landsAt",
  async ({ mode, landsAt }) => {
    const { editor, backend } = await startEditor([]);
    await placer(editor, backend)(RECESSED_ROAD_PLATE, 320, 320);
    await placer(editor, backend)(RECESSED_ROAD_PLATE, 1300, 320);
    editor.setPlacementMode(mode);
    expect(selectAt(editor, backend, 1300, 320)?.item).toBe(RECESSED_ROAD_PLATE);
    dragGroup(editor, backend, [1300, 320], [660, 320]);
    expect(placedXs(editor)).toEqual([320, landsAt]);
  },
  120_000,
);

it("never road-snaps a dragged road plate into a user's brick standing at the flush pose: it lands where it was dropped", async () => {
  const { editor, backend } = await startImportingEditor();
  const place = placer(editor, backend);
  await place(RECESSED_ROAD_PLATE, 320, 320);
  const brick = userRoadFile("my-brick.ldr", ["1 4 0 0 0 0 0 1 0 1 0 -1 0 0 3001.dat"]);
  const brickItem = await importUserFile(editor, "my-brick.ldr", brick);
  await place(brickItem, 500, 320);
  await place(RECESSED_ROAD_PLATE, 1300, 320);
  editor.chooseItem(null);
  expect(posesOf(editor)).toEqual(
    [
      `${brickItem} 500,320 y0`,
      `${RECESSED_ROAD_PLATE} 320,320 y0`,
      `${RECESSED_ROAD_PLATE} 1300,320 y0`,
    ].toSorted(),
  );
  expect(selectAt(editor, backend, 1300, 320)?.item).toBe(RECESSED_ROAD_PLATE);
  dragGroup(editor, backend, [1300, 320], [680, 320]);
  expect(placedXs(editor)).toEqual([320, 500, 680]);
}, 120_000);

function startConnectingEditor(models: ReadonlyArray<string> = []) {
  return startEditor(models, new BundleDirectoryFetcher(), [], (bound) => {
    const loader = bound.get(PART_BUNDLE_LOADER);
    const records = { read: (partId: string) => loader.readPartConnectors("standard", partId) };
    bound.rebind(MODEL_IMPORTER).toConstantValue(new InThreadModelImporter(loader, records));
  });
}

const OBSTACLES = [
  {
    obstacle: "stack of three 2×4 bricks",
    lines: [0, -24, -48].map((y) => `1 4 0 ${y} 0 0 0 1 0 1 0 -1 0 0 3001.dat`),
    at: [500, 320],
  },
  {
    obstacle: "1×6×5 brick",
    lines: ["1 4 0 0 0 0 0 1 0 1 0 -1 0 0 3754.dat"],
    at: [510, 320],
  },
] as const;

it.each(
  OBSTACLES.flatMap((entry) => [
    { ...entry, surface: "the bare table", onBaseplate: false },
    { ...entry, surface: "a user's own baseplate", onBaseplate: true },
  ]),
)(
  "road snap never moves a held plate into a non-road model, though the join would keep its joints: a user's $obstacle beside the flush pose, on $surface",
  async ({ lines, at: [x, z], onBaseplate }) => {
    const { editor, backend, frame } = await startConnectingEditor();
    const place = placer(editor, backend);
    if (onBaseplate) {
      const baseplate = userRoadFile("my-baseplate.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]);
      await place(await importUserFile(editor, "my-baseplate.ldr", baseplate), 320, 320);
    }
    await place(RECESSED_ROAD_PLATE, 320, 320);
    const obstacle = await importUserFile(
      editor,
      "my-obstacle.ldr",
      userRoadFile("my-obstacle.ldr", lines),
    );
    await chosen(editor, RECESSED_ROAD_PLATE);
    const withoutObstacle = await settledAt(editor, backend, frame, 680, 320);
    await place(obstacle, x, z);
    await chosen(editor, RECESSED_ROAD_PLATE);
    const settled = await settledAt(editor, backend, frame, 680, 320);
    const joints = editor.snapshot().hover?.placement?.joints ?? 0;
    expect({ withoutObstacle, withObstacle: settled, mated: joints > 0 }).toEqual({
      withoutObstacle: { pose: [640, 320], snap: "snapped" },
      withObstacle: { pose: [680, 320], snap: expect.not.stringMatching(/^snapped$/u) },
      mated: onBaseplate,
    });
  },
  120_000,
);

it("road snap checks a join at the height the held plate rests at: beside a road plate on a user's raised platform, it snaps flush on the platform", async () => {
  const { editor, backend, frame } = await startConnectingEditor();
  const place = placer(editor, backend);
  const legs = [-280, 280].flatMap((x) =>
    [-280, 280].map((z) => `1 4 ${x} 0 ${z} 1 0 0 0 1 0 0 0 1 3001.dat`),
  );
  const platform = userRoadFile("my-platform.ldr", [
    "1 2 0 -8 0 1 0 0 0 1 0 0 0 1 3811.dat",
    ...legs,
  ]);
  await place(await importUserFile(editor, "my-platform.ldr", platform), 320, 320);
  await place(RECESSED_ROAD_PLATE, 160, 320);
  const { refs, placements } = editor.dump();
  const roadPlateRow = placements.refId.findIndex((ref) => refs[ref] === RECESSED_ROAD_PLATE);
  const platformTop = placements.yPlates[roadPlateRow];
  await chosen(editor, RECESSED_ROAD_PLATE);
  const outcomes = [];
  for (const x of [500, 520]) {
    const settled = await settledAt(editor, backend, frame, x, 320);
    outcomes.push({ ...settled, yPlates: editor.snapshot().hover?.placement?.pose.yPlates });
  }
  expect(platformTop).toBeGreaterThan(0);
  expect(outcomes).toEqual(
    [500, 520].map(() => ({ pose: [480, 320], snap: "snapped", yPlates: platformTop })),
  );
}, 120_000);

const HELD_AT = [660, 660] as const;
const NEAREST_FLUSH = [720, 640] as const;

async function holdingUserRoadPlate(onBaseplate: boolean) {
  const started = await startConnectingEditor();
  const place = placer(started.editor, started.backend);
  if (onBaseplate) {
    const baseplate = userRoadFile("my-baseplate.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]);
    await place(await importUserFile(started.editor, "my-baseplate.ldr", baseplate), 320, 320);
  }
  const road = userRoadFile("my-road-plate.ldr", ["1 72 0 0 0 1 0 0 0 1 0 0 0 1 69958.dat"]);
  const roadPlate = await importUserFile(started.editor, "my-road-plate.ldr", road);
  await place(roadPlate, 720, 320);
  await chosen(started.editor, roadPlate);
  return started;
}

it("road snap moves a held user's road plate where the assist settled with no joints: on the bare table, to the flush pose nearest the cursor", async () => {
  const { editor, backend, frame } = await holdingUserRoadPlate(false);
  expect(await settledAt(editor, backend, frame, ...HELD_AT)).toEqual({
    pose: [...NEAREST_FLUSH],
    snap: "snapped",
  });
}, 120_000);

it("road snap never moves a held user's road plate to a join mating fewer studs than where the assist settled: on a user's own baseplate, it passes over the nearest flush pose, which mates fewer", async () => {
  const { editor, backend, frame } = await holdingUserRoadPlate(true);
  const jointsShown = () => editor.snapshot().hover?.placement?.joints;
  editor.setSnapRoads(false);
  await settledAt(editor, backend, frame, ...HELD_AT);
  const settledJoints = jointsShown();
  editor.setPlacementMode("precise");
  await settledAt(editor, backend, frame, ...NEAREST_FLUSH);
  const nearestFlushJoints = jointsShown();
  editor.setPlacementMode("assist");
  editor.setSnapRoads(true);
  const { pose } = await settledAt(editor, backend, frame, ...HELD_AT);
  expect(settledJoints).toBeGreaterThan(0);
  expect(nearestFlushJoints).toBeLessThan(settledJoints ?? 0);
  expect(pose).not.toEqual([...NEAREST_FLUSH]);
  expect(jointsShown()).toBeGreaterThanOrEqual(settledJoints ?? 0);
}, 120_000);

it.each([
  { baseplateZ: 320, landsAt: 160 },
  { baseplateZ: -20, landsAt: 140 },
])(
  "road-snaps a pasted or dragged road plate on baseplates only where the join mates at least the studs it had: baseplate at z $baseplateZ, lands at z $landsAt",
  async ({ baseplateZ, landsAt }) => {
    const { editor, backend } = await startEditor([]);
    const place = placer(editor, backend);
    await place(BASEPLATE_32, 320, 320);
    await place(BASEPLATE_32, 960, baseplateZ);
    await place(BASEPLATE_32, 960, 1600);
    await place(RECESSED_ROAD_PLATE, 480, 160);
    await place(RECESSED_ROAD_PLATE, 800, 1600);
    const roadPlates = () => posesOf(editor).filter((pose) => pose.startsWith(RECESSED_ROAD_PLATE));
    const onBaseplate = (x: number, z: number) => `${RECESSED_ROAD_PLATE} ${x},${z} y0`;
    expect(roadPlates()).toEqual([onBaseplate(480, 160), onBaseplate(800, 1600)]);
    editor.chooseItem(null);
    expect(selectAt(editor, backend, 800, 1600)?.item).toBe(RECESSED_ROAD_PLATE);
    editor.copySelection();
    editor.pasteClipboard();
    backend.aim(800, 140);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    const pasted = roadPlates();
    editor.undo(0);
    expect(selectAt(editor, backend, 800, 1600)?.item).toBe(RECESSED_ROAD_PLATE);
    dragGroup(editor, backend, [800, 1600], [800, 140]);
    expect({ pasted, dragged: roadPlates() }).toEqual({
      pasted: [onBaseplate(480, 160), onBaseplate(800, 1600), onBaseplate(800, landsAt)].toSorted(),
      dragged: [onBaseplate(480, 160), onBaseplate(800, landsAt)].toSorted(),
    });
  },
  120_000,
);

const L_OF_ROAD_PLATES = [
  [320, 320],
  [960, 320],
  [320, 960],
] as const;

async function cornerOfAnL(oneFile: boolean) {
  const { editor, backend, frame } = await startImportingEditor();
  const place = placer(editor, backend);
  if (oneFile) {
    const plates = L_OF_ROAD_PLATES.map(
      ([x, z]) => `1 72 ${x - 320} 0 ${320 - z} 1 0 0 0 1 0 0 0 1 44336p04.dat`,
    );
    const file = userRoadFile("l-of-road-plates.ldr", plates);
    await place(await importUserFile(editor, "l-of-road-plates.ldr", file), 640, 640);
  } else {
    for (const [x, z] of L_OF_ROAD_PLATES) await place("ldraw:44336p04@72", x, z);
  }
  await chosen(editor, "ldraw:44336p04@72");
  const hover = await settledAt(editor, backend, frame, 980, 980);
  const { joinedCells, mismatchedCells } = editor.snapshot().snap ?? {};
  editor.click(0, 0, 0);
  const { refusedClicks, roads } = editor.snapshot();
  return {
    hover,
    joinedCells,
    mismatchedCells,
    refusedClicks,
    mismatchedAfter: roads.mismatchedCells,
  };
}

it("road-snaps a plate into the empty corner of an L of road plates alike whether the L is one user's file or three plates", async () => {
  const threePlates = await cornerOfAnL(false);
  expect(threePlates).toMatchObject({
    hover: { pose: [960, 960], snap: "snapped" },
    mismatchedCells: 0,
  });
  expect(threePlates.joinedCells).toBeGreaterThan(0);
  expect(await cornerOfAnL(true)).toEqual(threePlates);
}, 240_000);

const TILE_LDU = 640;
const ROAD_ROW_XS = [-2240, -1600, -960, -320, 320, 960];
const ROAD_ROW_Z = -320;
const BESIDE_ROAD_Z = -960;
const OFF_PLATE_GRID_X = -900;

async function roadRowAlongX(editor: IEditor, backend: AimedBackend): Promise<void> {
  await chosen(editor, "ldraw:44336p04@72");
  editor.rotate(0, 1);
  for (const x of ROAD_ROW_XS) {
    backend.aim(x, ROAD_ROW_Z);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
  }
  editor.chooseItem(null);
}

async function heldBesideRoad(
  editor: IEditor,
  backend: AimedBackend,
  frame: () => Promise<void>,
  item: string,
  x: number,
) {
  await chosen(editor, item);
  backend.aim(x, BESIDE_ROAD_Z);
  editor.pointerMove(0, 0);
  await settledHover(editor, frame);
  const { snap, hover } = editor.snapshot();
  return { snap: snap?.state, x: hover?.placement?.pose.x, refusal: hover?.refusal ?? null };
}

it("road-snaps buildings beside a road where the cursor holds them, so Market Street sits flush against the Pet Shop though its overhang puts its footprint's centre a stud off its pose", async () => {
  const { editor, backend, frame, catalog } = await startEditor(["10218-1", "10190-1"]);
  await roadRowAlongX(editor, backend);
  await loadCatalogItem(catalog, "omr:10218-1");
  await loadCatalogItem(catalog, "omr:10190-1");
  const petShop = await heldBesideRoad(editor, backend, frame, "omr:10218-1", -960);
  editor.click(0, 0, 0);
  const flush = (petShop.x ?? 0) + TILE_LDU;
  const market = await heldBesideRoad(editor, backend, frame, "omr:10190-1", flush);

  expect({ petShop, market }).toEqual({
    petShop: { snap: "snapped", x: -960, refusal: null },
    market: { snap: "snapped", x: flush, refusal: null },
  });
}, 120_000);

it("road-snaps a user's road plate with a brick hanging off one edge to the pose under the cursor, between the road plates' corners", async () => {
  const { editor, backend, frame } = await startImportingEditor();
  await roadRowAlongX(editor, backend);
  const plate = userRoadFile("my-awning-plate.ldr", [
    "1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336p04.dat",
    "1 4 0 -24 320 0 0 1 0 1 0 -1 0 0 3001.dat",
  ]);
  const item = await importUserFile(editor, "my-awning-plate.ldr", plate);
  await chosen(editor, item);
  editor.rotate(0, 1);

  expect(await heldBesideRoad(editor, backend, frame, item, OFF_PLATE_GRID_X)).toEqual({
    snap: "snapped",
    x: OFF_PLATE_GRID_X,
    refusal: null,
  });
}, 120_000);

it("joins road plates to a user's street of a road plate, a grass baseplate and a parked car with a tile roof: the road joins, the grass edge refuses nothing and the car overlaps nothing", async () => {
  const { editor, backend } = await startImportingEditor();
  const street = userRoadFile("my-street-with-grass.ldr", [
    "1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336p01.dat",
    "1 2 640 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
    "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 15 0 -32 0 1 0 0 0 1 0 0 0 1 87079.dat",
  ]);
  const place = placer(editor, backend);
  await place(await importUserFile(editor, "my-street-with-grass.ldr", street), 640, 320);
  for (const z of [-320, -960, -1600]) await place("ldraw:44336p04@72", 320, z);
  await place("ldraw:44336p04@72", 1600, 320);
  expect(editor.snapshot()).toMatchObject({
    placements: 5,
    refusedClicks: 0,
    roads: { joinedCells: 3 * 32, mismatchedCells: 0, overlaps: 0 },
  });
}, 120_000);

it("reads a user's own street's road counts in precise mode, where no road snap is kept, and changes them when the held street moves from past the table's edge to beside its own placed copy", async () => {
  const { editor, backend, frame } = await startImportingEditor();
  const street = await importUserFile(
    editor,
    "my-street.ldr",
    userRoadFile("my-street.ldr", ["1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336p04.dat"]),
  );
  await placer(editor, backend)(street, 320, 320);
  editor.setPlacementMode("precise");
  const readoutAt = async (x: number, z: number) => {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    const pose = (await settledHover(editor, frame))?.placement?.pose;
    const snap = editor.snapshot().snap;
    return {
      pose: pose ? [pose.x, pose.z] : null,
      readout: snap && {
        state: snap.state,
        metCells: snap.metCells,
        joinedCells: snap.joinedCells,
        joinedRoadCells: snap.joinedRoadCells,
        mismatchedCells: snap.mismatchedCells,
        overlappingCells: snap.overlappingCells,
      },
    };
  };
  const away = await readoutAt(4160, 4160);
  const beside = await readoutAt(320, 960);

  expect({ away, beside }).toEqual({
    away: {
      pose: [4160, 4160],
      readout: {
        state: "free",
        metCells: 0,
        joinedCells: 0,
        joinedRoadCells: 0,
        mismatchedCells: 0,
        overlappingCells: 0,
      },
    },
    beside: {
      pose: [320, 960],
      readout: {
        state: "free",
        metCells: 32,
        joinedCells: 32,
        joinedRoadCells: 20,
        mismatchedCells: 0,
        overlappingCells: 0,
      },
    },
  });
}, 120_000);

const USERS_SIDEWALK = [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  ...[-280, -200, -120, -40, 40, 120, 200, 280].map(
    (x) => `1 71 ${x} -8 300 1 0 0 0 1 0 0 0 1 87079.dat`,
  ),
];

const USERS_COTTAGE = [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
  "1 15 -40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 -40 -48 -60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 40 -48 -60 1 0 0 0 1 0 0 0 1 3001.dat",
];

async function heldRoadAt(
  editor: IEditor,
  backend: HeadlessBackend,
  frame: () => Promise<void>,
  item: string,
  [x, z, rot]: readonly [number, number, number],
) {
  await chosen(editor, item);
  backend.aim(-20_000, -20_000);
  editor.pointerMove(0, 0);
  for (let turn = 0; turn < 4 && editor.snapshot().ghostRot !== rot; turn++) editor.rotate(0, 1);
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  const pose = (await settledHover(editor, frame))?.placement?.pose;
  const feedback = placementFeedback(editor.snapshot());
  return {
    pose: pose ? [pose.x, pose.z, pose.rot] : null,
    tone: feedback?.tone ?? null,
    ghost: backend.verdict?.tone ?? null,
    road: (feedback?.lines ?? [])
      .filter((line) => line.kind === "road" || line.kind === "road-issue")
      .map(lineText),
  };
}

it("tells a held road plate it sits flush a plate below a user's own tiled sidewalk, and that its road dead-ends against a user's cottage with no flat top at all", async () => {
  const { editor, backend, frame } = await startImportingEditor();
  const place = placer(editor, backend);
  const sidewalk = await importUserFile(
    editor,
    "my-sidewalk.ldr",
    userRoadFile("my-sidewalk.ldr", USERS_SIDEWALK),
  );
  const cottage = await importUserFile(
    editor,
    "my-cottage.ldr",
    userRoadFile("my-cottage.ldr", USERS_COTTAGE),
  );
  await place(sidewalk, 320, 320);
  await place(cottage, 2560, 2560);
  const { refs, placements } = editor.dump();
  const at = placements.refId.findIndex((ref) => refs[ref] === cottage);
  const cottageX = placements.x[at] ?? 0;
  const roadEndZ = (placements.z[at] ?? 0) - 160 - 320;
  const road = "ldraw:44336p04@72";

  expect({
    alongTheSidewalk: await heldRoadAt(editor, backend, frame, road, [320, -320, 1]),
    endOnToTheCottage: await heldRoadAt(editor, backend, frame, road, [cottageX, roadEndZ, 0]),
  }).toEqual({
    alongTheSidewalk: {
      pose: [320, -320, 1],
      tone: "fits",
      ghost: "fits",
      road: ["Flush with my-sidewalk.ldr along 32 studs, its edge a plate higher"],
    },
    endOnToTheCottage: {
      pose: [cottageX, roadEndZ, 0],
      tone: "warns",
      ghost: "warns",
      road: ["Road or sidewalk dead-ends against my-cottage.ldr on 16 studs"],
    },
  });
}, 120_000);

it("warns on the chip and the ghost while a held road piece's road dead-ends against a road end or doesn't line up with it, and says the road continues once a piece joins it", async () => {
  const { editor, backend, frame } = await startEditor([]);
  await placer(editor, backend)("ldraw:44336p04@72", 0, 0);
  const southOfIt = (item: string, rot: number) =>
    heldRoadAt(editor, backend, frame, item, [0, 640, rot]);

  expect({
    curveAway: await southOfIt("ldraw:44342p02@72", 0),
    dualCarriageway: await southOfIt("ldraw:30225b@72", 0),
    straight: await southOfIt("ldraw:44336p04@72", 0),
  }).toEqual({
    curveAway: {
      pose: [0, 640, 0],
      tone: "warns",
      ghost: "warns",
      road: ["Road or sidewalk dead-ends against 44336p04 32×32 on 20 studs"],
    },
    dualCarriageway: {
      pose: [0, 640, 0],
      tone: "warns",
      ghost: "warns",
      road: [
        "Road edge doesn't line up with 44336p04 32×32 on 4 studs: another width or curb",
        "Road or sidewalk continues into 44336p04 32×32 on 16 studs",
      ],
    },
    straight: {
      pose: [0, 640, 0],
      tone: "fits",
      ghost: "fits",
      road: ["Road or sidewalk continues into 44336p04 32×32 on 20 studs"],
    },
  });
}, 120_000);

it("marks a placed road end flush once a user's cottage stands beside it and open again when it's undone, and lists a mismatch first among the road edges to look at", async () => {
  const { editor, backend } = await startImportingEditor();
  const place = placer(editor, backend);
  const cottage = await importUserFile(
    editor,
    "my-cottage.ldr",
    userRoadFile("my-cottage.ldr", USERS_COTTAGE),
  );
  await place("ldraw:44336p04@72", 0, 0);
  const edges = () => {
    const { joinedCells, openCells, flushCells, mismatchedCells, toLookAt } =
      editor.snapshot().roads;
    return { joinedCells, openCells, flushCells, mismatchedCells, first: toLookAt[0]?.status };
  };
  const alone = edges();
  await place(cottage, 0, -480);
  const besideTheCottage = edges();
  editor.undo(0);
  const undone = edges();
  await place("ldraw:30225b@72", 0, 640);
  const besideADualCarriageway = edges();

  expect({ alone, besideTheCottage, undone, besideADualCarriageway }).toEqual({
    alone: { joinedCells: 0, openCells: 40, flushCells: 0, mismatchedCells: 0, first: "open" },
    besideTheCottage: {
      joinedCells: 0,
      openCells: 24,
      flushCells: 16,
      mismatchedCells: 0,
      first: "open",
    },
    undone: { joinedCells: 0, openCells: 40, flushCells: 0, mismatchedCells: 0, first: "open" },
    besideADualCarriageway: expect.objectContaining({ first: "mismatch" }),
  });
  expect(besideADualCarriageway.mismatchedCells).toBeGreaterThan(0);
}, 120_000);

const PLATE_ON_BASEPLATE = [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 72 -160 -16 160 1 0 0 0 1 0 0 0 1 69958.dat",
];

async function roadEndsOfAPlateOnABaseplate(oneFile: boolean) {
  const { editor, backend, frame } = await startImportingEditor();
  const place = placer(editor, backend);
  if (oneFile) {
    const scene = userRoadFile("my-corner.ldr", PLATE_ON_BASEPLATE);
    await place(await importUserFile(editor, "my-corner.ldr", scene), 320, 320);
  } else {
    const [baseplateLine = "", plateLine = ""] = PLATE_ON_BASEPLATE;
    const baseplate = userRoadFile("my-baseplate.ldr", [baseplateLine]);
    await place(await importUserFile(editor, "my-baseplate.ldr", baseplate), 320, 320);
    const plate = userRoadFile("my-road-plate.ldr", [plateLine.replace("-160 -16 160", "0 0 0")]);
    await place(await importUserFile(editor, "my-road-plate.ldr", plate), 160, 160);
  }
  const ends = editor.snapshot().roads.issues.filter((issue) => issue.status === "open");
  await chosen(editor, "ldraw:69958@72");
  const outcomes = [];
  for (const end of ends) {
    const middle = (end.from + end.to) / 2;
    const outward = end.side.startsWith("max") ? 1 : -1;
    const acrossX = end.side.endsWith("X");
    const flush = end.line + outward * 160;
    const short = flush + outward * STUD;
    const [x, z] = acrossX ? [short, middle] : [middle, short];
    outcomes.push({
      end: `${end.side} ${end.line}`,
      ...(await settledAt(editor, backend, frame, x, z)),
    });
  }
  return outcomes;
}

it("road-snaps a plate to each road end of a user's road plate on their own baseplate alike in one file or two, ends facing the baseplate included", async () => {
  const twoFiles = await roadEndsOfAPlateOnABaseplate(false);
  expect(twoFiles).toHaveLength(4);
  expect(twoFiles.every((outcome) => outcome.snap === "snapped")).toBe(true);
  expect(await roadEndsOfAPlateOnABaseplate(true)).toEqual(twoFiles);
}, 240_000);

it("places a user's car with a tile roof on a road and a road under a user's car alike, in either order", async () => {
  const car = userRoadFile("my-car.ldr", [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 15 0 -24 0 1 0 0 0 1 0 0 0 1 87079.dat",
  ]);
  const placedInOrder = async (carFirst: boolean) => {
    const { editor, backend } = await startImportingEditor();
    const item = await importUserFile(editor, "my-car.ldr", car);
    const place = placer(editor, backend);
    const steps = [() => place(item, 100, 100), () => place("ldraw:44336p04@72", 320, 320)];
    for (const step of carFirst ? steps : steps.toReversed()) await step();
    const { placements, refusedClicks, roads } = editor.snapshot();
    return { placements, refusedClicks, overlaps: roads.overlaps };
  };
  const roadFirst = await placedInOrder(false);
  expect(roadFirst).toEqual({ placements: 2, refusedClicks: 0, overlaps: 0 });
  expect(await placedInOrder(true)).toEqual(roadFirst);
}, 120_000);

const MY_ROAD_AMONG_GRASS = [
  "1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336p04.dat",
  "1 2 -640 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 2 640 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 2 -640 0 640 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 2 640 0 640 1 0 0 0 1 0 0 0 1 3811.dat",
];
const GREY_ROAD = "ldraw:44336p04@72";
const THE_GAP: Ground = [960, 320];
const GAP_ON_THE_GRID = `${GREY_ROAD} ${THE_GAP[0]},${THE_GAP[1]} y0`;
const OFF_THE_GRID_IN_THE_GAP: ReadonlyArray<Ground> = [
  [40, 40],
  [-60, 80],
  [140, 100],
  [-140, 0],
  [0, -280],
  [300, -260],
].map(([dx = 0, dz = 0]) => [THE_GAP[0] + dx, THE_GAP[1] + dz]);
const ON_MY_ROAD: Ground = [960, 880];

async function besideMyRoadAmongGrass() {
  const started = await startImportingEditor();
  const { editor, backend } = started;
  const file = userRoadFile("my-road-among-grass.ldr", MY_ROAD_AMONG_GRASS);
  const street = await importUserFile(editor, "my-road-among-grass.ldr", file);
  await placer(editor, backend)(street, 960, 640);
  await chosen(editor, GREY_ROAD);
  return started;
}

it("road-snaps a road baseplate held anywhere over the gap a user's road continues into between their grass baseplates onto the 32-stud grid, flush with that road, and a click or a drag takes that pose; road snap off, or a cursor on the user's road, leaves it refused at the cursor", async () => {
  const { editor, backend, frame } = await besideMyRoadAmongGrass();
  const hovered = [];
  for (const [x, z] of OFF_THE_GRID_IN_THE_GAP) {
    hovered.push(await settledAt(editor, backend, frame, x, z));
  }
  editor.click(0, 0, 0);
  const clicked = {
    placed: posesOf(editor).filter((pose) => pose.startsWith(GREY_ROAD)),
    refusedClicks: editor.snapshot().refusedClicks,
    roads: editor.snapshot().roads,
  };
  editor.undo(0);
  const onMyRoad = await settledAt(editor, backend, frame, ...ON_MY_ROAD);
  const [offX = 0, offZ = 0] = OFF_THE_GRID_IN_THE_GAP[0] ?? [];
  editor.setSnapRoads(false);
  const snapOff = await settledAt(editor, backend, frame, offX, offZ);
  editor.setSnapRoads(true);
  await placer(editor, backend)(GREY_ROAD, 3200, 320);
  editor.chooseItem(null);
  expect(selectAt(editor, backend, 3200, 320)?.item).toBe(GREY_ROAD);
  dragGroup(editor, backend, [3200, 320], [offX, offZ]);

  expect({ hovered, clicked, onMyRoad, snapOff }).toEqual({
    hovered: OFF_THE_GRID_IN_THE_GAP.map(() => ({ pose: [...THE_GAP], snap: "snapped" })),
    clicked: {
      placed: [GAP_ON_THE_GRID],
      refusedClicks: 0,
      roads: expect.objectContaining({ joinedCells: 32, mismatchedCells: 0, overlaps: 0 }),
    },
    onMyRoad: { pose: [...ON_MY_ROAD], snap: "refused" },
    snapOff: { pose: [offX, offZ], snap: null },
  });
  expect(posesOf(editor).filter((pose) => pose.startsWith(GREY_ROAD))).toEqual([GAP_ON_THE_GRID]);
}, 240_000);

async function besideTheLevelCrossing() {
  const crossing = "omr:10128-1";
  const { editor, backend, frame, catalog } = await startEditor(["10128-1"]);
  await loadCatalogItem(catalog, crossing);
  await placer(editor, backend)(crossing, 100, 100);
  await chosen(editor, "ldraw:44336p04@72");
  editor.rotate(0);
  return { editor, backend, frame };
}

it.each([-640, -400, -300])(
  "road-snaps a road plate aimed at x %i, clear of the level-crossing set or into it, to the flush join at the set's road end, and the click places it there (#150)",
  async (x) => {
    const { editor, backend, frame } = await besideTheLevelCrossing();
    expect(await settledAt(editor, backend, frame, x, 300)).toEqual({
      pose: [-540, 260],
      snap: "snapped",
    });
    expect(editor.snapshot().snap).toMatchObject({ joinedCells: 29, mismatchedCells: 0 });
    editor.click(0, 0, 0);
    expect(editor.snapshot()).toMatchObject({
      placements: 2,
      refusedClicks: 0,
      roads: { joinedCells: 29, mismatchedCells: 0, overlaps: 0 },
    });
  },
  240_000,
);

it("road-snaps a road plate dragged into the level-crossing set out to the flush join at the set's road end", async () => {
  const { editor, backend } = await besideTheLevelCrossing();
  backend.aim(-1600, 300);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  editor.chooseItem(null);
  expect(selectAt(editor, backend, -1600, 300)?.item).toBe("ldraw:44336p04@72");
  const dragged = dragGroup(editor, backend, [-1600, 300], [-400, 300]);
  expect(dragged.gesture).toMatchObject({ kind: "move", refusal: null });
  expect(posesOf(editor).filter((pose) => pose.startsWith("ldraw:44336p04@72"))).toEqual([
    "ldraw:44336p04@72 -540,260 y0",
  ]);
  expect(editor.snapshot().roads).toMatchObject({ joinedCells: 29, mismatchedCells: 0 });
}, 240_000);

it("reads a road plate held over a placed road plate of another thickness as refused, as the click is", async () => {
  const { editor, backend } = await startEditor([]);
  await placer(editor, backend)("ldraw:69958@72", 320, 320);
  await chosen(editor, "ldraw:44336p04@72");
  backend.aim(320, 320);
  editor.pointerMove(0, 0);
  expect(editor.snapshot().snap).toMatchObject({ state: "refused", overlappingCells: 256 });
  editor.click(0, 0, 0);
  expect(editor.snapshot()).toMatchObject({
    placements: 1,
    lastRefusal: { overlappingCells: 256 },
  });
}, 120_000);

it.each([
  { held: "ldraw:44336p04@72", refused: true },
  { held: "ldraw:69958@72", refused: false },
] as const)(
  "with $held held over a road baseplate, click, fill and move agree: refused when its road would rest in the baseplate's road cells at the same height, accepted when it stacks above them",
  async ({ held, refused }) => {
    const baseplate = "ldraw:44336p04@72";
    const withBaseplate = async () => {
      const started = await startEditor([]);
      await placer(started.editor, started.backend)(baseplate, 320, 320);
      return started;
    };

    const clicking = await withBaseplate();
    const clicked = await placer(clicking.editor, clicking.backend)(held, 320, 320);

    const hovering = await withBaseplate();
    await chosen(hovering.editor, held);
    hovering.backend.aim(320, 320);
    hovering.editor.pointerMove(0, 0);
    const hover = hovering.editor.snapshot().hover;
    const hovered = hover?.placement?.accepted === true && hover.refusal === null;

    const filling = await withBaseplate();
    await chosen(filling.editor, held);
    dragFill(filling.editor, filling.backend, [320, 320], [340, 340]);

    const moving = await withBaseplate();
    await placer(moving.editor, moving.backend)(held, 1600, 320);
    expect(selectAt(moving.editor, moving.backend, 1600, 320)?.item).toBe(held);
    moving.editor.moveSelectionTo(16, 16, 0);

    expect({
      hovered,
      clicked: clicked.placements,
      filled: filling.editor.snapshot().placements,
      moved: placedXs(moving.editor),
    }).toEqual(
      refused
        ? { hovered: false, clicked: 1, filled: 1, moved: [320, 1600] }
        : { hovered: true, clicked: 2, filled: 2, moved: [320, 320] },
    );
  },
  120_000,
);

function userRoadFile(name: string, parts: ReadonlyArray<string>): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 ${name}, a user's own model`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test",
      `0 !LICENSE ${CC_BY_4}`,
      ...parts,
      "",
    ].join("\n"),
  );
}

it("sets a user's own tile into the slot through a user's own road model, where the model's box would have refused it, and its road joins the slot's sides", async () => {
  const { editor, backend } = await startImportingEditor();
  const slotted = await importUserFile(
    editor,
    "my-slotted-road.ldr",
    userRoadFile("my-slotted-road.ldr", [
      "1 71 -40 0 -20 1 0 0 0 1 0 0 0 1 3068b.dat",
      "1 71 40 0 -20 1 0 0 0 1 0 0 0 1 3068b.dat",
      "1 71 -40 0 20 1 0 0 0 1 0 0 0 1 3022.dat",
      "1 71 40 0 20 1 0 0 0 1 0 0 0 1 3022.dat",
    ]),
  );
  const tile = await importUserFile(
    editor,
    "my-tile-and-plate.ldr",
    userRoadFile("my-tile-and-plate.ldr", [
      "1 71 0 0 -20 1 0 0 0 1 0 0 0 1 3068b.dat",
      "1 71 0 0 20 1 0 0 0 1 0 0 0 1 3022.dat",
    ]),
  );
  await placer(editor, backend)(slotted, 320, 320);
  const before = editor.snapshot().roads;
  const set = await placer(editor, backend)(tile, 320, 320);
  expect(set).toMatchObject({ placements: 2, refusedClicks: 0 });
  expect(before).toMatchObject({ joinedCells: 0, mismatchedCells: 0 });
  expect(editor.snapshot().roads).toMatchObject({
    joinedCells: 8,
    mismatchedCells: 0,
    overlaps: 0,
  });
}, 120_000);

it("fills a user's own road model with unlike ends in a row: every tile places, and the plan reports where the ends mismatch", async () => {
  const { editor, backend } = await startImportingEditor();
  const unlike = await importUserFile(
    editor,
    "my-unlike-ends.ldr",
    userRoadFile("my-unlike-ends.ldr", [
      "1 71 -60 0 0 0 0 1 0 1 0 -1 0 0 87079.dat",
      "1 71 -20 0 0 0 0 1 0 1 0 -1 0 0 87079.dat",
      "1 71 20 0 0 0 0 1 0 1 0 -1 0 0 87079.dat",
      "1 71 60 0 0 1 0 0 0 1 0 0 0 1 3068b.dat",
      "1 71 60 0 -30 1 0 0 0 1 0 0 0 1 3023.dat",
      "1 71 60 0 30 1 0 0 0 1 0 0 0 1 3023.dat",
    ]),
  );
  await chosen(editor, unlike);
  dragFill(editor, backend, [320, 320], [880, 320]);
  expect(editor.snapshot().lastFill).toMatchObject({ placed: 4, refused: 0, reason: null });
  expect(editor.snapshot().roads).toMatchObject({ joinedCells: 3 * 2, mismatchedCells: 3 * 2 });
}, 120_000);

function placedXs(editor: IEditor): ReadonlyArray<number> {
  return Array.from(editor.dump().placements.x).toSorted((a, b) => a - b);
}

it.each([false, true])(
  "a road curve held at a road straight's open end keeps its turn until R, which turns it only to the turns that fit, and the click lays the turn the ghost shows (assist settling over many frames: %s)",
  async (slow) => {
    const { editor, backend, frame } = await startEditor([]);
    await chosen(editor, "ldraw:44336p04@72");
    backend.aim(320, 320);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    await chosen(editor, "ldraw:44342p02@72");
    const clock = slow ? slowClock() : null;
    backend.aim(320, 960);
    editor.pointerMove(0, 0);
    await settledHover(editor, frame);
    const shown = () => {
      const { ghostRot, snap } = editor.snapshot();
      return { ghostRot, fit: snap?.state === "snapped" ? ghostRot : null };
    };
    expect(shown().ghostRot).toBe(0);
    for (const direction of [1, -1] as const) {
      const turns = [];
      for (let press = 0; press < 4; press++) {
        editor.rotate(0, direction);
        await settledHover(editor, frame);
        const turned = shown();
        editor.pointerMove(0, 0);
        await settledHover(editor, frame);
        expect(shown()).toEqual(turned);
        turns.push(turned);
      }
      for (const turn of turns) expect(turn.fit).toBe(turn.ghostRot);
      const rots = turns.map((turn) => turn.ghostRot);
      expect(new Set(rots).size).toBe(2);
      expect(rots.filter((rot, i) => i > 0 && rot === rots[i - 1])).toEqual([]);
    }
    const shownRot = shown().ghostRot;
    editor.click(0, 0, 0);
    clock?.mockRestore();
    const { placements } = editor.dump();
    expect(placements.rot.at(-1)).toBe(shownRot);
  },
  120_000,
);

function selectAt(editor: IEditor, backend: AimedBackend, x: number, z: number) {
  editor.chooseItem(null);
  backend.aim(x, z);
  editor.click(0, 0, 0);
  return editor.snapshot().selection?.primary ?? null;
}

function throwSwitchAt(editor: IEditor, backend: AimedBackend, x: number, z: number): void {
  selectAt(editor, backend, x, z);
  editor.throwSelectedSwitches(0);
}

it("selects a switch's run on a double-click in select mode without throwing it or adding an undo step, and throws the selected switch from the Throw action, one undo step that undo sets back", async () => {
  const { editor, backend } = await startEditor();
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-48 * STUD, 0], [0, 0]);
  editor.dropTrackEnd();
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  editor.chooseItem(null);
  const lever = editor.snapshot().track?.switches[0];
  if (!lever) throw new Error("the laid switch has no lever");
  const state = () => {
    const { track, history, selection } = editor.snapshot();
    return {
      lever: track?.switches[0]?.lever,
      undoLabel: history.undoLabel,
      undoDepth: history.undoDepth,
      selected: selection?.members.length ?? 0,
    };
  };

  const laid = state();
  backend.aim(lever.xLdu, lever.zLdu);
  editor.click(0, 0, 0);
  editor.click(0, 0, 0);
  editor.selectTrackPath(0, 0, "run");
  const doubleClicked = state();
  expect(doubleClicked).toEqual({ ...laid, selected: editor.snapshot().track?.pieces });
  editor.throwSelectedSwitches(0);
  const thrown = state();
  editor.undo(0);
  const undone = state();

  expect({ thrown, undone }).toEqual({
    thrown: {
      lever: "branching",
      undoLabel: "throw switch",
      undoDepth: laid.undoDepth + 1,
      selected: doubleClicked.selected,
    },
    undone: doubleClicked,
  });
}, 120_000);

function turnOutcome(editor: IEditor, direction: 1 | -1) {
  editor.rotate(0, direction);
  const { selection, selectionRefusal, lastRefusal } = editor.snapshot();
  return {
    rot: selection?.primary.kind === "model" ? selection.primary.rot : null,
    yPlates: selection?.primary.kind === "model" ? selection.primary.yPlates : null,
    refusal: selectionRefusal,
    roadCells: lastRefusal ? lastRefusal.mismatchedCells + lastRefusal.overlappingCells : null,
  };
}

it("refuses to turn a module while a set lifted onto it rests on it, turns the set itself, and turns the module once the set is gone", async () => {
  const { editor, backend, catalog } = await startEditor([PLAIN_MODULE_MODEL, PLACEABLE_SET]);
  await loadCatalogItem(catalog, PLAIN_MODULE);
  await loadCatalogItem(catalog, SET);
  const place = placer(editor, backend);
  await place(PLAIN_MODULE, 320, 320);
  await place(SET, 320, 320);
  const corner = 20;

  expect(selectAt(editor, backend, corner, corner)?.item).toBe(PLAIN_MODULE);
  const moduleUnderSet = turnOutcome(editor, 1);
  const moduleUnderSetBack = turnOutcome(editor, -1);
  const setSelection = selectAt(editor, backend, 320, 320);
  expect(setSelection?.item).toBe(SET);
  const setYPlates = setSelection?.kind === "model" ? setSelection.yPlates : null;
  const setOnModule = turnOutcome(editor, -1);
  editor.deleteSelection(0);
  expect(selectAt(editor, backend, corner, corner)?.item).toBe(PLAIN_MODULE);
  const bareModule = turnOutcome(editor, -1);

  const refused = {
    rot: 0,
    yPlates: 0,
    refusal: expect.stringContaining(`${PLACEABLE_SET} Level Crossing (2010) rests on it`),
    roadCells: 0,
  };
  expect(setYPlates).toBeGreaterThan(0);
  expect({ moduleUnderSet, moduleUnderSetBack, setOnModule, bareModule }).toEqual({
    moduleUnderSet: refused,
    moduleUnderSetBack: refused,
    setOnModule: { rot: 3, yPlates: setYPlates, refusal: null, roadCells: 0 },
    bareModule: { rot: 3, yPlates: 0, refusal: null, roadCells: 0 },
  });
}, 120_000);

it("turns a placed road plate into a mismatch with its neighbour without refusing it, and the readout and the plan's road join rule report the mismatch", async () => {
  const { editor, backend, container } = await startEditor([]);
  const plans = container.get(PLAN_SERVICE);
  const planId = oneTableRoom(plans);
  const straight = "ldraw:44336p04@72";
  await placer(editor, backend)(DUAL_CARRIAGEWAY, 320, 320);
  await chosen(editor, straight);
  editor.rotate(0, 1);
  backend.aim(320, 960);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0));
  const joinedFirst = {
    mismatchedCells: editor.snapshot().roads.mismatchedCells,
    roadJoin: plans.issues(planId).filter((issue) => issue.rule === "roadJoin").length,
  };

  expect(selectAt(editor, backend, 320, 960)?.item).toBe(straight);
  const turned = turnOutcome(editor, 1);
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0));
  const roadJoin = plans.issues(planId).filter((issue) => issue.rule === "roadJoin");

  expect(joinedFirst).toEqual({ mismatchedCells: 0, roadJoin: 0 });
  expect(turned).toEqual({ rot: 2, yPlates: 0, refusal: null, roadCells: null });
  expect(editor.snapshot().roads.mismatchedCells).toBeGreaterThan(0);
  expect(roadJoin.length).toBeGreaterThan(0);
  expect(roadJoin.every((issue) => issue.severity === "error")).toBe(true);
}, 120_000);

const READ_ONLY_REFUSED: ReadonlyArray<CommandId> = [
  "rotate",
  "nudge-right",
  "delete",
  "duplicate",
  "draw-track",
  "undo",
];

function editsOffered(snapshot: ReturnType<IEditor["snapshot"]>) {
  return {
    selected: snapshot.selection !== null,
    offered: READ_ONLY_REFUSED.filter((id) => commandEnabled(id, snapshot)),
  };
}

class HeldElsewhereLocks implements IWorldLocks {
  readonly held = new Set<string>();

  async hold(id: string): Promise<WorldLease> {
    return {
      exclusive: !this.held.has(id),
      whenExclusive: new Promise<void>(() => undefined),
      release: () => undefined,
    };
  }
}

it("offers none of the world's editing commands in a world another tab holds, and shows its saved tables without drawing more", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  const realLoader = container.get(PART_BUNDLE_LOADER);
  container.rebind(PART_BUNDLE_LOADER).toConstantValue(new ModelSubsetLoader(realLoader, []));
  const backend = new HeadlessBackend();
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const repository = new MemoryRepository();
  container.rebind(WORLD_REPOSITORY).toConstantValue(repository);
  const locks = new HeldElsewhereLocks();
  container.rebind(WORLD_LOCKS).toConstantValue(locks);
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  const selectBaseplate = () => {
    editor.chooseItem(null);
    backend.aim(0, 0);
    editor.click(0, 0, 0);
    return editor.snapshot();
  };

  const plans = container.get(PLAN_SERVICE);
  const tablesAndTools = () => ({
    tables: plans.plans().flatMap((plan) => plan.footprint.tables).length,
    mode: editor.snapshot().mode,
    drawTables: commandEnabled("draw-tables", editor.snapshot()),
    undo: commandEnabled("undo", editor.snapshot()),
  });
  await chosen(editor, BASEPLATE);
  editor.click(0, 0, 0);
  expect(editsOffered(selectBaseplate())).toEqual({ selected: true, offered: READ_ONLY_REFUSED });
  drawTable(editor, backend, [-640, -640], [640, 640]);
  await vi.waitFor(() =>
    expect(editor.snapshot()).toMatchObject({ unsavedEdits: false, world: { save: "saved" } }),
  );
  const first = editor.snapshot().world?.id;
  if (!first) throw new Error("no current world");
  expect(await editor.newWorld("Second")).toBe(true);
  const inSecond = tablesAndTools();

  locks.held.add(first);
  expect(await editor.openWorld(first)).toBe(true);
  const readOnly = selectBaseplate();
  expect(readOnly.readOnly).toBe(true);
  expect(editsOffered(readOnly)).toEqual({ selected: true, offered: [] });
  const held = { poses: posesOf(editor), turns: turnsOf(editor) };
  editor.moveSelectionTo(40, 0, 0);
  editor.turnSelectedModelTo(2, 0);
  expect({ poses: posesOf(editor), turns: turnsOf(editor) }).toEqual(held);

  drawTable(editor, backend, [640, 640], [1280, 1280]);
  editor.undo(0);
  expect({ inSecond, readOnly: tablesAndTools() }).toEqual({
    inSecond: { tables: 0, mode: "select", drawTables: true, undo: false },
    readOnly: { tables: 1, mode: "select", drawTables: false, undo: false },
  });
}, 120_000);

function drawnChunks(backend: HeadlessBackend): string {
  return [...backend.chunks]
    .toSorted(([a], [b]) => a - b)
    .map(([key, chunk]) => {
      const parts = [...chunk.partIndex.subarray(0, chunk.count)].map((i) => backend.partIds[i]);
      const poses = [...chunk.matrices.subarray(0, chunk.count * INSTANCE_MATRIX_FLOATS)].map(
        (value) => value.toFixed(3),
      );
      return `${key}:${parts.join(",")}:${poses.join(",")}`;
    })
    .join("|");
}

function dragTrack(
  editor: IEditor,
  backend: AimedBackend,
  from: readonly [number, number],
  to: readonly [number, number],
): void {
  backend.aim(...from);
  editor.pointerMove(0, 0);
  expect(editor.dragStart(0, 0)).toBe(true);
  backend.aim(...to);
  editor.dragMove(0, 0);
  editor.dragEnd(0, 0, 0);
}

function layoutState(editor: IEditor) {
  const { refs, placements, laidTrack } = editor.dump();
  const poses = placements.refId
    .map(
      (ref, i) =>
        `${refs[ref]} ${placements.x[i]} ${placements.z[i]} ${placements.yPlates[i]} ${placements.rot[i]}`,
    )
    .toSorted();
  const track = editor.snapshot().track;
  return { poses, laidTrack, openEnds: track?.openEnds, joins: track?.joins };
}

const HALF_TURN_CURVES = 8;
const ROAD_STRAIGHT = "ldraw:44336p04@72";
const RIGHT_SWITCH = "ldraw:75541-f1";
const NINE_VOLT_CURVE = "ldraw:74747";

const NINE_VOLT_STRAIGHT = "ldraw:74746";
const NINE_VOLT_CROSSING = "ldraw:32087";
const SWITCHES: ReadonlySet<string> = new Set(["ldraw:75541-f1", "ldraw:75542-f1"]);
const CROSSOVER_LINES_APART = 32 * STUD;
const USERS_YARD = new URL("../../../import/test-data/my-twin-line-yard.ldr", import.meta.url);

class MemorySmartTrackStore implements ISmartTrackStore {
  readonly saved: boolean[] = [];

  constructor(private on: boolean) {}

  load(): boolean {
    return this.on;
  }

  save(on: boolean): void {
    this.on = on;
    this.saved.push(on);
  }
}

function laidRefs(editor: IEditor): ReadonlyArray<string> {
  return editor.dump().laidTrack.map((piece) => piece.ref);
}

it("with Smart track on, a stroke across laid track lays the catalog crossing in place of the straight it fits as one undo step, and once S turns it off for good the same stroke stops short as before", async () => {
  const store = new MemorySmartTrackStore(true);
  const { editor, backend, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      bound.rebind(SMART_TRACK_STORE).toConstantValue(store);
    },
  );
  const camera = container.get(EDITOR_CAMERA);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [0, 0], [128 * STUD, 0]);
  const line = layoutState(editor);
  const smartBefore = editor.snapshot().track?.smart;
  dragTrack(editor, backend, [72 * STUD, -40 * STUD], [72 * STUD, 40 * STUD]);
  const crossed = laidRefs(editor);
  const crossedTrack = editor.snapshot().track;
  const label = editor.snapshot().history.undoLabel;
  editor.undo(0);
  const undone = layoutState(editor);
  runEditorAction(editor, camera, "toggle-smart-track", 0);
  const smartAfter = editor.snapshot().track?.smart;
  dragTrack(editor, backend, [72 * STUD, -40 * STUD], [72 * STUD, 40 * STUD]);
  const plain = laidRefs(editor);

  expect(line.laidTrack.map((piece) => piece.ref)).toEqual(Array(8).fill(NINE_VOLT_STRAIGHT));
  expect(smartBefore).toBe(true);
  expect(crossed.filter((ref) => ref === NINE_VOLT_CROSSING)).toHaveLength(1);
  expect(crossed.filter((ref) => ref === NINE_VOLT_STRAIGHT).length).toBeGreaterThan(7);
  expect(crossedTrack).toMatchObject({ openEnds: 4, coincidentEndIssues: 0, lastCommit: "laid" });
  expect(crossedTrack?.joins).toBe(crossed.length - 1);
  expect(label).toBe(`lay ${crossed.length - 7} pieces in place of 1`);
  expect(undone).toEqual(line);
  expect({ smartAfter, saved: store.saved }).toEqual({ smartAfter: false, saved: [false] });
  expect(plain).not.toContain(NINE_VOLT_CROSSING);
  expect(editor.snapshot().track).toMatchObject({
    lastCommit: "laid",
    lastBlock: { kind: "track" },
    lastNoFit: null,
  });
}, 120_000);

it("with Smart track on, a stroke from one laid line to a parallel one composes a crossover of two switches as one undo step, and a stroke ending on the track of a user's own layout imported from their .ldr stops short without cutting into it", async () => {
  const { editor, backend } = await startEditor([], new BundleDirectoryFetcher(), [], (bound) => {
    bound.rebind(SMART_TRACK_STORE).toConstantValue(new MemorySmartTrackStore(true));
    bound
      .rebind(MODEL_IMPORTER)
      .toConstantValue(
        new InThreadModelImporter(
          bound.get(PART_BUNDLE_LOADER),
          servedConnectors(bound.get(PART_BUNDLE_LOADER)),
        ),
      );
  });
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [0, 0], [128 * STUD, 0]);
  dragTrack(editor, backend, [0, CROSSOVER_LINES_APART], [128 * STUD, CROSSOVER_LINES_APART]);
  const lines = layoutState(editor);
  dragTrack(editor, backend, [20 * STUD, 8], [100 * STUD, CROSSOVER_LINES_APART - 8]);
  const crossover = { refs: laidRefs(editor), track: editor.snapshot().track };
  const label = editor.snapshot().history.undoLabel;
  editor.undo(0);
  const undone = layoutState(editor);
  const yard = await importUserFile(editor, "my-twin-line-yard.ldr", await readFile(USERS_YARD));
  editor.setPlacementMode("precise");
  await placer(editor, backend)(yard, 0, -2400);
  const west = editor
    .dump()
    .trackEnds.filter((end) => end.heading === ZETA16_ORDER / 2 && end.zLdu < -1600)
    .toSorted((a, b) => b.zLdu - a.zLdu)[0];
  if (!west) throw new Error("the user's yard has no open end facing west");
  editor.chooseItem(TRACK_ITEM_ID);
  const before = laidRefs(editor).length;
  dragTrack(
    editor,
    backend,
    [west.xLdu + 30 * STUD, west.zLdu + 40 * STUD],
    [west.xLdu + 60 * STUD, west.zLdu + 8],
  );
  const ontoYard = { laid: laidRefs(editor), track: editor.snapshot().track };

  expect(lines.laidTrack).toHaveLength(16);
  expect(crossover.refs.filter((ref) => SWITCHES.has(ref))).toHaveLength(2);
  expect(crossover.track).toMatchObject({
    openEnds: 4,
    coincidentEndIssues: 0,
    lastCommit: "joined",
  });
  expect(label).toBe(`lay ${crossover.refs.length - 12} pieces in place of 4`);
  expect(undone).toEqual(lines);
  expect(ontoYard.laid.length).toBeGreaterThanOrEqual(before);
  expect(ontoYard.laid.slice(0, before)).toEqual(laidRefs(editor).slice(0, before));
  expect(ontoYard.laid.filter((ref) => SWITCHES.has(ref))).toEqual([]);
  expect(ontoYard.track).toMatchObject({ lastBlock: { kind: "track" }, lastNoFit: null });
}, 240_000);

it("never cuts into the track of a user's own layout imported from their .ldr, and from that layout's open end lays a crossing through laid track that joins the layout exactly", async () => {
  const { editor, backend } = await startEditor([], new BundleDirectoryFetcher(), [], (bound) => {
    bound.rebind(SMART_TRACK_STORE).toConstantValue(new MemorySmartTrackStore(true));
    bound
      .rebind(MODEL_IMPORTER)
      .toConstantValue(
        new InThreadModelImporter(
          bound.get(PART_BUNDLE_LOADER),
          servedConnectors(bound.get(PART_BUNDLE_LOADER)),
        ),
      );
  });
  const yard = await importUserFile(editor, "my-twin-line-yard.ldr", await readFile(USERS_YARD));
  editor.setPlacementMode("precise");
  await placer(editor, backend)(yard, 0, 0);
  const west = editor
    .dump()
    .trackEnds.filter((end) => end.heading === ZETA16_ORDER / 2)
    .toSorted((a, b) => b.zLdu - a.zLdu)[0];
  if (!west) throw new Error("the user's yard has no open end facing west");
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(
    editor,
    backend,
    [west.xLdu + 40 * STUD, west.zLdu - 24 * STUD],
    [west.xLdu + 40 * STUD, west.zLdu + 24 * STUD],
  );
  const acrossYard = { laid: laidRefs(editor), track: editor.snapshot().track };
  editor.undo(0);
  dragTrack(
    editor,
    backend,
    [west.xLdu - 40 * STUD, west.zLdu - 40 * STUD],
    [west.xLdu - 40 * STUD, west.zLdu + 40 * STUD],
  );
  const before = editor.snapshot().track;
  dragTrack(editor, backend, [west.xLdu, west.zLdu], [west.xLdu - 80 * STUD, west.zLdu]);
  const after = editor.snapshot().track;
  const laid = laidRefs(editor);

  expect(acrossYard.laid).not.toContain(NINE_VOLT_CROSSING);
  expect(acrossYard.track).toMatchObject({ lastBlock: { kind: "track" }, lastNoFit: null });
  expect(laid.filter((ref) => ref === NINE_VOLT_CROSSING)).toHaveLength(1);
  expect(after?.coincidentEndIssues).toBe(0);
  expect((after?.joins ?? 0) - (before?.joins ?? 0)).toBe(
    after && before ? after.pieces - before.pieces + 1 : -1,
  );
}, 240_000);

it("selects a laid track piece by clicking it and deletes it as one step that undo restores and re-selects", async () => {
  const { editor, backend } = await startEditor([]);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-24 * STUD, 0], [24 * STUD, 0]);
  const laid = layoutState(editor);

  const picked = selectAt(editor, backend, 0, 0);
  const cleared = selectAt(editor, backend, 0, 40 * STUD);
  selectAt(editor, backend, 0, 0);
  editor.deleteSelection(0);
  const deleted = layoutState(editor);
  const afterDelete = editor.snapshot();
  editor.undo(0);
  const restored = layoutState(editor);
  const reselected = editor.snapshot().selection?.primary ?? null;
  editor.redo(0);

  expect(picked).toMatchObject({
    kind: "track",
    item: `${TRACK_PIECE_PREFIX}${NINE_VOLT_STRAIGHT}`,
  });
  expect(cleared).toBeNull();
  expect({
    pieces: deleted.laidTrack.length,
    openEnds: deleted.openEnds,
    joins: deleted.joins,
    selection: afterDelete.selection,
    undo: afterDelete.history.undoLabel,
  }).toEqual({
    pieces: laid.laidTrack.length - 1,
    openEnds: (laid.openEnds ?? 0) + 2,
    joins: (laid.joins ?? 0) - 2,
    selection: null,
    undo: "delete",
  });
  expect(restored).toEqual(laid);
  expect(reselected).toEqual(picked);
  expect(layoutState(editor)).toEqual(deleted);
});

it("undoes and redoes model and track edits in the order they happened, each track gesture one step named by what it laid", async () => {
  const { editor, backend } = await startEditor([]);
  const place = placer(editor, backend);
  const states = [layoutState(editor)];
  const labels: Array<string | null> = [];
  const record = () => {
    states.push(layoutState(editor));
    labels.push(editor.snapshot().history.undoLabel);
  };

  await place(BASEPLATE, 0, 0);
  record();
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-16 * STUD, 0], [16 * STUD, 0]);
  record();
  editor.dropTrackEnd();
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${NINE_VOLT_CURVE}`);
  backend.aim(16 * STUD, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const heldCommit = editor.snapshot().track?.lastCommit;
  record();
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [51 * STUD, 100 * STUD], [99 * STUD, 100 * STUD]);
  record();
  dragTrack(editor, backend, [163 * STUD, 100 * STUD], [211 * STUD, 100 * STUD]);
  record();
  dragTrack(editor, backend, [99 * STUD, 100 * STUD], [163 * STUD, 100 * STUD]);
  const closureCommit = editor.snapshot().track?.lastCommit;
  record();
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`);
  backend.aim(0, 200 * STUD);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  record();
  const lever = editor.snapshot().track?.switches[0];
  if (!lever) throw new Error("the laid switch has no lever");
  const drawnBeforeThrow = drawnChunks(backend);
  throwSwitchAt(editor, backend, lever.xLdu, lever.zLdu);
  const drawnAfterThrow = drawnChunks(backend);
  record();
  await place(BASEPLATE, 64 * STUD, 0);
  record();
  let drawnAfterUndoingThrow = "";

  expect({ heldCommit, closureCommit }).toEqual({ heldCommit: "joined", closureCommit: "joined" });
  expect(labels).toEqual([
    "place",
    "lay 2 pieces",
    "lay 1 piece",
    "lay 3 pieces",
    "lay 3 pieces",
    "lay 4 pieces",
    "lay 1 piece",
    "throw switch",
    "place",
  ]);
  expect(states.map((state) => [state.poses.length, state.laidTrack.length])).toEqual([
    [0, 0],
    [1, 0],
    [1, 2],
    [1, 3],
    [1, 6],
    [1, 9],
    [1, 13],
    [1, 14],
    [1, 14],
    [2, 14],
  ]);
  expect(states[8]?.laidTrack).not.toEqual(states[7]?.laidTrack);

  for (let step = states.length - 1; step > 0; step--) {
    editor.undo(0);
    if (labels[step - 1] === "throw switch") drawnAfterUndoingThrow = drawnChunks(backend);
    expect(layoutState(editor), `after undoing edit ${step}`).toEqual(states[step - 1]);
  }
  expect(drawnAfterThrow).not.toBe(drawnBeforeThrow);
  expect(drawnAfterUndoingThrow).toBe(drawnBeforeThrow);
  expect(editor.snapshot().history.undo).toBeNull();
  for (let step = 1; step < states.length; step++) {
    expect(editor.snapshot().history.redoLabel).toBe(labels[step - 1]);
    editor.redo(0);
    expect(layoutState(editor), `after redoing edit ${step}`).toEqual(states[step]);
  }
  expect(editor.snapshot().history.redo).toBeNull();
}, 120_000);

function trackRowsOf(delta: PlanDelta) {
  const removed: number[] = [];
  const added: number[] = [];
  const updated: number[] = [];
  for (let k = 0; k < delta.removalCount; k++) {
    if (delta.removalSegment[k] === TRACK_SEGMENT) removed.push(delta.removalSource[k] ?? -1);
  }
  for (let e = 0; e < delta.writeCount; e++) {
    if (delta.writeSegment[e] !== TRACK_SEGMENT) continue;
    (delta.writeKind[e] === WRITE_ADD ? added : updated).push(delta.writeSource[e] ?? -1);
  }
  return { removed, added, updated };
}

function pieceRange(from: number, to: number): number[] {
  return Array.from({ length: to - from }, (_, i) => from + i);
}

function trackRows(added: number[], removed: number[] = [], updated: number[] = []) {
  return { deltas: [{ removed, added, updated }] };
}

it("sends the plan each track step's rows and saves its lifted pieces, on commit, undo and redo alike", async () => {
  const { editor, backend, container } = await startEditor([]);
  const plans = container.get(PLAN_SERVICE);
  const session = container.get(WORLD_SESSION);
  const apply = plans.apply.bind(plans);
  let applied: Array<ReturnType<typeof trackRowsOf>> = [];
  vi.spyOn(plans, "apply").mockImplementation((delta) => {
    applied.push(trackRowsOf(delta));
    apply(delta);
  });
  const trackEdited = vi.spyOn(session, "trackEdited");
  const setTrack = vi.spyOn(container.get(RAIL_YARD), "setTrack");
  const step = (act: () => void) => {
    applied = [];
    trackEdited.mockClear();
    setTrack.mockClear();
    act();
    return {
      deltas: applied,
      lifted: trackEdited.mock.calls.map(([lifted]) => lifted.map((piece) => piece.index)),
      railsSet: setTrack.mock.calls.length,
    };
  };

  await placer(editor, backend)(BASEPLATE, 0, 0);
  plans.createPlan({
    name: "Room",
    roomWidthMm: 4000,
    roomDepthMm: 4000,
    originChunkX: -2,
    originChunkZ: -2,
  });
  const plansAt = [plans.materialize()];
  const drawnBeforeTrack = drawnChunks(backend);
  let drawnFirstLay = "";
  let drawnFirstLayUndone = "";
  let drawnFirstLayRedone = "";
  const gestures: Array<() => void> = [
    () => {
      editor.chooseItem(TRACK_ITEM_ID);
      dragTrack(editor, backend, [-16 * STUD, 0], [16 * STUD, 0]);
    },
    () => {
      editor.dropTrackEnd();
      editor.chooseItem(`${TRACK_PIECE_PREFIX}${NINE_VOLT_CURVE}`);
      backend.aim(16 * STUD, 0);
      editor.pointerMove(0, 0);
      editor.click(0, 0, 0);
    },
    () => {
      editor.chooseItem(TRACK_ITEM_ID);
      dragTrack(editor, backend, [51 * STUD, 100 * STUD], [99 * STUD, 100 * STUD]);
    },
    () => dragTrack(editor, backend, [163 * STUD, 100 * STUD], [211 * STUD, 100 * STUD]),
    () => dragTrack(editor, backend, [99 * STUD, 100 * STUD], [163 * STUD, 100 * STUD]),
    () => {
      editor.chooseItem(`${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`);
      backend.aim(0, 200 * STUD);
      editor.pointerMove(0, 0);
      editor.click(0, 0, 0);
    },
    () => {
      const lever = editor.snapshot().track?.switches[0];
      if (!lever) throw new Error("the laid switch has no lever");
      throwSwitchAt(editor, backend, lever.xLdu, lever.zLdu);
    },
  ];
  const committed = gestures.map((gesture, i) => {
    const seen = step(gesture);
    if (i === 0) drawnFirstLay = drawnChunks(backend);
    plansAt.push(plans.materialize());
    return seen;
  });
  const undone = gestures.map((_, i) => {
    const seen = step(() => editor.undo(0));
    if (i === gestures.length - 1) drawnFirstLayUndone = drawnChunks(backend);
    expect(plans.materialize(), `plan after undoing step ${gestures.length - i}`).toEqual(
      plansAt[gestures.length - i - 1],
    );
    return seen;
  });
  const redone = gestures.map((_, i) => {
    const seen = step(() => editor.redo(0));
    if (i === 0) drawnFirstLayRedone = drawnChunks(backend);
    expect(plans.materialize(), `plan after redoing step ${i + 1}`).toEqual(plansAt[i + 1]);
    return seen;
  });

  const laidRows = [
    pieceRange(0, 2),
    [2],
    pieceRange(3, 6),
    pieceRange(6, 9),
    pieceRange(9, 13),
    [13],
  ];
  expect(committed).toEqual([
    ...laidRows.map((added) => ({ ...trackRows(added), lifted: [[]], railsSet: 1 })),
    { ...trackRows([], [], [13]), lifted: [[13]], railsSet: 1 },
  ]);
  expect(undone).toEqual([
    { ...trackRows([], [], [13]), lifted: [[13]], railsSet: 1 },
    ...laidRows
      .toReversed()
      .map((removed) => ({ ...trackRows([], removed), lifted: [removed], railsSet: 1 })),
  ]);
  expect(redone).toEqual(committed);
  expect(drawnFirstLay).not.toBe(drawnBeforeTrack);
  expect({ undone: drawnFirstLayUndone, redone: drawnFirstLayRedone }).toEqual({
    undone: drawnBeforeTrack,
    redone: drawnFirstLay,
  });
  expect(plansAt.at(-1)?.placements).toHaveLength(15);
  expect(
    plansAt.map(
      (plan) => plan.checks[0]?.issues.filter((issue) => issue.rule === "trackOpenEnd").length,
    ),
  ).toEqual([0, 2, 2, 4, 6, 4, 7, 7]);
}, 120_000);

const STRAIGHT_53401_LDU = 320;
const CROSSING_RUN_LDU = 3 * STRAIGHT_53401_LDU;
const LONE_STRAIGHT_AT_LDU = { x: 320, z: 300 } as const;
const LDU_PER_MM = 5 / 2;
const PLAN_POSITION = /\((-?\d+) mm, (-?\d+) mm\)/u;

function endPositionsLdu(
  messages: ReadonlyArray<string>,
): ReadonlyArray<readonly [number, number]> {
  return messages.map((message) => {
    const match = PLAN_POSITION.exec(message);
    if (!match) throw new Error(`no plan position in "${message}"`);
    return [Number(match[1]) * LDU_PER_MM, Number(match[2]) * LDU_PER_MM] as const;
  });
}

function runsAlongZ(ends: ReadonlyArray<readonly [number, number]>) {
  const byX = Map.groupBy(ends, ([x]) => x);
  return [...byX]
    .map(([x, run]) => {
      const zs = run.map(([, z]) => z);
      return {
        x,
        ends: run.length,
        lengthLdu: Math.max(...zs) - Math.min(...zs),
        midZ: (Math.max(...zs) + Math.min(...zs)) / 2,
      };
    })
    .toSorted((a, b) => a.lengthLdu - b.lengthLdu);
}

it("lists a placed set's own open track ends in the plan where its file puts them, telling listeners once per place, undo and redo", async () => {
  const { editor, backend, container, catalog } = await startEditor([PLACEABLE_SET]);
  const plans = container.get(PLAN_SERVICE);
  const set = `omr:${PLACEABLE_SET}`;
  await loadCatalogItem(catalog, set);
  const planId = plans.createPlan({
    name: "Room",
    roomWidthMm: 4000,
    roomDepthMm: 4000,
    originChunkX: -2,
    originChunkZ: -2,
  });
  const rows = () =>
    plans
      .issues(planId)
      .filter((issue) => issue.rule === "trackOpenEnd")
      .map((issue) => issue.message);
  const seen: Array<ReadonlyArray<string>> = [];
  plans.subscribe(() => seen.push(rows()));
  await placer(editor, backend)(set, 0, 0);
  const placed = rows();
  editor.undo(0);
  editor.redo(0);
  const [lone, crossing] = runsAlongZ(endPositionsLdu(placed));

  expect([lone, crossing].map((run) => [run?.ends, run?.lengthLdu])).toEqual([
    [2, STRAIGHT_53401_LDU],
    [2, CROSSING_RUN_LDU],
  ]);
  expect(Math.abs((lone?.x ?? 0) - (crossing?.x ?? 0))).toBe(LONE_STRAIGHT_AT_LDU.x);
  expect(Math.abs((lone?.midZ ?? 0) - (crossing?.midZ ?? 0))).toBe(LONE_STRAIGHT_AT_LDU.z);
  for (const message of placed) expect(message).toContain(` on ${PLACEABLE_SET} `);
  expect(seen).toEqual([placed, [], placed]);
}, 120_000);

it("refuses to throw a switch a train stands on, whether the throw comes from a click, an undo or a redo", async () => {
  const { editor, backend, container, catalog } = await startEditor([LOCOMOTIVE.slice(4)]);
  const yard = container.get(RAIL_YARD);
  await loadCatalogItem(catalog, LOCOMOTIVE);
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  editor.chooseItem(TRACK_ITEM_ID);
  for (const heading of [0, ZETA16_ORDER / 2]) {
    const end = editor.dump().trackEnds.find((open) => open.heading === heading);
    if (!end) throw new Error(`the switch has no end at heading ${heading}`);
    const from = [onLattice(end.xLdu), onLattice(end.zLdu)] as const;
    const away = heading === 0 ? 1 : -1;
    dragTrack(editor, backend, from, [from[0] + away * 128 * STUD, from[1]]);
  }
  const lever = () => editor.snapshot().track?.switches[0];
  const at = lever();
  if (!at) throw new Error("the laid switch has no lever");
  const outcome = () => ({
    lever: lever()?.lever,
    undoDepth: editor.snapshot().history.undoDepth,
    redoDepth: editor.snapshot().history.redoDepth,
    refusal: editor.snapshot().lastRefusal?.reason ?? null,
    refusals: editor.snapshot().refusedClicks,
  });
  const clickSwitch = () => {
    editor.chooseItem(TRACK_ITEM_ID);
    backend.aim(at.xLdu, at.zLdu);
    editor.pointerMove(0, 0);
    editor.dragStart(0, 0);
    editor.dragEnd(0, 0, 0);
  };
  clickSwitch();
  const thrown = outcome();
  await placer(editor, backend)(LOCOMOTIVE, Math.round(at.xLdu), Math.round(at.zLdu));
  const train = yard.trains()[0]?.handle;
  if (!train || yard.standingOn(at.placement) !== train) {
    throw new Error("the locomotive does not stand on the switch");
  }
  clickSwitch();
  const clicked = outcome();
  editor.undo(0);
  const trainLifted = outcome();
  const standingOn = yard.standingOn.bind(yard);
  const stillStanding = vi
    .spyOn(yard, "standingOn")
    .mockImplementation((placement) =>
      placement === at.placement ? train : standingOn(placement),
    );
  editor.undo(0);
  const undoRefused = outcome();
  stillStanding.mockRestore();
  editor.undo(0);
  const undone = outcome();
  vi.spyOn(yard, "standingOn").mockImplementation((placement) =>
    placement === at.placement ? train : standingOn(placement),
  );
  editor.redo(0);
  const redoRefused = outcome();

  const refusal = expect.stringContaining("is on this switch");
  expect({ thrown, clicked, trainLifted, undoRefused, undone, redoRefused }).toEqual({
    thrown: { lever: "branching", undoDepth: 4, redoDepth: 0, refusal: null, refusals: 0 },
    clicked: { lever: "branching", undoDepth: 5, redoDepth: 0, refusal, refusals: 1 },
    trainLifted: { lever: "branching", undoDepth: 4, redoDepth: 1, refusal, refusals: 1 },
    undoRefused: { lever: "branching", undoDepth: 4, redoDepth: 1, refusal, refusals: 2 },
    undone: { lever: "straight", undoDepth: 3, redoDepth: 2, refusal, refusals: 2 },
    redoRefused: { lever: "straight", undoDepth: 3, redoDepth: 2, refusal, refusals: 3 },
  });
}, 120_000);

it("frames the active plan's room with the placements on Fit all in Plan mode, and the placements alone in Build", async () => {
  const { editor, backend, container } = await startEditor([]);
  const camera = container.get(EDITOR_CAMERA);
  const plans = container.get(PLAN_SERVICE);
  plans.createPlan({
    name: "Hall",
    roomWidthMm: 9000,
    roomDepthMm: 7000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  await placer(editor, backend)(BASEPLATE, 320, 320);
  editor.chooseItem(null);
  const room = { minX: 0, minZ: 0, maxX: lduFromMm(9000), maxZ: lduFromMm(7000) };
  const roomCorners: ReadonlyArray<readonly [number, number]> = [
    [room.minX, room.minZ],
    [room.maxX, room.minZ],
    [room.maxX, room.maxZ],
    [room.minX, room.maxZ],
  ];
  const baseplateCorners: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [640, 0],
    [640, 640],
    [0, 640],
  ];
  const footprint = new Float64Array(FOOTPRINT_FLOATS);
  const footprintCorners = FOOTPRINT_FLOATS / 2 - 1;
  const inView = ([x, z]: readonly [number, number]): boolean => {
    for (let i = 0; i < footprintCorners; i++) {
      const ax = footprint[2 * i] ?? 0;
      const az = footprint[2 * i + 1] ?? 0;
      const bx = footprint[(2 * i + 2) % (2 * footprintCorners)] ?? 0;
      const bz = footprint[(2 * i + 3) % (2 * footprintCorners)] ?? 0;
      if ((bx - ax) * (z - az) - (bz - az) * (x - ax) >= 0) return false;
    }
    return true;
  };
  const viewExtent = (axis: 0 | 1): number => {
    const along = Array.from({ length: footprintCorners }, (_, i) => footprint[2 * i + axis] ?? 0);
    return Math.max(...along) - Math.min(...along);
  };
  const fitAll = (mode: "orbit" | "plan", fitsPlan: boolean) => {
    camera.setMode(mode);
    camera.setFitsPlan(fitsPlan);
    camera.fitAll();
    camera.frame(0);
    camera.frame(1000);
    camera.viewFootprint(footprint);
  };
  const fittedInBuild = () => {
    fitAll("orbit", false);
    return {
      baseplateInView: baseplateCorners.every(inView),
      roomCornersBeyondItInView: roomCorners.slice(1).filter(inView).length,
    };
  };
  const build = fittedInBuild();
  fitAll("orbit", true);
  const planIn3d = { roomInView: roomCorners.every(inView) };
  fitAll("plan", true);
  const plan = {
    target: camera.target(),
    roomInView: roomCorners.every(inView),
    fill: Math.max(
      (room.maxX - room.minX) / viewExtent(0),
      (room.maxZ - room.minZ) / viewExtent(1),
    ),
  };
  const buildAgain = fittedInBuild();

  expect({
    build,
    planIn3d,
    plan: { target: plan.target, roomInView: plan.roomInView },
    buildAgain,
  }).toEqual({
    build: { baseplateInView: true, roomCornersBeyondItInView: 0 },
    planIn3d: { roomInView: true },
    plan: { target: { x: room.maxX / 2, z: room.maxZ / 2 }, roomInView: true },
    buildAgain: { baseplateInView: true, roomCornersBeyondItInView: 0 },
  });
  expect(plan.fill).toBeCloseTo(1 / FRAME_MARGIN, 9);
}, 120_000);

it("tells Follow the user took the view for Frame selection, Go to and View plan, but not for Fit all or when Follow itself moves the camera", async () => {
  const { editor, container } = await startEditor([]);
  const camera = container.get(EDITOR_CAMERA);
  const hall = container.get(PLAN_SERVICE).createPlan({
    name: "Hall",
    roomWidthMm: 9000,
    roomDepthMm: 7000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  let framings = 0;
  camera.subscribeFraming(() => framings++);
  const takesTheView = (move: () => void): boolean => {
    const before = framings;
    move();
    return framings > before;
  };

  expect({
    fitAll: takesTheView(() => camera.fitAll()),
    frameSelection: takesTheView(() =>
      camera.focus({ minX: 0, minY: 0, minZ: 0, maxX: 640, maxY: 8, maxZ: 640 }),
    ),
    goTo: takesTheView(() => editor.goTo(1200, 800)),
    viewPlan: takesTheView(() => camera.viewPlan(hall)),
    follow: takesTheView(() => camera.lookAt(400, 400, false)),
  }).toEqual({
    fitAll: false,
    frameSelection: true,
    goTo: true,
    viewPlan: true,
    follow: false,
  });
});

it("leaves Play's snapshot alone when the camera is set to the mode it already has, so a framing on every minimap move doesn't re-render the editor once the camera is Free", async () => {
  const { container } = await startEditor([]);
  const camera = container.get(EDITOR_CAMERA);
  const play = container.get(TRAIN_PLAY);
  let snapshots = 0;
  play.subscribe(() => snapshots++);
  const newSnapshots = (step: () => void): { notified: number; replaced: boolean } => {
    const before = { count: snapshots, snapshot: play.snapshot() };
    step();
    return { notified: snapshots - before.count, replaced: play.snapshot() !== before.snapshot };
  };
  const unchanged = { notified: 0, replaced: false };
  const changed = { notified: 1, replaced: true };

  expect({
    followWhileFollowing: newSnapshots(() => play.setCamera("follow")),
    free: newSnapshots(() => play.setCamera("free")),
    freeAgain: newSnapshots(() => play.setCamera("free")),
    framedWhileFree: newSnapshots(() => camera.goTo(400, 400, false)),
    follow: newSnapshots(() => play.setCamera("follow")),
    framedWhileFollowing: newSnapshots(() => camera.goTo(-400, -400, false)),
    framedAgain: newSnapshots(() => camera.goTo(400, 400, false)),
  }).toEqual({
    followWhileFollowing: unchanged,
    free: changed,
    freeAgain: unchanged,
    framedWhileFree: unchanged,
    follow: changed,
    framedWhileFollowing: changed,
    framedAgain: unchanged,
  });
  expect(play.snapshot().camera).toBe("free");
});

it("lays each piece added to an open end, and the join that closes the loop, as one undo step each", async () => {
  const { editor, backend, container } = await startEditor([]);
  const camera = container.get(EDITOR_CAMERA);
  const pieces = () => editor.dump().laidTrack.length;
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-32 * STUD, 0], [32 * STUD, 0]);
  const continuing = editor.snapshot().track?.extend?.continuing;
  const turns: ReadonlyArray<ExtensionTurn> = [
    ...Array<ExtensionTurn>(HALF_TURN_CURVES).fill("left"),
    ...Array<ExtensionTurn>(4).fill("straight"),
    ...Array<ExtensionTurn>(HALF_TURN_CURVES / 2).fill("left"),
  ];
  const laid = [pieces()];
  const labels: Array<string | null> = [];
  for (const turn of [...turns, null]) {
    editor.extendTrack(turn, 0);
    laid.push(pieces());
    labels.push(editor.snapshot().history.undoLabel);
  }
  const closed = editor.snapshot().track;

  expect(continuing).toBe(true);
  expect(laid).toEqual([...turns.map((_, i) => 4 + i), 4 + turns.length, 8 + turns.length]);
  expect(labels).toEqual([...turns.map(() => "lay 1 piece"), "lay 4 pieces"]);
  expect(closed).toMatchObject({ lastCommit: "joined", openEnds: 0, extend: null });
  expect(closed?.joins).toBe(laid.at(-1));
  for (let step = laid.length - 1; step > 0; step--) {
    editor.undo(0);
    expect(pieces(), `after undoing step ${step}`).toBe(laid[step - 1]);
  }

  backend.aim(32 * STUD, 0);
  editor.pointerMove(0, 0);
  const hovered = editor.snapshot().track?.extend?.continuing;
  editor.extendTrack("straight", 0);
  runEditorAction(editor, camera, "select-tool", 0);
  const afterFirstEscape = editor.snapshot();
  runEditorAction(editor, camera, "select-tool", 0);
  expect(hovered).toBe(false);
  expect(afterFirstEscape.mode).toBe("track");
  expect(afterFirstEscape.track?.extend).toBeNull();
  expect(editor.snapshot().mode).toBe("select");
}, 120_000);

function armedEnd(editor: IEditor) {
  const track = editor.snapshot().track;
  return track?.extend ? { continuing: track.extend.continuing } : null;
}

function lastLaidStuds(editor: IEditor) {
  const record = editor.dump().laidTrack.at(-1);
  return record ? zeta16ToStuds(zeta16(record.position.map(BigInt))) : null;
}

function farEnd(editor: IEditor, backend: AimedBackend): void {
  backend.aim(0, 40 * STUD);
  editor.pointerMove(0, 0);
}

it("keeps an armed end when the track tool is picked again or its system changes, and arms the open end nearest the pointer when none is armed, so W, A and D always have an end", async () => {
  const { editor, backend, container } = await startEditor([]);
  const camera = container.get(EDITOR_CAMERA);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-16 * STUD, 0], [16 * STUD, 0]);
  farEnd(editor, backend);
  const afterDrag = armedEnd(editor);
  editor.chooseItem(TRACK_ITEM_ID);
  const afterT = armedEnd(editor);
  editor.chooseItem(PLASTIC_TRACK);
  const afterSystem = armedEnd(editor);
  editor.chooseItem(TRACK_ITEM_ID);
  runEditorAction(editor, camera, "select-tool", 0);
  const letGo = armedEnd(editor);
  const letGoHint = toolHints(editor.snapshot());
  const laidBefore = editor.dump().laidTrack.length;
  editor.extendTrack("straight", 0);
  const armedByW = { end: armedEnd(editor), laid: editor.dump().laidTrack.length - laidBefore };
  editor.extendTrack("straight", 0);
  runEditorAction(editor, camera, "select-tool", 0);
  runEditorAction(editor, camera, "select-tool", 0);
  backend.aim(-16 * STUD, 0);
  editor.pointerMove(0, 0);
  editor.chooseItem(TRACK_ITEM_ID);
  farEnd(editor, backend);
  const reentered = armedEnd(editor);
  editor.extendTrack("left", 0);

  expect([afterDrag, afterT, afterSystem]).toEqual([
    { continuing: true },
    { continuing: true },
    { continuing: true },
  ]);
  expect(letGo).toBeNull();
  expect(letGoHint).toMatchObject({
    title: "Drawing track",
    detail: "Click an open end, or press Q or W, to extend it",
  });
  expect(armedByW).toEqual({ end: { continuing: true }, laid: 0 });
  expect(editor.dump().laidTrack).toHaveLength(laidBefore + 2);
  expect(reentered).toEqual({ continuing: true });
  expect(editor.dump().laidTrack.at(-1)).toMatchObject({ ref: NINE_VOLT_CURVE });
  expect(lastLaidStuds(editor)?.x).toBeLessThanOrEqual(-16);
}, 120_000);

it("re-arms the end an undone piece grew from, and the far end of a redone one, so the next key lays on", async () => {
  const { editor, backend } = await startEditor([]);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-16 * STUD, 0], [16 * STUD, 0]);
  farEnd(editor, backend);
  editor.extendTrack("left", 0);
  editor.extendTrack("left", 0);
  const twoCurves = editor.dump().laidTrack.length;
  editor.undo(0);
  const afterUndo = armedEnd(editor);
  editor.extendTrack("right", 0);
  const relaid = editor.dump().laidTrack.at(-1);
  editor.undo(0);
  editor.redo(0);
  const afterRedo = armedEnd(editor);
  editor.extendTrack("straight", 0);

  expect(afterUndo).toEqual({ continuing: true });
  expect(relaid).toMatchObject({ ref: NINE_VOLT_CURVE });
  expect(editor.dump().laidTrack).toHaveLength(twoCurves + 1);
  expect(afterRedo).toEqual({ continuing: true });
}, 120_000);

it("steps the armed end through every open end with Q when no library piece is remembered", async () => {
  const { editor, backend, container } = await startEditor([]);
  const camera = container.get(EDITOR_CAMERA);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-16 * STUD, 0], [16 * STUD, 0]);
  dragTrack(editor, backend, [-16 * STUD, 40 * STUD], [16 * STUD, 40 * STUD]);
  backend.aim(0, -40 * STUD);
  editor.pointerMove(0, 0);
  const visited = new Set<string>();
  for (let press = 0; press < 4; press++) {
    runEditorAction(editor, camera, "next-connector", 0);
    editor.extendTrack(null, 0);
    const last = lastLaidStuds(editor);
    visited.add(`${Math.sign(last?.x ?? 0)},${last?.z ?? 0}`);
    editor.undo(0);
  }

  expect(visited.size).toBe(4);
}, 120_000);

it.each([
  {
    gapStuds: 33,
    detail: "end 33 studs ahead in line: 1 stud more than 2 straights, and a straight is 16 studs",
  },
  {
    gapStuds: 7,
    detail: "end 7 studs ahead in line: shorter than a straight: a straight is 16 studs",
  },
])(
  "says how far an end in line ahead is off whole straights when it can't be joined, with a gap of $gapStuds studs",
  async ({ gapStuds, detail }) => {
    const { editor, backend } = await startEditor([]);
    editor.chooseItem(TRACK_ITEM_ID);
    dragTrack(editor, backend, [-16 * STUD, 0], [0, 0]);
    dragTrack(editor, backend, [(gapStuds + 16) * STUD, 0], [(gapStuds + 1) * STUD, 0]);
    editor.dropTrackEnd();
    backend.aim(0, 0);
    editor.pointerMove(0, 0);

    expect(toolHints(editor.snapshot()).detail).toBe(detail);
  },
  120_000,
);

it("tells a builder whose switches stand side by side on a main that a siding's every next piece would cross the next switch, and to fan the next switch out of the siding instead", async () => {
  const { editor, backend } = await startEditor([]);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-64 * STUD, 0], [64 * STUD, 0]);
  const first = holdAndClick(editor, backend, RIGHT_SWITCH, [-32 * STUD, 0]);
  const second = holdAndClick(editor, backend, RIGHT_SWITCH, [0, 0]);
  editor.chooseItem(TRACK_ITEM_ID);
  const sidings = editor
    .dump()
    .trackEnds.filter((open) => open.zLdu !== 0)
    .toSorted((a, b) => a.xLdu - b.xLdu);
  const [blocked] = sidings;
  backend.aim(blocked?.xLdu ?? 0, blocked?.zLdu ?? 0);
  editor.pointerMove(0, 0);
  const hint = toolHints(editor.snapshot()).detail;

  expect([first.refusedClicks, second.refusedClicks]).toEqual([0, 0]);
  expect(sidings).toHaveLength(2);
  expect(hint).toBe(
    "every next piece would cross the track laid there: drop the next switch into this siding to fan out a yard ladder",
  );
}, 120_000);

it("keeps the plain gap wording for an end that isn't in line ahead", async () => {
  const { editor, backend } = await startEditor([]);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-16 * STUD, 0], [0, 0]);
  dragTrack(editor, backend, [33 * STUD, 3 * STUD], [49 * STUD, 3 * STUD]);
  editor.dropTrackEnd();
  backend.aim(0, 0);
  editor.pointerMove(0, 0);

  expect(toolHints(editor.snapshot()).detail).toMatch(/^end \d+ studs ahead: /u);
}, 120_000);

it("keeps the end pointed at while a choice is picked off the canvas, and lays the choice picked", async () => {
  const { editor, backend } = await startEditor([]);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-16 * STUD, 0], [16 * STUD, 0]);
  const dropped = editor.dropTrackEnd();
  backend.aim(16 * STUD, 0);
  editor.pointerMove(0, 0);
  editor.pointerLeave();
  const offered = editor.snapshot().track?.extend?.choices ?? [];
  const right = offered.findIndex((choice) => choice.kind === "right");
  editor.selectTrackChoice(right);
  const picked = editor.snapshot().track?.extend?.index;
  editor.extendTrack(null, 0);

  expect(dropped).toBe(true);
  expect(picked).toBe(right);
  expect(editor.dump().laidTrack.at(-1)?.ref).toBe(NINE_VOLT_CURVE);
  expect(editor.snapshot().track?.extend?.continuing).toBe(true);
}, 120_000);

const A_KEY = { key: "a", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };

function aState(editor: IEditor, play?: PlaySnapshot) {
  const acts = (id: CommandId): boolean => commandEnabled(id, editor.snapshot(), play);
  const match = commandForKey(A_KEY, false, acts);
  return {
    does: match && acts(match.id) ? match.id : null,
    switchEnabled: placementModeSwitchEnabled(editor.snapshot(), play),
    extends: acts("extend-left"),
  };
}

it("gives A to the placement mode wherever its switch is enabled, except at an open track end, where it lays a left curve, and to nothing while a train runs", async () => {
  const { editor, backend, container } = await startEditor([]);
  const running: PlaySnapshot = { ...container.get(TRAIN_PLAY).snapshot(), status: "running" };
  const selecting = aState(editor);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-16 * STUD, 0], [16 * STUD, 0]);
  editor.dropTrackEnd();
  backend.aim(0, 40 * STUD);
  editor.pointerMove(0, 0);
  const awayFromEnd = aState(editor);
  backend.aim(16 * STUD, 0);
  editor.pointerMove(0, 0);
  const atOpenEnd = aState(editor);
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${NINE_VOLT_STRAIGHT}`);
  backend.aim(16 * STUD, 0);
  editor.pointerMove(0, 0);
  const pieceAtEnd = aState(editor);
  await chosen(editor, BASEPLATE);
  const placing = aState(editor);
  const trainRunning = aState(editor, running);

  const toggles = { does: "toggle-placement-mode", switchEnabled: true, extends: false };
  expect({ selecting, awayFromEnd, atOpenEnd, pieceAtEnd, placing, trainRunning }).toEqual({
    selecting: toggles,
    awayFromEnd: toggles,
    atOpenEnd: { does: "extend-left", switchEnabled: true, extends: true },
    pieceAtEnd: toggles,
    placing: toggles,
    trainRunning: { does: null, switchEnabled: false, extends: false },
  });
}, 120_000);

it("lets go of a held switch on Esc and keeps drawing track from its open end, and leaves the tool on the next Esc", async () => {
  const { editor, backend, container } = await startEditor([]);
  const camera = container.get(EDITOR_CAMERA);
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const holding = editor.snapshot().track?.held != null;
  runEditorAction(editor, camera, "select-tool", 0);
  const letGo = { mode: editor.snapshot().mode, held: editor.snapshot().track?.held ?? null };
  const [end] = editor.dump().trackEnds;
  if (!end) throw new Error("the laid switch has no open end");
  backend.aim(end.xLdu, end.zLdu);
  editor.pointerMove(0, 0);
  editor.extendTrack("straight", 0);
  const extended = editor.dump().laidTrack.length;
  runEditorAction(editor, camera, "select-tool", 0);
  runEditorAction(editor, camera, "select-tool", 0);

  expect({ holding, letGo, extended, left: editor.snapshot().mode }).toEqual({
    holding: true,
    letGo: { mode: "track", held: null },
    extended: 2,
    left: "select",
  });
}, 120_000);

it("selects nothing on a laid piece clicked in the track tool, leaves the tool on one Esc with nothing to let go of, and extends an open end clicked there", async () => {
  const { editor, backend, container } = await startEditor([]);
  const camera = container.get(EDITOR_CAMERA);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-16 * STUD, 0], [16 * STUD, 0]);
  editor.dropTrackEnd();
  const clickAt = (x: number, z: number) => {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    editor.dragStart(0, 0);
    editor.dragEnd(0, 0, 0);
  };
  clickAt(-8 * STUD, 0);
  const clickedLaid = { mode: editor.snapshot().mode, selection: editor.snapshot().selection };
  runEditorAction(editor, camera, "select-tool", 0);
  const escaped = { mode: editor.snapshot().mode, selection: editor.snapshot().selection };
  editor.chooseItem(TRACK_ITEM_ID);
  const laidBefore = editor.dump().laidTrack.length;
  clickAt(16 * STUD, 0);

  expect(clickedLaid).toEqual({ mode: "track", selection: null });
  expect(escaped).toEqual({ mode: "select", selection: null });
  expect(editor.dump().laidTrack).toHaveLength(laidBefore + 1);
  expect(editor.snapshot().history.undoLabel).toBe("lay 1 piece");
}, 120_000);

it("lays a piece onto a road plate's roadway, reports it unsupported, and says why", async () => {
  const { editor, backend } = await startEditor([]);
  await placer(editor, backend)(ROAD_STRAIGHT, 0, 0);
  await supportChecked(editor);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [0, -48 * STUD], [0, -16 * STUD]);
  const laid = editor.dump().laidTrack.length;

  editor.extendTrack("straight", 0);
  const onRoadway = {
    laid: editor.dump().laidTrack.length,
    hud: toolHints(editor.snapshot()),
    unsupported: editor.snapshot().track?.unsupported,
  };
  backend.aim(0, -48 * STUD);
  editor.pointerMove(0, 0);
  editor.extendTrack("straight", 0);

  expect(onRoadway).toEqual({
    laid: laid + 1,
    hud: expect.objectContaining({
      tone: "caution",
      title: "Laid unsupported",
      detail: expect.stringMatching(/^1 piece unsupported on .+$/u),
    }),
    unsupported: 1,
  });
  expect(editor.snapshot().history.undoLabel).toBe("lay 1 piece");
  expect(editor.dump().laidTrack).toHaveLength(laid + 2);
}, 120_000);

it("saves the world without a track run once it is undone, and with it again once it is redone", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  const realLoader = container.get(PART_BUNDLE_LOADER);
  container.rebind(PART_BUNDLE_LOADER).toConstantValue(new ModelSubsetLoader(realLoader, []));
  const backend = new HeadlessBackend();
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const repository = new MemoryRepository();
  container.rebind(WORLD_REPOSITORY).toConstantValue(repository);
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });

  await placer(editor, backend)(BASEPLATE, 0, 0);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-16 * STUD, 0], [16 * STUD, 0]);
  const laid = editor.dump().laidTrack.length;
  expect(laid).toBe(2);
  await vi.waitFor(() => expect(repository.storedTrack()).toBe(laid));
  editor.undo(0);
  await vi.waitFor(() => expect(repository.storedTrack()).toBe(0));
  expect(repository.storedPlacements()).toBe(1);
  editor.redo(0);
  await vi.waitFor(() => expect(repository.storedTrack()).toBe(laid));
}, 120_000);

function importReport(
  fileName: string,
  instanceCount: number,
  bakeIssue: string | null,
): ImportResult["report"] {
  return {
    fileName,
    mirror: { repo: "", commit: "", root: "" },
    lod: "standard",
    sections: [],
    instanceCount,
    drawnInstanceCount: instanceCount,
    parts: [],
    inlineParts: [],
    looseGeometry: [],
    unknownColors: [],
    directColors: [],
    compileRounds: 0,
    withoutConnectorRecords: [],
    refusedConnectorRecords: [],
    bakeRounds: 1,
    bakeIssue,
    vehicleIssue: null,
    bakeHelpersFailed: 0,
    glyphFromCache: false,
    fetched: { requests: 0, found: 0, notFound: 0, bytes: 0 },
    records: null,
    shadowLibrary: null,
    track: [],
    timings: {
      readMs: 0,
      resolveMs: 0,
      bakeMs: 0,
      totalMs: 0,
      placementMs: 0,
      recordFetchMs: 0,
      compileMs: 0,
      ldrawFetchMs: 0,
      shadowFetchMs: 0,
      trackMs: 0,
      bakePhases: null,
      coverPhases: null,
    },
  };
}

function refusedBake(fileName: string): ImportResult {
  return {
    report: importReport(fileName, 0, NO_LATTICE_REASON),
    partIds: [],
    instanceCount: 0,
    partIndex: new Uint32Array(),
    instanceReference: new Uint32Array(),
    ldrawColor: new Uint32Array(),
    matrices: new Float32Array(),
    partTransforms: new Float64Array(),
    submodels: {
      count: 0,
      parent: new Int32Array(),
      matrices: new Float64Array(),
      ofPart: new Int32Array(),
    },
    compiled: [],
    connectors: [],
    bake: null,
    track: { parts: [], pieces: [], placed: [] },
  };
}

class RefusingModelImporter implements IModelImporter {
  async warmCompiler(): Promise<void> {}

  constructor(private readonly refused: (fileName: string) => ImportResult) {}

  async importText(fileName: string): Promise<ImportResult> {
    return this.refused(fileName);
  }

  async importStudio(fileName: string): Promise<ImportResult> {
    return this.refused(fileName);
  }

  studioSource(fileName: string): Promise<StudioSource> {
    return Promise.reject(new Error(`${fileName}: this test reads no Studio source`));
  }

  async rollingDiagnostics(): Promise<RollingDiagnosticsRows> {
    return {};
  }

  layoutParts(fileName: string): Promise<ReadonlyArray<LayoutPart>> {
    return Promise.reject(new Error(`${fileName}: this test imports no layouts`));
  }
}

function withUnreadRecord(record: ModelRecord): (fileName: string) => ImportResult {
  return (fileName) => {
    const baked = importedRecord(fileName, record);
    return {
      ...baked,
      report: {
        ...baked.report,
        refusedConnectorRecords: [{ partId: REFUSED_PART, reason: REFUSED_REASON }],
      },
      bake: baked.bake && { ...baked.bake, lattice: null },
    };
  };
}

it.each([
  { bake: "refuses", refused: () => refusedBake, reason: NO_LATTICE_REASON },
  {
    bake: "finds no lattice, while a part's connector record couldn't be read,",
    refused: withUnreadRecord,
    reason: `${NO_LATTICE_REASON}, and 1 part's connector record couldn't be read (listed in the import report)`,
  },
])(
  "resolves a model file whose bake $bake as not imported, says why, and keeps the chosen item, so a drop places nothing",
  async ({ refused, reason }) => {
    vi.stubGlobal("requestAnimationFrame", () => 0);
    const container = new Container();
    container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
    container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
    const realLoader = container.get(PART_BUNDLE_LOADER);
    container.rebind(PART_BUNDLE_LOADER).toConstantValue(new ModelSubsetLoader(realLoader, []));
    container.rebind(SCENE_BACKEND).toConstantValue(new HeadlessBackend());
    container.rebind(WORLD_REPOSITORY).toConstantValue(new MemoryRepository());
    const record = await realLoader.loadModelRecord("standard", PLACEABLE_SET);
    container.rebind(MODEL_IMPORTER).toConstantValue(new RefusingModelImporter(refused(record)));
    const editor = container.get(EDITOR);
    const canvas = {
      clientWidth: 640,
      clientHeight: 480,
      dataset: {},
    } as unknown as HTMLCanvasElement;
    await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
    await chosen(editor, BASEPLATE);

    const imported = await editor.importModelFile({
      name: "no-studs.ldr",
      bytes: new TextEncoder().encode("0 A model with no studs\n"),
    });

    const { activeItem, modelImport, catalog } = editor.snapshot();
    expect({
      imported,
      activeItem,
      status: modelImport?.status,
      reason: modelImport?.reason,
      listed: catalog.some((item) => item.id.startsWith("import:")),
    }).toEqual({
      imported: false,
      activeItem: BASEPLATE,
      status: "refused",
      reason,
      listed: false,
    });
  },
  120_000,
);

it("tells a builder about their own model's import in one notice that follows it into the palette, a refused import as a warning and a world file that can't open as an error, each gone once dismissed", async () => {
  const { editor, container } = await startImportingEditor();
  const notices = container.get(NOTICES);
  const shown = () => notices.notices().map((notice) => [notice.tone, notice.text]);
  const told: Array<ReturnType<typeof shown>> = [];
  const unsubscribe = notices.subscribe(() => told.push(shown()));

  await importUserFile(editor, "my-cottage.ldr", new TextEncoder().encode(MY_COTTAGE));
  unsubscribe();
  const placeable = shown();
  for (const notice of notices.notices()) notices.dismiss(notice.id);
  const dismissed = shown();
  await editor.importModelFile({
    name: "no-parts.ldr",
    bytes: new TextEncoder().encode("0 A model with nothing in it\n"),
  });
  await editor.importWorld(new TextEncoder().encode("not a world archive"));
  const refusals = shown();
  const [warning] = notices.notices();
  if (warning) notices.dismiss(warning.id);

  expect({ first: told[0], placeable, dismissed, refusals, afterOne: shown() }).toEqual({
    first: [["progress", "Importing my-cottage.ldr…"]],
    placeable: [["note", "my-cottage.ldr added"]],
    dismissed: [],
    refusals: [
      ["warn", expect.stringMatching(/^Can't place no-parts\.ldr: /u)],
      ["error", expect.stringMatching(/ failed: /u)],
    ],
    afterOne: [["error", expect.stringMatching(/ failed: /u)]],
  });
}, 120_000);

const HTTP_SERVER_ERROR = 500;
const MY_TREE = "0 My tree\n1 2 0 0 0 1 0 0 0 1 0 0 0 1 3470.dat\n";
const failingMirror: FetchFunction = async () => new Response(null, { status: HTTP_SERVER_ERROR });

it("stops showing a builder's import as in progress once it fails, as when the parts mirror answers HTTP 500, so the failure is the only notice left", async () => {
  const { editor, container } = await startImportingEditor(undefined, [], failingMirror);
  const notices = container.get(NOTICES);
  const shown = () => notices.notices().map((notice) => [notice.tone, notice.text]);
  const told: Array<ReturnType<typeof shown>> = [];
  const unsubscribe = notices.subscribe(() => told.push(shown()));

  const imported = await editor.importModelFile({
    name: "my-tree.ldr",
    bytes: new TextEncoder().encode(MY_TREE),
  });
  unsubscribe();

  expect({
    imported,
    first: told[0],
    modelImport: editor.snapshot().modelImport,
    shown: shown(),
  }).toEqual({
    imported: false,
    first: [["progress", "Importing my-tree.ldr…"]],
    modelImport: null,
    shown: [
      [
        "error",
        expect.stringMatching(
          /^Couldn't import my-tree\.ldr: the part library didn't serve [^ ]+\.dat\. Try again\.$/u,
        ),
      ],
    ],
  });
}, 120_000);

it("says which part the part library didn't answer for when a builder's import can't reach it, and stops saying so once the same file imports", async () => {
  let reachable = false;
  const mirror: FetchFunction = async (url) => {
    if (!reachable && url.endsWith("/3001.dat")) throw new TypeError("Failed to fetch");
    return pinnedMirror(url);
  };
  const { editor, container } = await startImportingEditor(undefined, [], mirror);
  const notices = container.get(NOTICES);
  const errors = () =>
    notices
      .notices()
      .filter((notice) => notice.tone === "error")
      .map((notice) => notice.text);
  const file = {
    name: "my-signal-box.ldr",
    bytes: new TextEncoder().encode("1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n"),
  };

  const whileUnreachable = await editor.importModelFile(file);
  const told = { fileError: editor.snapshot().fileError, errors: errors() };
  reachable = true;
  const onceReachable = await editor.importModelFile(file);

  const unanswered =
    "Couldn't import my-signal-box.ldr: the part library didn't answer for 3001.dat. Try again.";
  expect({ whileUnreachable, told }).toEqual({
    whileUnreachable: false,
    told: { fileError: unanswered, errors: [unanswered] },
  });
  expect({ onceReachable, fileError: editor.snapshot().fileError, errors: errors() }).toEqual({
    onceReachable: true,
    fileError: null,
    errors: [],
  });
}, 120_000);

it("refuses a builder's import, storing nothing, when the part library doesn't serve a part its listing has, says which, and imports the same file once it does, still skipping and reporting a part the library doesn't have", async () => {
  let serving = false;
  const mirror: FetchFunction = async (url) => {
    if (!serving && url.endsWith("/parts/3001.dat")) return new Response(null, { status: 404 });
    return pinnedMirror(url);
  };
  const { editor } = await startImportingEditor(undefined, [], mirror);
  const file = {
    name: "my-signal-box.ldr",
    bytes: new TextEncoder().encode(
      [
        "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
        "1 15 0 -24 0 1 0 0 0 1 0 0 0 1 my-own-window.dat",
        "",
      ].join("\n"),
    ),
  };
  const listed = () =>
    editor.snapshot().catalog.filter((item) => item.label.startsWith("my-signal-box")).length;

  const whileUnserved = await editor.importModelFile(file);
  const refused = {
    fileError: editor.snapshot().fileError,
    modelImport: editor.snapshot().modelImport,
    listed: listed(),
  };
  serving = true;
  const onceServed = await editor.importModelFile(file);
  const report = editor.snapshot().modelImport?.report;

  expect({ whileUnserved, refused }).toEqual({
    whileUnserved: false,
    refused: {
      fileError:
        "Couldn't import my-signal-box.ldr: the part library didn't serve 3001.dat. Try again.",
      modelImport: null,
      listed: 0,
    },
  });
  expect({
    onceServed,
    fileError: editor.snapshot().fileError,
    listed: listed(),
    drawn: [report?.drawnInstanceCount, report?.instanceCount],
    notDrawn: report?.parts.filter((part) => part.kind !== "bundle").map((part) => part.kind),
  }).toEqual({
    onceServed: true,
    fileError: null,
    listed: 1,
    drawn: [1, 2],
    notDrawn: ["notInLibrary"],
  });
}, 120_000);

it("keeps one file's import failure on show while a builder imports another file, and clears it once that same file imports", async () => {
  let reachable = false;
  const mirror: FetchFunction = async (url) => {
    if (!reachable && url.endsWith("/3001.dat")) throw new TypeError("Failed to fetch");
    return pinnedMirror(url);
  };
  const { editor, container } = await startImportingEditor(undefined, [], mirror);
  const notices = container.get(NOTICES);
  const errors = () =>
    notices
      .notices()
      .filter((notice) => notice.tone === "error")
      .map((notice) => notice.text);
  const signalBox = {
    name: "my-signal-box.ldr",
    bytes: new TextEncoder().encode("1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n"),
  };
  const wall = {
    name: "my-wall.ldr",
    bytes: new TextEncoder().encode("1 15 0 0 0 1 0 0 0 1 0 0 0 1 3004.dat\n"),
  };

  const signalBoxFailed = await editor.importModelFile(signalBox);
  const wallImported = await editor.importModelFile(wall);
  const afterTheWall = errors();
  reachable = true;
  const signalBoxImported = await editor.importModelFile(signalBox);

  const unanswered =
    "Couldn't import my-signal-box.ldr: the part library didn't answer for 3001.dat. Try again.";
  expect({ signalBoxFailed, wallImported, afterTheWall }).toEqual({
    signalBoxFailed: false,
    wallImported: true,
    afterTheWall: [unanswered],
  });
  expect({ signalBoxImported, errors: errors() }).toEqual({
    signalBoxImported: true,
    errors: [],
  });
}, 120_000);

it("names a builder's file when it imports but can't be stored on this device, and keeps it placeable in this tab", async () => {
  const { editor, backend, container } = await startImportingEditor(
    (archives) => new FileRefusingRepository(archives),
  );
  const notices = container.get(NOTICES);
  const wall = await importUserFile(
    editor,
    "my-wall.ldr",
    usersBricks("my-wall.ldr", ["1 15 0 0 0 1 0 0 0 1 0 0 0 1 3004.dat"]),
  );
  await vi.waitFor(() => expect(editor.snapshot().fileError).not.toBeNull());
  const placed = await placer(editor, backend)(wall, 0, 0);

  const unstored =
    "my-wall.ldr was added, but it couldn't be stored on this device (this browser's storage for the site is full), so this world can't reopen with it after a reload. Export the world while this tab holds it.";
  expect({
    fileError: editor.snapshot().fileError,
    errors: notices
      .notices()
      .filter((notice) => notice.tone === "error")
      .map((notice) => notice.text),
    placed: placed.placements,
  }).toEqual({ fileError: unstored, errors: [unstored], placed: 1 });
}, 120_000);

const MY_TRACK_MODULE = "my-track-module.ldr";

function trackModuleIn(color: number): Uint8Array {
  return moduleFile(MY_TRACK_MODULE, [`1 ${color} 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat`]);
}

function listedLabel(editor: IEditor, id: string): string | undefined {
  return editor.snapshot().catalog.find((item) => item.id === id)?.label;
}

it("lists each different file a builder imports under one name as that name with the next free number, and says in the import notice which name it took and why", async () => {
  const { editor, container } = await startImportingEditor();
  const notices = container.get(NOTICES);
  const items: string[] = [];
  for (const color of [2, 4, 1]) {
    items.push(await importUserFile(editor, MY_TRACK_MODULE, trackModuleIn(color)));
  }
  const listed = (id: string) => editor.snapshot().catalog.find((item) => item.id === id)?.label;

  expect({
    distinct: new Set(items).size,
    labels: items.map(listed),
    notices: notices.notices().map((notice) => notice.text),
  }).toEqual({
    distinct: 3,
    labels: [
      MY_TRACK_MODULE,
      `${MY_TRACK_MODULE} (2) · ${TEST_AUTHOR}`,
      `${MY_TRACK_MODULE} (3) · ${TEST_AUTHOR}`,
    ],
    notices: [
      `${MY_TRACK_MODULE} added as ${MY_TRACK_MODULE} (3) · ${TEST_AUTHOR}; the library already has a different ${MY_TRACK_MODULE}`,
    ],
  });
}, 120_000);

function clubModule(author: string | null, color: number): Uint8Array {
  return new TextEncoder().encode(
    [
      "0 module.mpd",
      "0 Name: module.mpd",
      ...(author === null ? [] : [`0 Author: ${author}`]),
      `1 ${color} 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat`,
      `1 ${color} 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat`,
      "",
    ].join("\n"),
  );
}

it("lists a file whose name the library already has with its author beside its number, in the library, the selection and the parts list, and with its number alone when it names no author", async () => {
  const { editor, backend, container } = await startImportingEditor();
  const alice = await importUserFile(editor, "module.mpd", clubModule("Alice Example", 2));
  const bob = await importUserFile(editor, "module.mpd", clubModule("Bob Example", 4));
  const unsigned = await importUserFile(editor, "module.mpd", clubModule(null, 1));
  await placer(editor, backend)(bob, 0, 0);
  selectAt(editor, backend, 0, 0);
  const selected = editor.snapshot().selection?.members.map((member) => member.label);
  const bom = await container.get(BOM_SERVICE).billOfMaterials(editor, { kind: "world" });

  expect({
    library: [alice, bob, unsigned].map((item) => listedLabel(editor, item)),
    selected,
    partsList: shoppingLines(bom.shopping?.asSets),
  }).toEqual({
    library: ["module.mpd", "module.mpd (2) · Bob Example", "module.mpd (3)"],
    selected: ["module.mpd (2) · Bob Example"],
    partsList: [["models", [["module.mpd (2) · Bob Example", 1, 2]]]],
  });
}, 240_000);

it("keeps the number each file was listed with when it joined the library, after a reload that opens a world placing only the second file and a re-import of the first", async () => {
  const repository = new MemoryRepository();
  const saving = await startImportingEditor(() => repository);
  const first = await importUserFile(saving.editor, MY_TRACK_MODULE, trackModuleIn(2));
  const second = await importUserFile(saving.editor, MY_TRACK_MODULE, trackModuleIn(19));
  await placer(saving.editor, saving.backend)(second, 0, 0);
  await vi.waitFor(async () => {
    expect(repository.storedPlacements()).toBe(1);
    expect(await repository.importNumbers(MY_TRACK_MODULE)).toHaveLength(2);
  });
  const imported = [listedLabel(saving.editor, first), listedLabel(saving.editor, second)];

  const reopened = await startImportingEditor(() => repository);
  const reloaded = listedLabel(reopened.editor, second);
  const firstAgain = await importUserFile(reopened.editor, MY_TRACK_MODULE, trackModuleIn(2));

  expect({
    imported,
    reloaded,
    reimported: [firstAgain, listedLabel(reopened.editor, firstAgain)],
  }).toEqual({
    imported: [MY_TRACK_MODULE, `${MY_TRACK_MODULE} (2) · ${TEST_AUTHOR}`],
    reloaded: `${MY_TRACK_MODULE} (2) · ${TEST_AUTHOR}`,
    reimported: [first, MY_TRACK_MODULE],
  });
}, 240_000);

it.each([
  {
    item: BASEPLATE,
    file: "my-lone-baseplate.ldr",
    line: "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
    flatUnderside: true,
  },
  {
    item: RECESSED_ROAD_PLATE,
    file: "my-lone-road-plate.ldr",
    line: "1 72 0 0 0 1 0 0 0 1 0 0 0 1 69958.dat",
    flatUnderside: false,
  },
])(
  "reads the underside of the library's $item from its bake, the same as the same part alone in a user's own file: the cells under it, the cells of those its flat underside covers and its height",
  async ({ item, file, line, flatUnderside }) => {
    const { editor, backend } = await startImportingEditor();
    const own = await importUserFile(editor, file, userRoadFile(file, [line]));
    const place = placer(editor, backend);
    await place(item, 0, 0);
    await place(own, 2 * 32 * STUD, 0);
    const underside = (id: string) => {
      const cover = editor.dump().covers.find((placed) => placed.id === id);
      return (
        cover && { anti: cover.footprintCells, flat: cover.flatCells, plates: cover.heightPlates }
      );
    };
    const palette = underside(item);
    const users = underside(own);

    expect(palette).toEqual(users);
    expect(palette?.anti).toBeGreaterThan(0);
    expect(palette?.flat).toBe(flatUnderside ? palette?.anti : 0);
  },
  120_000,
);

const MY_TECHNIC_POST = [
  "0 A 1 x 2 Technic brick on a 1 x 2 plate, its hole facing east and west",
  "0 Name: my-technic-post.ldr",
  "1 4 0 -8 0 0 0 1 0 1 0 -1 0 0 3023.dat",
  "1 4 0 -32 0 0 0 1 0 1 0 -1 0 0 3700.dat",
  "",
].join("\n");
const MY_PIN = "1 0 0 0 0 1 0 0 0 1 0 0 0 1 2780.dat\n";
const HALF_TURN = 2;
const WORKER_CRASH = "the import worker crashed";
const FAILED_STUD_CHECK = "the stud cover bake stopped";
const MY_STRAY_BRICK_FILE = "my-stray-brick.ldr";

class FailingStudCheckImporter implements IModelImporter {
  constructor(private readonly inner: IModelImporter) {}

  async warmCompiler(): Promise<void> {}

  async importText(
    fileName: string,
    text: string,
    lod?: BundleLod,
    onPlaced?: PlacementListener,
  ): Promise<ImportResult> {
    const result = await this.inner.importText(fileName, text, lod);
    if (!result.bake)
      throw new Error(`${fileName} didn't bake, so its stud check can't fail later`);
    const { bake, report, studio: _studio, ...shape } = result;
    const { studCover: _studCover, ...placement } = bake;
    onPlaced?.({
      ...shape,
      sections: report.sections,
      fileInstanceCount: report.instanceCount,
      refusedConnectorRecords: report.refusedConnectorRecords,
      bake: placement,
    });
    return { ...result, bake: null, report: { ...report, bakeIssue: FAILED_STUD_CHECK } };
  }

  importStudio(fileName: string): Promise<ImportResult> {
    return Promise.reject(new Error(`${fileName}: this test imports no Studio files`));
  }

  studioSource(fileName: string): Promise<StudioSource> {
    return Promise.reject(new Error(`${fileName}: this test reads no Studio source`));
  }

  rollingDiagnostics(): Promise<RollingDiagnosticsRows> {
    return this.inner.rollingDiagnostics([], "standard");
  }

  layoutParts(fileName: string, text: string): Promise<ReadonlyArray<LayoutPart>> {
    return this.inner.layoutParts(fileName, text);
  }
}

it("still lists a user's off-lattice parts in the Import report when the model's stud check fails, beside the failure", async () => {
  const { editor } = await startEditor([], new BundleDirectoryFetcher(), [], (bound) => {
    bound
      .rebind(MODEL_IMPORTER)
      .toConstantValue(
        new FailingStudCheckImporter(
          new InThreadModelImporter(
            bound.get(PART_BUNDLE_LOADER),
            servedConnectors(bound.get(PART_BUNDLE_LOADER)),
          ),
        ),
      );
  });
  await importUserFile(
    editor,
    MY_STRAY_BRICK_FILE,
    usersBricks(MY_STRAY_BRICK_FILE, [
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 80 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 160.004 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    ]),
  );

  const shown = editor.snapshot().modelImport;
  expect({
    status: shown?.status,
    reason: shown?.reason,
    reported: shown?.report !== null,
    offLattice: shown?.offLattice.map(({ part, at }) => ({
      part,
      at: at.map((ldu) => Number(ldu.toFixed(4))),
    })),
  }).toEqual({
    status: "check-failed",
    reason: `stud check failed: ${FAILED_STUD_CHECK}`,
    reported: true,
    offLattice: [{ part: "3001.dat", at: [160.004, 0, 0] }],
  });
}, 120_000);

function startEditorImportingInThread() {
  return startEditor([], new BundleDirectoryFetcher(), [], (bound) => {
    bound
      .rebind(MODEL_IMPORTER)
      .toConstantValue(
        new InThreadModelImporter(
          bound.get(PART_BUNDLE_LOADER),
          servedConnectors(bound.get(PART_BUNDLE_LOADER)),
        ),
      );
  });
}

function offLatticeShown(editor: IEditor) {
  return editor.snapshot().modelImport?.offLattice.map(({ part, at }) => ({
    part,
    at: at.map((ldu) => Number(ldu.toFixed(4))),
  }));
}

const RAISED_AT = [
  [-120, -20],
  [-40, -20],
  [40, -20],
  [120, -20],
  [-120, 20],
  [-40, 20],
  [40, 20],
  [120, 20],
] as const;
const RAISED_Y = -30.6667;
const BRICKS_OVER_A_PLATE_Y = -24.6667;

it.each([
  [
    "my-track-container.ldr",
    "1 7 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    RAISED_AT.map(([x, z]) => [x, RAISED_Y, z] as const),
  ],
  [
    "my-plate-under-bricks.ldr",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat",
    [
      [0, BRICKS_OVER_A_PLATE_Y, 0],
      [0, BRICKS_OVER_A_PLATE_Y, 40],
    ] as const,
  ],
] as const)(
  "rests a user's %s by the grid offset of what it stands on, though the bricks above it carry more studs at another offset",
  async (name, footing, bricks) => {
    const { editor, backend, frame } = await startEditorImportingInThread();
    const item = await importUserFile(
      editor,
      name,
      usersBricks(name, [
        footing,
        ...bricks.map(([x, y, z]) => `1 4 ${x} ${y} ${z} 1 0 0 0 1 0 0 0 1 3001.dat`),
      ]),
    );
    await chosen(editor, item);
    backend.aim(0, 0);
    editor.pointerMove(0, 0);
    const held = (await settledHover(editor, frame))?.placement;

    expect({ offLattice: offLatticeShown(editor), trackEnds: held?.trackEnds }).toEqual({
      offLattice: bricks.map((at) => ({ part: "3001.dat", at })),
      trackEnds: footing.endsWith("74746.dat") ? 2 : 0,
    });
  },
  180_000,
);

it("rests a user's file as the file puts it when what it stands on splits evenly between two offsets from the grid, and reports the tie", async () => {
  const { editor } = await startEditorImportingInThread();
  await importUserFile(
    editor,
    "my-tied-bricks.ldr",
    usersBricks("my-tied-bricks.ldr", [
      "1 4 0 0.6667 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 0 0.6707 40 1 0 0 0 1 0 0 0 1 3001.dat",
    ]),
  );

  expect({
    restTie: editor.snapshot().modelImport?.restTie,
    offLattice: offLatticeShown(editor),
  }).toEqual({
    restTie: { voters: "footing", offsets: 2, studs: 8 },
    offLattice: [{ part: "3001.dat", at: [0, 0.6667, 0] }],
  });
}, 120_000);

it.each(["0.004", "0.04"])(
  "still offers to replace the plate under a user's plates when one of them sits %s LDU low, as it does when all four are exact",
  async (low) => {
    const { editor, backend, frame } = await startEditorImportingInThread();
    await placer(editor, backend)(BASEPLATE_32, 320, 320);
    editor.chooseItem(null);
    const plate = await importUserFile(
      editor,
      "my-plate.ldr",
      usersBricks("my-plate.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat"]),
    );
    await placer(editor, backend)(plate, 320, 300);
    editor.chooseItem(null);
    const plates = await importUserFile(
      editor,
      "my-four-plates.ldr",
      usersBricks("my-four-plates.ldr", [
        "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat",
        "1 4 0 0 40 1 0 0 0 1 0 0 0 1 3020.dat",
        "1 4 0 0 80 1 0 0 0 1 0 0 0 1 3020.dat",
        `1 4 0 ${low} 120 1 0 0 0 1 0 0 0 1 3020.dat`,
      ]),
    );
    editor.setPlacementMode("precise");
    await chosen(editor, plates);
    backend.aim(320, 340);
    editor.pointerMove(0, 0);
    const held = (await settledHover(editor, frame))?.placement;

    expect({
      yPlates: held?.pose.yPlates,
      accepted: held?.accepted,
      lifts: held?.lifts.map(({ label }) => label),
    }).toEqual({ yPlates: 0, accepted: true, lifts: ["my-plate.ldr"] });
  },
  180_000,
);

it("keeps a user's rest tie in the Import report when the model's stud check fails", async () => {
  const { editor } = await startEditor([], new BundleDirectoryFetcher(), [], (bound) => {
    bound
      .rebind(MODEL_IMPORTER)
      .toConstantValue(
        new FailingStudCheckImporter(
          new InThreadModelImporter(
            bound.get(PART_BUNDLE_LOADER),
            servedConnectors(bound.get(PART_BUNDLE_LOADER)),
          ),
        ),
      );
  });
  await importUserFile(
    editor,
    "my-tied-bricks.ldr",
    usersBricks("my-tied-bricks.ldr", [
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 0 0.004 40 1 0 0 0 1 0 0 0 1 3001.dat",
    ]),
  );

  const shown = editor.snapshot().modelImport;
  expect({ status: shown?.status, restTie: shown?.restTie }).toEqual({
    status: "check-failed",
    restTie: { voters: "footing", offsets: 2, studs: 8 },
  });
}, 120_000);

it("rests a user's bricks exactly on the offset most of them share, so bricks within the identification residual of it on either side stay on the lattice and each takes a brick on top", async () => {
  const { editor, backend, frame } = await startEditorImportingInThread();
  await placer(editor, backend)(BASEPLATE_32, 320, 320);
  editor.chooseItem(null);
  const bricks = await importUserFile(
    editor,
    "my-three-offsets.ldr",
    usersBricks("my-three-offsets.ldr", [
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 0 0 40 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 0 0.0004 80 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 0 -0.0004 120 1 0 0 0 1 0 0 0 1 3001.dat",
    ]),
  );
  const offLattice = offLatticeShown(editor);
  await placer(editor, backend)(bricks, 320, 320);
  editor.chooseItem(null);
  const top = await importUserFile(
    editor,
    "my-top-brick.ldr",
    usersBricks("my-top-brick.ldr", ["1 1 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"]),
  );
  editor.setPlacementMode("precise");
  const seated = [];
  for (const z of [260, 300, 340, 380]) {
    await chosen(editor, top);
    backend.aim(320, z);
    editor.pointerMove(0, 0);
    const held = (await settledHover(editor, frame))?.placement;
    seated.push({ yPlates: held?.pose.yPlates, accepted: held?.accepted });
    editor.chooseItem(null);
  }

  expect({ offLattice, seated }).toEqual({
    offLattice: [],
    seated: Array.from({ length: 4 }, () => ({ yPlates: 3, accepted: true })),
  });
}, 180_000);

it("rests a user's file on the underside most of what it stands on shares, though one brick stands 0.04 LDU lower, so its exact bricks join a baseplate and each takes a brick on top", async () => {
  const { editor, backend, frame } = await startEditorImportingInThread();
  await placer(editor, backend)(BASEPLATE_32, 320, 320);
  editor.chooseItem(null);
  const stepped = await importUserFile(
    editor,
    "my-step-0.04.ldr",
    usersBricks("my-step-0.04.ldr", [
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 0 0 40 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 0 0 80 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 0 0.04 120 1 0 0 0 1 0 0 0 1 3001.dat",
    ]),
  );
  const offLattice = offLatticeShown(editor);
  await chosen(editor, stepped);
  backend.aim(320, 320);
  editor.pointerMove(0, 0);
  const overBaseplate = (await settledHover(editor, frame))?.placement;
  editor.chooseItem(null);
  await placer(editor, backend)(stepped, 320, 320);
  editor.chooseItem(null);
  const top = await importUserFile(
    editor,
    "my-top-brick.ldr",
    usersBricks("my-top-brick.ldr", ["1 1 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"]),
  );
  editor.setPlacementMode("precise");
  const seated = [];
  for (const z of [300, 340, 380]) {
    await chosen(editor, top);
    backend.aim(320, z);
    editor.pointerMove(0, 0);
    const held = (await settledHover(editor, frame))?.placement;
    seated.push({ yPlates: held?.pose.yPlates, accepted: held?.accepted, joints: held?.joints });
    editor.chooseItem(null);
  }

  expect({
    offLattice,
    overBaseplate: { accepted: overBaseplate?.accepted, joints: overBaseplate?.joints },
    seated,
  }).toEqual({
    offLattice: [{ part: "3001.dat", at: [0, 0.04, 120] }],
    overBaseplate: { accepted: true, joints: 24 },
    seated: Array.from({ length: 3 }, () => ({ yPlates: 3, accepted: true, joints: 8 })),
  });
}, 180_000);

it("rests a user's file that seats on nothing by the grid offset most of its upright studs share, so only its turned plate is off the lattice", async () => {
  const { editor } = await startEditorImportingInThread();
  await importUserFile(
    editor,
    "my-tilted-foot.ldr",
    usersBricks("my-tilted-foot.ldr", [
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 0 0 40 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 0 0 80 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 7 0 12 160 1 0 0 0 0.866 -0.5 0 0.5 0.866 3020.dat",
    ]),
  );

  expect({
    restTie: editor.snapshot().modelImport?.restTie,
    offLattice: offLatticeShown(editor),
  }).toEqual({ restTie: null, offLattice: [{ part: "3020.dat", at: [0, 12, 160] }] });
}, 120_000);

const MY_SHED_FILE = "my-shed.mpd";
const STUDIO_STYLE_COPY = "60581 - 3001.dat";

async function shedWithEmbeddedCopy(): Promise<Uint8Array> {
  const official = await readFile(new URL("3001.dat", AUDITED_PARTS), "utf8");
  return new TextEncoder().encode(
    [
      `0 FILE ${MY_SHED_FILE}`,
      `0 ${MY_SHED_FILE}, a user's own model`,
      `0 Name: ${MY_SHED_FILE}`,
      "0 Author: lug-layout test",
      `0 !LICENSE ${CC_BY_4}`,
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 80.003 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      `1 4 0 -24.004 0 1 0 0 0 1 0 0 0 1 ${STUDIO_STYLE_COPY}`,
      "0 NOFILE",
      `0 FILE ${STUDIO_STYLE_COPY}`,
      ...official.split(/\r?\n/u),
      "0 NOFILE",
      "",
    ].join("\n"),
  );
}

it("lists each off-lattice brick of a user's file by its own line's name for the part, though another line names the same part by an embedded copy", async () => {
  const { editor } = await startEditor([], new BundleDirectoryFetcher(), [], (bound) => {
    bound
      .rebind(MODEL_IMPORTER)
      .toConstantValue(
        new InThreadModelImporter(
          bound.get(PART_BUNDLE_LOADER),
          servedConnectors(bound.get(PART_BUNDLE_LOADER)),
        ),
      );
  });
  await importUserFile(editor, MY_SHED_FILE, await shedWithEmbeddedCopy());

  const shown = editor.snapshot().modelImport;
  expect({
    named: shown?.report?.parts.map((part) => [
      part.reference,
      "partId" in part ? part.partId : null,
    ]),
    offLattice: shown?.offLattice.map(({ part, at }) => ({
      part,
      at: at.map((ldu) => Number(ldu.toFixed(4))),
    })),
  }).toEqual({
    named: [
      ["3001.dat", "ldraw:3001"],
      [STUDIO_STYLE_COPY, "ldraw:3001"],
    ],
    offLattice: [
      { part: "3001.dat", at: [80.003, 0, 0] },
      { part: STUDIO_STYLE_COPY, at: [0, -24.004, 0] },
    ],
  });
}, 120_000);

const OUT_OF_ASSIST_REACH_LDU = 400;

function placementOf(result: ImportResult): PlacedImport {
  if (!result.bake) throw new Error("the import has no baked result to place");
  const { bake, report, studio: _studio, ...shape } = result;
  const { studCover: _studCover, ...placement } = bake;
  return {
    ...shape,
    sections: report.sections,
    fileInstanceCount: report.instanceCount,
    refusedConnectorRecords: report.refusedConnectorRecords,
    bake: placement,
  };
}

class CrashingImporter implements IModelImporter {
  private hung = false;
  private placesFirst = false;
  private readonly crashed = Promise.withResolvers<void>();

  constructor(private readonly inner: IModelImporter) {}

  async warmCompiler(): Promise<void> {}

  hang(): void {
    this.hung = true;
  }

  hangAfterPlacing(): void {
    this.hung = true;
    this.placesFirst = true;
  }

  crash(): void {
    this.crashed.resolve();
  }

  async importText(
    fileName: string,
    text: string,
    lod?: BundleLod,
    onPlaced?: PlacementListener,
  ): Promise<ImportResult> {
    if (!this.hung) return this.inner.importText(fileName, text, lod, onPlaced);
    if (this.placesFirst) onPlaced?.(placementOf(await this.inner.importText(fileName, text, lod)));
    await this.crashed.promise;
    throw new Error(WORKER_CRASH);
  }

  importStudio(fileName: string): Promise<ImportResult> {
    return Promise.reject(new Error(`${fileName}: this test imports no Studio files`));
  }

  studioSource(fileName: string): Promise<StudioSource> {
    return Promise.reject(new Error(`${fileName}: this test reads no Studio source`));
  }

  rollingDiagnostics(): Promise<RollingDiagnosticsRows> {
    return this.inner.rollingDiagnostics([], "standard");
  }

  layoutParts(fileName: string, text: string): Promise<ReadonlyArray<LayoutPart>> {
    return this.inner.layoutParts(fileName, text);
  }
}

it("warns that a builder's own pin can't be copied to seat in their own post's hole only while the pin is held over that hole: not for a pin let go before its copy failed, not once the pointer leaves the hole, again back over it, and not once the pin is let go", async () => {
  const { editor, backend, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      const loader = bound.get(PART_BUNDLE_LOADER);
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(
          new CrashingImporter(new InThreadModelImporter(loader, servedConnectors(loader))),
        );
    },
  );
  const importer = container.get(MODEL_IMPORTER);
  if (!(importer instanceof CrashingImporter)) throw new Error("the crashing importer isn't bound");
  const encoder = new TextEncoder();
  const post = await importUserFile(editor, "my-technic-post.ldr", encoder.encode(MY_TECHNIC_POST));
  const pin = await importUserFile(editor, "my-pin.ldr", encoder.encode(MY_PIN));
  await placer(editor, backend)(post, 0, 0);
  selectAt(editor, backend, 0, 0);
  const box = selectedBox(editor);
  const holeZ = (box.minZ + box.maxZ) / 2;
  const pointAt = (x: number) => {
    backend.aim(x, holeZ);
    editor.pointerMove(0, 0);
    return editor.snapshot().frameRefusal;
  };
  importer.hang();

  await chosen(editor, pin);
  pointAt(box.maxX);
  editor.chooseItem(null);
  importer.crash();
  await vi.waitFor(() => expect(editor.snapshot().fileError).toContain(WORKER_CRASH));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const letGoBeforeItFailed = editor.snapshot().frameRefusal;
  await chosen(editor, pin);
  const overTheHole = pointAt(box.maxX);
  const offTheHole = pointAt(box.maxX + OUT_OF_ASSIST_REACH_LDU);
  const backOverTheHole = pointAt(box.maxX);
  editor.chooseItem(null);
  const letGo = editor.snapshot().frameRefusal;

  const warning = expect.stringMatching(
    /^2780 Technic Pin with Friction and Slots, Black can't seat where its connectors meet that partner: .*the import worker crashed/u,
  );
  expect({ letGoBeforeItFailed, overTheHole, offTheHole, backOverTheHole, letGo }).toEqual({
    letGoBeforeItFailed: null,
    overTheHole: warning,
    offTheHole: null,
    backOverTheHole: warning,
    letGo: null,
  });
}, 180_000);

it("picks each item up at the turn it was last held at, or at 0° if it never was, whatever was held before it, and holds the copy that seats a builder's own pin at the pin's turn", async () => {
  const { editor, backend } = await startEditor([], new BundleDirectoryFetcher(), [], (bound) => {
    const loader = bound.get(PART_BUNDLE_LOADER);
    bound
      .rebind(MODEL_IMPORTER)
      .toConstantValue(new InThreadModelImporter(loader, servedConnectors(loader)));
  });
  const encoder = new TextEncoder();
  const post = await importUserFile(editor, "my-technic-post.ldr", encoder.encode(MY_TECHNIC_POST));
  const pin = await importUserFile(editor, "my-pin.ldr", encoder.encode(MY_PIN));
  await placer(editor, backend)(post, 0, 0);
  selectAt(editor, backend, 0, 0);
  const box = selectedBox(editor);
  editor.pointerLeave();
  const held = () => ({ item: editor.snapshot().activeItem, turn: editor.snapshot().ghostRot });
  const pickedUp = async (item: string) => {
    await chosen(editor, item);
    return held();
  };

  const road = await pickedUp(ROAD_STRAIGHT);
  editor.rotate(0, 1);
  const pinAfterTheRoad = await pickedUp(pin);
  for (
    let press = 0;
    press < QUARTER_TURN_STEPS && editor.snapshot().ghostRot !== HALF_TURN;
    press++
  ) {
    editor.rotate(0, 1);
  }
  backend.aim(box.maxX, (box.minZ + box.maxZ) / 2);
  editor.pointerMove(0, 0);
  await vi.waitFor(() => expect(editor.snapshot().activeItem).not.toBe(pin), { timeout: 60_000 });
  await settledChoice(editor);
  const seatingCopy = held();
  editor.pointerLeave();

  expect({
    road,
    pinAfterTheRoad,
    seatingCopy,
    roadAgain: await pickedUp(ROAD_STRAIGHT),
    baseplate: await pickedUp(BASEPLATE),
    pinAgain: await pickedUp(pin),
  }).toEqual({
    road: { item: ROAD_STRAIGHT, turn: 0 },
    pinAfterTheRoad: { item: pin, turn: 0 },
    seatingCopy: { item: expect.stringMatching(/^import:/u), turn: HALF_TURN },
    roadAgain: { item: ROAD_STRAIGHT, turn: 1 },
    baseplate: { item: BASEPLATE, turn: 0 },
    pinAgain: { item: pin, turn: HALF_TURN },
  });
}, 180_000);

function importedRecord(
  fileName: string,
  record: ModelRecord,
  connectors: ReadonlyArray<PartConnectors | null> = record.parts.map(() => null),
  glyph: Uint8Array | null = null,
): ImportResult {
  const { model, parts } = record;
  const refused = refusedBake(fileName);
  const partIds = parts.map((part) => part.id);
  return {
    ...refused,
    report: { ...refused.report, sections: model.sections, bakeIssue: null },
    partIds,
    instanceCount: model.instanceCount,
    partIndex: Uint32Array.from(model.partIndex),
    ldrawColor: model.ldrawColor,
    matrices: model.matrices,
    partTransforms: model.partTransforms,
    submodels: model.submodels,
    connectors: [...connectors],
    bake: {
      lattice: model.lattice,
      latticeIssue: null,
      seatRefusals: [],
      studCover: model.studCover,
      cells: model.cells,
      vehicles: model.vehicles,
      vehicleIssue: null,
      glyph,
      glyphIssue: null,
    },
  };
}

class GatedModelImporter implements IModelImporter {
  async warmCompiler(): Promise<void> {}

  private result: ImportResult | null = null;
  private open: () => void = () => undefined;
  private readonly opened = new Promise<void>((resolve) => {
    this.open = resolve;
  });

  serve(result: ImportResult): void {
    this.result = result;
  }

  release(): void {
    this.open();
  }

  async importText(
    _fileName: string,
    _text: string,
    _lod?: BundleLod,
    onPlaced?: PlacementListener,
  ): Promise<ImportResult> {
    const { result } = this;
    if (!result?.bake) throw new Error("the gated importer was given no baked result");
    onPlaced?.(placementOf(result));
    await this.opened;
    return result;
  }

  importStudio(
    fileName: string,
    _bytes: Uint8Array,
    lod?: BundleLod,
    onPlaced?: PlacementListener,
  ): Promise<ImportResult> {
    return this.importText(fileName, "", lod, onPlaced);
  }

  studioSource(fileName: string): Promise<StudioSource> {
    return Promise.reject(new Error(`${fileName}: this test reads no Studio source`));
  }

  async rollingDiagnostics(): Promise<RollingDiagnosticsRows> {
    return {};
  }

  layoutParts(fileName: string): Promise<ReadonlyArray<LayoutPart>> {
    return Promise.reject(new Error(`${fileName}: this test imports no layouts`));
  }
}

it("places an import while its studs are checked, offers none of them to the stats or Play meanwhile, and gives every placed copy exactly the checked studs when they land", async () => {
  const importer = new GatedModelImporter();
  const { editor, backend, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) => bound.rebind(MODEL_IMPORTER).toConstantValue(importer),
  );
  const record = await container.get(PART_BUNDLE_LOADER).loadModelRecord("standard", PLACEABLE_SET);
  const { covered } = record.model.studCover;
  importer.serve(importedRecord("checking.mpd", record));
  const imported = await editor.importModelFile({
    name: "checking.mpd",
    bytes: new TextEncoder().encode("0 checked while placed\n"),
  });
  const item = editor.snapshot().modelImport?.item ?? "";
  const place = placer(editor, backend);
  const copies = [await place(item, 0, 0), await place(item, 2_000, 0)];
  const coverOf = () => editor.dump().covers.find((cover) => cover.id === item);
  const play = container.get(TRAIN_PLAY);
  const playAttempt = () => {
    void play.start();
    const { status } = play.snapshot();
    play.stop();
    return status === "waiting" ? "waits" : "starts";
  };
  const readiness = () => {
    const { modelImport, studChecks, studs, placements } = editor.snapshot();
    const cover = coverOf();
    return {
      status: modelImport?.status,
      reported: modelImport?.report !== null,
      studChecks,
      placements,
      culledInsideModels: studs?.culledInsideModels,
      pending: cover?.studsPending,
      culledAtBake: cover?.studsCulledAtBake,
      play: playAttempt(),
    };
  };
  const pending = readiness();
  const drawnPending = editor.snapshot().studs?.drawn ?? 0;
  const posesPending = posesOf(editor);

  importer.release();
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0));

  expect(covered).toBeGreaterThan(0);
  expect({ imported, copies: copies.map((copy) => copy.refusedClicks) }).toEqual({
    imported: true,
    copies: [0, 0],
  });
  expect(pending).toEqual({
    status: "checking",
    reported: false,
    studChecks: 1,
    placements: 2,
    culledInsideModels: null,
    pending: true,
    culledAtBake: null,
    play: "waits",
  });
  expect(readiness()).toEqual({
    status: "placeable",
    reported: true,
    studChecks: 0,
    placements: 2,
    culledInsideModels: 2 * covered,
    pending: false,
    culledAtBake: covered,
    play: "starts",
  });
  expect(drawnPending - (editor.snapshot().studs?.drawn ?? 0)).toBe(2 * covered);
  expect(posesOf(editor)).toEqual(posesPending);
}, 120_000);

async function checkingImport(
  fetcher: IAssetFetcher = new BundleDirectoryFetcher(),
  served = PLACEABLE_SET,
  models: ReadonlyArray<string> = [],
  bringsRecords = false,
  glyph: Uint8Array | null = null,
) {
  const importer = new GatedModelImporter();
  const started = await startEditor(models, fetcher, [], (bound) =>
    bound.rebind(MODEL_IMPORTER).toConstantValue(importer),
  );
  const { container, editor } = started;
  const loader = container.get(PART_BUNDLE_LOADER);
  const record = await (isUserFileModel(served) ? fixtureBundleLoader() : loader).loadModelRecord(
    "standard",
    served,
  );
  const connectors = bringsRecords
    ? await Promise.all(record.parts.map((part) => loader.loadPartConnectors("standard", part.id)))
    : undefined;
  importer.serve(importedRecord("checking.mpd", record, connectors, glyph));
  const catalog = container.get(PLACEABLE_CATALOG);
  const importedPlaceable = () => {
    const item = editor.snapshot().modelImport?.item ?? null;
    const refId = item === null ? null : catalog.itemRefId(item);
    return refId === null ? null : (catalog.placeables()[refId] ?? null);
  };
  return { ...started, importer, importedPlaceable, tables: container.get(CONNECTOR_TABLES) };
}

async function importChecking(editor: IEditor): Promise<string> {
  await editor.importModelFile({
    name: "checking.mpd",
    bytes: new TextEncoder().encode("0 checked while placed\n"),
  });
  return editor.snapshot().modelImport?.item ?? "";
}

const IMPORTED_GLYPH_COLOR = 4;

it("keeps an imported train's bake and train model through its stud check, and adds the plan glyph the import brings", async () => {
  const glyph = onePixelGlyph(IMPORTED_GLYPH_COLOR);
  const { editor, importer, importedPlaceable, catalog } = await checkingImport(
    new BundleDirectoryFetcher(),
    "10205-1",
    [],
    false,
    glyph,
  );
  await importChecking(editor);
  const pending = importedPlaceable();
  if (!pending) throw new Error("the import was not announced");
  const whileChecking = { bake: catalog.baked(pending), train: catalog.playModel(pending) };
  importer.release();
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0));
  const checked = importedPlaceable();
  if (!checked) throw new Error("the import left the catalog");

  expect(checked).not.toBe(pending);
  expect({ pending: pending.glyph, checked: checked.glyph }).toEqual({
    pending: null,
    checked: glyph,
  });
  expect(whileChecking.train).not.toBeNull();
  expect(whileChecking.bake?.glyph).toBeUndefined();
  expect({ bake: catalog.baked(checked), train: catalog.playModel(checked) }).toEqual({
    ...whileChecking,
    bake: { ...whileChecking.bake, glyph },
  });
}, 120_000);

it("draws an import held through its stud check in the 2D plan from the plan glyph the check brings", async () => {
  const { editor, backend, importer } = await checkingImport(
    new BundleDirectoryFetcher(),
    PLACEABLE_SET,
    [],
    false,
    onePixelGlyph(IMPORTED_GLYPH_COLOR),
  );
  const item = await importChecking(editor);
  await chosen(editor, item);
  const whileChecking = { held: editor.snapshot().activeItem, sprite: backend.ghostPlanSprite };
  importer.release();
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0));

  expect({
    whileChecking,
    landed: { held: editor.snapshot().activeItem, drawn: backend.ghostPlanSprite !== null },
  }).toEqual({
    whileChecking: { held: item, sprite: null },
    landed: { held: item, drawn: true },
  });
}, 120_000);

const TEST_AUTHOR = "lug-layout tests";

function moduleFile(name: string, lines: ReadonlyArray<string>): Uint8Array {
  return new TextEncoder().encode(
    [`0 ${name}`, `0 Name: ${name}`, `0 Author: ${TEST_AUTHOR}`, ...lines, ""].join("\n"),
  );
}

const MY_PINNED_MODULE = moduleFile("my-pinned-module.ldr", [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 0 310 -24 -120 0 0 1 0 1 0 -1 0 0 3700.dat",
  "1 0 310 -24 120 0 0 1 0 1 0 -1 0 0 3700.dat",
  "1 0 320 -14 -120 1 0 0 0 1 0 0 0 1 2780.dat",
  "1 0 320 -14 120 1 0 0 0 1 0 0 0 1 2780.dat",
  "1 0 -310 -24 -120 0 0 1 0 1 0 -1 0 0 3700.dat",
  "1 0 -310 -24 120 0 0 1 0 1 0 -1 0 0 3700.dat",
]);
const MY_INNER_BRICK_MODULE = moduleFile("my-inner-brick-module.ldr", [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 0 0 -24 0 0 0 1 0 1 0 -1 0 0 3700.dat",
]);

function heldSideMarks(backend: HeadlessBackend): ReadonlyArray<string> {
  const sides = backend.ghostSides;
  if (!sides) return [];
  return Array.from({ length: sides.count }, (_, k) => {
    const kind = sides.kind[k] === SIDE_MARK_PIN ? "pin" : "hole";
    return `${kind} at ${sides.x[k]}, ${sides.z[k]} facing ${sides.outwardX[k]}, ${sides.outwardZ[k]}`;
  }).toSorted();
}

it("marks the held model's plan outline where its own exposed level connectors reach the outside, pins apart from holes: Green Grocer's Technic walls, a user's pinned module's, and nothing for a user's module whose Technic brick stands inside its outline", async () => {
  const { editor, backend } = await startConnectingEditor(["10185-1"]);
  const pinned = await importUserFile(editor, "my-pinned-module.ldr", MY_PINNED_MODULE);
  const inner = await importUserFile(editor, "my-inner-brick-module.ldr", MY_INNER_BRICK_MODULE);
  const held = async (item: string): Promise<ReadonlyArray<string>> => {
    await chosen(editor, item);
    return heldSideMarks(backend);
  };

  expect({
    grocer: await held("omr:10185-1"),
    pinned: await held(pinned),
    inner: await held(inner),
  }).toEqual({
    grocer: [
      "hole at -120, 320 facing 0, 1",
      "hole at 120, 320 facing 0, 1",
      "pin at -120, -340 facing 0, -1",
      "pin at 120, -340 facing 0, -1",
    ],
    pinned: [
      "hole at -320, -120 facing -1, 0",
      "hole at -320, 120 facing -1, 0",
      "pin at 340, -120 facing 1, 0",
      "pin at 340, 120 facing 1, 0",
    ],
    inner: [],
  });
}, 120_000);

const MY_PINLESS_MODULE = moduleFile("my-pinless-module.ldr", [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 0 310 -24 -120 0 0 1 0 1 0 -1 0 0 3700.dat",
  "1 0 310 -24 120 0 0 1 0 1 0 -1 0 0 3700.dat",
  "1 0 -310 -24 -120 0 0 1 0 1 0 -1 0 0 3700.dat",
  "1 0 -310 -24 120 0 0 1 0 1 0 -1 0 0 3700.dat",
]);
const MY_BRIDGE_PLATE = moduleFile("my-bridge-plate.ldr", ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3022.dat"]);
const SEAM_ROW_Z = [320, 1600] as const;

it("tallies, at each table seam, a user's own modules butted there, pinned across it, or joined by a user's own plate bridging it, which itself stands across the seam, and counts each seam again as the plate and the second pinned module are undone and redone", async () => {
  const { editor, backend, container } = await startConnectingEditor();
  const plans = container.get(PLAN_SERVICE);
  const pinless = await importUserFile(editor, "my-pinless-module.ldr", MY_PINLESS_MODULE);
  const pinned = await importUserFile(editor, "my-pinned-module.ldr", MY_PINNED_MODULE);
  const bridge = await importUserFile(editor, "my-bridge-plate.ldr", MY_BRIDGE_PLATE);
  const planId = plans.createPlan({
    name: "Two rows of two tables",
    roomWidthMm: 1000,
    roomDepthMm: 1000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  for (const [row, z] of [0, 512].entries()) {
    for (const [column, x] of [0, 256].entries()) {
      plans.addTable(planId, {
        name: `Row ${row + 1} table ${column + 1}`,
        rect: { x, z, width: 256 + column * 16, depth: 256 },
        heightMm: 750,
      });
    }
  }
  const place = placer(editor, backend);
  const [butted, pinnedRow] = SEAM_ROW_Z;
  const settled = async () => {
    await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
    return {
      seams: plans.seamTally(planId),
      issues: plans.issues(planId).map((issue) => issue.rule),
    };
  };

  await place(pinless, 320, butted);
  await place(pinless, 960, butted);
  const pinlessPair = await settled();
  await place(pinned, 320, pinnedRow);
  await place(pinned, 960, pinnedRow);
  const pinnedPair = await settled();
  const bridged = await place(bridge, 640, butted - 120);
  const bridgedPlan = await settled();
  editor.undo(0);
  const undone = await settled();
  editor.undo(0);
  const unpinned = await settled();
  editor.redo(0);
  const repinned = await settled();
  editor.redo(0);
  const rebridged = await settled();
  editor.undo(0);

  expect({
    pinlessPair,
    pinnedPair,
    bridged,
    bridgedPlan,
    undone,
    unpinned,
    repinned,
    rebridged,
    poses: posesOf(editor),
  }).toEqual({
    pinlessPair: { seams: { joined: 0, butted: 1 }, issues: [] },
    pinnedPair: { seams: { joined: 1, butted: 1 }, issues: [] },
    bridged: { placements: 5, refusedClicks: 0, reason: null },
    bridgedPlan: { seams: { joined: 2, butted: 0 }, issues: ["seam"] },
    undone: { seams: { joined: 1, butted: 1 }, issues: [] },
    unpinned: { seams: { joined: 0, butted: 1 }, issues: [] },
    repinned: { seams: { joined: 1, butted: 1 }, issues: [] },
    rebridged: { seams: { joined: 2, butted: 0 }, issues: ["seam"] },
    poses: [
      `${pinless} 320,${butted} y0`,
      `${pinless} 960,${butted} y0`,
      `${pinned} 320,${pinnedRow} y0`,
      `${pinned} 960,${pinnedRow} y0`,
    ].toSorted(),
  });
}, 120_000);

const TILED_EDGE_COLUMNS_X = [-280, -200, 200, 280] as const;
const PLATED_MIDDLE_COLUMNS_X = [-120, -40, 40, 120] as const;
const TRACK_BED_ROWS_Z = [-60, -20, 20, 60] as const;
const MY_TILED_EDGE_MODULE = moduleFile("my-tiled-edge-module.ldr", [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  ...TRACK_BED_ROWS_Z.flatMap((z) => [
    ...PLATED_MIDDLE_COLUMNS_X.map((x) => `1 7 ${x} -8 ${z} 1 0 0 0 1 0 0 0 1 3020.dat`),
    ...TILED_EDGE_COLUMNS_X.map((x) => `1 72 ${x} -8 ${z} 1 0 0 0 1 0 0 0 1 87079.dat`),
  ]),
]);

it("joins a user's own modules at a table seam through laid 9V track only where one piece seats on both or two pieces joined at the seam seat one on each, never through a whole run whose middle piece lies on the modules' tiles, keeps them joined when one module is deleted and the delete undone under the track left alone, and counts them butted again on undo", async () => {
  const { editor, backend, container } = await startConnectingEditor();
  const plans = container.get(PLAN_SERVICE);
  const pinless = await importUserFile(editor, "my-pinless-module.ldr", MY_PINLESS_MODULE);
  const tiled = await importUserFile(editor, "my-tiled-edge-module.ldr", MY_TILED_EDGE_MODULE);
  const planId = plans.createPlan({
    name: "Two rows of two tables",
    roomWidthMm: 1000,
    roomDepthMm: 1000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  for (const [row, z] of [0, 512].entries()) {
    for (const [column, x] of [0, 256].entries()) {
      plans.addTable(planId, {
        name: `Row ${row + 1} table ${column + 1}`,
        rect: { x, z, width: 256 + column * 16, depth: 256 },
        heightMm: 750,
      });
    }
  }
  const place = placer(editor, backend);
  const [pinlessRow, tiledRow] = SEAM_ROW_Z;
  const lay = async (plates: number, from: number, to: number, z: number) => {
    const before = editor.dump().laidTrack.length;
    drawnAt(editor, plates);
    dragTrack(editor, backend, [from, z], [to, z]);
    await snapshotWhen(editor, (snapshot) => (snapshot.track?.pieces ?? 0) > before);
    editor.dropTrackEnd();
    await supportChecked(editor);
  };
  const settled = async () => {
    await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
    return {
      seams: plans.seamTally(planId),
      issues: plans
        .issues(planId)
        .map((issue) => issue.rule)
        .toSorted(),
      pieces: editor.dump().laidTrack.length,
      ends: editor
        .dump()
        .trackEnds.map((end) => `${end.xLdu},${end.zLdu}`)
        .toSorted(),
    };
  };

  await place(pinless, 320, pinlessRow);
  await place(pinless, 960, pinlessRow);
  await place(tiled, 320, tiledRow);
  await place(tiled, 960, tiledRow);
  const butted = await settled();
  await lay(0, 480, 800, pinlessRow);
  const oneAcross = await settled();
  selectAt(editor, backend, 960, pinlessRow);
  editor.deleteSelection(0);
  const refusedDelete = refusalShown(editor);
  const moduleDeleted = await settled();
  editor.undo(0);
  const deleteUndone = await settled();
  editor.undo(0);
  const undone = await settled();
  await lay(0, 320, 960, pinlessRow);
  const twoJoinedAtTheSeam = await settled();
  await lay(1, 160, 1120, tiledRow);
  const runOverTiles = await settled();

  expect({
    butted,
    oneAcross,
    refusedDelete,
    moduleDeleted: moduleDeleted.seams,
    deleteUndone,
    undone,
    twoJoinedAtTheSeam,
    runOverTiles,
  }).toEqual({
    butted: { seams: { joined: 0, butted: 2 }, issues: [], pieces: 0, ends: [] },
    oneAcross: {
      seams: { joined: 1, butted: 1 },
      issues: ["trackOpenEnd", "trackOpenEnd", "trackSeam"],
      pieces: 1,
      ends: [`480,${pinlessRow}`, `800,${pinlessRow}`],
    },
    refusedDelete: null,
    moduleDeleted: { joined: 0, butted: 1 },
    deleteUndone: {
      seams: { joined: 1, butted: 1 },
      issues: ["trackOpenEnd", "trackOpenEnd", "trackSeam"],
      pieces: 1,
      ends: [`480,${pinlessRow}`, `800,${pinlessRow}`],
    },
    undone: { seams: { joined: 0, butted: 2 }, issues: [], pieces: 0, ends: [] },
    twoJoinedAtTheSeam: {
      seams: { joined: 1, butted: 1 },
      issues: ["trackOpenEnd", "trackOpenEnd"],
      pieces: 2,
      ends: [`320,${pinlessRow}`, `960,${pinlessRow}`],
    },
    runOverTiles: {
      seams: { joined: 1, butted: 1 },
      issues: [
        "trackOpenEnd",
        "trackOpenEnd",
        "trackOpenEnd",
        "trackOpenEnd",
        "trackSeam",
        "unsupported",
      ],
      pieces: 5,
      ends: [`1120,${tiledRow}`, `160,${tiledRow}`, `320,${pinlessRow}`, `960,${pinlessRow}`],
    },
  });
}, 120_000);

const MY_TRACK_CONTAINER_MODULE = moduleFile("my-track-container-module.ldr", [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 16 -160 -8 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 16 160 -8 0 1 0 0 0 1 0 0 0 1 74746.dat",
]);

it("joins a user's track-container module to a user's module beside it at a table seam through a laid 9V straight seated on the second that joins the first's own track exactly, and counts them butted again when the straight is undone", async () => {
  const { editor, backend, container } = await startConnectingEditor();
  const plans = container.get(PLAN_SERVICE);
  const carrying = await importUserFile(
    editor,
    "my-track-container-module.ldr",
    MY_TRACK_CONTAINER_MODULE,
  );
  const pinless = await importUserFile(editor, "my-pinless-module.ldr", MY_PINLESS_MODULE);
  const planId = plans.createPlan({
    name: "Two tables",
    roomWidthMm: 1000,
    roomDepthMm: 1000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  for (const [column, x] of [0, 256].entries()) {
    plans.addTable(planId, {
      name: `Table ${column + 1}`,
      rect: { x, z: 0, width: 256 + column * 16, depth: 256 },
      heightMm: 750,
    });
  }
  const place = placer(editor, backend);
  const [row] = SEAM_ROW_Z;
  const settled = async () => {
    await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
    return {
      seams: plans.seamTally(planId),
      laid: editor.dump().laidTrack.length,
      ends: editor
        .dump()
        .trackEnds.map((end) => `${end.xLdu},${end.zLdu}`)
        .toSorted(),
    };
  };

  await place(carrying, 320, row);
  await place(pinless, 960, row);
  const butted = await settled();
  drawnAt(editor, 0);
  dragTrack(editor, backend, [640, row], [960, row]);
  await vi.waitFor(() => expect(editor.dump().laidTrack.length).toBe(1));
  editor.dropTrackEnd();
  await supportChecked(editor);
  const joinedToItsTrack = await settled();
  editor.undo(0);
  const undone = await settled();

  expect({ butted, joinedToItsTrack, undone }).toEqual({
    butted: { seams: { joined: 0, butted: 1 }, laid: 0, ends: [`0,${row}`, `640,${row}`] },
    joinedToItsTrack: {
      seams: { joined: 1, butted: 0 },
      laid: 1,
      ends: [`0,${row}`, `960,${row}`],
    },
    undone: { seams: { joined: 0, butted: 1 }, laid: 0, ends: [`0,${row}`, `640,${row}`] },
  });
}, 120_000);

class HeldCrosswalkLoader extends ModelSubsetLoader {
  private readonly arrival = Promise.withResolvers<CatalogCrosswalk>();

  constructor(private readonly palette: IPartBundleLoader) {
    super(palette, []);
  }

  override loadCrosswalk(): Promise<CatalogCrosswalk> {
    return this.arrival.promise;
  }

  async delivery(lod: BundleLod): Promise<() => void> {
    const crosswalk = await this.palette.loadCrosswalk(lod);
    return () => this.arrival.resolve(crosswalk);
  }
}

async function heldCrosswalkEditor() {
  const started = await startEditor([], new BundleDirectoryFetcher(), [], (bound) => {
    const loader = new HeldCrosswalkLoader(bound.get(PART_BUNDLE_LOADER));
    const records = { read: (partId: string) => loader.readPartConnectors("standard", partId) };
    bound.rebind(PART_BUNDLE_LOADER).toConstantValue(loader);
    bound.rebind(MODEL_IMPORTER).toConstantValue(new InThreadModelImporter(loader, records));
  });
  const loader = started.container.get(PART_BUNDLE_LOADER);
  if (!(loader instanceof HeldCrosswalkLoader)) throw new Error("the crosswalk isn't held");
  return { ...started, loader };
}

const OFF_THE_TABLES_Z = 1600;

it("joins a user's own modules at a table seam through a 9V straight laid across it in the same plan-facts flush as the part crosswalk arrives, after their meetings were measured butted", async () => {
  const { editor, backend, container, loader } = await heldCrosswalkEditor();
  const plans = container.get(PLAN_SERVICE);
  const pinless = await importUserFile(editor, "my-pinless-module.ldr", MY_PINLESS_MODULE);
  const planId = plans.createPlan({
    name: "Two tables",
    roomWidthMm: 1000,
    roomDepthMm: 1000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  for (const [column, x] of [0, 256].entries()) {
    plans.addTable(planId, {
      name: `Table ${column + 1}`,
      rect: { x, z: 0, width: 256 + column * 16, depth: 256 },
      heightMm: 750,
    });
  }
  const place = placer(editor, backend);
  const [row] = SEAM_ROW_Z;
  drawnAt(editor, 0);
  dragTrack(editor, backend, [480, OFF_THE_TABLES_Z], [800, OFF_THE_TABLES_Z]);
  await vi.waitFor(() => expect(editor.dump().laidTrack.length).toBe(1));
  editor.dropTrackEnd();
  await place(pinless, 320, row);
  await place(pinless, 960, row);
  await supportChecked(editor);
  const unmeasuredBeforeTheCrosswalk = plans.unmeasuredCount(planId);
  const deliver = await loader.delivery("standard");

  editor.chooseItem(`${TRACK_PIECE_PREFIX}${TRACK_STRAIGHT}`);
  backend.aim(480, row);
  editor.pointerMove(0, 0);
  deliver();
  editor.click(0, 0, 0);
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });

  expect({
    unmeasuredBeforeTheCrosswalk,
    seams: plans.seamTally(planId),
    ends: editor
      .dump()
      .trackEnds.filter((end) => end.zLdu === row)
      .map((end) => `${end.xLdu},${end.zLdu}`)
      .toSorted(),
  }).toEqual({
    unmeasuredBeforeTheCrosswalk: 2,
    seams: { joined: 1, butted: 0 },
    ends: [`480,${row}`, `800,${row}`],
  });
}, 120_000);

const MY_THREE_BOGIE_WAGON = moduleFile("my-three-bogie-wagon.ldr", [
  "1 0 0 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat",
  ...[-200, 0, 200].flatMap((x) => [
    `1 0 ${x} -63 0 1 0 0 0 1 0 0 0 1 4092a.dat`,
    `1 0 ${x - 60} -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat`,
    `1 0 ${x + 60} -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat`,
  ]),
]);
const THREE_BOGIES_REFUSED =
  "a vehicle in it rides on 3 bogies and no fixed axles, but a vehicle runs only on two bogies, or on two or more fixed axles with no bogies";

it("says why a user's own wagon on three bogies won't run, from the reason its import computed: in the import report, while it is held, and in Play's list once it is placed", async () => {
  const { editor, backend, frame } = await startConnectingEditor();
  const wagon = await importUserFile(editor, "my-three-bogie-wagon.ldr", MY_THREE_BOGIE_WAGON);
  const reported = editor.snapshot().modelImport?.report?.vehicleIssue;
  await chosen(editor, wagon);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settledHover(editor, frame);
  const held = (placementFeedback(editor.snapshot())?.lines ?? [])
    .filter((placementLine) => placementLine.kind === "rails")
    .map(lineText);
  editor.click(0, 0, 0);
  await chosen(editor, null);

  expect({ reported, held, notRunning: editor.snapshot().notRunning }).toEqual({
    reported: THREE_BOGIES_REFUSED,
    held: [`Won't run on the rails: ${THREE_BOGIES_REFUSED}`],
    notRunning: [
      { item: wagon, label: "my-three-bogie-wagon.ldr", reason: THREE_BOGIES_REFUSED, placed: 1 },
    ],
  });
}, 120_000);

it("has an import's connector tables before it is announced placeable, and keeps the same tables, never unloaded, through the studs-landed swap", async () => {
  const { editor, importer, importedPlaceable, tables } = await checkingImport();
  const seen: Array<boolean> = [];
  editor.subscribe(() => {
    const placeable = importedPlaceable();
    if (placeable) seen.push(tables.loaded(placeable) !== null);
  });

  await importChecking(editor);
  const pending = importedPlaceable();
  const announced = pending === null ? null : tables.loaded(pending);
  importer.release();
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0));
  const checked = importedPlaceable();

  expect({
    status: editor.snapshot().modelImport?.status,
    swapped: checked !== null && checked !== pending && checked.id === pending?.id,
    announced: announced !== null,
    sameTables: checked !== null && tables.loaded(checked) === announced,
    everUnloaded: seen.includes(false),
  }).toEqual({
    status: "placeable",
    swapped: true,
    announced: true,
    sameTables: true,
    everUnloaded: false,
  });
}, 120_000);

const IMPORTED_COPY = "imported copy";

function oneTableRoom(plans: IPlanService): string {
  const planId = plans.createPlan({
    name: "Room",
    roomWidthMm: 3200,
    roomDepthMm: 1100,
    originChunkX: -4,
    originChunkZ: -2,
  });
  plans.addTable(planId, {
    name: "Table",
    rect: { x: 0, z: 0, width: 2000, depth: 1100 },
    heightMm: 750,
  });
  return planId;
}

function planQueries(plans: IPlanService, planId: string) {
  return {
    state: plans.materialize(),
    plans: plans.plans(),
    activePlanId: plans.activePlanId(),
    tableTopY: plans.tableTopY(),
    region: plans.regionView(planId),
    inside: plans.insideCount(planId),
    issueCount: plans.issueCount(planId),
    issues: plans.issues(planId),
    tallies: [
      plans.joinedRoadCells(planId),
      plans.unmeasuredCount(planId),
      plans.customParts(planId),
    ],
    sandbox: plans.sandboxCount(),
    placements: plans.placementCount(),
  };
}

async function placedOnceChecked(layout: ReadonlyArray<readonly [string, number]>) {
  const { editor, backend, container, importer } = await checkingImport();
  importer.release();
  const item = await importChecking(editor);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0));
  const plans = container.get(PLAN_SERVICE);
  const planId = oneTableRoom(plans);
  const place = placer(editor, backend);
  for (const [id, x] of layout) await place(id === IMPORTED_COPY ? item : id, x, 0);
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0));
  return planQueries(plans, planId);
}

it("keeps the plan equal to today's recompute when the checked studs land, with the copies listed where they were placed", async () => {
  const west = [BASEPLATE, -2_000] as const;
  const near = [IMPORTED_COPY, 0] as const;
  const middle = [BASEPLATE, 2_000] as const;
  const far = [IMPORTED_COPY, 4_000] as const;
  const east = [BASEPLATE, 6_000] as const;
  const recomputed = {
    landed: await placedOnceChecked([west, near, middle, far, east]),
    undone: await placedOnceChecked([west, near, middle, far]),
    undoneTwice: await placedOnceChecked([west, near, middle]),
  };
  const { editor, backend, container, importer } = await checkingImport();
  const item = await importChecking(editor);
  const plans = container.get(PLAN_SERVICE);
  const planId = oneTableRoom(plans);
  const place = placer(editor, backend);
  const refused: number[] = [];
  for (const [id, x] of [west, near, middle, far, east]) {
    refused.push((await place(id === IMPORTED_COPY ? item : id, x, 0)).refusedClicks);
  }
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0));
  const [plateWest, copyNear, plateMiddle, copyFar, plateEast] = plans.materialize().placements;
  const observed = () => ({
    listed: plans.materialize().placements,
    queries: planQueries(plans, planId),
  });
  const pending = planQueries(plans, planId);
  expect(refused).toEqual([0, 0, 0, 0, 0]);
  expect({
    inside: pending.inside,
    issues: Object.groupBy(pending.issues, (issue) => issue.rule),
    sandbox: pending.sandbox,
  }).toEqual({
    inside: 4,
    issues: {
      fit: [expect.objectContaining({ placements: [copyFar?.key] })],
      trackOffTable: [
        expect.objectContaining({ placements: [copyFar?.key], entirelyOffTables: true }),
      ],
      trackOpenEnd: Array.from({ length: 8 }, () => expect.anything()),
    },
    sandbox: 1,
  });

  importer.release();
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0));
  expect(observed()).toEqual({
    listed: [plateWest, copyNear, plateMiddle, copyFar, plateEast],
    queries: recomputed.landed,
  });
  editor.undo(0);
  expect(observed()).toEqual({
    listed: [plateWest, copyNear, plateMiddle, copyFar],
    queries: recomputed.undone,
  });
  editor.undo(0);
  expect(observed()).toEqual({
    listed: [plateWest, copyNear, plateMiddle],
    queries: recomputed.undoneTwice,
  });
  editor.redo(0);
  expect(observed()).toEqual({
    listed: [plateWest, copyNear, plateMiddle, copyFar],
    queries: recomputed.undone,
  });
}, 120_000);

it("resolves clicks queued while the held item's tables load, over an import whose studs are being checked, exactly as clicks made once they have loaded, refusal included", async () => {
  const outcome = async (queued: boolean) => {
    const gate = heldPartConnectivity("44336p01");
    const { editor, backend } = await checkingImport(gate);
    const item = await importChecking(editor);
    await placer(editor, backend)(item, 0, 0);
    let atClick: EditorSnapshot["queuedPlacement"] = null;
    if (queued) {
      placerNow(editor, backend)(ROAD_PLATE, 0, 0);
      atClick = editor.snapshot().queuedPlacement;
      gate.open();
      await settledChoice(editor);
    } else {
      gate.open();
      await placer(editor, backend)(ROAD_PLATE, 0, 0);
    }
    await placer(editor, backend)(BASEPLATE, OPEN_TABLE_X, 0);
    const { placements, refusedClicks, lastRefusal, studChecks, queuedPlacement } =
      editor.snapshot();
    return {
      atClick,
      settled: {
        placements,
        refusedClicks,
        reason: lastRefusal?.reason ?? null,
        studChecks,
        queuedPlacement,
        poses: posesOf(editor),
      },
    };
  };

  const [queued, direct] = [await outcome(true), await outcome(false)];

  expect(queued).toEqual({
    atClick: expect.objectContaining({ item: ROAD_PLATE }),
    settled: direct.settled,
  });
  expect(queued.settled).toMatchObject({
    placements: 2,
    refusedClicks: 1,
    studChecks: 1,
    queuedPlacement: null,
  });
  expect(queued.settled.poses).toContain(`${BASEPLATE} ${OPEN_TABLE_X},0 y0`);
}, 120_000);

it("keeps the stud mates of a module loaded after an import that brought no record for the parts they share", async () => {
  const { editor, backend, importer, catalog, frame } = await checkingImport(
    new BundleDirectoryFetcher(),
    PLAIN_MODULE_MODEL,
    [PLAIN_MODULE_MODEL, PLACEABLE_SET],
  );
  await importChecking(editor);
  await loadCatalogItem(catalog, PLAIN_MODULE);
  await loadCatalogItem(catalog, SET);
  await placer(editor, backend)(PLAIN_MODULE, 2_000, 320);
  await chosen(editor, SET);
  backend.aim(2_000, 320);
  editor.pointerMove(0, 0);
  const hover = hoverOutcome((await settledHover(editor, frame))?.placement);
  importer.release();

  expect(hover).toMatchObject({ accepted: true, restsOn: [PLAIN_MODULE] });
  expect(hover.mates).toBeGreaterThan(0);
}, 120_000);

function hoverOutcome(placement: PlacementHover | null | undefined) {
  return {
    pose: placement?.pose,
    accepted: placement?.accepted,
    magnetised: placement?.magnetised,
    magnet: placement?.magnet,
    restsOn: [...new Set(placement?.restsOn.map((model) => model.item))],
    mates: placement?.mates.length,
  };
}

async function setTwoStudsIntoPendingImport() {
  const started = await checkingImport(
    new BundleDirectoryFetcher(),
    PLAIN_MODULE_MODEL,
    [PLACEABLE_SET],
    true,
  );
  const { editor, backend } = started;
  const item = await importChecking(editor);
  const place = placer(editor, backend);
  await place(item, 320, 320);
  await place(item, 960, 320);
  await place(SET, 320, 320);
  const wide = editor.snapshot().catalog.find((entry) => entry.id === SET)?.studsWide ?? 0;
  await chosen(editor, SET);
  backend.aim(320 + wide * 20 - 2 * STUD_LDU, 320);
  return { ...started, item };
}

it("decides assist over an import whose studs are being checked from its connectors alone: it offers no stud meanwhile, and the hover that magnetises a held set onto it is the same before and after its studs land", async () => {
  const { editor, importer, importedPlaceable, frame, item } = await setTwoStudsIntoPendingImport();
  const hover = async () => {
    editor.pointerMove(0, 0);
    return hoverOutcome((await settledHover(editor, frame))?.placement);
  };
  const offersStuds = () => importedPlaceable()?.studLattice.onLattice.includes(1) ?? null;
  const pending = { studChecks: editor.snapshot().studChecks, offersStuds: offersStuds() };
  const pendingHover = await hover();

  importer.release();
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0));
  const republished = hoverOutcome((await settledHover(editor, frame))?.placement);
  const moved = await hover();

  expect(pending).toEqual({ studChecks: 1, offersStuds: false });
  expect(offersStuds()).toBe(true);
  expect(pendingHover).toMatchObject({ accepted: true, magnetised: true, restsOn: [item] });
  expect({ republished, moved }).toEqual({
    republished: pendingHover,
    moved: pendingHover,
  });
}, 120_000);

it("keeps a click queued while the held item's tables load through another import's studs landing, then places it", async () => {
  const gate = heldPartConnectivity("3811");
  const { editor, backend, importer } = await checkingImport(gate);
  const item = await importChecking(editor);
  await placer(editor, backend)(item, 0, 0);

  placerNow(editor, backend)(BASEPLATE, 2_560, 0);
  importer.release();
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0));
  const afterLanding = editor.snapshot().queuedPlacement;
  gate.open();
  await settledChoice(editor);

  expect({ afterLanding, placed: posesOf(editor) }).toEqual({
    afterLanding: { item: BASEPLATE, x: 2_560, z: 0, rot: 0 },
    placed: expect.arrayContaining([`${BASEPLATE} 2560,0 y0`]),
  });
  expect(editor.snapshot().placements).toBe(2);
}, 120_000);

class BakedRecordImporter implements IModelImporter {
  async warmCompiler(): Promise<void> {}

  constructor(private readonly record: ModelRecord) {}

  private imported(fileName: string): ImportResult {
    const { model, parts } = this.record;
    return {
      report: importReport(fileName, model.instanceCount, null),
      partIds: parts.map((part) => part.id),
      instanceCount: model.instanceCount,
      partIndex: Uint32Array.from(model.partIndex),
      instanceReference: new Uint32Array(model.instanceCount),
      ldrawColor: model.ldrawColor,
      matrices: model.matrices,
      partTransforms: model.partTransforms,
      submodels: model.submodels,
      compiled: [],
      connectors: [],
      track: { parts: [], pieces: [], placed: [] },
      bake: {
        lattice: model.lattice,
        latticeIssue: null,
        seatRefusals: [],
        studCover: model.studCover,
        cells: model.cells,
        vehicles: model.vehicles,
        vehicleIssue: null,
        glyph: null,
        glyphIssue: null,
      },
    };
  }

  async importText(fileName: string): Promise<ImportResult> {
    return this.imported(fileName);
  }

  async importStudio(fileName: string): Promise<ImportResult> {
    return this.imported(fileName);
  }

  studioSource(fileName: string): Promise<StudioSource> {
    return Promise.reject(new Error(`${fileName}: this test reads no Studio source`));
  }

  async rollingDiagnostics(): Promise<RollingDiagnosticsRows> {
    return {};
  }

  layoutParts(fileName: string): Promise<ReadonlyArray<LayoutPart>> {
    return Promise.reject(new Error(`${fileName}: this test imports no layouts`));
  }
}

it("draws nothing in place of a part whose mesh fails to load and names it, and counts a part an import brings with its mesh as loaded", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const baseplatePart = BASEPLATE.split("@")[0] ?? "";
  const baseplateMesh = (await partMeshPaths("standard")).get(baseplatePart);
  const userModel = "brick-2x4";
  const record = await fixtureBundleLoader().loadModelRecord("standard", userModel);
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
  container
    .rebind(ASSET_FETCHER)
    .toConstantValue(
      new InFlightFetcher(new BundleDirectoryFetcher(), (path) => path === baseplateMesh),
    );
  const realLoader = container.get(PART_BUNDLE_LOADER);
  container.rebind(PART_BUNDLE_LOADER).toConstantValue(new ModelSubsetLoader(realLoader, []));
  const backend = new HeadlessBackend();
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  container.rebind(WORLD_REPOSITORY).toConstantValue(new MemoryRepository());
  container.rebind(MODEL_IMPORTER).toConstantValue(new BakedRecordImporter(record));
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  const imported = await editor.importModelFile({
    name: `${userModel}.ldr`,
    bytes: new TextEncoder().encode(`0 ${userModel}\n`),
  });
  const brick = editor.snapshot().modelImport?.item;
  if (!imported || !brick) throw new Error(`${userModel} was not imported`);
  const place = placer(editor, backend);

  expect((await place(BASEPLATE, 0, 0)).placements).toBe(1);
  expect((await place(brick, 1600, 1600)).placements).toBe(2);
  await vi.waitFor(() => expect(meshesSettled(editor.snapshot().meshes)).toBe(true));

  const { detailedPartMeshes, undrawnParts } = editor.snapshot().meshes;
  expect({
    detailedPartMeshes,
    undrawnParts,
    baseplateTriangles: backend.trianglesOf(baseplatePart),
    brickDrawn: record.parts.map((part) => backend.trianglesOf(part.id) > 0),
  }).toEqual({
    detailedPartMeshes: {
      wanted: 1 + record.parts.length,
      loaded: record.parts.length,
      failed: 1,
      absent: 0,
    },
    undrawnParts: [{ part: baseplatePart, reason: "failed" }],
    baseplateTriangles: 0,
    brickDrawn: record.parts.map(() => true),
  });
}, 120_000);

it("shows only the world that is open: no studs or far models after New World, the placed ones again on reopening", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  const realLoader = container.get(PART_BUNDLE_LOADER);
  container
    .rebind(PART_BUNDLE_LOADER)
    .toConstantValue(new ModelSubsetLoader(realLoader, [PLACEABLE_SET]));
  const backend = new HeadlessBackend();
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const repository = new MemoryRepository();
  container.rebind(WORLD_REPOSITORY).toConstantValue(repository);
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  expect((await farTierSettled(editor)).farTier).toBe("ready");
  const set = `omr:${PLACEABLE_SET}`;
  await loadCatalogItem(container.get(PLACEABLE_CATALOG), set);
  const shown = () => ({
    studs: editor.snapshot().studs,
    farModels: [...backend.farModels.values()],
  });

  const place = placer(editor, backend);
  await place(BASEPLATE, 0, 0);
  await place(set, 1280, 0);
  await vi.waitFor(() => expect(backend.farModels.size).toBe(1));
  const placed = shown();
  await vi.waitFor(() => expect(repository.storedPlacements()).toBe(2));
  const first = editor.snapshot().world?.id;
  if (!first) throw new Error("no current world");
  expect(await editor.newWorld("Second")).toBe(true);
  const fresh = shown();
  expect(await editor.openWorld(first)).toBe(true);

  expect(placed.studs?.drawn).toBeGreaterThan(0);
  expect({ fresh, reopened: shown() }).toEqual({
    fresh: { studs: { drawn: 0, culledInsideModels: 0, culledUnderFootprints: 0 }, farModels: [] },
    reopened: placed,
  });
}, 120_000);

const SET = `omr:${PLACEABLE_SET}`;
const PLAIN_MODULE = `omr:${PLAIN_MODULE_MODEL}`;
const OVERLAP = "overlaps";

function latticeKeys(poses: CandidatePoses, x: number, z: number): Set<string> {
  const found = new Set<string>();
  for (let q = 0; q < poses.count; q++) {
    const px = poses.x[q] ?? 0;
    const pz = poses.z[q] ?? 0;
    if ((px - x) % 20 !== 0 || (pz - z) % 20 !== 0) continue;
    found.add(`${px},${pz},${poses.yPlates[q]},${poses.rot[q]}`);
  }
  return found;
}

function posesOf(editor: IEditor) {
  const { refs, placements } = editor.dump();
  return placements.refId
    .map((ref, i) => `${refs[ref]} ${placements.x[i]},${placements.z[i]} y${placements.yPlates[i]}`)
    .toSorted();
}

const OVERLAP_REFUSED = {
  outcome: {
    placements: 1,
    refusedClicks: 1,
    reason: expect.stringContaining(`${OVERLAP} 3811 Baseplate 32 x 32`),
  },
  ghostRefusal: expect.stringContaining(OVERLAP),
  ghostTone: "refused",
  hint: {
    tone: "warn",
    detail: expect.stringContaining("overlaps 3811 Baseplate 32 x 32"),
  },
};
const LIFTS_THE_3811 = {
  outcome: { placements: 1, refusedClicks: 0, reason: null },
  ghostRefusal: null,
  ghostTone: "fits",
  hint: { tone: "place", detail: "Magnetic · 0° · Click replaces 1 plate" },
};
const PLACED_BESIDE = {
  outcome: { placements: 2, refusedClicks: 0, reason: null },
  ghostRefusal: null,
  ghostTone: "fits",
  hint: { tone: "place", detail: "Magnetic · 0°" },
};
const SEATED_ON_STUDS = {
  ...PLACED_BESIDE,
  ghostTone: "mates",
  hint: {
    tone: "place",
    detail: expect.stringMatching(/^Magnetic · 0° · \d+ studs(?: of [^·]+)? hold it/u),
  },
};

it.each([
  {
    name: "a second 3811 five studs over the first",
    held: BASEPLATE,
    at: [100, 0],
    expected: OVERLAP_REFUSED,
  },
  {
    name: "a road plate across a 3811",
    held: "ldraw:44336p04@72",
    at: [320, 0],
    expected: OVERLAP_REFUSED,
  },
  {
    name: "a custom terrain module over a 3811",
    held: PLAIN_MODULE,
    at: [320, 320],
    expected: LIFTS_THE_3811,
  },
  { name: "a 3811 flush beside the first", held: BASEPLATE, at: [640, 0], expected: PLACED_BESIDE },
  { name: "a set on the 3811", held: SET, at: [0, 0], expected: SEATED_ON_STUDS },
] as const)(
  "with a bare 3811 placed, $name is refused where it would overlap the 3811, naming the part it hits, unless it takes the 3811's place, rising above its own plates or covering all of the 3811 with its underside, and so lifts it, and the ghost and tool hint say which before the click",
  async ({ held, at, expected }) => {
    const { editor, backend, catalog, frame } = await startEditor([
      PLAIN_MODULE_MODEL,
      PLACEABLE_SET,
    ]);
    await loadCatalogItem(catalog, PLAIN_MODULE);
    await loadCatalogItem(catalog, SET);
    const place = placer(editor, backend);
    await place(BASEPLATE, 0, 0);
    await chosen(editor, held);
    backend.aim(at[0], at[1]);
    editor.pointerMove(0, 0);
    const ghostRefusal = (await settledHover(editor, frame))?.refusal ?? null;
    const ghostTone = backend.verdict?.tone ?? null;
    const { tone, detail } = toolHints(editor.snapshot());
    const outcome = await place(held, at[0], at[1]);

    expect({ outcome, ghostRefusal, ghostTone, hint: { tone, detail } }).toEqual(expected);
  },
  120_000,
);

it("says what mates when a set is held over a user's own baseplate file, which isn't a palette item", async () => {
  const { editor, backend, catalog } = await startEditor(
    ["baseplate-row", PLACEABLE_SET],
    new BundleDirectoryFetcher(),
    ["baseplate-row"],
  );
  const row = "omr:baseplate-row";
  await loadCatalogItem(catalog, row);
  await loadCatalogItem(catalog, SET);
  const place = placer(editor, backend);
  await place(row, 0, 0);
  await chosen(editor, SET);
  backend.aim(0, -320);
  editor.pointerMove(0, 0);
  const { tone, detail } = toolHints(editor.snapshot());

  expect({ ghost: backend.verdict?.tone, hint: { tone, detail } }).toEqual({
    ghost: "mates",
    hint: {
      tone: "place",
      detail: expect.stringMatching(
        /^Magnetic · 0° · (?:Snapped [^·]+ · )?\d+ studs(?: of [^·]+)? hold it/u,
      ),
    },
  });
}, 120_000);

it("A switches to precise placement and back, the hold override flips the mode while it is set, and the ghost and tool hint follow the effective mode", async () => {
  const { editor, backend, container } = await startEditor([]);
  const camera = container.get(EDITOR_CAMERA);
  await chosen(editor, BASEPLATE);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  const shown = () => ({
    hover: editor.snapshot().hover?.placement?.mode ?? null,
    outlined: backend.verdict?.precise ?? null,
    hint: toolHints(editor.snapshot()).detail?.split(" · ")[0] ?? null,
  });
  const start = shown();
  runEditorAction(editor, camera, "toggle-placement-mode", 0);
  const precise = shown();
  editor.setPlacementModeOverride(true);
  const held = shown();
  editor.setPlacementModeOverride(false);
  const released = shown();
  runEditorAction(editor, camera, "toggle-placement-mode", 0);

  expect({ start, precise, held, released, back: shown() }).toEqual({
    start: { hover: "assist", outlined: false, hint: "Magnetic" },
    precise: { hover: "precise", outlined: true, hint: "Precise" },
    held: { hover: "assist", outlined: false, hint: "Magnetic" },
    released: { hover: "precise", outlined: true, hint: "Precise" },
    back: { hover: "assist", outlined: false, hint: "Magnetic" },
  });
}, 120_000);

it("settles the ghost to neutral after a click's drop until the pointer leaves the cell, a click there is refused or the mode changes, never after a redo, while the hover keeps the solver's verdict", async () => {
  const { editor, backend, frame } = await startEditor([]);
  const place = placer(editor, backend);
  await place(BASEPLATE, 0, 0);
  const shown = () => ({
    accepted: editor.snapshot().hover?.placement?.accepted ?? null,
    ghost: backend.verdict?.tone ?? null,
    hint: toolHints(editor.snapshot()).tone,
  });
  const dropped = shown();
  const droppedSaid = toolHints(editor.snapshot()).speech?.verdict;
  backend.aim(5, 5);
  editor.pointerMove(0, 0);
  const sameCell = shown();
  editor.click(0, 0, 0);
  const clickedAgain = shown();
  backend.aim(100, 0);
  editor.pointerMove(0, 0);
  await settledHover(editor, frame);
  const moved = shown();
  editor.undo(0);
  await settledHover(editor, frame);
  const undone = shown();
  editor.redo(0);
  await settledHover(editor, frame);
  const redone = shown();
  await place(BASEPLATE, 640, 0);
  const droppedBeside = shown();
  editor.setPlacementModeOverride(true);
  const heldPrecise = shown();

  expect({
    dropped,
    droppedSaid,
    sameCell,
    clickedAgain,
    moved,
    undone,
    redone,
    droppedBeside,
    heldPrecise,
  }).toEqual({
    dropped: { accepted: false, ghost: null, hint: "place" },
    droppedSaid: expect.stringMatching(/^Placed .*3811/u),
    sameCell: { accepted: false, ghost: null, hint: "place" },
    clickedAgain: { accepted: false, ghost: "refused", hint: "warn" },
    moved: { accepted: false, ghost: "refused", hint: "warn" },
    undone: { accepted: true, ghost: "fits", hint: "place" },
    redone: { accepted: false, ghost: "refused", hint: "warn" },
    droppedBeside: { accepted: false, ghost: null, hint: "place" },
    heldPrecise: { accepted: false, ghost: "refused", hint: "warn" },
  });
}, 120_000);

it("claims nothing while an assist search is unsettled, though precise's provisional verdict is a refusal, and states the settled verdict", async () => {
  const sliced = await setTwoStudsIntoSet();
  const clock = slowClock();
  const shown = () => {
    const { tone, detail, busy, waiting, speech } = toolHints(sliced.editor.snapshot());
    return {
      settled: sliced.editor.snapshot().hover?.placement?.settled,
      ghost: sliced.backend.verdict,
      hint: { tone, detail, busy, waiting, verdict: speech?.verdict },
    };
  };
  try {
    sliced.editor.pointerMove(0, 0);
    const searching = shown();
    await framesToSettle(sliced.editor, sliced.frame);
    const settled = shown();

    expect({ searching, settled }).toEqual({
      searching: {
        settled: false,
        ghost: { tone: null, hit: null, precise: false },
        hint: {
          tone: "place",
          detail: "Magnetic · 0°",
          busy: true,
          waiting: "Finding a fit…",
          verdict: null,
        },
      },
      settled: {
        settled: true,
        ghost: { tone: "mates", hit: null, precise: false },
        hint: {
          tone: "place",
          detail: expect.stringMatching(/^Magnetic · 0° · Snapped 1 stud /u),
          busy: false,
          waiting: null,
          verdict: expect.stringMatching(/^Magnetic, 0°\. Snapped 1 stud /u),
        },
      },
    });
  } finally {
    clock.mockRestore();
  }
}, 240_000);

async function heldOverA3811(model: string, userModels: ReadonlyArray<string>) {
  const { editor, backend, catalog } = await startEditor(
    [model],
    new BundleDirectoryFetcher(),
    userModels,
  );
  const held = `omr:${model}`;
  await loadCatalogItem(catalog, held);
  const place = placer(editor, backend);
  await place(BASEPLATE, 0, 0);
  return { editor, held, place };
}

it.each([
  {
    name: "a user's model of a 3811 beside a road baseplate, plates with nothing on them, whose first plate's underside covers the 3811,",
    model: "baseplate-row",
    userModels: ["baseplate-row"],
    besideX: 640,
  },
  {
    name: "a set built on its own baseplates, 10185-1",
    model: "10185-1",
    userModels: [],
    besideX: 640,
  },
  {
    name: "10190-1, its one-stud overhang and tilted hinge reaching over the 3811 from beside it,",
    model: "10190-1",
    userModels: [],
    besideX: -640,
  },
] as const)(
  "$name lies in the baseplate layer: across a bare 3811 it lifts the 3811 in one undo step, and it is taken flush beside it",
  async ({ model, userModels, besideX }) => {
    const { editor, held, place } = await heldOverA3811(model, userModels);
    const across = await place(held, 0, 0);
    const acrossPoses = posesOf(editor);
    editor.undo(0);
    const undone = posesOf(editor);
    const beside = await place(held, besideX, 0);

    expect({
      across,
      acrossPoses,
      undone,
      placements: beside.placements,
      poses: posesOf(editor),
    }).toEqual({
      across: LIFTS_THE_3811.outcome,
      acrossPoses: [`${held} 0,0 y0`],
      undone: [`${BASEPLATE} 0,0 y0`],
      placements: 2,
      poses: [`${BASEPLATE} 0,0 y0`, `${held} ${besideX},0 y0`],
    });
  },
  120_000,
);

const PLATE_EDGE_TRACK_Z = 240;
const INNER_TRACK_Z = 200;

it.each([
  {
    what: "the plate's edge studs it would mate are clear of the track, so it settles on them",
    trackZ: INNER_TRACK_Z,
    shown: [
      [0, 320, 0, true, null],
      [0, 320, 0, true, null],
      [40, 320, 0, true, null],
    ],
  },
  {
    what: "the track runs along the plate's edge, so it stays where it's held on the bare table",
    trackZ: PLATE_EDGE_TRACK_Z,
    shown: [
      [0, 340, 0, true, null],
      [0, 360, 0, true, null],
      [40, 340, 0, true, null],
    ],
  },
])(
  "a brick held on the bare table beside a baseplate with track on it is never pulled onto a pose the track refuses: $what",
  async ({ trackZ, shown }) => {
    const { editor, backend, catalog, frame } = await startEditor(
      [USER_BRICK],
      new BundleDirectoryFetcher(),
      [USER_BRICK],
    );
    await loadCatalogItem(catalog, HELD_BRICK);
    await placer(editor, backend)(BASEPLATE, 0, 0);
    editor.chooseItem(TRACK_ITEM_ID);
    dragTrack(editor, backend, [-320, trackZ], [320, trackZ]);
    const hovers = [];
    for (const [x, z] of [
      [0, 340],
      [0, 360],
      [40, 345],
    ] as const) {
      await chosen(editor, HELD_BRICK);
      backend.aim(x, z);
      editor.pointerMove(0, 0);
      const hover = await settledHover(editor, frame);
      const pose = hover?.placement?.pose;
      hovers.push([pose?.x, pose?.z, pose?.yPlates, hover?.placement?.accepted, hover?.refusal]);
    }

    expect(hovers).toEqual(shown);
  },
  120_000,
);

it("a pasted group of two bricks held on the bare table beside a baseplate whose track runs along its edge stays where it's held, never pulled onto a pose the track refuses", async () => {
  const { editor, backend, catalog, frame } = await startEditor(
    [USER_BRICK],
    new BundleDirectoryFetcher(),
    [USER_BRICK],
  );
  await loadCatalogItem(catalog, HELD_BRICK);
  const place = placer(editor, backend);
  await place(BASEPLATE, 0, 0);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-320, PLATE_EDGE_TRACK_Z], [320, PLATE_EDGE_TRACK_Z]);
  await place(HELD_BRICK, 2000, 0);
  await place(HELD_BRICK, 2080, 0);
  boxSelect(editor, backend, [1900, -100], [2200, 100]);
  editor.copySelection();
  editor.pasteClipboard();
  const held = [];
  for (const [x, z] of [
    [0, 340],
    [0, 360],
    [40, 345],
  ] as const) {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    const gesture = await settledGesture(editor, frame);
    held.push(
      gesture?.kind === "paste" ? verdictOf(gesture.placement, gesture.refusal) : gesture?.kind,
    );
  }

  expect(held).toEqual([
    { pose: [-40, 340, 0], accepted: true, magnetised: false, refusal: null },
    { pose: [-40, 360, 0], accepted: true, magnetised: false, refusal: null },
    { pose: [0, 340, 0], accepted: true, magnetised: false, refusal: null },
  ]);
}, 120_000);

const MY_MODULE_FILE = "my-module.ldr";

function myModuleOnItsOwnBaseplate(): Uint8Array {
  return new TextEncoder().encode(
    [
      "0 My module on its own baseplate",
      `0 Name: ${MY_MODULE_FILE}`,
      "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
      "1 15 -40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 15 40 -24 60 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 40 -48 60 1 0 0 0 1 0 0 0 1 3001.dat",
      "",
    ].join("\n"),
  );
}

const TABLE_QUARTERS = [
  [-320, -320],
  [320, -320],
  [-320, 320],
  [320, 320],
] as const;

const PLATE_HIT = `${OVERLAP} 3811 Baseplate 32 x 32, Green at stud -16, -16`;

async function myModuleOverFourPlates() {
  const started = await startEditor(
    [USER_BRICK],
    new BundleDirectoryFetcher(),
    [USER_BRICK],
    (bound) =>
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER))),
  );
  const { editor, backend, catalog, frame } = started;
  const module = await importUserFile(editor, MY_MODULE_FILE, myModuleOnItsOwnBaseplate());
  await loadCatalogItem(catalog, HELD_BRICK);
  const place = placer(editor, backend);
  for (const [x, z] of TABLE_QUARTERS) await place(BASEPLATE, x, z);
  const hintAtCentre = async () => {
    await chosen(editor, module);
    backend.aim(0, 0);
    editor.pointerMove(0, 0);
    await settledHover(editor, frame);
    return toolHints(editor.snapshot()).detail;
  };
  return { ...started, module, place, hintAtCentre };
}

type ModuleTable = Awaited<ReturnType<typeof myModuleOverFourPlates>>;

it("my own module on its own baseplate replaces the 4 plates it would sit in alike when placed from the library, pasted or dragged there: one pose, the same plates, one undo step each, and undoing the drag leaves only my module selected", async () => {
  const { editor, backend, frame, module, place } = await myModuleOverFourPlates();
  await place(module, MODULE_AWAY_X, 0);
  const table = posesOf(editor);
  const landed = [`${module} 0,0 y0`, `${module} ${MODULE_AWAY_X},0 y0`].toSorted();
  const outcome = (offered: PlacementHover | null | undefined) => {
    const result = {
      offered: offered ? { pose: offered.pose, lifts: offered.lifts.length } : null,
      poses: posesOf(editor),
      undoDepth: editor.snapshot().history.undoDepth,
    };
    editor.undo(0);
    return { ...result, undone: posesOf(editor) };
  };
  const heldAt = async (x: number, z: number) => {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    editor.selectDragMove(0, 0);
    const gesture = await settledGesture(editor, frame);
    return gesture?.kind === "move" || gesture?.kind === "paste" ? gesture.placement : null;
  };
  const depth = editor.snapshot().history.undoDepth;

  await chosen(editor, module);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  const pickOffer = (await settledHover(editor, frame))?.placement;
  editor.click(0, 0, 0);
  const picked = outcome(pickOffer);
  selectAt(editor, backend, MODULE_AWAY_X, 0);
  editor.copySelection();
  editor.pasteClipboard();
  const pasteOffer = await heldAt(0, 0);
  editor.click(0, 0, 0);
  const pasted = outcome(pasteOffer);
  selectAt(editor, backend, MODULE_AWAY_X, 0);
  backend.aim(MODULE_AWAY_X, 0);
  editor.selectDragStart(0, 0, false);
  const dragOffer = await heldAt(0, 0);
  editor.selectDragEnd(0, 0, 0);
  const dragged = outcome(dragOffer);
  const selectedAfterUndo = editor.snapshot().selection?.members.map((member) => member.item);

  const replaced = {
    offered: { pose: { x: 0, z: 0, yPlates: 0, rot: 0 }, lifts: 4 },
    poses: landed,
    undoDepth: depth + 1,
    undone: table,
  };
  expect({ picked, pasted }).toEqual({ picked: replaced, pasted: replaced });
  expect(dragged).toEqual({ ...replaced, poses: [`${module} 0,0 y0`] });
  expect(selectedAfterUndo).toEqual([module]);
}, 120_000);

function constructionsDuring(run: () => void): Readonly<Record<"Set" | "Map", number>> {
  const counts = { Set: 0, Map: 0 };
  const originals = { Set, Map };
  for (const name of ["Set", "Map"] as const) {
    const counting = new Proxy(originals[name], {
      construct(target, args, newTarget) {
        counts[name]++;
        return Reflect.construct(target, args, newTarget);
      },
    });
    Object.defineProperty(globalThis, name, {
      value: counting,
      writable: true,
      configurable: true,
    });
  }
  try {
    run();
  } finally {
    for (const name of ["Set", "Map"] as const) {
      Object.defineProperty(globalThis, name, {
        value: originals[name],
        writable: true,
        configurable: true,
      });
    }
  }
  return counts;
}

it("dragging my own module across a field of plates, every move lifting the plates under it, builds no Set or Map once the drag is under way", async () => {
  const { editor, backend, frame, module, place } = await myModuleOverFourPlates();
  await place(module, MODULE_AWAY_X, 0);
  selectAt(editor, backend, MODULE_AWAY_X, 0);
  backend.aim(MODULE_AWAY_X, 0);
  editor.selectDragStart(0, 0, false);
  const studsAcross = [0, 1, 2, 3, 2, 1];
  const move = (step: number) => {
    backend.aim((studsAcross[step % studsAcross.length] ?? 0) * STUD_LDU, (step % 3) * STUD_LDU);
    editor.selectDragMove(0, 0);
  };
  for (let step = 0; step < WARM_DRAG_MOVES; step++) {
    move(step);
    await frame();
  }
  const built = constructionsDuring(() => {
    for (let step = 0; step < COUNTED_DRAG_MOVES; step++) move(WARM_DRAG_MOVES + step);
  });
  const gesture = editor.snapshot().gesture;
  editor.cancelGesture();

  expect({
    built,
    lifts: gesture?.kind === "move" ? gesture.placement?.lifts.length : null,
  }).toEqual({ built: { Set: 0, Map: 0 }, lifts: 4 });
}, 120_000);

it("a drag of my own module across a field of plates, its plates lifted, publishes nothing new on moves that keep it on the same stud", async () => {
  const { editor, backend, frame, module, place } = await myModuleOverFourPlates();
  await place(module, MODULE_AWAY_X, 0);
  selectAt(editor, backend, MODULE_AWAY_X, 0);
  backend.aim(MODULE_AWAY_X, 0);
  editor.selectDragStart(0, 0, false);
  backend.aim(0, 0);
  editor.selectDragMove(0, 0);
  await settledGesture(editor, frame);
  const shown = editor.snapshot();
  for (const [x, z] of SAME_STUD_JITTER_LDU) {
    backend.aim(x, z);
    editor.selectDragMove(0, 0);
  }
  const kept = editor.snapshot();
  const gesture = kept.gesture;
  const held = gesture?.kind === "move" ? gesture.placement : null;
  editor.cancelGesture();

  expect({
    sameSnapshot: kept === shown,
    pose: held?.pose,
    lifts: held?.lifts.length,
  }).toEqual({ sameSnapshot: true, pose: { x: 0, z: 0, yPlates: 0, rot: 0 }, lifts: 4 });
}, 120_000);

const SAME_STUD_JITTER_LDU: ReadonlyArray<readonly [number, number]> = [
  [3, 6],
  [6, 3],
  [3, 0],
  [0, -3],
  [-3, -6],
  [-6, -3],
  [-3, 0],
  [0, 3],
];

const WARM_DRAG_MOVES = 30;
const COUNTED_DRAG_MOVES = 30;

const MODULE_AWAY_X = 2560;

it("my own module on its own baseplate, an .ldr of official parts, lifts the 4 bare plates it would sit in as one undo step, and a plate held over it is refused", async () => {
  const { editor, module, place, hintAtCentre } = await myModuleOverFourPlates();
  const table = posesOf(editor);
  const offered = await hintAtCentre();
  const lifted = await place(module, 0, 0);
  const settled = editor.snapshot().ghostSettled;
  const placed = posesOf(editor);
  const plateOverIt = await place(BASEPLATE, 0, 0);
  editor.undo(0);

  expect({ offered, lifted, settled, placed, plateOverIt, undone: posesOf(editor) }).toEqual({
    offered: "Magnetic · 0° · Click replaces 4 plates",
    lifted: { placements: 1, refusedClicks: 0, reason: null },
    settled: true,
    placed: [`${module} 0,0 y0`],
    plateOverIt: {
      placements: 1,
      refusedClicks: 1,
      reason: expect.stringContaining(`${OVERLAP} Baseplate 16 x 16 in ${MY_MODULE_FILE}`),
    },
    undone: table,
  });
}, 120_000);

it("a hotbar switch from my own module to a baseplate, with the pointer resting over a field of plates, shows the baseplate's verdict there as a pointer move would, switching back shows the module's again, and a model still loading shows none of the last one's", async () => {
  const { editor, frame, module, hintAtCentre } = await myModuleOverFourPlates();
  const verdictHere = async () => {
    const hover = await settledHover(editor, frame);
    return {
      hint: toolHints(editor.snapshot()).detail,
      accepted: hover?.placement?.accepted ?? null,
      refusal: hover?.refusal ?? null,
    };
  };
  const moduleHint = await hintAtCentre();
  editor.chooseItem(GREY_ROAD);
  const loading = {
    pending: editor.snapshot().pendingItem,
    placement: editor.snapshot().hover?.placement ?? null,
  };
  await settledChoice(editor);
  await chosen(editor, BASEPLATE);
  const switched = await verdictHere();
  editor.pointerMove(0, 0);
  const moved = await verdictHere();
  await chosen(editor, module);
  const back = await verdictHere();

  expect({ loading, switched, back: back.hint }).toEqual({
    loading: { pending: GREY_ROAD, placement: null },
    switched: moved,
    back: moduleHint,
  });
  expect(moved).toMatchObject({ accepted: false, refusal: expect.stringContaining(PLATE_HIT) });
}, 120_000);

const PLATE_REFUSAL = `${MY_MODULE_FILE} ${PLATE_HIT}`;

it.each([
  {
    what: "a brick stands only on one of them, outside its own footprint",
    stand: async ({ place }: ModuleTable) => {
      await place(HELD_BRICK, 480, 320);
    },
    refusal: `${PLATE_REFUSAL} · lift strands Brick 2 x 4 in brick-2x4`,
  },
  {
    what: "a 9V straight the module wouldn't seat once the plate is lifted stands on one of them",
    stand: async ({ editor, backend }: ModuleTable) => {
      editor.chooseItem(TRACK_ITEM_ID);
      dragTrack(editor, backend, [320, 480], [640, 480]);
    },
    refusal: `${PLATE_REFUSAL} · lift strands Train Track 9V Straight #1`,
  },
  {
    what: "a brick stands on one of them where the module's own bricks would go",
    stand: async ({ place }: ModuleTable) => {
      await place(HELD_BRICK, 40, -60);
    },
    refusal: PLATE_REFUSAL,
  },
])(
  "my own module isn't offered the plates under it while $what, and is refused naming the plate it hits and any part a lift would strand",
  async ({ stand, refusal }) => {
    const table = await myModuleOverFourPlates();
    await stand(table);
    const { editor, module, place, hintAtCentre } = table;
    const before = { ...layoutState(editor), undoDepth: editor.snapshot().history.undoDepth };
    const hint = await hintAtCentre();
    const refused = await place(module, 0, 0);

    expect({
      hint,
      refusal: refused.reason,
      after: { ...layoutState(editor), undoDepth: editor.snapshot().history.undoDepth },
    }).toEqual({ hint: `Magnetic · 0° · ${refusal}`, refusal, after: before });
  },
  120_000,
);

it("my own module dragged onto the plates while a brick stands only on one of them, outside the module's footprint, is refused naming the brick the lift would strand, as placing it there is", async () => {
  const { editor, backend, frame, module, place } = await myModuleOverFourPlates();
  await place(HELD_BRICK, 480, 320);
  await place(module, MODULE_AWAY_X, 0);
  const before = layoutState(editor);
  selectAt(editor, backend, MODULE_AWAY_X, 0);
  backend.aim(MODULE_AWAY_X, 0);
  editor.selectDragStart(0, 0, false);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.selectDragMove(0, 0);
  const gesture = await settledGesture(editor, frame);
  const held = gesture?.kind === "move" ? gesture.refusal : null;
  editor.selectDragEnd(0, 0, 0);

  expect({
    held,
    refusal: editor.snapshot().lastRefusal?.reason,
    after: layoutState(editor),
  }).toEqual({
    held: `${PLATE_REFUSAL} · lift strands Brick 2 x 4 in brick-2x4`,
    refusal: expect.stringContaining(`${PLATE_REFUSAL} · lift strands Brick 2 x 4 in brick-2x4`),
    after: before,
  });
}, 120_000);

it.each([
  {
    what: "a brick bridging to a fifth plate, still seated on that plate's studs",
    stand: async ({ place }: ModuleTable) => {
      await place(BASEPLATE, 960, 320);
      await place(HELD_BRICK, 640, 320);
    },
    kept: [`${BASEPLATE} 960,320 y0`, `${HELD_BRICK} 640,320 y0`],
  },
  {
    what: "a brick over its own bare baseplate, seated on the module's own studs once the plate is lifted",
    stand: async ({ place }: ModuleTable) => {
      await place(HELD_BRICK, 40, 60);
    },
    kept: [`${HELD_BRICK} 40,60 y0`],
  },
])(
  "my own module lifts the 4 plates under it while $what stands on one of them, and the brick stays",
  async ({ stand, kept }) => {
    const table = await myModuleOverFourPlates();
    await stand(table);
    const { editor, module, place, hintAtCentre } = table;
    const offered = await hintAtCentre();
    const lifted = await place(module, 0, 0);

    expect({ offered, lifted, placed: posesOf(editor) }).toEqual({
      offered: "Magnetic · 0° · Click replaces 4 plates",
      lifted: { placements: kept.length + 1, refusedClicks: 0, reason: null },
      placed: [`${module} 0,0 y0`, ...kept].toSorted(),
    });
  },
  120_000,
);

const MY_FIXED_TRACK_MODULE = "my-track-module-fixed.ldr";
const MY_PLASTIC_RUN = "my-plastic-run.ldr";
const MY_MILS_STRAIGHT = "my-mils-straight.ldr";
const GENERATED_PINNED_MODULE = "mils-module-528882929.mpd";
const GENERATED_HOLED_PARTNER = "mils-partner-528882929.mpd";
const GENERATED_PARTNER_FLUSH_Z = -640;
const GENERATED_SEAM_MATE = { x: STUD_LDU, z: GENERATED_PARTNER_FLUSH_Z, yPlates: 0, rot: 0 };
const GENERATED_SEAM_MATE_JOINTS = 2;
const MY_MILS_CORNER = "my-mils-corner.ldr";
const milsRoot = new URL("../../../test-fixtures/mils/", import.meta.url);

async function milsModule(editor: IEditor, file: string): Promise<string> {
  return importUserFile(editor, file, await readFile(new URL(file, milsRoot)));
}

function startMilsEditor() {
  return startEditor([], new BundleDirectoryFetcher(), [], (bound) => {
    const loader = bound.get(PART_BUNDLE_LOADER);
    bound
      .rebind(MODEL_IMPORTER)
      .toConstantValue(new InThreadModelImporter(loader, servedConnectors(loader)));
  });
}
const CHAIN_ROW_Z = 320;
const CHAIN_PLATE_XS = [320, 960, 1600, 2240, 2880] as const;

it("my own track module chained from a laid 9V end on a row of table plates, a second copy after the first, each takes only the plate its own baseplate replaces, though the first one's end tongue reaches into the second's plate", async () => {
  const { editor, backend, frame } = await startMilsEditor();
  const module = await milsModule(editor, MY_FIXED_TRACK_MODULE);
  const place = placer(editor, backend);
  for (const x of CHAIN_PLATE_XS) await place(BASEPLATE, x, CHAIN_ROW_Z);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [0, CHAIN_ROW_Z], [1280, CHAIN_ROW_Z]);
  const offered = async (x: number) => {
    await chosen(editor, module);
    backend.aim(x, CHAIN_ROW_Z);
    editor.pointerMove(0, 0);
    const pose = (await settledHover(editor, frame))?.placement?.pose;
    return { at: [pose?.x, pose?.z], hint: toolHints(editor.snapshot()).detail };
  };

  const first = await offered(1600);
  const firstPlaced = await place(module, 1600, CHAIN_ROW_Z);
  const second = await offered(2240);
  const secondPlaced = await place(module, 2240, CHAIN_ROW_Z);

  expect({
    first,
    firstPlaced,
    second,
    secondPlaced,
    ends: editor.dump().trackEnds.map((end) => [end.xLdu, end.zLdu]),
    poses: posesOf(editor),
  }).toEqual({
    first: {
      at: [1600, CHAIN_ROW_Z],
      hint: "Magnetic · 0° · Click replaces 1 plate · track joins at 1 of 2 ends",
    },
    firstPlaced: { placements: CHAIN_PLATE_XS.length, refusedClicks: 0, reason: null },
    second: {
      at: [2240, CHAIN_ROW_Z],
      hint: expect.stringMatching(/^Magnetic · 0° · Click replaces 1 plate · 2 pin holes /u),
    },
    secondPlaced: { placements: CHAIN_PLATE_XS.length, refusedClicks: 0, reason: null },
    ends: [
      [0, CHAIN_ROW_Z],
      [2560, CHAIN_ROW_Z],
    ],
    poses: [
      `${BASEPLATE} 320,${CHAIN_ROW_Z} y0`,
      `${BASEPLATE} 960,${CHAIN_ROW_Z} y0`,
      `${BASEPLATE} 2880,${CHAIN_ROW_Z} y0`,
      `${module} 1600,${CHAIN_ROW_Z} y0`,
      `${module} 2240,${CHAIN_ROW_Z} y0`,
    ].toSorted(),
  });
}, 120_000);

it("counts my MILS straight modules joined at the seam their pins cross, and butted at the seam along their pinless side", async () => {
  const { editor, backend, container } = await startMilsEditor();
  const plans = container.get(PLAN_SERVICE);
  const straight = await milsModule(editor, MY_MILS_STRAIGHT);
  const planId = plans.createPlan({
    name: "Four tables",
    roomWidthMm: 1000,
    roomDepthMm: 1000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  for (const [row, z] of [0, 256].entries()) {
    for (const [column, x] of [0, 256].entries()) {
      plans.addTable(planId, {
        name: `Row ${row + 1} table ${column + 1}`,
        rect: { x, z, width: 256 + column * 16, depth: 256 },
        heightMm: 750,
      });
    }
  }
  const place = placer(editor, backend);
  await place(straight, 320, 320);
  await place(straight, 960, 320);
  await place(straight, 320, 960);
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });

  expect({ poses: posesOf(editor), seams: plans.seamTally(planId) }).toEqual({
    poses: [`${straight} 320,320 y0`, `${straight} 320,960 y0`, `${straight} 960,320 y0`],
    seams: { joined: 1, butted: 1 },
  });
}, 120_000);

it("my own module won't lift plates on a locked layer and is refused naming the plate, is refused on a locked active layer, and once both are unlocked lifts the plates onto the active layer as one undo step", async () => {
  const { editor, module, place, hintAtCentre, container } = await myModuleOverFourPlates();
  const layers = container.get(LAYER_SERVICE);
  const table = itemsOnLayers(editor);
  const created = layers.create("Modules", "parts");
  if (!created.ok) throw new Error("the layer wasn't created");
  const modules = created.value;
  layers.setLocked(BASE_LAYER_ID, true);
  const lockedPlatesHint = await hintAtCentre();
  const lockedPlates = await place(module, 0, 0);
  layers.setLocked(BASE_LAYER_ID, false);
  layers.setLocked(modules, true);
  const lockedActiveHint = await hintAtCentre();
  const lockedActive = await place(module, 0, 0);
  layers.setLocked(modules, false);
  const unlockedHint = await hintAtCentre();
  const lifted = (await place(module, 0, 0)).placements;
  const placed = itemsOnLayers(editor);
  editor.undo(0);

  expect({
    lockedPlatesHint,
    lockedPlates,
    lockedActiveHint,
    lockedActive,
    unlockedHint,
    lifted,
    placed,
    undone: itemsOnLayers(editor),
  }).toEqual({
    lockedPlatesHint: expect.stringContaining(PLATE_HIT),
    lockedPlates: {
      placements: 4,
      refusedClicks: 1,
      reason: expect.stringContaining(PLATE_HIT),
    },
    lockedActiveHint: expect.stringContaining(
      'Layer "Modules" is locked, so nothing can be added to it.',
    ),
    lockedActive: {
      placements: 4,
      refusedClicks: 2,
      reason: 'Layer "Modules" is locked, so nothing can be added to it.',
    },
    unlockedHint: "Magnetic · 0° · Click replaces 4 plates",
    lifted: 1,
    placed: [`${module} on ${modules}`],
    undone: table,
  });
}, 120_000);

const GREEN_GROCER = "omr:10185-1";
const FILLED_TABLE = [-640, 0, 640].flatMap((x) => [-640, 0, 640].map((z) => [x, z] as const));

it.each([
  {
    name: "10185 Green Grocer, on its own baseplate,",
    hold: async (_editor: IEditor, catalog: IPlaceableCatalog) => {
      await loadCatalogItem(catalog, GREEN_GROCER);
      return GREEN_GROCER;
    },
    meets: {
      beyondReach: ["Flush with 3811 32×32 along 58 studs, at a step"],
      offACell: ["Flush with 3811 32×32 along 122 studs, at a step"],
    },
    track: "",
  },
  {
    name: "my own track module, an .ldr of a 3811 with track and Technic bricks on it,",
    hold: (editor: IEditor) => milsModule(editor, MY_FIXED_TRACK_MODULE),
    meets: { beyondReach: [], offACell: [] },
    track: " · track joins at 0 of 2 ends",
  },
])(
  "$name held a stud or two off a cell of filled 3811s takes the nearest pose whose lifted plates its own lowest layer covers, leaving no bare table, and held beyond magnetic reach of one lifts what lies under the cursor",
  async ({ hold, meets, track }) => {
    const { editor, backend, catalog, frame } = await startEditor(
      [GREEN_GROCER.slice("omr:".length)],
      new BundleDirectoryFetcher(),
      [],
      (bound) => {
        const loader = bound.get(PART_BUNDLE_LOADER);
        bound
          .rebind(MODEL_IMPORTER)
          .toConstantValue(new InThreadModelImporter(loader, servedConnectors(loader)));
      },
    );
    const held = await hold(editor, catalog);
    const place = placer(editor, backend);
    for (const [x, z] of FILLED_TABLE) await place(BASEPLATE, x, z);
    const hovered = async (x: number, z: number) => {
      await chosen(editor, held);
      backend.aim(x, z);
      editor.pointerMove(0, 0);
      const pose = (await settledHover(editor, frame))?.placement?.pose;
      return { at: [pose?.x, pose?.z], hint: toolHints(editor.snapshot()).detail };
    };

    const beyondReach = await hovered(100, 0);
    const offACell = await hovered(20, 40);
    const clicked = await place(held, 20, 40);

    expect({ beyondReach, offACell, clicked, poses: posesOf(editor) }).toEqual({
      beyondReach: {
        at: [100, 0],
        hint: ["Magnetic · 0° · Click replaces 2 plates", ...meets.beyondReach].join(" · ") + track,
      },
      offACell: {
        at: [0, 0],
        hint: ["Magnetic · 0° · Click replaces 1 plate", ...meets.offACell].join(" · ") + track,
      },
      clicked: { placements: FILLED_TABLE.length, refusedClicks: 0, reason: null },
      poses: [
        `${held} 0,0 y0`,
        ...FILLED_TABLE.filter(([x, z]) => x !== 0 || z !== 0).map(
          ([x, z]) => `${BASEPLATE} ${x},${z} y0`,
        ),
      ].toSorted(),
    });
  },
  120_000,
);

const MY_MILS_PLAIN = "my-mils-plain.ldr";
const MODULE_LDU = 32 * STUD;
const TRACK_PIECE_LINE = /74746\.dat\s*$/u;

async function milsModuleWithoutTrack(editor: IEditor): Promise<string> {
  const straight = await readFile(new URL(MY_MILS_STRAIGHT, milsRoot), "utf8");
  const plain = straight
    .split("\n")
    .filter((line) => !TRACK_PIECE_LINE.test(line))
    .join("\n");
  return importUserFile(editor, MY_MILS_PLAIN, new TextEncoder().encode(plain));
}

it("says how many of a held module's track ends join, from the same exact test laying them uses: my own MILS straight held flush beside a placed one joins 1 of its 2 ends, which laying it bears out, and pinned to my own MILS module without track joins none", async () => {
  const { editor, backend, frame } = await startMilsEditor();
  const module = await milsModule(editor, MY_MILS_STRAIGHT);
  const plain = await milsModuleWithoutTrack(editor);
  const place = placer(editor, backend);
  await place(module, 0, 0);
  const endsAlone = editor.dump().trackEnds.length;
  const heldAt = async (x: number, z: number) => {
    await chosen(editor, module);
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    const pose = (await settledHover(editor, frame))?.placement?.pose;
    return { at: [pose?.x, pose?.z], hint: toolHints(editor.snapshot()).detail };
  };

  const flush = await heldAt(MODULE_LDU, 0);
  await place(module, MODULE_LDU, 0);
  const endsJoined = editor.dump().trackEnds.length;
  await place(plain, 0, 2 * MODULE_LDU);
  const besidePlain = await heldAt(MODULE_LDU, 2 * MODULE_LDU);

  expect({ flush, besidePlain, ends: [endsAlone, endsJoined] }).toEqual({
    flush: {
      at: [MODULE_LDU, 0],
      hint: expect.stringMatching(/2 pins go in · track joins at 1 of 2 ends$/u),
    },
    besidePlain: {
      at: [MODULE_LDU, 2 * MODULE_LDU],
      hint: expect.stringMatching(/2 pins go in · track joins at 0 of 2 ends$/u),
    },
    ends: [2, 2],
  });
}, 120_000);

const MY_ONE_PLATE_FILE = "my-white-plate.ldr";

async function heldOverAFilledTable(hold: (editor: IEditor) => Promise<string>) {
  const { editor, backend, frame } = await startImportingEditor();
  const held = await hold(editor);
  const place = placer(editor, backend);
  for (const [x, z] of FILLED_TABLE) await place(BASEPLATE, x, z);
  const table = posesOf(editor);
  await chosen(editor, held);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  const hover = await settledHover(editor, frame);
  const { tone, detail } = toolHints(editor.snapshot());
  const lifts = (hover?.placement?.lifts ?? []).map(
    ({ item, pose }) => `${item} ${pose.x},${pose.z}`,
  );
  return { editor, held, place, table, hint: { tone, detail }, lifts };
}

it.each([
  {
    name: "the 44336 road plate",
    hold: () => Promise.resolve(GREY_ROAD),
    hint: {
      tone: "caution",
      detail:
        "Magnetic · 0° · Click replaces 1 plate · Road or sidewalk dead-ends against 3811 32×32 on 40 studs · Flush with 3811 32×32 along 64 studs, level with it",
    },
  },
  {
    name: "my own one-plate file, a white 3811 in an .ldr,",
    hold: (editor: IEditor) =>
      importUserFile(
        editor,
        MY_ONE_PLATE_FILE,
        new TextEncoder().encode("1 15 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat\n"),
      ),
    hint: { tone: "place", detail: "Magnetic · 0° · Click replaces 1 plate" },
  },
])(
  "$name held exactly over a filled table's 3811 lifts that plate, its own underside covering all of it, and the click swaps it in with one undo step",
  async ({ hold, hint: expectedHint }) => {
    const { editor, held, place, table, hint, lifts } = await heldOverAFilledTable(hold);
    const clicked = await place(held, 0, 0);
    const swapped = posesOf(editor);
    editor.undo(0);

    const neighbours = table.filter((pose) => pose !== `${BASEPLATE} 0,0 y0`);
    expect({ hint, lifts, clicked, swapped, undone: posesOf(editor) }).toEqual({
      hint: expectedHint,
      lifts: [`${BASEPLATE} 0,0`],
      clicked: { placements: FILLED_TABLE.length, refusedClicks: 0, reason: null },
      swapped: [`${held} 0,0 y0`, ...neighbours].toSorted(),
      undone: table,
    });
  },
  120_000,
);

it("a 3857 16 x 32 baseplate held over a filled table's 3811, its underside covering only half of that plate, lifts nothing, and its click leaves every table plate in place", async () => {
  const held = "ldraw:3857@2";
  const { editor, place, table, lifts } = await heldOverAFilledTable(() => Promise.resolve(held));
  await place(held, 0, 0);

  const after = posesOf(editor);
  expect({ lifts, gone: table.filter((pose) => !after.includes(pose)) }).toEqual({
    lifts: [],
    gone: [],
  });
}, 120_000);

it("names a library part from outside the bundle by its own LDraw title: in the refusal of a baseplate held over my MILS straight module, and as a loose part in the parts list", async () => {
  const { editor, backend, container, frame } = await startMilsEditor();
  const module = await milsModule(editor, MY_MILS_STRAIGHT);
  const plate = await importUserFile(
    editor,
    "my-plate.ldr",
    new TextEncoder().encode("1 71 0 0 0 1 0 0 0 1 0 0 0 1 91405.dat\n"),
  );
  const place = placer(editor, backend);
  await place(module, 0, 0);
  await place(plate, 1280, 0);
  await chosen(editor, BASEPLATE);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  const hit = (await settledHover(editor, frame))?.placement?.hit;
  const hint = toolHints(editor.snapshot()).detail;
  editor.chooseItem(null);
  const bom = await container.get(BOM_SERVICE).billOfMaterials(editor, { kind: "world" });

  expect({
    hit: hit ? `${hit.part}: ${hit.partLabel} in ${hit.placed.label}` : null,
    hint,
    looseParts: shoppingLines(bom.shopping?.asParts)?.find(([section]) => section === "parts"),
  }).toEqual({
    hit: "ldraw:91405: Plate 16 x 16 with Underside Ribs in my-mils-straight.ldr",
    hint: "Magnetic · 0° · 3811 Baseplate 32 x 32, Green overlaps Plate 16 x 16 with Underside Ribs in my-mils-straight.ldr",
    looseParts: ["parts", [["91405 Plate 16 x 16 with Underside Ribs, Light Bluish Grey", 1, 1]]],
  });
}, 120_000);

function cornerAcrossTheSeam(moves: string): string {
  return `Track carried by my-mils-corner.ldr at stud 80, 16 stands across the seam between tables "Table 1" and "Table 2"; a seam must fall between placements. ${moves} If these tables are one fixed top, mark them as one top under Tables.`;
}

it("snaps a held generated MILS partner, from 3 and from 4 studs along its pinned module's seam and from 1 and 2 studs pressed into the module at 3 along, to the nearest seam mate on the table, 1 stud along with 2 pins seated, never to the pose 3 plates up where 1 pin seats though it's nearer in space", async () => {
  const { editor, backend, frame } = await startMilsEditor();
  const pinned = await milsModule(editor, GENERATED_PINNED_MODULE);
  const partner = await milsModule(editor, GENERATED_HOLED_PARTNER);
  const placed = await placer(editor, backend)(pinned, 0, 0);
  editor.setPlacementMode("assist");
  await chosen(editor, partner);
  const snapFrom = async (studsAlong: number, studsIn = 0) => {
    backend.aim(studsAlong * STUD_LDU, GENERATED_PARTNER_FLUSH_Z + studsIn * STUD_LDU);
    editor.pointerMove(0, 0);
    const placement = (await settledHover(editor, frame))?.placement;
    return {
      pose: placement?.pose,
      accepted: placement?.accepted,
      joints: placement?.joints,
      reach: placement?.assistNeighbourhood.ldu,
    };
  };
  const snapped = {
    pose: GENERATED_SEAM_MATE,
    accepted: true,
    joints: GENERATED_SEAM_MATE_JOINTS,
    reach: 3 * STUD_LDU,
  };

  expect({
    placed: placed.refusedClicks,
    threeAlong: await snapFrom(3),
    fourAlong: await snapFrom(4),
    oneInThreeAlong: await snapFrom(3, 1),
    twoInThreeAlong: await snapFrom(3, 2),
  }).toEqual({
    placed: 0,
    threeAlong: snapped,
    fourAlong: snapped,
    oneInThreeAlong: snapped,
    twoInThreeAlong: snapped,
  });
}, 240_000);

const MY_PLATE = "my-plate.ldr";
const MY_PLATE_AT = 80;
const JUST_PAST_THE_FRONT_EDGE_LDU = 2;

async function aimedHover(
  editor: IEditor,
  backend: AimedBackend,
  frame: () => Promise<void>,
  mode: PlacementMode,
  x: number,
  z: number,
) {
  editor.setPlacementMode(mode);
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  const placement = (await settledHover(editor, frame))?.placement;
  return {
    pose: placement?.pose,
    accepted: placement?.accepted,
    joints: placement?.joints,
    hits: placement?.hit !== null,
  };
}

it("stacks a user's held plate on the copy its aim is refused against: aimed just past the placed copy's front edge, at the table, it would overlap that copy, so assist takes the real mate nearest in space, one plate up over the aim, not a table mate a stud away", async () => {
  const { editor, backend, frame } = await startMilsEditor();
  const plate = await importUserFile(
    editor,
    MY_PLATE,
    usersBricks(MY_PLATE, ["1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3023.dat"]),
  );
  const place = placer(editor, backend);
  await place(BASEPLATE, 0, 0);
  await place(plate, MY_PLATE_AT, 0);
  await chosen(editor, plate);
  const hoverIn = (mode: PlacementMode, z: number) =>
    aimedHover(editor, backend, frame, mode, MY_PLATE_AT, z);

  expect({
    preciseAtTheAim: await hoverIn("precise", JUST_PAST_THE_FRONT_EDGE_LDU),
    preciseOneStudInFront: await hoverIn("precise", STUD_LDU),
    assistAtTheAim: await hoverIn("assist", JUST_PAST_THE_FRONT_EDGE_LDU),
  }).toEqual({
    preciseAtTheAim: {
      pose: { x: MY_PLATE_AT, z: 0, yPlates: 0, rot: 0 },
      accepted: false,
      joints: 2,
      hits: true,
    },
    preciseOneStudInFront: {
      pose: { x: MY_PLATE_AT, z: STUD_LDU, yPlates: 0, rot: 0 },
      accepted: true,
      joints: 2,
      hits: false,
    },
    assistAtTheAim: {
      pose: { x: MY_PLATE_AT, z: 0, yPlates: 1, rot: 0 },
      accepted: true,
      joints: 2,
      hits: false,
    },
  });
}, 240_000);

const MY_TWO_PLATES = "my-two-plate-stack.ldr";
const MY_JUMPER = "my-jumper.ldr";
const MY_TWO_JUMPERS = "my-two-jumper-stack.ldr";
const JUMPER = "15573.dat";

it("stacks a user's held plate or jumper two plates up on a user's two-high stack of the same part its aim is refused against, where the held part overlaps only the stack's bottom part, whose studs the top part covers: the stack's own top studs set the level", async () => {
  const stackOnto = async (heldFile: string, heldPart: string, stackFile: string) => {
    const { editor, backend, frame } = await startMilsEditor();
    const stack = await importUserFile(
      editor,
      stackFile,
      usersBricks(stackFile, [
        `1 15 0 -8 0 1 0 0 0 1 0 0 0 1 ${heldPart}`,
        `1 4 0 -16 0 1 0 0 0 1 0 0 0 1 ${heldPart}`,
      ]),
    );
    const held = await importUserFile(
      editor,
      heldFile,
      usersBricks(heldFile, [`1 14 0 -8 0 1 0 0 0 1 0 0 0 1 ${heldPart}`]),
    );
    const place = placer(editor, backend);
    await place(BASEPLATE, 0, 0);
    await place(stack, MY_PLATE_AT, 0);
    await chosen(editor, held);
    return aimedHover(editor, backend, frame, "assist", MY_PLATE_AT, JUST_PAST_THE_FRONT_EDGE_LDU);
  };

  expect({
    plate: await stackOnto(MY_PLATE, "3023.dat", MY_TWO_PLATES),
    jumper: await stackOnto(MY_JUMPER, JUMPER, MY_TWO_JUMPERS),
  }).toEqual({
    plate: {
      pose: { x: MY_PLATE_AT, z: 0, yPlates: 2, rot: 0 },
      accepted: true,
      joints: 2,
      hits: false,
    },
    jumper: {
      pose: { x: MY_PLATE_AT, z: 0, yPlates: 2, rot: 0 },
      accepted: true,
      joints: 1,
      hits: false,
    },
  });
}, 240_000);

const MY_STACK = "my-stack.ldr";
const MY_STACKS_PLATE = "1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3023.dat";
const MY_STACKS_BRICK = "1 4 0 -32 0 1 0 0 0 1 0 0 0 1 3004.dat";
const MY_BRICK = "my-brick.ldr";

it("takes the table mate a stud behind a user's brick-on-a-plate stack its aim is refused against, whichever of the stack's parts comes first in its file, rather than stacking 4 plates up on it", async () => {
  const snapAgainst = async (parts: ReadonlyArray<string>) => {
    const { editor, backend, frame } = await startMilsEditor();
    const stack = await importUserFile(editor, MY_STACK, usersBricks(MY_STACK, parts));
    const brick = await importUserFile(
      editor,
      MY_BRICK,
      usersBricks(MY_BRICK, ["1 14 0 -24 0 1 0 0 0 1 0 0 0 1 3004.dat"]),
    );
    const place = placer(editor, backend);
    await place(BASEPLATE, 0, 0);
    await place(stack, MY_PLATE_AT, 0);
    await chosen(editor, brick);
    const hoverIn = (mode: PlacementMode) =>
      aimedHover(editor, backend, frame, mode, MY_PLATE_AT, JUST_PAST_THE_FRONT_EDGE_LDU);
    const refused = (await hoverIn("precise")).accepted === false;
    const { pose, accepted, joints } = await hoverIn("assist");
    return { refused, pose, accepted, joints };
  };
  const tableMate = {
    refused: true,
    pose: { x: MY_PLATE_AT, z: -STUD_LDU, yPlates: 0, rot: 0 },
    accepted: true,
    joints: 2,
  };

  expect({
    plateFirst: await snapAgainst([MY_STACKS_PLATE, MY_STACKS_BRICK]),
    brickFirst: await snapAgainst([MY_STACKS_BRICK, MY_STACKS_PLATE]),
  }).toEqual({ plateFirst: tableMate, brickFirst: tableMate });
}, 240_000);

const MY_STEP = "my-brick-and-plate-step.ldr";
const MY_STEPS_PLATE_AT = MY_PLATE_AT + STUD_LDU;

it("stacks a user's held plate one plate up on the plate end of a user's brick-and-plate step its aim is refused against: the stud tops of the step's second part, not its first, set the level, and the stack is nearer than a table mate", async () => {
  const { editor, backend, frame } = await startMilsEditor();
  const step = await importUserFile(
    editor,
    MY_STEP,
    usersBricks(MY_STEP, [
      "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3004.dat",
      "1 15 40 -8 0 1 0 0 0 1 0 0 0 1 3023.dat",
    ]),
  );
  const plate = await importUserFile(
    editor,
    MY_PLATE,
    usersBricks(MY_PLATE, ["1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3023.dat"]),
  );
  const place = placer(editor, backend);
  await place(BASEPLATE, 0, 0);
  await place(step, MY_PLATE_AT, 0);
  await chosen(editor, plate);

  expect(
    await aimedHover(
      editor,
      backend,
      frame,
      "assist",
      MY_STEPS_PLATE_AT,
      JUST_PAST_THE_FRONT_EDGE_LDU,
    ),
  ).toEqual({
    pose: { x: MY_STEPS_PLATE_AT, z: 0, yPlates: 1, rot: 0 },
    accepted: true,
    joints: 2,
    hits: false,
  });
}, 240_000);

const MY_PLACED_BRICK = "my-placed-brick.ldr";

it("takes the table mate a stud behind a user's single brick its aim is refused against rather than stacking 3 plates up on it", async () => {
  const { editor, backend, frame } = await startMilsEditor();
  const placedBrick = await importUserFile(
    editor,
    MY_PLACED_BRICK,
    usersBricks(MY_PLACED_BRICK, ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3004.dat"]),
  );
  const held = await importUserFile(
    editor,
    MY_BRICK,
    usersBricks(MY_BRICK, ["1 14 0 -24 0 1 0 0 0 1 0 0 0 1 3004.dat"]),
  );
  const place = placer(editor, backend);
  await place(BASEPLATE, 0, 0);
  await place(placedBrick, MY_PLATE_AT, 0);
  await chosen(editor, held);

  expect(
    await aimedHover(editor, backend, frame, "assist", MY_PLATE_AT, JUST_PAST_THE_FRONT_EDGE_LDU),
  ).toEqual({
    pose: { x: MY_PLATE_AT, z: -STUD_LDU, yPlates: 0, rot: 0 },
    accepted: true,
    joints: 2,
    hits: false,
  });
}, 240_000);

const MY_LEDGE = "my-tile-and-plate-ledge.ldr";
const MY_LEDGE_AT = 80;
const MY_ONE_BY_ONE = "my-one-by-one-plate.ldr";

it("ranks an unsupported aim from the level aimed at: a user's held 1 x 1 plate aimed onto the far cell of a user's 2 x 2 tile, where it overlaps nothing and nothing holds it, takes the stud mate on the tile's level 2 studs along, on the plate beside the tile, not a table mate a stud off the tile that's nearer in space", async () => {
  const { editor, backend, frame } = await startMilsEditor();
  const ledge = await importUserFile(
    editor,
    MY_LEDGE,
    usersBricks(MY_LEDGE, [
      "1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3068b.dat",
      "1 15 40 -8 0 1 0 0 0 1 0 0 0 1 3022.dat",
    ]),
  );
  const held = await importUserFile(
    editor,
    MY_ONE_BY_ONE,
    usersBricks(MY_ONE_BY_ONE, ["1 14 0 -8 0 1 0 0 0 1 0 0 0 1 3024.dat"]),
  );
  const place = placer(editor, backend);
  await place(BASEPLATE, 0, 0);
  await place(ledge, MY_LEDGE_AT, 0);
  await chosen(editor, held);
  const tilesFarCellX = MY_LEDGE_AT - 1.5 * STUD_LDU;
  const tilesFarCellZ = -STUD_LDU / 2;
  const hoverIn = (mode: PlacementMode) =>
    aimedHover(editor, backend, frame, mode, tilesFarCellX, tilesFarCellZ);

  expect({
    preciseAtTheAim: await hoverIn("precise"),
    assistAtTheAim: await hoverIn("assist"),
  }).toEqual({
    preciseAtTheAim: {
      pose: { x: MY_LEDGE_AT - STUD_LDU, z: 0, yPlates: 1, rot: 0 },
      accepted: false,
      joints: 0,
      hits: false,
    },
    assistAtTheAim: {
      pose: { x: MY_LEDGE_AT + STUD_LDU, z: 0, yPlates: 1, rot: 0 },
      accepted: true,
      joints: 1,
      hits: false,
    },
  });
}, 240_000);

const MY_TALL_BRICK = "my-one-by-one-by-five.ldr";
const MY_TALL_BRICK_AT = 80;
const MY_SHELF = "my-shelf-plate.ldr";

it("takes the table mate a stud beside the aim when a user's held 1 x 1 plate is aimed at the table against a user's 1 x 1 x 5 brick, rather than the top of a user's 1 x 1 plate 2 studs away", async () => {
  const { editor, backend, frame } = await startMilsEditor();
  const tall = await importUserFile(
    editor,
    MY_TALL_BRICK,
    usersBricks(MY_TALL_BRICK, ["1 15 0 -120 0 1 0 0 0 1 0 0 0 1 2453b.dat"]),
  );
  const shelf = await importUserFile(
    editor,
    MY_SHELF,
    usersBricks(MY_SHELF, ["1 4 0 -8 0 1 0 0 0 1 0 0 0 1 3024.dat"]),
  );
  const held = await importUserFile(
    editor,
    MY_ONE_BY_ONE,
    usersBricks(MY_ONE_BY_ONE, ["1 14 0 -8 0 1 0 0 0 1 0 0 0 1 3024.dat"]),
  );
  const place = placer(editor, backend);
  await place(BASEPLATE, 0, 0);
  await place(tall, MY_TALL_BRICK_AT, 0);
  await place(shelf, MY_TALL_BRICK_AT + 2 * STUD_LDU, 0);
  await chosen(editor, held);
  const hoverIn = (mode: PlacementMode) =>
    aimedHover(
      editor,
      backend,
      frame,
      mode,
      MY_TALL_BRICK_AT - STUD_LDU / 2,
      JUST_PAST_THE_FRONT_EDGE_LDU,
    );

  expect({
    preciseAtTheAim: await hoverIn("precise"),
    assistAtTheAim: await hoverIn("assist"),
  }).toEqual({
    preciseAtTheAim: {
      pose: { x: MY_TALL_BRICK_AT, z: 0, yPlates: 0, rot: 0 },
      accepted: false,
      joints: 1,
      hits: true,
    },
    assistAtTheAim: {
      pose: { x: MY_TALL_BRICK_AT - STUD_LDU, z: 0, yPlates: 0, rot: 0 },
      accepted: true,
      joints: 1,
      hits: false,
    },
  });
}, 240_000);

const MY_AWNING = "my-awning.ldr";
const MY_POST = "my-post.ldr";
const MY_POST_AT = 80;

it("takes the table mate a stud beside the aim when a user's held 1 x 1 brick with a 1 x 2 plate overhanging its front is aimed so only the overhang runs into a user's post a brick and a plate high, rather than lifting the whole model onto the post", async () => {
  const { editor, backend, frame } = await startMilsEditor();
  const post = await importUserFile(
    editor,
    MY_POST,
    usersBricks(MY_POST, [
      "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3005.dat",
      "1 4 0 -32 0 1 0 0 0 1 0 0 0 1 3024.dat",
    ]),
  );
  const awning = await importUserFile(
    editor,
    MY_AWNING,
    usersBricks(MY_AWNING, [
      "1 14 0 -24 0 1 0 0 0 1 0 0 0 1 3005.dat",
      "1 14 0 -32 10 0 0 1 0 1 0 -1 0 0 3023.dat",
    ]),
  );
  const place = placer(editor, backend);
  await place(BASEPLATE, 0, 0);
  await place(post, MY_POST_AT, 0);
  await chosen(editor, awning);
  const hoverIn = (mode: PlacementMode) =>
    aimedHover(editor, backend, frame, mode, MY_POST_AT - STUD_LDU / 2, STUD_LDU / 2);
  const preciseAtTheAim = await hoverIn("precise");
  const hit = editor.snapshot().hover?.placement?.hit;

  expect({
    preciseAtTheAim,
    overlap: hit && {
      part: hit.part,
      heldBottomLdu: hit.heldBottomLdu,
      placedTopLdu: hit.placedTopLdu,
    },
    assistAtTheAim: await hoverIn("assist"),
  }).toEqual({
    preciseAtTheAim: {
      pose: { x: MY_POST_AT, z: STUD_LDU, yPlates: 0, rot: 0 },
      accepted: false,
      joints: 1,
      hits: true,
    },
    overlap: { part: "ldraw:3024", heldBottomLdu: BRICK_LDU, placedTopLdu: BRICK_LDU + PLATE_LDU },
    assistAtTheAim: {
      pose: { x: MY_POST_AT - STUD_LDU, z: STUD_LDU, yPlates: 0, rot: 0 },
      accepted: true,
      joints: 1,
      hits: false,
    },
  });
}, 240_000);

const MY_PINNED_BRICK = "my-pinned-technic-brick.ldr";
const MY_PINNED_BRICK_AT = 80;
const OFF_THE_PINS_AXIS_LDU = 12;

it("takes the table mate a stud along when a user's held 1 x 2 brick is aimed at the table beside a user's Technic brick so only the pin sticking out of its hole pokes into the held brick's side, rather than stacking on the Technic brick", async () => {
  const { editor, backend, frame } = await startMilsEditor();
  const pinned = await importUserFile(
    editor,
    MY_PINNED_BRICK,
    usersBricks(MY_PINNED_BRICK, [
      "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3700.dat",
      "1 0 0 -14 10 0 0 -1 0 1 0 1 0 0 2780.dat",
    ]),
  );
  const brick = await importUserFile(
    editor,
    MY_BRICK,
    usersBricks(MY_BRICK, ["1 14 0 -24 0 1 0 0 0 1 0 0 0 1 3004.dat"]),
  );
  const place = placer(editor, backend);
  await place(BASEPLATE, 0, 0);
  await place(pinned, MY_PINNED_BRICK_AT, 0);
  await chosen(editor, brick);
  const hoverIn = (mode: PlacementMode) =>
    aimedHover(
      editor,
      backend,
      frame,
      mode,
      MY_PINNED_BRICK_AT - OFF_THE_PINS_AXIS_LDU,
      -1.5 * STUD_LDU,
    );
  const preciseAtTheAim = await hoverIn("precise");
  const hit = editor.snapshot().hover?.placement?.hit;

  expect({
    preciseAtTheAim,
    overlap: hit && {
      part: hit.part,
      heldBottomLdu: hit.heldBottomLdu,
      startsAboveTheHeldBottom: hit.placedBottomLdu > hit.heldBottomLdu,
    },
    assistAtTheAim: await hoverIn("assist"),
  }).toEqual({
    preciseAtTheAim: {
      pose: { x: MY_PINNED_BRICK_AT - STUD_LDU, z: -STUD_LDU, yPlates: 0, rot: 0 },
      accepted: false,
      joints: 2,
      hits: true,
    },
    overlap: { part: "ldraw:2780", heldBottomLdu: 0, startsAboveTheHeldBottom: true },
    assistAtTheAim: {
      pose: { x: MY_PINNED_BRICK_AT - 2 * STUD_LDU, z: -STUD_LDU, yPlates: 0, rot: 0 },
      accepted: true,
      joints: 2,
      hits: false,
    },
  });
}, 240_000);

it("takes the table mate a stud along when a user's held brick on its own plate is aimed at the table beside a user's Technic brick so only its pin pokes into the held model, from just below the held brick's bottom, rather than rising to a user's plate a level up 2 studs away", async () => {
  const { editor, backend, frame } = await startMilsEditor();
  const pinned = await importUserFile(
    editor,
    MY_PINNED_BRICK,
    usersBricks(MY_PINNED_BRICK, [
      "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3700.dat",
      "1 0 0 -14 10 0 0 -1 0 1 0 1 0 0 2780.dat",
    ]),
  );
  const shelf = await importUserFile(
    editor,
    MY_PLATE,
    usersBricks(MY_PLATE, ["1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3023.dat"]),
  );
  const stack = await importUserFile(
    editor,
    MY_STACK,
    usersBricks(MY_STACK, [MY_STACKS_PLATE, MY_STACKS_BRICK]),
  );
  const place = placer(editor, backend);
  await place(BASEPLATE, 0, 0);
  await place(pinned, MY_PINNED_BRICK_AT, 0);
  await place(shelf, MY_PINNED_BRICK_AT - STUD_LDU, -3 * STUD_LDU);
  await chosen(editor, stack);
  const hoverIn = (mode: PlacementMode) =>
    aimedHover(
      editor,
      backend,
      frame,
      mode,
      MY_PINNED_BRICK_AT - OFF_THE_PINS_AXIS_LDU,
      -1.5 * STUD_LDU,
    );
  const preciseAtTheAim = await hoverIn("precise");
  const hit = editor.snapshot().hover?.placement?.hit;

  expect({
    preciseAtTheAim,
    overlap: hit?.part,
    assistAtTheAim: await hoverIn("assist"),
  }).toEqual({
    preciseAtTheAim: {
      pose: { x: MY_PINNED_BRICK_AT - STUD_LDU, z: -STUD_LDU, yPlates: 0, rot: 0 },
      accepted: false,
      joints: 2,
      hits: true,
    },
    overlap: "ldraw:2780",
    assistAtTheAim: {
      pose: { x: MY_PINNED_BRICK_AT - 2 * STUD_LDU, z: -STUD_LDU, yPlates: 0, rot: 0 },
      accepted: true,
      joints: 2,
      hits: false,
    },
  });
}, 240_000);

it("offers no seam move that would pull a pinned model's pins out: my MILS corner across a seam gets its move alone, none while my own module is pinned to it, and the move again once that module is lifted", async () => {
  const { editor, backend, container, frame } = await startMilsEditor();
  const corner = await milsModule(editor, MY_MILS_CORNER);
  const neighbours = [
    await milsModule(editor, MY_MILS_STRAIGHT),
    await milsModule(editor, MY_FIXED_TRACK_MODULE),
  ];
  const plans = container.get(PLAN_SERVICE);
  const planId = plans.createPlan({
    name: "Room",
    roomWidthMm: 4000,
    roomDepthMm: 4000,
    originChunkX: -3,
    originChunkZ: -3,
  });
  for (const [name, x, width] of [
    ["Table 1", 512, 768],
    ["Table 2", 1280, 512],
  ] as const) {
    plans.addTable(planId, { name, rect: { x, z: 512, width, depth: 1024 }, heightMm: 750 });
  }
  const place = placer(editor, backend);
  const seamMoves = async () => {
    await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0));
    return plans
      .issues(planId)
      .filter((issue) => issue.rule === "trackSeam")
      .map((issue) => issue.message);
  };
  await place(corner, 1600, 320);
  const alone = await seamMoves();
  const pinned = [];
  for (const neighbour of neighbours) {
    await chosen(editor, neighbour);
    backend.aim(640, 0);
    editor.pointerMove(0, 0);
    await settledHover(editor, frame);
    const held = toolHints(editor.snapshot()).detail;
    await place(neighbour, 640, 0);
    pinned.push({ held, placed: posesOf(editor).length, moves: await seamMoves() });
    editor.undo(0);
    pinned.push({ lifted: posesOf(editor).length, moves: await seamMoves() });
  }

  const move = cornerAcrossTheSeam('Move 16 studs toward "Table 2".');
  const none = cornerAcrossTheSeam("No move of the model alone keeps its connections.");
  expect({ alone, pinned }).toEqual({
    alone: [move],
    pinned: [
      {
        held: "Magnetic · 0° · 2 pin holes on my-mils-corner.ldr line up flush, 2 pins go in · track joins at 1 of 2 ends",
        placed: 2,
        moves: [none],
      },
      { lifted: 1, moves: [move] },
      {
        held: "Magnetic · 0° · Snapped 1 stud to meet the pin holes · 1 pin hole on my-mils-corner.ldr lines up flush, 1 pin goes in · track joins at 0 of 2 ends",
        placed: 2,
        moves: [none],
      },
      { lifted: 1, moves: [move] },
    ],
  });
}, 240_000);

it("measures in studs and cm: a user's model reads its size held and selected, a drag lays a ruler, a click lays none, and Delete or Escape drops a ruler mid-drag before lifting a laid one", async () => {
  const { editor, backend, catalog } = await startEditor(
    ["baseplate-row"],
    new BundleDirectoryFetcher(),
    ["baseplate-row"],
  );
  const held = "omr:baseplate-row";
  await loadCatalogItem(catalog, held);
  const labels = () => editor.snapshot().labels.map((label) => `${label.kind}: ${label.text}`);
  await placer(editor, backend)(held, 0, 0);
  const whileHeld = labels();
  const ghost = editor.snapshot().labels.find((label) => label.kind === "ghost");
  editor.chooseItem(null);
  const putDown = labels();
  backend.aim(ghost?.x ?? Number.NaN, ghost?.z ?? Number.NaN);
  editor.click(0, 0, 0);
  const whileSelected = labels();
  editor.setMeasuring(true);
  const ruler = (from: readonly [number, number], to: readonly [number, number]): void => {
    backend.aim(...from);
    editor.dragStart(0, 0);
    backend.aim(...to);
    editor.dragMove(0, 0);
    editor.dragEnd(0, 0, 0);
  };
  const startDraft = (to: readonly [number, number]): void => {
    backend.aim(0, 0);
    editor.dragStart(0, 0);
    backend.aim(...to);
    editor.dragMove(0, 0);
  };
  startDraft([200, 0]);
  const firstDraftDeletable = commandEnabled("delete", editor.snapshot());
  editor.deleteSelection(0);
  const firstDraftDeleted = labels();
  ruler([0, 0], [60, 80]);
  ruler([100, 100], [100, 100]);
  ruler([-320, -200], [320, -200]);
  const measured = labels();
  startDraft([200, 0]);
  const drafting = labels();
  editor.deleteSelection(0);
  const deletedMidDrag = labels();
  editor.deleteSelection(0);
  const afterDelete = { rulers: editor.snapshot().rulers, labels: labels() };
  startDraft([0, 200]);
  editor.chooseItem(null);
  const escapedMidDrag = { mode: editor.snapshot().mode, labels: labels() };
  editor.chooseItem(held);

  expect({
    whileHeld,
    putDown,
    whileSelected,
    firstDraftDeletable,
    firstDraftDeleted,
    measured,
    drafting,
    deletedMidDrag,
    afterDelete,
    escapedMidDrag,
    after: { mode: editor.snapshot().mode, rulers: editor.snapshot().rulers },
  }).toEqual({
    whileHeld: ["ghost: 32 × 64 studs · 25.6 × 51.2 cm"],
    putDown: [],
    whileSelected: ["selection: 32 × 64 studs · 25.6 × 51.2 cm"],
    firstDraftDeletable: true,
    firstDraftDeleted: [],
    measured: ["ruler: 5 studs · 4 cm (3 × 4)", "ruler: 32 studs · 25.6 cm"],
    drafting: [
      "ruler: 5 studs · 4 cm (3 × 4)",
      "ruler: 32 studs · 25.6 cm",
      "draft: 10 studs · 8 cm",
    ],
    deletedMidDrag: ["ruler: 5 studs · 4 cm (3 × 4)", "ruler: 32 studs · 25.6 cm"],
    afterDelete: { rulers: 1, labels: ["ruler: 5 studs · 4 cm (3 × 4)"] },
    escapedMidDrag: { mode: "select", labels: ["ruler: 5 studs · 4 cm (3 × 4)"] },
    after: { mode: "place", rulers: 1 },
  });
}, 120_000);

it("clears the rulers when another world opens", async () => {
  const { editor, backend } = await startStreamingEditor({ models: [], tier: null });
  editor.setMeasuring(true);
  backend.aim(0, 0);
  editor.dragStart(0, 0);
  backend.aim(640, 0);
  editor.dragMove(0, 0);
  editor.dragEnd(0, 0, 0);
  const laid = editor.snapshot().rulers;
  expect(await editor.newWorld("Second")).toBe(true);

  expect({ laid, rulers: editor.snapshot().rulers, labels: editor.snapshot().labels }).toEqual({
    laid: 1,
    rulers: 0,
    labels: [],
  });
}, 120_000);

it("draws and resizes a table on the 8-stud grid, checks a user's model against it, and undo and redo walk table, plan-field and placement edits in one order", async () => {
  const userModel = "brick-2x4";
  const { editor, backend, catalog, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [userModel],
  );
  const plans = container.get(PLAN_SERVICE);
  const brick = `omr:${userModel}`;
  await loadCatalogItem(catalog, brick);
  const place = placer(editor, backend);
  const drag = (from: readonly [number, number], to: readonly [number, number]): void => {
    backend.aim(...from);
    editor.pointerMove(0, 0);
    editor.dragStart(0, 0);
    backend.aim(...to);
    editor.dragMove(0, 0);
    editor.dragEnd(0, 0, 0);
  };
  const state = () => {
    const planId = plans.activePlanId();
    const view = planId === null ? null : plans.regionView(planId);
    return {
      placements: editor.snapshot().placements,
      tables: (view?.tables ?? []).map(({ surface, heightMm }) => ({ ...surface, heightMm })),
      issues: planId === null ? [] : plans.issues(planId).map((issue) => issue.rule),
    };
  };

  await place(brick, 1600, 1600);
  editor.setTableTool(true);
  drag([1290, 1300], [2250, 2090]);
  const drawn = {
    ...state(),
    labels: editor.snapshot().labels.map((label) => `${label.kind}: ${label.text}`),
  };
  drag([1285, 1700], [1700, 1700]);
  const resized = state();
  const planId = plans.activePlanId() ?? "";
  plans.updateTable(planId, plans.regionView(planId).tables[0]?.id ?? "", { heightMm: 900 });
  await place(brick, 2000, 1600);
  editor.setTableTool(true);
  backend.aim(2100, 1500);
  editor.pointerMove(0, 0);
  editor.pointerLeave();
  const deletableOffCanvas = commandEnabled("delete", editor.snapshot());
  editor.pointerMove(0, 0);
  plans.activatePlan(null);
  const deletableInNoPlan = commandEnabled("delete", editor.snapshot());
  plans.activatePlan(planId);
  editor.pointerMove(0, 0);
  const deletable = commandEnabled("delete", editor.snapshot());
  editor.deleteSelection(0);
  const removed = state();
  const undone = [];
  for (let step = 0; step < 6; step++) {
    undone.push({ undo: editor.snapshot().history.undo, ...state() });
    editor.undo(0);
  }
  const start = { ...state(), plans: plans.plans().length };
  for (let step = 0; step < 6; step++) editor.redo(0);

  const table = { minX: 1280, minZ: 1280, maxX: 2240, maxZ: 2080, heightMm: 750 };
  const narrowed = { ...table, minX: 1760 };
  const raised = { ...narrowed, heightMm: 900 };
  expect({ drawn, resized, deletableOffCanvas, deletableInNoPlan, deletable, removed }).toEqual({
    drawn: {
      placements: 1,
      tables: [table],
      issues: [],
      labels: ["table: 1", "table: 48 studs · 38.4 cm", "table: 40 studs · 32 cm"],
    },
    resized: { placements: 1, tables: [narrowed], issues: ["fit"] },
    deletableOffCanvas: false,
    deletableInNoPlan: false,
    deletable: true,
    removed: { placements: 2, tables: [], issues: ["fit", "fit"] },
  });
  expect(undone).toEqual([
    { undo: "plan", placements: 2, tables: [], issues: ["fit", "fit"] },
    { undo: "place", placements: 2, tables: [raised], issues: ["fit"] },
    { undo: "plan", placements: 1, tables: [raised], issues: ["fit"] },
    { undo: "plan", placements: 1, tables: [narrowed], issues: ["fit"] },
    { undo: "plan", placements: 1, tables: [table], issues: [] },
    { undo: "place", placements: 1, tables: [], issues: [] },
  ]);
  expect(start).toEqual({ placements: 0, tables: [], issues: [], plans: 0 });
  expect({ ...state(), redo: editor.snapshot().history.redo }).toEqual({ ...removed, redo: null });
}, 120_000);

it("places library tables a quarter turn at a time with their corner on the 8-stud grid, numbered and counted against those owned, checks a user's model across their seam, and resizes and removes them with their type, each one undo step", async () => {
  const userModel = "brick-2x4";
  const { editor, backend, catalog, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [userModel],
  );
  const plans = container.get(PLAN_SERVICE);
  const brick = `omr:${userModel}`;
  await loadCatalogItem(catalog, brick);
  const place = placer(editor, backend);
  const stamp = (x: number, z: number): void => {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    editor.dragStart(0, 0);
    editor.dragEnd(0, 0, 0);
  };
  const tables = () =>
    plans
      .regionView(plans.activePlanId() ?? "")
      .tables.map(({ number, typeId, surface }) => ({ number, typeId, ...surface }));
  const issues = async () => {
    const planId = plans.activePlanId() ?? "";
    await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
    return plans
      .issues(planId)
      .map((issue) => issue.rule)
      .filter((rule) => !MAPPING_WARNINGS.has(rule));
  };
  const added = plans.addTableType({
    name: "Club board",
    widthMm: 1280,
    depthMm: 640,
    heightMm: 750,
    color: "#c8a165",
    owned: 2,
  });
  if (!added.ok) throw new Error(`the table type wasn't added: ${JSON.stringify(added.issues)}`);
  const typeId = added.value;

  editor.armTableType(typeId);
  stamp(1610, 790);
  stamp(4800, 800);
  editor.rotate(0);
  stamp(800, 3200);
  const armed = editor.snapshot();
  const placed = {
    tables: tables(),
    armed: armed.armedTable,
    mode: armed.mode,
    title: toolHints(armed).title,
    turns: commandEnabled("rotate", armed),
    numbers: armed.labels
      .filter((label) => /^\d+$/u.test(label.text))
      .map((label) => [label.text, label.x, label.z]),
  };
  editor.cancelGesture();
  const putDown = { armed: editor.snapshot().armedTable, mode: editor.snapshot().mode };
  await place(brick, 3200, 800);
  const acrossTheSeam = await issues();
  editor.setTableTool(true);
  backend.aim(5600, 800);
  editor.pointerMove(0, 0);
  editor.deleteSelection(0);
  const withoutTable2 = { tables: tables(), issues: await issues() };
  editor.armTableType(typeId);
  stamp(4800, 800);
  const replaced = { tables: tables(), issues: await issues() };
  plans.updateTableType(typeId, { widthMm: 1600 });
  const resized = {
    tables: tables(),
    footprint: plans
      .issues(plans.activePlanId() ?? "")
      .filter((issue) => issue.rule === "footprint")
      .map((issue) => issue.message),
  };
  editor.undo(0);
  const unresized = tables();
  plans.removeTableType(typeId);
  const untyped = tables();
  editor.undo(0);

  const board = (number: number, minX: number, minZ: number, maxX: number, maxZ: number) => ({
    number,
    typeId,
    minX,
    minZ,
    maxX,
    maxZ,
  });
  const first = board(1, 0, 0, 3200, 1600);
  const second = board(2, 3200, 0, 6400, 1600);
  const turned = board(3, 0, 1600, 1600, 4800);
  const relaid = [first, turned, second];
  expect(placed).toEqual({
    tables: [first, second, turned],
    armed: { typeId, turn: 1, name: "Club board", widthMm: 640, depthMm: 1280 },
    mode: "table",
    title: "Placing Club board",
    turns: true,
    numbers: [
      ["1", 1600, 800],
      ["2", 4800, 800],
      ["3", 800, 3200],
    ],
  });
  expect(putDown).toEqual({ armed: null, mode: "table" });
  expect(acrossTheSeam).toEqual(["seam"]);
  expect(withoutTable2).toEqual({ tables: [first, turned], issues: ["fit"] });
  expect(replaced).toEqual({ tables: relaid, issues: ["seam"] });
  expect(resized).toEqual({
    tables: [
      board(1, 0, 0, 4000, 1600),
      board(3, 0, 1600, 1600, 5600),
      board(2, 3200, 0, 7200, 1600),
    ],
    footprint: ['Tables "Table 1" and "Table 2" overlap.'],
  });
  expect(unresized).toEqual(relaid);
  expect(untyped).toEqual(relaid.map(({ typeId: _typeId, ...table }) => table));
  expect(tables()).toEqual(relaid);
}, 240_000);

it("lays club tables whose size is off the 8-stud grid flush against the tables beside them, side by side, front to back and when moved, so a user's model across the joint stands across a seam, not off the tables", async () => {
  const userModel = "brick-2x4";
  const { editor, backend, catalog, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [userModel],
  );
  const plans = container.get(PLAN_SERVICE);
  const brick = `omr:${userModel}`;
  await loadCatalogItem(catalog, brick);
  const drag = (from: readonly [number, number], to: readonly [number, number]): void => {
    backend.aim(...from);
    editor.pointerMove(0, 0);
    editor.dragStart(0, 0);
    backend.aim(...to);
    editor.dragMove(0, 0);
    editor.dragEnd(0, 0, 0);
  };
  const tables = () =>
    plans.regionView(plans.activePlanId() ?? "").tables.map(({ surface }) => surface);
  const added = plans.addTableType({
    name: "Club folding table",
    widthMm: 1800,
    depthMm: 750,
    heightMm: 750,
    color: "#c8a165",
    owned: 4,
  });
  if (!added.ok) throw new Error(`the table type wasn't added: ${JSON.stringify(added.issues)}`);
  const width = 4500;
  const depth = 1875;

  editor.armTableType(added.value);
  drag([width / 2, depth / 2], [width / 2, depth / 2]);
  drag([width + 40 + width / 2, 30 + depth / 2], [width + 40 + width / 2, 30 + depth / 2]);
  drag([width / 2 - 50, depth + 60 + depth / 2], [width / 2 - 50, depth + 60 + depth / 2]);
  drag([2 * width + 230 + width / 2, depth / 2], [2 * width + 230 + width / 2, depth / 2]);
  const stamped = tables();
  editor.cancelGesture();
  drag([2 * width + 300 + width / 2, depth / 2], [2 * width + 50 + width / 2, depth / 2]);
  const moved = tables();
  editor.setTableTool(false);
  await placer(editor, backend)(brick, 600, depth + 10);
  const planId = plans.activePlanId() ?? "";
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
  const issues = plans
    .issues(planId)
    .map((issue) => issue.rule)
    .filter((rule) => !MAPPING_WARNINGS.has(rule));

  const rect = (minX: number, minZ: number) => ({
    minX,
    minZ,
    maxX: minX + width,
    maxZ: minZ + depth,
  });
  expect(stamped).toEqual([rect(0, 0), rect(width, 0), rect(0, depth), rect(9280, 0)]);
  expect(moved).toEqual([rect(0, 0), rect(width, 0), rect(0, depth), rect(2 * width, 0)]);
  expect(issues).toEqual(["seam"]);
}, 240_000);

const POINTER_OFFSETS_IN_REACH: ReadonlyArray<readonly [number, number]> = [
  [0.3, 0.6],
  [12.7, -3.1],
  [-41.45, 27.9],
  [66.15, 70.35],
  [-0.05, -77.2],
  [33.33, 5.55],
  [-79.6, -18.4],
  [7.125, 48.875],
  [-23.9, -61.7],
  [51.4, -35.85],
  [-58.25, 79.1],
  [74.9, 0.15],
];

const TABLE_BLOCK_CHUNKS: ReadonlyArray<readonly [number, number]> = [
  [-20, -11],
  [0, -2],
  [40, 20],
];

it.each([
  { name: "Club table", widthMm: 1280, depthMm: 768, turned: false },
  { name: "Folding board", widthMm: 1100, depthMm: 650, turned: true },
])(
  "places and moves a user's $name (turned: $turned) flush into the corner between the tables behind and beside it, wherever they stand and from any pointer position, in whole millimetres and still of its type",
  async ({ name, widthMm, depthMm, turned }) => {
    const { editor, backend, container } = await startEditor([]);
    const plans = container.get(PLAN_SERVICE);
    const stamp = (x: number, z: number): void => {
      backend.aim(x, z);
      editor.pointerMove(0, 0);
      editor.dragStart(0, 0);
      editor.dragEnd(0, 0, 0);
    };
    const drag = (from: readonly [number, number], to: readonly [number, number]): void => {
      backend.aim(...from);
      editor.pointerMove(0, 0);
      editor.dragStart(0, 0);
      backend.aim(...to);
      editor.dragMove(0, 0);
      editor.dragEnd(0, 0, 0);
    };
    const tables = () =>
      (plans.plans().find((plan) => plan.id === plans.activePlanId())?.footprint.tables ?? []).map(
        ({ rect, typeId }) => ({ ...rect, typeId }),
      );
    const added = plans.addTableType({
      name,
      widthMm,
      depthMm,
      heightMm: 900,
      color: "#c8a165",
      owned: 6,
    });
    if (!added.ok) throw new Error(`the table type wasn't added: ${JSON.stringify(added.issues)}`);
    const typeId = added.value;
    const arm = (): void => {
      editor.armTableType(typeId);
      if (turned) editor.rotate(0);
    };
    const width = turned ? depthMm : widthMm;
    const depth = turned ? widthMm : depthMm;
    const across = lduFromMm(width);
    const down = lduFromMm(depth);
    const grab = [0.4, -0.7] as const;

    const laidBlocks = TABLE_BLOCK_CHUNKS.map(([chunkX, chunkZ]) => {
      const x0 = chunkX * CHUNK_LDU;
      const z0 = chunkZ * CHUNK_LDU;
      const pocketX = x0 + across + across / 2;
      const pocketZ = z0 + down + down / 2;
      plans.activatePlan(null);
      arm();
      stamp(x0 + across / 2, z0 + down / 2);
      stamp(pocketX, z0 + down / 2);
      stamp(x0 + across / 2, pocketZ);
      const placed = POINTER_OFFSETS_IN_REACH.map(([dx, dz]) => {
        arm();
        stamp(pocketX + dx, pocketZ + dz);
        const laid = tables();
        editor.undo(0);
        return laid;
      });
      const parkedX = x0 + 20 * CHUNK_LDU + across / 2;
      arm();
      stamp(parkedX, z0 + down / 2);
      editor.cancelGesture();
      const moved = POINTER_OFFSETS_IN_REACH.map(([dx, dz]) => {
        drag(
          [parkedX + grab[0], z0 + down / 2 + grab[1]],
          [pocketX + dx + grab[0], pocketZ + dz + grab[1]],
        );
        const laid = tables();
        editor.undo(0);
        return laid;
      });
      return { placed, moved };
    });

    const table = (x: number, z: number) => ({ x, z, width, depth, typeId });
    const cornered = [table(0, 0), table(width, 0), table(0, depth), table(width, depth)];
    const everyPointer = POINTER_OFFSETS_IN_REACH.map(() => cornered);
    expect(laidBlocks).toEqual(
      TABLE_BLOCK_CHUNKS.map(() => ({ placed: everyPointer, moved: everyPointer })),
    );
  },
  240_000,
);

it("checks a user's model in a two-table plan on plan sync: across the seam, out of reach, loose on a roadway, without catalog ids and in a colour real elements can't be checked against, and counts only the plan's rows in its parts list", async () => {
  const userModel = "brick-2x4";
  const { editor, backend, catalog, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [userModel],
  );
  const plans = container.get(PLAN_SERVICE);
  const brick = `omr:${userModel}`;
  await loadCatalogItem(catalog, brick);
  const place = placer(editor, backend);
  const planId = plans.createPlan({
    name: "Two tables",
    roomWidthMm: 3000,
    roomDepthMm: 3000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  plans.addTable(planId, {
    name: "A",
    rect: { x: 0, z: 0, width: 1000, depth: 2000 },
    heightMm: 750,
  });
  plans.addTable(planId, {
    name: "B",
    rect: { x: 1000, z: 0, width: 1000, depth: 2000 },
    heightMm: 750,
  });

  await place(brick, 2500, 1000);
  await place(brick, 300, 300);
  await place(brick, 2250, 2500);
  await place(ROAD_STRAIGHT, 960, 4360);
  await place(brick, 960, 4360);
  await place(brick, -2000, 0);
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
  const planBom = editor.bomInput({ kind: "plan", planId });
  const worldBom = editor.bomInput({ kind: "world" });

  expect({
    placements: editor.snapshot().placements,
    inside: plans.insideCount(planId),
    issues: plans.issues(planId).map((issue) => [issue.rule, issue.message]),
    plan: [planBom.name, planBom.placements, planBom.counter.total()],
    world: [worldBom.placements, worldBom.counter.total()],
  }).toEqual({
    placements: 6,
    inside: 5,
    issues: [
      [
        "bomMapping",
        "4 parts in this plan have no Rebrickable part or colour id; the parts list names them.",
      ],
      [
        "bomMapping",
        "4 parts in this plan have no BrickLink part or colour id; the parts list names them.",
      ],
      [
        "seam",
        'brick-2x4 at stud 125, 50 stands across the seam between tables "A" and "B"; a seam must fall between placements. Move it 2 studs toward "A" or 2 toward "B". If these tables are one fixed top, mark them as one top under Tables.',
      ],
      [
        "realElementsUnverifiable",
        "brick-2x4 at stud 125, 50 has 1 part and colour pair that can't be checked against real elements: 3001 in Main Colour ×1 (no single Rebrickable colour).",
      ],
      [
        "realElementsUnverifiable",
        "brick-2x4 at stud 15, 15 has 1 part and colour pair that can't be checked against real elements: 3001 in Main Colour ×1 (no single Rebrickable colour).",
      ],
      [
        "reach",
        "brick-2x4 at stud 113, 125 is out of reach: part of it is more than 750 mm from every table edge you can stand at.",
      ],
      [
        "realElementsUnverifiable",
        "brick-2x4 at stud 113, 125 has 1 part and colour pair that can't be checked against real elements: 3001 in Main Colour ×1 (no single Rebrickable colour).",
      ],
      [
        "unsupported",
        "brick-2x4 at stud 48, 218 isn't held: none of its anti-studs sits on a stud, and it doesn't stand on the bare table.",
      ],
      [
        "realElementsUnverifiable",
        "brick-2x4 at stud 48, 218 has 1 part and colour pair that can't be checked against real elements: 3001 in Main Colour ×1 (no single Rebrickable colour).",
      ],
    ],
    plan: ["World-1.two-tables", 5, 5],
    world: [6, 6],
  });
}, 120_000);

it("measures a user's model's reach from the plan's crew aisles once it has one, and not from a table edge facing a public aisle before, each aisle edit one undo step, and grows the plan around a room past it", async () => {
  const userModel = "brick-2x4";
  const { editor, backend, catalog, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [userModel],
  );
  const plans = container.get(PLAN_SERVICE);
  const brick = `omr:${userModel}`;
  await loadCatalogItem(catalog, brick);
  const planId = plans.createPlan({
    name: "Hall",
    roomWidthMm: 3200,
    roomDepthMm: 3200,
    originChunkX: 0,
    originChunkZ: 0,
  });
  plans.addTable(planId, {
    name: "Bench",
    rect: { x: 0, z: 1000, width: 2000, depth: 800 },
    heightMm: 750,
  });
  const front = plans.addVenueItem(planId, "aisles", {
    name: "Front",
    rect: { x: 0, z: 1800, width: 2000, depth: 1200 },
    side: "public",
  });
  await placer(editor, backend)(brick, 2500, 4400);
  const venue = async () => {
    await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
    const [plan] = plans.plans();
    return {
      issues: plans
        .issues(planId)
        .filter((issue) => !MAPPING_WARNINGS.has(issue.rule))
        .map((issue) => issue.message),
      planMm: [plan?.footprint.roomWidthMm, plan?.footprint.roomDepthMm],
    };
  };

  const beside = await venue();
  plans.addVenueItem(planId, "aisles", {
    name: "Back",
    rect: { x: 0, z: 0, width: 2000, depth: 1000 },
    side: "crew",
  });
  const fromBack = await venue();
  plans.updateVenueItem(planId, "aisles", front, { side: "crew" });
  const fromBoth = await venue();
  editor.undo(0);
  const undone = await venue();
  plans.addVenueItem(planId, "rooms", {
    name: "Hall",
    rect: { x: 0, z: 0, width: 3200, depth: 3200 },
  });
  plans.addVenueItem(planId, "rooms", {
    name: "Annex",
    rect: { x: 3200, z: 0, width: 1600, depth: 1200 },
  });
  const annexed = await venue();

  const outOfReach =
    "brick-2x4 at stud 125, 220 is out of reach: part of it is more than 750 mm from every crew aisle.";
  const facingThePublic =
    "brick-2x4 at stud 125, 220 is out of reach: part of it is more than 750 mm from every table edge you can stand at.";
  expect({ beside, fromBack, fromBoth, undone, annexed }).toEqual({
    beside: { issues: [facingThePublic], planMm: [3200, 3200] },
    fromBack: { issues: [outOfReach], planMm: [3200, 3200] },
    fromBoth: { issues: [], planMm: [3200, 3200] },
    undone: { issues: [outOfReach], planMm: [3200, 3200] },
    annexed: { issues: [outOfReach], planMm: [4800, 3200] },
  });
}, 120_000);

it("names the pillar that keeps a user's own track module at a table's outer edge out of reach of the crew aisle, but not when the module is out of reach anyway", async () => {
  const { editor, backend, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) =>
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER))),
  );
  const plans = container.get(PLAN_SERVICE);
  const planId = plans.createPlan({
    name: "Hall",
    roomWidthMm: 3200,
    roomDepthMm: 3200,
    originChunkX: 0,
    originChunkZ: 0,
  });
  plans.addTable(planId, {
    name: "Club table",
    rect: { x: 0, z: 400, width: 1800, depth: 750 },
    heightMm: 750,
  });
  plans.addVenueItem(planId, "aisles", {
    name: "Crew",
    rect: { x: 0, z: 1150, width: 1800, depth: 1000 },
    side: "crew",
  });
  plans.updatePlan(planId, { maxReachMm: 750 });
  const module = await milsModule(editor, MY_FIXED_TRACK_MODULE);
  await placer(editor, backend)(module, 2240, 1320);
  editor.chooseItem(null);
  const reach = async () => {
    await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
    return plans
      .issues(planId)
      .filter((issue) => issue.rule === "reach")
      .map((issue) => issue.message);
  };

  const flushAtTheEdge = await reach();
  plans.addVenueItem(planId, "obstacles", {
    name: "Pillar B",
    rect: { x: 700, z: 1150, width: 400, depth: 400 },
    kind: "pillar",
  });
  const behindThePillar = await reach();
  plans.updatePlan(planId, { maxReachMm: 700 });
  const pastTheLimit = await reach();

  const at = "my-track-module-fixed.ldr at stud 112, 66 is out of reach";
  expect({ flushAtTheEdge, behindThePillar, pastTheLimit }).toEqual({
    flushAtTheEdge: [],
    behindThePillar: [`${at}: Pillar B is in the way.`],
    pastTheLimit: [`${at}: part of it is more than 700 mm from every crew aisle.`],
  });
}, 120_000);

function placedHeights(backend: HeadlessBackend, partId: string) {
  const heights = new Set<number>();
  let instances = 0;
  for (const chunk of backend.chunks.values()) {
    for (let i = 0; i < chunk.count; i++) {
      if (backend.partIds[chunk.partIndex[i] ?? -1] !== partId) continue;
      instances++;
      heights.add(chunk.matrices[i * INSTANCE_MATRIX_FLOATS + 7] ?? Number.NaN);
    }
  }
  return { instances, heights: [...heights] };
}

it.each([
  {
    name: "a 3811 and a user's model of a 3811 beside a road baseplate: both lie on the table, top face at 0",
    part: "ldraw:3811",
    model: "baseplate-row",
    topFace: 0,
  },
  {
    name: "a 30225b road baseplate and a user's model of road baseplates: both lie on the table, top face at 0",
    part: "ldraw:30225b",
    model: "road-baseplates",
    topFace: 0,
  },
  {
    name: "a 69958 road plate and a user's model of road plates: studs a plate above the underside keep both on the plate lattice, top face at 16",
    part: "ldraw:69958",
    model: "road-plates",
    topFace: 16,
  },
] as const)(
  "$name",
  async ({ part, model, topFace }) => {
    const { editor, backend, catalog } = await startEditor([model], new BundleDirectoryFetcher(), [
      model,
    ]);
    const held = `omr:${model}`;
    await loadCatalogItem(catalog, held);
    const loose = editor.snapshot().catalog.find((item) => item.group === part)?.id;
    if (!loose) throw new Error(`${part} is not in the catalog`);
    const place = placer(editor, backend);
    await place(loose, -1280, 0);
    await place(held, 1280, 0);

    expect({ placements: editor.snapshot().placements, ...placedHeights(backend, part) }).toEqual({
      placements: 2,
      instances: 2,
      heights: [topFace],
    });
  },
  120_000,
);

const PLATES_AND_A_BRICK_FILE = "plates-and-a-brick-on-the-table.ldr";
const PLATES_AND_A_BRICK = new URL(
  `../../../import/test-data/${PLATES_AND_A_BRICK_FILE}`,
  import.meta.url,
);

it("rests a user's file of baseplates, road baseplates and a brick on the bare table with every plate's top face at 0 and the brick's underside on the table plane", async () => {
  const { editor, backend } = await startEditor([], new BundleDirectoryFetcher(), [], (bound) =>
    bound
      .rebind(MODEL_IMPORTER)
      .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER))),
  );
  const file = await importUserFile(
    editor,
    PLATES_AND_A_BRICK_FILE,
    new Uint8Array(await readFile(PLATES_AND_A_BRICK)),
  );
  await placer(editor, backend)(file, 0, 0);
  const heights = (part: string) => placedHeights(backend, part).heights;

  expect({
    poses: posesOf(editor).map((pose) => pose.replace(/^\S+/u, "file")),
    baseplates: [heights("ldraw:3811"), heights("ldraw:3867")],
    roadBaseplates: [heights("ldraw:44336p01"), heights("ldraw:30225b")],
    brickTopFace: heights("ldraw:3001"),
  }).toEqual({
    poses: [expect.stringMatching(/ y0$/u)],
    baseplates: [[0], [0]],
    roadBaseplates: [[0], [0]],
    brickTopFace: [20],
  });
}, 120_000);

it("refuses to turn a 16 x 32 baseplate into the 3811 beside it", async () => {
  const { editor, backend } = await startEditor([]);
  const place = placer(editor, backend);
  const narrow = "ldraw:3857@2";
  const item = editor.snapshot().catalog.find((entry) => entry.id === narrow);
  if (!item) throw new Error(`${narrow} is not in the catalog`);
  await chosen(editor, narrow);
  if (item.studsWide > item.studsDeep) editor.rotate(0);
  const halfWidth = (Math.min(item.studsWide, item.studsDeep) * 20) / 2;
  await place(BASEPLATE, 0, 0);
  const flush = await place(narrow, 320 + halfWidth, 0);
  expect(selectAt(editor, backend, 320 + halfWidth, 0)?.item).toBe(narrow);
  const before = posesOf(editor);
  editor.rotate(0);

  expect({ flush, poses: posesOf(editor), reason: editor.snapshot().lastRefusal?.reason }).toEqual({
    flush: { placements: 2, refusedClicks: 0, reason: null },
    poses: before,
    reason: expect.stringContaining(OVERLAP),
  });
}, 120_000);

it("seats a set on a module's surface where the cursor's ray reaches the module through its side, as a tilted camera's does", async () => {
  const { editor, backend, catalog, frame } = await startEditor([
    PLAIN_MODULE_MODEL,
    PLACEABLE_SET,
  ]);
  await loadCatalogItem(catalog, PLAIN_MODULE);
  await loadCatalogItem(catalog, SET);
  const place = placer(editor, backend);
  await place(PLAIN_MODULE, 320, 320);
  await chosen(editor, SET);
  const cameraAt45Degrees = 1;
  const justInsideTheFrontEdge = 620;
  backend.aim(320, justInsideTheFrontEdge, cameraAt45Degrees);
  editor.pointerMove(0, 0);
  const hover = (await settledHover(editor, frame))?.placement;

  expect({
    accepted: hover?.accepted,
    lifted: hover?.lifted,
    restsOn: hover?.restsOn.map((model) => model.item),
    studMates: (hover?.mates.length ?? 0) > 0,
  }).toEqual({ accepted: true, lifted: true, restsOn: [PLAIN_MODULE], studMates: true });
}, 120_000);

it("seats a set on a module's surface where the cursor's ray enters the module's top face by its far edge, though the ray reaches the table past the module", async () => {
  const { editor, backend, catalog, frame } = await startEditor([
    PLAIN_MODULE_MODEL,
    PLACEABLE_SET,
  ]);
  await loadCatalogItem(catalog, PLAIN_MODULE);
  await loadCatalogItem(catalog, SET);
  const place = placer(editor, backend);
  await place(PLAIN_MODULE, 320, 320);
  await chosen(editor, SET);
  const cameraAt45Degrees = 1;
  const tablePastTheFarEdge = -12;
  backend.aim(320, tablePastTheFarEdge, cameraAt45Degrees);
  editor.pointerMove(0, 0);
  const hover = (await settledHover(editor, frame))?.placement;

  expect({
    accepted: hover?.accepted,
    lifted: hover?.lifted,
    restsOn: hover?.restsOn.map((model) => model.item),
    studMates: (hover?.mates.length ?? 0) > 0,
  }).toEqual({ accepted: true, lifted: true, restsOn: [PLAIN_MODULE], studMates: true });
}, 120_000);

it("seats a user's brick on a stack of three where a low camera's ray meets the stack's top face, though that ray reaches the table beyond assist's reach", async () => {
  const { editor, backend, catalog, frame } = await startEditor(
    [USER_BRICK],
    new BundleDirectoryFetcher(),
    [USER_BRICK],
  );
  await loadCatalogItem(catalog, HELD_BRICK);
  const place = placer(editor, backend);
  for (let level = 0; level < 3; level++) await place(HELD_BRICK, 0, 0);
  await chosen(editor, HELD_BRICK);
  const stackTopLdu = 9 * PLATE_LDU;
  const lowCamera = 2;
  backend.aim(0, -stackTopLdu * lowCamera, lowCamera);
  editor.pointerMove(0, 0);
  const hover = (await settledHover(editor, frame))?.placement;

  expect({ accepted: hover?.accepted, pose: hover?.pose }).toEqual({
    accepted: true,
    pose: { x: 0, z: 0, yPlates: 9, rot: 0 },
  });
}, 120_000);

it("draws the held model's ghost exactly where a click commits it, seated on the module it rests on", async () => {
  const { editor, backend, catalog, frame } = await startEditor([
    PLAIN_MODULE_MODEL,
    PLACEABLE_SET,
  ]);
  await loadCatalogItem(catalog, PLAIN_MODULE);
  await loadCatalogItem(catalog, SET);
  const place = placer(editor, backend);
  await place(PLAIN_MODULE, 320, 320);
  await chosen(editor, SET);
  backend.aim(320, 320);
  editor.pointerMove(0, 0);
  await settledHover(editor, frame);
  const [x = Number.NaN, yLdu = Number.NaN, z = Number.NaN] = backend.ghostPose;
  editor.click(0, 0, 0);

  expect({ poses: posesOf(editor), onTheModule: yLdu > 0 }).toEqual({
    poses: [`${PLAIN_MODULE} 320,320 y0`, `${SET} ${x},${z} y${yLdu / PLATE_LDU}`].toSorted(),
    onTheModule: true,
  });
}, 120_000);

it("assist moves a held set that would cut two studs into a placed set to a mated pose; precise, chosen or held, refuses it at the cursor naming the set", async () => {
  const { editor, backend, catalog, frame } = await startEditor([
    PLAIN_MODULE_MODEL,
    PLACEABLE_SET,
  ]);
  await loadCatalogItem(catalog, PLAIN_MODULE);
  await loadCatalogItem(catalog, SET);
  const place = placer(editor, backend);
  await place(PLAIN_MODULE, 320, 320);
  await place(PLAIN_MODULE, 960, 320);
  await place(SET, 320, 320);
  const wide = editor.snapshot().catalog.find((item) => item.id === SET)?.studsWide ?? 0;
  const twoStudsIn = 320 + wide * 20 - 2 * STUD_LDU;
  await chosen(editor, SET);
  backend.aim(twoStudsIn, 320);
  const hover = async () => {
    editor.pointerMove(0, 0);
    const placement = (await settledHover(editor, frame))?.placement;
    return {
      mode: placement?.mode,
      accepted: placement?.accepted,
      magnetised: placement?.magnetised,
      atCursor: placement?.pose.x === twoStudsIn && placement.pose.z === 320,
      hits: placement?.hit?.placed.item ?? null,
    };
  };
  const assist = await hover();
  editor.setPlacementModeOverride(true);
  const held = await hover();
  editor.setPlacementModeOverride(false);
  const released = await hover();
  editor.setPlacementMode("precise");
  const chosenPrecise = await hover();

  const snapped = { mode: "assist", accepted: true, magnetised: true, atCursor: false, hits: null };
  const refused = {
    mode: "precise",
    accepted: false,
    magnetised: false,
    atCursor: true,
    hits: SET,
  };
  expect({ assist, held, released, chosenPrecise }).toEqual({
    assist: snapped,
    held: refused,
    released: snapped,
    chosenPrecise: refused,
  });
}, 120_000);

async function settledGesture(editor: IEditor, frame: () => Promise<void>) {
  for (let frames = 0; ; frames++) {
    const gesture = editor.snapshot().gesture;
    const placement =
      gesture?.kind === "move" || gesture?.kind === "paste" ? gesture.placement : null;
    if (!unsettled(placement)) return gesture;
    if (frames >= SETTLE_FRAMES) {
      throw new Error(`the held group is still unsettled after ${SETTLE_FRAMES} frames`);
    }
    await frame();
  }
}

function verdictOf(placement: PlacementHover | null | undefined, refusal: string | null) {
  return {
    pose: placement ? [placement.pose.x, placement.pose.z, placement.pose.yPlates] : null,
    accepted: placement?.accepted ?? null,
    magnetised: placement?.magnetised ?? null,
    refusal,
  };
}

const SET_AWAY_X = 2560;

it("a set placed from the library, dragged or pasted to the same cursor on a user's own module gets one verdict: two studs into another set, assist moves each to the same mated pose and the drop lands there, and precise refuses each at the cursor in the same words", async () => {
  const { editor, backend, catalog, frame } = await startEditor([
    PLAIN_MODULE_MODEL,
    PLACEABLE_SET,
  ]);
  await loadCatalogItem(catalog, PLAIN_MODULE);
  await loadCatalogItem(catalog, SET);
  const place = placer(editor, backend);
  await place(PLAIN_MODULE, 320, 320);
  await place(PLAIN_MODULE, 960, 320);
  await place(PLAIN_MODULE, SET_AWAY_X, 320);
  await place(SET, 320, 320);
  await place(SET, SET_AWAY_X, 320);
  const wide = editor.snapshot().catalog.find((item) => item.id === SET)?.studsWide ?? 0;
  const twoStudsIn = 320 + wide * STUD_LDU - 2 * STUD_LDU;
  const picked = async () => {
    await chosen(editor, SET);
    backend.aim(twoStudsIn, 320);
    editor.pointerMove(0, 0);
    const hover = await settledHover(editor, frame);
    editor.chooseItem(null);
    return verdictOf(hover?.placement, hover?.refusal ?? null);
  };
  const held = async () => {
    backend.aim(twoStudsIn, 320);
    editor.pointerMove(0, 0);
    editor.selectDragMove(0, 0);
    const gesture = await settledGesture(editor, frame);
    return gesture?.kind === "move" || gesture?.kind === "paste"
      ? verdictOf(gesture.placement, gesture.refusal)
      : null;
  };
  const dragged = async () => {
    selectAt(editor, backend, SET_AWAY_X, 320);
    backend.aim(SET_AWAY_X, 320);
    editor.selectDragStart(0, 0, false);
    return held();
  };
  const pasted = async () => {
    selectAt(editor, backend, SET_AWAY_X, 320);
    editor.copySelection();
    editor.pasteClipboard();
    const verdict = await held();
    editor.cancelGesture();
    return verdict;
  };

  const assistPicked = await picked();
  const assistDragged = await dragged();
  editor.selectDragEnd(0, 0, 0);
  const dropped = posesOf(editor).filter((pose) => pose.startsWith(SET));
  editor.undo(0);
  const assist = { picked: assistPicked, dragged: assistDragged, pasted: await pasted() };
  editor.setPlacementMode("precise");
  const precisePicked = await picked();
  const preciseDragged = await dragged();
  editor.cancelGesture();
  const precise = { picked: precisePicked, dragged: preciseDragged, pasted: await pasted() };

  const [x = 0, z = 0, yPlates = 0] = assist.picked.pose ?? [];
  expect(assist.picked).toEqual({
    pose: [x, z, yPlates],
    accepted: true,
    magnetised: true,
    refusal: null,
  });
  expect({ assist, dropped, precise }).toEqual({
    assist: { picked: assist.picked, dragged: assist.picked, pasted: assist.picked },
    dropped: [`${SET} 320,320 y${yPlates}`, `${SET} ${x},${z} y${yPlates}`].toSorted(),
    precise: {
      picked: {
        pose: [twoStudsIn, 320, precise.picked.pose?.[2]],
        accepted: false,
        magnetised: false,
        refusal: expect.stringContaining(OVERLAP),
      },
      dragged: precise.picked,
      pasted: precise.picked,
    },
  });
}, 120_000);

it("a drag that brings the pointer 0.2 studs from where it grabbed a user's brick leaves the brick where it was, though the grab and the pointer sit either side of a stud's halfway mark", async () => {
  const { editor, backend, catalog, frame } = await startEditor(
    [USER_BRICK],
    new BundleDirectoryFetcher(),
    [USER_BRICK],
  );
  await loadCatalogItem(catalog, HELD_BRICK);
  const place = placer(editor, backend);
  await place(HELD_BRICK, 0, 0);
  const placed = posesOf(editor);
  const grabbedAt = 0.4 * STUD_LDU;
  const releasedAt = 0.6 * STUD_LDU;
  selectAt(editor, backend, 0, 0);
  backend.aim(grabbedAt, 0);
  editor.selectDragStart(0, 0, false);
  backend.aim(releasedAt, 0);
  editor.pointerMove(0, 0);
  editor.selectDragMove(0, 0);
  const gesture = await settledGesture(editor, frame);
  const held = gesture?.kind === "move" ? gesture.placement?.pose : null;
  editor.selectDragEnd(0, 0, 0);

  expect({ placed, held: held && [held.x, held.z], dropped: posesOf(editor) }).toEqual({
    placed: [`${HELD_BRICK} 0,0 y0`],
    held: [0, 0],
    dropped: placed,
  });
}, 120_000);

it("in a 45° camera over a user's own raised module, a set pasted, moved or picked from the library to the same cursor is proposed at one pose, on the module's top face under the cursor rather than where the ray reaches the table", async () => {
  const { editor, backend, catalog, frame } = await startEditor([
    PLAIN_MODULE_MODEL,
    PLACEABLE_SET,
  ]);
  await loadCatalogItem(catalog, PLAIN_MODULE);
  await loadCatalogItem(catalog, SET);
  const place = placer(editor, backend);
  await place(PLAIN_MODULE, 320, 320);
  await place(SET, SET_AWAY_X, 320);
  editor.setPlacementMode("precise");
  const cameraAt45Degrees = 1;
  const tableUnderTheRaisedTop = 200;
  const aimAtTheTop = () => backend.aim(320, tableUnderTheRaisedTop, cameraAt45Degrees);
  const held = async () => {
    aimAtTheTop();
    editor.pointerMove(0, 0);
    editor.selectDragMove(0, 0);
    const gesture = await settledGesture(editor, frame);
    editor.cancelGesture();
    return gesture?.kind === "move" || gesture?.kind === "paste"
      ? verdictOf(gesture.placement, gesture.refusal)
      : null;
  };

  await chosen(editor, SET);
  aimAtTheTop();
  editor.pointerMove(0, 0);
  const hover = await settledHover(editor, frame);
  const picked = verdictOf(hover?.placement, hover?.refusal ?? null);
  editor.chooseItem(null);
  selectAt(editor, backend, SET_AWAY_X, 320);
  editor.copySelection();
  editor.pasteClipboard();
  const pasted = await held();
  selectAt(editor, backend, SET_AWAY_X, 320);
  backend.aim(SET_AWAY_X, 320);
  editor.selectDragStart(0, 0, false);
  const moved = await held();

  const [, z = 0, yPlates = 0] = picked.pose ?? [];
  expect({ pasted, moved }).toEqual({ pasted: picked, moved: picked });
  expect({ behindTheTablePoint: z > tableUnderTheRaisedTop, raised: yPlates > 0 }).toEqual({
    behindTheTablePoint: true,
    raised: true,
  });
}, 120_000);

it("a drag that pulls a set off a user's own module names the module it unjoins from while held, and one back onto its studs unjoins nothing", async () => {
  const { editor, backend, catalog, frame } = await startEditor([
    PLAIN_MODULE_MODEL,
    PLACEABLE_SET,
  ]);
  await loadCatalogItem(catalog, PLAIN_MODULE);
  await loadCatalogItem(catalog, SET);
  const place = placer(editor, backend);
  await place(PLAIN_MODULE, 320, 320);
  await place(SET, 320, 320);
  const setPose = posesOf(editor).find((pose) => pose.startsWith(SET));
  selectAt(editor, backend, 320, 320);
  backend.aim(320, 320);
  editor.selectDragStart(0, 0, false);
  const heldAt = async (x: number, z: number) => {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    editor.selectDragMove(0, 0);
    const gesture = await settledGesture(editor, frame);
    const { detail } = toolHints(editor.snapshot());
    return {
      leaves:
        gesture?.kind === "move"
          ? gesture.leaves.map(({ placed, joints }) => ({ item: placed.item, joined: joints > 0 }))
          : null,
      detail,
    };
  };

  const off = await heldAt(2560, 320);
  const back = await heldAt(320, 320);
  editor.selectDragEnd(0, 0, 0);

  expect({ off, back, setPose: posesOf(editor).find((pose) => pose.startsWith(SET)) }).toEqual({
    off: {
      leaves: [{ item: PLAIN_MODULE, joined: true }],
      detail: expect.stringContaining(`unjoins from ${PLAIN_MODULE_MODEL}`),
    },
    back: { leaves: [], detail: expect.not.stringContaining("unjoins") },
    setPose,
  });
}, 120_000);

const SLOW_CLOCK_STEP_MS = 1;
const FRAMES_FOR_AN_ABANDONED_SEARCH = 200;

function slowClock() {
  let now = performance.now();
  return vi.spyOn(performance, "now").mockImplementation(() => (now += SLOW_CLOCK_STEP_MS));
}

async function setTwoStudsIntoSet(gate: IAssetFetcher = new BundleDirectoryFetcher()) {
  const started = await startEditor([PLAIN_MODULE_MODEL, PLACEABLE_SET], gate);
  const { editor, backend, catalog } = started;
  await loadCatalogItem(catalog, PLAIN_MODULE);
  await loadCatalogItem(catalog, SET);
  const place = placer(editor, backend);
  await place(PLAIN_MODULE, 320, 320);
  await place(PLAIN_MODULE, 960, 320);
  await place(SET, 320, 320);
  const wide = editor.snapshot().catalog.find((item) => item.id === SET)?.studsWide ?? 0;
  const twoStudsIn = 320 + wide * 20 - 2 * STUD_LDU;
  await chosen(editor, SET);
  backend.aim(twoStudsIn, 320);
  return { ...started, twoStudsIn };
}

function publishedHovers(editor: IEditor): Array<PlacementHover | null> {
  const published: Array<PlacementHover | null> = [];
  editor.subscribe(() => published.push(editor.snapshot().hover?.placement ?? null));
  return published;
}

async function framesToSettle(editor: IEditor, frame: () => Promise<void>): Promise<number> {
  let frames = 0;
  while (unsettled(editor.snapshot().hover?.placement)) {
    if (frames >= SETTLE_FRAMES) throw new Error("the hover never settled");
    await frame();
    frames++;
  }
  return frames;
}

it("shows precise's verdict at the cursor at once, then settles assist over later frames on exactly the hover a whole search gives", async () => {
  const whole = await setTwoStudsIntoSet();
  whole.editor.pointerMove(0, 0);
  const wholeHover = (await settledHover(whole.editor, whole.frame))?.placement;
  const sliced = await setTwoStudsIntoSet();
  const clock = slowClock();
  try {
    sliced.editor.pointerMove(0, 0);
    const provisional = sliced.editor.snapshot().hover?.placement;
    const ghostAtOnce = [...sliced.backend.ghostPose];
    const frames = await framesToSettle(sliced.editor, sliced.frame);
    const settled = sliced.editor.snapshot().hover?.placement;

    expect({
      settled: provisional?.settled,
      mode: provisional?.mode,
      accepted: provisional?.accepted,
      magnetised: provisional?.magnetised,
      pose: provisional?.pose,
      hits: provisional?.hit?.placed.item,
      ghost: ghostAtOnce.slice(0, 3),
    }).toEqual({
      settled: false,
      mode: "assist",
      accepted: false,
      magnetised: false,
      pose: { x: sliced.twoStudsIn, z: 320, yPlates: provisional?.pose.yPlates, rot: 0 },
      hits: SET,
      ghost: [sliced.twoStudsIn, (provisional?.pose.yPlates ?? 0) * PLATE_LDU, 320],
    });
    expect({ settled, multiFrame: frames > 1 }).toEqual({ settled: wholeHover, multiFrame: true });
    expect(wholeHover).toMatchObject({ settled: true, accepted: true, magnetised: true });
  } finally {
    clock.mockRestore();
  }
}, 240_000);

const FINE_CLOCK_STEP_MS = 0.25;
const NO_RENDER_MS = 0;
const HEAVY_RENDER_MS = 10;
const OVER_BUDGET_RENDER_MS = 14;
const THREE_STUDS_IN_FROM_TWO_IN = STUD_LDU;

async function settleBehindRender(renderMs: number) {
  const scene = await setTwoStudsIntoSet();
  let now = performance.now();
  const clock = vi.spyOn(performance, "now").mockImplementation(() => (now += FINE_CLOCK_STEP_MS));
  scene.backend.onRender = () => {
    now += renderMs;
  };
  try {
    scene.backend.aim(scene.twoStudsIn - THREE_STUDS_IN_FROM_TWO_IN, 320);
    scene.editor.pointerMove(0, 0);
    const frameMs: number[] = [];
    while (unsettled(scene.editor.snapshot().hover?.placement)) {
      if (frameMs.length >= SETTLE_FRAMES) throw new Error("the hover never settled");
      const before = now;
      await scene.frame();
      frameMs.push(now - before);
    }
    return { frameMs, hover: scene.editor.snapshot().hover?.placement };
  } finally {
    clock.mockRestore();
  }
}

it("slices assist around the frame's render: a slow render shrinks the slice, never below its floor, and the hover settles as a whole search does", async () => {
  const whole = await setTwoStudsIntoSet();
  whole.backend.aim(whole.twoStudsIn - THREE_STUDS_IN_FROM_TWO_IN, 320);
  whole.editor.pointerMove(0, 0);
  const wholeHover = (await settledHover(whole.editor, whole.frame))?.placement;
  const light = await settleBehindRender(NO_RENDER_MS);
  const heavy = await settleBehindRender(HEAVY_RENDER_MS);
  const overBudget = await settleBehindRender(OVER_BUDGET_RENDER_MS);

  expect({ light: light.hover, heavy: heavy.hover, overBudget: overBudget.hover }).toEqual({
    light: wholeHover,
    heavy: wholeHover,
    overBudget: wholeHover,
  });
  expect({
    lightSpansFrames: light.frameMs.length > 2,
    heavySlicesShrink: heavy.frameMs.length > light.frameMs.length,
    heavyFramesWithin16Ms: heavy.frameMs.every((ms) => ms <= 16),
    overBudgetAtMostTwiceTheFrames: overBudget.frameMs.length <= 2 * light.frameMs.length + 2,
  }).toEqual({
    lightSpansFrames: true,
    heavySlicesShrink: true,
    heavyFramesWithin16Ms: true,
    overBudgetAtMostTwiceTheFrames: true,
  });
}, 240_000);

const ON_TIME_FRAME_GAP_MS = 0;
const LONG_FRAME_GAP_MS = 1_000;
const TURNS_WITHOUT_FRAMES = 10_000;

async function turnsToSettleWithoutFrames(editor: IEditor, turns: number): Promise<number> {
  let turn = 0;
  while (turn < turns && unsettled(editor.snapshot().hover?.placement)) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    turn++;
  }
  return turn;
}

type SetScene = Awaited<ReturnType<typeof setTwoStudsIntoSet>>;
type SetAim = (scene: SetScene) => number;

const SET_PLACED_X = 320;
const SIX_STUDS_INTO_THE_SET_LDU = 6 * STUD_LDU;
const twoStudsIntoTheSet: SetAim = (scene) => scene.twoStudsIn;
const sixStudsIntoTheSet: SetAim = () => SET_PLACED_X + SIX_STUDS_INTO_THE_SET_LDU;

async function aimedSetScene(aim: SetAim): Promise<SetScene> {
  const scene = await setTwoStudsIntoSet();
  scene.backend.aim(aim(scene), 320);
  return scene;
}

async function hoverAfterFramesApart(aim: SetAim, frameGapMs: number, turns: number) {
  const scene = await aimedSetScene(aim);
  let now = performance.now();
  const clock = vi.spyOn(performance, "now").mockImplementation(() => (now += SLOW_CLOCK_STEP_MS));
  try {
    await scene.frame();
    now += frameGapMs;
    await scene.frame();
    scene.editor.pointerMove(0, 0);
    const startedUnsettled = unsettled(scene.editor.snapshot().hover?.placement);
    const turnsTaken = await turnsToSettleWithoutFrames(scene.editor, turns);
    const settledWithoutFrames = !unsettled(scene.editor.snapshot().hover?.placement);
    const framesAfter = await framesToSettle(scene.editor, scene.frame);
    return {
      startedUnsettled,
      turnsTaken,
      settledWithoutFrames,
      framesAfter,
      hover: scene.editor.snapshot().hover,
    };
  } finally {
    clock.mockRestore();
  }
}

it.each([
  ["two studs into the placed set, where it settles accepted", twoStudsIntoTheSet, false],
  ["six studs into the placed set, where it settles refused", sixStudsIntoTheSet, true],
])(
  "keeps an unsettled assist search going between frames while frames run long, leaves it to the frames while they come on time, and settles on the hover a whole search gives either way: a set held %s",
  async (_label, aim, refused) => {
    const whole = await aimedSetScene(aim);
    whole.editor.pointerMove(0, 0);
    const wholeHover = await settledHover(whole.editor, whole.frame);
    const late = await hoverAfterFramesApart(aim, LONG_FRAME_GAP_MS, TURNS_WITHOUT_FRAMES);
    const onTime = await hoverAfterFramesApart(aim, ON_TIME_FRAME_GAP_MS, late.turnsTaken);

    expect({
      refused: wholeHover?.refusal != null && wholeHover.placement?.accepted === false,
      late: {
        startedUnsettled: late.startedUnsettled,
        settledWithoutFrames: late.settledWithoutFrames,
        framesAfter: late.framesAfter,
        hover: late.hover,
      },
      onTime: {
        startedUnsettled: onTime.startedUnsettled,
        settledWithoutFrames: onTime.settledWithoutFrames,
        settledByFrames: onTime.framesAfter > 0,
        hover: onTime.hover,
      },
    }).toEqual({
      refused,
      late: {
        startedUnsettled: true,
        settledWithoutFrames: true,
        framesAfter: 0,
        hover: wholeHover,
      },
      onTime: {
        startedUnsettled: true,
        settledWithoutFrames: false,
        settledByFrames: true,
        hover: wholeHover,
      },
    });
  },
  240_000,
);

const FIRST_MODULE_TABLE = { minX: 0, minZ: 0, maxX: 640, maxZ: 640 };

async function setSceneOnPlanTable(aim: SetAim): Promise<SetScene & { readonly planId: string }> {
  const scene = await aimedSetScene(aim);
  const plans = scene.container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable(FIRST_MODULE_TABLE);
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
  return { ...scene, planId };
}

it.each([
  ["frames stay on time, so frame slices finish it", ON_TIME_FRAME_GAP_MS, false],
  ["frames then come 1 s apart, so between-frame slices finish it", LONG_FRAME_GAP_MS, true],
])(
  "settles a held set's paused assist search on a whole search's hover when saving the plan withdraws placed models between two of its slices: %s",
  async (_label, gapAfterSaveMs, settlesBetweenFrames) => {
    const whole = await setSceneOnPlanTable(sixStudsIntoTheSet);
    whole.editor.pointerMove(0, 0);
    const wholeHover = await settledHover(whole.editor, whole.frame);
    const scene = await setSceneOnPlanTable(sixStudsIntoTheSet);
    let now = performance.now();
    const clock = vi
      .spyOn(performance, "now")
      .mockImplementation(() => (now += SLOW_CLOCK_STEP_MS));
    try {
      await scene.frame();
      await scene.frame();
      scene.editor.pointerMove(0, 0);
      await scene.frame();
      const unsettledBeforeSave = unsettled(scene.editor.snapshot().hover?.placement);
      const saved = await scene.editor.exportPlan(scene.planId);
      const unsettledAfterSave = unsettled(scene.editor.snapshot().hover?.placement);
      now += gapAfterSaveMs;
      await scene.frame();
      await turnsToSettleWithoutFrames(scene.editor, TURNS_WITHOUT_FRAMES);
      const settledWithoutFrames = !unsettled(scene.editor.snapshot().hover?.placement);
      expect(scene.editor.snapshot().error).toBeNull();
      await framesToSettle(scene.editor, scene.frame);

      expect({
        unsettledBeforeSave,
        saved: saved !== null,
        unsettledAfterSave,
        settledWithoutFrames,
        hover: scene.editor.snapshot().hover,
      }).toEqual({
        unsettledBeforeSave: true,
        saved: true,
        unsettledAfterSave: true,
        settledWithoutFrames: settlesBetweenFrames,
        hover: wholeHover,
      });
    } finally {
      clock.mockRestore();
    }
  },
  240_000,
);

it("commits the settled assist pose for a click made before the search settles, made at once or queued while the held set's tables load", async () => {
  const setPoses = (editor: IEditor) => posesOf(editor).filter((pose) => pose.startsWith(SET));
  const atOnce = async (sliced: boolean) => {
    const scene = await setTwoStudsIntoSet();
    const clock = sliced ? slowClock() : null;
    try {
      scene.editor.pointerMove(0, 0);
      const settledAtClick = scene.editor.snapshot().hover?.placement?.settled;
      scene.editor.click(0, 0, 0);
      return { settledAtClick, poses: setPoses(scene.editor), twoStudsIn: scene.twoStudsIn };
    } finally {
      clock?.mockRestore();
    }
  };
  const queuedBesideModule = async (sliced: boolean) => {
    let holding = false;
    const gate = new HeldText(
      new BundleDirectoryFetcher(),
      (path) => holding && path.includes("/model-"),
    );
    const { editor, backend, catalog } = await startEditor(
      [PLAIN_MODULE_MODEL, PLACEABLE_SET],
      gate,
    );
    await loadCatalogItem(catalog, PLAIN_MODULE);
    await placer(editor, backend)(PLAIN_MODULE, 320, 320);
    const wide = editor.snapshot().catalog.find((item) => item.id === SET)?.studsWide ?? 0;
    const clearOfModule = 640 + Math.ceil(wide / 2) * 20;
    holding = true;
    const clock = sliced ? slowClock() : null;
    try {
      placerNow(editor, backend)(SET, clearOfModule, 320);
      const queued = editor.snapshot().queuedPlacement !== null;
      gate.open();
      await settledChoice(editor);
      return { queued, poses: setPoses(editor), clearOfModule };
    } finally {
      clock?.mockRestore();
    }
  };
  const [wholeAtOnce, slicedAtOnce] = [await atOnce(false), await atOnce(true)];
  const [wholeQueued, slicedQueued] = [
    await queuedBesideModule(false),
    await queuedBesideModule(true),
  ];

  expect({ settledAtClick: slicedAtOnce.settledAtClick, queued: slicedQueued.queued }).toEqual({
    settledAtClick: false,
    queued: true,
  });
  expect({ atOnce: slicedAtOnce.poses, queued: slicedQueued.poses }).toEqual({
    atOnce: wholeAtOnce.poses,
    queued: wholeQueued.poses,
  });
  expect({
    atOnceMoved: !slicedAtOnce.poses.includes(`${SET} ${slicedAtOnce.twoStudsIn},320 y4`),
    queuedOnTheModule: slicedQueued.poses.every(
      (pose) => pose.endsWith(" y4") && !pose.includes(` ${slicedQueued.clearOfModule},`),
    ),
  }).toEqual({ atOnceMoved: true, queuedOnTheModule: true });
}, 240_000);

it("drops an unsettled assist search when the pointer moves to another stud, the held set turns, the mode toggles or the pointer leaves, and never shows its result", async () => {
  const outcome = async (
    trigger: (scene: Awaited<ReturnType<typeof setTwoStudsIntoSet>>) => void,
  ) => {
    const scene = await setTwoStudsIntoSet();
    const clock = slowClock();
    try {
      scene.editor.pointerMove(0, 0);
      const startedUnsettled = scene.editor.snapshot().hover?.placement?.settled === false;
      await scene.frame();
      const published = publishedHovers(scene.editor);
      trigger(scene);
      await framesToSettle(scene.editor, scene.frame);
      for (let frame = 0; frame < 4; frame++) await scene.frame();
      return { startedUnsettled, published, scene };
    } finally {
      clock.mockRestore();
    }
  };
  const whole = await setTwoStudsIntoSet();
  whole.editor.pointerMove(0, 0);
  const abandoned = (await settledHover(whole.editor, whole.frame))?.placement;
  const isAbandoned = (hover: PlacementHover | null) =>
    hover !== null &&
    hover.pose.x === abandoned?.pose.x &&
    hover.pose.z === abandoned.pose.z &&
    hover.pose.rot === abandoned.pose.rot &&
    hover.mode === "assist";
  const awayX = 2_400;
  whole.backend.aim(awayX, 320);
  whole.editor.pointerMove(0, 0);
  const awayHover = (await settledHover(whole.editor, whole.frame))?.placement;
  const moved = await outcome(({ editor, backend }) => {
    backend.aim(awayX, 320);
    editor.pointerMove(0, 0);
  });
  const turned = await outcome(({ editor }) => editor.rotate(0));
  const toggled = await outcome(({ editor }) => editor.setPlacementModeOverride(true));
  const leaving = await setTwoStudsIntoSet();
  const leaveClock = slowClock();
  let left: { startedUnsettled: boolean; hover: unknown; ghostMoved: boolean };
  try {
    leaving.editor.pointerMove(0, 0);
    const startedUnsettled = leaving.editor.snapshot().hover?.placement?.settled === false;
    await leaving.frame();
    leaving.editor.pointerLeave();
    const ghostAtLeave = [...leaving.backend.ghostPose];
    for (let frame = 0; frame < FRAMES_FOR_AN_ABANDONED_SEARCH; frame++) await leaving.frame();
    left = {
      startedUnsettled,
      hover: leaving.editor.snapshot().hover,
      ghostMoved: leaving.backend.ghostPose.some((value, index) => value !== ghostAtLeave[index]),
    };
  } finally {
    leaveClock.mockRestore();
  }

  expect([moved, turned, toggled].map(({ startedUnsettled }) => startedUnsettled)).toEqual([
    true,
    true,
    true,
  ]);
  expect({
    moved: moved.published.some(isAbandoned),
    turned: turned.published.some(isAbandoned),
    toggled: toggled.published.some(isAbandoned),
  }).toEqual({ moved: false, turned: false, toggled: false });
  expect({
    moved: moved.scene.editor.snapshot().hover?.placement,
    turnedRot: turned.scene.editor.snapshot().hover?.placement?.pose.rot,
    toggled: toggled.published
      .slice(toggled.published.findIndex((hover) => hover?.mode === "precise"))
      .every((hover) => hover?.mode === "precise" && hover.settled),
  }).toEqual({ moved: awayHover, turnedRot: 1, toggled: true });
  expect(left).toEqual({ startedUnsettled: true, hover: null, ghostMoved: false });
}, 240_000);

it("restarts an unsettled assist search when an import's studs land under it, and settles on the hover it had before they landed", async () => {
  const whole = await setTwoStudsIntoPendingImport();
  whole.editor.pointerMove(0, 0);
  const before = (await settledHover(whole.editor, whole.frame))?.placement;
  whole.importer.release();
  const sliced = await setTwoStudsIntoPendingImport();
  const atLanding: Array<boolean | undefined> = [];
  const clock = slowClock();
  try {
    sliced.editor.pointerMove(0, 0);
    const startedUnsettled = sliced.editor.snapshot().hover?.placement?.settled === false;
    sliced.editor.subscribe(() => {
      const { studChecks, hover } = sliced.editor.snapshot();
      if (studChecks === 0) atLanding.push(hover?.placement?.settled);
    });
    sliced.importer.release();
    while (sliced.editor.snapshot().studChecks > 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await framesToSettle(sliced.editor, sliced.frame);
    const after = sliced.editor.snapshot().hover?.placement;

    expect({ startedUnsettled, restarted: atLanding[0] }).toEqual({
      startedUnsettled: true,
      restarted: false,
    });
    expect(after).toEqual(before);
    expect(before).toMatchObject({ settled: true, accepted: true, magnetised: true });
  } finally {
    clock.mockRestore();
  }
}, 240_000);

it("constructs no typed array once warm while hovers slice, settle and publish, refusals named included", async () => {
  const { editor, backend, frame } = await setTwoStudsIntoSet();
  const sweep = async () => {
    for (let x = 0; x <= 1_400; x += 20) {
      backend.aim(x, 320);
      editor.pointerMove(0, 0);
      await settledHover(editor, frame);
    }
  };
  await sweep();
  const refusals = () => (editor.snapshot().hover?.refusal ? 1 : 0);
  let refused = 0;
  const constructed = await typedArraysConstructedDuring(async () => {
    for (let x = 0; x <= 1_400; x += 20) {
      backend.aim(x, 320);
      editor.pointerMove(0, 0);
      await settledHover(editor, frame);
      refused += refusals();
    }
  });

  expect({ constructed, refused: refused > 0 }).toEqual({ constructed: 0, refused: true });
}, 240_000);

it("publishes the assist radius as the farthest lattice pose within 32 px at the cursor, never under one stud nor over the custom pair's 60 LDU basin", async () => {
  const { editor, backend } = await startEditor([]);
  await chosen(editor, BASEPLATE);
  const viewWidthPx = 640;
  const thirtyTwoPxIn = (ldu: number) => (ldu * viewWidthPx) / 2 / 32;
  const radius = (lduPer32Px: number) => {
    backend.viewHalfWidthLdu = thirtyTwoPxIn(lduPer32Px);
    backend.aim(0, 0);
    editor.pointerMove(0, 0);
    return editor.snapshot().hover?.placement?.assistNeighbourhood;
  };

  const [capped, within, floored] = [radius(100), radius(44), radius(5)];

  expect({ capped, floored, withinCells: within?.cells, withinPlates: within?.plates }).toEqual({
    capped: { ldu: 60, cells: 3, plates: 7 },
    floored: { ldu: 20, cells: 1, plates: 2 },
    withinCells: 3,
    withinPlates: 5,
  });
  expect(within?.ldu).toBeCloseTo(Math.hypot(2 * STUD_LDU, 2 * PLATE_LDU), 12);
}, 120_000);

const ZOOM_INSIDE_THE_ASSIST_CLAMP_LOG = -1.2;
const SUB_CELL_OFFSETS_PX: ReadonlyArray<readonly [number, number]> = [
  [0, 2],
  [0, -2],
  [2, 0],
  [-2, 0],
  [2, 2],
  [-2, -2],
];
const NDC_PER_PX_X = 2 / 640;
const NDC_PER_PX_Y = 2 / 480;

function orbitCameraAt(x: number, z: number, zoomLog: number): ViewCamera {
  const camera = new ViewCamera(CAMERA_FOV_DEGREES);
  camera.resize(640, 480);
  camera.step(0);
  camera.setMode("orbit");
  camera.step(1);
  camera.step(5_000);
  camera.zoomAtSafeCentre(zoomLog);
  camera.step(10_000);
  camera.jumpTo(x, z);
  camera.step(15_000);
  return camera;
}

it("keeps the hover and never restarts its search while the pointer moves within one stud cell at a fixed zoom", async () => {
  const scene = await setTwoStudsIntoSet();
  const { editor, backend, frame } = scene;
  backend.camera = orbitCameraAt(scene.twoStudsIn, 320, ZOOM_INSIDE_THE_ASSIST_CLAMP_LOG);
  editor.pointerMove(0, 0);
  await framesToSettle(editor, frame);
  const start = editor.snapshot().hover;
  const settled = start?.placement ?? null;
  const published = publishedHovers(editor);
  const cells = new Set<string>([`${start?.x},${start?.z}`]);
  const clock = slowClock();
  try {
    for (const [rightPx, upPx] of SUB_CELL_OFFSETS_PX) {
      editor.pointerMove(rightPx * NDC_PER_PX_X, upPx * NDC_PER_PX_Y);
      const hover = editor.snapshot().hover;
      cells.add(`${hover?.x},${hover?.z}`);
      await frame();
    }
  } finally {
    clock.mockRestore();
  }
  const reach = settled?.assistNeighbourhood.ldu ?? 0;

  expect({ cells: cells.size, insideTheClamp: reach > STUD_LDU && reach < 3 * STUD_LDU }).toEqual({
    cells: 1,
    insideTheClamp: true,
  });
  expect({
    published: published.length > 0,
    allTheSettledHover: published.every((hover) => hover === settled),
  }).toEqual({ published: true, allTheSettledHover: true });
}, 240_000);

it("counts Technic, side-stud and track votes only where those finders propose a pose, over real modulars, a module and a set with track", async () => {
  const fireBrigade = "omr:10190-1";
  const petShop = "omr:10218-1";
  const { editor, backend, catalog, container } = await startEditor([
    PLAIN_MODULE_MODEL,
    PLACEABLE_SET,
    "10190-1",
    "10218-1",
  ]);
  for (const item of [PLAIN_MODULE, SET, fireBrigade, petShop])
    await loadCatalogItem(catalog, item);
  const place = placer(editor, backend);
  await place(PLAIN_MODULE, 320, 320);
  await place(fireBrigade, 960, 320);
  await place(SET, 320, 1600);
  const solver = container.get(CONNECTION_SOLVER);
  const search = container.get(PLACEMENT_SEARCH);
  const tables = container.get(CONNECTOR_TABLES);
  const proposals = new CandidatePoses();
  const reach = { cells: 3, plates: 7, turns: 4 };
  const missed: string[] = [];
  let voted = 0;
  const held: ReadonlyArray<readonly [string, number, number, number]> = [
    [petShop, 1600, 320, 0],
    [petShop, 1300, 320, 0],
    [SET, 320, 320, 4],
    [SET, 320, 1600 + 980, 0],
  ];
  for (const [item, x, z, yPlates] of held) {
    const placeable = await loadCatalogItem(catalog, item);
    const loaded = await tables.load(placeable);
    const model = search.model(loaded.tables, placeable.partTransforms, []);
    solver.proposeMates(model, { x, z, yPlates, rot: 0, ...reach }, proposals);
    const proposed = new Set<string>();
    for (let q = 0; q < proposals.count; q++) {
      proposed.add(
        `${proposals.x[q]},${proposals.z[q]},${proposals.yPlates[q]},${proposals.rot[q]}`,
      );
    }
    for (let rot = 0; rot < reach.turns; rot++) {
      for (let dy = -reach.plates; dy <= reach.plates; dy++) {
        if (yPlates + dy < 0) continue;
        for (let i = -reach.cells; i <= reach.cells; i++) {
          for (let j = -reach.cells; j <= reach.cells; j++) {
            const pose = { x: x + i * 20, z: z + j * 20, yPlates: yPlates + dy, rot };
            if (solver.proposalVotes(model, pose) === 0) continue;
            voted++;
            const key = `${pose.x},${pose.z},${pose.yPlates},${pose.rot}`;
            if (!proposed.has(key)) missed.push(`${item} ${key}`);
          }
        }
      }
    }
  }

  expect({ missed, votedSomewhere: voted > 0 }).toEqual({ missed: [], votedSomewhere: true });
}, 600_000);

it("proposes on the stud lattice exactly the lattice poses of the full slot walk, one slot per slice, a held Technic hole's facade pin among the side studs and bars included", async () => {
  const marketStreet = "omr:10190-1";
  const petShop = "omr:10218-1";
  const { editor, backend, catalog, container } = await startEditor(["10190-1", "10218-1"]);
  for (const item of [marketStreet, petShop]) await loadCatalogItem(catalog, item);
  await placer(editor, backend)(marketStreet, 0, 0);
  const sparse = container.get(SPARSE_CONNECTOR_FINDER);
  const solver = container.get(CONNECTION_SOLVER);
  const search = container.get(PLACEMENT_SEARCH);
  const shapes = container.get(SNAP_SHAPES);
  const placeable = await loadCatalogItem(catalog, petShop);
  const loaded = await container.get(CONNECTOR_TABLES).load(placeable);
  const model = search.model(loaded.tables, placeable.partTransforms, []);
  const full = new CandidatePoses();
  const lattice = new CandidatePoses();
  const report = new MateReport();
  const progress = new ProposalProgress();
  const differing: string[] = [];
  let technicMates = 0;
  let slices = 0;
  for (const x of [600, 640, 680]) {
    const window = { x, z: 0, yPlates: 0, rot: 0, cells: 3, plates: 7, turns: 4 };
    sparse.propose(model, window, full);
    progress.restart();
    while (!sparse.proposeOnLattice(model, window, lattice, progress, 1)) slices++;
    const walked = latticeKeys(full, x, 0);
    const indexed = latticeKeys(lattice, x, 0);
    for (const key of walked) if (!indexed.has(key)) differing.push(`missing ${key}`);
    for (const key of indexed) if (!walked.has(key)) differing.push(`extra ${key}`);
    for (const key of indexed) {
      const [px = 0, pz = 0, yPlates = 0, rot = 0] = key.split(",").map(Number);
      solver.partMates(model, { x: px, z: pz, yPlates, rot }, report);
      for (const mate of mateCounts(report, shapes, new Set(), () => null)) {
        const flaredPartner = mate.partnerKinds.some((kind) =>
          kind.sections.some((section) => section.profile === "flare"),
        );
        if (mate.kind.gender === "female" && flaredPartner) technicMates += mate.connectors;
      }
    }
  }

  expect({ differing, technicMates: technicMates > 0, sliced: slices > 0 }).toEqual({
    differing: [],
    technicMates: true,
    sliced: true,
  });
}, 600_000);

it("refuses to delete a custom terrain module while a set rests on it, names the set, and deletes it once the set is gone", async () => {
  const { editor, backend, catalog } = await startEditor([PLAIN_MODULE_MODEL, PLACEABLE_SET]);
  await loadCatalogItem(catalog, PLAIN_MODULE);
  await loadCatalogItem(catalog, SET);
  const place = placer(editor, backend);
  await place(PLAIN_MODULE, 320, 320);
  await place(SET, 320, 320);
  const raised = posesOf(editor);
  expect(selectAt(editor, backend, 20, 20)?.item).toBe(PLAIN_MODULE);
  editor.deleteSelection(0);
  const refused = {
    poses: posesOf(editor),
    refusal: editor.snapshot().selectionRefusal,
    tone: toolHints(editor.snapshot()).tone,
  };
  expect(selectAt(editor, backend, 320, 320)?.item).toBe(SET);
  editor.deleteSelection(0);
  expect(selectAt(editor, backend, 20, 20)?.item).toBe(PLAIN_MODULE);
  editor.deleteSelection(0);

  expect(raised.some((pose) => pose.startsWith(SET) && !pose.endsWith(" y0"))).toBe(true);
  expect({ refused, left: editor.snapshot().placements }).toEqual({
    refused: {
      poses: raised,
      refusal: expect.stringContaining(`${PLACEABLE_SET} Level Crossing (2010) rests on it`),
      tone: "warn",
    },
    left: 0,
  });
}, 120_000);

it.each([
  {
    name: "a set straddling two custom terrain modules loses one of them",
    lay: [
      [PLAIN_MODULE, 320, 320],
      [PLAIN_MODULE, 960, 320],
      [SET, 640, 320],
    ],
    remove: [20, 20],
  },
  {
    name: "a 3811 under a set at the ground plane is deleted",
    lay: [
      [BASEPLATE, 0, 0],
      [SET, 0, 0],
    ],
    remove: [300, 300],
  },
] as const)(
  "deletes the support when $name, since the set keeps its resting height",
  async ({ lay, remove }) => {
    const { editor, backend, catalog } = await startEditor([PLAIN_MODULE_MODEL, PLACEABLE_SET]);
    await loadCatalogItem(catalog, PLAIN_MODULE);
    await loadCatalogItem(catalog, SET);
    const place = placer(editor, backend);
    for (const [item, x, z] of lay) await place(item, x, z);
    const setPose = () => posesOf(editor).find((pose) => pose.startsWith(SET));
    const before = setPose();
    selectAt(editor, backend, remove[0], remove[1]);
    editor.deleteSelection(0);

    expect({ placements: editor.snapshot().placements, set: setPose() }).toEqual({
      placements: lay.length - 1,
      set: before,
    });
  },
  120_000,
);

const USER_ROW = "baseplate-row";
const HELD_ROW = `omr:${USER_ROW}`;

type Ground = readonly [number, number];

function ndcOf([x, z]: Ground): Ground {
  return [x / NDC_SPAN_LDU, -z / NDC_SPAN_LDU];
}

function dragGroup(editor: IEditor, backend: HeadlessBackend, from: Ground, to: Ground) {
  backend.aim(...from);
  const kind = editor.selectDragStart(0, 0, false);
  backend.aim(...to);
  editor.pointerMove(0, 0);
  editor.selectDragMove(0, 0);
  const shown = { gesture: editor.snapshot().gesture, ghost: backend.ghost };
  editor.selectDragEnd(0, 0, 0);
  return { kind, ...shown };
}

function boxSelect(
  editor: IEditor,
  backend: HeadlessBackend,
  corner: Ground,
  opposite: Ground,
  additive = false,
) {
  editor.chooseItem(null);
  backend.aim(0, 0);
  const kind = editor.selectDragStart(...ndcOf(corner), additive);
  editor.selectDragMove(...ndcOf(opposite));
  const inside = editor.snapshot().gesture;
  editor.selectDragEnd(...ndcOf(opposite), 0);
  return { kind, inside, selected: selectedItems(editor), outlined: backend.selectionBoxes };
}

function toggleAt(editor: IEditor, backend: HeadlessBackend, at: Ground) {
  backend.aim(...at);
  editor.toggleSelected(0, 0);
  return selectedItems(editor);
}

function selectedItems(editor: IEditor): ReadonlyArray<string> {
  return (editor.snapshot().selection?.members ?? []).map((member) => member.item).toSorted();
}

function groupMoveOutcome(editor: IEditor) {
  const { lastRefusal } = editor.snapshot();
  return { ...editOutcome(editor), refusedAt: lastRefusal ? [lastRefusal.x, lastRefusal.z] : null };
}

function editOutcome(editor: IEditor) {
  const { selectionRefusal, history } = editor.snapshot();
  return { poses: posesOf(editor), refusal: selectionRefusal, undoDepth: history.undoDepth };
}

async function rowBesideBaseplate() {
  const started = await startEditor([USER_ROW], new BundleDirectoryFetcher(), [USER_ROW]);
  await loadCatalogItem(started.catalog, HELD_ROW);
  return started;
}

function rowBetweenPlates(poses: ReadonlyArray<string>, refusal: unknown = null) {
  return { poses, refusal, undoDepth: 4, turns: [0, 0, 0], pivotStuds: { x: 32, z: 0 } };
}

describe("selection groups", () => {
  it("sets a user's model's position in studs and its rotation from the properties panel through placement, refusing a collision, each edit one undo step, and moves a group by the pivot it turns about, kept through a turn, a typed move and a drag", async () => {
    const { editor, backend } = await rowBesideBaseplate();
    const place = placer(editor, backend);
    await place(BASEPLATE, 0, 0);
    await place(BASEPLATE, 1300, 0);
    await place(HELD_ROW, 640, 2000);
    expect(selectAt(editor, backend, 640, 2000)?.item).toBe(HELD_ROW);
    const outcome = () => ({
      ...editOutcome(editor),
      turns: turnsOf(editor),
      pivotStuds: editor.snapshot().selection?.pivotStuds,
    });
    const start = outcome();

    editor.moveSelectionTo(32, 0, 0);
    const between = outcome();
    editor.moveSelectionTo(31.5, 0, 0);
    editor.moveSelectionTo(2 ** 27, 0, 0);
    const offLatticeOrWorld = outcome();
    editor.moveSelectionTo(31, 0, 0);
    const oneIn = outcome();
    editor.turnSelectedModelTo(1, 0);
    const quarter = outcome();
    editor.turnSelectedModelTo(3, 0);
    const threeQuarters = outcome();
    editor.turnSelectedModelTo(2, 0);
    const half = outcome();
    editor.turnSelectedModelTo(0, 0);
    const back = outcome();
    const undone = [0, 1, 2].map(() => {
      editor.undo(0);
      return { poses: posesOf(editor), turns: turnsOf(editor) };
    });
    boxSelect(editor, backend, [-400, -400], [1700, 400]);
    editor.turnSelectedModelTo(1, 0);
    const group = outcome();
    editor.rotate(0, 1);
    const groupTurned = outcome();
    editor.moveSelectionTo(33, 10, 0);
    const groupMoved = outcome();
    dragGroup(editor, backend, [660, 860], [860, 860]);
    const groupDragged = outcome();

    const plates = [`${BASEPLATE} 0,0 y0`, `${BASEPLATE} 1300,0 y0`];
    const betweenPoses = [...plates, `${HELD_ROW} 640,0 y0`].toSorted();
    expect({
      start,
      between,
      oneIn,
      offLatticeOrWorld,
      quarter,
      threeQuarters,
      half,
      back,
      undone,
      group,
      groupTurned,
      groupMoved,
      groupDragged,
    }).toEqual({
      start: {
        poses: [...plates, `${HELD_ROW} 640,2000 y0`].toSorted(),
        refusal: null,
        undoDepth: 3,
        turns: [0, 0, 0],
        pivotStuds: { x: 32, z: 100 },
      },
      between: rowBetweenPlates(betweenPoses),
      oneIn: rowBetweenPlates(
        betweenPoses,
        expect.stringMatching(new RegExp(`^Can't move it there\\. .*${OVERLAP}`, "u")),
      ),
      offLatticeOrWorld: rowBetweenPlates(betweenPoses),
      quarter: rowBetweenPlates(
        betweenPoses,
        expect.stringMatching(new RegExp(`^Can't turn to 90°\\. .*${OVERLAP}`, "u")),
      ),
      threeQuarters: rowBetweenPlates(
        betweenPoses,
        expect.stringMatching(new RegExp(`^Can't turn to 270°\\. .*${OVERLAP}`, "u")),
      ),
      half: { ...rowBetweenPlates(betweenPoses), undoDepth: 5, turns: [0, 0, 2] },
      back: { ...rowBetweenPlates(betweenPoses), undoDepth: 6 },
      undone: [
        { poses: betweenPoses, turns: [0, 0, 2] },
        { poses: betweenPoses, turns: [0, 0, 0] },
        { poses: start.poses, turns: [0, 0, 0] },
      ],
      group: { ...start, pivotStuds: { x: 33, z: 0 } },
      groupTurned: {
        poses: [
          `${BASEPLATE} 660,660 y0`,
          `${BASEPLATE} 660,-640 y0`,
          `${HELD_ROW} 640,2000 y0`,
        ].toSorted(),
        refusal: null,
        undoDepth: 4,
        turns: [0, 1, 1],
        pivotStuds: { x: 33, z: 0 },
      },
      groupMoved: {
        poses: [
          `${BASEPLATE} 660,860 y0`,
          `${BASEPLATE} 660,-440 y0`,
          `${HELD_ROW} 640,2000 y0`,
        ].toSorted(),
        refusal: null,
        undoDepth: 5,
        turns: [0, 1, 1],
        pivotStuds: { x: 33, z: 10 },
      },
      groupDragged: {
        poses: [
          `${BASEPLATE} 860,860 y0`,
          `${BASEPLATE} 860,-440 y0`,
          `${HELD_ROW} 640,2000 y0`,
        ].toSorted(),
        refusal: null,
        undoDepth: 6,
        turns: [0, 1, 1],
        pivotStuds: { x: 43, z: 10 },
      },
    });
  }, 120_000);

  it("turns a model from the properties panel about the origin R turns it on, where 10190-1's overhang puts its footprint's lattice centre a stud away", async () => {
    const overhanging = "10190-1";
    const held = `omr:${overhanging}`;
    const { editor, backend, catalog } = await startEditor(
      [overhanging],
      new BundleDirectoryFetcher(),
      [],
    );
    await loadCatalogItem(catalog, held);
    await placer(editor, backend)(held, 0, 0);
    const selected = selectAt(editor, backend, 0, 0);
    if (!selected) throw new Error(`${held} was not selected`);
    const centre = [
      nearestStud((selected.box.minX + selected.box.maxX) / 2),
      nearestStud((selected.box.minZ + selected.box.maxZ) / 2),
    ];

    const turned = [1, 3, 2, 0].map((rot) => {
      editor.turnSelectedModelTo(rot, 0);
      return { ...editOutcome(editor), turns: turnsOf(editor) };
    });

    expect(centre).not.toEqual([0, 0]);
    expect(turned).toEqual(
      [1, 3, 2, 0].map((rot, step) => ({
        poses: [`${held} 0,0 y0`],
        refusal: null,
        undoDepth: step + 2,
        turns: [rot],
      })),
    );
  }, 120_000);

  it("drags a user's model through placement: it lands flush beside a 3811, is refused one stud in, shows each pose as it goes, and Esc leaves it where it was", async () => {
    const { editor, backend } = await rowBesideBaseplate();
    const place = placer(editor, backend);
    await place(BASEPLATE, 0, 0);
    await place(HELD_ROW, 1280, 0);
    expect(selectAt(editor, backend, 1280, 0)?.item).toBe(HELD_ROW);
    const before = editOutcome(editor);

    const flush = dragGroup(editor, backend, [1280, 0], [640, 0]);
    const landed = { ...editOutcome(editor), undo: editor.snapshot().history.undo };
    const oneIn = dragGroup(editor, backend, [640, 0], [620, 0]);
    const refused = editOutcome(editor);
    backend.aim(640, 0);
    editor.selectDragStart(0, 0, false);
    backend.aim(1600, 0);
    editor.selectDragMove(0, 0);
    editor.cancelGesture();
    editor.selectDragEnd(0, 0, 0);
    const cancelled = { ...editOutcome(editor), gesture: editor.snapshot().gesture };
    editor.undo(0);

    expect({ flush, landed, oneIn, refused, cancelled, undone: posesOf(editor) }).toEqual({
      flush: {
        kind: "move",
        gesture: {
          kind: "move",
          models: 1,
          pieces: 0,
          trains: 0,
          dx: -640,
          dz: 0,
          refusal: null,
          opensJoins: 0,
          trackJoins: 0,
          placement: expect.objectContaining({
            pose: { x: 640, z: 0, yPlates: 0, rot: 0 },
            accepted: true,
            magnetised: false,
          }),
          leaves: [],
        },
        ghost: { x: 640, z: 0, rot: 0 },
      },
      landed: {
        poses: [`${BASEPLATE} 0,0 y0`, `${HELD_ROW} 640,0 y0`],
        refusal: null,
        undoDepth: before.undoDepth + 1,
        undo: "move",
      },
      oneIn: {
        kind: "move",
        gesture: expect.objectContaining({ dx: -20, refusal: expect.stringContaining(OVERLAP) }),
        ghost: { x: 620, z: 0, rot: 0 },
      },
      refused: {
        poses: landed.poses,
        refusal: expect.stringMatching(new RegExp(`^Can't move it there\\. .*${OVERLAP}`, "u")),
        undoDepth: before.undoDepth + 1,
      },
      cancelled: {
        poses: landed.poses,
        refusal: null,
        undoDepth: before.undoDepth + 1,
        gesture: null,
      },
      undone: before.poses,
    });
  }, 120_000);

  it("nudges the selection one stud per press through placement, each its own undo step, and leaves the arrows to the camera with nothing selected", async () => {
    const { editor, backend } = await rowBesideBaseplate();
    const place = placer(editor, backend);
    await place(BASEPLATE, 0, 0);
    await place(HELD_ROW, 680, 0);
    expect(selectAt(editor, backend, 680, 0)?.item).toBe(HELD_ROW);
    const nudgeOffered = commandEnabled("nudge-left", editor.snapshot());
    const before = editOutcome(editor);

    editor.moveSelectionBy(-20, 0, 0);
    const oneStud = editOutcome(editor);
    editor.moveSelectionBy(-20, 0, 0);
    const flush = editOutcome(editor);
    editor.moveSelectionBy(-20, 0, 0);
    const oneIn = editOutcome(editor);
    editor.undo(0);
    const undoneOnce = posesOf(editor);
    editor.chooseItem(null);

    expect({ nudgeOffered, oneStud, flush, oneIn, undoneOnce }).toEqual({
      nudgeOffered: true,
      oneStud: {
        poses: [`${BASEPLATE} 0,0 y0`, `${HELD_ROW} 660,0 y0`],
        refusal: null,
        undoDepth: before.undoDepth + 1,
      },
      flush: {
        poses: [`${BASEPLATE} 0,0 y0`, `${HELD_ROW} 640,0 y0`],
        refusal: null,
        undoDepth: before.undoDepth + 2,
      },
      oneIn: {
        poses: flush.poses,
        refusal: expect.stringContaining(OVERLAP),
        undoDepth: before.undoDepth + 2,
      },
      undoneOnce: oneStud.poses,
    });
    expect([
      commandEnabled("nudge-left", editor.snapshot()),
      commandEnabled("pan-left", editor.snapshot()),
    ]).toEqual([false, true]);
  }, 120_000);

  it("box-selects whole models, Shift toggles one, and a group drag carries a set riding a selected module but won't leave it behind", async () => {
    const { editor, backend, catalog } = await startEditor([PLAIN_MODULE_MODEL, PLACEABLE_SET]);
    await loadCatalogItem(catalog, PLAIN_MODULE);
    await loadCatalogItem(catalog, SET);
    const place = placer(editor, backend);
    await place(PLAIN_MODULE, 320, 320);
    await place(SET, 320, 320);
    await place(BASEPLATE, -1280, 320);
    const raised = posesOf(editor);
    const setHeight = raised.find((pose) => pose.startsWith(SET))?.split(" y")[1];

    const boxed = boxSelect(editor, backend, [-700, -700], [1340, 1340]);
    const setOut = toggleAt(editor, backend, [320, 320]);
    const alone = dragGroup(editor, backend, [20, 20], [20, 1300]);
    const leftBehind = editOutcome(editor);
    const setBackIn = toggleAt(editor, backend, [320, 320]);
    dragGroup(editor, backend, [20, 20], [20, 1300]);
    const carried = editOutcome(editor);
    editor.undo(0);

    expect({
      boxed,
      setOut,
      alone,
      leftBehind,
      setBackIn,
      carried,
      undone: posesOf(editor),
    }).toEqual({
      boxed: {
        kind: "box",
        inside: { kind: "box", rule: "inside", models: 2, pieces: 0, trains: 0 },
        selected: [PLAIN_MODULE, SET].toSorted(),
        outlined: 2,
      },
      setOut: [PLAIN_MODULE],
      alone: expect.objectContaining({
        kind: "move",
        gesture: expect.objectContaining({ refusal: expect.stringContaining("rests on it") }),
      }),
      leftBehind: {
        poses: raised,
        refusal: expect.stringMatching(/^Can't move it there\. .*rests on it/u),
        undoDepth: 3,
      },
      setBackIn: [PLAIN_MODULE, SET].toSorted(),
      carried: {
        poses: [
          `${BASEPLATE} -1280,320 y0`,
          `${PLAIN_MODULE} 320,1600 y0`,
          `${SET} 320,1600 y${setHeight}`,
        ].toSorted(),
        refusal: null,
        undoDepth: 4,
      },
      undone: raised,
    });
    expect(setHeight).not.toBe("0");
  }, 120_000);

  it("won't delete or move a group out from under a user's brick stacked on it, until the brick is selected too, then deletes all of it in one undo step", async () => {
    const { editor, backend, catalog } = await startEditor(
      [USER_BRICK],
      new BundleDirectoryFetcher(),
      [USER_BRICK],
    );
    await loadCatalogItem(catalog, HELD_BRICK);
    const place = placer(editor, backend);
    await place(HELD_BRICK, 0, 0);
    await place(HELD_BRICK, 0, 0);
    await place(HELD_BRICK, 400, 0);
    const laid = posesOf(editor);
    const stacked = laid.filter((pose) => pose.endsWith(" y0")).length;

    const boxed = boxSelect(editor, backend, [-300, -300], [700, 300]).selected.length;
    const underneath = toggleAt(editor, backend, [0, 0]).length;
    editor.deleteSelection(0);
    const deleteRefused = { ...editOutcome(editor), tone: toolHints(editor.snapshot()).tone };
    const moveRefused = dragGroup(editor, backend, [400, 0], [400, 400]).gesture;
    const withRider = toggleAt(editor, backend, [0, 0]).length;
    editor.deleteSelection(0);
    const deleted = editOutcome(editor);
    editor.undo(0);

    expect({ stacked, boxed, underneath, deleteRefused, moveRefused, withRider, deleted }).toEqual({
      stacked: 2,
      boxed: 3,
      underneath: 2,
      deleteRefused: {
        poses: laid,
        refusal: expect.stringMatching(/^Can't delete\. .*rests on it.*select it too\.$/u),
        undoDepth: 3,
        tone: "warn",
      },
      moveRefused: expect.objectContaining({
        kind: "move",
        refusal: expect.stringContaining("rests on it"),
      }),
      withRider: 3,
      deleted: { poses: [], refusal: null, undoDepth: 4 },
    });
    expect({ undone: posesOf(editor), reselected: selectedItems(editor).length }).toEqual({
      undone: laid,
      reselected: 3,
    });
  }, 120_000);

  it("turns a group of user's bricks about its lattice centre and back exactly, each turn one undo step, and won't turn one out from under a brick stacked on it", async () => {
    const { editor, backend, catalog } = await startEditor(
      [USER_BRICK],
      new BundleDirectoryFetcher(),
      [USER_BRICK],
    );
    await loadCatalogItem(catalog, HELD_BRICK);
    editor.setPlacementMode("precise");
    const place = placer(editor, backend);
    await place(HELD_BRICK, 0, 0);
    await place(HELD_BRICK, 100, 0);
    const laid = { poses: posesOf(editor), turns: turnsOf(editor) };

    boxSelect(editor, backend, [-300, -300], [400, 300]);
    const pivot = selectionPivot(editor);
    editor.rotate(0, 1);
    const turned = { ...editOutcome(editor), turns: turnsOf(editor) };
    editor.rotate(0, -1);
    const back = { ...editOutcome(editor), turns: turnsOf(editor) };
    editor.undo(0);
    editor.undo(0);
    const undone = posesOf(editor);
    await place(HELD_BRICK, 100, 0);
    boxSelect(editor, backend, [-300, -300], [400, 300]);
    toggleAt(editor, backend, [100, 0]);
    editor.rotate(0, 1);
    const underRider = editOutcome(editor);

    expect({ turned, back, undone, underRider }).toEqual({
      turned: {
        poses: laid.poses.map((pose) => turnedPose(pose, pivot)).toSorted(),
        refusal: null,
        undoDepth: 3,
        turns: [1, 1],
      },
      back: { poses: laid.poses, refusal: null, undoDepth: 4, turns: laid.turns },
      undone: laid.poses,
      underRider: {
        poses: [...laid.poses, `${HELD_BRICK} 100,0 y3`].toSorted(),
        refusal: expect.stringMatching(/^Can't turn the group\. .*rests on it/u),
        undoDepth: 3,
      },
    });
  }, 120_000);

  it("moves a group rigidly at its exact poses, each joined part of it held up only by its own mate outside the group or the table, and names a hit rather than lift it", async () => {
    const raisedPair = async (secondAt: readonly [number, number]) => {
      const started = await startEditor(
        [CABOOSE.slice("omr:".length)],
        new BundleDirectoryFetcher(),
        [USER_BRICK],
      );
      const { editor, backend, catalog } = started;
      await loadCatalogItem(catalog, HELD_BRICK);
      await loadCatalogItem(catalog, CABOOSE);
      editor.setPlacementMode("precise");
      const place = placer(editor, backend);
      for (const [x, z] of [[0, 0], [200, 0], [0, 400], [0, 0], secondAt] as const) {
        await place(HELD_BRICK, x, z);
      }
      await place(CABOOSE, 0, 1200);
      return { ...started, laid: posesOf(editor) };
    };
    const apart = await raisedPair([200, 0]);
    selectAt(apart.editor, apart.backend, 0, 0);
    toggleAt(apart.editor, apart.backend, [200, 0]);
    apart.editor.moveSelectionBy(0, 400, 0);
    const oneOverAir = groupMoveOutcome(apart.editor);

    const overCaboose = await raisedPair([200, 0]);
    selectAt(overCaboose.editor, overCaboose.backend, 0, 0);
    toggleAt(overCaboose.editor, overCaboose.backend, [200, 0]);
    overCaboose.editor.moveSelectionBy(0, 1_200, 0);
    const overTheCaboose = groupMoveOutcome(overCaboose.editor);
    const caboose = overCaboose.editor
      .snapshot()
      .catalog.find((item) => item.id === CABOOSE)?.label;

    const joined = await raisedPair([20, 0]);
    selectAt(joined.editor, joined.backend, 50, 0);
    toggleAt(joined.editor, joined.backend, [-30, 0]);
    joined.editor.moveSelectionBy(0, 400, 0);
    const carried = groupMoveOutcome(joined.editor);

    expect({
      apart: apart.laid.filter((pose) => !pose.endsWith(" y0")),
      joined: joined.laid.filter((pose) => !pose.endsWith(" y0")),
    }).toEqual({
      apart: [`${HELD_BRICK} 0,0 y3`, `${HELD_BRICK} 200,0 y3`],
      joined: [`${HELD_BRICK} 0,0 y3`, `${HELD_BRICK} 20,0 y6`],
    });
    expect({ oneOverAir, overTheCaboose, carried }).toEqual({
      oneOverAir: {
        poses: apart.laid,
        refusal: expect.stringMatching(/^Can't move them there\. .*: nothing to rest on/u),
        undoDepth: apart.laid.length,
        refusedAt: [200, 400],
      },
      overTheCaboose: {
        poses: overCaboose.laid,
        refusal: expect.stringContaining(`${OVERLAP} Plate 2 x 8 in ${caboose ?? ""}`),
        undoDepth: overCaboose.laid.length,
        refusedAt: [0, 1200],
      },
      carried: {
        poses: joined.laid
          .map((pose) => pose.replace(" 0,0 y3", " 0,400 y3").replace(" 20,0 y6", " 20,400 y6"))
          .toSorted(),
        refusal: null,
        undoDepth: joined.laid.length + 1,
        refusedAt: null,
      },
    });
  }, 120_000);

  it("copies a group with a user's model and pastes it on the cursor in one undo step, refusing a drop where it would overlap", async () => {
    const { editor, backend } = await rowBesideBaseplate();
    const place = placer(editor, backend);
    await place(BASEPLATE, 0, 0);
    await place(HELD_ROW, 640, 0);
    const laid = posesOf(editor);
    boxSelect(editor, backend, [-400, -1800], [1000, 1800]);
    const box = editor.snapshot().selection?.box;
    if (!box) throw new Error("the box selected nothing");
    const pivot: Ground = [
      nearestStud((box.minX + box.maxX) / 2),
      nearestStud((box.minZ + box.maxZ) / 2),
    ];
    const depth = nearestStud(box.maxZ - box.minZ);
    editor.copySelection();
    const copied = editor.snapshot().clipboard;

    editor.pasteClipboard();
    const ghostParts = backend.ghostInstances;
    backend.aim(pivot[0] + 20, pivot[1]);
    editor.pointerMove(0, 0);
    const overlapping = editor.snapshot().gesture;
    editor.click(0, 0, 0);
    const refusedDrop = { ...editOutcome(editor), gesture: editor.snapshot().gesture?.kind };
    backend.aim(pivot[0], pivot[1] + depth);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    const dropped = { ...editOutcome(editor), selected: selectedItems(editor) };
    editor.undo(0);

    expect(ghostParts).toBeGreaterThan(0);
    expect({ copied, overlapping, refusedDrop, dropped, undone: posesOf(editor) }).toEqual({
      copied: 2,
      overlapping: expect.objectContaining({
        kind: "paste",
        models: 2,
        refusal: expect.stringContaining(OVERLAP),
      }),
      refusedDrop: {
        poses: laid,
        refusal: expect.stringContaining("Can't paste here."),
        undoDepth: 2,
        gesture: "paste",
      },
      dropped: {
        poses: [...laid, ...shiftedPoses(laid, depth)].toSorted(),
        refusal: null,
        undoDepth: 3,
        selected: [BASEPLATE, HELD_ROW].toSorted(),
      },
      undone: laid,
    });
  }, 120_000);
});

const STRAIGHT_PIECE = `${TRACK_PIECE_PREFIX}${NINE_VOLT_STRAIGHT}`;

function pieceCentres(editor: IEditor): ReadonlyArray<string> {
  return (editor.snapshot().selection?.members ?? [])
    .flatMap((member) => (member.kind === "track" ? [`${member.centreX},${member.centreZ}`] : []))
    .toSorted();
}

function groupOutcome(editor: IEditor) {
  const { selectionRefusal, history } = editor.snapshot();
  const { poses, laidTrack, openEnds, joins } = layoutState(editor);
  return {
    poses,
    headings: laidTrack.map((record) => record.heading),
    openEnds,
    joins,
    refusal: selectionRefusal,
    undo: history.undoLabel,
    undoDepth: history.undoDepth,
    selected: selectedItems(editor),
    pieces: pieceCentres(editor),
  };
}

function turnedCentre([x, z]: Ground, [px, pz]: Ground): string {
  return `${px + (z - pz)},${pz - (x - px)}`;
}

function shiftedLayoutPose(pose: string, dx: number, dz: number): string {
  const [ref = "", x = "0", z = "0", yPlates = "0", rot = "0"] = pose.split(" ");
  return `${ref} ${Number(x) + dx} ${Number(z) + dz} ${yPlates} ${rot}`;
}

function turnedLayoutPose(pose: string, pivot: Ground): string {
  const [ref = "", x = "0", z = "0", yPlates = "0", rot = "0"] = pose.split(" ");
  const [turnedX, turnedZ] = turnedCentre([Number(x), Number(z)], pivot).split(",");
  return `${ref} ${turnedX} ${turnedZ} ${yPlates} ${(Number(rot) + 1) % 4}`;
}

function centreOf(at: string): Ground {
  const [x = 0, z = 0] = at.split(",").map(Number);
  return [x, z];
}

async function brickBesideRun() {
  const started = await startEditor([USER_BRICK], new BundleDirectoryFetcher(), [USER_BRICK]);
  await loadCatalogItem(started.catalog, HELD_BRICK);
  started.editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(started.editor, started.backend, [-24 * STUD, 0], [24 * STUD, 0]);
  await placer(started.editor, started.backend)(HELD_BRICK, -320, 400);
  started.editor.chooseItem(null);
  return started;
}

const RUN_PLAN_ORIGIN_CHUNK = -2;

function runPlanMm(ldu: number): number {
  return (ldu - RUN_PLAN_ORIGIN_CHUNK * CHUNK_LDU) / LDU_PER_MM;
}

describe("selection groups with laid track", () => {
  it("shows plan listeners only the track rows a group nudge or delete of a user's brick and laid track leaves", async () => {
    const { editor, backend, container } = await brickBesideRun();
    const plans = container.get(PLAN_SERVICE);
    const planId = plans.createPlan({
      name: "Room",
      roomWidthMm: 4000,
      roomDepthMm: 4000,
      originChunkX: RUN_PLAN_ORIGIN_CHUNK,
      originChunkZ: RUN_PLAN_ORIGIN_CHUNK,
    });
    const openEnds = () =>
      plans
        .issues(planId)
        .filter((issue) => issue.rule === "trackOpenEnd")
        .map((issue) => issue.message);
    let seen: Array<ReadonlyArray<string>> = [];
    plans.subscribe(() => seen.push(openEnds()));
    boxSelect(editor, backend, [-520, -200], [520, 500]);
    const before = openEnds();
    seen = [];
    editor.moveSelectionBy(0, STUD, 0);
    const nudged = { seen, rows: openEnds() };
    seen = [];
    editor.deleteSelection(0);

    const runEnds = (zLdu: number) => [
      `Open end at (${runPlanMm(-24 * STUD)} mm, ${runPlanMm(zLdu)} mm) on Train Track 9V Straight #1`,
      `Open end at (${runPlanMm(24 * STUD)} mm, ${runPlanMm(zLdu)} mm) on Train Track 9V Straight #3`,
    ];

    expect(before).toEqual(runEnds(0));
    expect(nudged.seen).toEqual([runEnds(STUD)]);
    expect(nudged.rows).toEqual(runEnds(STUD));
    expect(seen).toEqual([[]]);
  }, 120_000);

  it("box-selects a user's brick with laid track, nudges, turns and deletes them as one undo step each that redo repeats, and pulls a piece off its join like real track, which undo joins again", async () => {
    const { editor, backend } = await brickBesideRun();
    const laid = groupOutcome(editor);

    const partial = boxSelect(editor, backend, [-520, -200], [-140, 500]);
    const partialPieces = pieceCentres(editor);
    editor.moveSelectionBy(-STUD, 0, 0);
    const pulledOff = groupOutcome(editor);
    editor.undo(0);
    const rejoined = groupOutcome(editor);

    const whole = boxSelect(editor, backend, [-520, -200], [520, 500]);
    const wholeTitle = toolHints(editor.snapshot()).title;
    const before = groupOutcome(editor);
    editor.moveSelectionBy(0, STUD, 0);
    const nudged = groupOutcome(editor);
    editor.undo(0);
    const nudgeUndone = groupOutcome(editor);
    editor.redo(0);
    const nudgeRedone = groupOutcome(editor);
    const pivot = selectionPivot(editor);
    editor.rotate(0, 1);
    const turned = groupOutcome(editor);
    editor.undo(0);
    const turnUndone = groupOutcome(editor);
    editor.redo(0);
    const turnRedone = groupOutcome(editor);
    editor.rotate(0, -1);
    const turnedBack = groupOutcome(editor);
    editor.deleteSelection(0);
    const deleted = groupOutcome(editor);
    editor.undo(0);
    const deleteUndone = groupOutcome(editor);
    editor.redo(0);
    const deleteRedone = groupOutcome(editor);

    const partialSelected = { ...laid, selected: partial.selected, pieces: partialPieces };
    expect({ partial, pulledOff, rejoined }).toEqual({
      partial: {
        kind: "box",
        inside: { kind: "box", rule: "inside", models: 1, pieces: 1, trains: 0 },
        selected: [HELD_BRICK, STRAIGHT_PIECE].toSorted(),
        outlined: 2,
      },
      pulledOff: {
        ...partialSelected,
        poses: laid.poses.map((pose) => pose.replace(" -320 400 ", " -340 400 ")),
        openEnds: 4,
        joins: 1,
        undo: "move",
        undoDepth: laid.undoDepth + 1,
        pieces: partialPieces.map((at) => {
          const [x, z] = centreOf(at);
          return `${x - STUD},${z}`;
        }),
      },
      rejoined: partialSelected,
    });
    expect(whole.selected).toEqual([HELD_BRICK, STRAIGHT_PIECE, STRAIGHT_PIECE, STRAIGHT_PIECE]);
    expect(wholeTitle).toBe("1 model and 3 track pieces selected");
    expect(laid.joins).toBe(2);
    expect({ nudged, nudgeUndone, nudgeRedone }).toEqual({
      nudged: {
        ...before,
        poses: before.poses.map((pose) => pose.replace(" -320 400 ", " -320 420 ")),
        undo: "move",
        undoDepth: before.undoDepth + 1,
        pieces: before.pieces.map((at) => {
          const [x, z] = centreOf(at);
          return `${x},${z + STUD}`;
        }),
      },
      nudgeUndone: before,
      nudgeRedone: nudged,
    });
    expect({ turned, turnUndone, turnRedone }).toEqual({
      turned: {
        ...nudged,
        poses: nudged.poses.map((pose) => turnedLayoutPose(pose, pivot)).toSorted(),
        headings: nudged.headings.map((heading) => (heading + ZETA16_ORDER - 4) % ZETA16_ORDER),
        undo: "rotate",
        undoDepth: nudged.undoDepth + 1,
        pieces: nudged.pieces.map((at) => turnedCentre(centreOf(at), pivot)).toSorted(),
      },
      turnUndone: nudged,
      turnRedone: turned,
    });
    expect(turnedBack).toEqual({
      ...nudged,
      undo: "rotate",
      undoDepth: turned.undoDepth + 1,
    });
    expect({ deleted, deleteUndone, deleteRedone }).toEqual({
      deleted: {
        poses: [],
        headings: [],
        openEnds: 0,
        joins: 0,
        refusal: null,
        undo: "delete",
        undoDepth: turnedBack.undoDepth + 1,
        selected: [],
        pieces: [],
      },
      deleteUndone: turnedBack,
      deleteRedone: deleted,
    });
  }, 120_000);

  it("undoes a group's delete, turn and nudge one after another back to where it was laid, the group selected at each step", async () => {
    const { editor, backend } = await brickBesideRun();
    boxSelect(editor, backend, [-520, -200], [520, 500]);
    const laid = groupOutcome(editor);
    editor.moveSelectionBy(0, STUD, 0);
    const nudged = groupOutcome(editor);
    editor.rotate(0, 1);
    const turned = groupOutcome(editor);
    editor.deleteSelection(0);
    const undone = [1, 2, 3].map(() => {
      editor.undo(0);
      return groupOutcome(editor);
    });

    expect(undone).toEqual([turned, nudged, laid]);
  }, 120_000);

  it("says how many joins with unselected track a held move or turn of a user's own track model and a laid piece would open, still moves them and undoes it, and counts nothing for a held piece that joins the run again elsewhere", async () => {
    const { editor, backend } = await startImportingEditor();
    const file = await importUserFile(
      editor,
      "my-9v-run.ldr",
      userRoadFile("my-9v-run.ldr", [
        "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
        "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      ]),
    );
    await placer(editor, backend)(file, 0, 0);
    trackDrawer(editor, backend)([ONE_STRAIGHT_LDU, 0], [3 * ONE_STRAIGHT_LDU, 0]);
    trackDrawer(editor, backend)([-ONE_STRAIGHT_LDU, 0], [-3 * ONE_STRAIGHT_LDU, 0]);
    editor.chooseItem(null);
    const laid = groupOutcome(editor);
    const held = (from: Ground, to: Ground, turn: boolean) => {
      backend.aim(...from);
      editor.selectDragStart(0, 0, false);
      backend.aim(...to);
      editor.pointerMove(0, 0);
      editor.selectDragMove(0, 0);
      if (turn) editor.rotate(0, 1);
      return toolHints(editor.snapshot()).detail;
    };

    boxSelect(
      editor,
      backend,
      [-ONE_STRAIGHT_LDU - STUD, -5 * STUD],
      [2 * ONE_STRAIGHT_LDU + STUD, 5 * STUD],
    );
    const selected = selectedItems(editor);
    const moving = held([0, 0], [0, 16 * STUD], false);
    editor.cancelGesture();
    const turning = held([0, 0], [0, 16 * STUD], true);
    editor.cancelGesture();
    held([0, 0], [0, 16 * STUD], false);
    editor.selectDragEnd(0, 0, 0);
    const moved = groupOutcome(editor);
    editor.undo(0);
    const undone = groupOutcome(editor);

    const east: Ground = [2.5 * ONE_STRAIGHT_LDU, 0];
    expect(selectAt(editor, backend, ...east)?.item).toBe(STRAIGHT_PIECE);
    const rejoining = held(east, [east[0] - 6 * ONE_STRAIGHT_LDU, 0], false);
    editor.cancelGesture();
    const elsewhere = held(east, [east[0], 16 * STUD], false);
    editor.cancelGesture();

    expect(selected).toEqual([file, STRAIGHT_PIECE].toSorted());
    expect({ moving, turning }).toEqual({
      moving: "by 0, 16 studs · opens 2 joins",
      turning: expect.stringMatching(/ studs · opens 2 joins$/u),
    });
    expect(moved).toMatchObject({
      joins: (laid.joins ?? 0) - 2,
      openEnds: (laid.openEnds ?? 0) + 4,
      undo: "move",
    });
    expect({ joins: undone.joins, openEnds: undone.openEnds, poses: undone.poses }).toEqual({
      joins: laid.joins,
      openEnds: laid.openEnds,
      poses: laid.poses,
    });
    expect({ rejoining, elsewhere }).toEqual({
      rejoining: `by ${(-6 * ONE_STRAIGHT_LDU) / STUD}, 0 studs · joins 1 track end`,
      elsewhere: "by 0, 16 studs · opens 1 join",
    });
  }, 120_000);

  it("says after an R with nothing held or an arrow-key nudge how many joins with unselected track it opened for a user's own track model, keeps the edit and undoes it, and says nothing when an edit opens none", async () => {
    const { editor, backend } = await startImportingEditor();
    const file = await importUserFile(
      editor,
      "my-9v-run.ldr",
      userRoadFile("my-9v-run.ldr", [
        "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
        "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      ]),
    );
    await placer(editor, backend)(file, 0, 0);
    trackDrawer(editor, backend)([ONE_STRAIGHT_LDU, 0], [3 * ONE_STRAIGHT_LDU, 0]);
    trackDrawer(editor, backend)([-ONE_STRAIGHT_LDU, 0], [-3 * ONE_STRAIGHT_LDU, 0]);
    editor.chooseItem(null);
    const laid = groupOutcome(editor);
    const shown = () => toolHints(editor.snapshot()).detail;
    const counts = () => {
      const { joins, openEnds, poses } = groupOutcome(editor);
      return { joins, openEnds, poses };
    };

    expect(selectAt(editor, backend, 0, 0)?.item).toBe(file);
    editor.rotate(0, 1);
    const turned = { hint: shown(), ...counts() };
    editor.undo(0);
    const turnUndone = counts();

    boxSelect(
      editor,
      backend,
      [-ONE_STRAIGHT_LDU - STUD, -5 * STUD],
      [3 * ONE_STRAIGHT_LDU + STUD, 5 * STUD],
    );
    const selected = selectedItems(editor);
    editor.moveSelectionBy(STUD, 0, 0);
    const nudged = { hint: shown(), ...counts() };
    editor.moveSelectionBy(STUD, 0, 0);
    const nudgedAgain = shown();
    editor.undo(0);
    editor.undo(0);
    const nudgeUndone = { hint: shown(), ...counts() };

    expect(turned).toMatchObject({
      hint: "90° · opens 2 joins",
      joins: (laid.joins ?? 0) - 2,
      openEnds: (laid.openEnds ?? 0) + 4,
    });
    expect(selected).toEqual([file, STRAIGHT_PIECE, STRAIGHT_PIECE].toSorted());
    expect(nudged).toMatchObject({
      hint: "opens 1 join",
      joins: (laid.joins ?? 0) - 1,
      openEnds: (laid.openEnds ?? 0) + 2,
    });
    expect(nudgedAgain).toBeNull();
    const restored = { joins: laid.joins, openEnds: laid.openEnds, poses: laid.poses };
    expect({ turnUndone, nudgeUndone }).toEqual({
      turnUndone: restored,
      nudgeUndone: { hint: null, ...restored },
    });
  }, 120_000);

  it("drags a lone laid piece along its line until it joins the open end exactly, nudges it off that join and back by undo, and pastes a copy of it on the cursor in one undo step", async () => {
    const { editor, backend } = await startEditor([]);
    editor.chooseItem(TRACK_ITEM_ID);
    dragTrack(editor, backend, [-24 * STUD, 0], [-8 * STUD, 0]);
    dragTrack(editor, backend, [8 * STUD, 0], [24 * STUD, 0]);
    editor.chooseItem(null);
    const apart = groupOutcome(editor);
    expect(selectAt(editor, backend, 16 * STUD, 0)?.item).toBe(STRAIGHT_PIECE);

    const slid = dragGroup(editor, backend, [16 * STUD, 0], [0, 0]);
    const joined = groupOutcome(editor);
    editor.moveSelectionBy(STUD, 0, 0);
    const pulled = groupOutcome(editor);
    editor.undo(0);
    const rejoined = groupOutcome(editor);
    editor.copySelection();
    editor.pasteClipboard();
    backend.aim(0, 40 * STUD);
    editor.pointerMove(0, 0);
    const pasting = editor.snapshot().gesture;
    editor.click(0, 0, 0);
    const pasted = groupOutcome(editor);
    editor.undo(0);
    const pasteUndone = groupOutcome(editor);

    expect({ apart: { joins: apart.joins, openEnds: apart.openEnds }, slid }).toEqual({
      apart: { joins: 0, openEnds: 4 },
      slid: {
        kind: "move",
        gesture: {
          kind: "move",
          models: 0,
          pieces: 1,
          trains: 0,
          dx: -16 * STUD,
          dz: 0,
          refusal: null,
          opensJoins: 0,
          trackJoins: 1,
          placement: null,
          leaves: [],
        },
        ghost: { x: -16 * STUD, z: 0, rot: 0 },
      },
    });
    expect({ joined, pulled, rejoined, pasting, pasted, pasteUndone }).toEqual({
      joined: {
        ...apart,
        joins: 1,
        openEnds: 2,
        undo: "move",
        undoDepth: apart.undoDepth + 1,
        selected: [STRAIGHT_PIECE],
        pieces: ["0,0"],
      },
      pulled: {
        ...joined,
        joins: 0,
        openEnds: 4,
        undoDepth: joined.undoDepth + 1,
        pieces: [`${STUD},0`],
      },
      rejoined: joined,
      pasting: expect.objectContaining({ kind: "paste", models: 0, pieces: 1, refusal: null }),
      pasted: {
        ...joined,
        headings: [...joined.headings, ...joined.headings.slice(1)],
        openEnds: 4,
        undo: "place",
        undoDepth: joined.undoDepth + 1,
        pieces: [`0,${40 * STUD}`],
      },
      pasteUndone: { ...joined, selected: [], pieces: [] },
    });
  }, 120_000);

  it("moves a lone laid piece from the properties panel by its centre in studs until it joins the open end, and offers it no model rotation", async () => {
    const { editor, backend } = await startEditor([]);
    editor.chooseItem(TRACK_ITEM_ID);
    dragTrack(editor, backend, [-24 * STUD, 0], [-8 * STUD, 0]);
    dragTrack(editor, backend, [8 * STUD, 0], [24 * STUD, 0]);
    editor.chooseItem(null);
    expect(selectAt(editor, backend, 16 * STUD, 0)?.item).toBe(STRAIGHT_PIECE);
    const pivot = () => editor.snapshot().selection?.pivotStuds;
    const apart = { ...groupOutcome(editor), pivotStuds: pivot() };

    editor.moveSelectionTo(0, 0, 0);
    const joined = { ...groupOutcome(editor), pivotStuds: pivot() };
    editor.turnSelectedModelTo(1, 0);
    const turned = { ...groupOutcome(editor), pivotStuds: pivot() };

    expect({ apart: apart.pivotStuds, joined, turned }).toEqual({
      apart: { x: 16, z: 0 },
      joined: {
        ...apart,
        joins: 1,
        openEnds: 2,
        undo: "move",
        undoDepth: apart.undoDepth + 1,
        pieces: ["0,0"],
        pivotStuds: { x: 0, z: 0 },
      },
      turned: joined,
    });
  }, 120_000);

  it("keeps a selected piece selected through a redo that lifts a piece laid before it", async () => {
    const { editor, backend } = await startEditor([]);
    editor.chooseItem(TRACK_ITEM_ID);
    dragTrack(editor, backend, [-24 * STUD, 0], [24 * STUD, 0]);
    selectAt(editor, backend, -16 * STUD, 0);
    editor.deleteSelection(0);
    editor.undo(0);
    selectAt(editor, backend, 16 * STUD, 0);
    editor.redo(0);

    expect(editor.snapshot().selection?.members).toEqual([
      expect.objectContaining({
        kind: "track",
        item: STRAIGHT_PIECE,
        centreX: 16 * STUD,
        centreZ: 0,
      }),
    ]);
    expect(editor.snapshot().track?.pieces).toBe(2);
  }, 120_000);

  it("nudges a set off the laid track its own track is joined to, moves both together with the join kept, and won't drag them into the module beside them", async () => {
    const { editor, backend, catalog } = await startEditor([PLAIN_MODULE_MODEL, PLACEABLE_SET]);
    await loadCatalogItem(catalog, PLAIN_MODULE);
    await loadCatalogItem(catalog, SET);
    const place = placer(editor, backend);
    await place(PLAIN_MODULE, 0, 1600);
    await place(SET, 0, 0);
    const [end] = editor.dump().trackEnds;
    if (!end) throw new Error(`${SET} carries no open track end`);
    const from: Ground = [nearestStud(end.xLdu), nearestStud(end.zLdu)];
    const outward: Ground = [
      Math.round(Math.cos(end.headingRadians)),
      Math.round(Math.sin(end.headingRadians)),
    ];
    const reach = 16 * STUD;
    editor.chooseItem(TRACK_ITEM_ID);
    dragTrack(editor, backend, from, [from[0] + outward[0] * reach, from[1] + outward[1] * reach]);
    editor.chooseItem(null);
    const joined = groupOutcome(editor);
    const { joins: joinedCount = 0, openEnds: openCount = 0 } = joined;

    const [dx, dz] = [outward[1] * STUD, outward[0] * STUD];
    const [backX, backZ] = [-outward[0] * STUD, -outward[1] * STUD];
    expect(selectAt(editor, backend, 0, 0)?.item).toBe(SET);
    editor.moveSelectionBy(backX, backZ, 0);
    const setAlone = groupOutcome(editor);
    editor.undo(0);
    toggleAt(editor, backend, [
      from[0] + (outward[0] * reach) / 2,
      from[1] + (outward[1] * reach) / 2,
    ]);
    const pair = groupOutcome(editor);
    editor.moveSelectionBy(dx, dz, 0);
    const together = groupOutcome(editor);
    const ontoModule = dragGroup(editor, backend, [0, 0], [0, 1600]).gesture;
    const left = groupOutcome(editor);

    expect(joined.joins).toBeGreaterThan(0);
    expect({ setAlone, together }).toEqual({
      setAlone: {
        ...joined,
        poses: joined.poses.map((pose) =>
          pose.startsWith(`${SET} `) ? shiftedLayoutPose(pose, backX, backZ) : pose,
        ),
        joins: joinedCount - 1,
        openEnds: openCount + 2,
        undo: "move",
        undoDepth: joined.undoDepth + 1,
        selected: [SET],
      },
      together: {
        ...pair,
        poses: pair.poses.map((pose) =>
          pose.startsWith(`${SET} `) ? shiftedLayoutPose(pose, dx, dz) : pose,
        ),
        undo: "move",
        undoDepth: pair.undoDepth + 1,
        pieces: pair.pieces.map((at) => {
          const [x, z] = centreOf(at);
          return `${x + dx},${z + dz}`;
        }),
      },
    });
    expect(pair.selected).toEqual([SET, STRAIGHT_PIECE].toSorted());
    expect(ontoModule).toMatchObject({
      kind: "move",
      refusal: expect.stringContaining(OVERLAP),
    });
    expect({ ...left, refusal: null }).toEqual({ ...together, refusal: null });
  }, 120_000);

  it("won't drag laid track into a user's brick, names the brick, and leaves the track where it was", async () => {
    const { editor, backend } = await brickBesideRun();
    const laid = groupOutcome(editor);
    boxSelect(editor, backend, [-520, -200], [520, 200]);

    const intoBrick = dragGroup(editor, backend, [0, 0], [-320, 400]);
    const left = groupOutcome(editor);

    expect(intoBrick.gesture).toMatchObject({
      kind: "move",
      models: 0,
      pieces: 3,
      refusal: expect.stringMatching(/ would run into .*brick/u),
    });
    expect({ ...left, refusal: null, selected: [], pieces: [] }).toEqual({
      ...laid,
      selected: [],
      pieces: [],
    });
    expect(left.refusal).toMatch(/^Can't move them there\. /u);
  }, 120_000);

  it("drags laid track onto a road plate's roadway as a level crossing reported unsupported, as a stroke lays it, and won't drag it across track it doesn't join", async () => {
    const { editor, backend } = await startEditor([]);
    await placer(editor, backend)(ROAD_STRAIGHT, 0, 0);
    await supportChecked(editor);
    editor.chooseItem(TRACK_ITEM_ID);
    dragTrack(editor, backend, [-24 * STUD, 40 * STUD], [24 * STUD, 40 * STUD]);
    dragTrack(editor, backend, [-24 * STUD, 70 * STUD], [24 * STUD, 70 * STUD]);
    const crossingOf = () => ({
      unsupported: editor.snapshot().track?.unsupported,
      crossings: editor.dump().crossings.length,
    });
    const laid = crossingOf();

    boxSelect(editor, backend, [-26 * STUD, 35 * STUD], [26 * STUD, 45 * STUD]);
    const ontoRoadway = dragGroup(editor, backend, [0, 40 * STUD], [0, 0]);
    const onRoadway = { ...groupOutcome(editor), ...crossingOf() };
    const acrossTrack = dragGroup(editor, backend, [0, 0], [0, 70 * STUD]);
    const left = { ...groupOutcome(editor), ...crossingOf() };

    expect(laid).toEqual({ unsupported: 0, crossings: 0 });
    expect(ontoRoadway.gesture).toMatchObject({ kind: "move", pieces: 3, refusal: null });
    expect(onRoadway).toMatchObject({
      undo: "move",
      refusal: null,
      unsupported: expect.any(Number),
      crossings: 1,
    });
    expect(onRoadway.unsupported).toBeGreaterThan(0);
    expect(acrossTrack.gesture).toMatchObject({
      kind: "move",
      pieces: 3,
      refusal: expect.stringMatching(/ would cross the track laid there$/u),
    });
    expect({ ...left, refusal: null }).toEqual({ ...onRoadway, refusal: null });
  }, 120_000);
});

function nearestStud(ldu: number): number {
  return Math.round(ldu / STUD) * STUD;
}

function selectionPivot(editor: IEditor): Ground {
  const box = editor.snapshot().selection?.box;
  if (!box) throw new Error("nothing is selected");
  return [nearestStud((box.minX + box.maxX) / 2), nearestStud((box.minZ + box.maxZ) / 2)];
}

function turnedPose(pose: string, [px, pz]: Ground): string {
  const [ref = "", at = "", height = ""] = pose.split(" ");
  const [x = 0, z = 0] = at.split(",").map(Number);
  return `${ref} ${px + (z - pz)},${pz - (x - px)} ${height}`;
}

function shiftedPoses(poses: ReadonlyArray<string>, dz: number): ReadonlyArray<string> {
  return poses.map((pose) => {
    const [ref = "", at = "", height = ""] = pose.split(" ");
    const [x = "", z = ""] = at.split(",");
    return `${ref} ${x},${Number(z) + dz} ${height}`;
  });
}

function turnsOf(editor: IEditor): ReadonlyArray<number> {
  return editor.dump().placements.rot.toSorted();
}

const STREAMED_SET = "10185-1";
const ROAD_PLATE = "ldraw:44336p01@2";

async function partMeshPaths(lod: BundleLod): Promise<ReadonlyMap<string, string>> {
  const files = new BundleDirectoryFetcher();
  const index: { partTable: { file: string } } = JSON.parse(
    await files.text(`${lod}/manifest.json`),
  );
  const table: { parts: ReadonlyArray<{ id: string; file: string }> } = JSON.parse(
    await files.text(`${lod}/${index.partTable.file}`),
  );
  return new Map(table.parts.map((part) => [part.id, `${lod}/${part.file}`]));
}

function isFarModelMesh(path: string): boolean {
  return path.startsWith("far/model-") && path.endsWith(".glb");
}

class PathGate implements IAssetFetcher {
  readonly started: string[] = [];
  readonly finishedAt = new Map<string, number>();
  private shut: (path: string) => boolean = () => false;
  private waiting: Array<{ readonly path: string; readonly go: () => void }> = [];

  constructor(
    private readonly files: IAssetFetcher,
    private readonly watched: ReadonlySet<string>,
  ) {}

  close(shut: (path: string) => boolean): void {
    this.shut = shut;
    const go = this.waiting.filter((fetch) => !shut(fetch.path));
    this.waiting = this.waiting.filter((fetch) => shut(fetch.path));
    for (const fetch of go) fetch.go();
  }

  open(): void {
    this.close(() => false);
  }

  releaseOldest(): boolean {
    const oldest = this.waiting.shift();
    oldest?.go();
    return oldest !== undefined;
  }

  async bytes(path: string): Promise<ArrayBuffer> {
    if (this.watched.has(path)) this.started.push(path);
    if (this.shut(path)) await new Promise<void>((go) => this.waiting.push({ path, go }));
    const bytes = await this.files.bytes(path);
    if (this.watched.has(path)) this.finishedAt.set(path, performance.now());
    return bytes;
  }

  text(path: string): Promise<string> {
    return this.files.text(path);
  }
}

class StreamingBackend implements ISceneBackend, AimedBackend {
  private readonly partIds: string[] = [];
  private readonly holdCounts: Record<PaletteLevel, Map<number, number>> = {
    detailed: new Map(),
    far: new Map(),
  };
  private aimX = 0;
  private aimZ = 0;
  readonly published: Array<{ readonly at: number; readonly meshes: ReadonlySet<string> }> = [];

  constructor(private readonly three: ISceneBackend) {}

  heldMeshPaths(
    detailedPaths: ReadonlyMap<string, string>,
    farPaths: ReadonlyMap<string, string>,
  ): ReadonlyMap<string, string> {
    const held = new Map<string, string>();
    for (const [level, paths] of [
      ["detailed", detailedPaths],
      ["far", farPaths],
    ] as const) {
      for (const [index, count] of this.holdCounts[level]) {
        const path = paths.get(this.partIds[index] ?? "");
        if (count > 0 && path !== undefined) held.set(`${level} ${index}`, path);
      }
    }
    return held;
  }

  heldPaths(level: PaletteLevel, paths: ReadonlyMap<string, string>): ReadonlySet<string> {
    const held = new Set<string>();
    for (const [index, count] of this.holdCounts[level]) {
      const path = paths.get(this.partIds[index] ?? "");
      if (count > 0 && path !== undefined) held.add(path);
    }
    return held;
  }

  private count(level: PaletteLevel, indices: Uint32Array, step: number): void {
    const counts = this.holdCounts[level];
    for (const index of indices) counts.set(index, (counts.get(index) ?? 0) + step);
  }

  async init(): Promise<BackendInfo> {
    return {
      requestedApi: "webgl2",
      activeApi: "webgl2",
      adapter: "none",
      backgroundSrgb: 0,
      shadows: false,
      look: NO_LOOK,
    };
  }

  setPalette(palette: PartPalette): void {
    this.partIds.length = 0;
    this.partIds.push(...palette.detailed.parts.map((part) => part.id));
    this.three.setPalette(palette);
  }

  addParts(parts: ReadonlyArray<PartAsset>): void {
    this.partIds.push(...parts.map((part) => part.id));
    this.three.addParts(parts);
  }

  setNeededMeshListener(listener: NeededMeshListener | null): void {
    this.three.setNeededMeshListener(
      listener && {
        hold: (detailed, far) => {
          this.count("detailed", detailed, 1);
          this.count("far", far, 1);
          listener.hold(detailed, far);
        },
        release: (detailed, far) => {
          this.count("detailed", detailed, -1);
          this.count("far", far, -1);
          listener.release(detailed, far);
        },
      },
    );
  }

  aim(x: number, z: number): void {
    this.aimX = x;
    this.aimZ = z;
  }

  rayThrough(_ndcX: number, _ndcY: number, out: Float64Array): void {
    out.set([this.aimX, RAY_HEIGHT_LDU, this.aimZ, 0, -1, 0]);
  }

  rayThroughNdc(_ndc: Float64Array, out: Float64Array): void {
    this.rayThrough(0, 0, out);
  }

  renderFrame(): void {}

  needsFrame(): boolean {
    return true;
  }

  async waitForGpu(): Promise<void> {}

  setPartMeshes(updates: ReadonlyArray<PartMeshUpdate>): void {
    this.published.push({
      at: performance.now(),
      meshes: new Set(updates.map(({ level, index }) => `${level} ${index}`)),
    });
    this.three.setPartMeshes(updates);
  }
  setFarStuds(...args: Parameters<ISceneBackend["setFarStuds"]>): void {
    this.three.setFarStuds(...args);
  }
  setFarModelMesh(...args: Parameters<ISceneBackend["setFarModelMesh"]>): void {
    this.three.setFarModelMesh(...args);
  }
  setColors(...args: Parameters<ISceneBackend["setColors"]>): void {
    this.three.setColors(...args);
  }
  setChunk(...args: Parameters<ISceneBackend["setChunk"]>): void {
    this.three.setChunk(...args);
  }
  deleteChunk(...args: Parameters<ISceneBackend["deleteChunk"]>): void {
    this.three.deleteChunk(...args);
  }
  setGhost(...args: Parameters<ISceneBackend["setGhost"]>): void {
    this.three.setGhost(...args);
  }
  placeGhost(...args: Parameters<ISceneBackend["placeGhost"]>): void {
    this.three.placeGhost(...args);
  }
  setGhostVerdict(...args: Parameters<ISceneBackend["setGhostVerdict"]>): void {
    this.three.setGhostVerdict(...args);
  }
  setSelectionBoxes(...args: Parameters<ISceneBackend["setSelectionBoxes"]>): void {
    this.three.setSelectionBoxes(...args);
  }
  setMarkers(...args: Parameters<ISceneBackend["setMarkers"]>): void {
    this.three.setMarkers(...args);
  }
  setTrackEnds(...args: Parameters<ISceneBackend["setTrackEnds"]>): void {
    this.three.setTrackEnds(...args);
  }
  setShadows(): void {}
  setGround(...args: Parameters<ISceneBackend["setGround"]>): void {
    this.three.setGround(...args);
  }
  setPlanOverlays(...args: Parameters<ISceneBackend["setPlanOverlays"]>): void {
    this.three.setPlanOverlays(...args);
  }
  setIssueBoxes(...args: Parameters<ISceneBackend["setIssueBoxes"]>): void {
    this.three.setIssueBoxes(...args);
  }
  setGuides(...args: Parameters<ISceneBackend["setGuides"]>): void {
    this.three.setGuides(...args);
  }
  setNoteShapes(...args: Parameters<ISceneBackend["setNoteShapes"]>): void {
    this.three.setNoteShapes(...args);
  }
  projectToNdc(...args: Parameters<ISceneBackend["projectToNdc"]>): void {
    this.three.projectToNdc(...args);
  }
  setVehicle(...args: Parameters<ISceneBackend["setVehicle"]>): void {
    this.three.setVehicle(...args);
  }
  setVehiclePose(...args: Parameters<ISceneBackend["setVehiclePose"]>): void {
    this.three.setVehiclePose(...args);
  }
  deleteVehicle(...args: Parameters<ISceneBackend["deleteVehicle"]>): void {
    this.three.deleteVehicle(...args);
  }
  setView(...args: Parameters<ISceneBackend["setView"]>): void {
    this.three.setView(...args);
  }
  resize(...args: Parameters<ISceneBackend["resize"]>): void {
    this.three.resize(...args);
  }
  bufferMemory(): BufferMemory {
    return this.three.bufferMemory();
  }
  rebaseLog(): ReadonlyArray<RebaseEvent> {
    return this.three.rebaseLog();
  }
  forceTier(...args: Parameters<ISceneBackend["forceTier"]>): void {
    this.three.forceTier(...args);
  }
  setFarModel(...args: Parameters<ISceneBackend["setFarModel"]>): void {
    this.three.setFarModel(...args);
  }
}

class FarIndexGapLoader extends ModelSubsetLoader {
  constructor(
    loader: IPartBundleLoader,
    models: ReadonlyArray<string>,
    private readonly missingPart: string,
    private readonly missingModel: string,
  ) {
    super(loader, models);
  }

  override async loadPartFiles(lod: BundleLod): Promise<ReadonlyMap<string, string>> {
    const files = await super.loadPartFiles(lod);
    if (lod !== "far") return files;
    return new Map([...files].filter(([id]) => id !== this.missingPart));
  }

  override loadFarModelMesh(name: string, priority: FetchPriority): Promise<PartMesh | null> {
    if (name === this.missingModel) return Promise.resolve(null);
    return super.loadFarModelMesh(name, priority);
  }
}

class PriorityRecordingLoader extends ModelSubsetLoader {
  readonly firstPriority = new Map<string, FetchPriority>();

  override loadPartMesh(lod: BundleLod, file: string, priority: FetchPriority): Promise<PartMesh> {
    const path = `${lod}/${file}`;
    if (!this.firstPriority.has(path)) this.firstPriority.set(path, priority);
    return super.loadPartMesh(lod, file, priority);
  }
}

class Gate {
  private release = (): void => undefined;
  readonly opened = new Promise<void>((resolve) => {
    this.release = resolve;
  });

  open(): void {
    this.release();
  }
}

class HeldFarLoader extends ModelSubsetLoader {
  readonly farFiles = new Gate();
  readonly farModelMesh = new Gate();

  override async loadPartFiles(lod: BundleLod): Promise<ReadonlyMap<string, string>> {
    if (lod === "far") await this.farFiles.opened;
    return super.loadPartFiles(lod);
  }

  override async loadFarModelMesh(name: string, priority: FetchPriority): Promise<PartMesh | null> {
    await this.farModelMesh.opened;
    return super.loadFarModelMesh(name, priority);
  }
}

class FarModelRecordingBackend extends HeadlessBackend {
  farModelMeshLoads = 0;
  readonly farModelUses: number[] = [];

  override setFarModelMesh(): void {
    this.farModelMeshLoads += 1;
  }

  override setFarModel(id: number, placement: FarModelPlacement | null): void {
    if (placement !== null) this.farModelUses.push(id);
  }
}

interface StreamingEditorOptions {
  readonly models: ReadonlyArray<string>;
  readonly tier: ChunkTier | null;
  readonly fetcher?: IAssetFetcher;
  readonly repository?: IWorldRepository;
  readonly loader?: (real: IPartBundleLoader) => IPartBundleLoader;
}

async function startStreamingEditor({
  models,
  tier,
  fetcher = new BundleDirectoryFetcher(),
  repository = new MemoryRepository(),
  loader = (real) => new ModelSubsetLoader(real, models),
}: StreamingEditorOptions) {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
  container.rebind(ASSET_FETCHER).toConstantValue(fetcher);
  const realLoader = container.get(PART_BUNDLE_LOADER);
  container.rebind(PART_BUNDLE_LOADER).toConstantValue(loader(realLoader));
  const three = container.get(SCENE_BACKEND);
  const backend = new StreamingBackend(three);
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  container.rebind(WORLD_REPOSITORY).toConstantValue(repository);
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier });
  expect(editor.snapshot().status).toBe("ready");
  return { editor, backend, catalog: container.get(PLACEABLE_CATALOG) };
}

async function streamingEditor(options: StreamingEditorOptions) {
  const started = await startStreamingEditor(options);
  expect((await farTierSettled(started.editor)).farTier).toBe("ready");
  return started;
}

async function storedWorld(models: ReadonlyArray<string>, item: string) {
  const repository = new MemoryRepository();
  const { editor, backend, catalog } = await streamingEditor({ models, tier: null, repository });
  const empty = editor.snapshot().world?.id;
  expect(await editor.newWorld("Built")).toBe(true);
  const built = editor.snapshot().world?.id;
  if (!empty || !built) throw new Error("the fixture editor has no world");
  await loadCatalogItem(catalog, item);
  expect((await placer(editor, backend)(item, 640, 640)).placements).toBe(1);
  await vi.waitFor(() => expect(repository.storedPlacements()).toBe(1), STREAM_WAIT);
  return { repository, empty, built };
}

const STREAM_WAIT = { timeout: 60_000 };
const RELEASE_PAUSE_MS = 5;
const MIN_HELD_STALL_MS = 1_000;

function meshesOf(editor: IEditor) {
  return editor.snapshot().meshes;
}

async function expectHeldFarFirst(
  editor: IEditor,
  backend: StreamingBackend,
  gate: PathGate,
  detailedPaths: ReadonlyMap<string, string>,
  farPaths: ReadonlyMap<string, string>,
) {
  const startedBefore = gate.started.length;
  const heldFar = backend.heldPaths("far", farPaths);
  const heldDetailed = backend.heldPaths("detailed", detailedPaths);
  gate.open();
  await vi.waitFor(() => expect(meshesSettled(meshesOf(editor))).toBe(true), STREAM_WAIT);

  const order = gate.started
    .slice(startedBefore)
    .flatMap((path) =>
      heldFar.has(path)
        ? ["held far"]
        : path.startsWith("standard/") && !heldDetailed.has(path)
          ? ["unheld detailed"]
          : [],
    );
  const firstUnheldDetailed = order.indexOf("unheld detailed");
  expect({
    heldFarStarted: order.includes("held far"),
    unheldDetailedStarted: firstUnheldDetailed >= 0,
    heldFarAfterUnheldDetailed: order.slice(firstUnheldDetailed).includes("held far"),
  }).toEqual({
    heldFarStarted: true,
    unheldDetailedStarted: true,
    heldFarAfterUnheldDetailed: false,
  });
}

async function placeWithOneHeldMeshGated() {
  const detailedPaths = await partMeshPaths("standard");
  const farPaths = await partMeshPaths("far");
  const meshPaths = new Set([...detailedPaths.values(), ...farPaths.values()]);
  const gate = new PathGate(new BundleDirectoryFetcher(), meshPaths);
  const { editor, backend, catalog } = await streamingEditor({
    models: [STREAMED_SET],
    tier: "mid",
    fetcher: gate,
  });
  const set = `omr:${STREAMED_SET}`;
  await loadCatalogItem(catalog, set);
  gate.close((path) => meshPaths.has(path));
  expect((await placer(editor, backend)(set, 640, 640)).placements).toBe(1);
  editor.chooseItem(null);
  const heldMeshes = backend.heldMeshPaths(detailedPaths, farPaths);
  const [lastMesh, lastPath] = [...heldMeshes].at(-1) ?? ["", ""];
  gate.close((path) => path === lastPath);
  const otherPaths = [...heldMeshes.values()].filter((path) => path !== lastPath);
  await vi.waitFor(
    () => expect(otherPaths.filter((path) => !gate.finishedAt.has(path))).toEqual([]),
    STREAM_WAIT,
  );
  const lastLanding = Math.max(...otherPaths.map((path) => gate.finishedAt.get(path) ?? 0));
  return { backend, gate, heldMeshes, lastMesh, lastLanding };
}

async function waitForHeldMeshPublishes(
  backend: StreamingBackend,
  heldMeshes: ReadonlyMap<string, string>,
) {
  const isHeld = ({ meshes }: { readonly meshes: ReadonlySet<string> }) =>
    [...heldMeshes.keys()].some((mesh) => meshes.has(mesh));
  await vi.waitFor(() => expect(backend.published.some(isHeld)).toBe(true), STREAM_WAIT);
  return backend.published.filter(isHeld);
}

describe("part mesh streaming", () => {
  it("keeps mesh progress unsettled until far-level part meshes and far model meshes have arrived", async () => {
    const farParts = new Set((await partMeshPaths("far")).values());
    const gate = new PathGate(new BundleDirectoryFetcher(), new Set());
    gate.close((path) => farParts.has(path) || isFarModelMesh(path));
    const { editor, backend, catalog } = await streamingEditor({
      models: [PLACEABLE_SET],
      tier: "near",
      fetcher: gate,
    });
    await loadCatalogItem(catalog, SET);
    expect((await placer(editor, backend)(SET, 640, 640)).placements).toBe(1);

    await vi.waitFor(() => {
      const { detailedPartMeshes } = meshesOf(editor);
      expect(detailedPartMeshes.loaded).toBe(detailedPartMeshes.wanted);
    }, STREAM_WAIT);
    const detailedLoaded = meshesOf(editor);
    gate.close(isFarModelMesh);
    await vi.waitFor(() => {
      const { farPartMeshes } = meshesOf(editor);
      expect(farPartMeshes.loaded).toBe(farPartMeshes.wanted);
    }, STREAM_WAIT);
    const farPartsLoaded = meshesOf(editor);
    gate.open();
    await vi.waitFor(() => expect(meshesSettled(meshesOf(editor))).toBe(true), STREAM_WAIT);

    expect({
      detailedLoaded: meshesSettled(detailedLoaded),
      farPartsWanted: detailedLoaded.farPartMeshes.wanted,
      farPartsLoaded: meshesSettled(farPartsLoaded),
      farModels: meshesOf(editor).farModelMeshes,
    }).toEqual({
      detailedLoaded: false,
      farPartsWanted: detailedLoaded.detailedPartMeshes.wanted,
      farPartsLoaded: false,
      farModels: { wanted: 1, loaded: 1, failed: 0, absent: 0 },
    });
  }, 120_000);

  it("settles with a part missing from the far part table as absent, a failed far fetch as failed, and a model with no far mesh as absent", async () => {
    const roadPlateFar = (await partMeshPaths("far")).get(ROAD_PLATE.split("@")[0] ?? "");
    const models = [PLACEABLE_SET];
    const { editor, backend, catalog } = await streamingEditor({
      models,
      tier: "near",
      fetcher: new InFlightFetcher(new BundleDirectoryFetcher(), (path) => path === roadPlateFar),
      loader: (real) =>
        new FarIndexGapLoader(real, models, BASEPLATE.split("@")[0] ?? "", PLACEABLE_SET),
    });
    await loadCatalogItem(catalog, SET);
    const place = placer(editor, backend);
    expect((await place(BASEPLATE, 320, 320)).placements).toBe(1);
    expect((await place(ROAD_PLATE, 960, 320)).placements).toBe(2);
    expect((await place(SET, 320, 1600)).placements).toBe(3);

    await vi.waitFor(() => expect(meshesSettled(meshesOf(editor))).toBe(true), STREAM_WAIT);
    const { detailedPartMeshes, farPartMeshes, farModelMeshes } = meshesOf(editor);
    expect({
      detailed: detailedPartMeshes.loaded === detailedPartMeshes.wanted,
      farFailed: farPartMeshes.failed,
      farAbsent: farPartMeshes.absent,
      farModelMeshes,
    }).toEqual({
      detailed: true,
      farFailed: 1,
      farAbsent: 1,
      farModelMeshes: { wanted: 1, loaded: 0, failed: 0, absent: 1 },
    });
  }, 120_000);

  it.each([
    {
      holder: "a stored world opened at the near tier, then switched to mid",
      tier: "near" as const,
      setUp: async (editor: IEditor, _backend: AimedBackend, built: string) => {
        expect(await editor.openWorld(built)).toBe(true);
        editor.cycleTier();
        expect(editor.snapshot().tier).toBe("mid");
      },
    },
    {
      holder: "two ghosts shown and cleared at the mid tier, one of them placed",
      tier: "mid" as const,
      setUp: async (editor: IEditor, backend: AimedBackend) => {
        await chosen(editor, SET);
        backend.aim(640, 640);
        editor.pointerMove(0, 0);
        editor.chooseItem(null);
        expect((await placer(editor, backend)(`omr:${STREAMED_SET}`, 640, 640)).placements).toBe(1);
        editor.chooseItem(null);
      },
    },
  ])(
    "starts every far mesh the mid tier holds before any detailed mesh nothing holds, after $holder",
    async ({ tier, setUp }) => {
      const models = [PLACEABLE_SET, STREAMED_SET];
      const { repository, built } = await storedWorld(models, `omr:${STREAMED_SET}`);
      const detailedPaths = await partMeshPaths("standard");
      const farPaths = await partMeshPaths("far");
      const meshPaths = new Set([...detailedPaths.values(), ...farPaths.values()]);
      const gate = new PathGate(new BundleDirectoryFetcher(), meshPaths);
      const { editor, backend, catalog } = await streamingEditor({
        models,
        tier,
        fetcher: gate,
        repository,
      });
      const loaded = [
        await loadCatalogItem(catalog, SET),
        await loadCatalogItem(catalog, `omr:${STREAMED_SET}`),
      ];
      expect(loaded.map((placeable) => placeable.id)).toEqual([SET, `omr:${STREAMED_SET}`]);
      gate.close((path) => meshPaths.has(path));

      await setUp(editor, backend, built);
      await expectHeldFarFirst(editor, backend, gate, detailedPaths, farPaths);
    },
    240_000,
  );

  it("loads the far tier ahead of the detailed meshes of a world opened at startup, then starts every far mesh the mid tier holds before any detailed mesh nothing holds", async () => {
    const models = [PLACEABLE_SET, STREAMED_SET];
    const { repository, empty } = await storedWorld(models, `omr:${STREAMED_SET}`);
    await repository.remove(empty);
    const detailedPaths = await partMeshPaths("standard");
    const farPaths = await partMeshPaths("far");
    const meshPaths = new Set([...detailedPaths.values(), ...farPaths.values()]);
    const gate = new PathGate(new BundleDirectoryFetcher(), meshPaths);
    gate.close((path) => meshPaths.has(path));
    const { editor, backend } = await startStreamingEditor({
      models,
      tier: "mid",
      fetcher: gate,
      repository,
    });

    while (editor.snapshot().farTier === "loading" && gate.releaseOldest()) {
      await new Promise((resolve) => setTimeout(resolve, RELEASE_PAUSE_MS));
    }
    await vi.waitFor(() => expect(editor.snapshot().farTier).toBe("ready"), STREAM_WAIT);

    await expectHeldFarFirst(editor, backend, gate, detailedPaths, farPaths);
  }, 240_000);

  it("publishes every mesh the scene holds in one flush once the last of them lands", async () => {
    const { backend, gate, heldMeshes, lastMesh } = await placeWithOneHeldMeshGated();
    gate.open();
    const published = await waitForHeldMeshPublishes(backend, heldMeshes);

    expect({
      flushes: published.length,
      held: [...heldMeshes.keys()].filter((mesh) => published[0]?.meshes.has(mesh)).length,
      lastIncluded: published[0]?.meshes.has(lastMesh),
    }).toEqual({ flushes: 1, held: heldMeshes.size, lastIncluded: true });
  }, 240_000);

  it("publishes the meshes the scene holds once they stop landing, without the one still loading", async () => {
    const { backend, gate, heldMeshes, lastMesh, lastLanding } = await placeWithOneHeldMeshGated();
    const published = await waitForHeldMeshPublishes(backend, heldMeshes);

    expect({
      flushes: published.length,
      held: [...heldMeshes.keys()].filter((mesh) => published[0]?.meshes.has(mesh)).length,
      lastIncluded: published[0]?.meshes.has(lastMesh),
      waitedForAStall: (published[0]?.at ?? 0) - lastLanding >= MIN_HELD_STALL_MS,
    }).toEqual({
      flushes: 1,
      held: heldMeshes.size - 1,
      lastIncluded: false,
      waitedForAStall: true,
    });
    gate.open();
  }, 240_000);

  it("first asks for every far mesh the mid tier holds at high priority when a stored world opens before tiers turn on", async () => {
    const models = [PLACEABLE_SET, STREAMED_SET];
    const { repository, empty } = await storedWorld(models, `omr:${STREAMED_SET}`);
    await repository.remove(empty);
    const recorded: { loader?: PriorityRecordingLoader } = {};
    const { backend } = await streamingEditor({
      models,
      tier: "mid",
      repository,
      loader: (real) => (recorded.loader = new PriorityRecordingLoader(real, models)),
    });
    const heldFar = [...backend.heldPaths("far", await partMeshPaths("far"))];

    expect(heldFar.length).toBeGreaterThan(0);
    expect(heldFar.filter((path) => recorded.loader?.firstPriority.get(path) !== "high")).toEqual(
      [],
    );
  }, 240_000);
});

it("loads and applies a placed set's far model once, however often the set is placed, even while its far mesh is still loading", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  const loader = new HeldFarLoader(container.get(PART_BUNDLE_LOADER), [PLACEABLE_SET]);
  container.rebind(PART_BUNDLE_LOADER).toConstantValue(loader);
  const backend = new FarModelRecordingBackend();
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  await loadCatalogItem(container.get(PLACEABLE_CATALOG), SET);
  const place = placer(editor, backend);
  const farModels = () => ({
    meshLoads: backend.farModelMeshLoads,
    uses: backend.farModelUses.length,
    placementsUsing: new Set(backend.farModelUses).size,
    counts: editor.snapshot().meshes.farModelMeshes,
  });

  expect((await place(SET, 0, 0)).placements).toBe(1);
  loader.farFiles.open();
  expect((await farTierSettled(editor)).farTier).toBe("ready");
  expect((await place(SET, 2560, 0)).placements).toBe(2);
  loader.farModelMesh.open();
  await vi.waitFor(() => expect(backend.farModelUses).toHaveLength(2));
  const settled = farModels();
  expect((await place(SET, 5120, 0)).placements).toBe(3);

  expect({ settled, placedAgain: farModels() }).toEqual({
    settled: {
      meshLoads: 1,
      uses: 2,
      placementsUsing: 2,
      counts: { wanted: 1, loaded: 1, failed: 0, absent: 0 },
    },
    placedAgain: {
      meshLoads: 1,
      uses: 3,
      placementsUsing: 3,
      counts: { wanted: 1, loaded: 1, failed: 0, absent: 0 },
    },
  });
}, 120_000);

describe("frame loop in the editor's snapshot", () => {
  it("the snapshot carries the frame loop's tier and first-frame time", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const { editor, frame } = await startEditor([]);
    const beforeFirstFrame = editor.snapshot().coldStartMs;

    await frame();
    const firstFramePresentedMs = performance.now();
    editor.cycleTier();

    const { coldStartMs, tier } = editor.snapshot();
    expect({ beforeFirstFrame, coldStartMs, tier }).toEqual({
      beforeFirstFrame: null,
      coldStartMs: firstFramePresentedMs,
      tier: "near",
    });
  }, 120_000);

  it("an edit's latency sample takes its times from the frame that presented it", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const { editor, backend, frame } = await startEditor([]);
    await frame();
    const queuedMs = 4;
    await chosen(editor, BASEPLATE);
    backend.aim(0, 0);
    editor.pointerMove(0, 0);

    editor.click(0, 0, performance.now());
    vi.advanceTimersByTime(queuedMs);
    await frame();

    expect(editor.snapshot().lastLatency).toMatchObject({
      step: "do",
      action: "place",
      item: BASEPLATE,
      x: 0,
      z: 0,
      ms: queuedMs,
      rebuildMs: 0,
      queueMs: queuedMs,
      submitMs: 0,
      gpuWaitMs: 0,
    });
  }, 120_000);
});

const CONNECTOR_INDEX = /\/(connectivity|connector)-index\.[0-9a-f]+\.json$/u;
const CONNECTOR_PACK = /\/(connectivity|connectors)-pack\.[0-9a-f]+\.json$/u;

class WithoutConnectorRecordsFor implements IAssetFetcher {
  constructor(
    private readonly files: IAssetFetcher,
    private readonly partId: string,
  ) {}

  bytes(path: string): Promise<ArrayBuffer> {
    return this.files.bytes(path);
  }

  async text(path: string): Promise<string> {
    const text = await this.files.text(path);
    if (CONNECTOR_INDEX.test(path)) return JSON.stringify(this.withdrawn(JSON.parse(text)));
    if (!CONNECTOR_PACK.test(path)) return text;
    const pack = JSON.parse(text) as { files: Record<string, unknown> };
    const files = Object.entries(pack.files).map(([name, file]) => [
      name,
      CONNECTOR_INDEX.test(`/${name}`) ? this.withdrawn(file) : file,
    ]);
    return JSON.stringify({ ...pack, files: Object.fromEntries(files) });
  }

  private withdrawn(file: unknown): unknown {
    const index = file as { parts: Record<string, unknown> };
    const { [this.partId]: _withdrawn, ...parts } = index.parts;
    return { ...index, parts };
  }
}

class HeldText implements IAssetFetcher {
  private release: () => void = () => undefined;
  private readonly released = new Promise<void>((resolve) => {
    this.release = resolve;
  });
  private failure: Error | null = null;
  held = 0;

  constructor(
    private readonly files: IAssetFetcher,
    private readonly holds: (path: string) => boolean,
  ) {}

  bytes(path: string): Promise<ArrayBuffer> {
    return this.files.bytes(path);
  }

  async text(path: string): Promise<string> {
    if (this.holds(path)) {
      this.held++;
      await this.released;
      if (this.failure) throw this.failure;
    }
    return this.files.text(path);
  }

  open(): void {
    this.release();
  }

  fail(reason: string): void {
    this.failure = new Error(reason);
    this.release();
  }
}

function heldConnectivity(): HeldText {
  return new HeldText(new BundleDirectoryFetcher(), (path) => path.includes("/connectivity-pack."));
}

const BUNDLE_MANIFEST = /\/manifest\.json$/u;

class PerPartConnectorBundle implements IAssetFetcher {
  private readonly files = new BundleDirectoryFetcher();

  bytes(path: string): Promise<ArrayBuffer> {
    return this.files.bytes(path);
  }

  async text(path: string): Promise<string> {
    const text = await this.files.text(path);
    if (!BUNDLE_MANIFEST.test(path)) return text;
    const { connectorPacks: _packs, ...manifest } = JSON.parse(text);
    return JSON.stringify(manifest);
  }
}

function heldPartConnectivity(partId: string): HeldText {
  return new HeldText(new PerPartConnectorBundle(), (path) =>
    path.includes(`/connectivity-${partId}.`),
  );
}

it("places nothing while an item's connector tables load, and places a click made meanwhile once they load", async () => {
  const gate = heldConnectivity();
  const { editor, backend } = await startEditor([], gate);

  const whileLoading = { ...placerNow(editor, backend)(BASEPLATE, 640, 640), ...queuedOf(editor) };
  backend.aim(646, 634);
  editor.pointerMove(0, 0);
  await vi.waitFor(() => expect(gate.held).toBe(1));
  const { pendingItem, placements } = editor.snapshot();
  gate.open();
  await settledChoice(editor);

  expect({ whileLoading, whileHeld: { pendingItem, placements }, placed: posesOf(editor) }).toEqual(
    {
      whileLoading: {
        placements: 0,
        refusedClicks: 0,
        reason: null,
        queuedPlacement: { item: BASEPLATE, x: 640, z: 640, rot: 0 },
      },
      whileHeld: { pendingItem: BASEPLATE, placements: 0 },
      placed: [expect.stringMatching(/ 640,640 y0$/u)],
    },
  );
}, 120_000);

it("decides a click queued while a set's tables load in the mode in effect when they load: assist magnetises it onto the module beside it, precise takes the cursor pose", async () => {
  const queuedBesideModule = async (mode: "assist" | "precise") => {
    let holding = false;
    const gate = new HeldText(
      new BundleDirectoryFetcher(),
      (path) => holding && path.includes("/model-"),
    );
    const { editor, backend, catalog } = await startEditor(
      [PLAIN_MODULE_MODEL, PLACEABLE_SET],
      gate,
    );
    await loadCatalogItem(catalog, PLAIN_MODULE);
    await placer(editor, backend)(PLAIN_MODULE, 320, 320);
    const wide = editor.snapshot().catalog.find((item) => item.id === SET)?.studsWide ?? 0;
    const clearOfModule = 640 + Math.ceil(wide / 2) * 20;
    holding = true;
    editor.setPlacementMode(mode);
    placerNow(editor, backend)(SET, clearOfModule, 320);
    const queued = editor.snapshot().queuedPlacement !== null;
    gate.open();
    await settledChoice(editor);
    const set = posesOf(editor).find((pose) => pose.startsWith(SET)) ?? "";
    return { queued, set, clearOfModule };
  };
  const assist = await queuedBesideModule("assist");
  const precise = await queuedBesideModule("precise");

  expect({
    queued: [assist.queued, precise.queued],
    assistOnTheModule:
      assist.set.endsWith(" y4") && !assist.set.includes(` ${assist.clearOfModule},`),
    precise: precise.set,
  }).toEqual({
    queued: [true, true],
    assistOnTheModule: true,
    precise: `${SET} ${precise.clearOfModule},320 y0`,
  });
}, 240_000);

it("keeps a click made while an item loads through the pointer leaving that stud and the canvas, and places it at the clicked pose once the tables load", async () => {
  const gate = heldConnectivity();
  const { editor, backend } = await startEditor([], gate);

  placerNow(editor, backend)(BASEPLATE, 640, 640);
  const queued = editor.snapshot().queuedPlacement;
  backend.aim(1280, 640);
  editor.pointerMove(0, 0);
  editor.pointerLeave();
  const afterMove = editor.snapshot().queuedPlacement;
  gate.open();
  await settledChoice(editor);
  await vi.waitFor(() => expect(editor.snapshot().queuedPlacement).toBeNull());

  expect({ queued, afterMove, placed: posesOf(editor) }).toEqual({
    queued: { item: BASEPLATE, x: 640, z: 640, rot: 0 },
    afterMove: { item: BASEPLATE, x: 640, z: 640, rot: 0 },
    placed: [`${BASEPLATE} 640,640 y0`],
  });
}, 120_000);

it("lists the held item's parts that have no connector record, and why, and still places it", async () => {
  const { editor, backend } = await startEditor(
    [],
    new WithoutConnectorRecordsFor(new BundleDirectoryFetcher(), "ldraw:3811"),
  );

  await chosen(editor, BASEPLATE);
  const gaps = editor.snapshot().connectorGaps;
  const placed = await placer(editor, backend)(BASEPLATE, 0, 0);

  expect({ gaps, placements: placed.placements }).toEqual({
    gaps: [
      {
        partIndex: expect.any(Number),
        partId: "ldraw:3811",
        reason: "the bundle's connector packages don't list it",
      },
    ],
    placements: 1,
  });
}, 120_000);

const REFUSED_PART = "ldraw:3023";
const REFUSED_REASON = "the library's connector records can't be read: 503";

async function bundleSetAfterAnImport(withImport: boolean) {
  const importer = new GatedModelImporter();
  const { editor, container, catalog } = await startEditor(
    [PLACEABLE_SET],
    new BundleDirectoryFetcher(),
    [],
    (bound) => bound.rebind(MODEL_IMPORTER).toConstantValue(importer),
  );
  const tables = container.get(CONNECTOR_TABLES);
  let imported: PlaceableConnectorTables | null = null;
  if (withImport) {
    const record = await container
      .get(PART_BUNDLE_LOADER)
      .loadModelRecord("standard", PLACEABLE_SET);
    const brought = importedRecord("brings-nulls.mpd", record);
    importer.serve({
      ...brought,
      report: {
        ...brought.report,
        refusedConnectorRecords: [{ partId: REFUSED_PART, reason: REFUSED_REASON }],
      },
    });
    const item = await importChecking(editor);
    const refId = catalog.itemRefId(item);
    const placeable = refId === null ? null : catalog.placeables()[refId];
    if (!placeable) throw new Error("the import was not announced placeable");
    imported = await tables.load(placeable);
  }
  const set = await loadCatalogItem(catalog, `omr:${PLACEABLE_SET}`);
  const loaded = await tables.load(set);
  const mates = container
    .get(PLACEMENT_SEARCH)
    .model(loaded.tables, set.partTransforms, []).internalMates;
  return { imported, set: { withoutRecords: loaded.withoutRecords, mates } };
}

it("keeps a bundle set's parts and mates when it loads after an import that brought no record for those parts", async () => {
  const alone = await bundleSetAfterAnImport(false);
  const afterImport = await bundleSetAfterAnImport(true);

  expect(alone.set.mates).toBeGreaterThan(0);
  expect(afterImport.set).toEqual(alone.set);
  expect(afterImport.set.withoutRecords).toEqual([]);
}, 120_000);

it("lists an import's own parts without records, with the import's reasons, while a bundle set loaded after it has them", async () => {
  const { imported, set } = await bundleSetAfterAnImport(true);
  const refused = imported?.withoutRecords.find((part) => part.partId === REFUSED_PART);
  const reasons = new Set(imported?.withoutRecords.map((part) => part.reason));

  expect({ refused: refused?.reason, reasons, setGaps: set.withoutRecords }).toEqual({
    refused: REFUSED_REASON,
    reasons: new Set([REFUSED_REASON, "the import found no connector record for it"]),
    setGaps: [],
  });
}, 120_000);

class ImporterBringing implements IModelImporter {
  async warmCompiler(): Promise<void> {}

  constructor(
    private readonly partIds: ReadonlyArray<string>,
    private readonly connectors: ReadonlyArray<PartConnectors | null>,
  ) {}

  async importText(fileName: string): Promise<ImportResult> {
    return {
      ...refusedBake(fileName),
      partIds: [...this.partIds],
      connectors: [...this.connectors],
    };
  }

  async importStudio(fileName: string): Promise<ImportResult> {
    return this.importText(fileName);
  }

  studioSource(fileName: string): Promise<StudioSource> {
    return Promise.reject(new Error(`${fileName}: this test reads no Studio source`));
  }

  async rollingDiagnostics(): Promise<RollingDiagnosticsRows> {
    return {};
  }

  layoutParts(fileName: string): Promise<ReadonlyArray<LayoutPart>> {
    return Promise.reject(new Error(`${fileName}: this test imports no layouts`));
  }
}

it("gives a part the bundle's packages don't list the record an import brought for it", async () => {
  const hidden = new WithoutConnectorRecordsFor(new BundleDirectoryFetcher(), "ldraw:3811");
  const shipped = new BundleDirectoryFetcher();
  const { container: reader } = await startEditor([], shipped);
  const record = await reader.get(PART_BUNDLE_LOADER).loadPartConnectors("standard", "ldraw:3811");
  const { editor, container } = await startEditor([], hidden, [], (bound) =>
    bound.rebind(MODEL_IMPORTER).toConstantValue(new ImporterBringing(["ldraw:3811"], [record])),
  );

  await editor.importModelFile({
    name: "brings-3811.ldr",
    bytes: new TextEncoder().encode("0 x\n"),
  });
  await chosen(editor, BASEPLATE);
  const catalog = container.get(PLACEABLE_CATALOG);
  const refId = catalog.itemRefId(BASEPLATE);
  const baseplate = refId === null ? null : catalog.placeables()[refId];
  const tables = baseplate ? container.get(CONNECTOR_TABLES).loaded(baseplate) : null;

  expect(record).not.toBeNull();
  expect({
    gaps: editor.snapshot().connectorGaps,
    tabled: tables?.tables.filter((table) => table !== null).length,
  }).toEqual({ gaps: [], tabled: 1 });
}, 120_000);

function dragFill(
  editor: IEditor,
  backend: AimedBackend,
  from: readonly [number, number],
  to: readonly [number, number],
): void {
  backend.aim(from[0], from[1]);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  backend.aim(to[0], to[1]);
  editor.pointerMove(0, 0);
  editor.dragMove(0, 0);
  editor.dragEnd(0, 0, 0);
}

function placedPoses(editor: IEditor, refId: number) {
  const { x, z, yPlates, refId: refs } = editor.dump().placements;
  return x
    .map((at, i) => ({ x: at, z: z[i] ?? 0, yPlates: yPlates[i] ?? 0, refId: refs[i] }))
    .filter((pose) => pose.refId === refId)
    .map(({ x: px, z: pz, yPlates: py }) => [px, pz, py] as const)
    .toSorted((a, b) => a[1] - b[1] || a[0] - b[0]);
}

it("fills a dragged row with a user's model at its own size, or rounded up to the 8-, 16- or 32-stud grid, from the pose a click at the press would take, each tile resting where a click there would put it", async () => {
  const userModel = "brick-2x4";
  const { editor, backend, catalog } = await startEditor([], new BundleDirectoryFetcher(), [
    userModel,
  ]);
  const brick = `omr:${userModel}`;
  await loadCatalogItem(catalog, brick);
  const refId = catalog.itemRefId(brick) ?? -1;
  await chosen(editor, brick);
  const steps: number[][] = [];
  for (const _ of ["own size", 8, 16, 32]) {
    dragFill(editor, backend, [0, 0], [1300, 10]);
    const xs = placedPoses(editor, refId).map(([x]) => x);
    steps.push(xs.slice(1).map((x, i) => x - (xs[i] ?? 0)));
    editor.undo(0);
    editor.cycleFillGrid();
  }
  dragFill(editor, backend, [0, 0], [1300, 10]);
  const row = placedPoses(editor, refId);
  editor.undo(0);
  const under = row[2] ?? [0, 0, 0];
  backend.aim(under[0], under[1]);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  dragFill(editor, backend, [0, 0], [1300, 10]);

  expect(steps).toEqual([
    Array(16).fill(80),
    Array(8).fill(160),
    Array(4).fill(320),
    Array(2).fill(640),
  ]);
  expect(row[0]).toEqual([0, 0, 0]);
  expect(placedPoses(editor, refId).filter(([, , y]) => y > 0)).toEqual([[under[0], under[1], 3]]);
  expect(editor.snapshot().lastFill).toEqual({
    item: brick,
    placed: row.length,
    refused: 0,
    alreadyThere: 0,
    reason: null,
  });
}, 120_000);

it("a fill begun where the ghost sits flush beside a field of a user's own baseplates continues it flush, and a fill pressed on one of its plates continues their lattice, counting the plates already there and placing only the new ones", async () => {
  const userModel = "baseplate-3811";
  const { editor, backend, catalog, frame } = await startEditor([], new BundleDirectoryFetcher(), [
    userModel,
  ]);
  const plate = `omr:${userModel}`;
  await loadCatalogItem(catalog, plate);
  const refId = catalog.itemRefId(plate) ?? -1;
  await chosen(editor, plate);
  dragFill(editor, backend, [0, 0], [900, 900]);
  const field = placedPoses(editor, refId);
  backend.aim(1280, 0);
  editor.pointerMove(0, 0);
  const beside = (await settledHover(editor, frame))?.placement?.pose ?? null;
  dragFill(editor, backend, [1280, 0], [1280, 900]);
  const continued = placedPoses(editor, refId);
  dragFill(editor, backend, [130, 170], [2200, 900]);
  const grown = { poses: placedPoses(editor, refId), lastFill: editor.snapshot().lastFill };

  expect(field).toEqual([
    [0, 0, 0],
    [640, 0, 0],
    [0, 640, 0],
    [640, 640, 0],
  ]);
  expect(beside).toEqual({ x: 1280, z: 0, yPlates: 0, rot: 0 });
  expect(continued).toEqual([
    [0, 0, 0],
    [640, 0, 0],
    [1280, 0, 0],
    [0, 640, 0],
    [640, 640, 0],
    [1280, 640, 0],
  ]);
  expect(grown).toEqual({
    poses: [
      [0, 0, 0],
      [640, 0, 0],
      [1280, 0, 0],
      [1920, 0, 0],
      [0, 640, 0],
      [640, 640, 0],
      [1280, 640, 0],
      [1920, 640, 0],
    ],
    lastFill: { item: plate, placed: 2, refused: 0, alreadyThere: 6, reason: null },
  });
}, 120_000);

it.each([
  {
    file: "my-patio.ldr",
    parts: ["1 72 -40 0 0 1 0 0 0 1 0 0 0 1 3031.dat", "1 72 40 0 0 1 0 0 0 1 0 0 0 1 3031.dat"],
    pitch: [160, 80],
    centre: [160, 80],
    offCentre: [30, 20],
    pastTheField: [1080, 250],
  },
  {
    file: "my-brick-pair.ldr",
    parts: ["1 4 -40 0 0 1 0 0 0 1 0 0 0 1 3001.dat", "1 4 40 0 0 1 0 0 0 1 0 0 0 1 3001.dat"],
    pitch: [160, 40],
    centre: [160, 40],
    offCentre: [30, 10],
    pastTheField: [1080, 130],
  },
] as const)(
  "a fill pressed on a laid tile of a user's own $file, at its centre or off it, and dragged past the field continues that tile's lattice at its own height, counting the field's tiles already there and stacking none on them",
  async ({ file, parts, pitch, centre, offCentre, pastTheField }) => {
    const { editor, backend, catalog } = await startEditor(
      [],
      new BundleDirectoryFetcher(),
      [],
      (bound) => {
        const loader = bound.get(PART_BUNDLE_LOADER);
        bound
          .rebind(MODEL_IMPORTER)
          .toConstantValue(new InThreadModelImporter(loader, servedConnectors(loader)));
        bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
      },
    );
    const tile = await importUserFile(editor, file, usersBricks(file, parts));
    const refId = catalog.itemRefId(tile) ?? -1;
    await chosen(editor, tile);
    dragFill(editor, backend, [0, 0], [2 * pitch[0], 2 * pitch[1]]);
    const field = placedPoses(editor, refId);
    const fillAgain = (press: readonly [number, number]) => {
      dragFill(editor, backend, press, pastTheField);
      const poses = placedPoses(editor, refId);
      const lastFill = editor.snapshot().lastFill;
      editor.undo(0);
      return {
        placed: lastFill?.placed,
        alreadyThere: lastFill?.alreadyThere,
        refused: lastFill?.refused,
        tiles: poses.length,
        stackedOnTheField: poses.filter(([, , yPlates]) => yPlates !== 0).length,
        offTheFieldLattice: poses.filter(([x, z]) => x % pitch[0] !== 0 || z % pitch[1] !== 0)
          .length,
        fieldAfterUndo: placedPoses(editor, refId).length,
      };
    };

    expect({
      field,
      centre: fillAgain(centre),
      offCentre: fillAgain(offCentre),
    }).toEqual({
      field: [0, 1, 2].flatMap((row) =>
        [0, 1, 2].map((column) => [column * pitch[0], row * pitch[1], 0]),
      ),
      centre: {
        placed: 17,
        alreadyThere: 4,
        refused: 0,
        tiles: 26,
        stackedOnTheField: 0,
        offTheFieldLattice: 0,
        fieldAfterUndo: 9,
      },
      offCentre: {
        placed: 23,
        alreadyThere: 9,
        refused: 0,
        tiles: 32,
        stackedOnTheField: 0,
        offTheFieldLattice: 0,
        fieldAfterUndo: 9,
      },
    });
  },
  120_000,
);

it("a fill of a user's own 3811 held at 0° and pressed on the same plate laid at 90° starts where a click at the press would, not on the turned plate's lattice, as the turned plate isn't counted as already there", async () => {
  const userModel = "baseplate-3811";
  const { editor, backend, catalog, frame } = await startEditor([], new BundleDirectoryFetcher(), [
    userModel,
  ]);
  const plate = `omr:${userModel}`;
  await loadCatalogItem(catalog, plate);
  const refId = catalog.itemRefId(plate) ?? -1;
  editor.setPlacementMode("precise");
  await chosen(editor, plate);
  editor.rotate(0);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settledHover(editor, frame);
  editor.click(0, 0, 0);
  editor.rotate(0, -1);
  const turns = { laid: editor.dump().placements.rot[0], held: editor.snapshot().ghostRot };
  dragFill(editor, backend, [200, 100], [900, 100]);

  expect({ turns, poses: placedPoses(editor, refId) }).toEqual({
    turns: { laid: 1, held: 0 },
    poses: [
      [0, 0, 0],
      [840, 100, 0],
    ],
  });
}, 120_000);

it("a fill of a user's brick pressed where a 45° camera's ray reaches the table under the same brick raised on a stack starts on the table where a click at the press would, not on the raised brick's lattice", async () => {
  const userModel = "brick-2x4";
  const { editor, backend, catalog, frame } = await startEditor([], new BundleDirectoryFetcher(), [
    userModel,
  ]);
  const brick = `omr:${userModel}`;
  await loadCatalogItem(catalog, brick);
  const refId = catalog.itemRefId(brick) ?? -1;
  editor.setPlacementMode("precise");
  await chosen(editor, brick);
  const clickAt = async (x: number, z: number) => {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    await settledHover(editor, frame);
    editor.click(0, 0, 0);
  };
  await clickAt(0, -20);
  await clickAt(0, -5);
  const stacked = placedPoses(editor, refId);
  const cameraAt45Degrees = 1;
  const tableUnderTheOverhang = 10;
  backend.aim(0, tableUnderTheOverhang, cameraAt45Degrees);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  backend.aim(300, tableUnderTheOverhang, cameraAt45Degrees);
  editor.pointerMove(0, 0);
  editor.dragMove(0, 0);
  editor.dragEnd(0, 0, 0);
  const filled = placedPoses(editor, refId).filter(
    (pose) => !stacked.some((laid) => laid.join() === pose.join()),
  );

  expect({ stacked, filledRows: [...new Set(filled.map(([, z]) => z))] }).toEqual({
    stacked: [
      [0, -20, 0],
      [0, 0, 3],
    ],
    filledRows: [20],
  });
  expect(filled.length).toBeGreaterThan(1);
}, 120_000);

it("skips and reports the tiles a click would refuse, counts the tiles already holding that plate as already there, places the rest, and one undo takes the whole fill back", async () => {
  const { editor, backend, catalog } = await startEditor([]);
  const refId = catalog.itemRefId(BASEPLATE) ?? -1;
  const place = placer(editor, backend);
  editor.setPlacementMode("precise");
  expect((await place(BASEPLATE, 960, 320)).placements).toBe(1);
  expect((await place(BASEPLATE, 1640, 320)).placements).toBe(2);
  editor.setPlacementMode("assist");
  const seen = () => {
    const { placements, lastFill, history } = editor.snapshot();
    return {
      placements,
      placed: lastFill?.placed ?? null,
      refused: lastFill?.refused ?? null,
      alreadyThere: lastFill?.alreadyThere ?? null,
      overlap: lastFill?.reason?.includes("overlaps 3811 Baseplate 32 x 32") ?? null,
      undo: history.undoLabel,
    };
  };

  dragFill(editor, backend, [320, 320], [1900, 330]);
  const filled = seen();
  editor.undo(0);
  const undone = seen();
  editor.redo(0);

  expect(filled).toEqual({
    placements: 3,
    placed: 1,
    refused: 1,
    alreadyThere: 1,
    overlap: true,
    undo: "fill (1 placement)",
  });
  expect(undone).toEqual({
    placements: 2,
    placed: null,
    refused: null,
    alreadyThere: null,
    overlap: null,
    undo: "place",
  });
  expect(placedPoses(editor, refId)).toEqual([
    [320, 320, 0],
    [960, 320, 0],
    [1640, 320, 0],
  ]);
}, 120_000);

it("fills the active plan's tables with a user's model, inside the tables, and the plan counts every tile", async () => {
  const userModel = "brick-2x4";
  const { editor, catalog, container } = await startEditor([], new BundleDirectoryFetcher(), [
    userModel,
  ]);
  const brick = `omr:${userModel}`;
  await loadCatalogItem(catalog, brick);
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -160, minZ: 0, maxX: 1440, maxZ: 640 });
  await chosen(editor, brick);

  editor.fillTables(0);
  const filled = {
    placements: editor.snapshot().placements,
    inside: plans.insideCount(planId),
    issues: plans.issues(planId).length,
  };
  editor.undo(0);

  expect(filled).toEqual({ placements: 320, inside: 320, issues: 0 });
  expect({ placements: editor.snapshot().placements, inside: plans.insideCount(planId) }).toEqual({
    placements: 0,
    inside: 0,
  });
}, 120_000);

it.each([{ snapRoads: true }, { snapRoads: false }] as const)(
  "with road snapping $snapRoads, fills road straights against a dual carriageway's end without refusing the tile whose end mismatches it, and the readout counts the mismatch",
  async ({ snapRoads }) => {
    const { editor, backend } = await startEditor([]);
    await placer(editor, backend)(DUAL_CARRIAGEWAY, 320, -320);
    editor.setSnapRoads(snapRoads);
    await chosen(editor, ROAD_STRAIGHT);

    dragFill(editor, backend, [320, 320], [1620, 1620]);
    const { lastFill, roads, placements } = editor.snapshot();

    expect({
      refused: lastFill?.refused ?? 0,
      mismatched: roads.mismatchedCells > 0,
      placements,
    }).toEqual({ refused: 0, mismatched: true, placements: 1 + 9 });
  },
  120_000,
);

it("refuses a fill tile where a held train would stand on the rails, and places the rest on the ground", async () => {
  const { editor, backend, catalog } = await startEditor([LOCOMOTIVE.slice(4)]);
  drawOval(editor, backend);
  await loadCatalogItem(catalog, LOCOMOTIVE);
  await chosen(editor, LOCOMOTIVE);

  dragFill(editor, backend, [-640, -640], [640, 640]);
  const { lastFill, placements } = editor.snapshot();

  expect({
    placed: lastFill?.placed,
    refusedSome: (lastFill?.refused ?? 0) > 0,
    reason: lastFill?.reason,
    placements,
    trains: trainsOf(editor),
  }).toEqual({
    placed: placements,
    refusedSome: true,
    reason: `${LOCOMOTIVE_LABEL} would stand on the rails there. Set it on the rails with a click.`,
    placements: expect.any(Number),
    trains: [],
  });
  expect(placements).toBeGreaterThan(0);
}, 120_000);

it("offers the fill grid key only while a part is in hand, and leaves selecting and the camera live everywhere", async () => {
  const { editor } = await startEditor([]);
  const live = (id: CommandId) => commandEnabled(id, editor.snapshot());
  const selecting = (["cycle-fill-grid", "select-tool", "fit-all", "zoom-in"] as const).map(live);
  await chosen(editor, BASEPLATE);
  const placing = (["cycle-fill-grid", "select-tool", "fit-all", "zoom-in"] as const).map(live);

  expect({ selecting, placing }).toEqual({
    selecting: [false, true, true, true],
    placing: [true, true, true, true],
  });
}, 120_000);

it("cancels a fill mid-drag with the part kept in hand, so its release places nothing and the next drag starts afresh", async () => {
  const { editor, backend } = await startEditor([]);
  await chosen(editor, BASEPLATE);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  backend.aim(1900, 1900);
  editor.pointerMove(0, 0);
  editor.dragMove(0, 0);
  const drafted = editor.snapshot().fillDraft?.wanted ?? 0;
  const cancellable = commandEnabled("cancel", editor.snapshot());
  editor.cancelGesture();
  editor.dragEnd(0, 0, 0);
  const released = {
    placements: editor.snapshot().placements,
    fillDraft: editor.snapshot().fillDraft,
    lastFill: editor.snapshot().lastFill,
    held: editor.snapshot().activeItem,
    cancellable: commandEnabled("cancel", editor.snapshot()),
  };
  dragFill(editor, backend, [0, 0], [1260, 10]);

  expect({ drafted: drafted > 1, cancellable }).toEqual({ drafted: true, cancellable: true });
  expect(released).toEqual({
    placements: 0,
    fillDraft: null,
    lastFill: null,
    held: BASEPLATE,
    cancellable: false,
  });
  expect(editor.snapshot().lastFill?.placed).toBe(editor.snapshot().placements);
  expect(editor.snapshot().placements).toBe(3);
}, 120_000);

const RAISED_ROAD = "ldraw:69958@72";
const USER_TRACK = "switch-then-reversed-curve";
const DRAG_STEP_LDU = 40;
const QUARTER_TURN_STEPS = 4;
const REACH_LDU = 400;
const ONE_STRAIGHT_LDU = 320;

type PlanPoint = readonly [number, number];

function trackDrawer(editor: IEditor, backend: AimedBackend, item: string = TRACK_ITEM_ID) {
  return (from: PlanPoint, to: PlanPoint, beforeRelease: () => void = () => undefined) => {
    editor.chooseItem(item);
    backend.aim(from[0], from[1]);
    editor.pointerMove(0, 0);
    editor.dragStart(0, 0);
    const steps = Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / DRAG_STEP_LDU);
    for (let step = 1; step <= steps; step++) {
      backend.aim(
        from[0] + ((to[0] - from[0]) * step) / steps,
        from[1] + ((to[1] - from[1]) * step) / steps,
      );
      editor.dragMove(0, 0);
    }
    beforeRelease();
    editor.dragEnd(0, 0, 0);
    const { track } = editor.snapshot();
    return {
      pieces: track?.pieces ?? 0,
      lastCommit: track?.lastCommit ?? null,
      lastBlock: track?.lastBlock ?? null,
      lastWithheld: track?.lastWithheld ?? null,
      lastUnsupported: track?.lastUnsupported ?? null,
    };
  };
}

async function supportChecked(editor: IEditor): Promise<void> {
  await snapshotWhen(
    editor,
    (snapshot) => snapshot.studChecks === 0 && snapshot.track?.unsupported !== null,
  );
}

function holdAndClick(editor: IEditor, backend: AimedBackend, piece: string, at: PlanPoint) {
  editor.dropTrackEnd();
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${piece}`);
  backend.aim(at[0], at[1]);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const { refusedClicks, lastRefusal, track } = editor.snapshot();
  return { refusedClicks, reason: lastRefusal?.reason ?? null, pieces: track?.pieces ?? 0 };
}

async function crossingOverRoad(inUsersModel: boolean) {
  const { editor, backend } = await startImportingEditor();
  const place = placer(editor, backend);
  if (inUsersModel) {
    const street = userRoadFile("my-street-with-grass.ldr", [
      "1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336p04.dat",
      "1 2 640 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
    ]);
    await place(await importUserFile(editor, "my-street-with-grass.ldr", street), 320, 0);
  } else {
    await place(ROAD_STRAIGHT, 0, 0);
    await place(BASEPLATE_32, 640, 0);
  }
  await supportChecked(editor);
  const across = trackDrawer(editor, backend)([-480, 0], [480, 0]);
  return { pieces: across.pieces, crossings: editor.dump().crossings };
}

it("lays track across the road inside a user's own street model as the same level crossing, ramps and all, as across the palette's road plate", async () => {
  const palette = await crossingOverRoad(false);
  expect(palette.crossings).toHaveLength(1);
  expect(palette.crossings[0]?.roadwayCells).toBeGreaterThan(0);
  expect(await crossingOverRoad(true)).toEqual(palette);
}, 240_000);

it("lays a run across a road plate's roadway as a level crossing reported unsupported, with ramps on the verge studs; a raised plate stops a run short and can't be dropped onto track", async () => {
  const { editor, backend } = await startEditor([]);
  const place = placer(editor, backend);
  const draw = trackDrawer(editor, backend);
  await place(ROAD_STRAIGHT, 0, 0);
  await supportChecked(editor);

  const across = draw([-480, 0], [480, 0]);
  const hud = toolHints(editor.snapshot());
  const [crossing, ...others] = editor.dump().crossings;
  expect(across).toMatchObject({
    lastCommit: "laid",
    lastBlock: null,
    lastWithheld: null,
    lastUnsupported: {
      pieces: expect.any(Number),
      block: { kind: "model", label: expect.stringContaining("44336p04"), unseated: true },
    },
  });
  expect(hud).toMatchObject({
    title: "Laid unsupported",
    detail: expect.stringContaining("unsupported on"),
  });
  expect(editor.snapshot().track?.unsupported).toBeGreaterThan(0);
  expect(others).toEqual([]);
  expect(crossing?.ramps.length).toBeGreaterThan(0);
  for (const ramp of crossing?.ramps ?? []) expect(ramp.studMates).toBeGreaterThan(0);

  await place(RAISED_ROAD, 0, 1600);
  const through = draw([-800, 1600], [480, 1600]);
  expect(through.lastBlock).toEqual({
    kind: "model",
    label: expect.stringContaining("69958"),
    unseated: false,
  });

  editor.setSnapRoads(false);
  const onto = await place(RAISED_ROAD, -500, 0);
  expect(onto.reason).toMatch(/69958 .* would cross the track laid there$/u);
}, 120_000);

it("with Smart track off, stops a run short at a user's brick model or track it doesn't join and names it, refuses a held piece or the model dropped onto track, and lays a run that joins an open end", async () => {
  const { editor, backend, catalog } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [USER_BRICK],
    (bound) => {
      bound.rebind(SMART_TRACK_STORE).toConstantValue(new MemorySmartTrackStore(false));
    },
  );
  const brick = `omr:${USER_BRICK}`;
  await loadCatalogItem(catalog, brick);
  const place = placer(editor, backend);
  const draw = trackDrawer(editor, backend);
  await place(brick, 0, 0);
  const label = editor.snapshot().catalog.find((item) => item.id === brick)?.label ?? brick;

  const throughBrick = draw([-480, 0], [480, 0]);
  const beside = draw([-480, 400], [480, 400]);
  const acrossTrack = draw([440, -300], [440, 700]);
  const fromOpenEnd = draw([480, 400], [800, 400]);
  const heldOntoBrick = holdAndClick(editor, backend, TRACK_STRAIGHT, [0, 0]);
  editor.chooseItem(null);
  const brickOntoTrack = await place(brick, 0, 400);

  expect(throughBrick.lastBlock).toEqual({ kind: "model", label, unseated: false });
  expect(beside).toMatchObject({ lastCommit: "laid", lastBlock: null });
  expect(acrossTrack.lastBlock).toEqual({ kind: "track" });
  expect(fromOpenEnd.pieces).toBeGreaterThan(acrossTrack.pieces);
  expect(fromOpenEnd).toMatchObject({ lastCommit: "laid", lastBlock: null });
  expect(heldOntoBrick).toMatchObject({
    pieces: fromOpenEnd.pieces,
    reason: `Train Track 9V Straight would run into ${label}`,
  });
  expect(brickOntoTrack.reason).toBe(`${label} would cross the track laid there`);
}, 120_000);

function outwardFrom(
  end: { readonly xLdu: number; readonly zLdu: number; readonly heading: number },
  reach: number,
) {
  const radians = (end.heading * Math.PI) / (2 * QUARTER_TURN_STEPS);
  return [end.xLdu + reach * Math.cos(radians), end.zLdu + reach * Math.sin(radians)] as const;
}

it("lets a run start from or close onto the open end of a user's track model and stops one short at its track", async () => {
  const { editor, backend, catalog } = await startEditor([], new BundleDirectoryFetcher(), [
    USER_TRACK,
  ]);
  const container = `omr:${USER_TRACK}`;
  await loadCatalogItem(catalog, container);
  await placer(editor, backend)(container, 0, 0);
  const draw = trackDrawer(editor, backend);
  const [from, onto] = editor
    .dump()
    .trackEnds.filter(
      (open) =>
        open.heading % QUARTER_TURN_STEPS === 0 &&
        Number.isInteger(open.xLdu / 20) &&
        Number.isInteger(open.zLdu / 20),
    );
  if (!from || !onto) {
    throw new Error(`${USER_TRACK} has no two open ends on the stud grid facing a quarter turn`);
  }

  const joined = draw([from.xLdu, from.zLdu], outwardFrom(from, REACH_LDU));
  const closed = draw(outwardFrom(onto, ONE_STRAIGHT_LDU), [onto.xLdu, onto.zLdu]);
  const stillOpen = editor.dump().trackEnds;
  const crossing = draw([-160, -600], [-160, 400]);

  expect(joined).toMatchObject({ pieces: 1, lastCommit: "laid", lastBlock: null });
  expect(closed).toMatchObject({ pieces: 2, lastCommit: "joined", lastBlock: null });
  expect(stillOpen).not.toContainEqual(
    expect.objectContaining({ xLdu: onto.xLdu, zLdu: onto.zLdu }),
  );
  expect(crossing.lastBlock).toEqual({ kind: "track" });
}, 120_000);

it("snaps a held model's own track onto the open end of laid track, shows that end as its target and joins it exactly when placed, for a user's own file of 9V straights beside a brick hut, and offers no join once turned off the end's heading", async () => {
  const { editor, backend, frame } = await startImportingEditor();
  const file = await importUserFile(
    editor,
    "my-9v-halt.ldr",
    userRoadFile("my-9v-halt.ldr", [
      "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 4 0 -16 -120 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 15 0 -40 -120 1 0 0 0 1 0 0 0 1 3022.dat",
    ]),
  );
  await placer(editor, backend)(file, 0, 0);
  trackDrawer(editor, backend)([ONE_STRAIGHT_LDU, 0], [3 * ONE_STRAIGHT_LDU, 0]);
  editor.chooseItem(null);
  const joined = groupOutcome(editor);
  const placedAt = editor.dump().placements;
  expect(selectAt(editor, backend, 0, -6 * STUD)?.item).toBe(file);
  editor.deleteSelection(0);
  const apart = groupOutcome(editor);
  const freed = editor.dump().trackEnds.find((end) => end.heading === WEST_HEADING);
  await chosen(editor, file);
  const offered = async (x: number, z: number) => {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    const placement = (await settledHover(editor, frame))?.placement;
    return {
      pose: placement?.pose,
      accepted: placement?.accepted,
      joints: placement?.joints,
      targets: backend.trackEnds
        .filter((marker) => marker.kind === "target")
        .map((marker) => [marker.xLdu, marker.zLdu]),
    };
  };

  const nearby = [await offered(2 * STUD, STUD), await offered(-STUD, -2 * STUD)];
  editor.click(0, 0, 0);
  const placed = groupOutcome(editor);
  editor.undo(0);
  editor.rotate(0);
  const turned = await offered(2 * STUD, STUD);

  expect({ poses: apart.poses, openEnds: apart.openEnds }).toEqual({ poses: [], openEnds: 2 });
  const snapped = {
    pose: {
      x: placedAt.x[0],
      z: placedAt.z[0],
      yPlates: placedAt.yPlates[0],
      rot: placedAt.rot[0],
    },
    accepted: true,
    joints: 1,
    targets: [[freed?.xLdu, freed?.zLdu]],
  };
  expect(nearby).toEqual([snapped, snapped]);
  expect({ ...placed, undo: null, undoDepth: 0 }).toEqual({ ...joined, undo: null, undoDepth: 0 });
  expect(placed.undo).toBe("place");
  expect(turned).toMatchObject({
    pose: { x: 2 * STUD, z: STUD },
    joints: 0,
    targets: [],
  });
}, 120_000);

it("snaps a held paste and a held move of a user's own track file onto laid track's open end, shows that end as the target, counts the join and joins it exactly when dropped, and offers no join once the paste is turned", async () => {
  const { editor, backend } = await startImportingEditor();
  const file = await importUserFile(
    editor,
    "my-9v-halt.ldr",
    userRoadFile("my-9v-halt.ldr", [
      "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 4 0 -16 -120 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 15 0 -40 -120 1 0 0 0 1 0 0 0 1 3022.dat",
    ]),
  );
  await placer(editor, backend)(file, 0, 0);
  trackDrawer(editor, backend)([ONE_STRAIGHT_LDU, 0], [3 * ONE_STRAIGHT_LDU, 0]);
  editor.chooseItem(null);
  const laid = groupOutcome(editor);
  const runEnd = editor.dump().trackEnds.find((end) => end.heading === EAST_HEADING);
  const haltEnd = editor.dump().trackEnds.find((end) => end.heading === WEST_HEADING);
  if (!runEnd || !haltEnd) throw new Error("the halt and its run have no two open ends");
  const joinedAt = runEnd.xLdu - haltEnd.xLdu;
  expect(selectAt(editor, backend, 0, -6 * STUD)?.item).toBe(file);
  const pivot = editor.snapshot().selection?.pivotStuds;
  if (!pivot) throw new Error("the selection has no pivot");
  const held = (x: number, z: number) => {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    if (editor.snapshot().gesture?.kind === "move") editor.selectDragMove(0, 0);
    const gesture = editor.snapshot().gesture;
    return {
      ghost: backend.ghost,
      joins: gesture?.kind === "paste" || gesture?.kind === "move" ? gesture.trackJoins : null,
      targets: backend.trackEnds
        .filter((marker) => marker.kind === "target")
        .map((marker) => [marker.xLdu, marker.zLdu]),
    };
  };

  editor.copySelection();
  editor.pasteClipboard();
  const pasting = held(pivot.x * STUD + joinedAt + 2 * STUD, pivot.z * STUD + STUD);
  editor.rotate(0);
  const turned = held(pivot.x * STUD + joinedAt + 2 * STUD, pivot.z * STUD + STUD);
  editor.rotate(0, -1);
  held(pivot.x * STUD + joinedAt - STUD, pivot.z * STUD - 2 * STUD);
  editor.click(0, 0, 0);
  const pasted = groupOutcome(editor);
  selectAt(editor, backend, 0, -6 * STUD);
  editor.moveSelectionBy(0, 16 * STUD, 0);
  const nudged = groupOutcome(editor);
  backend.aim(0, 10 * STUD);
  editor.selectDragStart(0, 0, false);
  const dragging = held(2 * STUD, 10 * STUD - 16 * STUD - STUD);
  editor.selectDragEnd(0, 0, 0);
  const dropped = groupOutcome(editor);

  const target = [[runEnd.xLdu, runEnd.zLdu]];
  expect(pasting).toEqual({ ghost: { x: joinedAt, z: 0, rot: 0 }, joins: 1, targets: target });
  expect(turned).toMatchObject({ joins: 0, targets: [] });
  expect(pasted.poses).toEqual(
    [...laid.poses, shiftedLayoutPose(laid.poses[0] ?? "", joinedAt, 0)].toSorted(),
  );
  expect({ openEnds: pasted.openEnds, joins: pasted.joins }).toEqual({
    openEnds: laid.openEnds,
    joins: (laid.joins ?? 0) + 2,
  });
  expect({ openEnds: nudged.openEnds, joins: nudged.joins }).toEqual({
    openEnds: (pasted.openEnds ?? 0) + 2,
    joins: (pasted.joins ?? 0) - 1,
  });
  expect(dragging).toEqual({
    ghost: { x: 0, z: 0, rot: 0 },
    joins: 1,
    targets: [[haltEnd.xLdu + ONE_STRAIGHT_LDU * 2, haltEnd.zLdu]],
  });
  expect({ poses: dropped.poses, openEnds: dropped.openEnds, joins: dropped.joins }).toEqual({
    poses: pasted.poses,
    openEnds: pasted.openEnds,
    joins: pasted.joins,
  });
}, 120_000);

it("a user's own track file dragged off the table onto a user's raised module, beside a run laid on that module, counts its join with the run and shows the run's end as the target at the module's height, mates with the module's studs as a pick there does, and drops joined", async () => {
  const { editor, backend, catalog, frame } = await startEditor(
    [PLAIN_MODULE_MODEL],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      const loader = bound.get(PART_BUNDLE_LOADER);
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(loader, servedConnectors(loader)));
    },
  );
  await loadCatalogItem(catalog, PLAIN_MODULE);
  const file = await importUserFile(
    editor,
    "my-wide-halt.ldr",
    userRoadFile("my-wide-halt.ldr", [
      "1 72 -160 0 0 1 0 0 0 1 0 0 0 1 53401.dat",
      "1 72 160 0 0 1 0 0 0 1 0 0 0 1 53401.dat",
      "1 4 0 -24 -120 1 0 0 0 1 0 0 0 1 3001.dat",
    ]),
  );
  const place = placer(editor, backend);
  await place(PLAIN_MODULE, 0, 0);
  await place(PLAIN_MODULE, 2 * STRAIGHT_53401_LDU, 0);
  await place(file, 0, 0);
  const onModule = posesOf(editor).find((pose) => pose.startsWith(file));
  const haltEast = editor.dump().trackEnds.find((end) => end.heading === EAST_HEADING);
  if (!onModule || !haltEast) throw new Error("the halt isn't on the module with an open end");
  const [haltX = 0, haltZ = 0] = onModule.split(" ")[1]?.split(",").map(Number) ?? [];
  const raised = Number(onModule.split(" y")[1]);
  editor.chooseItem(PLASTIC_TRACK);
  editor.raiseTrack(haltEast.yPlates - (editor.snapshot().track?.height.drawingPlates ?? 0));
  dragTrack(
    editor,
    backend,
    [haltEast.xLdu, haltEast.zLdu],
    [haltEast.xLdu + 2 * STRAIGHT_53401_LDU, haltEast.zLdu],
  );
  editor.chooseItem(null);
  expect(selectAt(editor, backend, haltX, haltZ)?.item).toBe(file);
  editor.deleteSelection(0);
  const runEnd = editor.dump().trackEnds.find((end) => end.heading === WEST_HEADING);
  if (!runEnd) throw new Error("the run laid on the module has no open west end");
  await chosen(editor, file);
  backend.aim(haltX, haltZ);
  editor.pointerMove(0, 0);
  const picked = (await settledHover(editor, frame))?.placement;
  await place(file, haltX, TABLE_AWAY_Z);
  editor.chooseItem(null);
  const apart = groupOutcome(editor);
  expect(selectAt(editor, backend, haltX, TABLE_AWAY_Z)?.item).toBe(file);
  backend.aim(haltX, TABLE_AWAY_Z);
  editor.selectDragStart(0, 0, false);
  backend.aim(haltX, haltZ);
  editor.pointerMove(0, 0);
  editor.selectDragMove(0, 0);
  const gesture = await settledGesture(editor, frame);
  const held = gesture?.kind === "move" ? gesture : null;
  const hint = toolHints(editor.snapshot()).detail;
  const targets = backend.trackEnds
    .filter((marker) => marker.kind === "target")
    .map((marker) => [marker.xLdu, marker.zLdu]);
  editor.selectDragEnd(0, 0, 0);
  const dropped = groupOutcome(editor);

  expect(raised).toBeGreaterThan(0);
  expect(picked?.joints ?? 0).toBeGreaterThan(1);
  expect({
    pose: held?.placement?.pose,
    joints: held?.placement?.joints,
    mates: held?.placement?.mates,
    trackJoins: held?.trackJoins,
    refusal: held?.refusal,
    hint,
    targets,
  }).toEqual({
    pose: { x: haltX, z: haltZ, yPlates: raised, rot: 0 },
    joints: picked?.joints,
    mates: picked?.mates,
    trackJoins: 1,
    refusal: null,
    hint: `by 0, ${(haltZ - TABLE_AWAY_Z) / STUD} studs · joins 1 track end`,
    targets: [[runEnd.xLdu, runEnd.zLdu]],
  });
  expect({ openEnds: dropped.openEnds, joins: dropped.joins }).toEqual({
    openEnds: (apart.openEnds ?? 0) - 2,
    joins: (apart.joins ?? 0) + 1,
  });
}, 120_000);

const TABLE_AWAY_Z = 2000;
const WEST_HEADING = 8;
const EAST_HEADING = 0;
const RUN_STRAIGHTS = 3;

function alongQuarterTurn(
  end: { readonly xLdu: number; readonly zLdu: number; readonly heading: number },
  reach: number,
) {
  const [x, z] = outwardFrom(end, reach);
  return [end.xLdu + Math.round(x - end.xLdu), end.zLdu + Math.round(z - end.zLdu)] as const;
}

async function runsOffUsersSwitch() {
  const started = await startEditor([LOCOMOTIVE.slice(4)], new BundleDirectoryFetcher(), [
    USER_TRACK,
  ]);
  const { editor, backend, catalog } = started;
  const carrier = `omr:${USER_TRACK}`;
  await loadCatalogItem(catalog, carrier);
  await placer(editor, backend)(carrier, 0, 0);
  const ends = editor.dump().trackEnds;
  const points = ends.find((open) => open.heading === WEST_HEADING);
  const [branch, main] = ends
    .filter((open) => open.heading === EAST_HEADING)
    .toSorted((a, b) => a.zLdu - b.zLdu);
  if (!points || !main || !branch || ends.length !== 3) {
    throw new Error(`${USER_TRACK} has no points end and two exits: ${JSON.stringify(ends)}`);
  }
  const draw = trackDrawer(editor, backend);
  const runLdu = RUN_STRAIGHTS * ONE_STRAIGHT_LDU;
  const west = draw([points.xLdu, points.zLdu], alongQuarterTurn(points, runLdu)).pieces;
  const east = draw([main.xLdu, main.zLdu], alongQuarterTurn(main, runLdu)).pieces - west;
  const apart = draw([-runLdu, 2 * runLdu], [runLdu, 2 * runLdu]).pieces - west - east;
  editor.chooseItem(null);
  return {
    ...started,
    carrier,
    counts: { west, east, apart },
    at: {
      west: alongQuarterTurn(points, ONE_STRAIGHT_LDU / 2),
      east: alongQuarterTurn(main, ONE_STRAIGHT_LDU / 2),
      apart: [ONE_STRAIGHT_LDU / 2, 2 * runLdu] as const,
      carrier: [main.xLdu - ONE_STRAIGHT_LDU / 2, main.zLdu] as const,
    },
  };
}

function pathSelected(
  editor: IEditor,
  backend: AimedBackend,
  at: readonly [number, number],
  scope: "run" | "network",
) {
  backend.aim(...at);
  const took = editor.selectTrackPath(0, 0, scope);
  const selection = editor.snapshot().selection;
  const primary = selection?.primary;
  return {
    took,
    tally: selection?.tally ?? null,
    items: selectedItems(editor),
    primary: primary?.kind === "track" ? [primary.centreX, primary.centreZ] : primary?.item,
  };
}

function laidStraights(count: number): ReadonlyArray<string> {
  return Array.from({ length: count }, () => STRAIGHT_PIECE);
}

describe("track path select", () => {
  it("selects a laid run up to the switch in a user's track model, takes in the model when the run reaches that switch through the model's own track, and Shift adds all the track joined to it to what's selected, so two networks apart can be selected together", async () => {
    const { editor, backend, carrier, counts, at } = await runsOffUsersSwitch();

    expect(counts).toEqual({ west: RUN_STRAIGHTS, east: RUN_STRAIGHTS, apart: expect.any(Number) });
    expect({
      west: pathSelected(editor, backend, at.west, "run"),
      east: pathSelected(editor, backend, at.east, "run"),
      network: pathSelected(editor, backend, at.west, "network"),
      apart: pathSelected(editor, backend, at.apart, "network"),
    }).toEqual({
      west: {
        took: true,
        tally: { models: 0, pieces: counts.west, trains: 0 },
        items: laidStraights(counts.west),
        primary: at.west,
      },
      east: {
        took: true,
        tally: { models: 1, pieces: counts.east, trains: 0 },
        items: [carrier, ...laidStraights(counts.east)],
        primary: at.east,
      },
      network: {
        took: true,
        tally: { models: 1, pieces: counts.west + counts.east, trains: 0 },
        items: [carrier, ...laidStraights(counts.west + counts.east)],
        primary: at.west,
      },
      apart: {
        took: true,
        tally: { models: 1, pieces: counts.west + counts.east + counts.apart, trains: 0 },
        items: [carrier, ...laidStraights(counts.west + counts.east + counts.apart)],
        primary: at.apart,
      },
    });
  }, 120_000);

  it("leaves a double-click on a user's model, or on track while the track tool is held, to frame what's selected", async () => {
    const { editor, backend, carrier, at } = await runsOffUsersSwitch();
    selectAt(editor, backend, ...at.carrier);

    const onModel = pathSelected(editor, backend, at.carrier, "run");
    editor.chooseItem(TRACK_ITEM_ID);
    const whileDrawing = pathSelected(editor, backend, at.west, "network");

    expect(onModel).toEqual({
      took: false,
      tally: { models: 1, pieces: 0, trains: 0 },
      items: [carrier],
      primary: carrier,
    });
    expect(whileDrawing).toEqual({ took: false, tally: null, items: [], primary: undefined });
  }, 120_000);
});

function eastmostEndFacing(editor: IEditor, heading: number) {
  const ends = editor.dump().trackEnds.filter((open) => open.heading === heading);
  const east = ends.toSorted((a, b) => b.xLdu - a.xLdu || b.zLdu - a.zLdu)[0];
  if (!east) throw new Error(`no open end faces heading ${heading}`);
  return east;
}

it("lays a switch clicked in the library on the end drawn from a user's own track model where the held switch drops there, previews it on the exit that carries straight on, repeats it on Enter, and turns it on Q to attach by its next end", async () => {
  const { editor, backend, catalog } = await startEditor([], new BundleDirectoryFetcher(), [
    USER_TRACK,
  ]);
  const container = `omr:${USER_TRACK}`;
  await loadCatalogItem(catalog, container);
  await placer(editor, backend)(container, 0, 0);
  const from = eastmostEndFacing(editor, 0);
  trackDrawer(editor, backend)([from.xLdu, from.zLdu], outwardFrom(from, REACH_LDU));
  const drawn = editor.dump().laidTrack.length;
  const end = eastmostEndFacing(editor, 0);
  const item = `${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`;
  const label = editor.snapshot().catalog.find((entry) => entry.id === item)?.label;
  const joinsDrawn = editor.snapshot().track?.joins ?? 0;
  const previewed = () => {
    const extend = editor.snapshot().track?.extend;
    return { continuing: extend?.continuing, choice: extend?.choices[extend.index] };
  };

  editor.pointerLeave();
  editor.chooseItem(item);
  const clicked = {
    mode: editor.snapshot().mode,
    activeItem: editor.snapshot().activeItem,
    undo: editor.snapshot().history.undoLabel,
    joins: (editor.snapshot().track?.joins ?? 0) - joinsDrawn,
    ...previewed(),
  };
  const hud = toolHints(editor.snapshot());
  const straightExit = eastmostEndFacing(editor, end.heading);
  editor.extendTrack(null, 0);
  const repeated = {
    joins: (editor.snapshot().track?.joins ?? 0) - joinsDrawn,
    exitJoined: !editor
      .dump()
      .trackEnds.some((open) => open.xLdu === straightExit.xLdu && open.zLdu === straightExit.zLdu),
  };
  editor.cycleConnector();
  const turned = previewed().choice;
  editor.extendTrack(null, 0);
  const [first, second, third] = editor.dump().laidTrack.slice(drawn);
  for (let step = 0; step < 3; step++) editor.undo(0);
  holdAndClick(editor, backend, RIGHT_SWITCH, [end.xLdu, end.zLdu]);
  const dropped = editor.dump().laidTrack.slice(drawn);

  expect(clicked).toEqual({
    mode: "track",
    activeItem: TRACK_ITEM_ID,
    undo: "lay 1 piece",
    joins: 1,
    continuing: true,
    choice: {
      kind: "piece",
      piece: { label, end: 0, ends: 3 },
      straights: 1,
      curves: 0,
      joinsEnd: false,
      blocked: null,
    },
  });
  expect(hud.title).toBe(`Next piece: ${label}`);
  expect(hud.hints).toContainEqual(expect.objectContaining({ command: "next-connector" }));
  expect(straightExit.xLdu).toBeGreaterThan(end.xLdu);
  expect(repeated).toEqual({ joins: 2, exitJoined: true });
  expect(turned).toMatchObject({ kind: "piece", piece: { end: 1, ends: 3 }, blocked: null });
  expect(dropped).toEqual([first]);
  expect(second).toMatchObject({ ref: first?.ref, heading: first?.heading });
  expect(third).toMatchObject({
    ref: first?.ref,
    heading: ((first?.heading ?? 0) + ZETA16_ORDER / 2) % ZETA16_ORDER,
  });
}, 120_000);

it("drops a held switch into the straights laid off a user's own track model in place of two of them, still joined to the model's track, as one undo step, and never lifts the model's own track or track a train stands on", async () => {
  const { editor, backend, catalog, at } = await runsOffUsersSwitch();
  const laid = editor.dump().laidTrack;
  const ends = editor.dump().trackEnds;
  const refusedBefore = editor.snapshot().refusedClicks;

  editor.chooseItem(`${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`);
  backend.aim(...at.west);
  editor.pointerMove(0, 0);
  const hud = toolHints(editor.snapshot());
  editor.click(0, 0, 0);
  const dropped = {
    pieces: editor.dump().laidTrack.length,
    ends: editor.dump().trackEnds.length,
    undo: editor.snapshot().history.undoLabel,
  };
  editor.undo(0);
  const undone = { laid: editor.dump().laidTrack, ends: editor.dump().trackEnds };
  const onModel = holdAndClick(editor, backend, RIGHT_SWITCH, at.carrier);
  await loadCatalogItem(catalog, LOCOMOTIVE);
  await placer(editor, backend)(LOCOMOTIVE, 0, at.apart[1]);
  const underTrain = holdAndClick(editor, backend, RIGHT_SWITCH, at.apart);

  expect(hud.detail).toBe("replaces 2 pieces · 1 end open");
  expect(dropped).toEqual({
    pieces: laid.length - 1,
    ends: ends.length + 1,
    undo: "lay 1 piece in place of 2",
  });
  expect(undone).toEqual({ laid, ends });
  expect(onModel).toMatchObject({ refusedClicks: refusedBefore + 1, pieces: laid.length });
  expect(underTrain).toEqual({
    refusedClicks: refusedBefore + 2,
    reason: expect.stringContaining(`would run into ${LOCOMOTIVE_LABEL}`),
    pieces: laid.length,
  });
}, 120_000);

const WIDE_CURVE = "fxbricks:FxTrackR56";
const WIDE_CURVE_ITEM = `${TRACK_PIECE_PREFIX}${WIDE_CURVE}`;

it("lays a third-party wide curve only while the world allows third-party parts: refused while off, joined exactly to the open end of a user's own 9V track file once on, kept on while one is laid, and saved with the world, which won't reopen without it", async () => {
  const { editor, backend, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
      bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
    },
  );
  const repository = container.get(WORLD_REPOSITORY);
  const run = await importUserFile(
    editor,
    "my-9v-run.ldr",
    userRoadFile("my-9v-run.ldr", [
      "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
      "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    ]),
  );
  await placer(editor, backend)(run, 0, 0);
  const offered = (): boolean =>
    editor.snapshot().catalog.some((item) => item.id === WIDE_CURVE_ITEM);
  const off = { offered: offered(), vendors: editor.snapshot().thirdPartyVendors };
  const heldBefore = editor.snapshot().activeItem;
  editor.chooseItem(WIDE_CURVE_ITEM);
  const refusedPick = {
    active: editor.snapshot().activeItem,
    refusal: editor.snapshot().thirdPartyRefusal,
  };
  editor.setAllowThirdParty(true);
  const on = offered();
  const eastEnd = { xLdu: ONE_STRAIGHT_LDU, zLdu: 0, heading: 0 };
  const endsBefore = editor.dump().trackEnds;
  const laid = holdAndClick(editor, backend, WIDE_CURVE, [ONE_STRAIGHT_LDU, 0]);
  const commit = editor.snapshot().track?.lastCommit;
  const endsAfter = editor.dump().trackEnds;
  editor.setAllowThirdParty(false);
  const turnedOff = {
    allow: editor.snapshot().allowThirdParty,
    refusal: editor.snapshot().thirdPartyRefusal,
  };
  const archive = await repository.readArchive((await editor.exportWorld()).bytes);
  if (!archive.ok) throw new Error(issueText(archive.issues));
  const { allowThirdParty: _flag, ...withoutFlag } = worldHeader(archive.value.manifest);
  const reopenedWithout = await editor.importWorld(
    repository.packArchive({
      ...archive.value,
      manifest: worldManifest(
        withoutFlag,
        archive.value.manifest.shards,
        archive.value.manifest.noteShards,
      ),
    }),
  );
  const refusedOpen = editor.snapshot().fileError;
  const reopened = await editor.importWorld(repository.packArchive(archive.value));

  expect(off).toEqual({ offered: false, vendors: ["Fx Bricks"] });
  expect(refusedPick).toEqual({
    active: heldBefore,
    refusal:
      "Fx Bricks Curve R56 is a third-party part from Fx Bricks: turn on third-party parts in this world to lay it.",
  });
  expect(on).toBe(true);
  expect(endsBefore).toContainEqual(expect.objectContaining(eastEnd));
  expect({ laid, commit }).toMatchObject({
    laid: { refusedClicks: 0, pieces: 1 },
    commit: "joined",
  });
  expect(endsAfter).not.toContainEqual(expect.objectContaining(eastEnd));
  expect(endsAfter).toHaveLength(endsBefore.length);
  expect(
    endsAfter.filter((end) => end.heading === 1 || end.heading === ZETA16_ORDER - 1),
  ).toHaveLength(1);
  expect(turnedOff).toEqual({
    allow: true,
    refusal: "1 laid track piece is third-party. Lift it before turning third-party parts off.",
  });
  expect(archive.value.manifest.allowThirdParty).toBe(true);
  expect(reopenedWithout).toBe(false);
  expect(refusedOpen).toContain(
    "doesn't allow third-party parts, but the world lays Fx Bricks Curve R56 #",
  );
  expect(reopened).toBe(true);
  expect(editor.snapshot().allowThirdParty).toBe(true);
  expect(editor.dump().laidTrack).toEqual([expect.objectContaining({ ref: WIDE_CURVE })]);
}, 120_000);

const BLUEPRINT_RUN_STRAIGHTS = 10;
const SIDING_BESIDE_FILE_LDU = 1440;
const OPEN_GROUND: PlanPoint = [0, 4000];

function heldDetail(editor: IEditor, backend: AimedBackend, at: PlanPoint): string | null {
  backend.aim(...at);
  editor.pointerMove(0, 0);
  return toolHints(editor.snapshot()).detail;
}

function laidState(editor: IEditor) {
  const { laidTrack, trackEnds } = editor.dump();
  return {
    laid: laidTrack.length,
    ends: trackEnds.length,
    undo: editor.snapshot().history.undoLabel,
  };
}

it("drops track blueprints as one undo step each: a passing siding in place of the straights laid off a user's own track file, clear of its baseplate and one straight longer on '.', a reversing loop on the run's open end, and an oval on open ground", async () => {
  const { editor, backend, container } = await startImportingEditor();
  const camera = container.get(EDITOR_CAMERA);
  const file = await importUserFile(
    editor,
    "my-9v-run.ldr",
    userRoadFile("my-9v-run.ldr", [
      "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
      "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    ]),
  );
  await placer(editor, backend)(file, 0, 0);
  const runStart = -ONE_STRAIGHT_LDU;
  const runEnd = runStart - BLUEPRINT_RUN_STRAIGHTS * ONE_STRAIGHT_LDU;
  trackDrawer(editor, backend)([runStart, 0], [runEnd, 0]);
  const run = laidState(editor);
  const hold = (blueprint: Parameters<typeof blueprintId>[0], at: PlanPoint) => {
    editor.chooseItem(blueprintId(blueprint, TRACK_SYSTEM));
    return heldDetail(editor, backend, at);
  };

  const shorter = hold("passing-siding", [runStart - SIDING_BESIDE_FILE_LDU, 0]);
  const keys = {
    longer: commandEnabled("next-track-choice", editor.snapshot()),
    extend: commandEnabled("extend-straight", editor.snapshot()),
  };
  runEditorAction(editor, camera, "next-track-choice", 0);
  const longer = heldDetail(editor, backend, [runStart - SIDING_BESIDE_FILE_LDU, 0]);
  editor.click(0, 0, 0);
  const siding = laidState(editor);
  const onEnd = hold("reversing-loop", [runEnd, 0]);
  editor.click(0, 0, 0);
  const loop = laidState(editor);
  const onGround = hold("oval", OPEN_GROUND);
  editor.click(0, 0, 0);
  const oval = laidState(editor);
  for (let step = 0; step < 3; step++) editor.undo(0);

  expect(keys).toEqual({ longer: true, extend: false });
  expect({ shorter, longer, onEnd, onGround }).toEqual({
    shorter: "replaces 8 pieces",
    longer: "replaces 9 pieces",
    onEnd: "attaches exactly",
    onGround: null,
  });
  expect(siding).toEqual({
    laid: run.laid + 3,
    ends: run.ends,
    undo: "lay 12 pieces in place of 9",
  });
  expect(loop).toMatchObject({ ends: run.ends - 1 });
  expect(loop.undo).toBe(`lay ${loop.laid - siding.laid} pieces`);
  expect(oval).toEqual({ laid: loop.laid + 20, ends: loop.ends, undo: "lay 20 pieces" });
  expect(laidState(editor)).toMatchObject({ laid: run.laid, ends: run.ends });
}, 120_000);

const SHORT_LAID_RUN_STRAIGHTS = 3;

it("says a passing siding held over a short run laid off a user's own track file is too long for that straight, naming both lengths and ',' while a shorter siding exists, and how short the straight is once none does", async () => {
  const { editor, backend, container } = await startImportingEditor();
  const camera = container.get(EDITOR_CAMERA);
  const file = await importUserFile(
    editor,
    "my-9v-run.ldr",
    userRoadFile("my-9v-run.ldr", twoStraightsAt(0)),
  );
  await placer(editor, backend)(file, 0, 0);
  const runStart = -ONE_STRAIGHT_LDU;
  const runEnd = runStart - SHORT_LAID_RUN_STRAIGHTS * ONE_STRAIGHT_LDU;
  trackDrawer(editor, backend)([runStart, 0], [runEnd, 0]);
  const onRun: PlanPoint = [runStart - ONE_STRAIGHT_LDU * 1.5, 0];
  const runStuds = (SHORT_LAID_RUN_STRAIGHTS * ONE_STRAIGHT_LDU) / STUD_LDU;
  editor.chooseItem(blueprintId("passing-siding", TRACK_SYSTEM));
  const held = heldDetail(editor, backend, onRun);
  for (let step = 0; step < SIDING_SHORTER_STEPS; step++) {
    runEditorAction(editor, camera, "previous-track-choice", 0);
  }
  const shortest = heldDetail(editor, backend, onRun);

  expect({ held, shortest }).toEqual({
    held: `too long for this straight: it's ${runStuds} studs and this passing siding spans 128; press , for a shorter one`,
    shortest: `this straight is ${runStuds} studs, too short for a passing siding that spans 96`,
  });
}, 120_000);

it("says how big the held oval is in its holding line, one straight longer on each '.', the size of the oval it then lays", async () => {
  const { editor, backend, container } = await startImportingEditor();
  const camera = container.get(EDITOR_CAMERA);
  editor.chooseItem(blueprintId("oval", TRACK_SYSTEM));
  heldDetail(editor, backend, OPEN_GROUND);
  const held = [toolHints(editor.snapshot()).title];
  for (let step = 0; step < 2; step++) {
    runEditorAction(editor, camera, "next-track-choice", 0);
    heldDetail(editor, backend, OPEN_GROUND);
    held.push(toolHints(editor.snapshot()).title);
  }
  editor.click(0, 0, 0);
  const [x, z] = OPEN_GROUND;
  const reach = 20 * ONE_STRAIGHT_LDU;
  boxSelect(editor, backend, [x - reach, z - reach], [x + reach, z + reach]);
  const laid = editor.snapshot().labels.find((label) => label.kind === "selection")?.text;
  const sized = held.map((title) =>
    /^Holding Oval · (\d+) straights? a side · ([\d.]+) × ([\d.]+) studs$/u.exec(title),
  );
  const [first] = sized;
  const straightStuds = ONE_STRAIGHT_LDU / STUD;

  expect({
    sides: sized.map((match) => Number(match?.[1])),
    longer: sized.map((match) => Number(match?.[2]) - Number(first?.[2])),
    across: sized.map((match) => match?.[3]),
    laid,
  }).toEqual({
    sides: [0, 1, 2].map((step) => Number(first?.[1]) + step),
    longer: [0, straightStuds, 2 * straightStuds],
    across: [first?.[3], first?.[3], first?.[3]],
    laid: expect.stringMatching(new RegExp(`^${sized[2]?.[2]} × ${first?.[3]} studs · `, "u")),
  });
}, 120_000);

function laidBeside(before: ReadonlyArray<TrackRecordV2>, editor: IEditor) {
  const partsBefore = new Set(before.map((record) => record.ref));
  const laid = editor.dump().laidTrack;
  const z = laid.reduce(
    (sum, record) => sum + zeta16ToStuds(zeta16(record.position.map(BigInt))).z,
    0,
  );
  return {
    side: Math.sign(z),
    newParts: laid
      .filter((record) => !partsBefore.has(record.ref))
      .map(({ ref, heading }) => ({ ref, heading })),
    undo: editor.snapshot().history.undoLabel,
  };
}

it("turns a passing siding or a switch held over a user's own track end for end on R and to its other hand on X, still in place of a stretch of the run, with the pointer on the canvas or off it", async () => {
  const { editor, backend } = await startImportingEditor();
  const file = await importUserFile(
    editor,
    "my-9v-run.ldr",
    userRoadFile("my-9v-run.ldr", [
      "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    ]),
  );
  await placer(editor, backend)(file, 0, 0);
  const runStart = -ONE_STRAIGHT_LDU;
  trackDrawer(editor, backend)(
    [runStart, 0],
    [runStart - BLUEPRINT_RUN_STRAIGHTS * ONE_STRAIGHT_LDU, 0],
  );
  const over: PlanPoint = [runStart - SIDING_BESIDE_FILE_LDU, 0];
  const laidWith = (
    item: string,
    keys: ReadonlyArray<"r" | "x">,
    pointer: "on canvas" | "off canvas" = "on canvas",
  ) => {
    const before = editor.dump().laidTrack;
    editor.chooseItem(item);
    heldDetail(editor, backend, over);
    if (pointer === "off canvas") editor.pointerLeave();
    for (const key of keys) {
      if (key === "r") editor.rotate(0);
      else editor.mirrorPiece();
    }
    if (pointer === "off canvas") editor.pointerMove(0, 0);
    const detail = toolHints(editor.snapshot()).detail;
    editor.click(0, 0, 0);
    const laid = laidBeside(before, editor);
    editor.undo(0);
    return { detail, ...laid };
  };
  const siding = blueprintId("passing-siding", TRACK_SYSTEM);
  const sidingAsHeld = laidWith(siding, []);
  const sidingTurned = laidWith(siding, ["r"]);
  const sidingMirrored = laidWith(siding, ["x"]);
  const sidingTurnedBack = laidWith(siding, ["r", "r"]);
  const sidingTurnedBackOffCanvas = laidWith(siding, ["r", "r"], "off canvas");
  const switchPiece = `${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`;
  const switchAsHeld = laidWith(switchPiece, []);
  const switchTurned = laidWith(switchPiece, ["r"]);
  const switchMirrored = laidWith(switchPiece, ["x"]);
  const switchTurnedAndMirrored = laidWith(switchPiece, ["r", "x"]);
  const switchTurnedAndMirroredOffCanvas = laidWith(switchPiece, ["r", "x"], "off canvas");
  const [held] = switchAsHeld.newParts;
  const [otherHand] = switchMirrored.newParts;
  if (!held || !otherHand) throw new Error("the held switch laid nothing");

  expect(new Set([sidingAsHeld, sidingTurned, sidingMirrored].map((laid) => laid.detail))).toEqual(
    new Set(["replaces 8 pieces"]),
  );
  expect(sidingAsHeld.side).not.toBe(0);
  expect({
    turned: { side: sidingTurned.side, undo: sidingTurned.undo },
    mirrored: { side: sidingMirrored.side, undo: sidingMirrored.undo },
    turnedBack: { side: sidingTurnedBack.side, undo: sidingTurnedBack.undo },
    turnedBackOffCanvas: {
      side: sidingTurnedBackOffCanvas.side,
      undo: sidingTurnedBackOffCanvas.undo,
    },
  }).toEqual({
    turned: { side: -sidingAsHeld.side, undo: sidingAsHeld.undo },
    mirrored: { side: -sidingAsHeld.side, undo: sidingAsHeld.undo },
    turnedBack: { side: sidingAsHeld.side, undo: sidingAsHeld.undo },
    turnedBackOffCanvas: { side: sidingAsHeld.side, undo: sidingAsHeld.undo },
  });
  const turnedHeading = (held.heading + ZETA16_ORDER / 2) % ZETA16_ORDER;
  expect({
    turned: switchTurned.newParts,
    mirrored: switchMirrored.newParts,
    turnedAndMirrored: switchTurnedAndMirrored.newParts,
    turnedAndMirroredOffCanvas: switchTurnedAndMirroredOffCanvas.newParts,
  }).toEqual({
    turned: [{ ref: held.ref, heading: turnedHeading }],
    mirrored: [{ ref: expect.not.stringMatching(held.ref), heading: held.heading }],
    turnedAndMirrored: [{ ref: otherHand.ref, heading: turnedHeading }],
    turnedAndMirroredOffCanvas: [{ ref: otherHand.ref, heading: turnedHeading }],
  });
}, 120_000);

const TABLE_VIEW_HALF_WIDTH_LDU = 4_000;
const CLOSE_VIEW_HALF_WIDTH_LDU = 640;

it("starts a drag from an open end of a user's own track file pressed ahead of it within the reach its marker has on screen, so zoomed out to a table the press extends the file's track and zoomed in the same press starts a run of its own, while a drag released there closes onto the end only within 3 studs", async () => {
  const pressedAhead = 6 * STUD;
  const drawnFrom = async (viewHalfWidthLdu: number) => {
    const { editor, backend } = await startImportingEditor();
    backend.viewHalfWidthLdu = viewHalfWidthLdu;
    const file = await importUserFile(
      editor,
      "my-siding-stub.ldr",
      userRoadFile("my-siding-stub.ldr", [
        "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
        "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      ]),
    );
    await placer(editor, backend)(file, 0, 0);
    const ends = editor.dump().trackEnds;
    const east = ends.find((end) => end.heading === 0);
    const west = ends.find((end) => end.heading === ZETA16_ORDER / 2);
    if (!east || !west) throw new Error("the stub has no ends facing east and west");
    const from = east.xLdu + pressedAhead;
    trackDrawer(editor, backend)([from, east.zLdu], [from + 3 * ONE_STRAIGHT_LDU, east.zLdu]);
    const pressed = laidState(editor);
    const to = west.xLdu - pressedAhead;
    trackDrawer(editor, backend)([to - 3 * ONE_STRAIGHT_LDU, west.zLdu], [to, west.zLdu]);
    return { pressed, released: laidState(editor) };
  };

  const zoomedOut = await drawnFrom(TABLE_VIEW_HALF_WIDTH_LDU);
  const zoomedIn = await drawnFrom(CLOSE_VIEW_HALF_WIDTH_LDU);

  expect({ zoomedOut, zoomedIn }).toEqual({
    zoomedOut: {
      pressed: { laid: 3, ends: 2, undo: "lay 3 pieces" },
      released: { laid: 6, ends: 4, undo: "lay 3 pieces" },
    },
    zoomedIn: {
      pressed: { laid: 3, ends: 4, undo: "lay 3 pieces" },
      released: { laid: 6, ends: 6, undo: "lay 3 pieces" },
    },
  });
}, 120_000);

function twoStraightsAt(z: number, alongLdu = 0): ReadonlyArray<string> {
  return [
    `1 16 ${alongLdu - 160} 0 ${z} 1 0 0 0 1 0 0 0 1 74746.dat`,
    `1 16 ${alongLdu + 160} 0 ${z} 1 0 0 0 1 0 0 0 1 74746.dat`,
  ];
}

it("drops a crossover across the two runs laid off a user's own double-track file, named with the spacing it needs, in place of a stretch of each run as one undo step with every end joined", async () => {
  const { editor, backend } = await startImportingEditor();
  const linesApartLdu = 640;
  const near = -linesApartLdu / 2;
  const far = linesApartLdu / 2;
  const file = await importUserFile(
    editor,
    "my-double-track.ldr",
    userRoadFile("my-double-track.ldr", [...twoStraightsAt(near), ...twoStraightsAt(far)]),
  );
  await placer(editor, backend)(file, 0, 0);
  const runStart = -ONE_STRAIGHT_LDU;
  const runEnd = runStart - BLUEPRINT_RUN_STRAIGHTS * ONE_STRAIGHT_LDU;
  trackDrawer(editor, backend)([runStart, near], [runEnd, near]);
  trackDrawer(editor, backend)([runStart, far], [runEnd, far]);
  const runs = laidState(editor);
  editor.chooseItem(blueprintId("crossover", TRACK_SYSTEM));
  const detail = heldDetail(editor, backend, [runEnd + 2 * ONE_STRAIGHT_LDU, near]);
  const title = toolHints(editor.snapshot()).title;
  editor.click(0, 0, 0);
  const crossed = laidState(editor);
  editor.undo(0);

  expect({ title, detail }).toEqual({
    title: "Holding Crossover, tracks 32 studs apart · 96 studs long",
    detail: "replaces 4 pieces",
  });
  expect(crossed).toEqual({
    laid: runs.laid,
    ends: runs.ends,
    undo: "lay 4 pieces in place of 4",
  });
  expect(laidState(editor)).toMatchObject({ laid: runs.laid, ends: runs.ends });
}, 120_000);

const LINES_APART_LDU = 640;
const STAGGER_LDU = ONE_STRAIGHT_LDU / 2;

async function runsOffDoubleTrack(farAlongLdu: number, farStraights = BLUEPRINT_RUN_STRAIGHTS) {
  const { editor, backend } = await startImportingEditor();
  const near = -LINES_APART_LDU / 2;
  const far = LINES_APART_LDU / 2;
  const file = await importUserFile(
    editor,
    "my-double-track.ldr",
    userRoadFile("my-double-track.ldr", [
      ...twoStraightsAt(near),
      ...twoStraightsAt(far, farAlongLdu),
    ]),
  );
  await placer(editor, backend)(file, 0, 0);
  const runLdu = BLUEPRINT_RUN_STRAIGHTS * ONE_STRAIGHT_LDU;
  const westEnd = (z: number) =>
    Math.min(...editor.dump().trackEnds.flatMap((end) => (end.zLdu === z ? [end.xLdu] : [])));
  const nearStart = westEnd(near);
  const farStart = westEnd(far);
  trackDrawer(editor, backend)([nearStart, near], [nearStart - runLdu, near]);
  if (farStraights > 0) {
    trackDrawer(editor, backend)(
      [farStart, far],
      [farStart - farStraights * ONE_STRAIGHT_LDU, far],
    );
  }
  const between: PlanPoint = [nearStart - runLdu + 2 * ONE_STRAIGHT_LDU, (near + far) / 2];
  const onNearRun = (straight: number): PlanPoint => [
    nearStart - (straight + 1 / 2) * ONE_STRAIGHT_LDU,
    near,
  ];
  return {
    editor,
    backend,
    between,
    onNearRun,
    stagger: Math.abs(farStart - nearStart) / STUD_LDU,
  };
}

it("drops a crossover held between the two in-step runs laid off a user's own double-track file into both, says how far out of step the other run is when held between out-of-step runs, and leaves a switch held between the runs out of them", async () => {
  const inStep = await runsOffDoubleTrack(0);
  inStep.editor.chooseItem(blueprintId("crossover", TRACK_SYSTEM));
  const crossover = heldDetail(inStep.editor, inStep.backend, inStep.between);
  inStep.editor.click(0, 0, 0);
  const { undo } = laidState(inStep.editor);
  inStep.editor.undo(0);
  inStep.editor.dropTrackEnd();
  inStep.editor.chooseItem(`${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`);
  const switchBetween = heldDetail(inStep.editor, inStep.backend, inStep.between);
  const outOfStep = await runsOffDoubleTrack(STAGGER_LDU);
  outOfStep.editor.chooseItem(blueprintId("crossover", TRACK_SYSTEM));
  const outOfStepCrossover = heldDetail(outOfStep.editor, outOfStep.backend, outOfStep.between);

  expect({ crossover, undo }).toEqual({
    crossover: "replaces 4 pieces",
    undo: "lay 4 pieces in place of 4",
  });
  expect(outOfStepCrossover).toMatch(
    new RegExp(`the other track is ${outOfStep.stagger} studs out of step`, "u"),
  );
  expect(switchBetween ?? "").not.toMatch(/replaces/u);
}, 120_000);

const SHORT_RUN_STRAIGHTS = 2;

it("says how many ends a crossover held on a run drawn off a user's own double-track file would leave open where no pose reaches the other run, and takes a pose into both runs from a piece whose own stretch can't reach them", async () => {
  const lone = await runsOffDoubleTrack(0, 0);
  lone.editor.chooseItem(blueprintId("crossover", TRACK_SYSTEM));
  const alone = heldDetail(lone.editor, lone.backend, lone.onNearRun(BLUEPRINT_RUN_STRAIGHTS / 2));
  const endsBefore = laidState(lone.editor).ends;
  lone.editor.click(0, 0, 0);
  const aloneLaid = laidState(lone.editor);
  const short = await runsOffDoubleTrack(0, SHORT_RUN_STRAIGHTS);
  short.editor.chooseItem(blueprintId("crossover", TRACK_SYSTEM));
  const shortBefore = laidState(short.editor);
  const offset = heldDetail(short.editor, short.backend, short.onNearRun(0));
  short.editor.click(0, 0, 0);

  expect({ alone, opened: aloneLaid.ends - endsBefore, undo: aloneLaid.undo }).toEqual({
    alone: "replaces 2 pieces · 2 ends open",
    opened: 2,
    undo: "lay 4 pieces in place of 2",
  });
  expect({ offset, laid: laidState(short.editor) }).toEqual({
    offset: "replaces 4 pieces",
    laid: { laid: shortBefore.laid, ends: shortBefore.ends, undo: "lay 4 pieces in place of 4" },
  });
}, 120_000);

const STROKE_STRAIGHTS = 8;
const TABLE_BACK_LDU = -1280;
const DEEP_TABLE: LduRect = { minX: -640, minZ: TABLE_BACK_LDU, maxX: 1280, maxZ: 120 };
const SHALLOW_TABLE: LduRect = { minX: 1280, minZ: TABLE_BACK_LDU, maxX: 4480, maxZ: 40 };
const OUT_OF_THE_ROOM: PlanPoint = [3840, 960];

it("warns while track is drawn on from a user's own track file, extended or held over a table edge that the pieces the plan would hold would overhang the tables, wherever the cursor ends, marks them in the ghost, still lays them, and the plan then lists exactly those pieces", async () => {
  const { editor, backend, catalog, container } = await startImportingEditor();
  const plans = container.get(PLAN_SERVICE);
  const file = await importUserFile(
    editor,
    "my-9v-run.ldr",
    userRoadFile("my-9v-run.ldr", twoStraightsAt(0)),
  );
  await placer(editor, backend)(file, 0, 0);
  const runEnd = ONE_STRAIGHT_LDU;
  const strokeEnd = runEnd + STROKE_STRAIGHTS * ONE_STRAIGHT_LDU;
  const ownColor = trackColor(catalog);
  const shown = () => {
    const { title, detail } = toolHints(editor.snapshot());
    const colors = backend.ghostColors.map((index) => catalog.colors().codeAt(index));
    return { title, detail, marked: colors.filter((code) => code !== ownColor).length };
  };
  const drawn = (to: PlanPoint = [strokeEnd, 0]) => {
    let preview = shown();
    trackDrawer(editor, backend)([runEnd, 0], to, () => {
      preview = shown();
    });
    return { ...preview, laid: editor.dump().laidTrack.length };
  };
  const overhanging = (planId: string) =>
    plans
      .issues(planId)
      .filter((issue) => issue.rule === "trackOffTable" && issue.message.startsWith("Train Track"))
      .map((issue) => issue.message.split(" overhangs")[0]);

  const offPlan = drawn();
  editor.undo(0);
  const { planId } = plans.drawTable(DEEP_TABLE);
  plans.drawTable(SHALLOW_TABLE);
  const roomFront = plans.regionView(planId).room.maxZ;
  const leftTheRoom = drawn(OUT_OF_THE_ROOM);
  const listedLeavingTheRoom = overhanging(planId);
  editor.undo(0);
  const onPlan = drawn();
  const listedAfterDrag = overhanging(planId);
  const nextPiece = shown();
  editor.extendTrack(null, 0);
  const extended = editor.dump().laidTrack.length;
  editor.dropTrackEnd();
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${NINE_VOLT_STRAIGHT}`);
  const newEnd = runEnd + (STROKE_STRAIGHTS + 1) * ONE_STRAIGHT_LDU;
  backend.aim(newEnd, 0);
  editor.pointerMove(0, 0);
  const held = shown();
  editor.click(0, 0, 0);
  const laidAfterHeld = editor.dump().laidTrack.length;
  const listedAfterHeld = overhanging(planId);
  const heldEnd = newEnd + ONE_STRAIGHT_LDU;
  backend.aim(heldEnd + 2 * ONE_STRAIGHT_LDU, 0);
  editor.pointerMove(0, 0);
  editor.rotate(0);
  editor.click(0, 0, 0);
  const listedBeforeStop = overhanging(planId).length;
  editor.setSmartTrack(false);
  trackDrawer(editor, backend)([heldEnd, 0], [SHALLOW_TABLE.maxX, 0]);
  const { title: stopTitle, detail: stopDetail } = shown();
  const listedByStop = overhanging(planId).length - listedBeforeStop;

  expect(offPlan).toEqual({
    title: `Laying ${STROKE_STRAIGHTS} pieces`,
    detail: null,
    marked: 0,
    laid: STROKE_STRAIGHTS,
  });
  const { title, detail, marked, laid } = onPlan;
  expect({ title, laid }).toEqual({ title: offPlan.title, laid: offPlan.laid });
  expect(marked).toBeGreaterThan(0);
  expect(marked).toBeLessThan(laid);
  expect(detail).toBe(`${marked} pieces would overhang the tables`);
  expect(listedAfterDrag).toHaveLength(marked);
  expect(OUT_OF_THE_ROOM[1]).toBeGreaterThan(roomFront);
  expect(leftTheRoom.marked).toBeGreaterThan(0);
  expect(leftTheRoom.marked).toBeLessThan(leftTheRoom.laid);
  expect(leftTheRoom.detail).toBe(`${leftTheRoom.marked} pieces would overhang the tables`);
  expect(listedLeavingTheRoom).toHaveLength(leftTheRoom.marked);
  expect({ nextPiece, held }).toEqual({
    nextPiece: {
      title: "Next piece: straight",
      detail: "1 piece would overhang the tables",
      marked: 1,
    },
    held: {
      title: expect.stringMatching(/^Holding /u),
      detail: "attaches exactly; 1 piece would overhang the tables",
      marked: 1,
    },
  });
  expect(extended).toBe(laid + 1);
  expect(laidAfterHeld).toBe(laid + 2);
  expect(listedAfterHeld).toHaveLength(marked + 2);
  expect({ stopTitle, stopDetail, listedByStop }).toEqual({
    stopTitle: "Stopped short",
    stopDetail: "would cross the track laid there; 1 piece overhangs the tables",
    listedByStop: 1,
  });
}, 120_000);

const SEAM_LDU = 1120;
const CLEAR_OF_SEAM_LDU = 1760;
const BEFORE_SEAM_TABLE: LduRect = { minX: -640, minZ: -640, maxX: SEAM_LDU, maxZ: 640 };
const AFTER_SEAM_TABLE: LduRect = { minX: SEAM_LDU, minZ: -640, maxX: 3520, maxZ: 640 };

async function runDrawnAcrossASeam() {
  const { editor, backend, container } = await startImportingEditor();
  const plans = container.get(PLAN_SERVICE);
  const file = await importUserFile(
    editor,
    "my-9v-run.ldr",
    userRoadFile("my-9v-run.ldr", twoStraightsAt(0)),
  );
  await placer(editor, backend)(file, 0, 0);
  const { planId } = plans.drawTable(BEFORE_SEAM_TABLE);
  plans.drawTable(AFTER_SEAM_TABLE);
  const listed = (rule: string, verb: string) =>
    plans
      .issues(planId)
      .filter((issue) => issue.rule === rule)
      .map((issue) => issue.message.split(` ${verb}`)[0]);
  const runEnd = ONE_STRAIGHT_LDU;
  let drawing: string | null = null;
  trackDrawer(editor, backend)(
    [runEnd, 0],
    [runEnd + STROKE_STRAIGHTS * ONE_STRAIGHT_LDU, 0],
    () => {
      drawing = toolHints(editor.snapshot()).detail;
    },
  );
  return {
    editor,
    backend,
    drawing,
    acrossTheSeam: () => listed("trackSeam", "stands"),
    overhanging: () => listed("trackOffTable", "overhangs"),
  };
}

it("warns while track is drawn on from a user's own track file, or a switch is held into it, that a piece would cross a table seam off its joints, and the plan then lists exactly those pieces across it", async () => {
  const { editor, backend, drawing, acrossTheSeam } = await runDrawnAcrossASeam();
  const acrossAfterDrawing = acrossTheSeam();
  editor.dropTrackEnd();
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`);
  const clearOfSeam = heldDetail(editor, backend, [CLEAR_OF_SEAM_LDU, 0]);
  const onSeam = heldDetail(editor, backend, [SEAM_LDU, 0]);
  editor.click(0, 0, 0);

  expect({ drawing, acrossAfterDrawing }).toEqual({
    drawing: "1 piece would cross a seam",
    acrossAfterDrawing: [expect.stringMatching(/^Train Track 9V Straight #/u)],
  });
  expect({ clearOfSeam, onSeam }).toEqual({
    clearOfSeam: "replaces 2 pieces · 1 end open",
    onSeam: "replaces 2 pieces · 1 end open; 1 piece would cross a seam",
  });
  expect(acrossTheSeam()).toEqual([expect.stringMatching(/^Train Track 9V Switch Right /u)]);
}, 120_000);

const BEHIND_THE_RUN_LDU = -240;
const PAST_THE_TABLE_FRONT_LDU = 1120;

it("with Smart track on, a stroke across the run drawn off a user's own track file at a table seam and on past the tables' front lays the catalog crossing in place of the straight there, and while drawing the hint says what it replaces, then how many pieces would overhang the tables and cross a seam, which the plan then lists exactly", async () => {
  const { editor, backend, acrossTheSeam, overhanging } = await runDrawnAcrossASeam();
  const before = laidRefs(editor);
  let drawing: { title: string; detail: string | null } | null = null;
  trackDrawer(editor, backend)(
    [SEAM_LDU, BEHIND_THE_RUN_LDU],
    [SEAM_LDU, PAST_THE_TABLE_FRONT_LDU],
    () => {
      const { title, detail } = toolHints(editor.snapshot());
      drawing = { title, detail };
    },
  );
  const laid = laidRefs(editor);

  expect(editor.snapshot().track?.smart).toBe(true);
  expect(drawing).toEqual({
    title: "Laying 4 pieces",
    detail: "replaces 1 piece; 1 piece would overhang the tables; 3 pieces would cross a seam",
  });
  expect({
    crossings: laid.filter((ref) => ref === NINE_VOLT_CROSSING).length,
    added: laid.length - before.length,
  }).toEqual({ crossings: 1, added: 3 });
  expect({ across: acrossTheSeam(), over: overhanging() }).toEqual({
    across: [
      "Train Track 9V Crossing #3",
      "Train Track 9V Straight #9",
      "Train Track 9V Straight #10",
    ],
    over: ["Train Track 9V Straight #10"],
  });
}, 120_000);

function heldShown(editor: IEditor, backend: HeadlessBackend) {
  const { tone, title, detail } = toolHints(editor.snapshot());
  const marks = [...new Set(backend.ghostMarks)].toSorted();
  return { tone, title, detail, ghost: backend.verdict?.tone ?? null, marks };
}

const CLEAR_ON_THE_TABLE: PlanPoint = [320, -640];

async function heldOnTheTables() {
  const { editor, backend, container } = await startImportingEditor();
  const plans = container.get(PLAN_SERVICE);
  const file = await importUserFile(
    editor,
    "my-9v-run.ldr",
    userRoadFile("my-9v-run.ldr", twoStraightsAt(0)),
  );
  await placer(editor, backend)(file, 0, 0);
  plans.drawTable(DEEP_TABLE);
  plans.drawTable(SHALLOW_TABLE);
  const runEnd = ONE_STRAIGHT_LDU;
  trackDrawer(editor, backend)([runEnd, 0], [runEnd + STROKE_STRAIGHTS * ONE_STRAIGHT_LDU, 0]);
  editor.extendTrack(null, 0);
  editor.dropTrackEnd();
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${NINE_VOLT_STRAIGHT}`);
  backend.aim(runEnd + (STROKE_STRAIGHTS + 1) * ONE_STRAIGHT_LDU, 0);
  editor.pointerMove(0, 0);
  const overTheEdge = heldShown(editor, backend);
  backend.aim(...CLEAR_ON_THE_TABLE);
  editor.pointerMove(0, 0);
  return { overTheEdge, clear: heldShown(editor, backend) };
}

async function laidOnTheRoadwayOfAUsersStreet() {
  const { editor, backend } = await startImportingEditor();
  const street = userRoadFile("my-street-with-grass.ldr", [
    "1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336p04.dat",
    "1 2 640 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  ]);
  await placer(editor, backend)(
    await importUserFile(editor, "my-street-with-grass.ldr", street),
    320,
    0,
  );
  await supportChecked(editor);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [0, -48 * STUD], [0, -16 * STUD]);
  editor.extendTrack("straight", 0);
  return toolHints(editor.snapshot());
}

async function heldAcrossAUsersYard() {
  const { editor, backend } = await startImportingEditor();
  const yard = await importUserFile(editor, "my-twin-line-yard.ldr", await readFile(USERS_YARD));
  editor.setPlacementMode("precise");
  await placer(editor, backend)(yard, 0, 0);
  const west = editor
    .dump()
    .trackEnds.filter((end) => end.heading === ZETA16_ORDER / 2)
    .toSorted((a, b) => b.zLdu - a.zLdu)[0];
  if (!west) throw new Error("the user's yard has no open end facing west");
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${NINE_VOLT_STRAIGHT}`);
  backend.aim(west.xLdu + 40 * STUD, west.zLdu);
  editor.pointerMove(0, 0);
  editor.rotate(0);
  editor.pointerMove(0, 0);
  return heldShown(editor, backend);
}

it("tells a track warning that still lays from a refusal: a straight held over a table edge off a user's own file, a piece laid onto the roadway of a user's own street and a crossover held on one of the out-of-step runs of a user's own double track read caution, the held ones with an amber ghost; a straight held across a user's yard reads warn with a red ghost, and one held clear on the table stays plain", async () => {
  const { overTheEdge, clear } = await heldOnTheTables();
  const onTheRoadway = await laidOnTheRoadwayOfAUsersStreet();
  const outOfStep = await runsOffDoubleTrack(STAGGER_LDU);
  outOfStep.editor.chooseItem(blueprintId("crossover", TRACK_SYSTEM));
  heldDetail(outOfStep.editor, outOfStep.backend, outOfStep.onNearRun(BLUEPRINT_RUN_STRAIGHTS / 2));
  const onTheNearRun = heldShown(outOfStep.editor, outOfStep.backend);
  const acrossTheYard = await heldAcrossAUsersYard();

  expect(overTheEdge).toMatchObject({
    tone: "caution",
    detail: "attaches exactly; 1 piece would overhang the tables",
    ghost: "warns",
    marks: [GHOST_PART_WARNED],
  });
  expect(clear).toMatchObject({
    tone: "place",
    detail: null,
    ghost: null,
    marks: [GHOST_PART_PLAIN],
  });
  expect(onTheRoadway).toMatchObject({
    tone: "caution",
    title: "Laid unsupported",
    detail: expect.stringMatching(/^1 piece unsupported on /u),
  });
  expect(onTheNearRun).toMatchObject({
    tone: "caution",
    detail: expect.stringMatching(/^replaces .+ studs out of step, so it can't join both$/u),
    ghost: "warns",
    marks: [GHOST_PART_PLAIN, GHOST_PART_LIFTED],
  });
  expect(acrossTheYard).toMatchObject({
    tone: "warn",
    detail: expect.stringMatching(/^would cross the track laid there/u),
    ghost: "refused",
    marks: [GHOST_PART_REFUSED],
  });
}, 240_000);

const MY_LONG_WALL = [
  "1 4 -80 0 0 1 0 0 0 1 0 0 0 1 3007.dat",
  "1 4 80 0 0 1 0 0 0 1 0 0 0 1 3007.dat",
  "1 15 -80 -24 0 1 0 0 0 1 0 0 0 1 3007.dat",
  "1 15 80 -24 0 1 0 0 0 1 0 0 0 1 3007.dat",
  "1 14 -80 -48 0 1 0 0 0 1 0 0 0 1 3007.dat",
  "1 14 80 -48 0 1 0 0 0 1 0 0 0 1 3007.dat",
];

function marksByColor(colors: ReadonlyArray<number>, marks: ReadonlyArray<number>): string[] {
  return [...new Set(colors.map((color, i) => `${color}: ${marks[i]}`))].toSorted();
}

it("gives every stud of a track drag's preview its own piece's mark, so the piece that stops short at a user's own wall is refused, studs and all, and the pieces that lay stay plain", async () => {
  const { editor, backend } = await startImportingEditor();
  const wall = await importUserFile(
    editor,
    "my-long-wall.ldr",
    userRoadFile("my-long-wall.ldr", MY_LONG_WALL),
  );
  await placer(editor, backend)(wall, 0, 0);
  let preview = { partMarks: [0], parts: [""], studs: [""], studCount: 0 };
  trackDrawer(editor, backend)([-640, 0], [640, 0], () => {
    preview = {
      partMarks: [...new Set(backend.ghostMarks)].toSorted(),
      parts: marksByColor(backend.ghostColors, backend.ghostMarks),
      studs: marksByColor(backend.ghostStudColors, backend.ghostStudMarks),
      studCount: backend.ghostStudMarks.length,
    };
  });

  expect({
    partMarks: preview.partMarks,
    studsShown: preview.studCount > 0,
    studMarksByColor: preview.studs,
  }).toEqual({
    partMarks: [GHOST_PART_PLAIN, GHOST_PART_REFUSED],
    studsShown: true,
    studMarksByColor: preview.parts,
  });
}, 120_000);

const AWAY_FROM_THE_ENDS: PlanPoint = [200, 400];
const BRICK_AHEAD_LDU = 720;

it("marks every open end, a user's own track file's among them, while a straight is held, each across the width of its own track, and highlights the nearest end it attaches to exactly, the next nearest when something blocks that one", async () => {
  const { editor, backend } = await startImportingEditor();
  const run = await importUserFile(
    editor,
    "my-9v-run.ldr",
    userRoadFile("my-9v-run.ldr", twoStraightsAt(0)),
  );
  const brick = await importUserFile(
    editor,
    "my-brick.ldr",
    userRoadFile("my-brick.ldr", ["1 4 0 0 0 0 0 1 0 1 0 -1 0 0 3001.dat"]),
  );
  const place = placer(editor, backend);
  await place(run, 0, 0);
  const straight = `${TRACK_PIECE_PREFIX}${NINE_VOLT_STRAIGHT}`;
  const shown = () => {
    backend.aim(...AWAY_FROM_THE_ENDS);
    editor.pointerMove(0, 0);
    const marked = backend.trackEnds.map(({ xLdu, zLdu }) => [xLdu, zLdu]);
    const open = editor.dump().trackEnds.map(({ xLdu, zLdu }) => [xLdu, zLdu]);
    return {
      everyEnd:
        marked.length === open.length &&
        open.every(([x, z]) => marked.some(([mx, mz]) => mx === x && mz === z)),
      joinable: backend.trackEnds
        .filter(({ kind }) => kind === "joinable")
        .map(({ xLdu, zLdu }) => [xLdu, zLdu]),
      widths: [...new Set(backend.trackEnds.map(({ widthLdu }) => widthLdu))],
    };
  };

  editor.chooseItem(straight);
  const onTheFile = shown();
  backend.aim(ONE_STRAIGHT_LDU, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const afterLaying = shown();
  await place(brick, BRICK_AHEAD_LDU, 0);
  editor.chooseItem(straight);
  const blocked = shown();

  const [width] = onTheFile.widths;
  expect(width).toBeGreaterThan(0);
  expect({ onTheFile, afterLaying, blocked }).toEqual({
    onTheFile: { everyEnd: true, joinable: [[ONE_STRAIGHT_LDU, 0]], widths: [width] },
    afterLaying: { everyEnd: true, joinable: [[2 * ONE_STRAIGHT_LDU, 0]], widths: [width] },
    blocked: { everyEnd: true, joinable: [[-ONE_STRAIGHT_LDU, 0]], widths: [width] },
  });
}, 120_000);

const NINE_VOLT_CROSSING_PART = "32087";

it("gives every open end of a user's own 9V crossing, a track system with no straight, the width its track measures", async () => {
  const measuredWidth = Number(
    geometryFacts.rails.find(({ part }) => part === NINE_VOLT_CROSSING_PART)?.trackWidthLdu,
  );
  const { editor, backend } = await startImportingEditor();
  const crossing = await importUserFile(
    editor,
    "my-crossing.ldr",
    userRoadFile("my-crossing.ldr", [
      `1 16 0 0 0 1 0 0 0 1 0 0 0 1 ${NINE_VOLT_CROSSING_PART}.dat`,
    ]),
  );
  await placer(editor, backend)(crossing, 0, 0);
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${NINE_VOLT_STRAIGHT}`);
  backend.aim(...AWAY_FROM_THE_ENDS);
  editor.pointerMove(0, 0);
  const open = editor.dump().trackEnds;

  expect(measuredWidth).toBeGreaterThan(0);
  expect(open.length).toBeGreaterThan(0);
  expect(backend.trackEnds.map(({ widthLdu }) => widthLdu)).toEqual(open.map(() => measuredWidth));
}, 120_000);

const TABLE_BASEPLATES_ACROSS = 9;
const TABLE_BASEPLATES_DEEP = 6;
const TABLE_BASEPLATE_PITCH_LDU = 640;
const DOUBLE_OVAL_SIZE_STEPS = 4;
const SIDING_SHORTER_STEPS = 2;
const FITTING_GHOST_CODE = 10;
const LIFTED_GHOST_CODE = 26;

function baseplateTable(
  name: string,
  wide = TABLE_BASEPLATES_ACROSS,
  rows = TABLE_BASEPLATES_DEEP,
): Uint8Array {
  const lines: string[] = [];
  for (let across = 0; across < wide; across++) {
    for (let deep = 0; deep < rows; deep++) {
      const x = (across - (wide - 1) / 2) * TABLE_BASEPLATE_PITCH_LDU;
      const z = (deep - (rows - 1) / 2) * TABLE_BASEPLATE_PITCH_LDU;
      lines.push(`1 2 ${x} 0 ${z} 1 0 0 0 1 0 0 0 1 3811.dat`);
    }
  }
  return userRoadFile(name, lines);
}

function laidTrackStuds(editor: IEditor) {
  return editor.dump().laidTrack.map((record) => ({
    ref: record.ref,
    heading: record.heading,
    ...zeta16ToStuds(zeta16(record.position.map(BigInt))),
  }));
}

function straightSides(editor: IEditor): ReadonlyArray<readonly [number, PlanPoint]> {
  const sides = new Map<number, number[]>();
  for (const { ref, heading, x, z } of laidTrackStuds(editor)) {
    if (ref !== NINE_VOLT_STRAIGHT || heading % (ZETA16_ORDER / 2) !== 0) continue;
    sides.set(z, [...(sides.get(z) ?? []), x]);
  }
  return [...sides]
    .toSorted(([a], [b]) => a - b)
    .map(([z, xs]) => [z, [(xs.reduce((sum, x) => sum + x, 0) / xs.length) * STUD, z * STUD]]);
}

it("lays the default double oval on a user's own table of baseplates as one undo step, every end joined and on the table, then drops a crossover between its loops and a passing siding on its outer loop in place of whole straights, its ghost tinted and the straights it lifts marked; the siding is too long for the inner loop until ',' shortens it; ',' and '.' size the double oval; 6-wide plastic, which has no switch, offers none", async () => {
  const { editor, backend, container, catalog } = await startImportingEditor();
  const camera = container.get(EDITOR_CAMERA);
  const table = await importUserFile(editor, "my-table.ldr", baseplateTable("my-table.ldr"));
  await placer(editor, backend)(table, 0, 0);
  await supportChecked(editor);
  const offers = (system: string): boolean =>
    editor.snapshot().catalog.some((item) => item.id === blueprintId("double-oval", system));
  const offered = { nineVolt: offers(TRACK_SYSTEM), plastic: offers(PLASTIC_SYSTEM) };
  const title = () => toolHints(editor.snapshot()).title;
  const ghostCodes = () => {
    const codes = backend.ghostColors.map((index) => catalog.colors().codeAt(index));
    return {
      fitting: codes.filter((code) => code === FITTING_GHOST_CODE).length,
      lifted: codes.filter((code) => code === LIFTED_GHOST_CODE).length,
    };
  };

  editor.chooseItem(blueprintId("double-oval", TRACK_SYSTEM));
  const detail = heldDetail(editor, backend, [0, 0]);
  const held = title();
  for (let step = 0; step < DOUBLE_OVAL_SIZE_STEPS; step++) {
    runEditorAction(editor, camera, "previous-track-choice", 0);
  }
  heldDetail(editor, backend, [0, 0]);
  const shorter = title();
  for (let step = 0; step < DOUBLE_OVAL_SIZE_STEPS; step++) {
    runEditorAction(editor, camera, "next-track-choice", 0);
  }
  heldDetail(editor, backend, [0, 0]);
  const longerAgain = title();
  editor.click(0, 0, 0);
  await supportChecked(editor);
  const laid = trackTally(editor);
  const onTable = laidTrackStuds(editor).every(
    ({ x, z }) =>
      Math.abs(x * STUD) < (TABLE_BASEPLATES_ACROSS * TABLE_BASEPLATE_PITCH_LDU) / 2 &&
      Math.abs(z * STUD) < (TABLE_BASEPLATES_DEEP * TABLE_BASEPLATE_PITCH_LDU) / 2,
  );
  const unsupported = editor.snapshot().track?.unsupported;
  const sides = straightSides(editor);
  const [outerNear, innerNear, innerFar, outerFar] = sides.map(([, side]) => side);
  if (!outerNear || !innerNear || !innerFar || !outerFar) {
    throw new Error("the double oval has no four straight sides");
  }
  editor.chooseItem(blueprintId("crossover", TRACK_SYSTEM));
  const crossing = heldDetail(editor, backend, innerNear);
  const crossingGhost = ghostCodes();
  editor.click(0, 0, 0);
  const crossed = trackTally(editor);
  const onTheCrossover = heldDetail(editor, backend, innerNear);
  editor.chooseItem(blueprintId("passing-siding", TRACK_SYSTEM));
  const sidingOnInner = heldDetail(editor, backend, innerFar);
  const refusedGhost = ghostCodes();
  for (let step = 0; step < SIDING_SHORTER_STEPS; step++) {
    runEditorAction(editor, camera, "previous-track-choice", 0);
  }
  const shortSidingOnInner = heldDetail(editor, backend, innerFar);
  for (let step = 0; step < SIDING_SHORTER_STEPS; step++) {
    runEditorAction(editor, camera, "next-track-choice", 0);
  }
  const sidingOnOuter = heldDetail(editor, backend, outerFar);
  editor.click(0, 0, 0);
  const sided = trackTally(editor);
  for (let step = 0; step < 3; step++) editor.undo(0);

  expect(offered).toEqual({ nineVolt: true, plastic: false });
  expect({ detail, held, shorter, longerAgain }).toEqual({
    detail: null,
    held: "Holding Double oval · inner 6 straights a side · lines 32 studs apart · 248 × 152 studs",
    shorter:
      "Holding Double oval · inner 2 straights a side · lines 32 studs apart · 184 × 152 studs",
    longerAgain: held,
  });
  expect(laid).toMatchObject({ openEnds: 0, undoLabel: `lay ${laid.pieces} pieces` });
  expect(laid.joins).toBe(laid.pieces);
  expect({ onTable, unsupported, sides: sides.length }).toEqual({
    onTable: true,
    unsupported: 0,
    sides: 4,
  });
  expect({ crossing, crossingGhost, onTheCrossover }).toEqual({
    crossing: "replaces 4 pieces",
    crossingGhost: { fitting: 4, lifted: 4 },
    onTheCrossover: "move off it to lay another",
  });
  expect(crossed).toMatchObject({
    pieces: laid.pieces,
    openEnds: 0,
    lastCommit: "joined",
    undoLabel: "lay 4 pieces in place of 4",
  });
  expect({ sidingOnInner, refusedGhost, shortSidingOnInner, sidingOnOuter }).toEqual({
    sidingOnInner:
      "too long for this straight: it's 96 studs and this passing siding spans 128; press , for a shorter one",
    refusedGhost: { fitting: 0, lifted: 0 },
    shortSidingOnInner: "replaces 6 pieces",
    sidingOnOuter: "replaces 8 pieces",
  });
  expect(sided).toMatchObject({
    openEnds: 0,
    lastCommit: "joined",
    undoLabel: "lay 10 pieces in place of 8",
  });
  expect(laidState(editor)).toEqual({ laid: 0, ends: 0, undo: expect.any(String) });
}, 120_000);

it("says a crossover held over a short double oval laid on a user's own table needs straight along both lines, and once a blueprint is laid shows no refusal while it is still held over what it laid, only off it", async () => {
  const { editor, backend, container } = await startImportingEditor();
  const camera = container.get(EDITOR_CAMERA);
  const table = await importUserFile(editor, "my-table.ldr", baseplateTable("my-table.ldr"));
  await placer(editor, backend)(table, 0, 0);
  await supportChecked(editor);
  const shown = () => {
    const { title, detail, hints } = toolHints(editor.snapshot());
    return { title, detail, click: hints[0]?.text, ghost: backend.ghostInstances > 0 };
  };

  editor.chooseItem(blueprintId("double-oval", TRACK_SYSTEM));
  for (let step = 0; step < DOUBLE_OVAL_SIZE_STEPS; step++) {
    runEditorAction(editor, camera, "previous-track-choice", 0);
  }
  heldDetail(editor, backend, [0, 0]);
  editor.click(0, 0, 0);
  heldDetail(editor, backend, [ONE_STRAIGHT_LDU, 0]);
  const onWhatItLaid = shown();
  heldDetail(editor, backend, OPEN_GROUND);
  const offIt = shown();
  const innerSide = straightSides(editor)[1]?.[1];
  if (!innerSide) throw new Error("the double oval has no inner straight side");
  editor.chooseItem(blueprintId("crossover", TRACK_SYSTEM));
  const crossover = heldDetail(editor, backend, innerSide);
  editor.undo(0);

  expect({ onWhatItLaid, offIt }).toEqual({
    onWhatItLaid: {
      title: expect.stringMatching(/^Laid Double oval · inner 2 straights a side/u),
      detail: "move off it to lay another",
      click: "lay another off it",
      ghost: false,
    },
    offIt: {
      title: expect.stringMatching(/^Holding Double oval · inner 2 straights a side/u),
      detail: null,
      click: "lay it",
      ghost: true,
    },
  });
  expect(crossover).toBe(
    "would cross the other line: a crossover needs 96 studs of straight along both lines",
  );
}, 120_000);

it("names only what was laid as laid: '.' over a double oval just laid on a user's own table, or X over a crossover just laid into it, changes the held blueprint, which is then shown held at the cursor with its own ghost and fit", async () => {
  const { editor, backend, container } = await startImportingEditor();
  const camera = container.get(EDITOR_CAMERA);
  const table = await importUserFile(editor, "my-table.ldr", baseplateTable("my-table.ldr"));
  await placer(editor, backend)(table, 0, 0);
  await supportChecked(editor);
  const shown = () => {
    const { title, detail } = toolHints(editor.snapshot());
    return { title, detail, ghost: backend.ghostInstances > 0 };
  };

  editor.chooseItem(blueprintId("double-oval", TRACK_SYSTEM));
  heldDetail(editor, backend, [0, 0]);
  editor.click(0, 0, 0);
  const laidOval = shown();
  runEditorAction(editor, camera, "next-track-choice", 0);
  const longerOverIt = shown();
  const innerNear = straightSides(editor)[1]?.[1];
  if (!innerNear) throw new Error("the double oval has no inner straight side");
  editor.chooseItem(blueprintId("crossover", TRACK_SYSTEM));
  heldDetail(editor, backend, innerNear);
  editor.click(0, 0, 0);
  const laidCrossover = shown();
  runEditorAction(editor, camera, "flip-switch", 0);
  const mirroredOverIt = shown();

  expect({ laidOval, longerOverIt }).toEqual({
    laidOval: {
      title: expect.stringMatching(/^Laid Double oval · inner 6 straights a side/u),
      detail: "move off it to lay another",
      ghost: false,
    },
    longerOverIt: {
      title: expect.stringMatching(/^Holding Double oval · inner 7 straights a side/u),
      detail: "would cross the track laid there",
      ghost: true,
    },
  });
  expect({ laidCrossover, mirroredOverIt }).toEqual({
    laidCrossover: {
      title: expect.stringMatching(/^Laid Crossover/u),
      detail: "move off it to lay another",
      ghost: false,
    },
    mirroredOverIt: {
      title: expect.stringMatching(/^Holding Crossover/u),
      detail: expect.any(String),
      ghost: true,
    },
  });
}, 120_000);

const SPAN_IN_LABEL = /· (\d+) studs long$/u;
const SPAN_IN_REASON = /that spans (\d+)$/u;
const RAMP_PLATES_A_STEP = 2;
const RAMP_TOP_PLATES = 8;

it("says why a held crossover or passing siding can't drop from the track's own geometry: over a short straight of an oval on a user's own table the crossover's reason gives the span its name does, and over a straight ramp a siding is told the track climbs, not that it's curved", async () => {
  const { editor, backend, container } = await startImportingEditor();
  const camera = container.get(EDITOR_CAMERA);
  const table = await importUserFile(editor, "my-table.ldr", baseplateTable("my-table.ldr"));
  await placer(editor, backend)(table, 0, 0);
  await supportChecked(editor);

  editor.chooseItem(blueprintId("oval", TRACK_SYSTEM));
  runEditorAction(editor, camera, "previous-track-choice", 0);
  heldDetail(editor, backend, [0, 0]);
  editor.click(0, 0, 0);
  editor.dropTrackEnd();
  const shortSideZ = straightSides(editor)[0]?.[1][1];
  if (shortSideZ === undefined) throw new Error("the oval has no straight side");
  editor.chooseItem(blueprintId("crossover", TRACK_SYSTEM));
  const overShort = heldDetail(editor, backend, [0, shortSideZ]);
  const crossoverName = toolHints(editor.snapshot()).title;
  editor.undo(0);

  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-48 * STUD, 0], [-16 * STUD, 0]);
  editor.setTrackRampPlates(RAMP_PLATES_A_STEP);
  editor.raiseTrack(RAMP_TOP_PLATES);
  await layRaised(editor, backend, [-16 * STUD, 0], [32 * STUD, 0]);
  editor.raiseTrack(-RAMP_TOP_PLATES);
  editor.dropTrackEnd();
  editor.chooseItem(blueprintId("passing-siding", TRACK_SYSTEM));
  const overRamp = heldDetail(editor, backend, [-8 * STUD, 0]);
  const rampUnder = laidHeights(editor).some(
    ([yPlates = 0, rise = 0]) => yPlates === 0 && rise > 0,
  );

  expect(overShort).toMatch(
    /^this straight is 16 studs, too short for a crossover that spans \d+$/u,
  );
  expect(overShort?.match(SPAN_IN_REASON)?.[1]).toBe(crossoverName.match(SPAN_IN_LABEL)?.[1]);
  expect(rampUnder).toBe(true);
  expect(overRamp).toBe("this straight climbs: a passing siding drops only into level track");
}, 120_000);

const SWEEP_HALF_LDU = 10 * STUD;

it("constructs no Set or typed array once warm while a double oval just laid on a user's own table stays held and the pointer sweeps inside it, the held ghost moving a stud at every step", async () => {
  const { editor, backend } = await startImportingEditor();
  const table = await importUserFile(editor, "my-table.ldr", baseplateTable("my-table.ldr"));
  await placer(editor, backend)(table, 0, 0);
  await supportChecked(editor);
  editor.chooseItem(blueprintId("double-oval", TRACK_SYSTEM));
  heldDetail(editor, backend, [0, 0]);
  editor.click(0, 0, 0);
  const seen: EditorSnapshot[] = [];
  const sweep = () => {
    for (let x = -SWEEP_HALF_LDU; x <= SWEEP_HALF_LDU; x += STUD) {
      backend.aim(x, STUD);
      editor.pointerMove(0, 0);
      seen.push(editor.snapshot());
    }
  };
  sweep();
  seen.length = 0;

  const constructed = await constructedDuring(["Set", ...TYPED_ARRAYS], sweep);
  const steps = new Set(seen.map((snapshot) => snapshot.hover?.x));
  const details = new Set(seen.map((snapshot) => toolHints(snapshot).detail));

  expect({ constructed, steps: steps.size, details: [...details] }).toEqual({
    constructed: 0,
    steps: (2 * SWEEP_HALF_LDU) / STUD + 1,
    details: ["move off it to lay another"],
  });
}, 120_000);

const YARD_BASEPLATES_ACROSS = 6;
const YARD_BASEPLATES_DEEP = 3;
const OVAL_LONGER_STEPS = 4;
const OUTER_HALF_LDU = 2 * STUD_LDU;
const HANGS_OFF = /pieces? would hang off the edge of what's under (it|them)$/u;

it("offers a siding or crossover held over an oval near the edge of a user's own baseplates in the pose that stays on them first, wherever on the straight the cursor is, and warns without refusing when it is turned to hang off; over open ground nothing is said", async () => {
  const { editor, backend, container } = await startImportingEditor();
  const camera = container.get(EDITOR_CAMERA);
  const yardFile = baseplateTable(
    "my-baseplate-yard.ldr",
    YARD_BASEPLATES_ACROSS,
    YARD_BASEPLATES_DEEP,
  );
  const yard = await importUserFile(editor, "my-baseplate-yard.ldr", yardFile);
  await placer(editor, backend)(yard, 0, 0);
  await supportChecked(editor);
  const edgeStuds = (YARD_BASEPLATES_DEEP * TABLE_BASEPLATE_PITCH_LDU) / 2 / STUD_LDU;
  const onYard = () => laidTrackStuds(editor).every(({ z }) => Math.abs(z) <= edgeStuds);
  const layOval = (at: PlanPoint) => {
    editor.chooseItem(blueprintId("oval", TRACK_SYSTEM));
    for (let step = 0; step < OVAL_LONGER_STEPS; step++) {
      runEditorAction(editor, camera, "next-track-choice", 0);
    }
    heldDetail(editor, backend, at);
    editor.click(0, 0, 0);
    editor.dropTrackEnd();
  };
  const holdShortSiding = () => {
    editor.chooseItem(blueprintId("passing-siding", TRACK_SYSTEM));
    for (let step = 0; step < SIDING_SHORTER_STEPS; step++) {
      runEditorAction(editor, camera, "previous-track-choice", 0);
    }
  };

  layOval([0, 0]);
  const [, top] = straightSides(editor)[0] ?? [];
  if (!top) throw new Error("the oval has no straight side");
  const outerHalf: PlanPoint = [top[0], top[1] - OUTER_HALF_LDU];
  holdShortSiding();
  const siding = heldDetail(editor, backend, outerHalf);
  editor.click(0, 0, 0);
  const sidingOnYard = onYard();
  editor.undo(0);
  holdShortSiding();
  heldDetail(editor, backend, outerHalf);
  editor.rotate(0);
  const turned = toolHints(editor.snapshot());
  editor.click(0, 0, 0);
  const turnedOnYard = onYard();
  const turnedUndo = editor.snapshot().history.undoLabel;
  editor.undo(0);
  editor.chooseItem(blueprintId("crossover", TRACK_SYSTEM));
  const crossover = heldDetail(editor, backend, outerHalf);
  editor.click(0, 0, 0);
  const crossoverOnYard = onYard();
  editor.undo(0);
  editor.undo(0);
  const away = 2 * YARD_BASEPLATES_ACROSS * TABLE_BASEPLATE_PITCH_LDU;
  layOval([0, away]);
  const [, groundTop] = straightSides(editor)[0] ?? [];
  if (!groundTop) throw new Error("the oval on open ground has no straight side");
  holdShortSiding();
  const onGround = heldDetail(editor, backend, [groundTop[0], groundTop[1] - OUTER_HALF_LDU]);

  expect({ siding, sidingOnYard }).toEqual({ siding: "replaces 6 pieces", sidingOnYard: true });
  expect(turned.detail).toMatch(/^replaces 6 pieces; \d+ /u);
  expect(turned.detail).toMatch(HANGS_OFF);
  expect(turned.hints[0]?.text).toBe("lay it");
  expect({ turnedOnYard, turnedUndo }).toEqual({
    turnedOnYard: false,
    turnedUndo: "lay 6 pieces in place of 6",
  });
  expect({ crossover, crossoverOnYard }).toEqual({
    crossover: "replaces 2 pieces · 2 ends open",
    crossoverOnYard: true,
  });
  expect(onGround).toBe("replaces 6 pieces");
}, 120_000);

it("says how far out of step the other run of a user's own staggered double-track file is, at every place a crossover could go, since none joins both runs", async () => {
  const { editor, backend } = await startImportingEditor();
  const linesApartLdu = 640;
  const near = -linesApartLdu / 2;
  const far = linesApartLdu / 2;
  const staggerLdu = ONE_STRAIGHT_LDU / 2;
  const file = await importUserFile(
    editor,
    "my-staggered-double-track.ldr",
    userRoadFile("my-staggered-double-track.ldr", [
      ...twoStraightsAt(near),
      ...twoStraightsAt(far, staggerLdu),
    ]),
  );
  await placer(editor, backend)(file, 0, 0);
  const runLdu = BLUEPRINT_RUN_STRAIGHTS * ONE_STRAIGHT_LDU;
  const westEnd = (z: number) =>
    Math.min(...editor.dump().trackEnds.flatMap((end) => (end.zLdu === z ? [end.xLdu] : [])));
  const nearStart = westEnd(near);
  const farStart = westEnd(far);
  trackDrawer(editor, backend)([nearStart, near], [nearStart - runLdu, near]);
  trackDrawer(editor, backend)([farStart, far], [farStart - runLdu, far]);
  editor.chooseItem(blueprintId("crossover", TRACK_SYSTEM));
  const details = [heldDetail(editor, backend, [nearStart - runLdu + 2 * ONE_STRAIGHT_LDU, near])];
  for (let place = 1; place < BLUEPRINT_RUN_STRAIGHTS; place++) {
    editor.cycleConnector();
    details.push(toolHints(editor.snapshot()).detail);
  }
  const outOfStep = `; the other track is ${Math.abs(farStart - nearStart) / STUD_LDU} studs out of step, so it can't join both`;

  expect(details.filter((detail) => !detail?.endsWith(outOfStep))).toEqual([]);
  expect(details.some((detail) => detail?.startsWith("replaces 4 pieces"))).toBe(false);
}, 120_000);

const PASSING_LOOP_SCENE = new URL(
  "../../../../docs/verified-facts/scenes/passing-loop.ldr",
  import.meta.url,
);
const SCENE_STRAIGHT = "74746.dat";
const LOOP_SCAN_FRAMES = 1_000;

async function userRunWithAGap(name: string): Promise<Uint8Array> {
  const straights = (await readFile(PASSING_LOOP_SCENE, "utf8")).split(/\r?\n/u).filter((line) => {
    const fields = line.trim().split(/\s+/u);
    return fields[0] === "1" && fields[4] === "0" && fields[14] === SCENE_STRAIGHT;
  });
  const first = straights[0];
  const last = straights.at(-1);
  if (!first || !last || straights.length < 3) {
    throw new Error("the passing loop has no run of straights with a middle to leave out");
  }
  return new TextEncoder().encode(
    [
      `0 ${name}, a user's own model`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test",
      `0 !LICENSE ${CC_BY_4}`,
      first,
      last,
      "",
    ].join("\n"),
  );
}

async function scannedLoops(editor: IEditor, frame: () => Promise<void>) {
  for (let frames = 0; frames < LOOP_SCAN_FRAMES; frames++) {
    const loops = editor.snapshot().track?.loops;
    if (loops && loops.pairs !== null && loops.checked === loops.pairs) return loops;
    await frame();
  }
  throw new Error(`the loop closer is still scanning after ${LOOP_SCAN_FRAMES} frames`);
}

function trackTally(editor: IEditor) {
  const { track, history } = editor.snapshot();
  return {
    pieces: track?.pieces,
    openEnds: track?.openEnds,
    joins: track?.joins,
    lastCommit: track?.lastCommit,
    undoLabel: history.undoLabel,
  };
}

it("offers the gap in a user's own track file as a one-click close naming its pieces, previews it on its two ends, lays it as one undo step, and O closes it again after an undo", async () => {
  const { editor, backend, container, frame } = await startImportingEditor();
  const camera = container.get(EDITOR_CAMERA);
  const file = "my-run-with-a-gap.ldr";
  const item = await importUserFile(editor, file, await userRunWithAGap(file));
  await placer(editor, backend)(item, 0, 0);
  editor.chooseItem(TRACK_ITEM_ID);
  editor.dropTrackEnd();
  const modelEnds = editor.dump().trackEnds.toSorted((a, b) => a.xLdu - b.xLdu);
  const facing = [modelEnds[1], modelEnds[2]].map((end) => [end?.xLdu, end?.zLdu]);
  const offered = await scannedLoops(editor, frame);
  const [gap] = offered.closures;
  if (!gap) throw new Error(`nothing closes the gap in ${file}: ${JSON.stringify(offered)}`);

  editor.previewTrackLoop(gap.key);
  const previewed = {
    key: editor.snapshot().track?.loops.previewed,
    ghost: backend.ghostInstances,
    targets: backend.trackEnds
      .filter((end) => end.kind === "target")
      .map((end) => [end.xLdu, end.zLdu])
      .toSorted((a, b) => (a[0] ?? 0) - (b[0] ?? 0)),
  };
  editor.previewTrackLoop(null);
  const ghostAfterPreview = backend.ghostInstances;
  const enabledOffered = commandEnabled("close-track-loop", editor.snapshot());
  editor.closeTrackLoop(gap.key, 0);
  const closed = trackTally(editor);
  const laid = editor.dump().laidTrack;
  const left = await scannedLoops(editor, frame);
  const enabledClosed = commandEnabled("close-track-loop", editor.snapshot());
  editor.undo(0);
  const undone = { laid: editor.dump().laidTrack, ends: editor.dump().trackEnds.length };
  const reoffered = await scannedLoops(editor, frame);
  runEditorAction(editor, camera, "close-track-loop", 0);

  expect(modelEnds).toHaveLength(4);
  expect([gap.from, gap.to].map((end) => [end.xLdu, end.zLdu]).toSorted()).toEqual(
    facing.toSorted(),
  );
  expect(gap).toMatchObject({ pieces: 2, parts: [{ part: "74746", count: 2 }] });
  expect(previewed).toEqual({ key: gap.key, ghost: gap.pieces, targets: facing });
  expect(ghostAfterPreview).toBe(0);
  expect(left.closures).toEqual([]);
  expect([enabledOffered, enabledClosed]).toEqual([true, false]);
  expect(closed).toEqual({
    pieces: 2,
    openEnds: 2,
    joins: 3,
    lastCommit: "joined",
    undoLabel: "lay 2 pieces",
  });
  expect(undone).toEqual({ laid: [], ends: 4 });
  expect(reoffered.closures.map((closure) => closure.key)).toEqual(
    offered.closures.map((closure) => closure.key),
  );
  expect(editor.dump().laidTrack).toEqual(laid);
  expect(trackTally(editor)).toEqual(closed);
}, 120_000);

function overlapIssues(issues: ReadonlyArray<string>): number {
  return issues.filter((issue) => issue.startsWith("overlap: ")).length;
}

it("keeps a plan's overlap and support after every edit exactly as reopening the world measures them, across overlapping and floating models loaded from a stored world", async () => {
  const userModel = "brick-2x4";
  const repository = new MemoryRepository();
  const { editor, backend, catalog, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [userModel],
    (bound) => bound.rebind(WORLD_REPOSITORY).toConstantValue(repository),
  );
  const plans = container.get(PLAN_SERVICE);
  const brick = `omr:${userModel}`;
  await loadCatalogItem(catalog, brick);
  expect(await editor.newWorld("Built")).toBe(true);
  plans.drawTable({ minX: 0, minZ: 0, maxX: 1920, maxZ: 1280 });
  const built = editor.snapshot().world?.id ?? "";
  const place = placer(editor, backend);
  await place(BASEPLATE, 640, 640);
  await place(brick, 520, 520);
  await place(brick, 760, 760);
  await place(brick, 800, 760);
  await place(brick, 1400, 640);
  const laid = posesOf(editor);
  await vi.waitFor(() => expect(repository.storedPlacements()).toBe(5));
  const copy = await repository.copyWith(built, "Loaded", (placements) => {
    const onTable = placements.find((p) => p.x === 1400 && p.z === 640);
    const onPlate = placements.find((p) => p.x === 520 && p.z === 520);
    if (!onTable || !onPlate) throw new Error("the built world lacks its bricks");
    return [
      { ...onTable, x: onTable.x + 20 },
      { ...onPlate, x: onPlate.x + 40, yPlates: onPlate.yPlates + 6 },
    ];
  });
  let stored = 12;
  const issues = async () => {
    const planId = plans.activePlanId() ?? "";
    await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
    return plans
      .issues(planId)
      .map((issue) => `${issue.rule}: ${issue.message}`)
      .toSorted();
  };
  const step = async (edit: () => Promise<void> | void, placements: number) => {
    await edit();
    const poses = posesOf(editor);
    const incremental = await issues();
    stored += placements;
    await vi.waitFor(() => expect(repository.storedPlacements()).toBe(stored));
    expect(await editor.openWorld(built)).toBe(true);
    expect(await editor.openWorld(copy)).toBe(true);
    return { poses, turns: turnsOf(editor), incremental, reopened: await issues() };
  };
  const remove = (x: number, z: number) => () => {
    selectAt(editor, backend, x, z);
    editor.deleteSelection(0);
  };
  const moveOverlapPartner = () => {
    selectAt(editor, backend, 1400, 640);
    editor.moveSelectionBy(0, 200, 0);
  };

  expect(await editor.openWorld(copy)).toBe(true);
  const loaded = await issues();
  const steps = {
    removedAndUndone: await step(() => {
      remove(1400, 640)();
      editor.undo(0);
    }, 0),
    stackedOnTheOverlap: await step(async () => {
      await place(brick, 1400, 680);
    }, 1),
    stackedRemoved: await step(remove(1400, 660), -1),
    partnerMovedAndUndone: await step(() => {
      moveOverlapPartner();
      editor.undo(0);
    }, 0),
    partnerMovedAway: await step(moveOverlapPartner, 0),
    movedTurnedUndoneRedone: await step(() => {
      selectAt(editor, backend, 1410, 840);
      editor.rotate(0);
      editor.undo(0);
      editor.redo(0);
    }, 0),
    pairMovedUndoneRedone: await step(() => {
      selectAt(editor, backend, 1410, 840);
      backend.aim(1410, 640);
      editor.toggleSelected(0, 0);
      editor.moveSelectionBy(-200, 0, 0);
      editor.undo(0);
      editor.redo(0);
    }, 0),
    baseplateRemoved: await step(remove(400, 900), -1),
    floatingHeldFromBelow: await step(async () => {
      await place(brick, 500, 520);
    }, 1),
    floatingRemovedUndoneRedone: await step(() => {
      remove(580, 520)();
      editor.undo(0);
      editor.redo(0);
    }, -1),
  };

  expect(laid).toEqual(
    [
      expect.stringMatching(/ 640,640 y0$/u),
      `${brick} 520,520 y0`,
      `${brick} 760,760 y0`,
      `${brick} 800,760 y3`,
      `${brick} 1400,640 y0`,
    ].toSorted(),
  );
  expect(loaded.filter((issue) => !MAPPING_WARNINGS.has(issue.split(":")[0] ?? ""))).toEqual([
    expect.stringMatching(/^overlap: /u),
    expect.stringMatching(/^overlap: /u),
    expect.stringMatching(/^unsupported: brick-2x4 at stud 28, 26 /u),
  ]);
  for (const { incremental, reopened } of Object.values(steps)) {
    expect(incremental).toEqual(reopened);
  }
  expect(Object.values(steps).map((done) => overlapIssues(done.incremental))).toEqual([
    2, 2, 2, 2, 0, 0, 0, 0, 0, 0,
  ]);
  expect(steps.partnerMovedAway.poses).toContainEqual(expect.stringMatching(/ 14[02]0,840 y0$/u));
  expect(steps.movedTurnedUndoneRedone.turns).not.toEqual(steps.partnerMovedAway.turns);
  expect(steps.pairMovedUndoneRedone.poses).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/ 12[02]0,640 y0$/u),
      expect.stringMatching(/ 12[02]0,840 y0$/u),
    ]),
  );
  expect(steps.floatingHeldFromBelow.poses).toContainEqual(
    expect.stringMatching(/ 5[0-2]0,520 y3$/u),
  );
  expect(steps.floatingHeldFromBelow.incremental).not.toContainEqual(
    expect.stringMatching(/^unsupported: /u),
  );
  expect(steps.stackedOnTheOverlap.poses).toContain(`${brick} 1400,660 y3`);
  expect(steps.baseplateRemoved.poses).not.toContainEqual(expect.stringMatching(/ 640,640 y0$/u));
}, 240_000);

it("fills a user's track container across a road plate's roadway as track the plan reports unsupported, and skips the tiles whose track would cross laid track", async () => {
  const { editor, backend, catalog, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [USER_TRACK],
  );
  const carrier = `omr:${USER_TRACK}`;
  await loadCatalogItem(catalog, carrier);
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -1920, minZ: -1920, maxX: 1920, maxZ: 1920 });
  await placer(editor, backend)(ROAD_STRAIGHT, 0, 0);
  await supportChecked(editor);
  const label = editor.snapshot().catalog.find((item) => item.id === carrier)?.label ?? carrier;
  const outcome = () => {
    const unsupported = plans.issues(planId).filter((issue) => issue.rule === "unsupported");
    return {
      lastFill: editor.snapshot().lastFill,
      unsupportedTrack: editor.snapshot().track?.unsupported ?? 0,
      carriersFlagged: unsupported.filter((issue) => issue.message.startsWith(label)).length,
    };
  };

  await chosen(editor, carrier);
  dragFill(editor, backend, [-460, 0], [1420, 10]);
  await supportChecked(editor);
  const acrossRoadway = outcome();
  editor.undo(0);
  const undone = outcome();
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [0, 2000], [0, 2960]);
  await chosen(editor, carrier);
  dragFill(editor, backend, [-1280, 2480], [1280, 2490]);
  const acrossTrack = editor.snapshot().lastFill;

  expect(acrossRoadway.lastFill).toMatchObject({ item: carrier, refused: 0, reason: null });
  expect(acrossRoadway.lastFill?.placed).toBeGreaterThan(1);
  expect(acrossRoadway.unsupportedTrack).toBeGreaterThan(0);
  expect(acrossRoadway.carriersFlagged).toBeGreaterThan(0);
  expect(undone).toMatchObject({ unsupportedTrack: 0, carriersFlagged: 0 });
  expect(acrossTrack).toMatchObject({
    item: carrier,
    reason: `${label} would cross the track laid there`,
  });
  expect(acrossTrack?.refused).toBeGreaterThan(0);
  expect(acrossTrack?.placed).toBeGreaterThan(0);
}, 120_000);

it("loads track support again on the next edit after a failed load, then reports unsupported track and clears the error", async () => {
  let offline = true;
  const { editor, backend } = await startEditor([], new BundleDirectoryFetcher(), [], (bound) => {
    const tables = bound.get(CONNECTOR_TABLES);
    bound.rebind(CONNECTOR_TABLES).toConstantValue({
      load: (placeable) =>
        offline ? Promise.reject(new Error("offline")) : tables.load(placeable),
      loaded: (placeable) => tables.loaded(placeable),
    });
  });
  await vi.waitFor(() =>
    expect(editor.snapshot().catalogError).toBe("track connector records can't be read: offline"),
  );
  const unknown = editor.snapshot().track?.unsupported ?? null;

  offline = false;
  await placer(editor, backend)(ROAD_STRAIGHT, 0, 0);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-24 * STUD, 0], [24 * STUD, 0]);
  await supportChecked(editor);

  expect(unknown).toBeNull();
  expect(editor.snapshot().track?.unsupported).toBeGreaterThan(0);
  expect(editor.snapshot().catalogError).toBeNull();
}, 120_000);

const MY_COTTAGE = [
  "0 Custom cottage built from official parts",
  "0 Name: my-cottage.ldr",
  "0 Author: lug-layout tests, after the experience audit's custom cottage",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
  "1 15 -40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 -40 -24 60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 40 -24 60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 -60 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "1 15 60 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "1 4 -40 -48 -60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 -40 -48 60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 40 -48 -60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 40 -48 60 1 0 0 0 1 0 0 0 1 3001.dat",
  "",
].join("\n");

function sheetTexts(svg: string): string[] {
  return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/gu)].map((match) =>
    (match[1] ?? "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"),
  );
}

function sheetMarks(svg: string): number {
  const circled = [...svg.matchAll(/<circle class="number/gu)].length;
  const named = [...svg.matchAll(/<text class="name[^"]*"[^>]*>\d+ ·/gu)].length;
  return circled + named;
}

function sheetPaths(svg: string, kind: string): string[] {
  return [...svg.matchAll(/<path class="([^"]*)" d="([^"]*)"\/>/gu)]
    .filter((match) => (match[1] ?? "").split(" ")[0] === kind)
    .map((match) => match[2] ?? "");
}

it("prints the event's title, dates, club, venue, author and notes in a plan sheet's title block once they're set, and the title block as before while they aren't", async () => {
  const { editor, container } = await startEditor([], new BundleDirectoryFetcher());
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -640, minZ: -640, maxX: 640, maxZ: 640 });
  const sheets = container.get(PLAN_SHEET_SERVICE);
  const printed = async () =>
    sheetTexts(
      new TextDecoder().decode(
        written(
          await sheets.download(editor, planId, {
            selection: WHOLE_PLAN_SELECTION,
            layout: { kind: "whole" },
            format: "svg",
          }),
        ).bytes,
      ),
    );

  const before = await printed();
  const recorded = container.get(EVENT_DETAILS).edit({
    ...eventDraft(null),
    title: "Spring Train Show",
    author: "Ada the secretary",
    club: "Bay Area LUG",
    venue: "Hall B",
    startDate: "2027-03-14",
    endDate: "2027-03-15",
    comment: "Setup from 07:00",
  });
  const after = await printed();

  const event = [
    "Spring Train Show · 14–15 March 2027",
    "Bay Area LUG · Hall B",
    "Plan by Ada the secretary",
    "Notes: Setup from 07:00",
  ];
  expect({ recorded, titleBlock: after.slice(0, 8) }).toEqual({
    recorded: { kind: "recorded" },
    titleBlock: [
      "Plan 1",
      ...event,
      "Room 64 × 64 studs · 51.2 × 51.2 cm · 1 table · drawn at 1:1, print at 100% (actual size)",
      `${UNCHECKED_PLAN_RULES.length} checks not made yet`,
      "Parts list: 0 parts in 0 part and colour lines, from 0 placements",
    ],
  });
  expect(before).toEqual(after.filter((text) => !event.includes(text)));
});

const OVAL_WITH_PASSING_SIDING = new URL(
  "../../../../docs/verified-facts/scenes/oval-passing-siding-9v.ldr",
  import.meta.url,
);
const SIDING_STRAIGHT = / -320 1 0 0 0 1 0 0 0 1 74746\.dat$/u;

async function myYardWithDeadEndSidings(): Promise<Uint8Array> {
  const scene = await readFile(OVAL_WITH_PASSING_SIDING, "utf8");
  return new TextEncoder().encode(
    scene
      .split("\n")
      .filter((line) => !SIDING_STRAIGHT.test(line))
      .join("\n")
      .replaceAll("Oval Passing Siding 9V", "My yard with dead-end sidings"),
  );
}

it("counts a plan's errors and warnings on its sheet as the plan panel does, with a user's own yard whose sidings end in dead ends and a run drawn with open ends", async () => {
  const { editor, backend, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) =>
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER))),
  );
  await editor.importModelFile({
    name: "my-yard-with-dead-end-sidings.ldr",
    bytes: await myYardWithDeadEndSidings(),
  });
  await placer(editor, backend)(editor.snapshot().modelImport?.item ?? "", 0, 0);
  boxSelect(editor, backend, [-6400, -6400], [6400, 6400]);
  const box = editor.snapshot().selection?.box;
  if (!box) throw new Error("the yard wasn't placed");
  const middle = [nearestStud((box.minX + box.maxX) / 2), nearestStud((box.minZ + box.maxZ) / 2)];
  trackDrawer(editor, backend)(
    [(middle[0] ?? 0) - 320, middle[1] ?? 0],
    [(middle[0] ?? 0) + 320, middle[1] ?? 0],
  );
  editor.chooseItem(null);
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({
    minX: Math.floor(box.minX / STUD_LDU) * STUD_LDU,
    minZ: Math.floor(box.minZ / STUD_LDU) * STUD_LDU,
    maxX: Math.ceil(box.maxX / STUD_LDU) * STUD_LDU,
    maxZ: Math.ceil(box.maxZ / STUD_LDU) * STUD_LDU,
  });
  await supportChecked(editor);
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });

  const issues = plans.issues(planId);
  const ends = issues
    .filter((issue) => issue.rule === "trackOpenEnd")
    .map((issue) => [issue.severity, issue.message.replace(/ at \(-?\d+ mm, -?\d+ mm\)/u, "")])
    .toSorted();
  const errors = issues.filter((issue) => issue.severity === "error").length;
  const warnings = issues.filter((issue) => issue.severity === "warning").length;
  const texts = sheetTexts(container.get(PLAN_SHEET_SERVICE).printable(editor, planId));

  expect(ends).toEqual([
    ["error", "Open end on Train Track 9V Straight #1"],
    ["error", "Open end on Train Track 9V Straight #2"],
    ["warning", "Dead-end siding on my-yard-with-dead-end-sidings.ldr at stud 0, 0"],
    ["warning", "Dead-end siding on my-yard-with-dead-end-sidings.ldr at stud 0, 0"],
  ]);
  expect(errors).toBe(2);
  expect(texts).toContain(
    `2 errors, ${warnings} warnings · ${UNCHECKED_PLAN_RULES.length} checks not made yet`,
  );
}, 120_000);

it("names the placements in a sheet's plan issues by their numbers on the sheet, never by world positions or indexes the sheet doesn't show, for a user's own yard with dead-end sidings and a run drawn with open ends", async () => {
  const { editor, backend, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) =>
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER))),
  );
  await editor.importModelFile({
    name: "my-yard-with-dead-end-sidings.ldr",
    bytes: await myYardWithDeadEndSidings(),
  });
  await placer(editor, backend)(editor.snapshot().modelImport?.item ?? "", 640, 320);
  boxSelect(editor, backend, [-6400, -6400], [6400, 6400]);
  const box = editor.snapshot().selection?.box;
  if (!box) throw new Error("the yard wasn't placed");
  const middle = [nearestStud((box.minX + box.maxX) / 2), nearestStud((box.minZ + box.maxZ) / 2)];
  trackDrawer(editor, backend)(
    [(middle[0] ?? 0) - 320, middle[1] ?? 0],
    [(middle[0] ?? 0) + 320, middle[1] ?? 0],
  );
  editor.chooseItem(null);
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({
    minX: Math.floor(box.minX / STUD_LDU) * STUD_LDU,
    minZ: Math.floor(box.minZ / STUD_LDU) * STUD_LDU,
    maxX: Math.ceil(box.maxX / STUD_LDU) * STUD_LDU,
    maxZ: Math.ceil(box.maxZ / STUD_LDU) * STUD_LDU,
  });
  await supportChecked(editor);
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });

  const sheet = written(
    await container.get(PLAN_SHEET_SERVICE).download(editor, planId, {
      selection: {
        name: "Main plan",
        content: "placements",
        area: ROOM_AREA,
        layers: MAIN_PLAN_LAYERS,
      },
      format: "svg",
      layout: { kind: "whole" },
    }),
  );
  const texts = sheetTexts(new TextDecoder().decode(sheet.bytes));
  const problems = texts
    .slice(texts.indexOf("Plan issues") + 1, texts.indexOf("Not checked yet"))
    .join(" ")
    .replaceAll(/\s+/gu, " ");
  const worldReference = /at stud -?\d+, -?\d+|#\d+/gu;

  expect({
    inTheApp: plans.issues(planId).filter((issue) => issue.message.match(worldReference)).length,
    onTheSheet: problems.match(worldReference) ?? [],
    numbered: [
      ...new Set(
        problems.match(/\d+ · (?:Train Track 9V Straight|my-yard-with-dead-end-sidings\.ldr)/gu),
      ),
    ].toSorted(),
    uncheckedElements:
      problems.match(
        /\d+ · my-yard-with-dead-end-sidings\.ldr has \d+ part and colour pairs that can't be checked against real elements/gu,
      ) ?? [],
  }).toEqual({
    inTheApp: 5,
    onTheSheet: [],
    numbered: ["1 · my-yard-with-dead-end-sidings.ldr", "2 · Train Track 9V Straight"],
    uncheckedElements: [
      "1 · my-yard-with-dead-end-sidings.ldr has 4 part and colour pairs that can't be checked against real elements",
    ],
  });
}, 120_000);

const WIDE_CURVES_LAID = 12;

it("names a placement in a sheet's issue only where the issue names it, and only whole, so a curve on the sheet never rewrites part of a longer name off it: a user's own 9V file with twelve third-party wide curves laid from it, the first on the plan and the rest off it", async () => {
  const { editor, backend, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) =>
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER))),
  );
  const run = await importUserFile(
    editor,
    "my-9v-run.ldr",
    userRoadFile("my-9v-run.ldr", [
      "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
      "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    ]),
  );
  await placer(editor, backend)(run, 0, 0);
  editor.setAllowThirdParty(true);
  let openEnd: PlanPoint = [ONE_STRAIGHT_LDU, 0];
  for (let curve = 0; curve < WIDE_CURVES_LAID; curve++) {
    const before = new Set(editor.dump().trackEnds.map(({ xLdu, zLdu }) => `${xLdu},${zLdu}`));
    holdAndClick(editor, backend, WIDE_CURVE, openEnd);
    const laid = editor.dump().trackEnds.find(({ xLdu, zLdu }) => !before.has(`${xLdu},${zLdu}`));
    if (!laid) throw new Error(`wide curve ${curve + 1} wasn't laid`);
    openEnd = [laid.xLdu, laid.zLdu];
  }
  editor.chooseItem(null);
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -640, minZ: -640, maxX: 640, maxZ: 640 });
  await supportChecked(editor);
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });

  const sheet = written(
    await container.get(PLAN_SHEET_SERVICE).download(editor, planId, {
      selection: {
        name: "Main plan",
        content: "placements",
        area: ROOM_AREA,
        layers: MAIN_PLAN_LAYERS,
      },
      format: "svg",
      layout: { kind: "whole" },
    }),
  );
  const texts = sheetTexts(new TextDecoder().decode(sheet.bytes));
  const problems = texts
    .slice(texts.indexOf("Plan issues") + 1, texts.indexOf("Not checked yet"))
    .join(" ")
    .replaceAll(/\s+/gu, " ");
  const offThePlan = Array.from(
    { length: WIDE_CURVES_LAID - 1 },
    (_, i) => `Fx Bricks Curve R56 #${i + 2}`,
  );

  expect(/Error: 12 × FxTrackR56 .*? poses unverified/u.exec(problems)?.[0]).toBe(
    `Error: 12 × FxTrackR56 Fx Bricks Curve R56 laid as 2 · Fx Bricks Curve R56, ${offThePlan.slice(0, -1).join(", ")} and ${offThePlan.at(-1) ?? ""}, poses unverified`,
  );
}, 180_000);

const MY_SHED = "my-shed.ldr";
const MY_SHED_TEXT = [
  "0 My shed",
  `0 Name: ${MY_SHED}`,
  "0 Author: lug-layout test (generated at test time)",
  "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 0 -48 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "",
].join("\n");
const MY_SIDING = "my-siding.ldr";
const MY_SIDING_FILE = moduleFile(MY_SIDING, [
  "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
]);
const MY_SIGNAL = "my-signal.ldr";
const MY_SIGNAL_FILE = moduleFile(MY_SIGNAL, [
  "1 0 10 -8 10 1 0 0 0 1 0 0 0 1 3024.dat",
  "1 4 10 -32 10 1 0 0 0 1 0 0 0 1 3005.dat",
]);
const USERS_MODELS = [MY_SHED, MY_SIDING, MY_SIGNAL];
const PLAN_ROWS_UNDER_TEST = new Set(["overlap", "unsupported"]);
const SHED_BESIDE_TRACK_Z = 320;
const SHED_RAISED_CLEAR_PLATES = 12;
const SIDING_AT = { x: 0, z: 480, yPlates: 0 };
const SIGNAL_ON_THE_TABLE = { x: 400, z: 320 };
const SIGNAL_ON_A_SLEEPER_STUD_OF_THE_SIDING = { x: 20, z: 420, yPlates: 1 };
const NOT_HELD =
  "isn't held: none of its anti-studs sits on a stud, and it doesn't stand on the bare table.";

async function usersModelRowsReopenedWithShedAt(z: number, yPlates: number) {
  const { editor, backend, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      const loader = bound.get(PART_BUNDLE_LOADER);
      const records = { read: (partId: string) => loader.readPartConnectors("standard", partId) };
      bound.rebind(MODEL_IMPORTER).toConstantValue(new InThreadModelImporter(loader, records));
      bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
    },
  );
  const repository = container.get(WORLD_REPOSITORY);
  const shed = await importUserFile(editor, MY_SHED, new TextEncoder().encode(MY_SHED_TEXT));
  const siding = await importUserFile(editor, MY_SIDING, MY_SIDING_FILE);
  const signal = await importUserFile(editor, MY_SIGNAL, MY_SIGNAL_FILE);
  trackDrawer(editor, backend)([-480, 0], [480, 0]);
  editor.chooseItem(null);
  const place = placer(editor, backend);
  await place(shed, 0, SHED_BESIDE_TRACK_Z);
  await place(siding, SIDING_AT.x, SIDING_AT.z);
  await place(signal, SIGNAL_ON_THE_TABLE.x, SIGNAL_ON_THE_TABLE.z);
  editor.chooseItem(null);
  const reopenedAt = new Map([
    [shed, { x: 0, z, yPlates }],
    [siding, SIDING_AT],
    [signal, SIGNAL_ON_A_SLEEPER_STUD_OF_THE_SIDING],
  ]);
  const archive = await repository.readArchive((await editor.exportWorld()).bytes);
  if (!archive.ok) throw new Error(issueText(archive.issues));
  const shards = archive.value.shards.map((shard) => ({
    ...shard,
    placements: shard.placements.map((placement) => ({
      ...placement,
      ...reopenedAt.get(placement.ref),
    })),
  }));
  const reopened = await editor.importWorld(repository.packArchive({ ...archive.value, shards }));
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -640, minZ: -640, maxX: 640, maxZ: 640 });
  await supportChecked(editor);
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
  return {
    reopened,
    placed: editor.dump().placements.refId.length,
    rows: plans
      .issues(planId)
      .filter(
        (issue) =>
          PLAN_ROWS_UNDER_TEST.has(issue.rule) &&
          USERS_MODELS.some((name) => issue.message.startsWith(name)),
      )
      .map((issue) => [issue.rule, issue.severity, issue.message]),
  };
}

it.each([
  { where: "beside the track", z: SHED_BESIDE_TRACK_Z, yPlates: 0, rows: [] },
  {
    where: "on the track at the table top, which also leaves it standing on no bare table",
    z: 0,
    yPlates: 0,
    rows: [
      ["unsupported", "error", `${MY_SHED} at stud 0, 0 ${NOT_HELD}`],
      [
        "overlap",
        "error",
        expect.stringMatching(
          /^my-shed\.ldr at stud 0, 0 overlaps Train Track 9V Straight #\d\.$/u,
        ),
      ],
    ],
  },
  {
    where: "raised clear above the track with nothing holding it",
    z: 0,
    yPlates: SHED_RAISED_CLEAR_PLATES,
    rows: [["unsupported", "error", `${MY_SHED} at stud 0, 0 ${NOT_HELD}`]],
  },
])(
  "checks a reopened world file in which a user's own shed stands $where against laid track, beside a user's signal seated on a sleeper stud of the user's own 9V siding, which mates with it and isn't listed",
  async ({ z, yPlates, rows }) => {
    expect(await usersModelRowsReopenedWithShedAt(z, yPlates)).toEqual({
      reopened: true,
      placed: USERS_MODELS.length,
      rows,
    });
  },
  120_000,
);

it("opens a world saved when the baseplate and the 9V straight had their older LDraw numbers, following the library's own ~Moved to exactly, and says so", async () => {
  const { editor, backend, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
      bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
    },
  );
  const repository = container.get(WORLD_REPOSITORY);
  await placer(editor, backend)(BASEPLATE, 0, 0);
  trackDrawer(editor, backend)([-480, 0], [480, 0]);
  editor.chooseItem(null);
  const laid = editor
    .dump()
    .laidTrack.map(({ ref, position, heading }) => ({ ref, position, heading }));
  const archive = await repository.readArchive((await editor.exportWorld()).bytes);
  if (!archive.ok) throw new Error(issueText(archive.issues));
  const older = archive.value.shards.map((shard) => ({
    ...shard,
    placements: shard.placements.map((placement) =>
      placement.ref === "ldraw:3811" ? { ...placement, ref: "ldraw:262" } : placement,
    ),
    track: shard.track.map((record) =>
      record.ref === "ldraw:74746" ? { ...record, ref: "ldraw:2865" } : record,
    ),
  }));

  const reopened = await editor.importWorld(
    repository.packArchive({ ...archive.value, shards: older }),
  );

  expect({
    reopened,
    placed: posesOf(editor),
    laid: editor.dump().laidTrack.map(({ ref, position, heading }) => ({ ref, position, heading })),
    note: editor.snapshot().loadNote,
  }).toEqual({
    reopened: true,
    placed: [`${BASEPLATE} 0,0 y0`],
    laid,
    note: "Updated from older part numbers (262 is now 3811, 2865 is now 74746).",
  });
}, 120_000);

function olderStraight(ref: string): string {
  return ref === "ldraw:74746" ? "ldraw:2865" : ref;
}

function consistAnchors(manifest: WorldManifestV2): ReadonlyArray<string> {
  return (manifest.consists ?? []).map((consist) => consist.track.ref);
}

it("opens a world saved when the 9V straight a user's own train stands on had its older LDraw number, with the train standing where it stood, and exports it under the current number", async () => {
  const { editor, backend, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(
          new InThreadModelImporter(
            bound.get(PART_BUNDLE_LOADER),
            servedConnectors(bound.get(PART_BUNDLE_LOADER)),
          ),
        );
      bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
    },
  );
  const repository = container.get(WORLD_REPOSITORY);
  trackDrawer(editor, backend)([-960, 0], [960, 0]);
  const wagons = await importUserFile(
    editor,
    "my-container-and-tank-wagons.ldr",
    await readFile(MY_WAGONS),
  );
  await placer(editor, backend)(wagons, 0, 0);
  editor.chooseItem(null);
  const trains = trainsOf(editor);
  const standing = standingPoses(backend);
  const archive = await repository.readArchive((await editor.exportWorld()).bytes);
  if (!archive.ok) throw new Error(issueText(archive.issues));
  const shards = archive.value.shards.map((shard) => ({
    ...shard,
    track: shard.track.map((record) => ({ ...record, ref: olderStraight(record.ref) })),
  }));
  const consists = (archive.value.manifest.consists ?? []).map((consist) => ({
    ...consist,
    track: { ...consist.track, ref: olderStraight(consist.track.ref) },
  }));
  const manifest = { ...archive.value.manifest, consists };

  const reopened = await editor.importWorld(
    repository.packArchive({ ...archive.value, manifest, shards }),
  );
  const opened = {
    reopened,
    trains: trainsOf(editor),
    standsWhereItStood: sameStanding(standingPoses(backend), standing),
    note: editor.snapshot().loadNote,
  };
  const exported = await repository.readArchive((await editor.exportWorld()).bytes);
  if (!exported.ok) throw new Error(issueText(exported.issues));
  const roundTripped = await editor.importWorld(repository.packArchive(exported.value));

  expect({
    older: consistAnchors(manifest),
    opened,
    exported: {
      anchors: consistAnchors(exported.value.manifest),
      track: [
        ...new Set(exported.value.shards.flatMap((shard) => shard.track.map(({ ref }) => ref))),
      ],
    },
    roundTripped: {
      reopened: roundTripped,
      trains: trainsOf(editor),
      standsWhereItStood: sameStanding(standingPoses(backend), standing),
      note: editor.snapshot().loadNote,
    },
  }).toEqual({
    older: ["ldraw:2865"],
    opened: {
      reopened: true,
      trains,
      standsWhereItStood: true,
      note: "Updated from older part numbers (2865 is now 74746).",
    },
    exported: { anchors: ["ldraw:74746"], track: ["ldraw:74746"] },
    roundTripped: { reopened: true, trains, standsWhereItStood: true, note: null },
  });
  expect(trains).toEqual([[wagons, true]]);
}, 180_000);

it("opens the rest of a world whose part or colour the catalog lacks, lists what it couldn't load, and keeps those placements in the world file through an edit, a save and an export", async () => {
  const { editor, backend, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
      bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
    },
  );
  const repository = container.get(WORLD_REPOSITORY);
  const place = placer(editor, backend);
  await place(BASEPLATE, 0, 0);
  await place(BASEPLATE, 640, 0);
  await place(BASEPLATE, 1280, 0);
  const archive = await repository.readArchive((await editor.exportWorld()).bytes);
  if (!archive.ok) throw new Error(issueText(archive.issues));
  const unknownPart = { ref: "ldraw:3811m", color: 2 };
  const unknownColor = { ref: "ldraw:3811", color: 14 };
  const shards = archive.value.shards.map((shard) => ({
    ...shard,
    placements: shard.placements.map((placement) =>
      placement.x === 640
        ? { ...placement, ...unknownPart }
        : placement.x === 1280
          ? { ...placement, ...unknownColor }
          : placement,
    ),
  }));
  const kept = shards
    .flatMap((shard) => shard.placements)
    .filter((placement) => placement.x !== 0)
    .toSorted((a, b) => a.x - b.x);

  const reopened = await editor.importWorld(repository.packArchive({ ...archive.value, shards }));
  const opened = { placed: posesOf(editor), note: editor.snapshot().unloadedNote };
  await place(BASEPLATE, 0, 640);
  const id = editor.snapshot().world?.id ?? "";
  const storedPlacements = async () => {
    const stored = await repository.read(id);
    return stored.ok
      ? stored.value.shards
          .flatMap((shard) => shard.placements)
          .filter((placement) => placement.x !== 0)
          .toSorted((a, b) => a.x - b.x)
      : [];
  };
  await vi.waitFor(async () => expect(await storedPlacements()).toHaveLength(kept.length));
  const exported = await repository.readArchive((await editor.exportWorld()).bytes);
  if (!exported.ok) throw new Error(issueText(exported.issues));

  expect({
    reopened,
    opened,
    saved: await storedPlacements(),
    exported: exported.value.shards
      .flatMap((shard) => shard.placements)
      .filter((placement) => placement.x !== 0)
      .toSorted((a, b) => a.x - b.x),
    placedAfterEdit: posesOf(editor),
  }).toEqual({
    reopened: true,
    opened: {
      placed: [`${BASEPLATE} 0,0 y0`],
      note: "2 placements couldn't be loaded: 3811 in Yellow, 3811m in Green. They're kept in the world file but not drawn or counted.",
    },
    saved: kept,
    exported: kept,
    placedAfterEdit: [`${BASEPLATE} 0,0 y0`, `${BASEPLATE} 0,640 y0`],
  });
}, 120_000);

const HAND_EDITED_WORLDS = new URL("../../../test-fixtures/hand-edited-worlds/", import.meta.url);

async function handEditedWorld(name: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(new URL(name, HAND_EDITED_WORLDS)));
}

function trainLoopEditor(
  storage: IDBFactory,
  wrap: (repository: IWorldRepository) => IWorldRepository = (repository) => repository,
) {
  return startEditor([LOCOMOTIVE.slice(4)], new BundleDirectoryFetcher(), [], (bound) => {
    bound.rebind(INDEXED_DB).toConstantValue(storage);
    const repository = bound.get(WORLD_REPOSITORY);
    bound.rebind(WORLD_REPOSITORY).toConstantValue(wrap(repository));
  });
}

function countingSaves(repository: IWorldRepository, saves: { count: number }): IWorldRepository {
  const save: IWorldRepository["save"] = (id, change) => {
    saves.count += 1;
    return repository.save(id, change);
  };
  return new Proxy(repository, {
    get: (target, key, receiver) => (key === "save" ? save : Reflect.get(target, key, receiver)),
  });
}

async function openedHandEdited(storage: IDBFactory, name: string) {
  const started = await trainLoopEditor(storage);
  const imported = await started.editor.importWorld(await handEditedWorld(name));
  const repository = started.container.get(WORLD_REPOSITORY);
  const source = await repository.readArchive(await handEditedWorld(name));
  if (!source.ok) throw new Error(issueText(source.issues));
  return { ...started, imported, repository, source: source.value };
}

function unknownTrackIn(shards: ReadonlyArray<WorldShardV2>) {
  return shards
    .flatMap((shard) => shard.track)
    .filter((record) => record.ref === "ldraw:2859c01x")
    .map(({ index: _index, ...record }) => record);
}

function unloadedOf(editor: IEditor) {
  const { unloaded, labels } = editor.snapshot();
  return {
    listed: unloaded.map(({ id, label }) => [id, label]),
    marked: labels.filter((label) => label.kind === "unloaded").map((label) => label.text),
  };
}

describe("worlds the round-2 critic hand-edited", () => {
  it("opens the world with a track piece no catalog has: lays the other 31, keeps the unknown one in the world file where it lay, lists and marks it, and says which piece", async () => {
    const opened = await openedHandEdited(new IDBFactory(), "club-unknown-track.brr.zip");
    const exported = await opened.repository.readArchive((await opened.editor.exportWorld()).bytes);
    if (!exported.ok) throw new Error(issueText(exported.issues));

    expect({
      imported: opened.imported,
      laid: opened.editor.dump().laidTrack.length,
      trains: trainsOf(opened.editor),
      note: opened.editor.snapshot().unloadedNote,
      ...unloadedOf(opened.editor),
      kept: unknownTrackIn(exported.value.shards),
      indices: exported.value.shards
        .flatMap((shard) => shard.track.map((record) => record.index))
        .toSorted((a, b) => a - b),
    }).toEqual({
      imported: true,
      laid: 31,
      trains: [[LOCOMOTIVE, true]],
      note: "1 track piece couldn't be loaded: 2859c01x. It's kept in the world file but not drawn or counted.",
      listed: [["track 0", "track piece 2859c01x at stud 79, 36"]],
      marked: ["Not loaded: track piece 2859c01x"],
      kept: unknownTrackIn(opened.source.shards),
      indices: Array.from({ length: 32 }, (_, i) => i),
    });
  }, 240_000);

  it("opens the world whose locomotive is in a colour no catalog has, keeps the train in the world file off the rails, lists it, and names the colour rather than the set", async () => {
    const opened = await openedHandEdited(new IDBFactory(), "club-unknown-loco-colour.brr.zip");
    const exported = await opened.repository.readArchive((await opened.editor.exportWorld()).bytes);
    if (!exported.ok) throw new Error(issueText(exported.issues));

    expect({
      imported: opened.imported,
      laid: opened.editor.dump().laidTrack.length,
      trains: trainsOf(opened.editor),
      note: opened.editor.snapshot().unloadedNote,
      ...unloadedOf(opened.editor),
      kept: exported.value.manifest.consists,
    }).toEqual({
      imported: true,
      laid: 32,
      trains: [],
      note: "1 train couldn't be loaded: 10133-1 in colour 9999. It's kept in the world file but not drawn or counted.",
      listed: [["train 0", "train 10133-1 in colour 9999"]],
      marked: [],
      kept: opened.source.manifest.consists,
    });
  }, 240_000);

  it("lists the placements the world couldn't load with where each stands, marks each there, and deletes one from the stored world while the rest stay listed after a reload", async () => {
    const storage = new IDBFactory();
    const opened = await openedHandEdited(storage, "club-unknown2.brr.zip");
    const before = unloadedOf(opened.editor);
    const plans = opened.container.get(PLAN_SERVICE);
    const { planId } = plans.drawTable({ minX: -1280, minZ: -1280, maxX: 1280, maxZ: 1280 });
    const countedBefore = plans.unloadedCount(planId);
    const id = opened.editor.snapshot().world?.id ?? "";
    const storedUnknown = async () => {
      const stored = await opened.repository.read(id);
      return stored.ok
        ? stored.value.shards
            .flatMap((shard) => shard.placements)
            .filter(
              (placement) =>
                placement.color === 9999 ||
                placement.ref.includes("99999") ||
                placement.ref === "ldraw:3811zz",
            )
            .map(({ ref, color, x, z }) => `${ref}@${color} ${x},${z}`)
            .toSorted()
        : [];
    };
    const storedBefore = await storedUnknown();

    opened.editor.removeUnloaded("placement 0");
    const countedAfter = plans.unloadedCount(planId);
    await vi.waitFor(async () =>
      expect(await storedUnknown()).toHaveLength(storedBefore.length - 1),
    );
    const after = unloadedOf(opened.editor);
    const reloaded = await trainLoopEditor(storage);
    await vi.waitFor(() => expect(reloaded.editor.snapshot().world?.id).toBe(id));

    const afterDeleting = {
      listed: [
        ["placement 0", "99999 in Red at stud -30, 5"],
        ["placement 1", "3811 in colour 9999 at stud 0, 0"],
        ["placement 2", "3811zz in Green at stud 0, 32"],
      ],
      marked: [
        "Not loaded: 99999 in Red",
        "Not loaded: 3811 in colour 9999",
        "Not loaded: 3811zz in Green",
      ],
    };
    expect({
      before,
      storedBefore,
      after,
      counted: { before: countedBefore, after: countedAfter },
      stored: await storedUnknown(),
      reloaded: unloadedOf(reloaded.editor),
    }).toEqual({
      counted: { before: 4, after: 3 },
      before: {
        listed: [
          ["placement 0", "99999-1 in Red at stud -32, 32"],
          ["placement 1", "99999 in Red at stud -30, 5"],
          ["placement 2", "3811 in colour 9999 at stud 0, 0"],
          ["placement 3", "3811zz in Green at stud 0, 32"],
        ],
        marked: [
          "Not loaded: 99999-1 in Red",
          "Not loaded: 99999 in Red",
          "Not loaded: 3811 in colour 9999",
          "Not loaded: 3811zz in Green",
        ],
      },
      storedBefore: [
        "ldraw:3811@9999 0,0",
        "ldraw:3811zz@2 0,640",
        "ldraw:99999@4 -600,100",
        "omr:99999-1@4 -640,640",
      ],
      after: afterDeleting,
      stored: ["ldraw:3811@9999 0,0", "ldraw:3811zz@2 0,640", "ldraw:99999@4 -600,100"],
      reloaded: afterDeleting,
    });
  }, 240_000);

  it("updates the older number of a placement it couldn't load along with the rest, so a world updated once reopens with nothing to update and isn't saved again", async () => {
    const storage = new IDBFactory();
    const first = await trainLoopEditor(storage);
    const repository = first.container.get(WORLD_REPOSITORY);
    const archive = await repository.readArchive(await handEditedWorld("club-moved-parts.brr.zip"));
    if (!archive.ok) throw new Error(issueText(archive.issues));
    const shards = archive.value.shards.map((shard) =>
      shard.superChunk[0] === 0 && shard.superChunk[1] === 0
        ? {
            ...shard,
            placements: shard.placements.map((placement, i) =>
              i === 0 ? { ...placement, color: 9999 } : placement,
            ),
          }
        : shard,
    );
    const imported = await first.editor.importWorld(
      repository.packArchive({ ...archive.value, shards }),
    );
    const opened = {
      load: first.editor.snapshot().loadNote,
      unloaded: first.editor.snapshot().unloadedNote,
    };
    const id = first.editor.snapshot().world?.id ?? "";
    const stored = async () => {
      const read = await repository.read(id);
      if (!read.ok) return { kept: [], track: [] };
      const all = read.value.shards;
      return {
        kept: all
          .flatMap((shard) => shard.placements)
          .filter((placement) => placement.color === 9999)
          .map(({ ref, color }) => `${ref}@${color}`),
        track: [...new Set(all.flatMap((shard) => shard.track.map(({ ref }) => ref)))].toSorted(),
      };
    };
    await vi.waitFor(async () => expect((await stored()).track).not.toContain("ldraw:2865"));
    const saves = { count: 0 };
    const reopened = await trainLoopEditor(storage, (stores) => countingSaves(stores, saves));
    await vi.waitFor(() => expect(reopened.editor.snapshot().world?.id).toBe(id));
    await reopened.editor.exportWorld();

    expect({
      imported,
      opened,
      stored: await stored(),
      reopened: {
        load: reopened.editor.snapshot().loadNote,
        unloaded: reopened.editor.snapshot().unloadedNote,
        saves: saves.count,
      },
    }).toEqual({
      imported: true,
      opened: {
        load: "Updated from older part numbers (262 is now 3811, 2865 is now 74746, 2867 is now 74747).",
        unloaded:
          "1 placement couldn't be loaded: 3811 in colour 9999. It's kept in the world file but not drawn or counted.",
      },
      stored: { kept: ["ldraw:3811@9999"], track: ["ldraw:74746", "ldraw:74747"] },
      reopened: {
        load: null,
        unloaded:
          "1 placement couldn't be loaded: 3811 in colour 9999. It's kept in the world file but not drawn or counted.",
        saves: 0,
      },
    });
  }, 240_000);

  it("writes the current part numbers into the stored world when it opens one saved under older numbers, so the note that says so shows once", async () => {
    const storage = new IDBFactory();
    const opened = await openedHandEdited(storage, "club-moved-parts.brr.zip");
    const note = opened.editor.snapshot().loadNote;
    const id = opened.editor.snapshot().world?.id ?? "";
    const storedRefs = async () => {
      const stored = await opened.repository.read(id);
      if (!stored.ok) return [];
      const placed = stored.value.shards.flatMap((shard) => shard.placements.map(({ ref }) => ref));
      const laid = stored.value.shards.flatMap((shard) => shard.track.map(({ ref }) => ref));
      const anchors = (stored.value.manifest.consists ?? []).map((consist) => consist.track.ref);
      return [...new Set([...placed, ...laid, ...anchors])].toSorted();
    };
    await vi.waitFor(async () => expect(await storedRefs()).not.toContain("ldraw:262"));
    const reloaded = await trainLoopEditor(storage);
    await vi.waitFor(() => expect(reloaded.editor.snapshot().world?.id).toBe(id));

    expect({
      imported: opened.imported,
      note,
      stored: await storedRefs(),
      reloaded: {
        note: reloaded.editor.snapshot().loadNote,
        placed: posesOf(reloaded.editor).length,
        laid: reloaded.editor.dump().laidTrack.length,
        trains: trainsOf(reloaded.editor),
      },
    }).toEqual({
      imported: true,
      note: "Updated from older part numbers (262 is now 3811, 2865 is now 74746, 2867 is now 74747).",
      stored: ["ldraw:3811", "ldraw:74746", "ldraw:74747"],
      reloaded: { note: null, placed: 21, laid: 32, trains: [[LOCOMOTIVE, true]] },
    });
  }, 240_000);
});

it("counts placements a world couldn't load as a gap: the plan lists each as an error naming its part, colour and stud, and the parts list says they aren't in it while its totals and catalog files leave them out", async () => {
  const { editor, backend, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
      bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
    },
  );
  const repository = container.get(WORLD_REPOSITORY);
  const place = placer(editor, backend);
  await place(BASEPLATE, 0, 0);
  await place(BASEPLATE, 640, 0);
  await place(BASEPLATE, 1280, 0);
  const archive = await repository.readArchive((await editor.exportWorld()).bytes);
  if (!archive.ok) throw new Error(issueText(archive.issues));
  const shards = archive.value.shards.map((shard) => ({
    ...shard,
    placements: shard.placements.map((placement) =>
      placement.x === 640
        ? { ...placement, ref: "ldraw:3811m", color: 2 }
        : placement.x === 1280
          ? { ...placement, ref: "ldraw:3811", color: 14 }
          : placement,
    ),
  }));
  await editor.importWorld(repository.packArchive({ ...archive.value, shards }));
  editor.chooseItem(null);
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -320, minZ: -320, maxX: 1600, maxZ: 320 });
  const bom = await container.get(BOM_SERVICE).billOfMaterials(editor, { kind: "plan", planId });

  expect({
    rows: plans
      .issues(planId)
      .filter((issue) => issue.rule === "unloaded")
      .map((issue) => [issue.severity, issue.message])
      .toSorted(),
    notLoaded: plans.unloadedCount(planId),
    parts: bom.parts,
    unloaded: bom.unloaded.map((line) => [line.label, line.quantity]),
    spreadsheet: bom.files.plainCsv
      .split("\r\n")
      .filter((row) => row.startsWith("ldraw:3811m,") || row.startsWith("ldraw:3811,14,"))
      .map((row) => row.split(",").slice(0, 3).join(",")),
    rebrickableFile: bom.files.rebrickableCsv.includes("3811m"),
  }).toEqual({
    rows: [
      [
        "error",
        "3811 in Yellow at stud 64, 0 couldn't be loaded, so it isn't drawn, checked or counted.",
      ],
      [
        "error",
        "3811m in Green at stud 32, 0 couldn't be loaded, so it isn't drawn, checked or counted.",
      ],
    ],
    notLoaded: 2,
    parts: 1,
    unloaded: [
      ["3811 in Yellow", 1],
      ["3811m in Green", 1],
    ],
    spreadsheet: ["ldraw:3811,14,1", "ldraw:3811m,2,1"],
    rebrickableFile: false,
  });
}, 120_000);

it("opens a world whose kept placement resolves once the catalog gains its colour, though a newer placement now stands on the same spot, dropping and moving nothing and reporting the overlap", async () => {
  const storage = new IDBFactory();
  const open = (fetcher: IAssetFetcher) =>
    startEditor([], fetcher, [], (bound) => {
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
      bound.rebind(INDEXED_DB).toConstantValue(storage);
    });
  const red = "ldraw:3811@4";
  const building = await open(new BundleDirectoryFetcher());
  await placer(building.editor, building.backend)(BASEPLATE, 0, 0);
  await placer(building.editor, building.backend)(red, 640, 0);
  const file = (await building.editor.exportWorld()).bytes;

  const index = await building.container.get(PART_BUNDLE_LOADER).loadIndex("standard");
  const baseplateShape = index.catalogParts.find((part) => part.id === "ldraw:3811")?.shape.file;
  if (!baseplateShape) throw new Error("the bundle has no 3811 shape file");
  const lacking = await open(new CatalogWithoutColor(baseplateShape, 4));
  const imported = await lacking.editor.importWorld(file);
  const kept = {
    placed: posesOf(lacking.editor),
    note: lacking.editor.snapshot().unloadedNote,
  };
  await placer(lacking.editor, lacking.backend)(BASEPLATE, 640, 0);
  const id = lacking.editor.snapshot().world?.id ?? "";
  const repository = lacking.container.get(WORLD_REPOSITORY);
  const storedRefs = async () => {
    const stored = await repository.read(id);
    return stored.ok
      ? stored.value.shards
          .flatMap((shard) => shard.placements)
          .map((placement) => `${placement.ref}@${placement.color} ${placement.x},${placement.z}`)
          .toSorted()
      : [];
  };
  await vi.waitFor(async () => expect(await storedRefs()).toHaveLength(3));
  const stored = await storedRefs();

  const gained = await open(new BundleDirectoryFetcher());
  const reopened = await gained.editor.openWorld(id);
  const plans = gained.container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -640, minZ: -640, maxX: 1920, maxZ: 640 });
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });

  expect({
    imported,
    kept,
    stored,
    reopened,
    error: gained.editor.snapshot().fileError,
    placed: posesOf(gained.editor),
    note: gained.editor.snapshot().unloadedNote,
    overlaps: plans
      .issues(planId)
      .filter((issue) => issue.rule === "overlap")
      .map((issue) => issue.message),
  }).toEqual({
    imported: true,
    kept: {
      placed: [`${BASEPLATE} 0,0 y0`],
      note: "1 placement couldn't be loaded: 3811 in Red. It's kept in the world file but not drawn or counted.",
    },
    stored: ["ldraw:3811@2 0,0", "ldraw:3811@2 640,0", "ldraw:3811@4 640,0"],
    reopened: true,
    error: null,
    placed: [`${BASEPLATE} 0,0 y0`, `${BASEPLATE} 640,0 y0`, `${red} 640,0 y0`],
    note: null,
    overlaps: [
      "3811 Baseplate 32 x 32, Green at stud 32, 0 overlaps 3811 Baseplate 32 x 32, Red at stud 32, 0.",
      "3811 Baseplate 32 x 32, Red at stud 32, 0 overlaps 3811 Baseplate 32 x 32, Green at stud 32, 0.",
    ],
  });
}, 180_000);

it("marks each joined track run, and identical placements laid side by side, once on a plan sheet, lists what each mark covers in the key, keeps a user's own model on its own mark, and still counts every piece in the key's total and the parts list", async () => {
  const { editor, backend, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) =>
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER))),
  );
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -640, minZ: -640, maxX: 1920, maxZ: 640 });
  const place = placer(editor, backend);
  await place(BASEPLATE, -320, 320);
  await place(BASEPLATE, 320, 320);
  await editor.importModelFile({
    name: "my-cottage.ldr",
    bytes: new TextEncoder().encode(MY_COTTAGE),
  });
  await place(editor.snapshot().modelImport?.item ?? "", 1280, 320);
  const draw = trackDrawer(editor, backend);
  draw([-480, -320], [480, -320]);
  draw([960, -320], [1600, -320]);
  editor.chooseItem(null);
  await supportChecked(editor);

  const svg = container.get(PLAN_SHEET_SERVICE).printable(editor, planId);
  const bom = await container.get(BOM_SERVICE).billOfMaterials(editor, { kind: "plan", planId });
  const texts = sheetTexts(svg);
  const key = texts.slice(texts.indexOf("Table 1") + 1);
  const rows = Array.from({ length: 4 }, (_, i) => key.slice(i * 3 + 1, i * 3 + 3));

  expect({
    marks: sheetMarks(svg),
    rows: rows.toSorted(([, a = ""], [, b = ""]) => a.localeCompare(b)),
    total: key.slice(12, 14),
    partsList: bom.placements,
  }).toEqual({
    marks: 4,
    rows: [
      ["2", expect.stringMatching(/^2 × 3811 Baseplate 32 x 32, Green · side by side\b/u)],
      ["11", "my-cottage.ldr"],
      ["2", expect.stringMatching(/^Track run, 2 pieces: 2 × Train Track 9V Straight\b/u)],
      ["3", expect.stringMatching(/^Track run, 3 pieces: 3 × Train Track 9V Straight\b/u)],
    ],
    total: [String(bom.parts), "Total: 8 placements"],
    partsList: 8,
  });
}, 120_000);

function setupSheetKey(svg: string): string {
  const texts = sheetTexts(svg);
  const from = texts.indexOf("Key: numbers on the plan, by table");
  const to = texts.findIndex((text) => text.startsWith("Total:"));
  return from < 0 || to < 0
    ? ""
    : texts
        .slice(from + 1, to)
        .filter((text) => !text.includes(" studs · "))
        .join(" ")
        .replaceAll(/\s+/gu, " ");
}

it("marks each joined track run and each set of identical placements laid side by side once on each table's own sheet, in one file of every table's setup sheets, each page titled and described by its own table", async () => {
  const { editor, backend, container } = await startEditor([], new BundleDirectoryFetcher());
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -640, minZ: -640, maxX: 1920, maxZ: 640 });
  plans.drawTable({ minX: -640, minZ: 1280, maxX: 1920, maxZ: 2560 });
  const place = placer(editor, backend);
  const draw = trackDrawer(editor, backend);
  draw([-480, -320], [480, -320]);
  draw([960, -320], [1600, -320]);
  await place(BASEPLATE, -320, 2240);
  await place(BASEPLATE, 320, 2240);
  draw([-480, 1600], [480, 1600]);
  editor.chooseItem(null);
  await supportChecked(editor);
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
  const setup = container
    .get(SHEET_SETS)
    .sets(planId)
    .find((set) => set.name === "Table setup sheets");
  if (!setup) throw new Error("the plan has no table setup sheets");
  const { layout, ...selection } = setup;

  const file = written(
    await container
      .get(PLAN_SHEET_SERVICE)
      .download(editor, planId, { selection, layout, format: "svg" }),
  );
  const zip = await readZip(file.bytes);
  const pages = [...(zip.ok ? zip.value.values() : [])].map((bytes) => {
    const svg = new TextDecoder().decode(bytes);
    return {
      table: /· (Table \d+) · [^·<]+<\/title>/u.exec(svg)?.[1] ?? "",
      description: /<desc>([^<]*)<\/desc>/u.exec(svg)?.[1] ?? "",
      marks: sheetMarks(svg),
      key: setupSheetKey(svg),
      total: sheetTexts(svg).find((text) => text.startsWith("Total:")) ?? null,
    };
  });
  const sheets = ["Table 1", "Table 2"].map((table) => {
    const own = pages.filter((page) => page.table === table);
    const key = own.map((page) => page.key).join(" ");
    return {
      table,
      pages: own.length > 0,
      described: own.every((page) => page.description.startsWith(`${table} · `)),
      marks: own.reduce((sum, page) => sum + page.marks, 0),
      runs: key.match(/Track run, \d+ pieces: \d+ × Train Track 9V Straight/gu) ?? [],
      sideBySide: key.match(/\d+ × 3811 Baseplate 32 x 32, Green · side by side/gu) ?? [],
      totals: own.flatMap((page) => (page.total === null ? [] : [page.total])),
    };
  });

  expect({ unclaimed: pages.filter((page) => page.table === "").length, sheets }).toEqual({
    unclaimed: 0,
    sheets: [
      {
        table: "Table 1",
        pages: true,
        described: true,
        marks: 2,
        runs: [
          "Track run, 3 pieces: 3 × Train Track 9V Straight",
          "Track run, 2 pieces: 2 × Train Track 9V Straight",
        ],
        sideBySide: [],
        totals: ["Total: 5 placements"],
      },
      {
        table: "Table 2",
        pages: true,
        described: true,
        marks: 2,
        runs: ["Track run, 3 pieces: 3 × Train Track 9V Straight"],
        sideBySide: ["2 × 3811 Baseplate 32 x 32, Green · side by side"],
        totals: ["Total: 5 placements"],
      },
    ],
  });
}, 120_000);

const SEAM_TABLES = [
  { minX: -1280, minZ: 0, maxX: 1280, maxZ: 1920 },
  { minX: 1280, minZ: 0, maxX: 3840, maxZ: 1920 },
] as const;

function seamIssues(plans: IPlanService, planId: string) {
  return plans
    .issues(planId)
    .filter((issue) => issue.rule === "seam" || issue.rule === "trackSeam")
    .map((issue) => ({ rule: issue.rule, placements: issue.placements.length }));
}

async function placementsInPlan(editor: IEditor, container: Container, planId: string) {
  return (await container.get(BOM_SERVICE).billOfMaterials(editor, { kind: "plan", planId }))
    .placements;
}

async function setupSheetsByTable(editor: IEditor, container: Container, planId: string) {
  const setup = container
    .get(SHEET_SETS)
    .sets(planId)
    .find((set) => set.name === "Table setup sheets");
  if (!setup) throw new Error("the plan has no table setup sheets");
  const { layout, ...selection } = setup;
  const file = written(
    await container
      .get(PLAN_SHEET_SERVICE)
      .download(editor, planId, { selection, layout, format: "svg" }),
  );
  const zip = await readZip(file.bytes);
  const pages = [...(zip.ok ? zip.value.values() : [])].map((bytes) => {
    const svg = new TextDecoder().decode(bytes);
    return {
      table: /· (Table \d+) · [^·<]+<\/title>/u.exec(svg)?.[1] ?? "",
      key: setupSheetKey(svg),
      total: sheetTexts(svg).find((text) => text.startsWith("Total:")) ?? null,
    };
  });
  return ["Table 1", "Table 2"].map((table) => {
    const own = pages.filter((page) => page.table === table);
    const key = own.map((page) => page.key).join(" ");
    return {
      table,
      runs: key.match(/Track run, \d+ pieces: \d+ × Train Track 9V Straight/gu) ?? [],
      models: key.match(/my-9v-halt\.ldr/gu) ?? [],
      totals: own.flatMap((page) => (page.total === null ? [] : [page.total])),
    };
  });
}

it("lists a placement the seam check passes as standing between placements on one table's setup sheet only, a joined run crossing two tables at a joint and a user's own track module ending at the seam, so the sheets add up to the world; a piece the seam check flags across the seam stays on both", async () => {
  const atJoint = await startImportingEditor();
  const jointPlans = atJoint.container.get(PLAN_SERVICE);
  const { planId: jointPlan } = jointPlans.drawTable(SEAM_TABLES[0]);
  jointPlans.drawTable(SEAM_TABLES[1]);
  const halt = await importUserFile(
    atJoint.editor,
    "my-9v-halt.ldr",
    userRoadFile("my-9v-halt.ldr", [
      "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 4 0 -16 -120 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 15 0 -40 -120 1 0 0 0 1 0 0 0 1 3022.dat",
    ]),
  );
  await placer(atJoint.editor, atJoint.backend)(halt, 960, 1440);
  trackDrawer(atJoint.editor, atJoint.backend)([-640, 480], [2560, 480]);
  atJoint.editor.chooseItem(null);
  await supportChecked(atJoint.editor);
  await vi.waitFor(() => expect(jointPlans.unmeasuredCount(jointPlan)).toBe(0), {
    timeout: 60_000,
  });

  const midPiece = await startImportingEditor();
  const midPlans = midPiece.container.get(PLAN_SERVICE);
  const { planId: midPlan } = midPlans.drawTable(SEAM_TABLES[0]);
  midPlans.drawTable(SEAM_TABLES[1]);
  trackDrawer(midPiece.editor, midPiece.backend)([-800, 480], [2400, 480]);
  midPiece.editor.chooseItem(null);
  await supportChecked(midPiece.editor);
  await vi.waitFor(() => expect(midPlans.unmeasuredCount(midPlan)).toBe(0), { timeout: 60_000 });

  expect({
    atJoint: {
      seamIssues: seamIssues(jointPlans, jointPlan),
      world: await placementsInPlan(atJoint.editor, atJoint.container, jointPlan),
      sheets: await setupSheetsByTable(atJoint.editor, atJoint.container, jointPlan),
    },
    midPiece: {
      seamIssues: seamIssues(midPlans, midPlan),
      world: await placementsInPlan(midPiece.editor, midPiece.container, midPlan),
      sheets: await setupSheetsByTable(midPiece.editor, midPiece.container, midPlan),
    },
  }).toEqual({
    atJoint: {
      seamIssues: [],
      world: 11,
      sheets: [
        {
          table: "Table 1",
          runs: ["Track run, 6 pieces: 6 × Train Track 9V Straight"],
          models: ["my-9v-halt.ldr"],
          totals: ["Total: 7 placements"],
        },
        {
          table: "Table 2",
          runs: ["Track run, 4 pieces: 4 × Train Track 9V Straight"],
          models: [],
          totals: ["Total: 4 placements"],
        },
      ],
    },
    midPiece: {
      seamIssues: [{ rule: "trackSeam", placements: 1 }],
      world: 10,
      sheets: [
        {
          table: "Table 1",
          runs: ["Track run, 7 pieces: 7 × Train Track 9V Straight"],
          models: [],
          totals: ["Total: 7 placements"],
        },
        {
          table: "Table 2",
          runs: ["Track run, 4 pieces: 4 × Train Track 9V Straight"],
          models: [],
          totals: ["Total: 4 placements"],
        },
      ],
    },
  });
}, 240_000);

it("marks two copies of a user's own model laid edge to edge once on a plan sheet, as it does any identical placements side by side", async () => {
  const { editor, backend, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) =>
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER))),
  );
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -1280, minZ: -1280, maxX: 1920, maxZ: 1280 });
  const place = placer(editor, backend);
  await editor.importModelFile({
    name: "my-cottage.ldr",
    bytes: new TextEncoder().encode(MY_COTTAGE),
  });
  const cottage = editor.snapshot().modelImport?.item ?? "";
  await place(cottage, 0, 0);
  const rows = plans.placements();
  const first = rows.first();
  await place(cottage, rows.maxX(first) - rows.minX(first), 0);
  editor.chooseItem(null);
  await supportChecked(editor);

  const svg = container.get(PLAN_SHEET_SERVICE).printable(editor, planId);
  const texts = sheetTexts(svg);
  const key = texts.slice(texts.indexOf("Table 1") + 1);

  expect({
    marks: sheetMarks(svg),
    key: key.slice(0, 5),
  }).toEqual({
    marks: 1,
    key: ["1", "22", "2 × my-cottage.ldr · side by side", "22", "Total: 2 placements"],
  });
}, 120_000);

it("marks two laid strings as two track runs on a plan sheet when they join only through the track carried inside a user's own model between them, my-9v-halt.ldr's two 9V straights", async () => {
  const { editor, backend, container } = await startImportingEditor();
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -1280, minZ: -640, maxX: 1280, maxZ: 640 });
  const halt = await importUserFile(
    editor,
    "my-9v-halt.ldr",
    userRoadFile("my-9v-halt.ldr", [
      "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 4 0 -16 -120 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 15 0 -40 -120 1 0 0 0 1 0 0 0 1 3022.dat",
    ]),
  );
  await placer(editor, backend)(halt, 0, 0);
  const draw = trackDrawer(editor, backend);
  draw([ONE_STRAIGHT_LDU, 0], [3 * ONE_STRAIGHT_LDU, 0]);
  draw([-ONE_STRAIGHT_LDU, 0], [-3 * ONE_STRAIGHT_LDU, 0]);
  editor.chooseItem(null);
  await supportChecked(editor);

  const svg = container.get(PLAN_SHEET_SERVICE).printable(editor, planId);
  const texts = sheetTexts(svg);
  const key = texts.slice(texts.indexOf("Table 1") + 1);
  const rows = Array.from({ length: 3 }, (_, i) => key.slice(i * 3 + 1, i * 3 + 3));

  expect({
    openEnds: editor
      .dump()
      .trackEnds.map((end) => end.xLdu)
      .toSorted((a, b) => a - b),
    marks: sheetMarks(svg),
    rows: rows.toSorted(([, a = ""], [, b = ""]) => a.localeCompare(b)),
    total: key.slice(9, 11),
  }).toEqual({
    openEnds: [-3 * ONE_STRAIGHT_LDU, 3 * ONE_STRAIGHT_LDU],
    marks: 3,
    rows: [
      ["4", expect.stringMatching(/^my-9v-halt\.ldr\b/u)],
      ["2", expect.stringMatching(/^Track run, 2 pieces: 2 × Train Track 9V Straight\b/u)],
      ["2", expect.stringMatching(/^Track run, 2 pieces: 2 × Train Track 9V Straight\b/u)],
    ],
    total: ["8", "Total: 5 placements"],
  });
}, 120_000);

it("prints a plan of tables drawn on the canvas, a road plate with track laid across it and a user's own cottage: tables dimensioned in studs and cm, each model and each joined track run numbered once in plan order, track by its outline, and a key that totals the parts list", async () => {
  const { editor, backend, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) =>
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER))),
  );
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -640, minZ: -640, maxX: 640, maxZ: 640 });
  plans.drawTable({ minX: 640, minZ: -640, maxX: 1280, maxZ: 640 });
  const place = placer(editor, backend);
  await place(ROAD_STRAIGHT, 0, 0);
  await supportChecked(editor);
  trackDrawer(editor, backend)([-480, 0], [480, 0]);
  await editor.importModelFile({
    name: "my-cottage.ldr",
    bytes: new TextEncoder().encode(MY_COTTAGE),
  });
  const cottage = editor.snapshot().modelImport?.item ?? "";
  await place(cottage, 960, 320);
  editor.chooseItem(null);
  await supportChecked(editor);

  const svg = container.get(PLAN_SHEET_SERVICE).printable(editor, planId);
  const bom = await container.get(BOM_SERVICE).billOfMaterials(editor, { kind: "plan", planId });
  const texts = sheetTexts(svg);
  const key = texts.slice(texts.indexOf("Key: numbers on the plan, by table") + 4);

  expect(texts).toEqual(
    expect.arrayContaining([
      "64 studs · 51.2 cm",
      "32 studs · 25.6 cm",
      "room 96 studs · 76.8 cm",
      "Parts list: 15 parts in 5 part and colour lines, from 5 placements",
      expect.stringMatching(
        new RegExp(`^\\d+ errors? · ${UNCHECKED_PLAN_RULES.length} checks not made yet$`, "u"),
      ),
    ]),
  );
  expect(key.slice(0, 11)).toEqual([
    "Table 1",
    "1",
    "1",
    "44336p04 Baseplate 32 x 32 Road 6-Stud Straight with White Road Edge Pattern, Dark_Bluish_Grey",
    "3",
    "3",
    expect.stringMatching(/^Track run, 3 pieces: 3 × Train Track 9V Straight\b/u),
    "Table 2",
    "2",
    "11",
    "my-cottage.ldr",
  ]);
  expect(key.slice(11, 13)).toEqual(["15", "Total: 5 placements"]);
  expect({ parts: bom.parts, placements: bom.placements, lines: bom.ldraw.length }).toEqual({
    parts: 15,
    placements: 5,
    lines: 5,
  });

  expect(sheetPaths(svg, "model")).toHaveLength(2);
  expect(sheetPaths(svg, "track").map((d) => d.split("M").length - 1)).toEqual([8, 8, 8]);
  expect(svg).toContain('class="roadway"');
  expect(sheetPaths(svg, "ramp")).toHaveLength(4);

  const tiled = written(
    await container.get(PLAN_SHEET_SERVICE).download(editor, planId, {
      selection: {
        name: "Main plan",
        content: "placements",
        area: ROOM_AREA,
        layers: MAIN_PLAN_LAYERS,
      },
      format: "svg",
      layout: { kind: "tiled", paper: "a4", orientation: "auto", denominator: 1, overlapMm: 10 },
    }),
  );
  const zip = await readZip(tiled.bytes);
  const pages = new Map(
    [...(zip.ok ? zip.value : [])].map(([name, bytes]) => [name, new TextDecoder().decode(bytes)]),
  );
  const tiles = [...pages].filter(([name]) => /^\d+-[A-Z]+\d+\.svg$/u.test(name));
  const onTiles = (kind: string) => new Set(tiles.flatMap(([, page]) => sheetPaths(page, kind)));
  expect(tiled.fileName).toBe("World-1.plan-1.main-plan-tiled-a4-1to1.svg.zip");
  expect([...pages.keys()][0]).toBe("01-cover.svg");
  expect(tiles.length).toBe(tiled.pages - (pages.size - tiles.length));
  expect(
    new Set(
      tiles.map(([, page]) =>
        /<svg [^>]*width="(\d+)mm" height="(\d+)mm"/u.exec(page)?.slice(1).join("×"),
      ),
    ),
  ).toEqual(new Set(["297×210"]));
  expect(onTiles("model")).toEqual(new Set(sheetPaths(svg, "model")));
  expect(onTiles("track")).toEqual(new Set(sheetPaths(svg, "track")));

  const sheets = container.get(PLAN_SHEET_SERVICE);
  const requests = container
    .get(SHEET_SETS)
    .sets(planId)
    .map(({ layout, ...selection }) => ({ selection, layout, format: selection.format }));
  const pack = await readZip(
    written(await sheets.downloadAll(editor, planId, requests, "svg")).bytes,
  );
  const packPages = [...(pack.ok ? pack.value.keys() : [])];
  const pdfPack = written(await sheets.downloadAll(editor, planId, requests, "pdf"));
  const separately = await Promise.all(
    requests.map(async (request) => written(await sheets.download(editor, planId, request)).pages),
  );
  const tablePlanAt = requests.findIndex(({ selection }) => selection.name === "Table plan");
  const pagesBefore = separately.slice(0, tablePlanAt).reduce((sum, count) => sum + count, 0);
  expect(packPages[0]).toBe("01-main-plan-sheet.svg");
  expect(packPages.filter((name) => /^\d+-table-plan-/u.test(name))).toEqual([
    `${String(pagesBefore + 1).padStart(2, "0")}-table-plan-sheet.svg`,
  ]);
  expect(pdfPack.fileName).toBe("World-1.plan-1.sheets.pdf");
  expect(pdfPack.pages).toBe(separately.reduce((sum, count) => sum + count, 0));
}, 120_000);

const YARD_SHEETS_STORED = [
  { name: "Main plan" },
  { name: "Table setup sheets" },
  { name: "Table plan" },
  { name: "Yard sheet" },
];

class HeldRead {
  private release: (() => void) | null = null;
  readonly landed = new Promise<void>((resolve) => {
    this.release = resolve;
  });

  land(): void {
    this.release?.();
  }
}

function heldSheetSetReads(origin: IDBFactory, landed: Promise<void>) {
  return startEditor([USER_BRICK], new BundleDirectoryFetcher(), [USER_BRICK], (bound) => {
    bound
      .rebind(MODEL_IMPORTER)
      .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
    bound.rebind(INDEXED_DB).toConstantValue(origin);
    const repository = bound.get(WORLD_REPOSITORY);
    const read = repository.sheetSets.bind(repository);
    vi.spyOn(repository, "sheetSets").mockImplementation(async (id) => {
      await landed;
      return read(id);
    });
  });
}

it("keeps a world's stored print sheet sets when a sheet set edit is tried before they've loaded, and stores later edits on top of them", async () => {
  const origin = new IDBFactory();
  const first = await storingEditor(origin);
  const cottage = await importUserFile(
    first.editor,
    "my-cottage.ldr",
    new TextEncoder().encode(MY_COTTAGE),
  );
  await placer(first.editor, first.backend)(cottage, 0, 0);
  first.editor.chooseItem(null);
  const { planId } = first.container
    .get(PLAN_SERVICE)
    .drawTable({ minX: -640, minZ: -640, maxX: 640, maxZ: 640 });
  const firstSets = first.container.get(SHEET_SETS);
  const yard = firstSets.add(planId);
  firstSets.update(planId, yard.id, { name: "Yard sheet" });
  const firstSession = first.container.get(WORLD_SESSION);
  await vi.waitFor(() => expect(firstSession.view().unsavedEdits).toBe(false));
  const world = first.editor.snapshot().world?.id ?? "";
  const repository = first.container.get(WORLD_REPOSITORY);

  const read = new HeldRead();
  const second = await heldSheetSetReads(origin, read.landed);
  const secondSets = second.container.get(SHEET_SETS);
  const secondSession = second.container.get(WORLD_SESSION);
  const opened = second.editor.snapshot().world?.id;
  const offered = secondSets.sets(planId).map((set) => set.name);
  let refused = false;
  try {
    secondSets.add(planId);
  } catch {
    refused = true;
  }
  await vi.waitFor(() => expect(secondSession.view().unsavedEdits).toBe(false));
  const storedBeforeTheLoad = await repository.sheetSets(world);

  expect({ opened, offered, refused, storedBeforeTheLoad }).toMatchObject({
    opened: world,
    offered: [],
    refused: true,
    storedBeforeTheLoad: { plans: { [planId]: YARD_SHEETS_STORED } },
  });

  read.land();
  await vi.waitFor(() =>
    expect(secondSets.sets(planId).map((set) => set.name)).toEqual([
      "Main plan",
      "Table setup sheets",
      "Table plan",
      "Yard sheet",
    ]),
  );
  secondSets.add(planId);
  await vi.waitFor(() => expect(secondSession.view().unsavedEdits).toBe(false));
  const third = await storingEditor(origin);
  const thirdSets = third.container.get(SHEET_SETS);
  await vi.waitFor(() =>
    expect(thirdSets.sets(planId).map((set) => set.name)).toEqual([
      "Main plan",
      "Table setup sheets",
      "Table plan",
      "Yard sheet",
      "Sheet 5",
    ]),
  );
}, 120_000);

const PLAN_SHEETS = ["Station sheet", "Yard sheet", "Depot sheet"];

function lastSheetOfEachPlan(
  plans: IPlanService,
  sheetSets: { sets(planId: string): ReadonlyArray<{ readonly name: string }> },
) {
  return plans.plans().map((plan) => sheetSets.sets(plan.id).at(-1)?.name ?? null);
}

it("puts a world's stored print sheet sets on their own plans when a plan is removed while they load, and undo brings the removed plan's sets back", async () => {
  const origin = new IDBFactory();
  const first = await storingEditor(origin);
  const cottage = await importUserFile(
    first.editor,
    "my-cottage.ldr",
    new TextEncoder().encode(MY_COTTAGE),
  );
  await placer(first.editor, first.backend)(cottage, 0, 0);
  first.editor.chooseItem(null);
  const firstPlans = first.container.get(PLAN_SERVICE);
  const firstSets = first.container.get(SHEET_SETS);
  const planIds = PLAN_SHEETS.map((name, i) => {
    firstPlans.activatePlan(null);
    const { planId } = firstPlans.drawTable({
      minX: -640 + i * 1920,
      minZ: -640,
      maxX: 640 + i * 1920,
      maxZ: 640,
    });
    const added = firstSets.add(planId);
    firstSets.update(planId, added.id, { name });
    return planId;
  });
  await vi.waitFor(() =>
    expect(first.container.get(WORLD_SESSION).view().unsavedEdits).toBe(false),
  );

  const read = new HeldRead();
  const second = await heldSheetSetReads(origin, read.landed);
  const secondPlans = second.container.get(PLAN_SERVICE);
  const secondSets = second.container.get(SHEET_SETS);
  const secondSession = second.container.get(WORLD_SESSION);
  secondPlans.removePlan(planIds[1] ?? "");
  read.land();
  await vi.waitFor(() => expect(secondSets.loading()).toBe(false));
  const afterTheLoad = lastSheetOfEachPlan(secondPlans, secondSets);
  second.editor.undo(0);
  const afterUndo = lastSheetOfEachPlan(secondPlans, secondSets);
  await vi.waitFor(() => expect(secondSession.view().unsavedEdits).toBe(false));
  const third = await storingEditor(origin);
  const thirdSets = third.container.get(SHEET_SETS);
  await vi.waitFor(() => expect(thirdSets.loading()).toBe(false));
  const reopened = lastSheetOfEachPlan(third.container.get(PLAN_SERVICE), thirdSets);

  expect({ planIds, afterTheLoad, afterUndo, reopened }).toEqual({
    planIds: ["plan-0", "plan-1", "plan-2"],
    afterTheLoad: ["Station sheet", "Depot sheet"],
    afterUndo: PLAN_SHEETS,
    reopened: PLAN_SHEETS,
  });
}, 120_000);

it("drops a removed plan's stored print sheet sets when every plan that had sets is removed while they load, so a plan drawn after takes none of them on reopening", async () => {
  const origin = new IDBFactory();
  const first = await storingEditor(origin);
  const cottage = await importUserFile(
    first.editor,
    "my-cottage.ldr",
    new TextEncoder().encode(MY_COTTAGE),
  );
  await placer(first.editor, first.backend)(cottage, 0, 0);
  first.editor.chooseItem(null);
  const { planId: removed } = first.container
    .get(PLAN_SERVICE)
    .drawTable({ minX: -640, minZ: -640, maxX: 640, maxZ: 640 });
  const firstSets = first.container.get(SHEET_SETS);
  const yard = firstSets.add(removed);
  firstSets.update(removed, yard.id, { name: "Yard sheet" });
  await vi.waitFor(() =>
    expect(first.container.get(WORLD_SESSION).view().unsavedEdits).toBe(false),
  );

  const read = new HeldRead();
  const second = await heldSheetSetReads(origin, read.landed);
  const secondPlans = second.container.get(PLAN_SERVICE);
  const secondSets = second.container.get(SHEET_SETS);
  secondPlans.removePlan(removed);
  read.land();
  await vi.waitFor(() => expect(secondSets.loading()).toBe(false));
  secondPlans.activatePlan(null);
  const { planId: drawn } = secondPlans.drawTable({
    minX: 1280,
    minZ: -640,
    maxX: 2560,
    maxZ: 640,
  });
  await vi.waitFor(() =>
    expect(second.container.get(WORLD_SESSION).view().unsavedEdits).toBe(false),
  );
  const third = await storingEditor(origin);
  const thirdSets = third.container.get(SHEET_SETS);
  await vi.waitFor(() => expect(thirdSets.loading()).toBe(false));
  const reopened = third.container
    .get(PLAN_SERVICE)
    .plans()
    .map((plan) => thirdSets.sets(plan.id).map((set) => set.name));

  expect({ removed, drawn, reopened }).toEqual({
    removed: "plan-0",
    drawn: "plan-0",
    reopened: [["Main plan", "Table setup sheets", "Table plan"]],
  });
}, 120_000);

function storedSheetsWith(name: string) {
  return [{ name: "Main plan" }, { name: "Table setup sheets" }, { name: "Table plan" }, { name }];
}

const AWAY_STARTER = "away";

class ShelvedStarterFiles implements IStarterFiles {
  private files: ReadonlyMap<string, Uint8Array> = new Map();

  shelve(world: string, files: ReadonlyArray<{ readonly name: string; readonly text: string }>) {
    const encoder = new TextEncoder();
    const shelf = { starters: [{ world, summary: "An empty world to leave a plan for." }] };
    this.files = new Map([
      [STARTER_SHELF_FILE, encoder.encode(JSON.stringify(shelf))],
      ...files
        .filter((file) => file.name !== CREDITS_FILE)
        .map((file): [string, Uint8Array] => [
          starterFilePath(world, file.name),
          encoder.encode(file.text),
        ]),
    ]);
  }

  paths(): ReadonlyArray<string> {
    return [...this.files.keys()];
  }

  async read(path: string): Promise<Uint8Array> {
    const bytes = this.files.get(path);
    if (!bytes) throw new Error(`no starter file ${path}`);
    return bytes;
  }
}

interface LeavingFrom {
  readonly editor: IEditor;
  readonly starters: IStarterWorlds;
  readonly away: string;
  readonly archive: Uint8Array;
}

const LEAVING_A_WORLD: ReadonlyArray<readonly [string, (from: LeavingFrom) => Promise<boolean>]> = [
  ["New world", ({ editor }) => editor.newWorld("Other")],
  ["Open", ({ editor, away }) => editor.openWorld(away)],
  ["Import", ({ editor, archive }) => editor.importWorld(archive)],
  [
    "opening a starter",
    async ({ starters }) => {
      starters.show();
      await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
      return starters.open(AWAY_STARTER);
    },
  ],
];

const YARD_SHEETS = ["Main plan", "Table setup sheets", "Table plan", "Yard sheet"];

class LeaseWatch implements IWorldLocks {
  readonly released = new Set<string>();
  private readonly releaseCounts = new Map<string, number>();
  private next: (() => void) | null = null;

  constructor(private readonly locks: IWorldLocks) {}

  beforeNextHold(run: () => void): void {
    this.next = run;
  }

  releasesOf(id: string): number {
    return this.releaseCounts.get(id) ?? 0;
  }

  async hold(id: string): Promise<WorldLease> {
    const run = this.next;
    this.next = null;
    run?.();
    const lease = await this.locks.hold(id);
    this.released.delete(id);
    return {
      exclusive: lease.exclusive,
      whenExclusive: lease.whenExclusive,
      release: () => {
        this.released.add(id);
        this.releaseCounts.set(id, this.releasesOf(id) + 1);
        lease.release();
      },
    };
  }
}

class SharedWorldLocks implements IWorldLocks {
  private readonly holders = new Set<string>();
  private readonly waiting = new Map<string, Array<() => boolean>>();

  async hold(id: string): Promise<WorldLease> {
    if (!this.holders.has(id)) {
      this.holders.add(id);
      return this.exclusiveLease(id);
    }
    let state: "waiting" | "holding" | "gone" = "waiting";
    let grant: (() => void) | null = null;
    const whenExclusive = new Promise<void>((resolve) => {
      grant = resolve;
    });
    const queue = this.waiting.get(id) ?? [];
    queue.push(() => {
      if (state !== "waiting") return false;
      state = "holding";
      grant?.();
      return true;
    });
    this.waiting.set(id, queue);
    return {
      exclusive: false,
      whenExclusive,
      release: () => {
        if (state === "holding") this.free(id);
        state = "gone";
      },
    };
  }

  private exclusiveLease(id: string): WorldLease {
    let held = true;
    return {
      exclusive: true,
      whenExclusive: Promise.resolve(),
      release: () => {
        if (!held) return;
        held = false;
        this.free(id);
      },
    };
  }

  private free(id: string): void {
    const queue = this.waiting.get(id) ?? [];
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      if (next()) return;
    }
    this.holders.delete(id);
  }
}

async function anotherTab(origin: IDBFactory, locks: IWorldLocks) {
  const { editor, container } = await startEditor(
    [USER_BRICK],
    new BundleDirectoryFetcher(),
    [USER_BRICK],
    (bound) => {
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
      bound.rebind(INDEXED_DB).toConstantValue(origin);
      bound.rebind(WORLD_LOCKS).toConstantValue(locks);
    },
  );
  return {
    editor,
    plans: container.get(PLAN_SERVICE),
    saves: container.get(WORLD_SAVES),
    sheetSets: container.get(SHEET_SETS),
    session: container.get(WORLD_SESSION),
  };
}

function sheetNamed(sheetSets: ISheetSets, planId: string, name: string): Promise<string> {
  return vi.waitFor(() => {
    const set = sheetSets.sets(planId).find((candidate) => candidate.name === name);
    if (!set) throw new Error(`no sheet set named ${name}`);
    return set.id;
  });
}

async function yardWorldToLeave(shared: IWorldLocks | null = null) {
  const starterFiles = new ShelvedStarterFiles();
  const origin = new IDBFactory();
  const { editor, backend, container } = await startEditor(
    [USER_BRICK],
    new BundleDirectoryFetcher(),
    [USER_BRICK],
    (bound) => {
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
      bound.rebind(INDEXED_DB).toConstantValue(origin);
      bound.rebind(STARTER_FILES).toConstantValue(starterFiles);
      const locks = shared ?? bound.get(WORLD_LOCKS);
      bound.rebind(WORLD_LOCKS).toConstantValue(new LeaseWatch(locks));
    },
  );
  const leases = container.get(WORLD_LOCKS);
  if (!(leases instanceof LeaseWatch)) throw new Error("the world locks aren't watched");
  const plans = container.get(PLAN_SERVICE);
  const sheetSets = container.get(SHEET_SETS);
  const session = container.get(WORLD_SESSION);
  const repository = container.get(WORLD_REPOSITORY);
  const settled = () => vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));
  const away = editor.snapshot().world?.id ?? "";
  const archive = (await editor.exportWorld()).bytes;
  const awayFiles = await repository.readArchive(archive);
  if (!awayFiles.ok) throw new Error(issueText(awayFiles.issues));
  starterFiles.shelve(AWAY_STARTER, worldArchiveFiles(awayFiles.value));
  expect(await editor.newWorld("Yard")).toBe(true);
  const cottage = await importUserFile(
    editor,
    "my-cottage.ldr",
    new TextEncoder().encode(MY_COTTAGE),
  );
  await placer(editor, backend)(cottage, 0, 0);
  editor.chooseItem(null);
  const { planId } = plans.drawTable({ minX: -640, minZ: -640, maxX: 640, maxZ: 640 });
  const yardSheet = sheetSets.add(planId);
  sheetSets.update(planId, yardSheet.id, { name: "Yard sheet" });
  await settled();
  const id = editor.snapshot().world?.id ?? "";
  return {
    id,
    away,
    origin,
    editor,
    backend,
    leases,
    repository,
    saves: container.get(WORLD_SAVES),
    settled,
    readOnly: () => session.view().readOnly,
    sheetSets,
    planId,
    sheetId: yardSheet.id,
    placed: editor.snapshot().world?.placements,
    kept: { plans: { [planId]: storedSheetsWith("Yard sheet") } },
    leave: async (how: (from: LeavingFrom) => Promise<boolean>) => {
      const left = await how({ editor, starters: container.get(STARTER_WORLDS), away, archive });
      await settled();
      return { left, elsewhere: editor.snapshot().world?.id ?? "" };
    },
    openDamaged: async (whileOpening: () => Promise<void> | void = () => undefined) => {
      const read = repository.read.bind(repository);
      const damaged = vi.spyOn(repository, "read").mockImplementation(async (worldId) => {
        if (worldId !== away) return read(worldId);
        await whileOpening();
        return {
          ok: false,
          issues: [{ path: "manifest.json", message: "the stored world is damaged" }],
        };
      });
      try {
        const opened = await editor.openWorld(away);
        await settled();
        return opened;
      } finally {
        damaged.mockRestore();
      }
    },
    reopen: async () => {
      const reopened = await editor.openWorld(id);
      await settled();
      return reopened;
    },
    stored: (worldId: string) => repository.sheetSets(worldId),
    shown: () => sheetSets.sets(planId).map((set) => set.name),
    planIds: () => plans.plans().map((plan) => plan.id),
  };
}

it.each(LEAVING_A_WORLD)(
  "keeps a world's print sheet sets when the session leaves it by %s and opens it again, stored and shown",
  async (_leaving, leave) => {
    const yard = await yardWorldToLeave();

    const { left, elsewhere } = await yard.leave(leave);
    const afterLeaving = await yard.stored(yard.id);
    const reopened = await yard.reopen();
    const afterReopening = await yard.stored(yard.id);

    expect({
      placed: yard.placed,
      left,
      leftTheYard: elsewhere !== yard.id,
      reopened,
      afterLeaving,
      afterReopening,
    }).toMatchObject({
      placed: 1,
      left: true,
      leftTheYard: true,
      reopened: true,
      afterLeaving: yard.kept,
      afterReopening: yard.kept,
    });
    await vi.waitFor(() => expect(yard.shown()).toEqual(YARD_SHEETS));
  },
  120_000,
);

const RENAMED_WHILE_LEAVING = "Renamed while leaving";

it.each(LEAVING_A_WORLD)(
  "stores a print sheet set edit made while the session switches away from a world by %s, before the next world has loaded, to the world shown, whose lease it still holds, and never to the next",
  async (_leaving, leave) => {
    const yard = await yardWorldToLeave();
    const windows: Array<{ held: boolean; shown: boolean; sheets: ReadonlyArray<string> }> = [];
    yard.leases.beforeNextHold(() => {
      yard.sheetSets.update(yard.planId, yard.sheetId, { name: RENAMED_WHILE_LEAVING });
      windows.push({
        held: !yard.leases.released.has(yard.id),
        shown: yard.editor.snapshot().world?.id === yard.id,
        sheets: yard.shown(),
      });
    });

    const { left, elsewhere } = await yard.leave(leave);
    const afterLeaving = await yard.stored(yard.id);
    const next = await yard.stored(elsewhere);
    const reopened = await yard.reopen();
    const afterReopening = await yard.stored(yard.id);
    const renamed = { plans: { [yard.planId]: storedSheetsWith(RENAMED_WHILE_LEAVING) } };

    expect({
      windows,
      left,
      afterLeaving,
      storedToTheNext: JSON.stringify(next ?? null).includes(RENAMED_WHILE_LEAVING),
      reopened,
      afterReopening,
    }).toMatchObject({
      windows: [
        {
          held: true,
          shown: true,
          sheets: ["Main plan", "Table setup sheets", "Table plan", RENAMED_WHILE_LEAVING],
        },
      ],
      left: true,
      afterLeaving: renamed,
      storedToTheNext: false,
      reopened: true,
      afterReopening: renamed,
    });
    await vi.waitFor(() =>
      expect(yard.shown()).toEqual([
        "Main plan",
        "Table setup sheets",
        "Table plan",
        RENAMED_WHILE_LEAVING,
      ]),
    );
  },
  120_000,
);

const RENAMED_AFTER_A_FAILED_OPEN = "Renamed after a failed open";

it.each([
  ["once", 1],
  ["twice in a row", 2],
] as const)(
  "keeps the world shown writable, with its lease, its models and its print sheet sets, when opening another stored world fails %s, and stores its next edit and opens again",
  async (_times, failures) => {
    const yard = await yardWorldToLeave();
    const hut = await importUserFile(
      yard.editor,
      "my-yard-hut.ldr",
      userRoadFile("my-yard-hut.ldr", [
        "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
        "1 15 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
        "1 72 0 -48 0 1 0 0 0 1 0 0 0 1 3022.dat",
      ]),
    );
    await placer(yard.editor, yard.backend)(hut, 400, 400);
    yard.editor.chooseItem(null);
    await yard.settled();
    const placed = yard.editor.snapshot().world?.placements;
    const damagedReleasedBefore = yard.leases.releasesOf(yard.away);

    const opened: boolean[] = [];
    for (let failure = 0; failure < failures; failure++) opened.push(await yard.openDamaged());
    const afterFailing = {
      opened,
      shown: yard.editor.snapshot().world?.id === yard.id,
      fileError: yard.editor.snapshot().fileError,
      readOnly: yard.readOnly(),
      placements: yard.editor.snapshot().world?.placements,
      yardLeaseLetGo: yard.leases.releasesOf(yard.id),
      damagedLeaseLetGo: yard.leases.releasesOf(yard.away) - damagedReleasedBefore,
      sheets: yard.shown(),
    };
    yard.sheetSets.update(yard.planId, yard.sheetId, { name: RENAMED_AFTER_A_FAILED_OPEN });
    await yard.settled();
    const afterEdit = await yard.stored(yard.id);
    const leftAgain = await yard.editor.newWorld("Other");
    const reopened = await yard.reopen();
    const afterReopening = await yard.stored(yard.id);
    const renamed = { plans: { [yard.planId]: storedSheetsWith(RENAMED_AFTER_A_FAILED_OPEN) } };

    expect({
      placed,
      afterFailing,
      afterEdit,
      leftAgain,
      reopened,
      placementsReopened: yard.editor.snapshot().world?.placements,
      afterReopening,
    }).toMatchObject({
      placed: 2,
      afterFailing: {
        opened: Array.from({ length: failures }, () => false),
        shown: true,
        fileError: expect.stringContaining("the stored world is damaged"),
        readOnly: false,
        placements: 2,
        yardLeaseLetGo: 0,
        damagedLeaseLetGo: failures,
        sheets: YARD_SHEETS,
      },
      afterEdit: renamed,
      leftAgain: true,
      reopened: true,
      placementsReopened: 2,
      afterReopening: renamed,
    });
    await vi.waitFor(() =>
      expect(yard.shown()).toEqual([
        "Main plan",
        "Table setup sheets",
        "Table plan",
        RENAMED_AFTER_A_FAILED_OPEN,
      ]),
    );
  },
  120_000,
);

const RENAMED_BY_ANOTHER_TAB = "Renamed by another tab";

it("keeps holding the world shown while opening another world runs, so another tab that opens it meanwhile is read-only and stores nothing over it, and after the open fails this tab stores its next edit", async () => {
  const locks = new SharedWorldLocks();
  const yard = await yardWorldToLeave(locks);
  const theirs = { opened: false, readOnly: false };

  const opened = await yard.openDamaged(async () => {
    const other = await anotherTab(yard.origin, locks);
    theirs.opened = await other.editor.openWorld(yard.id);
    const sheet = await sheetNamed(other.sheetSets, yard.planId, "Yard sheet");
    other.sheetSets.update(yard.planId, sheet, { name: RENAMED_BY_ANOTHER_TAB });
    theirs.readOnly = other.session.view().readOnly;
    await vi.waitFor(() => expect(other.session.view().unsavedEdits).toBe(false));
  });
  const readOnly = yard.readOnly();
  yard.sheetSets.add(yard.planId);
  await yard.settled();
  const afterOwnEdit = await yard.stored(yard.id);

  expect({ theirs, opened, readOnly, afterOwnEdit }).toMatchObject({
    theirs: { opened: true, readOnly: true },
    opened: false,
    readOnly: false,
    afterOwnEdit: {
      plans: {
        [yard.planId]: [
          { name: "Main plan" },
          { name: "Table setup sheets" },
          { name: "Table plan" },
          { name: "Yard sheet" },
          { name: "Sheet 5" },
        ],
      },
    },
  });
}, 120_000);

const SAVED_BY_THE_HOLDER = "Saved by the holder";

it("follows the saves of another tab that holds the world being opened from when it takes that world's lease, so a save made while the world loads is shown, read-only, once it has opened", async () => {
  const locks = new SharedWorldLocks();
  const yard = await yardWorldToLeave(locks);
  const holder = await anotherTab(yard.origin, locks);
  const holding = await holder.editor.openWorld(yard.away);
  const holderReadOnly = holder.session.view().readOnly;
  let holderPlan = "";
  const read = yard.repository.read.bind(yard.repository);
  const whileLoading = vi.spyOn(yard.repository, "read").mockImplementation(async (id) => {
    const snapshot = await read(id);
    if (id !== yard.away) return snapshot;
    const heard = new Promise<void>((resolve) => {
      const stop = yard.saves.listen(yard.away, () => {
        stop();
        resolve();
      });
    });
    holderPlan = holder.plans.drawTable({ minX: -640, minZ: -640, maxX: 640, maxZ: 640 }).planId;
    const sheet = holder.sheetSets.add(holderPlan);
    holder.sheetSets.update(holderPlan, sheet.id, { name: SAVED_BY_THE_HOLDER });
    await vi.waitFor(() => expect(holder.session.view().unsavedEdits).toBe(false));
    await heard;
    await new Promise((resolve) => setTimeout(resolve, 100));
    return snapshot;
  });

  const opened = await yard.editor.openWorld(yard.away);
  whileLoading.mockRestore();
  await yard.settled();
  const openedOn = {
    shown: yard.editor.snapshot().world?.id === yard.away,
    readOnly: yard.readOnly(),
  };

  expect({ holding, holderReadOnly, opened, openedOn }).toMatchObject({
    holding: true,
    holderReadOnly: false,
    opened: true,
    openedOn: { shown: true, readOnly: true },
  });
  await vi.waitFor(() =>
    expect({
      plans: yard.planIds(),
      sheets: yard.sheetSets.sets(holderPlan).map((set) => set.name),
    }).toEqual({
      plans: [holderPlan],
      sheets: ["Main plan", "Table setup sheets", "Table plan", SAVED_BY_THE_HOLDER],
    }),
  );
}, 120_000);

it("follows the saves of another tab that holds the world a tab opens as it starts, so a save made while that world loads is shown, read-only, once the tab has started", async () => {
  const locks = new SharedWorldLocks();
  const origin = new IDBFactory();
  const holder = await anotherTab(origin, locks);
  const held = holder.editor.snapshot().world?.id ?? "";
  let holderPlan = "";
  const { editor, container } = await startEditor(
    [USER_BRICK],
    new BundleDirectoryFetcher(),
    [USER_BRICK],
    (bound) => {
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
      bound.rebind(INDEXED_DB).toConstantValue(origin);
      bound.rebind(WORLD_LOCKS).toConstantValue(locks);
      const repository = bound.get(WORLD_REPOSITORY);
      const read = repository.read.bind(repository);
      vi.spyOn(repository, "read").mockImplementation(async (id) => {
        const snapshot = await read(id);
        if (id !== held || holderPlan !== "") return snapshot;
        const heard = new Promise<void>((resolve) => {
          const stop = holder.saves.listen(held, () => {
            stop();
            resolve();
          });
        });
        holderPlan = holder.plans.drawTable({
          minX: -640,
          minZ: -640,
          maxX: 640,
          maxZ: 640,
        }).planId;
        await vi.waitFor(() => expect(holder.session.view().unsavedEdits).toBe(false));
        await heard;
        await new Promise((resolve) => setTimeout(resolve, 100));
        return snapshot;
      });
    },
  );
  const session = container.get(WORLD_SESSION);
  const plans = container.get(PLAN_SERVICE);

  expect({
    holderReadOnly: holder.session.view().readOnly,
    started: editor.snapshot().world?.id === held,
    readOnly: session.view().readOnly,
    savedWhileStarting: holderPlan !== "",
  }).toEqual({ holderReadOnly: false, started: true, readOnly: true, savedWhileStarting: true });
  await vi.waitFor(() => expect(plans.plans().map((plan) => plan.id)).toEqual([holderPlan]), {
    timeout: 10_000,
  });
}, 120_000);

const RENAMED_DURING_A_FAILED_OPEN = "Renamed during a failed open";

it("stores a print sheet set edit made while opening another stored world runs and then fails to the world still shown, whose lease it still holds, so what's shown is what's stored", async () => {
  const yard = await yardWorldToLeave();
  const duringOpen: Array<ReadonlyArray<string>> = [];

  const opened = await yard.openDamaged(() => {
    yard.sheetSets.update(yard.planId, yard.sheetId, { name: RENAMED_DURING_A_FAILED_OPEN });
    duringOpen.push(yard.shown());
  });
  const stored = await yard.stored(yard.id);

  expect({ duringOpen, opened, shown: yard.shown(), stored }).toMatchObject({
    duringOpen: [["Main plan", "Table setup sheets", "Table plan", RENAMED_DURING_A_FAILED_OPEN]],
    opened: false,
    shown: ["Main plan", "Table setup sheets", "Table plan", RENAMED_DURING_A_FAILED_OPEN],
    stored: { plans: { [yard.planId]: storedSheetsWith(RENAMED_DURING_A_FAILED_OPEN) } },
  });
}, 120_000);

it("re-plans a track drag in flight against the new obstacles when a seat-level import's studs land, and shows it before the pointer moves again", async () => {
  const importer = new GatedModelImporter();
  const { editor, backend } = await startEditor([], new BundleDirectoryFetcher(), [], (bound) =>
    bound.rebind(MODEL_IMPORTER).toConstantValue(importer),
  );
  const record = await fixtureBundleLoader().loadModelRecord("standard", PLAIN_MODULE_MODEL);
  importer.serve(importedRecord("module.mpd", record));
  await editor.importModelFile({
    name: "module.mpd",
    bytes: new TextEncoder().encode("0 a plain module, its studs still being checked\n"),
  });
  await placer(editor, backend)(editor.snapshot().modelImport?.item ?? "", -12_800, -12_800);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [320, 320], [2_240, 320]);
  const [west, east] = editor.dump().trackEnds.toSorted((a, b) => a.xLdu - b.xLdu);
  if (!west || !east) throw new Error("the run left no open ends");
  backend.aim(east.xLdu, east.zLdu);
  editor.dragStart(0, 0);
  backend.aim(west.xLdu, west.zLdu);
  editor.dragMove(0, 0);
  const whilePending = editor.snapshot().track?.drag?.closure;

  importer.release();
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0));
  const landed = editor.snapshot().track?.drag?.closure;
  editor.dragMove(0, 0);

  expect(whilePending).toBe("pending");
  expect(landed).not.toBe("pending");
  expect(landed).toBe(editor.snapshot().track?.drag?.closure);
}, 120_000);

async function trackOwnerEditor() {
  const importer = new GatedModelImporter();
  const started = await startEditor([], new BundleDirectoryFetcher(), [], (bound) => {
    bound.rebind(MODEL_IMPORTER).toConstantValue(importer);
    bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  });
  const record = await started.container
    .get(PART_BUNDLE_LOADER)
    .loadModelRecord("standard", PLACEABLE_SET);
  importer.serve(importedRecord("carrier.mpd", record));
  return { ...started, importer };
}

function trackFacts(editor: IEditor) {
  const track = editor.snapshot().track;
  return {
    ends: editor.dump().trackEnds,
    openEnds: track?.openEnds,
    gaps: track?.gaps,
    switches: track?.switches,
    bom: track?.bom,
    joins: track?.joins,
    models: [track?.modelPieces, track?.runFramePieces, track?.offField, track?.unanchored],
    crossings: track?.crossings,
  };
}

async function reopenedFresh(editor: IEditor) {
  const { bytes } = await editor.exportWorld();
  const fresh = await trackOwnerEditor();
  fresh.importer.release();
  expect(await fresh.editor.importWorld(bytes)).toBe(true);
  await vi.waitFor(() => {
    expect(fresh.editor.snapshot().placements).toBe(editor.snapshot().placements);
    expect(fresh.editor.snapshot().studChecks).toBe(0);
  });
  return fresh;
}

function laySwitchAt(editor: IEditor, backend: AimedBackend, x: number, z: number): void {
  editor.dropTrackEnd();
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`);
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
}

function throwFirstSwitch(editor: IEditor, backend: AimedBackend): void {
  const lever = editor.snapshot().track?.switches[0];
  if (!lever) throw new Error("no switch to throw");
  editor.chooseItem(TRACK_ITEM_ID);
  backend.aim(lever.xLdu, lever.zLdu);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  editor.dragEnd(0, 0, 0);
}

it("gives the track view after each kind of edit that a fresh editor gives on reopening the saved world", async () => {
  const { editor, backend, importer } = await trackOwnerEditor();
  const checked: string[] = [];
  let previous = trackFacts(editor);
  const matchesReopened = async (
    edit: string,
    changes: ReadonlyArray<keyof ReturnType<typeof trackFacts>>,
  ) => {
    const facts = trackFacts(editor);
    for (const field of changes) {
      expect(facts[field], `${edit} changes ${field}`).not.toEqual(previous[field]);
    }
    previous = facts;
    const fresh = await reopenedFresh(editor);
    expect(facts, `${edit}`).toEqual(trackFacts(fresh.editor));
    checked.push(edit);
  };

  laySwitchAt(editor, backend, 0, 0);
  const end = editor.dump().trackEnds.find((open) => open.heading === 0);
  if (!end) throw new Error("the switch has no end at heading 0");
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(
    editor,
    backend,
    [onLattice(end.xLdu), onLattice(end.zLdu)],
    [onLattice(end.xLdu) + 96 * STUD, onLattice(end.zLdu)],
  );
  await matchesReopened("lay", ["ends", "bom", "joins"]);
  throwFirstSwitch(editor, backend);
  await matchesReopened("switch throw", ["switches"]);
  editor.undo(0);
  await matchesReopened("undo", ["switches"]);
  editor.redo(0);
  await matchesReopened("redo", ["switches"]);
  await vi.waitFor(() => expect(editor.snapshot().world?.save).toBe("saved"));
  const first = editor.snapshot().world?.id;
  if (!first) throw new Error("no current world");
  expect(await editor.newWorld("Other")).toBe(true);
  expect(await editor.openWorld(first)).toBe(true);
  await matchesReopened("openWorld", []);
  expect(await editor.importWorld((await editor.exportWorld()).bytes)).toBe(true);
  await matchesReopened("replaceWorld", []);
  const item = await importChecking(editor);
  await placer(editor, backend)(item, 0, 120 * STUD);
  await matchesReopened("import a model that carries track", ["models", "ends"]);
  importer.release();
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0));
  await matchesReopened("stud-landing swap", []);
  editor.chooseItem(null);
  selectAt(editor, backend, 0, 120 * STUD);
  editor.deleteSelection(0);
  await matchesReopened("remove the model", ["models", "ends"]);

  expect(checked).toHaveLength(9);
}, 300_000);

const FREE_SAMPLE: Ground = [0, -160 * STUD];
const NEAR_MISS_LAY: Ground = [3 * STUD, -159 * STUD];
const AWAY_FROM_TRACK: Ground = [-200 * STUD, -200 * STUD];

function turnedRoundAway(editor: IEditor, backend: AimedBackend): void {
  backend.aim(...AWAY_FROM_TRACK);
  editor.pointerMove(0, 0);
  editor.rotate(0);
  editor.rotate(0);
}
const END_OFFSET_LDU = 5 * STUD;

function heldSamples(editor: IEditor): ReadonlyArray<Ground> {
  const samples: Ground[] = [FREE_SAMPLE];
  for (const end of editor.dump().trackEnds) {
    const x = onLattice(end.xLdu);
    const z = onLattice(end.zLdu);
    samples.push([x, z], [x + END_OFFSET_LDU, z]);
  }
  return samples;
}

function hoveredHeld(editor: IEditor, backend: AimedBackend, samples: ReadonlyArray<Ground>) {
  return samples.map(([x, z]) => {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    const held = editor.snapshot().track?.held;
    return {
      at: [x, z],
      snapped: held?.snapped,
      joins: held?.joins,
      misses: held?.misses,
      ends: editor.dump().trackEnds,
    };
  });
}

it("snaps a held switch, and counts the ends it misses, as a fresh editor does after each edit made while holding it", async () => {
  const { editor, backend, importer } = await trackOwnerEditor();
  importer.release();
  const item = await importChecking(editor);
  await placer(editor, backend)(item, 0, 120 * STUD);
  laySwitchAt(editor, backend, 0, 0);
  const samples = heldSamples(editor);
  const piece = `${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`;
  const edits: ReadonlyArray<readonly [string, () => void]> = [
    [
      "lay turned round with its toe just past the free sample's toe",
      () => {
        turnedRoundAway(editor, backend);
        backend.aim(...NEAR_MISS_LAY);
        editor.pointerMove(0, 0);
        editor.click(0, 0, 0);
        turnedRoundAway(editor, backend);
      },
    ],
    ["undo the lay", () => editor.undo(0)],
    ["undo the switch", () => editor.undo(0)],
    ["undo the carrier", () => editor.undo(0)],
    ["redo the carrier", () => editor.redo(0)],
    ["redo the switch", () => editor.redo(0)],
  ];
  const missesAtFree: number[] = [];
  for (const [edit, made] of edits) {
    editor.chooseItem(piece);
    hoveredHeld(editor, backend, samples.toReversed());
    made();
    expect(editor.snapshot().activeItem, `${edit}`).toBe(piece);
    const after = hoveredHeld(editor, backend, samples);
    missesAtFree.push(after[0]?.misses ?? -1);
    const fresh = await reopenedFresh(editor);
    fresh.editor.chooseItem(piece);
    expect(after, `${edit}`).toEqual(hoveredHeld(fresh.editor, fresh.backend, samples));
  }

  expect(missesAtFree[0]).toBeGreaterThan(missesAtFree[1] ?? 0);
}, 300_000);

it("publishes nothing for a pointer move that stays on the same stud, and the new hover for one that leaves it", async () => {
  const { editor, backend } = await startEditor([]);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-16 * STUD, 0], [16 * STUD, 0]);
  editor.dropTrackEnd();
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${NINE_VOLT_STRAIGHT}`);
  backend.aim(0, 40 * STUD);
  editor.pointerMove(0, 0);
  const before = editor.snapshot();
  let published = 0;
  editor.subscribe(() => published++);

  backend.aim(STUD / 4, 40 * STUD);
  editor.pointerMove(0, 0);
  const stayed = { published, same: editor.snapshot() === before };
  backend.aim(STUD, 40 * STUD);
  editor.pointerMove(0, 0);

  expect(stayed).toEqual({ published: 0, same: true });
  expect(published).toBe(1);
  expect(editor.snapshot().hover).toMatchObject({ x: STUD, z: 40 * STUD });
}, 120_000);

const PIER_PLATES = 5;
const TALLEST_TRAIN = "10014-1";
const BRIDGE_PLATES = 39;
const BESIDE_BRIDGE_LDU = 6 * STUD;
const PIER_SIDE_SLOPE = 10;
const PIER_SIDE_INSET_LDU = 30;
const NINE_VOLT_BLOCK_STUDS = [2, 4];

function pierCourseShapes(catalog: IPlaceableCatalog, ref: string) {
  const parts = catalog.placeables()[catalog.itemRefId(ref) ?? -1]?.parts;
  if (!parts) return [];
  return Array.from({ length: parts.count }, (_, i) => {
    const part = catalog.parts()[parts.partIndex[i] ?? 0];
    const [minX = 0, minY = 0, minZ = 0] = part?.boundsMin ?? [];
    const [maxX = 0, maxY = 0, maxZ = 0] = part?.boundsMax ?? [];
    return {
      studs: [(maxX - minX) / STUD, (maxZ - minZ) / STUD].toSorted((a, b) => a - b),
      plates: (maxY - minY) / PLATE_LDU,
      color: catalog.colors().codeAt(parts.colorIndex[i] ?? 0),
    };
  }).toSorted((a, b) => a.plates - b.plates);
}

function trackColor(catalog: IPlaceableCatalog, part = NINE_VOLT_STRAIGHT): number | undefined {
  return catalog.parts().find((shipped) => shipped.id === part)?.producedColor;
}

async function raisedEditor(models: ReadonlyArray<string>, repository = new MemoryRepository()) {
  const started = await startEditor(models, new BundleDirectoryFetcher(), [], (bound) => {
    bound
      .rebind(MODEL_IMPORTER)
      .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
    bound.rebind(WORLD_REPOSITORY).toConstantValue(repository);
  });
  const place = placer(started.editor, started.backend);
  for (const x of [-32, 0, 32]) {
    for (const z of [-32, 0, 32]) await place(BASEPLATE, x * STUD, z * STUD);
  }
  return started;
}

async function piersPlaced(editor: IEditor): Promise<void> {
  await vi.waitFor(() => expect(editor.snapshot().track?.placingPiers).toBe(false), {
    timeout: 60_000,
  });
}

async function layRaised(
  editor: IEditor,
  backend: AimedBackend,
  from: readonly [number, number],
  to: readonly [number, number],
): Promise<void> {
  dragTrack(editor, backend, from, to);
  await piersPlaced(editor);
}

function placedImports(editor: IEditor) {
  const { refs, placements } = editor.dump();
  return placements.refId.flatMap((ref, i) =>
    refs[ref]?.startsWith("import:")
      ? [
          {
            ref: refs[ref] ?? "",
            x: placements.x[i] ?? 0,
            z: placements.z[i] ?? 0,
            yPlates: placements.yPlates[i] ?? 0,
            rot: placements.rot[i] ?? 0,
          },
        ]
      : [],
  );
}

function catalogLabel(editor: IEditor, ref: string): string {
  return editor.snapshot().catalog.find((item) => item.id === ref)?.label ?? ref;
}

function laidHeights(editor: IEditor) {
  return editor.dump().laidTrack.map((piece) => [piece.yPlates, piece.rise ?? 0]);
}

function selectFromSide(editor: IEditor, backend: AimedBackend, x: number, z: number) {
  editor.chooseItem(null);
  backend.aim(x, z - PIER_SIDE_INSET_LDU, PIER_SIDE_SLOPE);
  editor.click(0, 0, 0);
  return editor.snapshot().selection?.primary ?? null;
}

it("lays raised runs on generated brick piers of real parts without announcing them as a model import, each piece held only by its anti-studs on a pier's studs: joined, reported unsupported once its pier is removed, and undone and redone with its piers as one edit", async () => {
  const { editor, backend, catalog } = await raisedEditor([]);
  editor.chooseItem(TRACK_ITEM_ID);
  editor.raiseTrack(PIER_PLATES);
  await layRaised(editor, backend, [-32 * STUD, 0], [0, 0]);
  await layRaised(editor, backend, [16 * STUD, 0], [48 * STUD, 0]);
  await layRaised(editor, backend, [0, 0], [16 * STUD, 0]);
  const closed = editor.snapshot().track?.lastCommit;
  const announced = editor.snapshot().modelImport;
  const piers = placedImports(editor);
  const pierRef = piers[0]?.ref ?? "";
  const courses = pierCourseShapes(catalog, pierRef);
  const supported = editor.snapshot().track?.unsupported;
  const laid = editor.dump().laidTrack.length;
  const heights = laidHeights(editor);
  const raisedLabels = editor.snapshot().labels.filter((label) => label.kind === "height");
  const removed = selectFromSide(editor, backend, piers[0]?.x ?? 0, piers[0]?.z ?? 0);
  editor.deleteSelection(0);
  const afterRemoval = editor.snapshot().track?.unsupported;
  editor.undo(0);
  const pierBack = editor.snapshot().track?.unsupported;
  const before = layoutState(editor);
  editor.undo(0);
  const undone = { laid: editor.dump().laidTrack.length, piers: placedImports(editor).length };
  editor.redo(0);

  expect(closed).toBe("joined");
  expect(announced).toBeNull();
  expect(catalogLabel(editor, pierRef)).toBe(`Track pier 2 x 4, ${PIER_PLATES} plates`);
  expect(courses).toEqual(
    [1, 1, 3].map((plates) => ({
      studs: NINE_VOLT_BLOCK_STUDS,
      plates,
      color: trackColor(catalog),
    })),
  );
  expect(heights).toEqual(Array.from({ length: laid }, () => [PIER_PLATES, 0]));
  expect(piers).toHaveLength(laid);
  expect(piers.every((placed) => placed.ref === pierRef && placed.yPlates === 0)).toBe(true);
  expect(supported).toBe(0);
  expect(raisedLabels.length).toBeGreaterThan(0);
  expect(raisedLabels.every((label) => label.text.startsWith(`${PIER_PLATES} plates`))).toBe(true);
  expect(removed).toMatchObject({ kind: "model", item: pierRef });
  expect(afterRemoval).toBe(1);
  expect(pierBack).toBe(0);
  expect(undone).toEqual({ laid: laid - 1, piers: laid - 1 });
  expect(layoutState(editor)).toEqual(before);
}, 180_000);

it.each([
  { end: "on the ground, laid at once", plates: 0 },
  { end: "raised on piers, laid once its piers are built", plates: PIER_PLATES },
])(
  "counts laying a switch from its hotbar slot onto an open end $end as using it, so a model imported once every slot is taken takes the least recently used slot and the switch keeps its own",
  async ({ plates }) => {
    const { editor, backend, container } = await raisedEditor([]);
    const hotbar = container.get(HOTBAR);
    const slots = () => hotbar.snapshot().slots.map((slot) => slot.item);
    const rightSwitch = `${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`;
    const otherPlates = editor
      .snapshot()
      .catalog.filter((item) => item.kind === "baseplate" && item.id !== BASEPLATE)
      .slice(0, HOTBAR_SLOTS - 4)
      .map((item) => item.id);
    editor.chooseItem(rightSwitch);
    editor.chooseItem(BASEPLATE);
    for (const plate of otherPlates) editor.chooseItem(plate);
    editor.chooseItem(ROAD_STRAIGHT);
    editor.chooseItem(TRACK_ITEM_ID);
    editor.raiseTrack(plates);
    await layRaised(editor, backend, [-16 * STUD, 0], [16 * STUD, 0]);
    const laidBefore = editor.dump().laidTrack.length;
    const before = slots();
    hotbar.pick(before.indexOf(rightSwitch));
    const piering = editor.snapshot().track?.placingPiers;
    await piersPlaced(editor);
    const laid = editor.dump().laidTrack.length - laidBefore;
    const held = editor.snapshot().activeItem;
    const imported = await importUserFile(
      editor,
      "my-signal-box.ldr",
      new TextEncoder().encode("0 My signal box\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n"),
    );

    expect(before).toEqual([BASEPLATE, rightSwitch, ...otherPlates, ROAD_STRAIGHT, TRACK_ITEM_ID]);
    expect({ piering, laid, held }).toEqual({ piering: plates > 0, laid: 1, held: TRACK_ITEM_ID });
    expect(slots()).toEqual([imported, rightSwitch, ...otherPlates, ROAD_STRAIGHT, TRACK_ITEM_ID]);
  },
  180_000,
);

function clearanceOutcome(editor: IEditor, ground: number) {
  const track = editor.snapshot().track;
  return {
    commit: track?.lastCommit,
    block: track?.lastBlock,
    raised: editor.dump().laidTrack.length - ground,
    lowClearance: track?.lowClearance,
    lastLow: track?.lastLowClearance,
  };
}

it("lays a bridge over laid track wherever its own height clears, reports one lower than the tallest train as a finding the plan lists, and refuses it only where a train standing below would be hit", async () => {
  const { editor, backend, catalog, container } = await raisedEditor([TALLEST_TRAIN]);
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -960, minZ: -960, maxX: 960, maxZ: 960 });
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-8 * STUD, -40 * STUD], [-8 * STUD, 40 * STUD]);
  const ground = editor.dump().laidTrack.length;
  editor.raiseTrack(BRIDGE_PLATES - 1);
  await vi.waitFor(() => expect(editor.snapshot().track?.height.tallestTrain).not.toBeNull(), {
    timeout: 60_000,
  });
  const tallest = editor.snapshot().track?.height.tallestTrain;
  await layRaised(editor, backend, [-32 * STUD, 0], [16 * STUD, 0]);
  const low = clearanceOutcome(editor, ground);
  const hint = toolHints(editor.snapshot());
  const issues = plans
    .issues(planId)
    .filter((issue) => issue.rule === "clearance")
    .map((issue) => issue.message);
  const labels = editor
    .snapshot()
    .labels.filter((label) => label.kind === "height" && label.text.includes("clear"))
    .map((label) => label.text);
  await loadCatalogItem(catalog, CABOOSE);
  const place = placer(editor, backend);
  const underLowBridge = await place(CABOOSE, -8 * STUD, -BESIDE_BRIDGE_LDU);
  editor.chooseItem(null);
  editor.undo(0);
  const issuesUndone = plans.issues(planId).filter((issue) => issue.rule === "clearance");
  const seated = await place(CABOOSE, -8 * STUD, -BESIDE_BRIDGE_LDU);
  editor.chooseItem(TRACK_ITEM_ID);
  await layRaised(editor, backend, [-32 * STUD, 0], [16 * STUD, 0]);
  const throughTrain = clearanceOutcome(editor, ground);
  editor.undo(0);
  editor.raiseTrack(1);
  await layRaised(editor, backend, [-32 * STUD, 0], [16 * STUD, 0]);
  const overTrain = clearanceOutcome(editor, ground);
  const tooLow = `too low: ${TALLEST_TRAIN} needs ${BRIDGE_PLATES} plates, has ${BRIDGE_PLATES - 1}`;

  expect(tallest?.model).toBe(TALLEST_TRAIN);
  expect(tallest?.heightLdu).toBeCloseTo(282.92, 2);
  expect(low).toEqual({
    commit: "laid",
    block: null,
    raised: 3,
    lowClearance: 1,
    lastLow: {
      pieces: 1,
      needPlates: BRIDGE_PLATES,
      hasPlates: BRIDGE_PLATES - 1,
      train: TALLEST_TRAIN,
    },
  });
  expect(hint).toMatchObject({ tone: "caution", title: "Laid too low", detail: tooLow });
  expect(issues).toEqual([expect.stringContaining(tooLow)]);
  expect(issuesUndone).toEqual([]);
  expect(labels).toEqual([`35 plates (112 mm) clear: too low for ${TALLEST_TRAIN}`]);
  expect(underLowBridge).toMatchObject({
    refusedClicks: 1,
    reason: expect.stringContaining("would run into raised track"),
  });
  expect(seated).toMatchObject({ refusedClicks: 1 });
  expect(trainsOf(editor)).toEqual([[CABOOSE, true]]);
  expect(throughTrain).toMatchObject({
    commit: "laid",
    block: { kind: "model", label: CABOOSE_NAME, unseated: false },
    raised: 1,
  });
  expect(overTrain).toMatchObject({ commit: "laid", block: null, raised: 3, lowClearance: 0 });
}, 180_000);

const MY_PIER = `0 My viaduct pier
0 Name: my-viaduct-pier.ldr
0 Author: A Builder
1 15 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat
1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3022.dat
1 15 0 -16 0 1 0 0 0 1 0 0 0 1 3022.dat
`;

it("holds raised track on a user's own pier of official parts exactly like a generated one, and builds piers only where nothing holds a piece already", async () => {
  const { editor, backend } = await raisedEditor([]);
  const imported = await editor.importModelFile({
    name: "my-viaduct-pier.ldr",
    bytes: new TextEncoder().encode(MY_PIER),
  });
  const mine = editor.snapshot().modelImport?.item ?? "";
  const placed = placerNow(editor, backend)(mine, -8 * STUD, 0);
  editor.chooseItem(TRACK_ITEM_ID);
  editor.raiseTrack(PIER_PLATES);
  await layRaised(editor, backend, [-16 * STUD, 0], [16 * STUD, 0]);
  const imports = placedImports(editor);

  expect(imported).toBe(true);
  expect(placed).toMatchObject({ refusedClicks: 0 });
  expect(imports.filter((pier) => pier.ref === mine)).toHaveLength(1);
  expect(imports.filter((pier) => pier.ref !== mine)).toHaveLength(1);
  expect(laidHeights(editor)).toEqual([
    [PIER_PLATES, 0],
    [PIER_PLATES, 0],
  ]);
  expect(editor.snapshot().track?.unsupported).toBe(0);
}, 180_000);

it("ramps a run from a raised end toward the drawing height one plate per straight on generated piers under its raised ends, so it counts as supported until a pier under one of its joints is removed, and refuses a join it can't climb to in its pieces as too steep", async () => {
  const { editor, backend } = await raisedEditor([]);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [32 * STUD, 0], [48 * STUD, 0]);
  editor.raiseTrack(PIER_PLATES);
  await layRaised(editor, backend, [-48 * STUD, 0], [-32 * STUD, 0]);
  await layRaised(editor, backend, [-32 * STUD, 0], [32 * STUD, 0]);
  const steep = editor.snapshot().track?.lastCommit;
  const levelPiers = new Set(placedImports(editor).map((pier) => `${pier.x},${pier.z}`));
  editor.raiseTrack(-PIER_PLATES);
  await layRaised(editor, backend, [-32 * STUD, 0], [16 * STUD, 0]);
  const ramp = laidHeights(editor).slice(2);
  const rampPiers = placedImports(editor).filter((pier) => !levelPiers.has(`${pier.x},${pier.z}`));
  const rested = editor.snapshot().track?.unsupported;
  const joint = rampPiers.find((pier) => pier.x === 0);
  selectFromSide(editor, backend, joint?.x ?? 0, joint?.z ?? 0);
  editor.deleteSelection(0);
  const jointBare = editor.snapshot().track?.unsupported;

  expect(steep).toBe("refused-too-steep");
  expect(ramp).toEqual([
    [PIER_PLATES, -1],
    [PIER_PLATES - 1, -1],
    [PIER_PLATES - 2, -1],
  ]);
  expect(
    rampPiers.map((pier) => [pier.x, pier.yPlates]).toSorted(([a = 0], [b = 0]) => a - b),
  ).toEqual([
    [-16 * STUD, 0],
    [0, 0],
    [16 * STUD, 0],
  ]);
  expect(rested).toBe(0);
  expect(jointBare).toBe(2);
}, 180_000);

const MY_RAMP_PIER = `0 My ramp pier
0 Name: my-ramp-pier.ldr
0 Author: A Builder
1 15 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat
1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3022.dat
`;

it("holds a ramp joint on a user's own pier of official parts as on a generated one: the pieces meeting there are unsupported while it has no pier, and supported again once the user's pier seats their end rows at the joint's height", async () => {
  const { editor, backend } = await raisedEditor([]);
  await editor.importModelFile({
    name: "my-ramp-pier.ldr",
    bytes: new TextEncoder().encode(MY_RAMP_PIER),
  });
  const mine = editor.snapshot().modelImport?.item ?? "";
  editor.chooseItem(TRACK_ITEM_ID);
  editor.raiseTrack(PIER_PLATES);
  await layRaised(editor, backend, [-48 * STUD, 0], [-32 * STUD, 0]);
  const levelPiers = new Set(placedImports(editor).map((pier) => `${pier.x},${pier.z}`));
  editor.raiseTrack(-PIER_PLATES);
  await layRaised(editor, backend, [-32 * STUD, 0], [16 * STUD, 0]);
  const joint = placedImports(editor).find(
    (pier) => !levelPiers.has(`${pier.x},${pier.z}`) && pier.x === -16 * STUD,
  );
  selectFromSide(editor, backend, joint?.x ?? 0, joint?.z ?? 0);
  editor.deleteSelection(0);
  const bare = editor.snapshot().track?.unsupported;
  editor.setPlacementMode("precise");
  await chosen(editor, mine);
  const placed = placerNow(editor, backend)(mine, -16 * STUD, -3 * STUD);

  expect(bare).toBe(2);
  expect(placed).toMatchObject({ refusedClicks: 0 });
  expect(placedImports(editor).filter((pier) => pier.ref === mine)).toHaveLength(1);
  expect(editor.snapshot().track?.unsupported).toBe(0);
}, 180_000);

const MY_DECK = `0 My station deck
0 Name: my-station-deck.ldr
0 Author: A Builder
1 4 0 0 -30 1 0 0 0 1 0 0 0 1 3008.dat
1 4 0 0 -10 1 0 0 0 1 0 0 0 1 3008.dat
1 4 0 0 10 1 0 0 0 1 0 0 0 1 3008.dat
1 4 0 0 30 1 0 0 0 1 0 0 0 1 3008.dat
1 0 0 -8 -20 1 0 0 0 1 0 0 0 1 3034.dat
1 0 0 -8 20 1 0 0 0 1 0 0 0 1 3034.dat
1 0 0 -16 -20 1 0 0 0 1 0 0 0 1 3034.dat
1 0 0 -16 20 1 0 0 0 1 0 0 0 1 3034.dat
`;
const DECK_PLATES = 5;

it("ramps down from a user's hand-built deck on generated piers whose courses are the bundle's plain parts matching the track's 2 x 4 anti-stud blocks, stacked to each joint's own height in the track's colour, and builds none under the piece the deck holds", async () => {
  const { editor, backend, catalog } = await raisedEditor([]);
  await editor.importModelFile({
    name: "my-station-deck.ldr",
    bytes: new TextEncoder().encode(MY_DECK),
  });
  const deck = editor.snapshot().modelImport?.item ?? "";
  const placed = placerNow(editor, backend)(deck, -40 * STUD, 0);
  editor.chooseItem(TRACK_ITEM_ID);
  editor.raiseTrack(DECK_PLATES);
  await layRaised(editor, backend, [-48 * STUD, 0], [-32 * STUD, 0]);
  const onDeck = placedImports(editor).filter((pier) => pier.ref !== deck);
  editor.raiseTrack(-DECK_PLATES);
  await layRaised(editor, backend, [-32 * STUD, 0], [48 * STUD, 0]);
  const piers = placedImports(editor)
    .filter((pier) => pier.ref !== deck)
    .toSorted((a, b) => a.x - b.x);
  const color = trackColor(catalog);
  const stack = (plates: ReadonlyArray<number>) =>
    plates.map((height) => ({ studs: NINE_VOLT_BLOCK_STUDS, plates: height, color }));

  expect(placed).toMatchObject({ refusedClicks: 0 });
  expect(onDeck).toEqual([]);
  expect(laidHeights(editor)).toEqual([
    [DECK_PLATES, 0],
    [5, -1],
    [4, -1],
    [3, -1],
    [2, -1],
    [1, -1],
  ]);
  expect(piers.map((pier) => [pier.x, catalogLabel(editor, pier.ref)])).toEqual([
    [-16 * STUD, "Track pier 2 x 4, 4 plates"],
    [0, "Track pier 2 x 4, 3 plates"],
    [16 * STUD, "Track pier 2 x 4, 2 plates"],
    [32 * STUD, "Track pier 2 x 4, 1 plates"],
  ]);
  expect(piers.map((pier) => pierCourseShapes(catalog, pier.ref))).toEqual([
    stack([1, 3]),
    stack([3]),
    stack([1, 1]),
    stack([1]),
  ]);
  expect(editor.snapshot().track?.unsupported).toBe(0);
}, 180_000);

async function deckOfGeneratedPiers(editor: IEditor, backend: AimedBackend): Promise<void> {
  editor.chooseItem(TRACK_ITEM_ID);
  editor.raiseTrack(DECK_PLATES);
  await layRaised(editor, backend, [-48 * STUD, 0], [-32 * STUD, 0]);
}

async function deckOfMyOwn(editor: IEditor, backend: AimedBackend): Promise<void> {
  await editor.importModelFile({
    name: "my-station-deck.ldr",
    bytes: new TextEncoder().encode(MY_DECK),
  });
  placerNow(editor, backend)(editor.snapshot().modelImport?.item ?? "", -40 * STUD, 0);
  await deckOfGeneratedPiers(editor, backend);
}

it.each([
  { deck: "a run on generated piers", build: deckOfGeneratedPiers },
  { deck: "a user's own hand-built deck", build: deckOfMyOwn },
])(
  "continues a raised run downhill one piece at a time from $deck: each ramp piece rests its high end on the pier under the joint before it, so that pier never blocks the next piece down",
  async ({ build }) => {
    const { editor, backend } = await raisedEditor([]);
    await build(editor, backend);
    editor.setTrackRampPlates(STEEP_RAMP_PLATES);
    editor.raiseTrack(-DECK_PLATES);
    const steps: Array<string | null | undefined> = [];
    for (let piece = 0; piece < 3; piece++) {
      editor.extendTrack("straight", 0);
      await piersPlaced(editor);
      steps.push(editor.snapshot().track?.lastCommit);
    }

    expect(steps).toEqual(["laid", "laid", "laid"]);
    expect(laidHeights(editor)).toEqual([
      [DECK_PLATES, 0],
      [DECK_PLATES, -2],
      [DECK_PLATES - 2, -2],
      [DECK_PLATES - 4, -1],
    ]);
    expect(editor.snapshot().track?.unsupported).toBe(0);
  },
  180_000,
);

it("says before the release that track drawn at grade across a road plate would be laid unsupported on it, and lays it exactly as the preview said", async () => {
  const { editor, backend } = await raisedEditor([]);
  await placer(editor, backend)(ROAD_STRAIGHT, 64 * STUD, 0);
  editor.chooseItem(TRACK_ITEM_ID);
  backend.aim(40 * STUD, 0);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  backend.aim(88 * STUD, 0);
  editor.dragMove(0, 0);
  const before = toolHints(editor.snapshot());
  editor.dragEnd(0, 0, 0);
  const laid = editor.snapshot().track?.lastUnsupported?.pieces ?? 0;

  expect(before).toMatchObject({
    tone: "caution",
    detail: expect.stringMatching(/would lay \d+ pieces? unsupported on 44336p04 /u),
  });
  expect(before.detail).toContain(`would lay ${laid === 1 ? "1 piece" : `${laid} pieces`}`);
}, 180_000);

const MY_ROAD_AND_GRASS = `0 My road and grass
0 Name: my-road-and-grass.ldr
0 Author: A Builder
1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336p04.dat
1 2 640 0 0 1 0 0 0 1 0 0 0 1 3811.dat
`;
const MY_ROAD_AND_GRASS_CENTRE_STUDS = 80;

async function rampDownOntoMyRoadAndGrass(lowEndStuds: number) {
  const { editor, backend } = await raisedEditor([]);
  await editor.importModelFile({
    name: "my-road-and-grass.ldr",
    bytes: new TextEncoder().encode(MY_ROAD_AND_GRASS),
  });
  const street = editor.snapshot().modelImport?.item ?? "";
  editor.setPlacementMode("precise");
  await chosen(editor, street);
  const placed = placerNow(editor, backend)(street, MY_ROAD_AND_GRASS_CENTRE_STUDS * STUD, 0);
  editor.chooseItem(TRACK_ITEM_ID);
  editor.raiseTrack(STEEP_RAMP_PLATES);
  await layRaised(editor, backend, [(lowEndStuds - 32) * STUD, 0], [(lowEndStuds - 16) * STUD, 0]);
  editor.setTrackRampPlates(STEEP_RAMP_PLATES);
  editor.raiseTrack(-STEEP_RAMP_PLATES);
  backend.aim((lowEndStuds - 16) * STUD, 0);
  editor.pointerMove(0, 0);
  const before = toolHints(editor.snapshot()).detail ?? "";
  editor.extendTrack("straight", 0);
  await piersPlaced(editor);
  return {
    placed: placed.refusedClicks,
    warned: before.match(/would lay (\d+) pieces? unsupported/u)?.[1] ?? null,
    ramp: laidHeights(editor).at(-1),
    laidUnsupported: editor.snapshot().track?.lastUnsupported?.pieces ?? 0,
  };
}

it("warns before the click that a ramp whose low end lands on the roadway of a user's own road-and-grass file would be laid unsupported, as the lay then says, and gives no warning for one that lands on that file's grass baseplate", async () => {
  const onRoadway = await rampDownOntoMyRoadAndGrass(64);
  const onGrass = await rampDownOntoMyRoadAndGrass(96);

  expect(onRoadway).toEqual({
    placed: 0,
    warned: "1",
    ramp: [STEEP_RAMP_PLATES, -STEEP_RAMP_PLATES],
    laidUnsupported: 1,
  });
  expect(onGrass).toEqual({
    placed: 0,
    warned: null,
    ramp: [STEEP_RAMP_PLATES, -STEEP_RAMP_PLATES],
    laidUnsupported: 0,
  });
}, 300_000);

it("says before the click how many raised pieces it will build piers under, says how many it built, and builds none when the builder turns piers off", async () => {
  const { editor, backend } = await raisedEditor([]);
  editor.chooseItem(TRACK_ITEM_ID);
  editor.raiseTrack(CURVE_PLATES);
  backend.aim(-48 * STUD, 0);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  backend.aim(-16 * STUD, 0);
  editor.dragMove(0, 0);
  const previewed = toolHints(editor.snapshot()).detail;
  editor.dragEnd(0, 0, 0);
  await piersPlaced(editor);
  const built = { said: editor.snapshot().track?.lastPiers, placed: placedImports(editor).length };
  editor.setTrackBuildPiers(false);
  farEnd(editor, backend);
  const offPreview = toolHints(editor.snapshot());
  editor.extendTrack("straight", 0);
  await piersPlaced(editor);

  expect(previewed).toContain("builds piers under 2 pieces");
  expect(built).toEqual({ said: 2, placed: 2 });
  expect(offPreview).toMatchObject({
    tone: "caution",
    detail: expect.stringContaining("leaves 1 piece for your own piers"),
  });
  expect(placedImports(editor)).toHaveLength(2);
  expect(editor.snapshot().track?.unsupported).toBe(1);
}, 180_000);

const CURVE_PLATES = 4;
const FLAT_PIER = /^Track pier \d+ x \d+, \d+ plates, flat top$/u;

function laidJointHeights(editor: IEditor) {
  return laidHeights(editor).map(([yPlates = 0, rise = 0]) =>
    [yPlates, yPlates + rise].toSorted((a, b) => a - b),
  );
}

function flatPiers(editor: IEditor) {
  return placedImports(editor).filter((pier) => FLAT_PIER.test(catalogLabel(editor, pier.ref)));
}

it("holds raised curves and a curved ramp, whose anti-studs never land on the stud lattice, on generated flat-topped piers the curves rest on, each pier's top exactly at its curve's underside", async () => {
  const { editor, backend } = await raisedEditor([]);
  editor.chooseItem(TRACK_ITEM_ID);
  editor.raiseTrack(CURVE_PLATES);
  await layRaised(editor, backend, [-48 * STUD, 0], [-32 * STUD, 0]);
  for (let piece = 0; piece < 2; piece++) {
    editor.extendTrack("left", 0);
    await piersPlaced(editor);
  }
  const level = {
    flat: flatPiers(editor).length,
    unsupported: editor.snapshot().track?.unsupported,
  };
  editor.raiseTrack(-CURVE_PLATES);
  for (let piece = 0; piece < 2; piece++) {
    editor.extendTrack("left", 0);
    await piersPlaced(editor);
  }

  expect(level).toEqual({ flat: 2, unsupported: 0 });
  expect(laidJointHeights(editor)).toEqual([
    [CURVE_PLATES, CURVE_PLATES],
    [CURVE_PLATES, CURVE_PLATES],
    [CURVE_PLATES, CURVE_PLATES],
    [CURVE_PLATES - 1, CURVE_PLATES],
    [CURVE_PLATES - 2, CURVE_PLATES - 1],
  ]);
  expect(flatPiers(editor).length).toBeGreaterThan(level.flat);
  expect(editor.snapshot().track?.unsupported).toBe(0);
}, 180_000);

function roadwayCellsOf(catalog: IPlaceableCatalog, editor: IEditor): ReadonlySet<string> {
  const { refs, placements } = editor.dump();
  const cells = new Set<string>();
  placements.refId.forEach((ref, i) => {
    const surface = catalog.placeables()[catalog.itemRefId(refs[ref] ?? "") ?? -1]?.road;
    if (!surface || placements.rot[i] !== 0) return;
    for (let row = 0; row < surface.rows; row++) {
      for (let column = 0; column < surface.columns; column++) {
        if (surface.road[row * surface.columns + column] !== 1) continue;
        const x = (placements.x[i] ?? 0) + surface.minX + column * STUD;
        const z = (placements.z[i] ?? 0) + surface.minZ + row * STUD;
        cells.add(`${x / STUD},${z / STUD}`);
      }
    }
  });
  return cells;
}

function pierCells(catalog: IPlaceableCatalog, pier: ReturnType<typeof placedImports>[number]) {
  const box = catalog.placeables()[catalog.itemRefId(pier.ref) ?? -1]?.box;
  if (!box) return [];
  const posed = posedBox(box, pier.x, pier.z, 0, pier.rot);
  const cells: string[] = [];
  for (let x = posed.minX; x < posed.maxX; x += STUD) {
    for (let z = posed.minZ; z < posed.maxZ; z += STUD) cells.push(`${x / STUD},${z / STUD}`);
  }
  return cells;
}

it("stands a raised run's generated piers on the studs beside a road's roadway, not on the roadway, wherever another of a piece's anti-stud blocks reaches studs", async () => {
  const { editor, backend, catalog } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) =>
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER))),
  );
  const place = placer(editor, backend);
  await place(BASEPLATE, -32 * STUD, 0);
  await place(ROAD_STRAIGHT, 0, 0);
  await place(BASEPLATE, 32 * STUD, 0);
  editor.chooseItem(TRACK_ITEM_ID);
  editor.raiseTrack(CURVE_PLATES);
  await layRaised(editor, backend, [-48 * STUD, 0], [48 * STUD, 0]);
  const roadway = roadwayCellsOf(catalog, editor);
  const piers = placedImports(editor);

  expect(roadway.size).toBeGreaterThan(0);
  expect(piers).toHaveLength(editor.dump().laidTrack.length);
  expect(
    piers.filter((pier) => pierCells(catalog, pier).some((cell) => roadway.has(cell))),
  ).toEqual([]);
  expect(editor.snapshot().track?.unsupported).toBe(0);
}, 180_000);

const MY_FLAT_PIER = `0 My tiled pier
0 Name: my-tiled-pier.ldr
0 Author: A Builder
1 7 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat
1 7 0 -8 0 1 0 0 0 1 0 0 0 1 3068a.dat
`;

it("holds a raised curve on a user's own tile-topped pier exactly as on a generated one, and builds no pier under it", async () => {
  const { editor, backend } = await raisedEditor([]);
  editor.chooseItem(TRACK_ITEM_ID);
  editor.raiseTrack(CURVE_PLATES);
  await layRaised(editor, backend, [-48 * STUD, 0], [-32 * STUD, 0]);
  editor.extendTrack("left", 0);
  await piersPlaced(editor);
  const [generated] = flatPiers(editor);
  editor.undo(0);
  await editor.importModelFile({
    name: "my-tiled-pier.ldr",
    bytes: new TextEncoder().encode(MY_FLAT_PIER),
  });
  const mine = editor.snapshot().modelImport?.item ?? "";
  editor.setPlacementMode("precise");
  await chosen(editor, mine);
  const placed = placerNow(editor, backend)(mine, generated?.x ?? 0, generated?.z ?? 0);
  editor.chooseItem(TRACK_ITEM_ID);
  backend.aim(-32 * STUD, 0);
  editor.pointerMove(0, 0);
  editor.extendTrack("left", 0);
  await piersPlaced(editor);

  expect(generated).toBeDefined();
  expect(placed).toMatchObject({ refusedClicks: 0 });
  expect(flatPiers(editor)).toEqual([]);
  expect(placedImports(editor).filter((pier) => pier.ref === mine)).toHaveLength(1);
  expect(editor.dump().laidTrack).toHaveLength(2);
  expect(editor.snapshot().track?.unsupported).toBe(0);
}, 180_000);

const MY_PLATFORM_RING = `0 My platform ring
0 Name: my-platform-ring.ldr
0 Author: A Builder
1 7 -140 0 -120 1 0 0 0 1 0 0 0 1 3028.dat
1 7 -140 0 0 1 0 0 0 1 0 0 0 1 3028.dat
1 7 -140 0 120 1 0 0 0 1 0 0 0 1 3028.dat
1 7 140 0 -120 1 0 0 0 1 0 0 0 1 3028.dat
1 7 140 0 0 1 0 0 0 1 0 0 0 1 3028.dat
1 7 140 0 120 1 0 0 0 1 0 0 0 1 3028.dat
1 7 0 0 -100 0 0 1 0 1 0 -1 0 0 3034.dat
1 7 0 0 100 0 0 1 0 1 0 -1 0 0 3034.dat
`;

function pierImportLabels(editor: IEditor): ReadonlyArray<string> {
  return editor
    .snapshot()
    .catalog.filter((item) => item.label.startsWith("Track pier "))
    .map((item) => item.label);
}

it("builds and imports no flat-topped pier under a raised straight whose stud-pier sites all clutch it but have no room inside a user's own plate ring, though a flat-topped pier would fit the ring's hole: the piece stays unsupported", async () => {
  const bare = await raisedEditor([]);
  bare.editor.chooseItem(TRACK_ITEM_ID);
  bare.editor.raiseTrack(PIER_PLATES);
  await layRaised(bare.editor, bare.backend, [-16 * STUD, 0], [0, 0]);
  const [studPier] = placedImports(bare.editor);
  const { editor, backend } = await raisedEditor([]);
  await editor.importModelFile({
    name: "my-platform-ring.ldr",
    bytes: new TextEncoder().encode(MY_PLATFORM_RING),
  });
  const ring = editor.snapshot().modelImport?.item ?? "";
  editor.setPlacementMode("precise");
  await chosen(editor, ring);
  const placed = placerNow(editor, backend)(ring, studPier?.x ?? 0, studPier?.z ?? 0);
  const ringPlaced = placedImports(editor);
  editor.chooseItem(TRACK_ITEM_ID);
  editor.raiseTrack(PIER_PLATES);
  await layRaised(editor, backend, [-16 * STUD, 0], [0, 0]);
  const studPierLabel = `Track pier 2 x 4, ${PIER_PLATES} plates`;

  expect(catalogLabel(bare.editor, studPier?.ref ?? "")).toBe(studPierLabel);
  expect(bare.editor.snapshot().track?.unsupported).toBe(0);
  expect(placed).toMatchObject({ refusedClicks: 0 });
  expect(ringPlaced).toEqual([
    { ref: ring, x: studPier?.x, z: studPier?.z, yPlates: 0, rot: expect.any(Number) },
  ]);
  expect(laidHeights(editor)).toEqual([[PIER_PLATES, 0]]);
  expect(pierImportLabels(editor)).toEqual([studPierLabel]);
  expect(flatPiers(editor)).toEqual([]);
  expect(placedImports(editor).map((model) => model.ref)).toEqual([ring]);
  expect(editor.snapshot().track?.unsupported).toBe(1);
}, 180_000);

async function myTiledPierUnderSecondRampDown(
  editor: IEditor,
  backend: AimedBackend,
  endPlates: number,
) {
  editor.chooseItem(TRACK_ITEM_ID);
  editor.raiseTrack(CURVE_PLATES + 1);
  await layRaised(editor, backend, [-48 * STUD, 0], [-32 * STUD, 0]);
  editor.extendTrack("left", 0);
  await piersPlaced(editor);
  editor.setTrackRampPlates(1);
  editor.raiseTrack(-1);
  editor.extendTrack("left", 0);
  await piersPlaced(editor);
  const before = new Set(flatPiers(editor).map((pier) => `${pier.x},${pier.z}`));
  editor.raiseTrack(-1);
  editor.extendTrack("left", 0);
  await piersPlaced(editor);
  const generated = flatPiers(editor).find(
    (pier) =>
      !before.has(`${pier.x},${pier.z}`) &&
      catalogLabel(editor, pier.ref) === `Track pier 2 x 2, ${endPlates} plates, flat top`,
  );
  editor.undo(0);
  await editor.importModelFile({
    name: "my-tiled-pier.ldr",
    bytes: new TextEncoder().encode(MY_FLAT_PIER),
  });
  const mine = editor.snapshot().modelImport?.item ?? "";
  editor.setPlacementMode("precise");
  await chosen(editor, mine);
  const placed = placerNow(editor, backend)(mine, generated?.x ?? 0, generated?.z ?? 0);
  editor.chooseItem(TRACK_ITEM_ID);
  editor.extendTrack("left", 0);
  await piersPlaced(editor);
  const track = editor.snapshot().track;
  return {
    generated: generated !== undefined,
    placed,
    lastCommit: track?.lastCommit ?? null,
    lastBlock: track?.lastBlock ?? null,
    laid: laidHeights(editor),
    generatedThereAgain: flatPiers(editor).some(
      (pier) => pier.x === generated?.x && pier.z === generated.z,
    ),
    unsupported: track?.unsupported,
  };
}

it("lays a downhill curved ramp whose high end rests on a user's own tile-topped pier, seated on its flat top with no pier built there, and still refuses the ramp when that 4-plate pier stands under its 3-plate low end", async () => {
  const onHighEnd = await raisedEditor([]);
  const resting = await myTiledPierUnderSecondRampDown(onHighEnd.editor, onHighEnd.backend, 4);
  const underLowEnd = await raisedEditor([]);
  const runningInto = await myTiledPierUnderSecondRampDown(
    underLowEnd.editor,
    underLowEnd.backend,
    3,
  );

  expect(resting).toEqual({
    generated: true,
    placed: expect.objectContaining({ refusedClicks: 0 }),
    lastCommit: "laid",
    lastBlock: null,
    laid: [
      [CURVE_PLATES + 1, 0],
      [CURVE_PLATES + 1, 0],
      [CURVE_PLATES, 1],
      [CURVE_PLATES - 1, 1],
    ],
    generatedThereAgain: false,
    unsupported: 0,
  });
  expect(runningInto).toEqual({
    generated: true,
    placed: expect.objectContaining({ refusedClicks: 0 }),
    lastCommit: null,
    lastBlock: { kind: "model", label: "my-tiled-pier.ldr", unseated: false },
    laid: [
      [CURVE_PLATES + 1, 0],
      [CURVE_PLATES + 1, 0],
      [CURVE_PLATES, 1],
    ],
    generatedThereAgain: false,
    unsupported: 0,
  });
}, 300_000);

const PLASTIC_STRAIGHT = "ldraw:53401";
const PLASTIC_SLEEPER_PAIR_STUDS = [1, 2];

it("builds a raised 6-wide plastic run's piers from 1 x 2 courses, the block its sleeper-end anti-studs give, stacked from the fewest courses in the track's colour", async () => {
  const { editor, backend, catalog } = await raisedEditor([]);
  editor.chooseItem(PLASTIC_TRACK);
  editor.raiseTrack(PIER_PLATES);
  await layRaised(editor, backend, [-32 * STUD, 0], [16 * STUD, 0]);
  const piers = placedImports(editor);
  const color = trackColor(catalog, PLASTIC_STRAIGHT);

  expect(laidHeights(editor)).toEqual([
    [PIER_PLATES, 0],
    [PIER_PLATES, 0],
    [PIER_PLATES, 0],
  ]);
  expect(piers.map((pier) => catalogLabel(editor, pier.ref))).toEqual(
    piers.map(() => `Track pier 1 x 2, ${PIER_PLATES} plates`),
  );
  expect(piers.map((pier) => pierCourseShapes(catalog, pier.ref))).toEqual(
    piers.map(() =>
      [1, 1, 3].map((plates) => ({ studs: PLASTIC_SLEEPER_PAIR_STUDS, plates, color })),
    ),
  );
  expect(editor.snapshot().track?.unsupported).toBe(0);
}, 180_000);

class StudsLandLaterImporter implements IModelImporter {
  async warmCompiler(): Promise<void> {}

  private readonly gate = Promise.withResolvers<void>();

  constructor(private readonly inner: IModelImporter) {}

  release(): void {
    this.gate.resolve();
  }

  async importText(
    fileName: string,
    text: string,
    lod?: BundleLod,
    onPlaced?: PlacementListener,
  ): Promise<ImportResult> {
    const result = await this.inner.importText(fileName, text, lod);
    if (!result.bake) throw new Error(`${fileName} has no bake`);
    const { bake, report, studio: _studio, ...shape } = result;
    const { studCover: _studCover, ...placement } = bake;
    onPlaced?.({
      ...shape,
      sections: report.sections,
      fileInstanceCount: report.instanceCount,
      refusedConnectorRecords: report.refusedConnectorRecords,
      bake: placement,
    });
    await this.gate.promise;
    return result;
  }

  importStudio(): Promise<ImportResult> {
    throw new Error("piers are LDraw files");
  }

  studioSource(fileName: string): Promise<StudioSource> {
    return Promise.reject(new Error(`${fileName}: this test reads no Studio source`));
  }

  rollingDiagnostics(): Promise<RollingDiagnosticsRows> {
    return this.inner.rollingDiagnostics([], "standard");
  }

  layoutParts(fileName: string, text: string): Promise<ReadonlyArray<LayoutPart>> {
    return this.inner.layoutParts(fileName, text);
  }
}

it("waits for a generated pier's studs to be checked before laying the raised run on it, then lays the run and its piers together", async () => {
  let importer: StudsLandLaterImporter | null = null;
  const started = await startEditor([], new BundleDirectoryFetcher(), [], (bound) => {
    importer = new StudsLandLaterImporter(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
    bound.rebind(MODEL_IMPORTER).toConstantValue(importer);
  });
  const { editor, backend } = started;
  const place = placer(editor, backend);
  for (const x of [-32, 0, 32]) await place(BASEPLATE, x * STUD, 0);
  editor.chooseItem(TRACK_ITEM_ID);
  editor.raiseTrack(PIER_PLATES);
  dragTrack(editor, backend, [-16 * STUD, 0], [16 * STUD, 0]);
  await snapshotWhen(editor, (snapshot) => snapshot.studChecks === 1);
  const waiting = {
    placing: editor.snapshot().track?.placingPiers,
    laid: editor.dump().laidTrack.length,
    piers: placedImports(editor).length,
  };
  (importer as StudsLandLaterImporter | null)?.release();
  await snapshotWhen(editor, (snapshot) => snapshot.track?.placingPiers === false);

  expect(waiting).toEqual({ placing: true, laid: 0, piers: 0 });
  expect(laidHeights(editor)).toEqual([
    [PIER_PLATES, 0],
    [PIER_PLATES, 0],
  ]);
  expect(placedImports(editor)).toHaveLength(2);
  expect(editor.snapshot().track?.unsupported).toBe(0);
}, 180_000);

const ROOF_BRICK = "1 4 40 -311 10 1 0 0 0 1 0 0 0 1 3005.dat";
const BRICK_LDU = 24;

async function myTallCaboose(): Promise<Uint8Array> {
  const official = await pinnedOmrModel("10014-1.mpd");
  const lines = official.replaceAll("10014 - ", "my tall caboose - ").split("\n");
  const car = lines.findIndex((line) => line.startsWith("0 FILE my tall caboose - train car"));
  lines.splice(car + 1, 0, ROOF_BRICK);
  return new TextEncoder().encode(lines.join("\n"));
}

it("measures the tallest train from every train in the catalog, and again when a user imports a taller one, which it then names", async () => {
  const { editor } = await raisedEditor([TALLEST_TRAIN]);
  editor.chooseItem(TRACK_ITEM_ID);
  editor.raiseTrack(1);
  const tallest = () => editor.snapshot().track?.height.tallestTrain ?? null;
  await vi.waitFor(() => expect(tallest()).not.toBeNull(), { timeout: 60_000 });
  const bundled = tallest();
  const imported = await editor.importModelFile({
    name: "my-tall-caboose.mpd",
    bytes: await myTallCaboose(),
  });
  await vi.waitFor(() => expect(tallest()?.model).toBe("my-tall-caboose.mpd"), { timeout: 60_000 });

  expect(imported).toBe(true);
  expect(bundled?.model).toBe(TALLEST_TRAIN);
  expect(tallest()?.heightLdu).toBeGreaterThanOrEqual((bundled?.heightLdu ?? 0) + BRICK_LDU);
}, 180_000);

function byPlace(a: { x: number; z: number }, b: { x: number; z: number }): number {
  return a.x - b.x || a.z - b.z;
}

it("reopens a saved world with its raised run, its generated piers and a ramp's rises exactly as laid, the run still held by its piers", async () => {
  const { editor, backend } = await raisedEditor([]);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-48 * STUD, -16 * STUD], [-32 * STUD, -16 * STUD]);
  editor.raiseTrack(PIER_PLATES);
  await layRaised(editor, backend, [-32 * STUD, -16 * STUD], [16 * STUD, -16 * STUD]);
  await layRaised(editor, backend, [-16 * STUD, 16 * STUD], [16 * STUD, 16 * STUD]);
  const laid = { state: layoutState(editor), unsupported: editor.snapshot().track?.unsupported };
  const piers = placedImports(editor).toSorted(byPlace);
  const first = editor.snapshot().world?.id ?? "";
  await editor.newWorld("Second");
  const fresh = editor.dump().laidTrack.length;
  const reopened = await editor.openWorld(first);
  await vi.waitFor(() => expect(editor.snapshot().track?.unsupported).toBe(laid.unsupported), {
    timeout: 30_000,
  });

  expect(laid.state.laidTrack.some((piece) => (piece.rise ?? 0) !== 0)).toBe(true);
  expect(placedImports(editor).toSorted(byPlace)).toEqual(piers);
  expect({ fresh, reopened }).toEqual({ fresh: 0, reopened: true });
  expect({ state: layoutState(editor), unsupported: editor.snapshot().track?.unsupported }).toEqual(
    laid,
  );
}, 180_000);

async function raisedEditorOn(repository: MemoryRepository) {
  return startEditor([], new BundleDirectoryFetcher(), [], (bound) => {
    bound
      .rebind(MODEL_IMPORTER)
      .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
    bound.rebind(WORLD_REPOSITORY).toConstantValue(repository);
  });
}

it("reports a reopened world's raised run as held by its piers as soon as it opens, and once their studs are checked when they check later, without the track tool open", async () => {
  const repository = new MemoryRepository();
  const first = await raisedEditor([], repository);
  first.editor.chooseItem(TRACK_ITEM_ID);
  first.editor.raiseTrack(PIER_PLATES);
  await layRaised(first.editor, first.backend, [-16 * STUD, 0], [16 * STUD, 0]);
  first.editor.chooseItem(null);
  const laid = first.editor.snapshot().track?.unsupported;
  await vi.waitFor(() => expect(first.editor.snapshot().world?.save).toBe("saved"));
  const reopened = await raisedEditorOn(repository);
  await vi.waitFor(() => expect(reopened.editor.snapshot().studChecks).toBe(0));
  const opened = reopened.editor.snapshot().track?.unsupported;
  let importer: StudsLandLaterImporter | null = null;
  const { editor } = await startEditor([], new BundleDirectoryFetcher(), [], (bound) => {
    importer = new StudsLandLaterImporter(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
    bound.rebind(MODEL_IMPORTER).toConstantValue(importer);
    bound.rebind(WORLD_REPOSITORY).toConstantValue(repository);
  });
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBeGreaterThan(0));
  const checking = editor.snapshot().track?.unsupported;
  (importer as StudsLandLaterImporter | null)?.release();
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0));

  expect(laid).toBe(0);
  expect(opened).toBe(laid);
  expect(checking).not.toBe(laid);
  await vi.waitFor(() => expect(editor.snapshot().track?.unsupported).toBe(laid));
  expect(editor.snapshot().mode).not.toBe("track");
}, 180_000);

interface PierEditorLoads {
  readonly tables?: (inner: IConnectorTables, catalog: IPlaceableCatalog) => IConnectorTables;
  readonly importer?: (inThread: IModelImporter) => IModelImporter;
}

function pierEditor(repository: MemoryRepository, loads: PierEditorLoads = {}) {
  return startEditor([], new BundleDirectoryFetcher(), [], (bound) => {
    const loader = bound.get(PART_BUNDLE_LOADER);
    const records = { read: (partId: string) => loader.readPartConnectors("standard", partId) };
    const inThread = new InThreadModelImporter(loader, records);
    bound.rebind(MODEL_IMPORTER).toConstantValue(loads.importer?.(inThread) ?? inThread);
    bound.rebind(WORLD_REPOSITORY).toConstantValue(repository);
    const tables = bound.get(CONNECTOR_TABLES);
    const catalog = bound.get(PLACEABLE_CATALOG);
    bound.rebind(CONNECTOR_TABLES).toConstantValue(loads.tables?.(tables, catalog) ?? tables);
  });
}

function planVerdict(plans: IPlanService, planId: string) {
  return {
    unmeasured: plans.unmeasuredCount(planId),
    unsupported: plans
      .issues(planId)
      .filter((issue) => issue.rule === "unsupported")
      .map((issue) => issue.message),
    blocking: blockingIssueCount(plans, planId),
  };
}

function trackNotHeld(piece: number): string {
  return `Train Track 9V Straight #${piece} isn't held: none of its anti-studs sits on a stud, and it doesn't stand on the bare table.`;
}

it("counts a reopened plan's raised track over a user's own pier as not measured yet, never as held, while the track's support parts and then the piers' stud seats load, and once they land gives each piece its real verdict: held on the user's pier, unsupported where its generated pier was taken away", async () => {
  const repository = new MemoryRepository();
  const first = await pierEditor(repository);
  const place = placer(first.editor, first.backend);
  for (const x of [-32, 0, 32]) {
    for (const z of [-32, 0, 32]) await place(BASEPLATE, x * STUD, z * STUD);
  }
  await first.editor.importModelFile({
    name: "my-viaduct-pier.ldr",
    bytes: new TextEncoder().encode(MY_PIER),
  });
  const mine = first.editor.snapshot().modelImport?.item ?? "";
  placerNow(first.editor, first.backend)(mine, -8 * STUD, 0);
  first.editor.chooseItem(TRACK_ITEM_ID);
  first.editor.raiseTrack(PIER_PLATES);
  await layRaised(first.editor, first.backend, [-16 * STUD, 0], [16 * STUD, 0]);
  const generated = placedImports(first.editor).find((pier) => pier.ref !== mine);
  if (!generated) throw new Error("no pier was generated under the piece the user's pier misses");
  selectFromSide(first.editor, first.backend, generated.x, generated.z);
  first.editor.deleteSelection(0);
  const firstPlans = first.container.get(PLAN_SERVICE);
  const { planId } = firstPlans.drawTable({ minX: -960, minZ: -960, maxX: 960, maxZ: 960 });
  await vi.waitFor(() => expect(firstPlans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
  const saved = { inside: firstPlans.insideCount(planId), ...planVerdict(firstPlans, planId) };
  const laid = first.editor.dump().laidTrack.length;
  await vi.waitFor(() => expect(first.editor.snapshot().world?.save).toBe("saved"));
  const supportParts = Promise.withResolvers<void>();
  let studs: StudsLandLaterImporter | null = null;
  const { editor, container } = await pierEditor(repository, {
    tables: (inner, catalog) => ({
      load: async (placeable) => {
        const straight = catalog.parts().findIndex((part) => part.id === NINE_VOLT_STRAIGHT);
        if (Array.from(placeable.partTransforms.partIndex).includes(straight)) {
          await supportParts.promise;
        }
        return inner.load(placeable);
      },
      loaded: (placeable) => inner.loaded(placeable),
    }),
    importer: (inThread) => {
      studs = new StudsLandLaterImporter(inThread);
      return studs;
    },
  });
  const plans = container.get(PLAN_SERVICE);
  await vi.waitFor(() => expect(plans.plans()).toHaveLength(1));
  const reopened = plans.plans()[0]?.id ?? "";
  await vi.waitFor(() => expect(plans.insideCount(reopened)).toBe(saved.inside));
  await vi.waitFor(() => expect(plans.unmeasuredCount(reopened)).toBe(laid));
  const partsLoading = {
    ...planVerdict(plans, reopened),
    track: editor.snapshot().track?.unsupported,
  };
  supportParts.resolve();
  await vi.waitFor(() => expect(container.get(TRACK_WORLD).support()).not.toBeNull());
  const seatsLoading = {
    studChecks: editor.snapshot().studChecks,
    ...planVerdict(plans, reopened),
    track: editor.snapshot().track?.unsupported,
  };
  (studs as StudsLandLaterImporter | null)?.release();
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0));
  await vi.waitFor(() => expect(editor.snapshot().track?.unsupported).toBe(1));
  const landed = planVerdict(plans, reopened);

  expect(laid).toBe(2);
  expect(saved).toMatchObject({ unmeasured: 0, unsupported: [trackNotHeld(2)] });
  const loading = { unmeasured: laid, unsupported: [], blocking: saved.blocking - 1, track: null };
  expect(partsLoading).toEqual(loading);
  expect(seatsLoading).toEqual({ studChecks: 1, ...loading });
  expect(buildableAsPlanned(plans, reopened)).toBe(false);
  expect(landed).toEqual({
    unmeasured: 0,
    unsupported: saved.unsupported,
    blocking: saved.blocking,
  });
}, 180_000);

const MY_STREET = userRoadFile("my-street.ldr", ["1 72 0 0 0 1 0 0 0 1 0 0 0 1 69958.dat"]);
const ROW_X = -1280;

function editorOnRepository(
  repository: MemoryRepository,
  importer: (inThread: IModelImporter) => IModelImporter,
) {
  return startEditor([PLAIN_MODULE_MODEL], new BundleDirectoryFetcher(), [], (bound) => {
    const loader = bound.get(PART_BUNDLE_LOADER);
    const records = { read: (partId: string) => loader.readPartConnectors("standard", partId) };
    bound
      .rebind(MODEL_IMPORTER)
      .toConstantValue(importer(new InThreadModelImporter(loader, records)));
    bound.rebind(WORLD_REPOSITORY).toConstantValue(repository);
  });
}

async function openedWithStudsChecked(repository: MemoryRepository, landing: "early" | "late") {
  let held: StudsLandLaterImporter | null = null;
  const started = await editorOnRepository(repository, (inThread) => {
    held = new StudsLandLaterImporter(inThread);
    if (landing === "early") held.release();
    return held;
  });
  const { editor, backend, container } = started;
  const checking = editor.snapshot().studChecks;
  (held as StudsLandLaterImporter | null)?.release();
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const plans = container.get(PLAN_SERVICE);
  const planId = plans.createPlan({
    name: "Room",
    roomWidthMm: 4000,
    roomDepthMm: 4000,
    originChunkX: -2,
    originChunkZ: -2,
  });
  await vi.waitFor(() => expect(plans.unmeasuredCount(planId)).toBe(0), { timeout: 60_000 });
  await vi.waitFor(
    () => {
      const { farTier, meshes } = editor.snapshot();
      expect({ farTier, settled: meshesSettled(meshes) }).toEqual({
        farTier: "ready",
        settled: true,
      });
    },
    { timeout: 60_000 },
  );
  const issues = plans.issues(planId).map((issue) => issue.message);
  const chunks = [...backend.chunks].toSorted(([a], [b]) => a - b);
  expect(selectAt(editor, backend, 320, 500)?.item).toBe(PLAIN_MODULE);
  editor.deleteSelection(0);
  return {
    checking,
    opened: {
      dump: editor.dump(),
      chunks,
      issues,
      refusal: editor.snapshot().selectionRefusal,
    },
  };
}

it("opens a world that places a user's own file the same whether its studs are checked before or after it opens", async () => {
  const repository = new MemoryRepository();
  const saving = await editorOnRepository(repository, (inThread) => inThread);
  const street = await importUserFile(saving.editor, "my-street.ldr", MY_STREET);
  await loadCatalogItem(saving.catalog, PLAIN_MODULE);
  const place = placer(saving.editor, saving.backend);
  await place(street, ROW_X, 200);
  await place(RECESSED_ROAD_PLATE, ROW_X, 600);
  await place(street, ROW_X, 1000);
  await place(PLAIN_MODULE, 320, 320);
  await place(street, 160, 160);
  await place(RECESSED_ROAD_PLATE, 480, 160);
  saving.editor.chooseItem(null);
  const placed = posesOf(saving.editor);
  await vi.waitFor(() => expect(saving.editor.snapshot().world?.save).toBe("saved"));

  const early = await openedWithStudsChecked(repository, "early");
  const late = await openedWithStudsChecked(repository, "late");

  expect(placed.filter((pose) => !pose.endsWith(" y0"))).toHaveLength(2);
  expect({ early: early.checking, late: late.checking }).toEqual({ early: 0, late: 1 });
  expect(late.opened.issues.length).toBeGreaterThan(2);
  expect(early.opened.refusal).toContain("my-street.ldr rests on it");
  expect(late.opened).toEqual(early.opened);
}, 240_000);

function previewHeightAt(editor: IEditor): readonly [number, number] | null {
  const label = editor.snapshot().labels.find((shown) => shown.id === "height:preview");
  return label ? [label.x, label.z] : null;
}

function eastmostEnd(editor: IEditor): readonly [number, number] {
  const ends = editor.dump().trackEnds;
  const east = ends.reduce((a, b) => (b.xLdu > a.xLdu ? b : a), ends[0] ?? { xLdu: 0, zLdu: 0 });
  return [east.xLdu, east.zLdu];
}

it("shows a raised preview's ghost and height where the previewed run ends, on every move of a growing drag and for the extension chosen next", async () => {
  const { editor, backend } = await startEditor([]);
  editor.chooseItem(TRACK_ITEM_ID);
  editor.raiseTrack(PIER_PLATES);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  const shownWhileDragging = [16, 32, 48].map((studs) => {
    backend.aim(studs * STUD, 0);
    editor.dragMove(0, 0);
    return { height: previewHeightAt(editor), ghostPieces: backend.ghostInstances };
  });
  editor.dragEnd(0, 0, 0);
  await piersPlaced(editor);
  const draggedPieces = editor.dump().laidTrack.length;
  const dragged = eastmostEnd(editor);
  backend.aim(...dragged);
  editor.pointerMove(0, 0);
  const offered = editor.snapshot().track?.extend?.choices ?? [];
  editor.selectTrackChoice(offered.findIndex((choice) => choice.kind === "straight"));
  const shownForExtension = {
    height: previewHeightAt(editor),
    ghostPieces: backend.ghostInstances,
  };
  editor.extendTrack(null, 0);
  await piersPlaced(editor);

  expect(shownWhileDragging.map((shown) => shown.ghostPieces)).toEqual([1, 2, draggedPieces]);
  expect(new Set(shownWhileDragging.map((shown) => String(shown.height))).size).toBe(3);
  expect(shownWhileDragging.at(-1)?.height).toEqual(dragged);
  expect(shownForExtension).toEqual({
    height: eastmostEnd(editor),
    ghostPieces: editor.dump().laidTrack.length - draggedPieces,
  });
}, 120_000);

const STEEP_RAMP_PLATES = 2;

function laidHeightTexts(editor: IEditor): ReadonlySet<string> {
  return new Set(
    editor
      .snapshot()
      .labels.filter((label) => label.kind === "height" && label.id !== "height:preview")
      .map((label) => label.text),
  );
}

async function drawnWithHeightSet(late: boolean) {
  const { editor, backend } = await startEditor([]);
  const shown = () => ({
    height: editor.snapshot().track?.height,
    preview: previewHeightAt(editor),
    ghostPieces: backend.ghostInstances,
  });
  const dragFromEnd = async (
    from: readonly [number, number],
    to: readonly [number, number],
    change: () => void,
  ) => {
    if (!late) change();
    backend.aim(...from);
    editor.pointerMove(0, 0);
    editor.dragStart(0, 0);
    backend.aim(...to);
    editor.dragMove(0, 0);
    if (late) change();
    const dragging = shown();
    editor.dragEnd(0, 0, 0);
    await piersPlaced(editor);
    return dragging;
  };
  const hoverAt = (at: readonly [number, number], change: () => void) => {
    if (!late) change();
    backend.aim(...at);
    editor.pointerMove(0, 0);
    if (late) change();
    return { ...shown(), hover: editor.snapshot().hover };
  };
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-48 * STUD, 0], [-16 * STUD, 0]);
  editor.setTrackRampPlates(STEEP_RAMP_PLATES);
  const raisedMidDrag = await dragFromEnd([-16 * STUD, 0], [32 * STUD, 0], () =>
    editor.raiseTrack(PIER_PLATES),
  );
  const rampedMidDrag = await dragFromEnd([-48 * STUD, 0], [-96 * STUD, 0], () =>
    editor.setTrackRampPlates(1),
  );
  editor.dropTrackEnd();
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`);
  const held = hoverAt([0, 48 * STUD], () => editor.raiseTrack(1));
  editor.click(0, 0, 0);
  await piersPlaced(editor);
  editor.chooseItem(TRACK_ITEM_ID);
  const readout = hoverAt([0, -48 * STUD], () => editor.setTrackRampPlates(STEEP_RAMP_PLATES));
  const laid = laidHeights(editor);
  const heldLabels = laidHeightTexts(editor);
  editor.undo(0);
  const undoneLabels = laidHeightTexts(editor);
  return { raisedMidDrag, rampedMidDrag, held, readout, laid, heldLabels, undoneLabels };
}

it("draws drags in flight, a held piece and the height readout at a drawing height or ramp rate changed under them, as if it had been set first", async () => {
  const early = await drawnWithHeightSet(false);
  const late = await drawnWithHeightSet(true);

  expect(early.held.hover?.yPlates).toBe(PIER_PLATES + 1);
  expect(early.readout.height?.rampPlates).toBe(STEEP_RAMP_PLATES);
  expect([...early.heldLabels].some((text) => text.startsWith(`${PIER_PLATES + 1} plates`))).toBe(
    true,
  );
  expect([...early.undoneLabels].some((text) => text.startsWith(`${PIER_PLATES + 1} plates`))).toBe(
    false,
  );
  expect(early.laid.some(([yPlates = 0, rise = 0]) => yPlates > 0 && rise > 0)).toBe(true);
  expect(late).toEqual(early);
}, 180_000);

const TUNNEL_WALL_SIDE_LDU = 140;
const SECOND_RUN_Z = 40 * STUD;

function tunnelFile(name: string, wallBricks: number): Uint8Array {
  const wall = (side: number) =>
    Array.from(
      { length: wallBricks },
      (_, k) => `1 7 ${side} ${-BRICK_LDU * (k + 1)} 0 0 0 1 0 1 0 -1 0 0 2456.dat`,
    );
  const roofY = -BRICK_LDU * wallBricks - PLATE_LDU;
  return userRoadFile(name, [
    ...wall(-TUNNEL_WALL_SIDE_LDU),
    ...wall(TUNNEL_WALL_SIDE_LDU),
    `1 72 0 ${roofY} 0 1 0 0 0 1 0 0 0 1 3027.dat`,
  ]);
}

async function heldAlongTrack(
  editor: IEditor,
  backend: AimedBackend,
  frame: () => Promise<void>,
  item: string,
  x: number,
  z = 0,
) {
  await chosen(editor, item);
  if (editor.snapshot().ghostRot % 2 === 0) editor.rotate(0, 1);
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  await settledHover(editor, frame);
  return editor.snapshot().hover?.refusal ?? null;
}

it("refuses a train set where its body meets a model over the track and a model held through a standing train, naming the other, while a tunnel tall enough takes the train", async () => {
  const { editor, backend, frame, catalog } = await startImportingEditor(undefined, [
    LOCOMOTIVE.slice(4),
  ]);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-64 * STUD, 0], [64 * STUD, 0]);
  dragTrack(editor, backend, [-64 * STUD, SECOND_RUN_Z], [64 * STUD, SECOND_RUN_Z]);
  editor.chooseItem(null);
  await loadCatalogItem(catalog, LOCOMOTIVE);
  const low = await importUserFile(editor, "my-low-tunnel.ldr", tunnelFile("my-low-tunnel.ldr", 3));
  const tall = await importUserFile(editor, "my-tunnel.ldr", tunnelFile("my-tunnel.ldr", 12));
  const place = settledPlacer(editor, backend);

  const standing = await place(LOCOMOTIVE, 0, 0);
  const lowOverTrain = await heldAlongTrack(editor, backend, frame, low, 0);
  const tallOverTrain = await heldAlongTrack(editor, backend, frame, tall, 0);
  editor.click(0, 0, 0);
  const tunnelsAfterTall = editor.snapshot().placements;
  await heldAlongTrack(editor, backend, frame, low, 0, SECOND_RUN_Z);
  editor.click(0, 0, 0);
  const underLowTunnel = await place(LOCOMOTIVE, 0, SECOND_RUN_Z);

  expect({
    standing,
    lowOverTrain,
    tallOverTrain,
    tunnelsAfterTall,
    underLowTunnel,
    trains: editor.snapshot().trains.length,
  }).toEqual({
    standing: { placements: 0, refusedClicks: 0, reason: null },
    lowOverTrain: `my-low-tunnel.ldr would cut through ${LOCOMOTIVE_NAME} standing there.`,
    tallOverTrain: null,
    tunnelsAfterTall: 1,
    underLowTunnel: {
      placements: 2,
      refusedClicks: 1,
      reason: `${LOCOMOTIVE_LABEL} would run into my-low-tunnel.ldr`,
    },
    trains: 1,
  });
}, 180_000);

const PLATFORM_CENTRE_LDU = 100;
const UNDER_THE_OVERHANG_BRICKS = 4;

function platformFile(name: string, bricks: number): Uint8Array {
  return userRoadFile(
    name,
    Array.from(
      { length: bricks },
      (_, k) => `1 7 0 ${-BRICK_LDU * (k + 1)} 0 0 0 1 0 1 0 -1 0 0 2456.dat`,
    ),
  );
}

it("takes a station platform beside the track under a train body's overhang, setting the train by it and the platform by the standing train, while a platform reaching the body is refused", async () => {
  const { editor, backend, frame, catalog } = await startImportingEditor(undefined, [
    LOCOMOTIVE.slice(4),
  ]);
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-64 * STUD, 0], [64 * STUD, 0]);
  dragTrack(editor, backend, [-64 * STUD, SECOND_RUN_Z], [64 * STUD, SECOND_RUN_Z]);
  editor.chooseItem(null);
  await loadCatalogItem(catalog, LOCOMOTIVE);
  const low = await importUserFile(
    editor,
    "my-platform.ldr",
    platformFile("my-platform.ldr", UNDER_THE_OVERHANG_BRICKS),
  );
  const high = await importUserFile(
    editor,
    "my-high-platform.ldr",
    platformFile("my-high-platform.ldr", UNDER_THE_OVERHANG_BRICKS + 1),
  );
  const place = settledPlacer(editor, backend);

  await heldAlongTrack(editor, backend, frame, low, 0, SECOND_RUN_Z + PLATFORM_CENTRE_LDU);
  editor.click(0, 0, 0);
  const byPlatform = await place(LOCOMOTIVE, 0, SECOND_RUN_Z);
  await place(LOCOMOTIVE, 0, 0);
  const lowByTrain = await heldAlongTrack(editor, backend, frame, low, 0, PLATFORM_CENTRE_LDU);
  const highByTrain = await heldAlongTrack(editor, backend, frame, high, 0, -PLATFORM_CENTRE_LDU);

  expect({ byPlatform, lowByTrain, highByTrain, trains: editor.snapshot().trains.length }).toEqual({
    byPlatform: { placements: 1, refusedClicks: 0, reason: null },
    lowByTrain: null,
    highByTrain: `my-high-platform.ldr would cut through ${LOCOMOTIVE_NAME} standing there.`,
    trains: 2,
  });
}, 180_000);

const TUNNEL_ALONG_LDU = 500;
const THROUGH_TUNNEL_TICKS = 240;

it("stops a running train before a user's own tunnel too low for it, naming the tunnel, and runs a train on through one tall enough", async () => {
  const sim = new InThreadSim();
  const { editor, backend, frame, container, catalog } = await startEditor(
    [LOCOMOTIVE.slice(4)],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
      bound.rebind(SIM_CLIENT).toConstantValue(sim);
    },
  );
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-64 * STUD, 0], [64 * STUD, 0]);
  dragTrack(editor, backend, [-64 * STUD, SECOND_RUN_Z], [64 * STUD, SECOND_RUN_Z]);
  editor.chooseItem(null);
  await loadCatalogItem(catalog, LOCOMOTIVE);
  const low = await importUserFile(editor, "my-low-tunnel.ldr", tunnelFile("my-low-tunnel.ldr", 3));
  const tall = await importUserFile(editor, "my-tunnel.ldr", tunnelFile("my-tunnel.ldr", 12));
  for (const [item, z] of [
    [low, 0],
    [tall, SECOND_RUN_Z],
  ] as const) {
    for (const x of [-TUNNEL_ALONG_LDU, TUNNEL_ALONG_LDU]) {
      await heldAlongTrack(editor, backend, frame, item, x, z);
      editor.click(0, 0, 0);
    }
  }
  const place = settledPlacer(editor, backend);
  await place(LOCOMOTIVE, 0, 0);
  await place(LOCOMOTIVE, 0, SECOND_RUN_Z);
  editor.chooseItem(null);
  const play = container.get(TRAIN_PLAY);

  await play.start();
  play.drive(TRAIN_SPEED_LDU_PER_S);
  play.chooseDriven(1);
  play.drive(TRAIN_SPEED_LDU_PER_S);
  sim.advance(THROUGH_TUNNEL_TICKS);
  play.chooseDriven(0);
  const { notice, trains, status } = play.snapshot();
  play.stop();
  const [underLow, throughTall] = trains;

  expect({ status, placements: editor.snapshot().placements, notice }).toEqual({
    status: "running",
    placements: 4,
    notice: `${LOCOMOTIVE_NAME} stopped at my-low-tunnel.ldr`,
  });
  expect(underLow).toMatchObject({ blockedBy: "my-low-tunnel.ldr", speedLduPerS: 0 });
  expect(Math.abs(underLow?.xLdu ?? 0)).toBeGreaterThan(0);
  expect(Math.abs(underLow?.xLdu ?? 0) + (underLow?.lengthLdu ?? 0) / 2).toBeLessThan(
    TUNNEL_ALONG_LDU,
  );
  expect(throughTall).toMatchObject({ blockedBy: null, derailSpeedLduPerS: 0 });
  expect(Math.abs(throughTall?.xLdu ?? 0)).toBeGreaterThan(TUNNEL_ALONG_LDU);
}, 240_000);

const CANTILEVER_COLUMN_BRICKS = 3;
const CANTILEVER_ARM_PLATES = 13;
const CANTILEVER_ARM_STEP_LDU = 240;
const CANTILEVER_COLUMN_FROM_TRACK_LDU =
  CANTILEVER_ARM_PLATES * CANTILEVER_ARM_STEP_LDU - CANTILEVER_ARM_STEP_LDU / 2;

function cantileverFile(name: string): Uint8Array {
  const column = Array.from(
    { length: CANTILEVER_COLUMN_BRICKS },
    (_, k) => `1 7 0 ${-BRICK_LDU * (k + 1)} 0 0 0 1 0 1 0 -1 0 0 2456.dat`,
  );
  const armY = -BRICK_LDU * CANTILEVER_COLUMN_BRICKS - PLATE_LDU;
  const arm = Array.from(
    { length: CANTILEVER_ARM_PLATES },
    (_, k) =>
      `1 72 ${CANTILEVER_ARM_STEP_LDU / 2 + CANTILEVER_ARM_STEP_LDU * k} ${armY} 0 1 0 0 0 1 0 0 0 1 3027.dat`,
  );
  return userRoadFile(name, [...column, ...arm]);
}

it("stops a running train under a user's own long model reaching over the track from far beside it, naming it", async () => {
  const sim = new InThreadSim();
  const { editor, backend, frame, container, catalog } = await startEditor(
    [LOCOMOTIVE.slice(4)],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
      bound.rebind(SIM_CLIENT).toConstantValue(sim);
    },
  );
  editor.chooseItem(TRACK_ITEM_ID);
  dragTrack(editor, backend, [-64 * STUD, 0], [64 * STUD, 0]);
  editor.chooseItem(null);
  await loadCatalogItem(catalog, LOCOMOTIVE);
  const cantilever = await importUserFile(
    editor,
    "my-cantilever.ldr",
    cantileverFile("my-cantilever.ldr"),
  );
  for (const x of [-TUNNEL_ALONG_LDU, TUNNEL_ALONG_LDU]) {
    await heldAlongTrack(editor, backend, frame, cantilever, x, CANTILEVER_COLUMN_FROM_TRACK_LDU);
    editor.click(0, 0, 0);
  }
  await settledPlacer(editor, backend)(LOCOMOTIVE, 0, 0);
  editor.chooseItem(null);
  const play = container.get(TRAIN_PLAY);

  await play.start();
  play.drive(TRAIN_SPEED_LDU_PER_S);
  sim.advance(THROUGH_TUNNEL_TICKS);
  play.chooseDriven(0);
  const { notice, trains, status } = play.snapshot();
  play.stop();
  const [train] = trains;

  expect({ status, placements: editor.snapshot().placements, notice }).toEqual({
    status: "running",
    placements: 2,
    notice: `${LOCOMOTIVE_NAME} stopped at my-cantilever.ldr`,
  });
  expect(train).toMatchObject({ blockedBy: "my-cantilever.ldr", speedLduPerS: 0 });
  expect(Math.abs(train?.xLdu ?? 0) + (train?.lengthLdu ?? 0) / 2).toBeLessThan(TUNNEL_ALONG_LDU);
}, 240_000);

const LOOP_HALF_LDU = 72 * STUD;
const LEVEL_HALF_LDU = 40 * STUD;
const WHOLE_TRAIN_LEVEL_LDU = 15 * STUD;
const LOOP_RADIUS_LDU = 800;
const RAMP_CLIMB_PLATES = 4;
const RAMP_PLATES_A_PIECE = 2;
const ARC_POINTS = 24;
const LAP_SAMPLE_TICKS = 30;
const LAP_TICKS = 4800;

function strokeTrack(
  editor: IEditor,
  backend: AimedBackend,
  points: ReadonlyArray<readonly [number, number]>,
): void {
  const [first, ...rest] = points;
  if (!first) return;
  backend.aim(...first);
  editor.pointerMove(0, 0);
  expect(editor.dragStart(0, 0)).toBe(true);
  for (const point of rest) {
    backend.aim(...point);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
}

function arcPoints(
  centreX: number,
  from: number,
  to: number,
): ReadonlyArray<readonly [number, number]> {
  return Array.from({ length: ARC_POINTS + 1 }, (_, k) => {
    const angle = from + ((to - from) * k) / ARC_POINTS;
    return [
      Math.round(centreX + LOOP_RADIUS_LDU * Math.cos(angle)),
      Math.round(LOOP_RADIUS_LDU * Math.sin(angle)),
    ] as const;
  });
}

function strokeLine(fromX: number, toX: number, z: number) {
  return Array.from({ length: ARC_POINTS + 1 }, (_, k): readonly [number, number] => [
    Math.round(fromX + ((toX - fromX) * k) / ARC_POINTS),
    z,
  ]);
}

function strokeHalfTurn(centreX: number, from: number) {
  return Array.from({ length: ARC_POINTS + 1 }, (_, k): readonly [number, number] => {
    const angle = from + (Math.PI * k) / ARC_POINTS;
    return [
      Math.round(centreX + LOOP_RADIUS_LDU * Math.cos(angle)),
      Math.round(LOOP_RADIUS_LDU * Math.sin(angle)),
    ];
  });
}

function ovalStrokeAround(halfStraightLdu: number): ReadonlyArray<readonly [number, number]> {
  return [
    ...strokeLine(-halfStraightLdu, halfStraightLdu, -LOOP_RADIUS_LDU),
    ...strokeHalfTurn(halfStraightLdu, -Math.PI / 2).slice(1),
    ...strokeLine(halfStraightLdu, -halfStraightLdu, LOOP_RADIUS_LDU).slice(1),
    ...strokeHalfTurn(-halfStraightLdu, Math.PI / 2).slice(1),
  ];
}

it("closes an oval drawn in one stroke around a builder's own cottage, every end joined and the cottage untouched", async () => {
  const { editor, backend } = await startImportingEditor();
  await editor.importModelFile({
    name: "my-cottage.ldr",
    bytes: new TextEncoder().encode(MY_COTTAGE),
  });
  const cottage = editor.snapshot().modelImport?.item ?? "";
  await placer(editor, backend)(cottage, 0, 0);
  const placed = editor.dump().placements.refId.length;
  editor.chooseItem(TRACK_ITEM_ID);
  strokeTrack(editor, backend, ovalStrokeAround(32 * STUD));

  expect(editor.snapshot().track?.lastCommit).toBe("joined");
  expect(editor.dump().trackEnds).toEqual([]);
  expect(editor.dump().laidTrack.length).toBeGreaterThan(16);
  expect(editor.dump().placements.refId).toHaveLength(placed);
}, 180_000);

async function rampedLoop(sim: InThreadSim) {
  const started = await startEditor(
    [LOCOMOTIVE.slice(4)],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
      bound.rebind(SIM_CLIENT).toConstantValue(sim);
    },
  );
  const { editor, backend } = started;
  const place = placer(editor, backend);
  for (const x of [-96, -64, -32, 0, 32, 64, 96]) {
    for (const z of [-32, 0, 32]) await place(BASEPLATE, x * STUD, z * STUD);
  }
  editor.chooseItem(TRACK_ITEM_ID);
  editor.setTrackRampPlates(RAMP_PLATES_A_PIECE);
  dragTrack(editor, backend, [-LOOP_HALF_LDU, LOOP_RADIUS_LDU], [LOOP_HALF_LDU, LOOP_RADIUS_LDU]);
  strokeTrack(editor, backend, arcPoints(LOOP_HALF_LDU, Math.PI / 2, -Math.PI / 2));
  editor.raiseTrack(RAMP_CLIMB_PLATES);
  await layRaised(
    editor,
    backend,
    [LOOP_HALF_LDU, -LOOP_RADIUS_LDU],
    [-LEVEL_HALF_LDU, -LOOP_RADIUS_LDU],
  );
  editor.raiseTrack(-RAMP_CLIMB_PLATES);
  await layRaised(
    editor,
    backend,
    [-LEVEL_HALF_LDU, -LOOP_RADIUS_LDU],
    [-LOOP_HALF_LDU, -LOOP_RADIUS_LDU],
  );
  strokeTrack(editor, backend, arcPoints(-LOOP_HALF_LDU, -Math.PI / 2, -(3 * Math.PI) / 2));
  await piersPlaced(editor);
  editor.chooseItem(null);
  return started;
}

const RAISED_LDU = RAMP_CLIMB_PLATES * PLATE_LDU;
const RAMP_MIDDLE_LDU = LOOP_HALF_LDU - 8 * STUD;
const SWITCH_X_LDU = 30 * STUD;

function bodiesOnSide(backend: HeadlessBackend, side: number): ReadonlyArray<number> {
  return [...backend.vehicles]
    .filter(([, pose]) => Math.sign(pose[2] ?? 0) === side)
    .map(([id]) => id);
}

function drawnHeights(backend: HeadlessBackend): ReadonlyMap<number, number> {
  return new Map([...backend.vehicles].map(([id, pose]) => [id, pose[1] ?? 0]));
}

function everyAnimationFrame(): () => void {
  const waiting: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    waiting.push(callback);
    return waiting.length;
  });
  return () => {
    for (const callback of waiting.splice(0)) callback(performance.now());
  };
}

it("runs a train whole laps of a loop that ramps up over generated piers and back down, drawn on the ramps' rails, never stopping at a pier", async () => {
  const sim = new InThreadSim();
  const { editor, backend, container, catalog } = await rampedLoop(sim);
  const track = editor.snapshot().track;
  const piers = placedImports(editor).length;
  await loadCatalogItem(catalog, LOCOMOTIVE);
  await settledPlacer(editor, backend)(LOCOMOTIVE, 0, LOOP_RADIUS_LDU);
  editor.chooseItem(null);
  const play = container.get(TRAIN_PLAY);
  const frame = everyAnimationFrame();
  await play.start();
  frame();
  const onGround = drawnHeights(backend);
  let running: ReadonlyArray<number> = [];
  play.drive(TRAIN_SPEED_LDU_PER_S);
  const stops = new Set<string>();
  let raised: ReadonlyMap<number, number> | null = null;
  let farSide = false;
  let lapped = false;
  for (let tick = 0; tick < LAP_TICKS && !lapped; tick += LAP_SAMPLE_TICKS) {
    sim.advance(LAP_SAMPLE_TICKS);
    play.chooseDriven(0);
    const view = play.snapshot().trains[0];
    if (view?.blockedBy) stops.add(view.blockedBy);
    const x = view?.xLdu ?? 0;
    const z = view?.zLdu ?? 0;
    if (z < 0 && Math.abs(x) < WHOLE_TRAIN_LEVEL_LDU && !raised) {
      frame();
      raised = drawnHeights(backend);
      running = bodiesOnSide(backend, -1);
      farSide = true;
    }
    lapped = farSide && z > 0 && x > 0 && x < LOOP_HALF_LDU;
  }
  play.stop();
  const lifted = running.map(
    (id) => (raised?.get(id) ?? Number.NaN) - (onGround.get(id) ?? Number.NaN),
  );

  expect({ openEnds: track?.openEnds, unsupported: track?.unsupported }).toEqual({
    openEnds: 0,
    unsupported: 0,
  });
  expect(piers).toBeGreaterThan(0);
  expect([...stops]).toEqual([]);
  expect(lapped).toBe(true);
  expect(lifted.length).toBeGreaterThan(0);
  for (const rise of lifted) expect(rise).toBeCloseTo(RAISED_LDU, 9);
}, 300_000);

it("stands each switch lever at its own rail top: a switch dropped into the raised stretch of a ramped loop is the climb above one dropped into its ground straight", async () => {
  const sim = new InThreadSim();
  const { editor, backend, container, catalog } = await rampedLoop(sim);
  const laid = editor.snapshot().track?.pieces ?? 0;
  const onGround = holdAndClick(editor, backend, RIGHT_SWITCH, [SWITCH_X_LDU, LOOP_RADIUS_LDU]);
  editor.raiseTrack(RAMP_CLIMB_PLATES);
  const onRaised = holdAndClick(editor, backend, RIGHT_SWITCH, [0, -LOOP_RADIUS_LDU]);
  editor.raiseTrack(-RAMP_CLIMB_PLATES);
  editor.chooseItem(null);
  await loadCatalogItem(catalog, LOCOMOTIVE);
  await settledPlacer(editor, backend)(LOCOMOTIVE, -SWITCH_X_LDU, LOOP_RADIUS_LDU);
  editor.chooseItem(null);
  const play = container.get(TRAIN_PLAY);
  const frame = everyAnimationFrame();
  await play.start();
  frame();
  const { switches } = play.snapshot();
  play.stop();
  const ground = switches.find((view) => view.z > 0);
  const raised = switches.find((view) => view.z < 0);

  expect({ onGround, onRaised }).toEqual({
    onGround: { refusedClicks: 0, reason: null, pieces: laid - 1 },
    onRaised: { refusedClicks: 0, reason: null, pieces: laid - 2 },
  });
  expect({ switches: switches.length, rise: (raised?.y ?? 0) - (ground?.y ?? 0) }).toEqual({
    switches: 2,
    rise: RAISED_LDU,
  });
}, 300_000);

it("sets a train on raised track and on a ramp where it fits, drawn on their rails", async () => {
  const sim = new InThreadSim();
  const { editor, backend, catalog } = await rampedLoop(sim);
  await loadCatalogItem(catalog, LOCOMOTIVE);
  const place = settledPlacer(editor, backend);
  await place(LOCOMOTIVE, 0, LOOP_RADIUS_LDU);
  const placed = editor.snapshot().placements;
  const onRaised = await place(LOCOMOTIVE, 0, -LOOP_RADIUS_LDU);
  const groundTrain = bodiesOnSide(backend, 1);
  const raisedTrain = bodiesOnSide(backend, -1);
  const heights = drawnHeights(backend);
  const sortedHeights = (ids: ReadonlyArray<number>) =>
    ids.map((id) => heights.get(id) ?? Number.NaN).toSorted((a, b) => a - b);
  const lifted = sortedHeights(raisedTrain).map(
    (y, k) => y - (sortedHeights(groundTrain)[k] ?? Number.NaN),
  );
  const bothStanding = trainsOf(editor);
  editor.undo(0);
  const onRamp = await place(LOCOMOTIVE, RAMP_MIDDLE_LDU, -LOOP_RADIUS_LDU);

  expect(onRaised).toEqual({ placements: placed, refusedClicks: 0, reason: null });
  expect(onRamp).toEqual({ placements: placed, refusedClicks: 0, reason: null });
  expect(bothStanding).toEqual([
    [LOCOMOTIVE, true],
    [LOCOMOTIVE, true],
  ]);
  expect(trainsOf(editor)).toEqual([
    [LOCOMOTIVE, true],
    [LOCOMOTIVE, true],
  ]);
  expect(raisedTrain).toHaveLength(groundTrain.length);
  expect(lifted.length).toBeGreaterThan(0);
  for (const rise of lifted) expect(rise).toBeCloseTo(RAISED_LDU, 9);
}, 300_000);

const crossingFacts = decodedOrThrow(
  decode(LevelCrossingFacts, crossingJson),
  "level-crossing.json",
);
const SESSION_EDITS = 40;
const FREE_SPOTS: ReadonlyArray<PlanPoint> = [
  [-1280, 0],
  [1920, 0],
  [3200, 0],
  [3200, 640],
  [-1280, 1600],
  [1280, 1600],
  [-3200, 3200],
  [3200, 3200],
  [0, 4800],
  [1920, 4800],
  [-1920, 4800],
  [4480, 1600],
];

function seededSession(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function rankedRoads(editor: IEditor, catalog: IPlaceableCatalog): RoadPlacement[] {
  return editor.dump().roadPlacements.map((placed) => {
    const refId = catalog.itemRefId(placed.item);
    const surface = refId === null ? null : catalog.placeables()[refId]?.road;
    if (!surface) throw new Error(`${placed.item} has no road surface`);
    return {
      id: placed.id,
      x: placed.x,
      z: placed.z,
      yLdu: placed.yPlates * PLATE_LDU,
      rot: placed.rot,
      surface,
    };
  });
}

function crossingRampParts(catalog: IPlaceableCatalog): ReadonlyArray<RampPart> {
  return crossingFacts.ramps.map((ramp) => {
    const outline = catalog.parts().find((part) => part.id === ramp.part)?.outline;
    if (!outline) throw new Error(`ramp ${ramp.part} has no outline`);
    return { facts: ramp, outline };
  });
}

interface DumpedModel {
  readonly x: number;
  readonly z: number;
  readonly yLdu: number;
  readonly rot: number;
  readonly boxes: Float32Array;
}

function topOver({ x, z, yLdu, rot, boxes }: DumpedModel, atX: number, atZ: number): number {
  if (!isRot90(rot)) throw new Error(`rotation ${rot} is not a quarter turn`);
  const cos = rot90Cos(rot);
  const sin = rot90Sin(rot);
  let top = Number.NEGATIVE_INFINITY;
  for (let b = 0; b < boxes.length; b += BOX_FLOATS) {
    const loX = boxes[b] ?? 0;
    const loZ = boxes[b + 2] ?? 0;
    const hiX = boxes[b + 3] ?? 0;
    const hiZ = boxes[b + 5] ?? 0;
    const ax = x + cos * loX + sin * loZ;
    const az = z - sin * loX + cos * loZ;
    const bx = x + cos * hiX + sin * hiZ;
    const bz = z - sin * hiX + cos * hiZ;
    const over =
      atX >= Math.min(ax, bx) &&
      atX <= Math.max(ax, bx) &&
      atZ >= Math.min(az, bz) &&
      atZ <= Math.max(az, bz);
    if (over) top = Math.max(top, yLdu + (boxes[b + 4] ?? 0));
  }
  return top;
}

function cellCentre(cell: number): number {
  return cell * STUD + STUD / 2;
}

class DumpedSurroundings implements RoadSurroundings {
  private readonly models: ReadonlyArray<DumpedModel>;

  constructor(editor: IEditor, catalog: IPlaceableCatalog) {
    const { refs, placements } = editor.dump();
    this.models = placements.refId.flatMap((ref, i) => {
      const refId = catalog.itemRefId(refs[ref] ?? "");
      const placeable = refId === null ? undefined : catalog.placeables()[refId];
      if (!placeable || placeable.road !== null) return [];
      return [
        {
          x: placements.x[i] ?? 0,
          z: placements.z[i] ?? 0,
          yLdu: (placements.yPlates[i] ?? 0) * PLATE_LDU,
          rot: placements.rot[i] ?? 0,
          boxes: placeable.partBoxes,
        },
      ];
    });
  }

  besideAt(
    cellX: number,
    cellZ: number,
    fromX: number,
    fromZ: number,
    topSixteenths: Float64Array,
  ): number {
    let beside = NOTHING_BESIDE;
    let top = Number.NEGATIVE_INFINITY;
    this.models.forEach((model, index) => {
      const at = topOver(model, cellCentre(cellX), cellCentre(cellZ));
      const under =
        topOver(model, cellCentre(fromX), cellCentre(fromZ)) !== Number.NEGATIVE_INFINITY;
      if (at <= top || under) return;
      top = at;
      beside = index;
    });
    if (beside !== NOTHING_BESIDE) topSixteenths[0] = Math.round(top * SIXTEENTHS_PER_LDU);
    return beside;
  }
}

function expectFullRebuild(editor: IEditor, container: Container, catalog: IPlaceableCatalog) {
  const dump = editor.dump();
  const roads = rankedRoads(editor, catalog);
  expect(dump.roads).toEqual(
    new RoadNetwork(roads, new DumpedSurroundings(editor, catalog)).report(),
  );
  const pieces = container.get(TRACK_WORLD).drawing()?.crossingPieces() ?? [];
  const tracks = pieces.map((piece): CrossingTrack => {
    const system = crossingFacts.systems.find((entry) => entry.system === piece.system);
    return {
      outline: piece.outline,
      bedLdu: piece.bedLdu,
      railTopLdu: system?.railTopLdu ?? Number.NaN,
    };
  });
  const expected =
    roads.length === 0 || pieces.length === 0
      ? []
      : levelCrossings(roads, tracks, crossingRampParts(catalog));
  expect(
    dump.crossings.map(({ tracks: placements, roads: ranks, roadwayCells }) => ({
      placements,
      ranks,
      roadwayCells,
    })),
  ).toEqual(
    expected.map((crossing) => ({
      placements: crossing.tracks.map((t) => pieces[t]?.placement ?? 0),
      ranks: crossing.roads,
      roadwayCells: crossing.roadwayCells,
    })),
  );
  return dump.crossings.length;
}

const LDRAW_DECIMALS = 6;
const RUN_OFF_THE_LATTICE_LDU = 0.3;
const RUN_STRAIGHT = "ldraw:74746";
const BASEPLATE_UNDER_THE_RUN = "1 2 320 0 160 1 0 0 0 1 0 0 0 1 3811.dat";

async function offLatticeRunFile(loader: IPartBundleLoader): Promise<Uint8Array> {
  const bundle = await loader.load("standard", (part) => part.role === "track");
  const origin = pose16(zeta16([0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 0);
  const { count, partIndex, matrices } = instancesAt(
    bundle,
    chainedPoses(bundle, origin, [RUN_STRAIGHT, RUN_STRAIGHT]),
  );
  const lines = Array.from({ length: count }, (_, i) => {
    const m = Array.from(matrices.subarray(i * 12, i * 12 + 12));
    const at = (row: number, column: number) => m[row * 4 + column] ?? 0;
    const part = bundle.parts[partIndex[i] ?? 0]?.id.replace("ldraw:", "") ?? "";
    const entries = [at(0, 3) + RUN_OFF_THE_LATTICE_LDU, -at(1, 3), at(2, 3)];
    entries.push(at(0, 0), -at(0, 1), at(0, 2));
    entries.push(-at(1, 0), at(1, 1), -at(1, 2));
    entries.push(at(2, 0), -at(2, 1), at(2, 2));
    return `1 7 ${entries.map((value) => value.toFixed(LDRAW_DECIMALS)).join(" ")} ${part}.dat`;
  });
  return userRoadFile("my-off-lattice-run.ldr", [BASEPLATE_UNDER_THE_RUN, ...lines]);
}

function rampsByCrossing(editor: IEditor) {
  return new Map(
    editor.dump().crossings.map((crossing) => [JSON.stringify(crossing.tracks), crossing.ramps]),
  );
}

it("keeps the road report, the road placements and the level crossings after every edit of a seeded session exactly as a full rebuild over the editor's road list, and the ramps as a reopened editor seats them, through sets, road plates, a user's own street and brick, track strokes, deletes, moves, turns, drags, undo, redo and reloads", async () => {
  const repository = new MemoryRepository();
  let session = await startImportingEditor(() => repository, [PLACEABLE_SET]);
  const street = await importUserFile(
    session.editor,
    "my-street-with-grass.ldr",
    userRoadFile("my-street-with-grass.ldr", [
      "1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336p04.dat",
      "1 2 640 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
    ]),
  );
  const brick = await importUserFile(
    session.editor,
    "my-brick.ldr",
    userRoadFile("my-brick.ldr", ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3004.dat"]),
  );
  await loadCatalogItem(session.catalog, SET);
  let place = placer(session.editor, session.backend);
  await place(ROAD_STRAIGHT, 0, 0);
  await place(BASEPLATE_32, 640, 0);
  await place(street, 320, 1600);
  await supportChecked(session.editor);
  const random = seededSession(0x5e55);
  const free = [...FREE_SPOTS];
  const roadAt = (): PlanPoint | null => {
    const roads = session.editor.dump().roadPlacements;
    const road = roads[Math.floor(random() * roads.length)];
    return road ? [road.x, road.z] : null;
  };
  const seen = {
    crossingsChanged: 0,
    roadsChanged: 0,
    reloads: 0,
    mostCrossings: 0,
    rampSpots: 0,
  };
  const reopen = async (): Promise<void> => {
    session.editor.chooseItem(null);
    const stored = session.editor.dump().placements.refId.length;
    await vi.waitFor(() => expect(repository.storedPlacements()).toBe(stored), { timeout: 60_000 });
    const ramps = rampsByCrossing(session.editor);
    session = await startImportingEditor(() => repository, [PLACEABLE_SET]);
    await supportChecked(session.editor);
    expect(rampsByCrossing(session.editor)).toEqual(ramps);
    place = placer(session.editor, session.backend);
    seen.reloads++;
  };
  trackDrawer(session.editor, session.backend)([-480, 0], [480, 0]);
  trackDrawer(session.editor, session.backend)([-480, 1600], [480, 1600]);
  expectFullRebuild(session.editor, session.container, session.catalog);
  const seated = session.editor.dump();
  const ramp = seated.crossings[0]?.ramps[0];
  if (!ramp) throw new Error("the first crossing has no ramp");
  await place(brick, ramp.x, ramp.z);
  expectFullRebuild(session.editor, session.container, session.catalog);
  expect(session.editor.dump().roadPlacements).toEqual(seated.roadPlacements);
  expect(session.editor.dump().crossings).not.toEqual(seated.crossings);
  await reopen();
  session.editor.undo(0);
  expectFullRebuild(session.editor, session.container, session.catalog);
  await reopen();
  const offLatticeRun = await importUserFile(
    session.editor,
    "my-off-lattice-run.ldr",
    await offLatticeRunFile(session.container.get(PART_BUNDLE_LOADER)),
  );
  const [runSpot] = free.splice(free.length - 1, 1);
  if (!runSpot) throw new Error("no free spot for the off-lattice run");
  await place(offLatticeRun, ...runSpot);
  expect(session.editor.snapshot().track?.runFramePieces).toBeGreaterThan(0);
  expectFullRebuild(session.editor, session.container, session.catalog);
  await reopen();
  for (let edit = 0; edit < SESSION_EDITS; edit++) {
    const { editor, backend } = session;
    const before = {
      roads: JSON.stringify(editor.dump().roads),
      crossings: JSON.stringify(editor.dump().crossings),
    };
    const roll = random();
    const at = roadAt();
    if (roll < 0.16 && free.length > 0) {
      const [spot] = free.splice(Math.floor(random() * free.length), 1);
      if (spot) await place(pick([ROAD_STRAIGHT, ROAD_STRAIGHT, street, SET], random), ...spot);
    } else if (roll < 0.3) {
      const [x, z] = at ?? [0, 0];
      const across = random() < 0.5;
      const far = random() < 0.25 ? 6400 : 0;
      trackDrawer(editor, backend)(
        across ? [x - 480 + far, z] : [x + far, z - 480],
        across ? [x + 480 + far, z] : [x + far, z + 480],
      );
    } else if (roll < 0.36 && at) {
      await place(ROAD_STRAIGHT, at[0], at[1] + 640);
    } else if (roll < 0.46 && at) {
      if (selectAt(editor, backend, ...at)) editor.deleteSelection(0);
    } else if (roll < 0.54 && at) {
      if (selectAt(editor, backend, ...at)) {
        editor.moveSelectionTo(
          Math.floor(at[0] / STUD_LDU) + 32 * Math.floor(random() * 3 - 1),
          Math.floor(at[1] / STUD_LDU) + 32,
          0,
        );
      }
    } else if (roll < 0.6 && at) {
      if (selectAt(editor, backend, ...at)) editor.rotate(0, 1);
    } else if (roll < 0.66 && at) {
      if (selectAt(editor, backend, ...at)) dragGroup(editor, backend, at, [at[0] + 640, at[1]]);
    } else if (roll < 0.7 && at && free.length > 0) {
      const [spot] = free.splice(0, 1);
      if (spot && selectAt(editor, backend, ...at)) {
        await place(street, ...spot);
        selectAt(editor, backend, ...at);
        backend.aim(...at);
        editor.selectDragStart(0, 0, false);
        backend.aim(at[0], at[1] + 640);
        editor.pointerMove(0, 0);
        editor.selectDragMove(0, 0);
        await vi.waitFor(
          () => {
            if (editor.snapshot().studChecks > 0)
              throw new Error("the street's studs are still pending");
          },
          { timeout: 60_000 },
        );
        editor.selectDragMove(0, 0);
        editor.selectDragEnd(0, 0, 0);
      }
    } else if (roll < 0.76) {
      const spots = editor.dump().crossings.flatMap((crossing) => crossing.ramps);
      const spot = spots[Math.floor(random() * spots.length)];
      if (spot && editor.dump().crossings.length > 1) {
        await place(brick, spot.x, spot.z);
        expectFullRebuild(session.editor, session.container, session.catalog);
        await reopen();
        session.editor.undo(0);
        expectFullRebuild(session.editor, session.container, session.catalog);
        await reopen();
        seen.rampSpots++;
      }
    } else if (roll < 0.86) editor.undo(0);
    else if (roll < 0.94) editor.redo(0);
    else await reopen();
    const crossings = expectFullRebuild(session.editor, session.container, session.catalog);
    const after = session.editor.dump();
    if (JSON.stringify(after.roads) !== before.roads) seen.roadsChanged++;
    if (JSON.stringify(after.crossings) !== before.crossings) seen.crossingsChanged++;
    seen.mostCrossings = Math.max(seen.mostCrossings, crossings);
  }
  expect(seen.roadsChanged).toBeGreaterThan(SESSION_EDITS / 4);
  expect(seen.crossingsChanged).toBeGreaterThan(SESSION_EDITS / 8);
  expect(seen.mostCrossings).toBeGreaterThan(1);
  expect(seen.reloads).toBeGreaterThan(0);
  expect(seen.rampSpots).toBeGreaterThan(0);
}, 900_000);

function pick<T>(choices: ReadonlyArray<T>, random: () => number): T {
  const choice = choices[Math.floor(random() * choices.length)];
  if (choice === undefined) throw new Error("nothing to pick from");
  return choice;
}

it("places a level crossing's suggested ramps as real ramp parts in one undoable edit, over a user's own road plate file crossed by a user's own file of 9V straights, and counts them placed instead of suggested", async () => {
  const { editor, backend } = await startImportingEditor();
  const place = placer(editor, backend);
  const road = await importUserFile(
    editor,
    "my-road.ldr",
    userRoadFile("my-road.ldr", ["1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336p04.dat"]),
  );
  const run = await importUserFile(
    editor,
    "my-crossing-run.ldr",
    userRoadFile("my-crossing-run.ldr", [
      "1 72 -320 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 72 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 72 320 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    ]),
  );
  await place(road, 0, 0);
  await place(run, 0, 0);
  editor.chooseItem(null);
  const crossing = () => {
    const [view] = editor.snapshot().track?.crossings ?? [];
    return { suggested: view?.suggested, placed: view?.placed, outlined: rampOutlines(backend) };
  };
  const before = { placements: editor.snapshot().placements, ...crossing() };
  const placed = await editor.placeCrossingRamps(0, 0);
  const after = { placements: editor.snapshot().placements, ...crossing() };
  const { refs, placements } = editor.dump();
  const ramps = placements.refId
    .map((ref) => refs[ref] ?? "")
    .filter((item) => item !== road && item !== run)
    .map((item) => editor.snapshot().catalog.find((entry) => entry.id === item)?.label);
  editor.undo(0);
  const undone = { placements: editor.snapshot().placements, ...crossing() };

  expect(before.suggested).toBeGreaterThan(0);
  expect({ before, placed, after, ramps, undone }).toEqual({
    before: { placements: 2, suggested: before.suggested, placed: 0, outlined: 4 * placed },
    placed: before.suggested,
    after: { placements: 2 + placed, suggested: 0, placed, outlined: 0 },
    ramps: Array.from({ length: placed }, () => "4515 Slope Brick 10 6 x 8, Dark Bluish Grey"),
    undone: before,
  });
}, 180_000);

function rampOutlines(backend: HeadlessBackend): number {
  return backend.markers.filter((marker) => marker.kind === "ramp").length;
}

it("opens a world of track over a baseplate without drawing ramps for a crossing it doesn't have, though the world it replaces had a road where that track runs and outlined that road's ramps", async () => {
  const repository = new MemoryRepository();
  const { editor, backend } = await startImportingEditor(() => repository);
  await placer(editor, backend)(BASEPLATE_32, 0, 0);
  trackDrawer(editor, backend)([-480, 0], [480, 0]);
  expect(editor.dump().crossings).toEqual([]);
  await vi.waitFor(() => expect(repository.storedTrack()).toBeGreaterThan(0));
  const trackOnly = editor.snapshot().world?.id;
  if (!trackOnly) throw new Error("no current world");
  expect(await editor.newWorld("Roads")).toBe(true);
  await placer(editor, backend)(ROAD_STRAIGHT, 0, 0);
  expect(editor.dump().roadPlacements).toHaveLength(1);
  trackDrawer(editor, backend)([-480, 0], [480, 0]);
  const outlinedOverTheRoad = rampOutlines(backend);
  expect(await editor.openWorld(trackOnly)).toBe(true);
  expect({
    outlinedOverTheRoad: outlinedOverTheRoad > 0,
    crossings: editor.dump().crossings,
    outlined: rampOutlines(backend),
  }).toEqual({ outlinedOverTheRoad: true, crossings: [], outlined: 0 });
}, 240_000);

const SUPPORT_SESSION_STEPS = 40;
const SUPPORT_SESSION_SEED = 0x5a99_07e1;
const PLATFORM_PLATES = 3;
const ABOVE_GROUND_TRACK_PLATES = 6;
const PLATFORM_AT: PlanPoint = [2560, 0];
const PLATFORM_EDGE_Z = 120;
const PLATFORM_ROWS_Z = [-240, 240];
const SWITCH_SPOTS: ReadonlyArray<PlanPoint> = [-3840, -2560, -1280, 0, 1280, 3840].map((x) => [
  x,
  -3840,
]);
const REOPEN_STEP = 9;
const FRESH_EDITOR_STEP = 19;
const SESSION_EDIT_KINDS = [
  "ground stroke",
  "baseplate placed, moved, turned or removed",
  "raised stroke",
  "rising stroke",
  "switch lay",
  "lever throw",
  "platform moved, turned or removed",
  "brick removed or placed",
  "train removed or placed",
  "undo",
  "redo",
] as const;

const TRAIN_RUN_Z = 2560;
const BRICK_RUN_Z = -2560;
const BRICK_OFF_RUN_LDU = 20 * STUD;
const SWITCH_AT: PlanPoint = [-2560, 0];
const RUN_FILE_AT: PlanPoint = [-2560, 2560];
const FREE_LANES_Z = [-1280, 1280, 3840];
const SESSION_TABLE = { minX: -5120, minZ: -5120, maxX: 5120, maxZ: 5120 };
const PLATFORM_BRICKS_X = [-280, -200, -120, -40, 40, 120, 200, 280];
const PLATFORM_BRICKS_Z = [
  -300, -260, -220, -180, -140, -100, -60, -20, 20, 60, 100, 140, 180, 220, 260, 300,
];
const RUN_HALF_LDU = 480;
const RISE_STUB_FROM_LDU = 1920;
const RISE_STUB_TO_LDU = 1300;
const PLATFORM_STROKE_HALF_LDU = 240;
const PLATFORM_SHIFT_LDU = 8 * STUD;
const SHIFT_STEPS = 5;
const SHIFT_STEP_LDU = 4 * STUD;
const MOVE_CHANCE = 0.5;
const TURN_CHANCE = 0.7;
const BASEPLATE_AT: PlanPoint = [0, -1280];
const BASEPLATE_CORNER_LDU = 240;
const BASEPLATE_SHIFT_LDU = 32 * STUD;

function shuffledKinds(random: () => number): Array<(typeof SESSION_EDIT_KINDS)[number]> {
  const kinds = [...SESSION_EDIT_KINDS];
  for (let k = kinds.length - 1; k > 0; k--) {
    const other = Math.floor(random() * (k + 1));
    const kind = kinds[k];
    const swapped = kinds[other];
    if (kind === undefined || swapped === undefined) continue;
    kinds[k] = swapped;
    kinds[other] = kind;
  }
  return kinds;
}

function brickTopPlatform(): Uint8Array {
  return userRoadFile(
    "my-platform.ldr",
    PLATFORM_BRICKS_X.flatMap((x) =>
      PLATFORM_BRICKS_Z.map((z) => `1 4 ${x} 0 ${z} 1 0 0 0 1 0 0 0 1 3001.dat`),
    ),
  );
}

function sessionEditor(repository: MemoryRepository) {
  return startImportingEditor(() => repository, [LOCOMOTIVE.slice(4)]);
}

function savedIn(editor: IEditor): Promise<void> {
  return vi.waitFor(() => expect(editor.snapshot().world?.save).toBe("saved"), {
    timeout: 60_000,
  });
}

async function settledSupport(editor: IEditor, plans: IPlanService): Promise<string> {
  const planId = plans.plans()[0]?.id ?? plans.drawTable(SESSION_TABLE).planId;
  await vi.waitFor(
    () => {
      expect(editor.dump().studChecks).toBe(0);
      expect(editor.snapshot().track?.placingPiers).toBe(false);
      expect(editor.snapshot().track?.unsupported).not.toBeNull();
      expect(plans.unmeasuredCount(planId)).toBe(0);
    },
    { timeout: 60_000 },
  );
  return planId;
}

function drawnAt(editor: IEditor, plates: number): void {
  editor.chooseItem(TRACK_ITEM_ID);
  editor.raiseTrack(plates - (editor.snapshot().track?.height.drawingPlates ?? 0));
}

function heldBlocks(
  editor: IEditor,
  backend: AimedBackend,
  plates: number,
  samples: ReadonlyArray<PlanPoint>,
) {
  drawnAt(editor, plates);
  editor.chooseItem(`${TRACK_PIECE_PREFIX}${RIGHT_SWITCH}`);
  return samples.map(([x, z]) => {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    return editor.snapshot().track?.held?.blocked ?? null;
  });
}

async function supportObserved(
  editor: IEditor,
  backend: AimedBackend,
  plans: IPlanService,
  samples: ReadonlyArray<PlanPoint>,
) {
  const planId = await settledSupport(editor, plans);
  const drawing = editor.snapshot().track?.height.drawingPlates ?? 0;
  const atGround = heldBlocks(editor, backend, 0, samples);
  const aboveGroundTrack = heldBlocks(editor, backend, ABOVE_GROUND_TRACK_PLATES, samples);
  drawnAt(editor, drawing);
  editor.chooseItem(null);
  const track = editor.snapshot().track;
  return {
    issues: plans
      .issues(planId)
      .filter((issue) => issue.rule === "unsupported" || issue.rule === "clearance")
      .map((issue) => `${issue.rule}: ${issue.message}`)
      .toSorted(),
    unsupported: track?.unsupported ?? null,
    lowClearance: track?.lowClearance ?? null,
    atGround,
    aboveGroundTrack,
    trains: trainsOf(editor),
  };
}

async function freshlyComputed(
  editor: IEditor,
  repository: MemoryRepository,
  samples: ReadonlyArray<PlanPoint>,
) {
  await savedIn(editor);
  const fresh = await sessionEditor(repository);
  await vi.waitFor(() =>
    expect(fresh.editor.snapshot().placements).toBe(editor.snapshot().placements),
  );
  return supportObserved(fresh.editor, fresh.backend, fresh.container.get(PLAN_SERVICE), samples);
}

it("keeps track support, clearance, blocking and the trains after every edit of a seeded session exactly as a fresh editor computes them from the saved world, through an official baseplate, a user's platform, brick and off-lattice run, a standing train, raised and ground strokes, switch lays and throws, model moves and removals, undo, redo and reloads", async () => {
  const repository = new MemoryRepository();
  let session = await sessionEditor(repository);
  await loadCatalogItem(session.catalog, LOCOMOTIVE);
  const platform = await importUserFile(session.editor, "my-platform.ldr", brickTopPlatform());
  const brick = await importUserFile(
    session.editor,
    "my-brick.ldr",
    userRoadFile("my-brick.ldr", ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3004.dat"]),
  );
  const run = await importUserFile(
    session.editor,
    "my-off-lattice-run.ldr",
    await offLatticeRunFile(session.container.get(PART_BUNDLE_LOADER)),
  );
  const brickAt: PlanPoint = [0, BRICK_RUN_Z + BRICK_OFF_RUN_LDU];
  let platformAt: PlanPoint = PLATFORM_AT;
  let baseplateAt: PlanPoint = BASEPLATE_AT;
  const samples: ReadonlyArray<PlanPoint> = [
    [0, TRAIN_RUN_Z],
    brickAt,
    [PLATFORM_AT[0], PLATFORM_AT[1] + PLATFORM_EDGE_Z],
    [0, 0],
  ];
  const seen = {
    unsupportedRose: 0,
    unsupportedFell: 0,
    brickBlocks: 0,
    trainBlocks: 0,
    platformBlocks: 0,
    seatedOnPlatform: 0,
    leversThrown: 0,
    openedAgain: 0,
    freshEditors: 0,
    baseplateEdits: 0,
    rampsResting: 0,
    rampsUndone: 0,
    rampsRedone: 0,
    rampsReloaded: 0,
  };
  const rampCount = () =>
    session.editor.dump().laidTrack.filter((piece) => (piece.rise ?? 0) !== 0).length;
  const tools = () => ({
    editor: session.editor,
    backend: session.backend,
    place: placer(session.editor, session.backend),
    draw: trackDrawer(session.editor, session.backend),
  });
  const raisedStroke = (offset: number, row: number) => {
    const { editor, draw } = tools();
    const before = editor.snapshot();
    drawnAt(editor, PLATFORM_PLATES);
    draw(
      [platformAt[0] - PLATFORM_STROKE_HALF_LDU + offset, platformAt[1] + row],
      [platformAt[0] + PLATFORM_STROKE_HALF_LDU + offset, platformAt[1] + row],
    );
    drawnAt(editor, 0);
    const after = editor.snapshot();
    if (
      (after.track?.pieces ?? 0) > (before.track?.pieces ?? 0) &&
      after.placements === before.placements
    ) {
      seen.seatedOnPlatform++;
    }
  };
  const risingStroke = async (row: number): Promise<boolean> => {
    const { editor, draw } = tools();
    const before = rampCount();
    const z = platformAt[1] + row;
    drawnAt(editor, 0);
    draw([platformAt[0] - RISE_STUB_FROM_LDU, z], [platformAt[0] - RISE_STUB_TO_LDU, z]);
    const stubEnd = editor
      .dump()
      .trackEnds.filter((end) => end.yPlates === 0 && end.zLdu === z)
      .toSorted((a, b) => b.xLdu - a.xLdu)
      .find((end) => end.xLdu < platformAt[0] - PLATFORM_STROKE_HALF_LDU);
    if (!stubEnd) return false;
    drawnAt(editor, PLATFORM_PLATES);
    draw([stubEnd.xLdu, z], [platformAt[0], z]);
    await piersPlaced(editor);
    drawnAt(editor, 0);
    if (rampCount() <= before) return false;
    if ((editor.snapshot().track?.lastUnsupported?.tilted ?? 0) === 0) seen.rampsResting++;
    return true;
  };
  {
    const { editor, backend, place, draw } = tools();
    await place(BASEPLATE, ...baseplateAt);
    await place(platform, ...platformAt);
    raisedStroke(0, 0);
    draw([-RUN_HALF_LDU, TRAIN_RUN_Z], [RUN_HALF_LDU, TRAIN_RUN_Z]);
    await place(LOCOMOTIVE, 0, TRAIN_RUN_Z);
    draw([-RUN_HALF_LDU, BRICK_RUN_Z], [RUN_HALF_LDU, BRICK_RUN_Z]);
    await place(brick, ...brickAt);
    laySwitchAt(editor, backend, ...SWITCH_AT);
    await place(run, ...RUN_FILE_AT);
    editor.chooseItem(null);
  }
  const random = seededSession(SUPPORT_SESSION_SEED);
  const planned: Array<(typeof SESSION_EDIT_KINDS)[number]> = [];

  let previous = await supportObserved(
    session.editor,
    session.backend,
    session.container.get(PLAN_SERVICE),
    samples,
  );
  expect(previous).toEqual(await freshlyComputed(session.editor, repository, samples));
  for (let step = 0; step < SUPPORT_SESSION_STEPS; step++) {
    const { editor, backend, place, draw } = tools();
    if (planned.length === 0) planned.push(...shuffledKinds(random));
    const edit =
      step === REOPEN_STEP
        ? "world opened again"
        : step === FRESH_EDITOR_STEP
          ? "a fresh editor continues"
          : (planned.shift() ?? "undo");
    const lane = FREE_LANES_Z[Math.floor(random() * FREE_LANES_Z.length)] ?? 0;
    const shift =
      (Math.floor(random() * SHIFT_STEPS) - Math.floor(SHIFT_STEPS / 2)) * SHIFT_STEP_LDU;
    const rampsBefore = rampCount();
    switch (edit) {
      case "ground stroke":
        draw([shift - RUN_HALF_LDU, lane], [shift + RUN_HALF_LDU, lane]);
        break;
      case "raised stroke":
        raisedStroke(shift, PLATFORM_ROWS_Z[Math.floor(random() * PLATFORM_ROWS_Z.length)] ?? 0);
        break;
      case "rising stroke":
        if (await risingStroke(PLATFORM_ROWS_Z[Math.floor(random() * PLATFORM_ROWS_Z.length)] ?? 0))
          planned.unshift("undo", "redo");
        break;
      case "switch lay":
        laySwitchAt(
          editor,
          backend,
          ...(SWITCH_SPOTS[Math.floor(random() * SWITCH_SPOTS.length)] ?? SWITCH_AT),
        );
        break;
      case "lever throw":
        if ((editor.snapshot().track?.switches.length ?? 0) > 0) {
          const levers = JSON.stringify(editor.snapshot().track?.switches);
          throwFirstSwitch(editor, backend);
          if (JSON.stringify(editor.snapshot().track?.switches) !== levers) seen.leversThrown++;
        }
        break;
      case "platform moved, turned or removed": {
        const picked = selectAt(editor, backend, platformAt[0], platformAt[1] + PLATFORM_EDGE_Z);
        if (picked?.kind !== "model") break;
        const how = random();
        if (how < MOVE_CHANCE) {
          const dx = random() < 0.5 ? -PLATFORM_SHIFT_LDU : PLATFORM_SHIFT_LDU;
          editor.moveSelectionBy(dx, 0, 0);
          if (editor.snapshot().selectionRefusal === null)
            platformAt = [platformAt[0] + dx, platformAt[1]];
        } else if (how < TURN_CHANCE) editor.rotate(0, 1);
        else {
          editor.deleteSelection(0);
          planned.unshift("undo");
        }
        break;
      }
      case "baseplate placed, moved, turned or removed": {
        const picked = selectAt(
          editor,
          backend,
          baseplateAt[0] + BASEPLATE_CORNER_LDU,
          baseplateAt[1] + BASEPLATE_CORNER_LDU,
        );
        if (picked?.kind !== "model") {
          await place(BASEPLATE, ...baseplateAt);
          break;
        }
        seen.baseplateEdits++;
        const how = random();
        if (how < MOVE_CHANCE) {
          const dx = random() < 0.5 ? -BASEPLATE_SHIFT_LDU : BASEPLATE_SHIFT_LDU;
          editor.moveSelectionBy(dx, 0, 0);
          if (editor.snapshot().selectionRefusal === null)
            baseplateAt = [baseplateAt[0] + dx, baseplateAt[1]];
        } else if (how < TURN_CHANCE) editor.rotate(0, 1);
        else editor.deleteSelection(0);
        break;
      }
      case "brick removed or placed": {
        const picked = selectAt(editor, backend, ...brickAt);
        if (picked?.kind === "model") editor.deleteSelection(0);
        else await place(brick, ...brickAt);
        break;
      }
      case "train removed or placed":
        if (editor.snapshot().trains.length > 0) editor.removeTrain(0, 0);
        else await place(LOCOMOTIVE, 0, TRAIN_RUN_Z);
        break;
      case "undo":
        editor.undo(0);
        break;
      case "redo":
        editor.redo(0);
        break;
      case "world opened again": {
        await savedIn(editor);
        const id = editor.snapshot().world?.id ?? "";
        if (!(await editor.newWorld("Other"))) throw new Error("a new world wasn't opened");
        if (!(await editor.openWorld(id))) throw new Error(`world ${id} didn't open again`);
        seen.openedAgain++;
        break;
      }
      case "a fresh editor continues":
        await savedIn(editor);
        session = await sessionEditor(repository);
        seen.freshEditors++;
        break;
      default: {
        const unplanned: never = edit;
        throw new Error(`unplanned edit ${String(unplanned)}`);
      }
    }
    const observed = await supportObserved(
      session.editor,
      session.backend,
      session.container.get(PLAN_SERVICE),
      samples,
    );
    const rampsAfter = rampCount();
    if (edit === "undo" && rampsAfter < rampsBefore) seen.rampsUndone++;
    if (edit === "redo" && rampsAfter > rampsBefore) seen.rampsRedone++;
    const reloaded = edit === "world opened again" || edit === "a fresh editor continues";
    if (reloaded && rampsAfter > 0 && rampsAfter === rampsBefore) seen.rampsReloaded++;
    expect(observed, `step ${step}: ${edit}`).toEqual(
      await freshlyComputed(session.editor, repository, samples),
    );
    const unsupported = observed.unsupported ?? 0;
    if (unsupported > (previous.unsupported ?? 0)) seen.unsupportedRose++;
    if (unsupported < (previous.unsupported ?? 0)) seen.unsupportedFell++;
    const blocks = [...observed.atGround, ...observed.aboveGroundTrack];
    if (blocks.some((block) => block?.kind === "model" && block.label === "my-brick.ldr"))
      seen.brickBlocks++;
    if (blocks.some((block) => block?.kind === "model" && block.label === "my-platform.ldr"))
      seen.platformBlocks++;
    if (
      observed.aboveGroundTrack.some(
        (block) => block?.kind === "model" && block.label === LOCOMOTIVE_NAME,
      )
    ) {
      seen.trainBlocks++;
    }
    previous = observed;
  }
  for (const [kind, count] of Object.entries(seen)) expect(count, `${kind}`).toBeGreaterThan(0);
}, 900_000);

const CUSTOM_PILE = new URL("../../../import/test-data/custom-pile.ldr", import.meta.url);
const NAMING_BRICK_MODEL = "brick-2x4";
const NAMING_BRICK = `omr:${NAMING_BRICK_MODEL}`;
const ONE_BY_ONE_BRICK = ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3005.dat"];
const TOWER = [
  "1 14 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 14 0 -48 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 14 0 -72 0 1 0 0 0 1 0 0 0 1 3001.dat",
];
const PINNED_BRICK = [
  "1 0 0 -24 0 0 0 1 0 1 0 -1 0 0 3700.dat",
  "1 0 10 -14 0 1 0 0 0 1 0 0 0 1 2780.dat",
];
const PLAIN_TECHNIC_BRICK = ["1 0 0 -24 0 0 0 1 0 1 0 -1 0 0 3700.dat"];
const MODULE_TOP_PLATES = 4;
const STACK_X = 620;
const STACK_Z = 620;

function startNamingEditor(
  repository: MemoryRepository = new MemoryRepository(),
  userModels: ReadonlyArray<string> = [],
) {
  return startEditor(
    [PLAIN_MODULE_MODEL, PLACEABLE_SET],
    new BundleDirectoryFetcher(),
    userModels,
    (bound) => {
      const loader = bound.get(PART_BUNDLE_LOADER);
      const records = { read: (partId: string) => loader.readPartConnectors("standard", partId) };
      bound.rebind(MODEL_IMPORTER).toConstantValue(new InThreadModelImporter(loader, records));
      bound.rebind(WORLD_REPOSITORY).toConstantValue(repository);
    },
  );
}

async function openedWorld(editor: IEditor, id: string): Promise<void> {
  if (!(await editor.openWorld(id))) throw new Error(`world ${id} didn't open`);
}

async function builtWorld(
  editor: IEditor,
  repository: MemoryRepository,
  name: string,
  build: () => Promise<void>,
  placements: number,
): Promise<string> {
  if (!(await editor.newWorld(name))) throw new Error(`world ${name} wasn't created`);
  await build();
  await vi.waitFor(() => {
    if (repository.storedPlacements() < placements) throw new Error(`${name} isn't stored yet`);
  });
  return editor.snapshot().world?.id ?? "";
}

function refusalShown(editor: IEditor) {
  const { lastRefusal } = editor.snapshot();
  return lastRefusal === null
    ? null
    : {
        item: lastRefusal.item,
        x: lastRefusal.x,
        z: lastRefusal.z,
        rot: lastRefusal.rot,
        reason: lastRefusal.reason,
      };
}

describe("the model a refusal names, for a given world however it was reached", () => {
  it("names the same carrier when two MILS modules under a set are deleted, whichever is selected first: the one first by height, then x, z and turn", async () => {
    const shown = [];
    for (const leftFirst of [true, false]) {
      const { editor, backend, catalog } = await startEditor([PLAIN_MODULE_MODEL, PLACEABLE_SET]);
      await loadCatalogItem(catalog, PLAIN_MODULE);
      await loadCatalogItem(catalog, SET);
      const place = placer(editor, backend);
      await place(PLAIN_MODULE, 320, 320);
      await place(PLAIN_MODULE, 960, 320);
      await place(SET, 640, 320);
      const left: Ground = [20, 20];
      const right: Ground = [1260, 20];
      selectAt(editor, backend, ...(leftFirst ? left : right));
      toggleAt(editor, backend, leftFirst ? right : left);
      editor.deleteSelection(0);
      shown.push({ poses: posesOf(editor), refusal: refusalShown(editor) });
    }
    const expected = {
      poses: shown[0]?.poses,
      refusal: {
        item: PLAIN_MODULE,
        x: 320,
        z: 320,
        rot: 0,
        reason: expect.stringContaining(`${SET_LABEL} rests on it`),
      },
    };
    expect(shown).toEqual([expected, expected]);
  }, 120_000);

  it("names the same stranded rider when a MILS module carrying a 3001 brick and a user's own pile is deleted, whether the brick or the pile was placed first, the brick's placement was undone and redone, or the world was reopened: the rider first by height, then x, z and turn", async () => {
    const pileBytes = await readFile(CUSTOM_PILE);
    const repository = new MemoryRepository();
    const shown = [];
    let built = "";
    for (const history of ["brick first", "pile first", "reopened"] as const) {
      const { editor, backend, catalog } = await startNamingEditor(repository, [
        NAMING_BRICK_MODEL,
      ]);
      await loadCatalogItem(catalog, PLAIN_MODULE);
      await loadCatalogItem(catalog, NAMING_BRICK);
      const place = placer(editor, backend);
      if (history === "reopened") {
        await openedWorld(editor, built);
      } else {
        const pile = await importUserFile(editor, "custom-pile.ldr", pileBytes);
        const brickFirst = history === "brick first";
        const storedBefore = repository.storedPlacements();
        const id = await builtWorld(
          editor,
          repository,
          history,
          async () => {
            await place(PLAIN_MODULE, 320, 320);
            await place(brickFirst ? NAMING_BRICK : pile, brickFirst ? 200 : 520, 320);
            await place(brickFirst ? pile : NAMING_BRICK, brickFirst ? 520 : 200, 320);
          },
          storedBefore + 3,
        );
        if (brickFirst) built = id;
        else {
          editor.undo(0);
          editor.redo(0);
        }
      }
      selectAt(editor, backend, 20, 20);
      editor.deleteSelection(0);
      shown.push({ poses: posesOf(editor), refusal: refusalShown(editor) });
    }
    const expected = {
      poses: shown[0]?.poses,
      refusal: {
        item: PLAIN_MODULE,
        x: 320,
        z: 320,
        rot: 0,
        reason: expect.stringContaining(`${NAMING_BRICK_MODEL} rests on it`),
      },
    };
    expect(shown).toEqual([expected, expected, expected]);
  }, 180_000);

  it("names the same model in a precise overlap refusal whether the world was built or reopened: of a 1x1 brick and the 1x1 brick on it under a held tower's first cell, the lower one, with its real part title and the same cell", async () => {
    const repository = new MemoryRepository();
    const bricks = ["my-first-brick.ldr", "my-second-brick.ldr"]
      .map((name) => ({ name, bytes: userRoadFile(name, ONE_BY_ONE_BRICK) }))
      .map((file) => ({ ...file, sha: createHash("sha256").update(file.bytes).digest("hex") }))
      .toSorted((a, b) => (a.sha < b.sha ? -1 : 1));
    const [lower, upper] = bricks;
    if (!lower || !upper) throw new Error("two bricks expected");
    const shown = [];
    let built = "";
    for (const reopened of [false, true]) {
      const { editor, backend, frame } = await startNamingEditor(repository);
      const tower = await importUserFile(
        editor,
        "my-tower.ldr",
        userRoadFile("my-tower.ldr", TOWER),
      );
      if (reopened) {
        await openedWorld(editor, built);
      } else {
        const lowerItem = await importUserFile(editor, lower.name, lower.bytes);
        const upperItem = await importUserFile(editor, upper.name, upper.bytes);
        const place = placer(editor, backend);
        built = await builtWorld(
          editor,
          repository,
          "Stacked",
          async () => {
            await place(lowerItem, STACK_X, STACK_Z);
            await place(upperItem, STACK_X, STACK_Z);
          },
          2,
        );
      }
      const poses = posesOf(editor);
      await chosen(editor, tower);
      editor.setPlacementMode("precise");
      backend.aim(STACK_X + 20, STACK_Z);
      editor.pointerMove(0, 0);
      const hover = await settledHover(editor, frame);
      const hit = hover?.placement?.hit ?? null;
      shown.push({
        poses,
        refusal: hover?.refusal ?? null,
        part: hit?.partLabel ?? null,
        cell: hit === null ? null : [hit.cellX, hit.cellZ],
      });
    }
    const expected = {
      poses: shown[0]?.poses,
      refusal: `my-tower.ldr overlaps ${lower.name}`,
      part: "Brick 1 x 1",
      cell: [30, 30],
    };
    expect(shown).toEqual([expected, expected]);
  }, 180_000);

  const GRAB_AT_EAST_EDGE_X = 235;
  const DROP_BETWEEN_BRICKS_X = 255;
  const GRAB_AT_WEST_EDGE_X = 161;
  const MODULE_EAST_EDGE_X = 639;

  it("names the same member and marker when a carried group lands on two models that each refuse a member, whichever member was selected first: the member first by its target height, then x, z and turn", async () => {
    const shown = [];
    for (const leftFirst of [true, false]) {
      const { editor, backend, catalog } = await startNamingEditor(undefined, [NAMING_BRICK_MODEL]);
      await loadCatalogItem(catalog, NAMING_BRICK);
      const place = placer(editor, backend);
      await place(NAMING_BRICK, 200, 1200);
      await place(NAMING_BRICK, 400, 1200);
      await place(NAMING_BRICK, 200, 1600);
      await place(NAMING_BRICK, 400, 1600);
      editor.setPlacementMode("precise");
      const left: Ground = [200, 1200];
      const right: Ground = [400, 1200];
      selectAt(editor, backend, ...(leftFirst ? left : right));
      toggleAt(editor, backend, leftFirst ? right : left);
      dragGroup(editor, backend, [GRAB_AT_EAST_EDGE_X, 1200], [DROP_BETWEEN_BRICKS_X, 1600]);
      shown.push({ poses: posesOf(editor), refusal: refusalShown(editor) });
    }
    const expected = {
      poses: shown[0]?.poses,
      refusal: {
        item: NAMING_BRICK,
        x: 200 + DROP_BETWEEN_BRICKS_X - GRAB_AT_EAST_EDGE_X,
        z: 1600,
        rot: 0,
        reason: "brick-2x4 overlaps brick-2x4 at stud 10, 80",
      },
    };
    expect(shown).toEqual([expected, expected]);
  }, 120_000);

  it("names the same lowest member when a carried group of two bricks joined by a third is carried off a MILS module to where nothing holds it, whichever brick was selected first: of the two at one height, the one first by x, z and turn", async () => {
    const shown = [];
    for (const westFirst of [true, false]) {
      const { editor, backend, catalog } = await startNamingEditor(undefined, [NAMING_BRICK_MODEL]);
      await loadCatalogItem(catalog, PLAIN_MODULE);
      await loadCatalogItem(catalog, NAMING_BRICK);
      const place = placer(editor, backend);
      await place(PLAIN_MODULE, 320, 320);
      editor.setPlacementMode("precise");
      await place(NAMING_BRICK, 200, 320);
      await place(NAMING_BRICK, 280, 320);
      editor.setPlacementMode("assist");
      await place(NAMING_BRICK, 240, 320);
      editor.setPlacementMode("precise");
      const west: Ground = [170, 320];
      const east: Ground = [310, 320];
      selectAt(editor, backend, ...(westFirst ? west : east));
      toggleAt(editor, backend, westFirst ? east : west);
      toggleAt(editor, backend, [240, 320]);
      dragGroup(editor, backend, [GRAB_AT_WEST_EDGE_X, 320], [MODULE_EAST_EDGE_X, 320]);
      shown.push({ poses: posesOf(editor), refusal: refusalShown(editor) });
    }
    const expected = {
      poses: shown[0]?.poses,
      refusal: {
        item: NAMING_BRICK,
        x: 680,
        z: 320,
        rot: 0,
        reason: "brick-2x4: nothing to rest on",
      },
    };
    expect(shown).toEqual([expected, expected]);
  }, 120_000);

  it("puts the same marker on a refusal that strands a user's Technic brick hanging on a pin past a MILS module's edge, whichever chosen model was selected first: the chosen model first by height, then x, z and turn", async () => {
    const repository = new MemoryRepository();
    const shown = [];
    let copy = "";
    for (const pinnedFirst of [true, false]) {
      const { editor, backend, catalog } = await startNamingEditor(repository, [
        NAMING_BRICK_MODEL,
      ]);
      await loadCatalogItem(catalog, PLAIN_MODULE);
      await loadCatalogItem(catalog, NAMING_BRICK);
      const pinned = await importUserFile(
        editor,
        "my-pinned-brick.ldr",
        userRoadFile("my-pinned-brick.ldr", PINNED_BRICK),
      );
      const hanging = await importUserFile(
        editor,
        "my-technic-brick.ldr",
        userRoadFile("my-technic-brick.ldr", PLAIN_TECHNIC_BRICK),
      );
      if (copy === "") {
        const place = placer(editor, backend);
        const built = await builtWorld(
          editor,
          repository,
          "Pinned",
          async () => {
            await place(PLAIN_MODULE, 320, 320);
            await place(NAMING_BRICK, 1200, 320);
            await place(pinned, 1200, 1200);
            await place(hanging, 1600, 1200);
          },
          4,
        );
        copy = await repository.copyWith(built, "Hanging", (placements) => {
          const pin = placements.find((placement) => placement.ref === pinned);
          const brick = placements.find((placement) => placement.ref === hanging);
          if (!pin || !brick) return [];
          return [
            { ...pin, x: 640, z: 320, yPlates: MODULE_TOP_PLATES, rot: 0 },
            { ...brick, x: 660, z: 320, yPlates: MODULE_TOP_PLATES, rot: 0 },
          ];
        });
      }
      await openedWorld(editor, copy);
      const onModule: Ground = [630, 320];
      const onTable: Ground = [1200, 320];
      selectAt(editor, backend, ...(pinnedFirst ? onModule : onTable));
      toggleAt(editor, backend, pinnedFirst ? onTable : onModule);
      editor.deleteSelection(0);
      shown.push({ poses: posesOf(editor), refusal: refusalShown(editor) });
    }
    const expected = {
      poses: shown[0]?.poses,
      refusal: {
        item: NAMING_BRICK,
        x: 1200,
        z: 320,
        rot: 0,
        reason: expect.stringContaining(
          "my-technic-brick.ldr connects only through the selected models",
        ),
      },
    };
    expect(shown).toEqual([expected, expected]);
  }, 180_000);
});

const AUDITED_PARTS = new URL("../../../../.cache/ldraw-audit/parts/", import.meta.url);
const PLACEMENT_LINE = /^1 /u;
const NINE_VOLT_SYSTEM = "ldraw:74746";
const MODEL_AT: readonly [number, number] = [640, 640];
const DRAWN_RUN_STUDS = 64;
const NOT_RIDDEN = "no railway wheelset of the pool rides its rail heads";
const LEAD_IN_STRAIGHT = "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat";

async function placementLines(part: string): Promise<ReadonlyArray<string>> {
  const text = await readFile(new URL(`${part}.dat`, AUDITED_PARTS), "utf8");
  return text.split(/\r?\n/u).filter((line) => PLACEMENT_LINE.test(line));
}

function userPartFile(
  name: string,
  placements: ReadonlyArray<string>,
  parts: ReadonlyArray<{ readonly name: string; readonly lines: ReadonlyArray<string> }>,
): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 FILE ${name}`,
      `0 ${name}, a user's own model`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test",
      `0 !LICENSE ${CC_BY_4}`,
      ...placements,
      "0 NOFILE",
      ...parts.flatMap((part) => [
        `0 FILE ${part.name}`,
        `0 ${part.name}, the user's own part`,
        `0 Name: ${part.name}`,
        "0 Author: lug-layout test",
        "0 !LDRAW_ORG Unofficial_Part",
        `0 !LICENSE ${CC_BY_4}`,
        ...part.lines,
        "0 NOFILE",
      ]),
      "",
    ].join("\n"),
  );
}

function byEndPose(
  a: { readonly xLdu: number; readonly zLdu: number; readonly heading: number },
  b: { readonly xLdu: number; readonly zLdu: number; readonly heading: number },
): number {
  return a.xLdu - b.xLdu || a.zLdu - b.zLdu || a.heading - b.heading;
}

function modelTrackState(editor: IEditor) {
  editor.chooseItem(TRACK_ITEM_ID);
  const track = editor.snapshot().track;
  return {
    ends: editor
      .dump()
      .trackEnds.map(({ xLdu, yPlates, zLdu, heading }) => ({ xLdu, yPlates, zLdu, heading }))
      .toSorted(byEndPose),
    pieces: track?.modelPieces,
    derived: track?.derivedPieces,
    runFrame: track?.runFramePieces,
    offField: track?.offField,
    unanchored: track?.unanchored,
    openEnds: track?.openEnds,
    joins: track?.joins,
  };
}

async function importedModelTrack(name: string, bytes: Uint8Array) {
  const { editor, backend } = await startImportingEditor();
  const item = await importUserFile(editor, name, bytes);
  const report = editor.snapshot().modelImport?.report?.track ?? [];
  await placer(editor, backend)(item, ...MODEL_AT);
  return { editor, backend, report, state: modelTrackState(editor) };
}

function nineVoltStraightBody(): ReadonlyArray<string> {
  return [
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 2865a.dat",
    "1 494 0 0 -50.5 1 0 0 0 1 0 0 0 1 u9611.dat",
    "1 494 0 0 50.5 1 0 0 0 1 0 0 0 1 u9611.dat",
  ];
}

function twoStraights(secondAt: string): ReadonlyArray<string> {
  return [
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    `1 16 ${secondAt} 0 0 1 0 0 0 1 0 0 0 1 74746.dat`,
  ];
}

function mySiding(secondAt: string) {
  return importedModelTrack(
    "my-siding.mpd",
    userPartFile(
      "my-siding.mpd",
      ["1 16 0 0 0 1 0 0 0 1 0 0 0 1 my-double-straight.dat"],
      [{ name: "my-double-straight.dat", lines: twoStraights(secondAt) }],
    ),
  );
}

describe("track read from a part's own geometry at import", () => {
  it("reads a user's file placing the 74747c04 shortcut as the four 74747 its own file places, with exactly the ends, joins and poses of those four placed directly at its decimals: its second curve is printed 0.00056 LDU per coordinate off the first's exact exit, so past the lead-in straight and the first curve they join only in a run frame, and the last stays unanchored", async () => {
    const curves = await placementLines("74747c04");
    const shortcut = await importedModelTrack(
      "my-curve-shortcut.ldr",
      userRoadFile("my-curve-shortcut.ldr", [
        LEAD_IN_STRAIGHT,
        "1 16 0 0 0 1 0 0 0 1 0 0 0 1 74747c04.dat",
      ]),
    );
    const direct = await importedModelTrack(
      "my-four-curves.ldr",
      userRoadFile("my-four-curves.ldr", [LEAD_IN_STRAIGHT, ...curves]),
    );

    expect(curves).toHaveLength(4);
    expect(shortcut.state).toEqual(direct.state);
    expect(direct.state).toMatchObject({
      pieces: 2,
      runFrame: 2,
      unanchored: 1,
      derived: 0,
      offField: 0,
      openEnds: 4,
      joins: 2,
    });
    expect(shortcut.report).toEqual([
      expect.objectContaining({
        partId: "ldraw:74747c04",
        outcome: "placed",
        placed: Array.from({ length: 4 }, () => "ldraw:74747"),
      }),
    ]);
  }, 240_000);

  it("reads a user's own part placing two 74746 as those two pieces, and when the second sits 0.001 LDU off the first's end it identifies nowhere and gives no ends, while the first keeps its own", async () => {
    const exact = await mySiding("320");
    const off = await mySiding("320.001");

    expect(exact.state).toMatchObject({ pieces: 2, offField: 0, openEnds: 2, joins: 1 });
    expect(off.state).toMatchObject({ pieces: 1, offField: 1, openEnds: 2, joins: 0 });
    expect(off.state.ends.map((end) => end.xLdu)).toEqual([
      exact.state.ends[0]?.xLdu,
      (exact.state.ends[0]?.xLdu ?? 0) + 320,
    ]);
    for (const { report } of [exact, off]) {
      expect(report).toEqual([
        expect.objectContaining({
          partId: expect.stringMatching(/^custom:/u),
          outcome: "placed",
          placed: [NINE_VOLT_STRAIGHT, NINE_VOLT_STRAIGHT],
        }),
      ]);
    }
  }, 240_000);

  it("derives the library switch 2859c00 and a user's own 9V straight at import, both in system 74746 with unverified connectors, and drawn 9V track joins each exactly", async () => {
    const { editor, backend, report, state } = await importedModelTrack(
      "my-junction.mpd",
      userPartFile(
        "my-junction.mpd",
        [
          "1 16 0 0 0 1 0 0 0 1 0 0 0 1 2859c00.dat",
          "1 16 0 0 1600 1 0 0 0 1 0 0 0 1 my-straight.dat",
        ],
        [{ name: "my-straight.dat", lines: nineVoltStraightBody() }],
      ),
    );
    const east = state.ends.filter((end) => end.heading === 0);
    for (const end of east) {
      const from = [onLattice(end.xLdu), onLattice(end.zLdu)] as const;
      dragTrack(editor, backend, from, [from[0] + DRAWN_RUN_STUDS * STUD, from[1]]);
    }
    const drawn = modelTrackState(editor);

    expect(
      report.map(({ partId, outcome, kind, system }) => [partId, outcome, kind, system]),
    ).toEqual([
      ["ldraw:2859c00", "derived", "switch", NINE_VOLT_SYSTEM],
      [expect.stringMatching(/^custom:/u), "derived", "straight", NINE_VOLT_SYSTEM],
    ]);
    expect(state).toMatchObject({ pieces: 2, derived: 2, offField: 0, openEnds: 5 });
    expect(east).toHaveLength(2);
    expect(east.filter((end) => drawn.ends.some((open) => byEndPose(open, end) === 0))).toEqual([]);
    expect(drawn.openEnds).toBe(state.openEnds);
  }, 240_000);

  it("derives 2865a, the 9V straight's sleeper body without its metal rails, as a straight whose ends interlock with no published end, so it names its own system", async () => {
    const { report, state } = await importedModelTrack(
      "my-sleepers.ldr",
      userRoadFile("my-sleepers.ldr", ["1 16 0 0 0 1 0 0 0 1 0 0 0 1 2865a.dat"]),
    );

    expect(report).toEqual([
      expect.objectContaining({
        partId: "ldraw:2865a",
        outcome: "derived",
        kind: "straight",
        system: "ldraw:2865a",
      }),
    ]);
    expect(state).toMatchObject({ pieces: 1, derived: 1, openEnds: 2 });
  }, 240_000);

  it("gives palette 4555-1 exactly the track ends of the same file imported: its two 2865, an LDraw alias whose own file places one 74746, read as those straights", async () => {
    const { editor, backend, catalog } = await startImportingEditor(undefined, ["4555-1"]);
    await loadCatalogItem(catalog, "omr:4555-1");
    await placer(editor, backend)("omr:4555-1", ...MODEL_AT);
    const palette = modelTrackState(editor);
    const imported = await importedModelTrack(
      "4555-1.mpd",
      new TextEncoder().encode(await pinnedOmrModel("4555-1.mpd")),
    );

    expect(palette).toMatchObject({ pieces: 2, derived: 0, offField: 0, openEnds: 2, joins: 1 });
    expect(imported.state).toEqual(palette);
    expect(
      imported.report.map(({ partId, outcome, placed, gate }) => [partId, outcome, placed, gate]),
    ).toEqual([
      ["ldraw:2865", "placed", [NINE_VOLT_STRAIGHT], []],
      ["ldraw:2878c02", "none", [], [NOT_RIDDEN, NOT_RIDDEN]],
    ]);
  }, 240_000);
});

const JUMPER_STEP = [
  "0 A jumper beside a plate, a step built for the stud intrusion test",
  "0 Name: my-jumper-step.ldr",
  "0 Author: lug-layout tests",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3794b.dat",
  "1 1 0 0 20 1 0 0 0 1 0 0 0 1 3023.dat",
  "",
].join("\n");

function onePartFile(name: string, part: string): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 One ${part}, a user's file built for the stud intrusion test`,
      `0 Name: ${name}`,
      "0 Author: lug-layout tests",
      "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
      `1 15 0 0 0 1 0 0 0 1 0 0 0 1 ${part}.dat`,
      "",
    ].join("\n"),
  );
}

it("refuses a held model where a stud off the stud lattice would push into another part, held or placed, and takes it where that stud mates or stays clear: a 2 x 2 plate over a user's jumper step, a jumper on the step's jumper, and a side-stud brick beside a brick", async () => {
  const { editor, backend, frame } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      const loader = bound.get(PART_BUNDLE_LOADER);
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(loader, servedConnectors(loader)));
    },
  );
  const step = await importUserFile(
    editor,
    "my-jumper-step.ldr",
    new TextEncoder().encode(JUMPER_STEP),
  );
  const plate = await importUserFile(editor, "my-plate.ldr", onePartFile("my-plate.ldr", "3022"));
  const jumper = await importUserFile(
    editor,
    "my-jumper.ldr",
    onePartFile("my-jumper.ldr", "15573"),
  );
  const sideStud = await importUserFile(
    editor,
    "my-side-stud.ldr",
    onePartFile("my-side-stud.ldr", "87087"),
  );
  const brick = await importUserFile(editor, "my-brick.ldr", onePartFile("my-brick.ldr", "3005"));
  const place = placer(editor, backend);
  await place(BASEPLATE, 0, 0);
  await place(step, 100, 100);
  await place(brick, 300, 100);
  editor.setPlacementMode("precise");
  const heldAt = async (item: string, x: number, z: number) => {
    await chosen(editor, item);
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    const placement = (await settledHover(editor, frame))?.placement;
    return {
      pose: [placement?.pose.x, placement?.pose.z, placement?.pose.yPlates],
      accepted: placement?.accepted,
      joints: placement?.joints,
      hits: placement?.hit ? `${placement.hit.partLabel} in ${placement.hit.placed.label}` : null,
    };
  };
  const theJumper = "Plate 1 x 2 with Groove with 1 Centre Stud in my-jumper-step.ldr";

  expect({
    plateOverTheJumper: await heldAt(plate, 100, 100),
    plateOnThePlateBesideIt: await heldAt(plate, 100, 80),
    jumperOnTheJumper: await heldAt(jumper, 100, 110),
    jumperHalfOnTheJumper: await heldAt(jumper, 110, 110),
    sideStudIntoTheBrick: await heldAt(sideStud, 290, 70),
    sideStudAwayFromTheBrick: await heldAt(sideStud, 290, 110),
  }).toEqual({
    plateOverTheJumper: { pose: [100, 100, 1], accepted: false, joints: 2, hits: theJumper },
    plateOnThePlateBesideIt: { pose: [100, 80, 1], accepted: true, joints: 2, hits: null },
    jumperOnTheJumper: { pose: [100, 120, 1], accepted: true, joints: 1, hits: null },
    jumperHalfOnTheJumper: { pose: [120, 120, 1], accepted: false, joints: 0, hits: theJumper },
    sideStudIntoTheBrick: {
      pose: [300, 80, 0],
      accepted: false,
      joints: 1,
      hits: "Brick 1 x 1 in my-brick.ldr",
    },
    sideStudAwayFromTheBrick: { pose: [300, 120, 0], accepted: true, joints: 1, hits: null },
  });
}, 180_000);

it("names the same model in a stud refusal however the world was reached: a user's side-stud brick held with its stud in two of the user's plates, and the user's brick held between two of the user's side studs, as built and after the model first by height, then x, z and turn is deleted and undone", async () => {
  const { editor, backend, frame } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) => {
      const loader = bound.get(PART_BUNDLE_LOADER);
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(loader, servedConnectors(loader)));
    },
  );
  const imported = (name: string, lines: ReadonlyArray<string>) =>
    importUserFile(editor, name, userRoadFile(name, lines));
  const plate = ["1 15 0 0 0 1 0 0 0 1 0 0 0 1 3024.dat"];
  const lowPlate = await imported("my-low-plate.ldr", plate);
  const pillar = await imported("my-pillar.ldr", plate);
  const tallPillar = await imported("my-tall-pillar.ldr", [
    ...plate,
    "1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3024.dat",
  ]);
  const lowerBridge = await imported("my-lower-bridge.ldr", [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3623.dat",
  ]);
  const upperBridge = await imported("my-upper-bridge.ldr", [
    "1 1 0 0 0 0 0 1 0 1 0 -1 0 0 3623.dat",
  ]);
  const sideStud = await imported("my-side-stud.ldr", ["1 15 0 0 0 1 0 0 0 1 0 0 0 1 87087.dat"]);
  const turnedSideStud = await imported("my-turned-side-stud.ldr", [
    "1 15 0 0 0 -1 0 0 0 1 0 0 0 -1 87087.dat",
  ]);
  const brick = await imported("my-brick.ldr", ["1 15 0 0 0 1 0 0 0 1 0 0 0 1 3005.dat"]);
  const place = placer(editor, backend);
  await place(BASEPLATE, 0, 0);
  editor.setPlacementMode("precise");
  await place(lowPlate, 300, 100);
  await place(pillar, 320, 100);
  editor.setPlacementMode("assist");
  await place(lowerBridge, 310, 90);
  editor.setPlacementMode("precise");
  await place(tallPillar, 290, 110);
  editor.setPlacementMode("assist");
  await place(upperBridge, 290, 110);
  await place(sideStud, 100, 80);
  await place(turnedSideStud, 100, 120);
  const hitBy = async (item: string, x: number, z: number) => {
    editor.setPlacementMode("precise");
    await chosen(editor, item);
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    const placement = (await settledHover(editor, frame))?.placement;
    editor.setPlacementMode("assist");
    const hit = placement?.hit;
    return {
      accepted: placement?.accepted,
      hits: hit ? `${hit.partLabel} in ${hit.placed.label}` : null,
    };
  };
  const shown = async () => ({
    poses: posesOf(editor),
    sideStudAgainstTheBridges: await hitBy(sideStud, 290, 70),
    brickBetweenTheSideStuds: await hitBy(brick, 90, 90),
  });
  const deletedAndUndone = (x: number, z: number) => {
    selectAt(editor, backend, x, z);
    editor.deleteSelection(0);
    editor.undo(0);
  };

  const asBuilt = await shown();
  deletedAndUndone(330, 90);
  deletedAndUndone(90, 70);
  const expected = {
    poses: asBuilt.poses,
    sideStudAgainstTheBridges: { accepted: false, hits: "Plate 1 x 3 in my-lower-bridge.ldr" },
    brickBetweenTheSideStuds: {
      accepted: false,
      hits: "Brick 1 x 1 with Stud on 1 Side in my-side-stud.ldr",
    },
  };
  expect([asBuilt, await shown()]).toEqual([expected, expected]);
}, 180_000);

it("names the selection by the keys the plan's issues use, and follows a placement moved into another chunk", async () => {
  const { editor, backend, container } = await startEditor([]);
  const plans = container.get(PLAN_SERVICE);
  const planId = plans.createPlan({
    name: "Hall",
    roomWidthMm: 4000,
    roomDepthMm: 4000,
    originChunkX: -2,
    originChunkZ: -2,
  });
  await placer(editor, backend)(BASEPLATE, 320, 320);
  editor.chooseItem(null);
  const issued = () =>
    plans.issues(planId).find((issue) => issue.placements.length === 1)?.placements ?? [];
  const before = issued();
  editor.selectPlacements(before);
  const selectedBefore = editor.selectedPlacements();
  editor.moveSelectionBy(CHUNK_LDU, 0, 0);
  const after = issued();

  expect({ before: selectedBefore, after: editor.selectedPlacements() }).toEqual({
    before,
    after,
  });
  expect(after[0]?.chunkKey).not.toBe(before[0]?.chunkKey);
});

const MY_PLAZA_MODULE = [
  "0 My plaza module",
  "0 Name: my-plaza-module.ldr",
  "0 Author: Siraj Chokshi's undo pass (lug-layout)",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 4 -40 -24 -20 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 1 60 -24 60 1 0 0 0 1 0 0 0 1 3003.dat",
  "1 14 -160 -24 140 1 0 0 0 1 0 0 0 1 3005.dat",
  "",
].join("\n");

function sheetKey(svg: string): string[] {
  const texts = sheetTexts(svg);
  const key = texts.slice(texts.indexOf("Table 1") + 1);
  const rows: string[] = [];
  for (let i = 0; key[i + 1] !== undefined && !key[i + 1]?.startsWith("Total:"); i += 3) {
    rows.push(`${key[i]} ${key[i + 2]}`);
  }
  return rows;
}

it("a placement keeps its number on the plan's sheet when a user's model is moved, a road plate is turned or moved, or a delete or a lift by my own plaza module is undone", async () => {
  const { editor, backend, container } = await startEditor(
    [],
    new BundleDirectoryFetcher(),
    [],
    (bound) =>
      bound
        .rebind(MODEL_IMPORTER)
        .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER))),
  );
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -1280, minZ: -1280, maxX: 1280, maxZ: 1280 });
  const cottage = await importUserFile(
    editor,
    "my-cottage.ldr",
    new TextEncoder().encode(MY_COTTAGE),
  );
  const plaza = await importUserFile(
    editor,
    "my-plaza-module.ldr",
    new TextEncoder().encode(MY_PLAZA_MODULE),
  );
  const place = placer(editor, backend);
  await place(cottage, -960, -960);
  await place(ROAD_STRAIGHT, -960, 320);
  await place(ROAD_PLATE, -320, 960);
  await place(BASEPLATE, 320, 320);
  editor.chooseItem(null);
  const reading = async () => {
    await supportChecked(editor);
    return sheetKey(container.get(PLAN_SHEET_SERVICE).printable(editor, planId));
  };
  const placed = await reading();

  selectAt(editor, backend, -960, -960);
  editor.moveSelectionBy(40, 0, 0);
  const moved = await reading();
  selectAt(editor, backend, -960, 320);
  editor.rotate(0);
  const turned = await reading();
  selectAt(editor, backend, -320, 960);
  editor.deleteSelection(0);
  editor.undo(0);
  const deleteUndone = await reading();
  selectAt(editor, backend, -960, 320);
  editor.moveSelectionBy(0, -40, 0);
  const roadMoved = await reading();
  const lift = await place(plaza, 320, 320);
  editor.chooseItem(null);
  editor.undo(0);
  const liftUndone = await reading();

  expect(placed).toEqual([
    "1 my-cottage.ldr",
    expect.stringMatching(/^2 44336p04 /u),
    expect.stringMatching(/^3 44336p01 /u),
    "4 3811 Baseplate 32 x 32, Green",
  ]);
  expect(lift).toEqual({ placements: 4, refusedClicks: 0, reason: null });
  expect({ moved, turned, deleteUndone, roadMoved, liftUndone }).toEqual({
    moved: placed,
    turned: placed,
    deleteUndone: placed,
    roadMoved: placed,
    liftUndone: placed,
  });
}, 180_000);

const OVAL_SEAM_LDU = 96 * STUD;
const BEFORE_OVAL_SEAM: LduRect = {
  minX: -140 * STUD,
  minZ: -96 * STUD,
  maxX: OVAL_SEAM_LDU,
  maxZ: 96 * STUD,
};
const AFTER_OVAL_SEAM: LduRect = {
  minX: OVAL_SEAM_LDU,
  minZ: -96 * STUD,
  maxX: 200 * STUD,
  maxZ: 96 * STUD,
};
const SEAM_MOVE = /Move (\d+) studs? toward "([^"]+)"/u;

it("judges a seam move for a selection of both loops of a double oval as one body: following the outer loop's row with both selected clears every seam, where the outer loop's own move would put the inner loop across it", async () => {
  const { editor, backend, container } = await startImportingEditor();
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable(BEFORE_OVAL_SEAM);
  plans.drawTable(AFTER_OVAL_SEAM);
  editor.chooseItem(blueprintId("double-oval", TRACK_SYSTEM));
  heldDetail(editor, backend, [0, 0]);
  editor.click(0, 0, 0);
  editor.chooseItem(null);
  const [inner, outer] = straightSides(editor)
    .filter(([z]) => z < 0)
    .toReversed();
  if (!inner || !outer) throw new Error("the double oval has no two straight sides");
  const seamMove = () => {
    const rows = plans.issues(planId).filter((issue) => issue.rule === "trackSeam");
    const move = SEAM_MOVE.exec(rows[0]?.message ?? "");
    return { rows: rows.length, studs: Number(move?.[1] ?? 0), toward: move?.[2] ?? null };
  };
  backend.aim(...outer[1]);
  editor.selectTrackPath(0, 0, "run");
  const outerAlone = seamMove();
  backend.aim(...inner[1]);
  editor.selectTrackPath(0, 0, "network");
  const bothLoops = seamMove();
  editor.moveSelectionBy(bothLoops.studs * STUD, 0, 0);
  const acrossAfterFollowing = plans
    .issues(planId)
    .filter((issue) => issue.rule === "trackSeam")
    .map((issue) => issue.message.split(" stands")[0]);

  expect(outerAlone).toEqual({ rows: 4, studs: 16, toward: "Table 2" });
  expect({ bothLoops, acrossAfterFollowing }).toEqual({
    bothLoops: { rows: 4, studs: 48, toward: "Table 2" },
    acrossAfterFollowing: [],
  });
}, 120_000);

const MINIFIG_LEGS = [
  "1 2 0 -40 0 0 0 -1 0 1 0 1 0 0 3815.dat",
  "1 2 0 -28 0 0 0 -1 0 1 0 1 0 0 3817.dat",
  "1 2 0 -28 0 0 0 -1 0 1 0 1 0 0 3816.dat",
];
const MINIFIG_TORSO_WITH_ARMS = [
  "1 1 0 -32 0 0 0 -1 0 1 0 1 0 0 973.dat",
  "1 1 0 -24 15.5 0 0 -1 -0.17 0.99 0 0.99 0.17 0 3819.dat",
  "1 1 0 -24 -15.5 0 0 -1 0.17 0.99 0 0.99 -0.17 0 3818.dat",
  "1 14 10 -6.13 23.66 0 -0.71 -0.71 -0.17 0.7 -0.7 0.99 0.12 -0.12 3820.dat",
  "1 14 10 -6.13 -23.66 0 -0.71 -0.71 0.17 0.7 -0.7 0.99 -0.12 0.12 3820.dat",
];
const LEGS_X = 320;
const LEGS_Z = 320;
const HIPS_TOP_PLATES = 4;
const HIP_PEGS = 2;

function userModelEditor() {
  return startEditor([], new BundleDirectoryFetcher(), [], (bound) => {
    const loader = bound.get(PART_BUNDLE_LOADER);
    const records = { read: (partId: string) => loader.readPartConnectors("standard", partId) };
    bound.rebind(MODEL_IMPORTER).toConstantValue(new InThreadModelImporter(loader, records));
  });
}

it("seats a user's own minifig torso with arms and hands on the user's own hips by both hip pegs, though the pegs reach into the torso's column and the arms hang beside the hips above them", async () => {
  const { editor, backend, frame } = await userModelEditor();
  const legs = await importUserFile(
    editor,
    "my-minifig-legs.ldr",
    userRoadFile("my-minifig-legs.ldr", MINIFIG_LEGS),
  );
  const torso = await importUserFile(
    editor,
    "my-minifig-torso.ldr",
    userRoadFile("my-minifig-torso.ldr", MINIFIG_TORSO_WITH_ARMS),
  );
  expect((await settledPlacer(editor, backend)(legs, LEGS_X, LEGS_Z)).reason).toBeNull();

  await chosen(editor, torso);
  backend.aim(LEGS_X, LEGS_Z);
  const seated = await vi.waitFor(
    async () => {
      editor.pointerMove(0, 0);
      const hover = await settledHover(editor, frame);
      if ((hover?.placement?.joints ?? 0) === 0) throw new Error(hover?.refusal ?? "unseated");
      return hover;
    },
    { timeout: 60_000, interval: 20 },
  );
  expect({
    refusal: seated?.refusal ?? null,
    accepted: seated?.placement?.accepted,
    yPlates: seated?.placement?.pose.yPlates,
    joints: seated?.placement?.joints,
  }).toEqual({ refusal: null, accepted: true, yPlates: HIPS_TOP_PLATES, joints: HIP_PEGS });
}, 180_000);

function tablePointer(clientX: number): PointerInput {
  return {
    pointerId: 1,
    touch: false,
    button: 0,
    clientX,
    clientY: 0,
    ndcX: 0,
    ndcY: 0,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    timeStampMs: 0,
    view: { left: 0, top: 0, right: 1, bottom: 1 },
  };
}

it("takes a table press through the input controller: over a drawn table's edge it publishes a resize cursor, inside it a move cursor, none once the tool is put down, and a drag from the edge resizes the table", async () => {
  const { editor, backend, container } = await startImportingEditor();
  const input = container.get(INPUT_CONTROLLER);
  const plans = container.get(PLAN_SERVICE);
  const tables = () =>
    (plans.plans().find((plan) => plan.id === plans.activePlanId())?.footprint.tables ?? []).map(
      ({ rect }) => rect,
    );
  const hover = (at: Ground): void => {
    backend.aim(...at);
    input.pointerMove(tablePointer(0));
  };
  const drag = (from: Ground, to: Ground): void => {
    hover(from);
    input.pointerDown(tablePointer(0));
    backend.aim(...to);
    input.pointerMove(tablePointer(40));
    input.pointerUp(tablePointer(40), false);
  };
  const leftEdge: Ground = [1285, 1700];
  const inside: Ground = [1700, 1700];
  editor.setTableTool(true);
  drag([1290, 1300], [2250, 2090]);
  const drawn = tables();
  hover(leftEdge);
  const overEdge = input.snapshot().tableCursor;
  hover(inside);
  const overInside = input.snapshot().tableCursor;
  drag(leftEdge, inside);
  const resized = tables();
  editor.setTableTool(false);

  expect(drawn).toHaveLength(1);
  expect({
    overEdge,
    overInside,
    putDown: input.snapshot().tableCursor,
    narrowed: (resized[0]?.width ?? Number.POSITIVE_INFINITY) < (drawn[0]?.width ?? 0),
  }).toEqual({ overEdge: "ew-resize", overInside: "move", putDown: null, narrowed: true });
}, 240_000);

async function copiesOverTheOrigin(
  editor: IEditor,
  backend: AimedBackend,
  frame: () => Promise<void>,
  item: string,
): Promise<boolean | null> {
  await chosen(editor, item);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  const hit = (await settledHover(editor, frame))?.placement?.hit;
  editor.chooseItem(null);
  return hit?.hasCopies ?? null;
}

it("counts a user's model's placed copies through place, delete, undo, redo, opening a world and the stud check that replaces the model, so a refusal names the overlapped copy by where it stands exactly when another copy is placed", async () => {
  const { editor, backend, frame, baseplate: plate } = await editorWithUsersBaseplate();
  const place = settledPlacer(editor, backend);
  const overTheFirst = () => copiesOverTheOrigin(editor, backend, frame, plate);
  await place(plate, 0, 0);
  const alone = await overTheFirst();
  await place(plate, 0, 1280);
  editor.chooseItem(null);
  const placed = await overTheFirst();
  selectAt(editor, backend, 0, 1280);
  editor.deleteSelection(0);
  const deleted = await overTheFirst();
  editor.undo(0);
  const undone = await overTheFirst();
  const two = (await editor.exportWorld()).bytes;
  editor.redo(0);
  const redone = await overTheFirst();
  const one = (await editor.exportWorld()).bytes;
  expect(await editor.importWorld(two)).toBe(true);
  const openedTwo = await overTheFirst();
  expect(await editor.importWorld(one)).toBe(true);
  const openedOne = await overTheFirst();
  const checking = await checkingImport(new BundleDirectoryFetcher(), PLAIN_MODULE_MODEL);
  const module = await importChecking(checking.editor);
  const placeChecking = placer(checking.editor, checking.backend);
  await placeChecking(module, 0, 0);
  await placeChecking(module, 4000, 0);
  checking.editor.chooseItem(null);
  const pendingChecks = checking.editor.snapshot().studChecks;
  checking.importer.release();
  await vi.waitFor(() => expect(checking.editor.snapshot().modelImport?.status).toBe("placeable"), {
    timeout: 60_000,
  });
  const overTheChecked = () =>
    copiesOverTheOrigin(checking.editor, checking.backend, checking.frame, module);
  const checkedTwo = await overTheChecked();
  selectAt(checking.editor, checking.backend, 4000, 0);
  checking.editor.deleteSelection(0);
  const checkedOne = await overTheChecked();

  expect({
    alone,
    placed,
    deleted,
    undone,
    redone,
    openedTwo,
    openedOne,
    pendingChecks,
    checkedTwo,
    checkedOne,
  }).toEqual({
    alone: false,
    placed: true,
    deleted: false,
    undone: true,
    redone: false,
    openedTwo: true,
    openedOne: false,
    pendingChecks: 1,
    checkedTwo: true,
    checkedOne: false,
  });
}, 240_000);

const SHOWCASE_CLICKED_BUTTON: KeyFocus = {
  kind: "control",
  role: "button",
  origin: "pointer",
  inDialog: false,
};
function pressKey(input: IInputController, key: string, focus: KeyFocus = LAYOUT_FOCUS): void {
  input.keyDown({
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    repeat: false,
    composing: false,
    timeStampMs: 0,
    focus,
  });
}

async function selectedUserBaseplate() {
  const { editor, backend, container } = await startImportingEditor();
  const baseplate = await importUserFile(
    editor,
    "my-baseplate.ldr",
    userRoadFile("my-baseplate.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]),
  );
  await placer(editor, backend)(baseplate, 0, 1280);
  editor.chooseItem(null);
  editor.selectAll();
  const selected = (): ReadonlyArray<string> =>
    (editor.snapshot().selection?.members ?? []).map((member) => member.item);
  const placements = (): number => editor.snapshot().placements;
  expect(selected()).toEqual([baseplate]);
  return {
    editor,
    input: container.get(INPUT_CONTROLLER),
    showcase: container.get(SHOWCASE),
    selected,
    placements,
  };
}

describe("the showcase view, through the input controller", () => {
  it("H turns the showcase view on, putting down a held tool, and H again turns it off", async () => {
    const { editor, input, showcase } = await selectedUserBaseplate();
    editor.chooseItem(TRACK_ITEM_ID);

    pressKey(input, "h");
    const on = { on: showcase.snapshot().on, mode: editor.snapshot().mode };
    pressKey(input, "h");

    expect({ on, off: showcase.snapshot().on }).toEqual({
      on: { on: true, mode: "select" },
      off: false,
    });
  }, 240_000);

  it("Esc leaves the showcase view and keeps the selection", async () => {
    const { input, showcase, selected } = await selectedUserBaseplate();
    const before = selected();

    pressKey(input, "h");
    pressKey(input, "Escape");

    expect({ on: showcase.snapshot().on, selected: selected() }).toEqual({
      on: false,
      selected: before,
    });
  }, 240_000);

  it("Delete in the showcase view deletes nothing", async () => {
    const { input, showcase, selected, placements } = await selectedUserBaseplate();
    const before = { selected: selected(), placements: placements() };

    pressKey(input, "h");
    pressKey(input, "Delete");

    expect({ on: showcase.snapshot().on, selected: selected(), placements: placements() }).toEqual({
      on: true,
      ...before,
    });
  }, 240_000);

  it("T in the showcase view doesn't pick up Draw track", async () => {
    const { editor, input, showcase } = await selectedUserBaseplate();

    pressKey(input, "h");
    pressKey(input, "t");

    expect({ on: showcase.snapshot().on, mode: editor.snapshot().mode }).toEqual({
      on: true,
      mode: "select",
    });
  }, 240_000);

  it("refuses a table press in the showcase view: B doesn't pick up the table tool and, even with the tool up, a drawn table's edge shows no resize cursor and a drag from it resizes nothing", async () => {
    const { editor, backend, container } = await startImportingEditor();
    const input = container.get(INPUT_CONTROLLER);
    const plans = container.get(PLAN_SERVICE);
    const tables = () =>
      (plans.plans().find((plan) => plan.id === plans.activePlanId())?.footprint.tables ?? []).map(
        ({ rect }) => rect,
      );
    const hover = (at: Ground): void => {
      backend.aim(...at);
      input.pointerMove(tablePointer(0));
    };
    const drag = (from: Ground, to: Ground): void => {
      hover(from);
      input.pointerDown(tablePointer(0));
      backend.aim(...to);
      input.pointerMove(tablePointer(40));
      input.pointerUp(tablePointer(40), false);
    };
    const leftEdge: Ground = [1285, 1700];
    editor.setTableTool(true);
    drag([1290, 1300], [2250, 2090]);
    const drawn = tables();

    pressKey(input, "h");
    pressKey(input, "b");
    const mode = editor.snapshot().mode;
    editor.setTableTool(true);
    hover(leftEdge);
    const cursor = input.snapshot().tableCursor;
    drag(leftEdge, [1700, 1700]);

    expect(drawn).toHaveLength(1);
    expect({ mode, cursor, tables: tables() }).toEqual({
      mode: "select",
      cursor: null,
      tables: drawn,
    });
  }, 240_000);

  it("Space in the showcase view stops a running train, even with the bar's Save picture button focused by a click, and saves no second picture", async () => {
    const sim = new InThreadSim();
    const { editor, backend, container, catalog } = await startEditor(
      [LOCOMOTIVE.slice(4)],
      new BundleDirectoryFetcher(),
      [],
      (bound) => {
        bound
          .rebind(MODEL_IMPORTER)
          .toConstantValue(new InThreadModelImporter(bound.get(PART_BUNDLE_LOADER)));
        bound.rebind(SIM_CLIENT).toConstantValue(sim);
      },
    );
    editor.chooseItem(TRACK_ITEM_ID);
    dragTrack(editor, backend, [-64 * STUD, 0], [64 * STUD, 0]);
    editor.chooseItem(null);
    await loadCatalogItem(catalog, LOCOMOTIVE);
    await settledPlacer(editor, backend)(LOCOMOTIVE, 0, 0);
    editor.chooseItem(null);
    const play = container.get(TRAIN_PLAY);
    const showcase = container.get(SHOWCASE);
    const input = container.get(INPUT_CONTROLLER);
    let pictures = 0;
    const shell: InputShell = {
      runShellCommand: () => {},
      savePicture: () => {
        pictures += 1;
      },
      overlayOpen: () => false,
      closeOverlay: () => {},
    };
    input.setShell(shell);
    await play.start();
    play.drive(TRAIN_SPEED_LDU_PER_S);
    sim.advance(THROUGH_TUNNEL_TICKS);
    play.chooseDriven(0);
    const moving = play.snapshot().speedLduPerS;

    pressKey(input, "h");
    input.run("save-picture", 0);
    pressKey(input, " ", SHOWCASE_CLICKED_BUTTON);

    expect(moving).toBeGreaterThan(0);
    expect({
      on: showcase.snapshot().on,
      target: play.snapshot().targetLduPerS,
      pictures,
    }).toEqual({ on: true, target: 0, pictures: 1 });
    play.stop();
  }, 240_000);
});
