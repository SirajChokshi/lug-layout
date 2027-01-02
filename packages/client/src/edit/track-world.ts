import {
  headroomInput,
  NO_HEADROOM,
  type HeadroomOwner,
  type HeadroomReport,
  type HeadroomSection,
  type HeadroomUnder,
} from "../plan/bridge-headroom.ts";
import type { HeadroomSpans } from "./track-drawing.ts";
import { attachRunJudge, carriedRunInput } from "./carried-run-input.ts";
import {
  type CarrierPose,
  type ClosureKernel,
  MODEL_SEGMENT,
  TRACK_SEGMENT,
  type CrossingOwner,
  ModelJobs,
  type LatticePose,
  LayerTable,
  resumableClearClosure,
  type ResumableClearClosure,
  type LevelCrossing,
  type NetworkMember,
  posedBoxBounds,
  type PlacedOutline,
  type PlanDelta,
  type PlanRegionContext,
  type PlateHeights,
  type RoadPlacement,
  type SnapShapes,
  SOLID_BOX_FLOATS,
  SOLID_MATRIX_FLOATS,
  type TrackChange,
  TrackClearance,
  type TrackEnd,
  WORLD_TRACK_FRAME,
} from "@brr/domain";
import { PLATE_LDU, composePose16 } from "@brr/math";
import {
  PLAN_SCENE_BACKEND,
  SCENE_BACKEND,
  type ChunkInstances,
  type IPlanSceneBackend,
  type ISceneBackend,
  type WorldBox,
} from "@brr/render";
import type { BundleIndex, PieceKind, TrackCatalog } from "@brr/schema/bundle";
import type { DerivedTrackPiece, ImportedTrack } from "@brr/import";
import type { Issue } from "@brr/schema/decode";
import type { TrackRecordV2 } from "@brr/schema/world";
import { inject, injectable } from "inversify";
import type { IConnectorTables } from "../connect/connector-tables.ts";
import { MODEL_TABLES } from "../tokens.ts";
import type { IModelTables } from "../layout/model-tables.ts";
import { HeldTrackTurns, type HeldTrackTurn } from "../connect/held-track-turn.ts";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import {
  heldPieces,
  heldRuns,
  latticeFrame,
  modelTrackEnds,
  type TrackInstances,
  openEndsAmong,
  placedCatalogSubParts,
  withPlacedTrackParts,
  type PlacedTrackSubPart,
  type FramedTrackPiece,
  type ModelTrackEnds,
} from "../connect/model-track-ends.ts";
import type { PlanTrackSource } from "../plan/plan-producer.ts";
import type { ILaidTrack } from "../layout/layout-track-network.ts";
import { isLayoutPending, type LayoutLink } from "../layout/layout-link.ts";
import {
  ModelTrackFrames,
  modelTrackFrameInput,
  type ModelTrackFrameInput,
} from "./model-track-frame.ts";
import type { SupportVerdicts } from "../plan/plan-service.ts";
import {
  CONNECTOR_TABLES,
  LAID_TRACK,
  LAYOUT_CLOSURES,
  LAYOUT_LINK,
  PLACEABLE_CATALOG,
  RAIL_YARD,
  SNAP_SHAPES,
} from "../tokens.ts";
import {
  NO_SKIP,
  PartClash,
  PosedPlaceable,
  clashOut,
  type ClashOut,
  type SolidKernel,
} from "../trains/part-clash.ts";
import { RailTrack, type RailCarrier } from "../trains/rail-track.ts";
import type { IRailYard } from "../trains/rail-yard.ts";
import { CrossingRamps, type RampPartFacts, type SuggestedCrossing } from "./crossing-ramps.ts";
import type { CrossingCheckInput } from "./crossing-check.ts";
import type { Placeable } from "./placeable.ts";
import type { PlanReach } from "./plan-reach.ts";
import type {
  CarriedTrackParts,
  LayerVisibility,
  PlacedModels,
  LevelHold,
  PlacedModel,
  PlanPose,
  RebuildReport,
} from "./placed-chunks.ts";
import {
  TrackDrawing,
  withTopsMirror,
  writePieceSolidMatrix,
  type KitPart,
  type PlanPieceSource,
  type TrackRoom,
  type ModelMeets,
  type LowClearance,
  type LaidTrackPose,
  type PlacedTrackPiece,
  type PlayTrack,
  type TrackBlock,
  type TrackCarrier,
  type TrackEndView,
  type TrackRouteView,
  type UnsupportedPiece,
} from "./track-drawing.ts";
import type { PiecePose } from "./group-transform.ts";
import { ModelBands } from "./model-bands.ts";
import { planLevelGlyph, planPartGlyph, planPartLines } from "./plan-part-lines.ts";
import type { SupportBand } from "./track-bands.ts";
import { OBSTACLE_RECT_FLOATS, solidRectsIn, withStanding } from "./track-obstacles.ts";
import {
  TrackSupport,
  surfaceStudsOf,
  undersideOf,
  type TrackStuds,
  type TrackUnderside,
} from "./track-support.ts";

import { BuilderPaint } from "../contributors/builder-paint.ts";
const RUN_INPUTS_PER_MODEL = 256;

export interface TrackUnsupportedView {
  readonly pieces: number;
  readonly block: TrackBlock | null;
  readonly tilted: number;
}

export interface GroupModelTrack {
  readonly placeable: Placeable;
  readonly pose: LatticePose;
}

export interface GroupPieceTrack {
  readonly piece: number;
  readonly pose: PiecePose;
  readonly yPlates: number;
  readonly rise: number;
}

export interface TrackLowClearanceView {
  readonly pieces: number;
  readonly needPlates: number;
  readonly hasPlates: number;
  readonly train: string;
}

export interface LowClearanceRows {
  readonly laid: ReadonlyMap<number, PlateHeights>;
  readonly carriers: ReadonlyMap<number, PlateHeights>;
}

export interface RaisedTrackRows {
  readonly laid: ReadonlyMap<number, number>;
  readonly carriers: ReadonlyMap<number, number>;
}

export interface ModelTrackCounts {
  readonly pieces: number;
  readonly runFrame: number;
  readonly offField: number;
  readonly unanchored: number;
  readonly derived: number;
}

interface CrossingRampView {
  readonly part: string;
  readonly title: string;
  readonly count: number;
  readonly placed: number;
  readonly lowEdgeLdu: number;
  readonly highEdgeLdu: number;
  readonly runLdu: number;
}

export interface CrossingView {
  readonly tracks: number;
  readonly roadwayCells: number;
  readonly ramps: ReadonlyArray<CrossingRampView>;
  readonly suggested: number;
  readonly placed: number;
  readonly studMates: number;
  readonly railTopLdu: number | null;
  readonly frame: WorldBox;
}

export interface PlayRails {
  readonly track: PlayTrack | null;
  readonly carriers: ReadonlyArray<RailCarrier>;
  readonly layers: Uint16Array;
}

export interface StoredModel {
  readonly placeable: Placeable;
  readonly pose: CarrierPose;
}

export interface UnsupportedTrack {
  readonly laid: SupportVerdicts;
  readonly carriers: SupportVerdicts;
}

export type TrackBundle = Pick<
  BundleIndex,
  "trackCatalog" | "trackShapes" | "trackBrushes" | "levelCrossing" | "compiler"
>;

interface CrossingInputs {
  readonly ramps: CrossingRamps;
  readonly roads: ReadonlyArray<RoadPlacement>;
  readonly pieces: ReadonlyArray<PlacedTrackPiece>;
}

export interface TrackOwners {
  readonly laid: ReadonlySet<number>;
  readonly carriers: ReadonlySet<number>;
}

interface CarriedPlanPieces extends PlanPieceSource {
  pieces: ReadonlyArray<FramedTrackPiece>;
}

export interface ITrackWorld extends PlanTrackSource {
  start(bundle: TrackBundle, placed: PlacedModels): void;
  setRoads(roads: ReadonlyArray<RoadPlacement>): void;
  loadSupport(): Promise<void> | null;
  support(): TrackSupport | null;
  drawing(): TrackDrawing | null;
  laidInstances(): ChunkInstances | null;
  pieceCatalog(): TrackCatalog["pieces"];
  modelTrackKinds(placeable: Placeable): ReadonlyArray<readonly [ModelTrackKind, number]>;
  requestPieceMeshes(): void;
  requestLaidMeshes(): void;
  apply(change: TrackChange): RebuildReport;
  applyData(change: TrackChange): () => RebuildReport;
  finishDeferredEdits(): void;
  usePaint(paint: BuilderPaint): RebuildReport;
  showLayers(visibility: LayerVisibility): RebuildReport;
  syncModelTrack(): boolean;
  setTrackOwners(ownerOf: (model: PlacedModel) => number | undefined, settle: () => void): void;
  solidsAwaited(): boolean;
  solidsArrived(): void;
  modelTrack(placeable: Placeable): ModelTrackEnds | null;
  loadModelTrack(placeable: Placeable): Promise<void>;
  releaseStagedTracks(spent: (id: string) => boolean): void;
  groupTrackEnds(
    models: ReadonlyArray<GroupModelTrack>,
    pieces: ReadonlyArray<GroupPieceTrack>,
  ): ReadonlyArray<TrackEnd>;
  withoutLaid<T>(pieces: ReadonlySet<number>, during: () => T): T;
  settleGraph(): boolean;
  heldTrackTurn(placeable: Placeable, rot: number): HeldTrackTurn | null;
  trackSeat(
    placeable: Placeable,
    x: number,
    z: number,
    yPlates: number,
    rot: number,
    cells: number,
    out: Int32Array,
  ): boolean;
  heldClash(
    placeable: Placeable,
    pose: LatticePose,
    part: KitPart,
    xStuds: number,
    zStuds: number,
    heading: number,
    yPlates: number,
    out: ClashOut,
  ): void;
  carriedParts(placeable: Placeable): ReadonlySet<number>;
  carriedTrackAt(placeable: Placeable, at: PlanPose): CarriedTrackParts | null;
  carriedRoom(
    placeable: Placeable,
    at: PlanPose,
    regions: ReadonlyArray<PlanRegionContext>,
  ): TrackRoom | null;
  carriedInstances(placeable: Placeable): ReadonlySet<number> | null;
  carriedModels(): ReadonlyArray<PlacedModel>;
  carriedRange(model: PlacedModel): readonly [number, number] | null;
  carriedJoins(
    models: ReadonlyArray<PlacedModel>,
    laidWithThem: ReadonlyArray<number>,
  ): ModelTrackJoins;
  exactLayerParts(model: PlacedModel): ReadonlySet<number>;
  aimedLayerTop(
    model: PlacedModel,
    ray: Float64Array,
    groundX: number,
    groundZ: number,
    out: Float64Array,
    holds?: LevelHold | null,
  ): boolean;
  carrierOf(piece: number): PlacedModel | null;
  modelCounts(): ModelTrackCounts;
  playRails(): PlayRails;
  railsLaidAs(
    records: ReadonlyArray<TrackRecordV2>,
    models: ReadonlyArray<StoredModel>,
  ): RailTrack | null;
  invalidateObstacles(): void;
  modelsAdded(added: ReadonlyArray<PlacedModel>): void;
  setObstacles(): void;
  ensureObstacles(): void;
  measureSupport(): void;
  unsupported(): UnsupportedTrack;
  unsupportedCount(): number | null;
  unsupportedAmong(pieces: ReadonlySet<number>): TrackUnsupportedView | null;
  measureClearance(): LowClearanceRows | null;
  headroom(): HeadroomReport;
  pendingHeadroom(): HeadroomReport;
  raisedTrack(): RaisedTrackRows;
  trackOverRoad(): TrackOwners;
  lowClearanceCount(): number | null;
  lowClearanceAmong(pieces: ReadonlySet<number>): TrackLowClearanceView | null;
  refreshCrossings(): void;
  crossingCheckInput(): CrossingCheckInput | null;
  crossingOwners(pieces: ReadonlyArray<number>): ReadonlyArray<CrossingOwner>;
  crossings(): ReadonlyArray<SuggestedCrossing>;
  crossingViews(): ReadonlyArray<CrossingView>;
  crossingOutlines(): ReadonlyArray<PlacedOutline>;
  crossingRampPart(part: string): RampPartFacts | null;
  restore(records: ReadonlyArray<TrackRecordV2>): ReadonlyArray<Issue>;
  adoptRestored(): void;
  records(): TrackRecordV2[];
  laidPoses(): ReadonlyArray<LaidTrackPose>;
  routes(): ReadonlyArray<TrackRouteView>;
  openEnds(): ReadonlyArray<TrackEndView>;
  closedCircuits(): number;
}

interface MeasuredSupport {
  readonly track: TrackDrawing;
  readonly version: number;
  readonly support: TrackSupport | null;
  layout: number;
  readonly bottom: number;
  readonly top: number;
}

export const NOTHING_REBUILT: RebuildReport = { chunks: 0, instances: 0, studs: 0 };
export const nothingToDraw = (): RebuildReport => NOTHING_REBUILT;
const CROSSING_FRAME_RISE_LDU = 24;
const NO_CROSSING_PIECES: ReadonlyArray<PlacedTrackPiece> = [];

function crossingFrame(
  { tracks }: LevelCrossing,
  pieces: ReadonlyArray<PlacedTrackPiece>,
): WorldBox {
  let minX = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  for (const track of tracks) {
    const piece = pieces[track];
    if (!piece) continue;
    const { bounds } = piece.outline;
    minX = Math.min(minX, bounds.minX);
    minZ = Math.min(minZ, bounds.minZ);
    maxX = Math.max(maxX, bounds.maxX);
    maxZ = Math.max(maxZ, bounds.maxZ);
    minY = Math.min(minY, piece.bedLdu);
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
  return { minX, minY, minZ, maxX, maxY: minY + CROSSING_FRAME_RISE_LDU, maxZ };
}
const NO_TRACK_PARTS: ReadonlySet<number> = new Set();
const NO_IDS: ReadonlySet<number> = new Set();
const NO_LAID_MEMBERS: ReadonlyArray<NetworkMember> = [];
const NO_LAYERS = new Uint16Array(0);
const NO_CARRIED_JOINS: ModelTrackJoins = { ends: 0, joins: 0, carriers: [], laidTrack: false };

export interface ModelTrackJoins {
  readonly ends: number;
  readonly joins: number;
  readonly carriers: ReadonlyArray<PlacedModel>;
  readonly laidTrack: boolean;
}

const ALL_HELD: SupportVerdicts = { notHeld: NO_IDS, unmeasured: NO_IDS };
export type ModelTrackKind = PieceKind | "unknown";

interface TrackKindIndex {
  readonly catalog: TrackCatalog;
  readonly derived: number;
  readonly partCount: number;
  readonly kindOf: ReadonlyMap<string, PieceKind>;
  readonly carried: ReadonlyMap<string, ReadonlyArray<ModelTrackKind>>;
  readonly unknown: ReadonlySet<string>;
}

function carriedKinds(
  placed: ReadonlyArray<Pick<PlacedTrackSubPart, "partId" | "catalogPart">>,
  kindOf: ReadonlyMap<string, PieceKind>,
): ReadonlyMap<string, ReadonlyArray<ModelTrackKind>> {
  const carried = new Map<string, ModelTrackKind[]>();
  for (const { partId, catalogPart } of placed) {
    if (kindOf.has(partId)) continue;
    const kind = kindOf.get(catalogPart) ?? "unknown";
    const kinds = carried.get(partId);
    if (kinds) kinds.push(kind);
    else carried.set(partId, [kind]);
  }
  return carried;
}

function riddenTrack(row: ImportedTrack["parts"][number]): boolean {
  return (row.gate ?? []).some((end) => end.riders.length > 0);
}

const ALL_HELD_TRACK: UnsupportedTrack = { laid: ALL_HELD, carriers: ALL_HELD };
const TRACK_SUPPORT_TABLES = "track-drawing-kit";
const UNPLACED_MATRIX_FLOATS = 12;
const NO_PLACED_MODELS: PlacedModels = { models: () => [], version: 0 };

type ImportedTrackContent = ReturnType<IPlaceableCatalog["importedTrack"]>;

interface ModelTrackInputs {
  readonly instances: TrackInstances;
  readonly catalog: TrackCatalog;
  readonly imported: ImportedTrackContent;
}

@injectable()
export class TrackWorld implements ITrackWorld {
  private bundle: TrackBundle | null = null;
  private trackCatalog: TrackCatalog | null = null;
  private placed: PlacedModels = NO_PLACED_MODELS;
  private roads: ReadonlyArray<RoadPlacement> = [];
  private track: TrackDrawing | null = null;
  private readonly carriedPlan: CarriedPlanPieces = {
    pieces: [],
    catalogIndex(index: number) {
      return this.pieces[index]?.catalogIndex ?? 0;
    },
    pose(index: number) {
      const piece = this.pieces[index];
      if (!piece) throw new Error(`no carried track piece ${index}`);
      return piece.placement;
    },
    offset: () => WORLD_TRACK_FRAME,
  };
  private pendingRestored: TrackDrawing | null = null;
  private paint = new BuilderPaint();
  private readonly modelTracks = new Map<string, Map<ImportedTrackContent, ModelTrackEnds>>();
  private readonly stagedTracks = new Map<string, ModelTrackInputs>();
  private kindIndex: TrackKindIndex | null = null;
  private derived: ReadonlyArray<DerivedTrackPiece> = [];
  private libraryPlaced: ReadonlyArray<PlacedTrackSubPart> = [];
  private derivedCatalog: TrackCatalog | null = null;
  private readonly carriedPartSets = new WeakMap<ModelTrackEnds, ReadonlySet<number>>();
  private readonly heldTurns = new WeakMap<ModelTrackEnds, HeldTrackTurns>();
  private readonly exactTrackParts = new WeakMap<ModelTrackEnds, ReadonlySet<number>>();
  private readonly runInputs = new WeakMap<
    ModelTrackEnds,
    Map<string, ReturnType<typeof carriedRunInput>>
  >();
  private heldTrackModels: ReadonlyArray<PlacedModel> = [];
  private readonly heldRanges = new Map<PlacedModel, readonly [number, number]>();
  private readonly exactLayers = new Map<PlacedModel, ReadonlySet<number>>();
  private layoutVersion = 0;
  private obstaclesVersion = -1;
  private obstaclesTrains = -1;
  private trackSupport: TrackSupport | null = null;
  private supportMeasured: MeasuredSupport | null = null;
  private supportLoading = false;
  private unsupportedTrack: ReadonlyArray<UnsupportedPiece> | null = null;
  private supportVerdicts: UnsupportedTrack = ALL_HELD_TRACK;
  private lowTrack: ReadonlyArray<LowClearance> | null = null;
  private headroomCache: {
    readonly spans: HeadroomSpans;
    readonly roads: ReadonlyArray<RoadPlacement>;
    readonly models: ReadonlyArray<PlacedModel>;
    readonly input: Float64Array;
    gaps: Float64Array | null;
    report: HeadroomReport | null;
  } | null = null;
  private unidentifiedHeadroom: HeadroomReport | null = null;
  private crossingRamps: CrossingRamps | null = null;
  private suggested: ReadonlyArray<SuggestedCrossing> = [];
  private suggestedViews: ReadonlyArray<CrossingView> | null = null;
  private crossingInputs: CrossingInputs | null = null;
  private readonly rampClearances = new Map<
    string,
    { readonly track: TrackDrawing; readonly clearance: TrackClearance }
  >();
  private countedModels: PlacedModels | null = null;
  private countedVersion = -1;
  private counts: ModelTrackCounts | null = null;
  private readonly modelBands = new ModelBands((model) => this.carriedParts(model.placeable));
  private readonly posedPiece = {
    count: 1,
    partIndex: new Int32Array(1),
    matrices: new Float64Array(SOLID_MATRIX_FLOATS),
    boxes: new Float64Array(SOLID_BOX_FLOATS),
    bounds: new Float64Array(SOLID_BOX_FLOATS),
  };
  private readonly posedModel = new PosedPlaceable();
  private readonly clashed = clashOut();
  private clash: PartClash | null = null;
  private awaitingSolids = false;
  private trackOwnerOf: (model: PlacedModel) => number | undefined = () => undefined;
  private settleTrackOwners: () => void = () => undefined;
  private visibility: LayerVisibility = LayerTable.base;
  private laidMembers: ReadonlyArray<NetworkMember> = NO_LAID_MEMBERS;
  private laidSyncOwed = false;
  private readonly owedTrackChunks = new Set<number>();

  constructor(
    @inject(SCENE_BACKEND)
    private readonly backend: Pick<ISceneBackend, "setChunk" | "deleteChunk">,
    @inject(PLACEABLE_CATALOG)
    private readonly catalog: Pick<
      IPlaceableCatalog,
      "parts" | "colors" | "requestMeshes" | "importedTrack" | "partSolids" | "baked"
    >,
    @inject(CONNECTOR_TABLES) private readonly connectorTables: Pick<IConnectorTables, "load">,
    @inject(MODEL_TABLES)
    private readonly modelTables: Pick<IModelTables, "addJobProvider" | "prebuilt" | "tables">,
    @inject(RAIL_YARD)
    private readonly railYard: Pick<IRailYard, "standingFootprints" | "trainsVersion">,
    @inject(PLAN_SCENE_BACKEND)
    private readonly plan: Pick<
      IPlanSceneBackend,
      "setPartLines" | "setPartGlyph" | "setLevelGlyph" | "setPaintColors"
    >,
    @inject(SNAP_SHAPES) private readonly shapes: SnapShapes,
    @inject(LAID_TRACK) private readonly laidTrack: ILaidTrack,
    @inject(LAYOUT_LINK) private readonly solids: SolidKernel & LayoutLink,
    @inject(LAYOUT_CLOSURES) private readonly closureKernel: ClosureKernel,
  ) {
    modelTables.addJobProvider((jobs, placeable) => {
      const known = this.trackCatalog;
      if (!known) return false;
      const inputs = this.trackInputs(placeable as Placeable, known);
      modelTrackEnds(jobs, inputs.instances, this.catalog.parts(), inputs.catalog);
      this.stagedTracks.set(placeable.id, inputs);
      return true;
    });
  }

  private readonly trackSeats = new ModelTrackFrames();

  private clearClosure: ReturnType<typeof resumableClearClosure> | null = null;

  private readonly closureEngine = (): ResumableClearClosure => {
    if (this.clearClosure === null) {
      const engine = resumableClearClosure(this.closureKernel);
      this.clearClosure = withTopsMirror(engine, (tops) => engine.mirrored(tops));
    }
    return this.clearClosure;
  };

  start(bundle: TrackBundle, placed: PlacedModels): void {
    this.rampClearances.clear();
    this.modelBands.clear();
    this.trackSeats.forget();
    this.bundle = bundle;
    this.trackCatalog = bundle.trackCatalog;
    this.libraryPlaced = placedCatalogSubParts(bundle.trackCatalog);
    this.placed = placed;
    this.track = this.newDrawing(bundle);
    this.laidSyncOwed = false;
    this.owedTrackChunks.clear();
    this.joinWorldNetwork(this.track);
    this.syncLaidTrack();
    this.catalog.parts().forEach((part, index) => {
      const lines = planPartLines(part, bundle.trackCatalog.pieces);
      if (!lines) {
        const level = planLevelGlyph(part);
        if (level) this.plan.setLevelGlyph(index, level);
        return;
      }
      this.plan.setPartLines(index, lines);
      const glyph = planPartGlyph(part);
      if (glyph) this.plan.setPartGlyph(index, glyph.sprite, glyph.outline);
    });
    this.crossingRamps = new CrossingRamps(
      bundle.levelCrossing,
      this.catalog.parts(),
      (count, ask) => this.solids.askEach(count, ask),
    );
  }

  setRoads(roads: ReadonlyArray<RoadPlacement>): void {
    this.roads = roads;
  }

  loadSupport(): Promise<void> | null {
    const track = this.track;
    if (!track || this.supportLoading) return null;
    this.supportLoading = true;
    const kit = track.supportParts();
    const tables: Pick<Placeable, "id" | "partTransforms"> = {
      id: TRACK_SUPPORT_TABLES,
      partTransforms: {
        count: kit.length,
        partIndex: kit.map((part) => part.partIndex),
        matrices: new Float64Array(kit.length * UNPLACED_MATRIX_FLOATS),
      },
    };
    return this.connectorTables.load(tables).then(
      (loaded) => {
        const parts = this.catalog.parts();
        const undersides = new Map<number, TrackUnderside>();
        const studs = new Map<number, TrackStuds>();
        for (const { catalogIndex, partIndex } of kit) {
          const table = loaded.tables[partIndex];
          const part = parts[partIndex];
          if (!table || !part) continue;
          undersides.set(catalogIndex, undersideOf(table, part.boundsMin[1]));
          const surface = this.studSurfaceY(catalogIndex);
          if (surface !== null) {
            studs.set(catalogIndex, surfaceStudsOf(table, surface, this.shapes));
          }
        }
        this.supportLoading = false;
        this.trackSupport = new TrackSupport(undersides, studs);
        this.track?.setSupport(this.trackSupport);
      },
      (error: unknown) => {
        this.supportLoading = false;
        throw error;
      },
    );
  }

  private studSurfaceY(catalogIndex: number): number | null {
    const piece = this.bundle?.trackCatalog.pieces[catalogIndex];
    const shape = this.bundle?.trackShapes.find((candidate) => candidate.piece === piece?.id);
    return shape?.studSurface?.y ?? null;
  }

  support(): TrackSupport | null {
    return this.trackSupport;
  }

  drawing(): TrackDrawing | null {
    return this.track;
  }

  laidInstances(): ChunkInstances | null {
    return this.track?.laidInstances(this.visibility) ?? null;
  }

  pieceCatalog(): TrackCatalog["pieces"] {
    return this.trackCatalog?.pieces ?? [];
  }

  modelTrackKinds(placeable: Placeable): ReadonlyArray<readonly [ModelTrackKind, number]> {
    const catalog = this.trackCatalog;
    if (!catalog) return [];
    const parts = this.catalog.parts();
    if (
      this.kindIndex === null ||
      this.kindIndex.catalog !== catalog ||
      this.kindIndex.derived !== this.derived.length ||
      this.kindIndex.partCount !== parts.length
    ) {
      const kindOf = new Map<string, PieceKind>();
      for (const piece of [...catalog.pieces, ...this.derived]) kindOf.set(piece.part, piece.kind);
      for (const part of parts) {
        const kind = kindOf.get(part.id);
        if (kind === undefined) continue;
        for (const old of part.movedFrom ?? []) if (!kindOf.has(old)) kindOf.set(old, kind);
      }
      this.kindIndex = {
        catalog,
        derived: this.derived.length,
        partCount: parts.length,
        kindOf,
        carried: carriedKinds(this.libraryPlaced, kindOf),
        unknown: new Set(parts.flatMap((part) => (part.role === "track" ? [part.id] : []))),
      };
    }
    const imported = this.catalog.importedTrack(placeable);
    const kindOf = new Map(this.kindIndex.kindOf);
    for (const row of imported?.parts ?? []) {
      if (row.piece !== undefined && riddenTrack(row) && !kindOf.has(row.partId)) {
        kindOf.set(row.partId, row.piece.kind);
      }
    }
    const carried = imported
      ? carriedKinds([...this.libraryPlaced, ...imported.placed], kindOf)
      : this.kindIndex.carried;
    const unknown = new Set(this.kindIndex.unknown);
    for (const row of imported?.parts ?? []) if (riddenTrack(row)) unknown.add(row.partId);
    const counts = new Map<ModelTrackKind, number>();
    const add = (kind: ModelTrackKind): void => {
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    };
    const instances = placeable.partTransforms;
    for (let i = 0; i < instances.count; i++) {
      const id = parts[instances.partIndex[i] ?? -1]?.id;
      if (id === undefined) continue;
      const kind = kindOf.get(id);
      const inner = carried.get(id);
      if (kind !== undefined) add(kind);
      else if (inner !== undefined) for (const each of inner) add(each);
      else if (unknown.has(id)) add("unknown");
    }
    for (const pair of imported?.paired ?? []) add(kindOf.get(pair.catalogPart) ?? "unknown");
    return [...counts];
  }

  requestPieceMeshes(): void {
    const track = this.track;
    if (track) this.catalog.requestMeshes(track.pieceParts().map((kit) => kit.partIndex));
  }

  requestLaidMeshes(): void {
    const track = this.track;
    if (track) this.catalog.requestMeshes(track.laidPieceParts().map((kit) => kit.partIndex));
  }

  apply(change: TrackChange): RebuildReport {
    return this.applyData(change)();
  }

  applyData(change: TrackChange): () => RebuildReport {
    const track = this.track;
    if (!track || change.lift.length + change.lay.length === 0) return nothingToDraw;
    const chunks = new Set<number>();
    try {
      track.applyTrack(change, chunks);
      this.syncLaidTrack();
    } catch (error) {
      if (isLayoutPending(error)) {
        this.laidSyncOwed = true;
        for (const chunk of chunks) this.owedTrackChunks.add(chunk);
      }
      throw error;
    }
    return () => {
      try {
        return this.redraw(track, [...chunks]);
      } catch (error) {
        if (isLayoutPending(error) && this.track === track) {
          for (const chunk of chunks) this.owedTrackChunks.add(chunk);
        }
        throw error;
      }
    };
  }

  finishDeferredEdits(): void {
    if (this.laidSyncOwed) this.syncLaidTrack();
    const track = this.track;
    if (track && this.owedTrackChunks.size > 0) {
      this.redraw(track, [...this.owedTrackChunks]);
      this.owedTrackChunks.clear();
    }
  }

  usePaint(paint: BuilderPaint): RebuildReport {
    this.paint = paint;
    this.plan.setPaintColors(paint.indices());
    const track = this.track;
    if (!track) return NOTHING_REBUILT;
    track.usePaint(paint);
    return this.redraw(track, track.chunkKeys());
  }

  showLayers(visibility: LayerVisibility): RebuildReport {
    const track = this.track;
    const before = this.visibility;
    this.visibility = visibility;
    if (!track) return NOTHING_REBUILT;
    this.showTrackLabelLayers(track);
    for (let piece = 0; piece < track.pieceCount; piece++) {
      const layer = track.pieceLayer(piece);
      if (before.isHidden(layer) !== visibility.isHidden(layer)) {
        return this.redraw(track, track.chunkKeys());
      }
    }
    return NOTHING_REBUILT;
  }

  private showTrackLabelLayers(track: TrackDrawing): void {
    let held = 0;
    for (const [, end] of this.heldRanges.values()) held = Math.max(held, end);
    const hiddenHeld = new Uint8Array(held);
    for (const [model, [first, end]] of this.heldRanges) {
      const { handle } = model;
      if (!handle.live || this.visibility.isHidden(handle.layer)) hiddenHeld.fill(1, first, end);
    }
    track.showLabelLayers(this.visibility, hiddenHeld);
  }

  private redraw(track: TrackDrawing, keys: ReadonlyArray<number>): RebuildReport {
    let instances = 0;
    let studs = 0;
    for (const key of keys) {
      const chunk = track.chunkInstances(key, this.visibility);
      if (!chunk) {
        this.backend.deleteChunk(key);
        continue;
      }
      this.backend.setChunk(key, chunk);
      instances += chunk.count;
      studs += chunk.studs.count;
    }
    return { chunks: keys.length, instances, studs };
  }

  private syncLaidTrack(): void {
    this.laidSyncOwed = true;
    this.laidMembers = this.track?.laidMembers() ?? NO_LAID_MEMBERS;
    this.laidTrack.syncLaid(this.laidMembers);
    this.laidSyncOwed = false;
  }

  syncModelTrack(): boolean {
    const drawing = this.track;
    if (!drawing) return false;
    const carrying = this.placed.models().filter((model) => {
      const track = this.modelTrack(model.placeable);
      if (!track) return false;
      const { pieces, runs, unverified, unidentified } = track;
      return pieces.length + runs.length + unverified.length + unidentified.length > 0;
    });
    const unchanged =
      carrying.length === this.heldTrackModels.length &&
      carrying.every((model, i) => model === this.heldTrackModels[i]);
    if (unchanged) return false;
    const previous = this.heldTrackModels;
    this.heldTrackModels = carrying;
    try {
      this.syncCarrying(drawing, carrying);
    } catch (error) {
      this.heldTrackModels = previous;
      throw error;
    }
    return true;
  }

  private syncCarrying(drawing: TrackDrawing, carrying: ReadonlyArray<PlacedModel>): void {
    this.heldRanges.clear();
    this.exactLayers.clear();
    const held: FramedTrackPiece[] = [];
    const carriers: TrackCarrier[] = [];
    let nextRunFrame = WORLD_TRACK_FRAME.id + 1;
    for (const model of carrying) {
      const track = this.modelTrack(model.placeable);
      if (!track) continue;
      const { x, z, yPlates, rot } = model.handle;
      const frame = latticeFrame(x, z, rot);
      const first = held.length;
      if (frame) {
        held.push(
          ...heldPieces(track, frame, yPlates),
          ...heldRuns(track, frame, yPlates, nextRunFrame),
        );
        nextRunFrame += track.runs.length;
      }
      if (held.length > first) {
        this.heldRanges.set(model, [first, held.length]);
        const exact = new Set<number>();
        for (let k = first; k < held.length; k++) {
          const piece = held[k];
          if (piece && drawing.hasStudSurface(piece.catalogIndex)) exact.add(piece.instance);
        }
        if (exact.size > 0) this.exactLayers.set(model, exact);
      }
      carriers.push({
        model,
        layer: model.handle.layer,
        held: held.length - first,
        unverified: track.unverified,
        unidentified: track.unidentified,
      });
    }
    drawing.syncHeld(held, carriers);
    this.showTrackLabelLayers(drawing);
  }

  groupTrackEnds(
    models: ReadonlyArray<GroupModelTrack>,
    pieces: ReadonlyArray<GroupPieceTrack>,
  ): ReadonlyArray<TrackEnd> {
    const ends: TrackEnd[] = [];
    for (const { placeable, pose } of models) {
      const track = this.modelTrack(placeable);
      const frame = track ? latticeFrame(pose.x, pose.z, pose.rot) : null;
      if (!track || !frame) continue;
      for (const end of track.openEnds) {
        if (end.frame.id !== WORLD_TRACK_FRAME.id) continue;
        ends.push({
          pose: composePose16(frame, end.pose),
          yPlates: pose.yPlates + end.yPlates,
          frame: WORLD_TRACK_FRAME,
        });
      }
    }
    const drawing = this.track;
    if (drawing) {
      for (const { piece, pose, yPlates, rise } of pieces) {
        if (pose.runFrame) continue;
        ends.push(...drawing.pieceEndsAt(piece, pose, yPlates, rise));
      }
    }
    return openEndsAmong(ends, this.laidTrack);
  }

  settleGraph(): boolean {
    return this.track?.settleGraph() ?? false;
  }

  withoutLaid<T>(pieces: ReadonlySet<number>, during: () => T): T {
    if (this.laidMembers.length === 0 || pieces.size === 0) return during();
    return this.laidTrack.withoutLaid(pieces, during);
  }

  private static withPairedRails(
    instances: ReturnType<typeof withPlacedTrackParts>,
    parts: ReadonlyArray<{ readonly id: string }>,
    paired: ReadonlyArray<{ readonly catalogPart: string; readonly matrix: Float64Array }>,
    shift: readonly [number, number, number],
  ): ReturnType<typeof withPlacedTrackParts> {
    const known = paired.flatMap((pair) => {
      const index = parts.findIndex((part) => part.id === pair.catalogPart);
      const matrix = Float64Array.from(pair.matrix);
      matrix[3] = (matrix[3] ?? 0) + shift[0];
      matrix[7] = (matrix[7] ?? 0) + shift[1];
      matrix[11] = (matrix[11] ?? 0) + shift[2];
      return index < 0 ? [] : [{ index, matrix }];
    });
    if (known.length === 0) return instances;
    const count = instances.count + known.length;
    const partIndex = new Int32Array(count);
    const owner = new Int32Array(count);
    const matrices = new Float64Array(count * 12);
    for (let i = 0; i < instances.count; i++) {
      partIndex[i] = instances.partIndex[i] ?? -1;
      owner[i] = instances.owner?.[i] ?? i;
    }
    matrices.set(instances.matrices.subarray(0, instances.count * 12));
    known.forEach((pair, k) => {
      const at = instances.count + k;
      partIndex[at] = pair.index;
      owner[at] = at;
      matrices.set(pair.matrix, at * 12);
    });
    return { count, partIndex, owner, matrices };
  }

  modelTrack(placeable: Placeable): ModelTrackEnds | null {
    const catalog = this.trackCatalog;
    if (!catalog) return null;
    const imported = this.importedTrackOf(placeable);
    const kept = this.modelTracks.get(placeable.id)?.get(imported);
    if (kept) return kept;
    const staged = this.stagedTracks.get(placeable.id);
    const prebuilt = this.modelTables.prebuilt.of(placeable)?.track;
    if (staged && prebuilt && staged.imported === imported && this.stillCurrent(staged, catalog)) {
      this.stagedTracks.delete(placeable.id);
      return this.keepTrack(placeable.id, staged, catalog, prebuilt.out);
    }
    return this.keepTrack(placeable.id, this.trackInputs(placeable, catalog), catalog);
  }

  async loadModelTrack(placeable: Placeable): Promise<void> {
    const catalog = this.trackCatalog;
    if (!catalog) return;
    const imported = this.importedTrackOf(placeable);
    if (this.modelTracks.get(placeable.id)?.has(imported)) return;
    if (this.stagedTracks.get(placeable.id)?.imported === imported) return;
    const { tables } = await this.connectorTables.load(placeable);
    const inputs = this.trackInputs(placeable, catalog);
    const jobs = new ModelJobs();
    modelTrackEnds(jobs, inputs.instances, this.catalog.parts(), inputs.catalog);
    const { built } = await this.modelTables.tables(tables, placeable.partTransforms, jobs.jobs);
    const track = built.at(-1);
    if (track && this.stillCurrent(inputs, catalog)) {
      this.keepTrack(placeable.id, inputs, catalog, track.out);
    }
  }

  private trackInputs(placeable: Placeable, catalog: TrackCatalog): ModelTrackInputs {
    const imported = this.importedTrackOf(placeable);
    if (imported) this.adoptDerived(imported.pieces);
    const parts = this.catalog.parts();
    const placed = imported ? [...this.libraryPlaced, ...imported.placed] : this.libraryPlaced;
    return {
      instances: TrackWorld.withPairedRails(
        withPlacedTrackParts(placeable.partTransforms, parts, placed),
        parts,
        imported?.paired ?? [],
        placeable.frameShift,
      ),
      catalog: this.withDerived(catalog),
      imported,
    };
  }

  private stillCurrent(inputs: ModelTrackInputs, catalog: TrackCatalog): boolean {
    return inputs.catalog.pieces.length === this.withDerived(catalog).pieces.length;
  }

  private keepTrack(
    id: string,
    inputs: ModelTrackInputs,
    catalog: TrackCatalog,
    built?: Uint32Array,
  ): ModelTrackEnds {
    const track = modelTrackEnds(
      this.solids,
      inputs.instances,
      this.catalog.parts(),
      inputs.catalog,
      catalog.pieces.length,
      built,
    );
    let byImport = this.modelTracks.get(id);
    if (!byImport) {
      byImport = new Map();
      this.modelTracks.set(id, byImport);
    }
    byImport.set(inputs.imported, track);
    return track;
  }

  trackSeat(
    placeable: Placeable,
    x: number,
    z: number,
    yPlates: number,
    rot: number,
    cells: number,
    out: Int32Array,
  ): boolean {
    const catalog = this.trackCatalog;
    if (!catalog) return false;
    const seats = this.trackSeats;
    if (!seats.holds(placeable)) {
      seats.load(
        placeable,
        seats.staged(placeable) ? null : this.trackSeatInput(placeable, catalog),
      );
    }
    const found = seats.find(this.solids, x, z, yPlates, rot, cells);
    if (found) out.set(seats.seat);
    return found;
  }

  private trackSeatInput(placeable: Placeable, catalog: TrackCatalog): ModelTrackFrameInput | null {
    const baked = this.catalog.baked(placeable)?.offGridInstances ?? [];
    if (baked.length === 0) return null;
    const imported = this.catalog.importedTrack(placeable);
    if (imported) this.adoptDerived(imported.pieces);
    const parts = this.catalog.parts();
    const placed = imported ? [...this.libraryPlaced, ...imported.placed] : this.libraryPlaced;
    const instances = TrackWorld.withPairedRails(
      withPlacedTrackParts(placeable.partTransforms, parts, placed),
      parts,
      imported?.paired ?? [],
      placeable.frameShift,
    );
    const recorded = new Map(baked.map((entry) => [entry.instance, entry]));
    const offGridInstances = Array.from({ length: instances.count }, (_, at) => {
      const owner = instances.owner?.[at] ?? at;
      const entry = recorded.get(owner);
      return entry ? { ...entry, instance: at } : null;
    }).filter((entry) => entry !== null);
    return modelTrackFrameInput(
      {
        count: instances.count,
        partIndex: instances.partIndex,
        offGridInstances,
        frameShift: placeable.frameShift,
      },
      parts,
      this.withDerived(catalog),
    );
  }

  private importedTrackOf(placeable: Placeable): ImportedTrackContent {
    const imported = this.catalog.importedTrack(placeable);
    return imported &&
      (imported.pieces.length > 0 ||
        imported.placed.length > 0 ||
        (imported.paired?.length ?? 0) > 0)
      ? imported
      : null;
  }

  releaseStagedTracks(spent: (id: string) => boolean): void {
    for (const id of this.stagedTracks.keys()) if (spent(id)) this.stagedTracks.delete(id);
  }

  heldTrackTurn(placeable: Placeable, rot: number): HeldTrackTurn | null {
    const track = this.modelTrack(placeable);
    if (!track || (track.pieces.length === 0 && track.runs.length === 0)) return null;
    let turns = this.heldTurns.get(track);
    if (!turns) {
      turns = new HeldTrackTurns(track, WORLD_TRACK_FRAME.id + 1);
      this.heldTurns.set(track, turns);
    }
    return turns.at(rot);
  }

  private adoptDerived(pieces: ReadonlyArray<DerivedTrackPiece>): void {
    const parts = this.catalog.parts();
    const fresh = pieces
      .filter((piece) => !this.derived.some((known) => known.part === piece.part))
      .map((piece) => {
        const part = parts.find((candidate) => candidate.id === piece.part);
        return part
          ? {
              ...piece,
              undersideLdu: -part.boundsMin[1],
              riseLdu: part.boundsMax[1] - part.boundsMin[1],
            }
          : piece;
      });
    if (fresh.length === 0) return;
    this.derived = [...this.derived, ...fresh];
    this.derivedCatalog = null;
    this.track?.adoptPieces(fresh);
    this.pendingRestored?.adoptPieces(fresh);
  }

  private withDerived(catalog: TrackCatalog): TrackCatalog {
    if (this.derived.length === 0) return catalog;
    this.derivedCatalog ??= { ...catalog, pieces: [...catalog.pieces, ...this.derived] };
    return this.derivedCatalog;
  }

  carriedParts(placeable: Placeable): ReadonlySet<number> {
    const track = this.modelTrack(placeable);
    if (!track || (track.pieces.length === 0 && track.runs.length === 0)) return NO_TRACK_PARTS;
    const known = this.carriedPartSets.get(track);
    if (known) return known;
    const pieces = [...track.pieces, ...track.runs.flatMap((run) => run.pieces)];
    const parts = new Set(pieces.map((piece) => piece.instance));
    for (const rail of this.pairedRailInstances(placeable, parts)) parts.add(rail);
    this.carriedPartSets.set(track, parts);
    return parts;
  }

  private pairedRailInstances(
    placeable: Placeable,
    carriers: ReadonlySet<number>,
  ): ReadonlyArray<number> {
    const paired = this.importedTrackOf(placeable)?.paired ?? [];
    if (paired.length === 0) return [];
    const parts = new Set(this.catalog.parts().map((part) => part.id));
    return paired
      .filter((pair) => parts.has(pair.catalogPart))
      .flatMap((pair, k) =>
        carriers.has(placeable.partTransforms.count + k) ? [...(pair.rails ?? [])] : [],
      );
  }

  carriedInstances(placeable: Placeable): ReadonlySet<number> | null {
    const carried = this.modelTrack(placeable);
    const drawing = this.track;
    if (!drawing || !carried || carried.pieces.length + carried.runs.length === 0) return null;
    const known = this.exactTrackParts.get(carried);
    if (known) return known;
    const instances = new Set<number>();
    for (const piece of [...carried.pieces, ...carried.runs.flatMap((run) => run.pieces)]) {
      if (drawing.hasOutline(piece.catalogIndex)) instances.add(piece.instance);
    }
    for (const rail of this.pairedRailInstances(placeable, instances)) instances.add(rail);
    if (instances.size === 0) return null;
    this.exactTrackParts.set(carried, instances);
    return instances;
  }

  carriedTrackAt(placeable: Placeable, at: PlanPose): CarriedTrackParts | null {
    const instances = this.carriedInstances(placeable);
    const drawing = this.track;
    const carried = this.modelTrack(placeable);
    if (instances === null || !drawing || !carried) return null;
    const frame = latticeFrame(at.x, at.z, at.rot);
    if (!frame) return null;
    const outlined = heldPieces(carried, frame, 0).filter((piece) =>
      drawing.hasOutline(piece.catalogIndex),
    );
    let runs: ReturnType<typeof carriedRunInput> | undefined = null;
    if (carried.runs.length > 0) {
      let known = this.runInputs.get(carried);
      if (known === undefined) {
        known = new Map();
        this.runInputs.set(carried, known);
      }
      const key = `${frame.position.join(",")}:${frame.heading}`;
      runs = known.get(key);
      if (runs === undefined && known.size >= RUN_INPUTS_PER_MODEL) {
        const oldest = known.keys().next().value;
        if (oldest !== undefined) known.delete(oldest);
      }
      if (runs === undefined) {
        runs = attachRunJudge(
          carriedRunInput(frame, carried.runs, (piece) => drawing.runPieceSource(piece)),
        );
        known.set(key, runs);
      }
    }
    return {
      instances,
      outlines: outlined.map((piece) => drawing.outlineAt(piece.catalogIndex, piece.placement)),
      runs,
    };
  }

  carriedRoom(
    placeable: Placeable,
    at: PlanPose,
    regions: ReadonlyArray<PlanRegionContext>,
  ): TrackRoom | null {
    const drawing = this.track;
    const carried = this.modelTrack(placeable);
    if (!drawing || !carried || carried.pieces.length === 0 || carried.runs.length > 0) return null;
    const frame = latticeFrame(at.x, at.z, at.rot);
    if (!frame) return null;
    const catalogSize = this.trackCatalog?.pieces.length ?? 0;
    if (carried.pieces.some((piece) => piece.catalogIndex >= catalogSize)) return null;
    const source = this.carriedPlan;
    source.pieces = heldPieces(carried, frame, 0);
    return drawing.carriedRoom(source.pieces.length, source, regions);
  }

  carriedModels(): ReadonlyArray<PlacedModel> {
    return this.heldTrackModels;
  }

  carriedRange(model: PlacedModel): readonly [number, number] | null {
    return this.heldRanges.get(model) ?? null;
  }

  carriedJoins(
    models: ReadonlyArray<PlacedModel>,
    laidWithThem: ReadonlyArray<number>,
  ): ModelTrackJoins {
    const ranges: Array<readonly [number, number]> = [];
    for (const model of models) {
      const range = this.heldRanges.get(model);
      if (range) ranges.push(range);
    }
    const drawing = this.track;
    if ((ranges.length === 0 && laidWithThem.length === 0) || !drawing) return NO_CARRIED_JOINS;
    const { ends, joins, partners, laidTrack } = drawing.carriedJoins(ranges, laidWithThem);
    const carriers = new Set<PlacedModel>();
    for (const placement of partners) {
      const carrier = this.carrierOf(placement);
      if (carrier) carriers.add(carrier);
    }
    return { ends, joins, carriers: [...carriers], laidTrack };
  }

  exactLayerParts(model: PlacedModel): ReadonlySet<number> {
    return this.exactLayers.get(model) ?? NO_TRACK_PARTS;
  }

  aimedLayerTop(
    model: PlacedModel,
    ray: Float64Array,
    groundX: number,
    groundZ: number,
    out: Float64Array,
    holds: LevelHold | null = null,
  ): boolean {
    const drawing = this.track;
    const range = this.heldRanges.get(model);
    if (!drawing || !range) return false;
    const laid = drawing.pieceCount;
    let found = false;
    for (let k = range[0]; k < range[1]; k++) {
      if (holds !== null && !holds(drawing.pieceBottom(laid + k))) continue;
      if (drawing.aimedSurfaceHit(laid + k, ray, groundX, groundZ, out, found)) found = true;
    }
    return found;
  }

  carrierOf(placement: number): PlacedModel | null {
    const laid = this.track?.pieceCount ?? 0;
    for (const [model, [first, last]] of this.heldRanges) {
      if (placement >= laid + first && placement < laid + last) return model;
    }
    return null;
  }

  modelCounts(): ModelTrackCounts {
    const cached = this.counts;
    if (
      cached &&
      this.countedModels === this.placed &&
      this.countedVersion === this.placed.version
    ) {
      return cached;
    }
    const counts = this.countModelTrack();
    this.counts = counts;
    this.countedModels = this.placed;
    this.countedVersion = this.placed.version;
    return counts;
  }

  private countModelTrack(): ModelTrackCounts {
    let pieces = 0;
    let runFrame = 0;
    let offField = 0;
    let unanchored = 0;
    let derived = 0;
    for (const model of this.placed.models()) {
      const track = this.modelTrack(model.placeable);
      pieces += track?.pieces.length ?? 0;
      derived += track?.derived ?? 0;
      for (const run of track?.runs ?? []) runFrame += run.pieces.length;
      for (const piece of track?.uncertified ?? []) {
        if (piece.reason === "noAnchor") unanchored++;
        else offField++;
      }
    }
    return { pieces, runFrame, offField, unanchored, derived };
  }

  playRails(): PlayRails {
    const track = this.track;
    const laid = track?.pieceCount ?? 0;
    const carriers = this.heldTrackModels.flatMap((model) => {
      const range = this.heldRanges.get(model);
      if (!range) return [];
      const { refId, colorId, x, z, yPlates, rot } = model.handle;
      const pose = { refId, colorId, x, z, yPlates, rot };
      return [{ pose, first: laid + range[0], count: range[1] - range[0] }];
    });
    return {
      track: track ? { ...track.playTrack(), railHeads: this.railHeads() } : null,
      carriers,
      layers: track?.layersOfPlacements() ?? NO_LAYERS,
    };
  }

  private railHeads(): PlayTrack["railHeads"] {
    return this.bundle?.compiler?.vehicles?.railHeads ?? [];
  }

  railsLaidAs(
    records: ReadonlyArray<TrackRecordV2>,
    models: ReadonlyArray<StoredModel>,
  ): RailTrack | null {
    const drawing = this.track;
    const laid = drawing?.laidPieces(records);
    if (!drawing || !laid?.ok) return null;
    const held: FramedTrackPiece[] = [];
    const carriers: RailCarrier[] = [];
    let nextRunFrame = WORLD_TRACK_FRAME.id + 1;
    for (const { placeable, pose } of models) {
      const track = this.modelTrack(placeable);
      const frame = track ? latticeFrame(pose.x, pose.z, pose.rot) : null;
      if (!track || !frame) continue;
      const pieces = [
        ...heldPieces(track, frame, pose.yPlates),
        ...heldRuns(track, frame, pose.yPlates, nextRunFrame),
      ];
      nextRunFrame += track.runs.length;
      if (pieces.length === 0) continue;
      carriers.push({ pose, first: laid.value.length + held.length, count: pieces.length });
      held.push(...pieces);
    }
    if (laid.value.length + held.length === 0) return null;
    const track = drawing.playTrackLaidAs(laid.value, held);
    return new RailTrack({ ...track, railHeads: this.railHeads() }, carriers);
  }

  invalidateObstacles(): void {
    this.layoutVersion++;
  }

  modelsAdded(added: ReadonlyArray<PlacedModel>): void {
    const measured = this.supportMeasured;
    const track = this.track;
    const current = measured !== null && measured.layout === this.layoutVersion;
    this.layoutVersion++;
    if (!current || !track) return;
    const clear = added.every(
      (model) =>
        model.carried === null && !model.placeable.studsPending && !track.supportReaches(model.box),
    );
    if (clear) measured.layout = this.layoutVersion;
  }

  setObstacles(): void {
    const drawing = this.track;
    if (!drawing) return;
    drawing.setBands((low, high, reach, head) => this.supportBand(drawing, low, high, reach, head));
    this.obstaclesVersion = this.layoutVersion;
    this.obstaclesTrains = this.railYard.trainsVersion();
  }

  ensureObstacles(): void {
    if (
      this.obstaclesVersion !== this.layoutVersion ||
      this.obstaclesTrains !== this.railYard.trainsVersion()
    ) {
      this.setObstacles();
    }
  }

  measureSupport(): void {
    const track = this.track;
    if (!track) return;
    if (track.pieceCount + this.heldTrackModels.length > 0) this.ensureObstacles();
    const [bottom, top] = track.verticalRange();
    const support = this.trackSupport;
    const layout = this.layoutVersion;
    const last = this.supportMeasured;
    if (
      last !== null &&
      last.track === track &&
      last.version === track.version &&
      last.support === support &&
      last.layout === layout &&
      last.bottom === bottom &&
      last.top === top
    ) {
      return;
    }
    const { unsupported, unmeasured } = track.supportVerdicts();
    const measured = support !== null && unmeasured.length === 0;
    this.unsupportedTrack = measured ? unsupported : null;
    const notHeld = this.splitByOwner(unsupported.map(({ piece }) => piece));
    const notMeasured = this.splitByOwner(unmeasured);
    this.supportVerdicts = {
      laid: { notHeld: notHeld.laid, unmeasured: notMeasured.laid },
      carriers: { notHeld: notHeld.carriers, unmeasured: notMeasured.carriers },
    };
    this.supportMeasured = { track, version: track.version, support, layout, bottom, top };
  }

  private splitByOwner(pieces: ReadonlyArray<number>): TrackOwners {
    const laidCount = this.track?.pieceCount ?? 0;
    const laid = new Set<number>();
    const carriers = new Set<number>();
    for (const piece of pieces) {
      if (piece < laidCount) laid.add(piece);
      else {
        const carrier = this.carrierOf(piece);
        if (carrier) carriers.add(carrier.id);
      }
    }
    return { laid, carriers };
  }

  unsupported(): UnsupportedTrack {
    return this.supportVerdicts;
  }

  unsupportedCount(): number | null {
    return this.unsupportedTrack?.length ?? null;
  }

  unsupportedAmong(pieces: ReadonlySet<number>): TrackUnsupportedView | null {
    const laid = (this.unsupportedTrack ?? []).filter(({ piece }) => pieces.has(piece));
    const flat = laid.find((piece) => !piece.tilted);
    const tilted = laid.filter((piece) => piece.tilted).length;
    return laid.length > 0 ? { pieces: laid.length, block: flat?.block ?? null, tilted } : null;
  }

  measureClearance(): LowClearanceRows | null {
    const track = this.track;
    if (!track) return null;
    const low = track.lowClearances();
    this.lowTrack = low;
    if (!low) return null;
    const laid = new Map<number, PlateHeights>();
    const carriers = new Map<number, PlateHeights>();
    for (const { piece, needPlates, hasPlates } of low) {
      const heights = { needPlates, hasPlates };
      if (piece < track.pieceCount) {
        laid.set(piece, heights);
        continue;
      }
      const carrier = this.carrierOf(piece);
      const known = carrier ? carriers.get(carrier.id) : undefined;
      if (carrier && (!known || known.needPlates < needPlates)) carriers.set(carrier.id, heights);
    }
    return { laid, carriers };
  }

  pendingHeadroom(): HeadroomReport {
    const track = this.track;
    if (!track) return NO_HEADROOM;
    const pendingOwners: HeadroomOwner[] = [];
    for (const piece of track.raisedPieces()) {
      if (piece < track.pieceCount) pendingOwners.push({ kind: "track", id: piece });
      else {
        const carrier = this.carrierOf(piece);
        if (carrier) pendingOwners.push({ kind: "model", id: carrier.id });
      }
    }
    return pendingOwners.length > 0
      ? { train: null, sections: [], pending: true, pendingOwners }
      : NO_HEADROOM;
  }

  headroom(): HeadroomReport {
    const track = this.track;
    if (!track || track.raisedCount() === 0) {
      this.headroomCache = null;
      if (!track) return NO_HEADROOM;
      const unidentified: HeadroomOwner[] = [];
      for (const model of this.heldTrackModels) {
        const carried = this.modelTrack(model.placeable);
        if (carried && carried.unidentified.length > 0) {
          unidentified.push({ kind: "model", id: model.id });
        }
      }
      if (unidentified.length === 0) {
        this.unidentifiedHeadroom = null;
        return NO_HEADROOM;
      }
      const previous = this.unidentifiedHeadroom;
      if (
        previous &&
        previous.train === track.tallestTrain &&
        previous.unidentified?.length === unidentified.length &&
        previous.unidentified.every(
          (owner, i) => owner.id === unidentified[i]?.id && owner.kind === unidentified[i]?.kind,
        )
      ) {
        return previous;
      }
      this.unidentifiedHeadroom = {
        train: track.tallestTrain,
        sections: [],
        unidentified,
      };
      return this.unidentifiedHeadroom;
    }
    const spans = track.headroomSpans();
    const roads = this.roads;
    const models = this.heldTrackModels;
    let cache = this.headroomCache;
    if (!cache || cache.spans !== spans || cache.roads !== roads || cache.models !== models) {
      cache = {
        spans,
        roads,
        models,
        input: headroomInput(spans, roads),
        gaps: null,
        report: null,
      };
      this.headroomCache = cache;
    }
    const train = track.tallestTrain;
    if (cache.report && cache.report.train === train) return cache.report;
    const gaps: Float64Array = cache.gaps ?? this.solids.verticalGaps(cache.input);
    cache.gaps = gaps;
    const owner = (piece: number): HeadroomOwner | null => {
      if (piece < track.pieceCount) return { kind: "track", id: piece };
      const carrier = this.carrierOf(piece);
      return carrier ? { kind: "model", id: carrier.id } : null;
    };
    const under = new Map<number, HeadroomUnder[]>();
    for (let i = 0; i + 3 < gaps.length; i += 4) {
      const upper = gaps[i] ?? 0;
      const lower = gaps[i + 1] ?? 0;
      const gapLdu = gaps[i + 2] ?? 0;
      const uncertain = gaps[i + 3] === 1;
      if (upper === lower) continue;
      if (uncertain && lower >= 0 && track.tracksJoined(upper, lower)) continue;
      let entry: HeadroomUnder | null = null;
      if (lower < 0) {
        const road = roads[-1 - lower];
        if (road) {
          entry = {
            owner: { kind: "model", id: road.id },
            kind: "road",
            gapLdu,
            unverified: true,
            uncertain,
          };
        }
      } else {
        const below = owner(lower);
        if (below) {
          entry = {
            owner: below,
            kind: "track",
            gapLdu,
            unverified: spans.unverified[lower] === true,
            uncertain,
          };
        }
      }
      if (!entry) continue;
      const found = entry;
      const list = under.get(upper) ?? [];
      const same = list.findIndex(
        (known) =>
          known.kind === found.kind &&
          known.owner.kind === found.owner.kind &&
          known.owner.id === found.owner.id,
      );
      if (same < 0) list.push(entry);
      else {
        const known = list[same];
        if (known) {
          list[same] = {
            ...(entry.gapLdu < known.gapLdu ? entry : known),
            unverified: entry.unverified || known.unverified,
            uncertain: entry.uncertain === true || known.uncertain === true,
          };
        }
      }
      under.set(upper, list);
    }
    const [bottom] = track.verticalRange();
    const sections: HeadroomSection[] = [];
    for (const piece of spans.raised) {
      const above = owner(piece);
      if (!above) continue;
      sections.push({
        owner: above,
        under: under.get(piece) ?? [],
        groundGapLdu: (spans.bottom[piece] ?? 0) - bottom,
        unverified: spans.unverified[piece] === true,
      });
    }
    const missing = spans.missing.flatMap((piece) => {
      const found = owner(piece);
      return found ? [found] : [];
    });
    const unidentified: HeadroomOwner[] = [];
    for (const model of models) {
      const carried = this.modelTrack(model.placeable);
      if (carried && carried.unidentified.length > 0) {
        unidentified.push({ kind: "model", id: model.id });
      }
    }
    cache.report = { train, sections, missing, unidentified };
    return cache.report;
  }

  trackOverRoad(): TrackOwners {
    return this.splitByOwner(this.suggested.flatMap((crossing) => crossing.trackPlacements));
  }

  raisedTrack(): RaisedTrackRows {
    const laid = new Map<number, number>();
    const carriers = new Map<number, number>();
    const track = this.track;
    if (!track) return { laid, carriers };
    for (const piece of track.raisedPieces()) {
      if (piece < track.pieceCount) {
        laid.set(piece, 1);
        continue;
      }
      const carrier = this.carrierOf(piece);
      if (carrier) carriers.set(carrier.id, (carriers.get(carrier.id) ?? 0) + 1);
    }
    return { laid, carriers };
  }

  lowClearanceCount(): number | null {
    return this.lowTrack?.length ?? null;
  }

  lowClearanceAmong(pieces: ReadonlySet<number>): TrackLowClearanceView | null {
    const laid = (this.lowTrack ?? []).filter(({ piece }) => pieces.has(piece));
    const worst = laid.reduce<LowClearance | null>(
      (most, low) => (most === null || low.needPlates > most.needPlates ? low : most),
      null,
    );
    if (!worst) return null;
    const { needPlates, hasPlates, train } = worst;
    return { pieces: laid.length, needPlates, hasPlates, train: train.model };
  }

  refreshCrossings(): void {
    const track = this.track;
    const ramps = this.crossingRamps;
    if (!track || !ramps) return;
    const roads = this.roads;
    const pieces = roads.length === 0 ? NO_CROSSING_PIECES : track.crossingPieces();
    const inputs = this.crossingInputs;
    if (
      this.suggested.length === 0 &&
      inputs?.ramps === ramps &&
      inputs.roads === roads &&
      inputs.pieces === pieces
    ) {
      return;
    }
    const placed = this.placed;
    this.suggested = ramps.suggest(
      roads,
      pieces,
      placed,
      (band) => this.rampClearance(track, placed.models(), band),
      (model) => (this.modelTrack(model.placeable)?.runs.length ?? 0) > 0,
    );
    this.crossingInputs = { ramps, roads, pieces };
    this.suggestedViews = null;
  }

  crossings(): ReadonlyArray<SuggestedCrossing> {
    return this.suggested;
  }

  crossingCheckInput(): CrossingCheckInput | null {
    if (!this.track || !this.bundle) return null;
    return {
      facts: this.bundle.levelCrossing,
      parts: this.catalog.parts(),
      roads: this.roads,
      pieces: this.track.crossingPieces(),
      models: this.placed.models(),
      modelsVersion: this.placed.version,
    };
  }

  crossingOwners(pieces: ReadonlyArray<number>): ReadonlyArray<CrossingOwner> {
    const { laid, carriers } = this.splitByOwner(pieces);
    return [
      ...[...laid].map((source) => ({ segment: TRACK_SEGMENT, source })),
      ...[...carriers].map((source) => ({ segment: MODEL_SEGMENT, source })),
    ];
  }

  crossingViews(): ReadonlyArray<CrossingView> {
    this.suggestedViews ??= this.viewCrossings();
    return this.suggestedViews;
  }

  private viewCrossings(): ReadonlyArray<CrossingView> {
    return this.suggested.map((crossing) => this.crossingView(crossing));
  }

  private crossingView({ crossing, ramps, placed }: SuggestedCrossing): CrossingView {
    const parts = this.catalog.parts();
    const facts = this.bundle?.levelCrossing.ramps ?? [];
    const ids = [...new Set([...ramps, ...placed].map((ramp) => ramp.part))];
    const [first] = ramps;
    const top = first ?? placed[0];
    const high = top && facts.find((fact) => fact.part === top.part)?.highEdgeLdu;
    return {
      tracks: crossing.tracks.length,
      roadwayCells: crossing.roadwayCells,
      ramps: ids.map((part) => {
        const fact = facts.find((candidate) => candidate.part === part);
        return {
          part: part.replace("ldraw:", ""),
          title: parts.find((asset) => asset.id === part)?.title ?? part,
          count: ramps.filter((ramp) => ramp.part === part).length,
          placed: placed.filter((ramp) => ramp.part === part).length,
          lowEdgeLdu: fact?.lowEdgeLdu ?? 0,
          highEdgeLdu: fact?.highEdgeLdu ?? 0,
          runLdu: fact?.runLdu ?? 0,
        };
      }),
      suggested: ramps.length,
      placed: placed.length,
      studMates: ramps.reduce((sum, ramp) => sum + ramp.studMates, 0),
      railTopLdu: high ?? null,
      frame: crossingFrame(crossing, this.crossingInputs?.pieces ?? []),
    };
  }

  crossingOutlines(): ReadonlyArray<PlacedOutline> {
    return this.crossingRamps?.outlines(this.suggested) ?? [];
  }

  crossingRampPart(part: string): RampPartFacts | null {
    return this.crossingRamps?.rampPart(part) ?? null;
  }

  restore(records: ReadonlyArray<TrackRecordV2>): ReadonlyArray<Issue> {
    const bundle = this.bundle;
    const track = bundle ? this.newDrawing(bundle) : null;
    this.pendingRestored = track;
    const decoded = track?.restore(records);
    return decoded && !decoded.ok ? decoded.issues : [];
  }

  adoptRestored(): void {
    const track = this.pendingRestored;
    this.pendingRestored = null;
    this.modelBands.clear();
    for (const key of this.track?.chunkKeys() ?? []) this.backend.deleteChunk(key);
    this.track = track;
    this.owedTrackChunks.clear();
    if (track) {
      this.joinWorldNetwork(track);
      this.showTrackLabelLayers(track);
    }
    this.syncLaidTrack();
    if (track && this.trackSupport) track.setSupport(this.trackSupport);
    for (const key of track?.chunkKeys() ?? []) {
      const chunk = track?.chunkInstances(key, this.visibility);
      if (chunk) this.backend.setChunk(key, chunk);
    }
    this.heldTrackModels = [];
    this.exactLayers.clear();
    this.unsupportedTrack = null;
    this.supportVerdicts = ALL_HELD_TRACK;
    this.supportMeasured = null;
    this.lowTrack = null;
  }

  records(): TrackRecordV2[] {
    return this.track?.records() ?? [];
  }

  laidPoses(): ReadonlyArray<LaidTrackPose> {
    return this.track?.laidPoses() ?? [];
  }

  routes(): ReadonlyArray<TrackRouteView> {
    return this.track?.routes() ?? [];
  }

  openEnds(): ReadonlyArray<TrackEndView> {
    return this.track?.openEnds() ?? [];
  }

  closedCircuits(): number {
    return this.track?.closedCircuits() ?? 0;
  }

  get pieceCount(): number {
    return this.track?.pieceCount ?? 0;
  }

  writeFootprint(piece: number, delta: PlanDelta, kind: number): void {
    this.track?.writeFootprint(piece, delta, kind);
  }

  writeIssues(delta: PlanDelta): void {
    this.track?.writeIssues(delta);
  }

  private newDrawing(bundle: TrackBundle): TrackDrawing {
    const drawing = new TrackDrawing(
      bundle,
      this.catalog.parts(),
      this.catalog.colors(),
      this.laidTrack,
      this.closureEngine,
    );
    drawing.adoptPieces(this.derived);
    drawing.usePaint(this.paint);
    drawing.setModelMeets(this.meetsModel);
    if (this.track) drawing.useTool(this.track.activeTool);
    return drawing;
  }

  private joinWorldNetwork(drawing: TrackDrawing): void {
    drawing.useWorldNetwork({
      refs: (ends) => this.laidTrack.refs(ends),
      syncLaid: (members) => {
        this.settleTrackOwners();
        this.laidMembers = members;
        this.laidTrack.syncLaid(members);
      },
      carrierOwner: (carrier) => {
        const model = this.heldTrackModels[carrier];
        return model ? this.trackOwnerOf(model) : undefined;
      },
    });
  }

  setTrackOwners(ownerOf: (model: PlacedModel) => number | undefined, settle: () => void): void {
    this.trackOwnerOf = ownerOf;
    this.settleTrackOwners = settle;
  }

  private readonly meetsModel: ModelMeets = (owner, part, xStuds, zStuds, heading, yPlates) => {
    const model = this.placed.models()[owner];
    if (!model) return true;
    this.heldClash(
      model.placeable,
      model.handle,
      part,
      xStuds,
      zStuds,
      heading,
      yPlates,
      this.clashed,
    );
    return this.clashed.kind !== "clear";
  };

  heldClash(
    placeable: Placeable,
    pose: LatticePose,
    part: KitPart,
    xStuds: number,
    zStuds: number,
    heading: number,
    yPlates: number,
    out: ClashOut,
  ): void {
    const solids = this.catalog.partSolids();
    const piece = this.posedPiece;
    writePieceSolidMatrix(piece.matrices, part, xStuds, zStuds, heading, yPlates);
    piece.partIndex[0] = part.partIndex;
    posedBoxBounds(piece.matrices, 0, solids.box(part.partIndex), 0, piece.boxes, 0);
    piece.bounds.set(piece.boxes);
    this.posedModel.place(placeable, pose.x, pose.z, pose.yPlates * PLATE_LDU, pose.rot, solids);
    this.clash ??= new PartClash(solids, this.solids);
    this.clash.first(piece, NO_SKIP, this.posedModel, this.carriedParts(placeable), out);
    if (out.kind === "waiting") {
      this.awaitingSolids = true;
      this.catalog.requestMeshes([part.partIndex]);
    }
  }

  solidsAwaited(): boolean {
    return this.awaitingSolids;
  }

  solidsArrived(): void {
    this.awaitingSolids = false;
    this.track?.modelSolidsChanged();
  }

  private supportBand(
    track: TrackDrawing,
    lowPlates: number,
    highPlates: number,
    reach: PlanReach | null,
    headLdu = 0,
  ): SupportBand {
    const [bottom, top] = track.verticalRange();
    const rails = [bottom + lowPlates * PLATE_LDU, top + highPlates * PLATE_LDU] as const;
    const band = headLdu > 0 ? ([rails[0], rails[1] + headLdu] as const) : rails;
    const modelBand = this.modelBands.band(this.placed, this.trackCatalog, band, reach);
    return withStanding(modelBand, rails, this.railYard.standingFootprints());
  }

  private rampClearance(
    track: TrackDrawing,
    models: ReadonlyArray<PlacedModel>,
    band: readonly [number, number],
  ): TrackClearance {
    const rects = solidRectsIn(models, band, (model) => this.carriedParts(model.placeable));
    const frames = track.runFrameOutlines();
    const key = `${band[0]}|${band[1]}`;
    const known = this.rampClearances.get(key);
    if (known && known.track === track && sameRampClearance(known.clearance, rects, frames)) {
      return known.clearance;
    }
    const clearance = new TrackClearance();
    track.serveClearances(clearance);
    for (let r = 0; r < rects.length; r += OBSTACLE_RECT_FLOATS) {
      clearance.addRect(rects[r] ?? 0, rects[r + 1] ?? 0, rects[r + 2] ?? 0, rects[r + 3] ?? 0);
    }
    for (const outline of frames) clearance.add(outline);
    this.rampClearances.set(key, { track, clearance });
    return clearance;
  }
}

function sameRampClearance(
  clearance: TrackClearance,
  rects: Float64Array,
  frames: ReadonlyArray<Float64Array>,
): boolean {
  const count = rects.length / OBSTACLE_RECT_FLOATS;
  if (clearance.count !== count + frames.length) return false;
  for (let i = 0; i < count; i++) {
    const outline = clearance.outlineAt(i);
    const r = i * OBSTACLE_RECT_FLOATS;
    const minX = rects[r] ?? 0;
    const minZ = rects[r + 1] ?? 0;
    const maxX = rects[r + 2] ?? 0;
    const maxZ = rects[r + 3] ?? 0;
    if (
      outline.length !== 8 ||
      !Object.is(outline[0], minX) ||
      !Object.is(outline[1], minZ) ||
      !Object.is(outline[2], maxX) ||
      !Object.is(outline[3], minZ) ||
      !Object.is(outline[4], maxX) ||
      !Object.is(outline[5], maxZ) ||
      !Object.is(outline[6], minX) ||
      !Object.is(outline[7], maxZ)
    ) {
      return false;
    }
  }
  for (let i = 0; i < frames.length; i++) {
    const outline = clearance.outlineAt(count + i);
    const frame = frames[i];
    if (!frame || outline.length !== frame.length) return false;
    for (let k = 0; k < frame.length; k++) {
      if (!Object.is(outline[k], frame[k])) return false;
    }
  }
  return true;
}
