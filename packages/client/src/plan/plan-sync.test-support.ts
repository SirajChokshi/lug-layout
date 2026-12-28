import {
  ALONG_X,
  ALONG_Z,
  BOX_STRIDE,
  checkPlan,
  emptyFacts,
  FACT_CUSTOM_PARTS,
  FACT_FLAGS,
  FACT_OVERLAP_SEGMENT,
  FACT_OVERLAP_SOURCE,
  FACT_ROAD_JOINED,
  FACT_ROAD_MISMATCHED,
  FACT_NEVER_PRODUCED,
  FACT_EXPLAINED_NEVER_PRODUCED,
  FACT_SET_DRAWN_NEVER_PRODUCED,
  FACT_UNMAPPED_BRICKLINK,
  FACT_UNVERIFIABLE_ELEMENTS,
  FACT_UNMAPPED_REBRICKABLE,
  FLAG_UNMEASURED,
  flushSide,
  floorRects,
  isMarker,
  numberedByName,
  tableName,
  reachBands,
  regionContext,
  LABEL_NUMBERED,
  locatedLabel,
  locationText,
  type LocationArea,
  lowestFreeName,
  PLAN_NOUN,
  lowestFreeTableNumber,
  MODEL_SEGMENT,
  mmRectFromWorld,
  mmRectInWorld,
  NO_MEETINGS,
  NOTHING_BESIDE,
  NO_OVERLAP_PARTNER,
  NO_ROW,
  OutlineEdges,
  PlanDelta,
  regionAround,
  type BoundsGrower,
  regionOf,
  roomRect,
  TRACK_SEGMENT,
  TrackOutline,
  uncheckedPlan,
  type LduRect,
  type PlacementKey,
  type PlanCheck,
  type MovingRun,
  type PlanPlacement,
  type PlanRegion,
  type ReachBands,
  type PlanShape,
  type PlanState,
  type TrainBlock,
  type TrainClearanceGap,
  type PlacementFacts,
  type PlateHeights,
} from "@brr/domain";
import {
  CHUNK_LDU,
  STUD_LDU,
  chunkKey,
  chunkOf,
  lduFromMm,
  mmFromLdu,
  pose16,
  zeta16,
  type Pose16,
} from "@brr/math";
import { OUTLINE_UNITS_PER_LDU } from "@brr/schema/bundle";
import { OBSTACLE_KINDS } from "@brr/schema/world";
import type {
  BackendInfo,
  BufferMemory,
  ISceneBackend,
  PlanOverlay,
  RebaseEvent,
  WorldBox,
} from "@brr/render";
import { fitAllBox } from "../camera/editor-camera.ts";
import { TWO_CHUNKS_SQUARE } from "../ground/table-ground.ts";
import { overviewOf } from "../camera/overview.ts";
import { GUIDE_GRID_LDU } from "../edit/table-tool.ts";
import { planIdAt, tableIdOf, venueItemIdOf, withPlanIds } from "./plan-document.ts";
import {
  writeFullRebuild,
  writeModelUpdates,
  writeTrackLay,
  writeTrackThrow,
  writeViewUpdate,
  type PlanModelSource,
  type PlanTrackSource,
} from "./plan-producer.ts";
import { layoutKernelForTests, layoutLinkForTests } from "../layout/layout-module.test-support.ts";
import {
  DEFAULT_MAX_OVERHANG_MM,
  DEFAULT_MAX_REACH_MM,
  DEFAULT_TABLE_HEIGHT_MM,
  PlanService,
  type NewPlan,
  type PlacedForPlan,
  type PlanPatch,
  type SupportVerdicts,
  type TableInput,
  type TablePatch,
  type VenueInput,
  type VenuePatch,
} from "./plan-service.ts";

interface PlanSnapshot {
  readonly plans: ReadonlyArray<PlanRegion>;
  readonly activePlanId: string | null;
  readonly checks: ReadonlyArray<PlanCheck>;
  readonly placements: ReadonlyArray<PlacedForPlan>;
  readonly sandboxPlacements: ReadonlyArray<PlacementKey>;
  readonly tableTopY: number;
}

interface TodaysOverviewItem {
  readonly ref: string;
  readonly rect: LduRect;
}

interface TodaysOverviewView {
  readonly items: ReadonlyArray<TodaysOverviewItem>;
  readonly rooms: ReadonlyArray<LduRect>;
  readonly tables: ReadonlyArray<LduRect>;
  readonly obstacles: ReadonlyArray<LduRect>;
  readonly bounds: LduRect | null;
}

function todaysUnionOf(rects: ReadonlyArray<LduRect>): LduRect | null {
  const first = rects[0];
  if (!first) return null;
  let { minX, minZ, maxX, maxZ } = first;
  for (const rect of rects) {
    minX = Math.min(minX, rect.minX);
    minZ = Math.min(minZ, rect.minZ);
    maxX = Math.max(maxX, rect.maxX);
    maxZ = Math.max(maxZ, rect.maxZ);
  }
  return { minX, minZ, maxX, maxZ };
}

function todaysOverviewOf(snapshot: PlanSnapshot): TodaysOverviewView {
  const items = snapshot.placements.map((placement) => ({
    ref: placement.ref,
    rect: {
      minX: placement.box.minX,
      minZ: placement.box.minZ,
      maxX: placement.box.maxX,
      maxZ: placement.box.maxZ,
    },
  }));
  const rooms = snapshot.plans.map(roomRect);
  const tables = snapshot.plans.flatMap((plan) =>
    plan.footprint.tables.map((table) => mmRectInWorld(plan, table.rect)),
  );
  const obstacles = snapshot.plans.flatMap((plan) =>
    plan.footprint.obstacles.map((obstacle) => mmRectInWorld(plan, obstacle.rect)),
  );
  return {
    items,
    rooms,
    tables,
    obstacles,
    bounds: todaysUnionOf([...items.map((item) => item.rect), ...rooms]),
  };
}

const NO_BAND = new Float64Array(0);
const TODAYS_HOME_BOX: WorldBox = { ...TWO_CHUNKS_SQUARE, minY: 0, maxY: 0 };

function todaysFlatBox(rect: LduRect): WorldBox {
  return { minX: rect.minX, minY: 0, minZ: rect.minZ, maxX: rect.maxX, maxY: 0, maxZ: rect.maxZ };
}

function todaysUnion(boxes: ReadonlyArray<WorldBox>): WorldBox | null {
  const first = boxes[0];
  if (!first) return null;
  let { minX, minY, minZ, maxX, maxY, maxZ } = first;
  for (const box of boxes) {
    minX = Math.min(minX, box.minX);
    minY = Math.min(minY, box.minY);
    minZ = Math.min(minZ, box.minZ);
    maxX = Math.max(maxX, box.maxX);
    maxY = Math.max(maxY, box.maxY);
    maxZ = Math.max(maxZ, box.maxZ);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function todaysFitAllBox(snapshot: PlanSnapshot): WorldBox {
  const { placements, plans } = snapshot;
  return (
    todaysUnion(placements.map((placement) => placement.box)) ??
    todaysUnion(plans.map((plan) => todaysFlatBox(roomRect(plan)))) ??
    TODAYS_HOME_BOX
  );
}

function overviewWithItems(plans: PlanService): TodaysOverviewView {
  const { rooms, tables, obstacles, bounds } = overviewOf(plans);
  const view = plans.placements();
  const items: TodaysOverviewItem[] = [];
  for (let row = view.first(); row !== NO_ROW; row = view.next(row)) {
    items.push({
      ref: view.refOf(row),
      rect: {
        minX: view.minX(row),
        minZ: view.minZ(row),
        maxX: view.maxX(row),
        maxZ: view.maxZ(row),
      },
    });
  }
  return { items, rooms, tables, obstacles, bounds };
}

interface Recorder {
  setPlanOverlays(overlays: ReadonlyArray<PlanOverlay>): void;
  setIssueBoxes(boxes: ReadonlyArray<WorldBox>): void;
}

export class RecordingBackend implements ISceneBackend, Recorder {
  overlays: ReadonlyArray<PlanOverlay> = [];
  boxes: ReadonlyArray<WorldBox> = [];
  async init(): Promise<BackendInfo> {
    return {
      requestedApi: "webgl2",
      activeApi: "webgl2",
      adapter: "none",
      backgroundSrgb: 0,
      shadows: false,
      look: {
        plastic: false,
        gtao: false,
        outlines: false,
        bevel: false,
        shadows: false,
        oit: false,
      },
    };
  }
  setPalette(): void {}
  addParts(): void {}
  setPartMeshes(): void {}
  setFarStuds(): void {}
  setFarModelMesh(): void {}
  setColors(): void {}
  setChunk(): void {}
  deleteChunk(): void {}
  setNeededMeshListener(): void {}
  setGhost(): void {}
  placeGhost(): void {}
  placeFitGhost(): void {}
  setGhostVerdict(): void {}
  setSelectionBoxes(): void {}
  setHoverBoxes(): void {}
  setPlanOverlays(overlays: ReadonlyArray<PlanOverlay>): void {
    this.overlays = overlays;
  }
  setMarkers(): void {}
  setTrackEnds(): void {}
  setShadows(): void {}
  setGround(): void {}
  setVehicle(): void {}
  setVehiclePose(): void {}
  deleteVehicle(): void {}
  setIssueBoxes(boxes: ReadonlyArray<WorldBox>): void {
    this.boxes = boxes;
  }
  setGuides(): void {}
  setVersionGuides(): void {}
  setNoteShapes(): void {}
  setEnvelope(): void {}
  projectToNdc(): void {}
  rayThrough(): void {}
  rayThroughNdc(): void {}
  setView(): void {}
  resize(): void {}
  renderFrame(): void {}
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
  setFarModel(): void {}
}

type Evaluation = Pick<PlanSnapshot, "checks" | "sandboxPlacements">;

interface DomainExtras {
  readonly trainBlock: TrainBlock | null;
  readonly unsupported: boolean;
  readonly heldByUnheld: boolean;
  readonly carriedTrackUnsupported: boolean;
  readonly lowClearance?: PlanPlacement["lowClearance"];
  readonly shape: PlanShape | null;
  readonly anchor: { readonly x: number; readonly z: number };
  readonly facts: PlacementFacts | undefined;
  readonly track: PieceGeometry | null;
  readonly meetings: Float64Array;
  readonly source?: number;
  readonly beside?: Float64Array;
}

interface PieceGeometry {
  readonly outline: TrackOutline;
  readonly run: MovingRun;
}

function todaysFacts(facts: Int32Array, overlapWith: string | null): PlacementFacts {
  return {
    unmeasured: ((facts[FACT_FLAGS] ?? 0) & FLAG_UNMEASURED) !== 0,
    overlapWith,
    roadJoinedCells: facts[FACT_ROAD_JOINED] ?? 0,
    roadMismatchedCells: facts[FACT_ROAD_MISMATCHED] ?? 0,
    unmappedRebrickable: facts[FACT_UNMAPPED_REBRICKABLE] ?? 0,
    unmappedBrickLink: facts[FACT_UNMAPPED_BRICKLINK] ?? 0,
    neverProduced: facts[FACT_NEVER_PRODUCED] ?? 0,
    setDrawnNeverProduced: facts[FACT_SET_DRAWN_NEVER_PRODUCED] ?? 0,
    explainedNeverProduced: facts[FACT_EXPLAINED_NEVER_PRODUCED] ?? 0,
    unverifiableElements: facts[FACT_UNVERIFIABLE_ELEMENTS] ?? 0,
  };
}

function todaysLocated(
  models: ReadonlyArray<TodaysModel>,
  placements: ReadonlyArray<PlacedForPlan>,
  regions: ReadonlyArray<PlanRegion>,
): PlacedForPlan[] {
  const boxes = models.map((model): WorldBox | null => {
    try {
      const { minX, minZ, maxX, maxZ } = model.todays.box;
      let minY = Number.NaN;
      let maxY = Number.NaN;
      try {
        minY = model.todays.box.minY;
        maxY = model.todays.box.maxY;
      } catch {
        minY = Number.NaN;
      }
      return { minX, minY, minZ, maxX, maxY, maxZ };
    } catch {
      return null;
    }
  });
  const ordered = models
    .map((_, i) => i)
    .toSorted((a, b) => (models[a]?.order ?? 0) - (models[b]?.order ?? 0));
  const area = (i: number): LocationArea => {
    const box = boxes[i];
    return {
      name: models[i]?.placeable.label ?? "",
      minX: box?.minX ?? Number.NaN,
      minZ: box?.minZ ?? Number.NaN,
      maxX: box?.maxX ?? Number.NaN,
      maxZ: box?.maxZ ?? Number.NaN,
    };
  };
  return placements.map((placement, i) => {
    const model = models[i];
    if (model === undefined) return placement;
    const box = boxes[i] ?? null;
    const visible = box !== null && Number.isFinite(box.minX) && Number.isFinite(box.minZ);
    const x = visible ? box.minX : model.handle.x;
    const z = visible ? box.minZ : model.handle.z;
    const bottom = box !== null && Number.isFinite(box.minY) ? box.minY : Number.NEGATIVE_INFINITY;
    const where = locationText(x, z, regions, (px, pz) => {
      let found = -1;
      let foundBottom = Number.POSITIVE_INFINITY;
      let foundArea = -1;
      for (const j of ordered) {
        const other = boxes[j];
        if (j === i || other === null || other === undefined) continue;
        if (
          px >= other.minX &&
          px <= other.maxX &&
          pz >= other.minZ &&
          pz <= other.maxZ &&
          other.minY < bottom
        ) {
          const size = (other.maxX - other.minX) * (other.maxZ - other.minZ);
          if (other.minY < foundBottom || (other.minY === foundBottom && size > foundArea)) {
            found = j;
            foundBottom = other.minY;
            foundArea = size;
          }
        }
      }
      return found >= 0 ? area(found) : null;
    });
    return { ...placement, label: locatedLabel(model.placeable.label, where) };
  });
}

function todaysEvaluate(
  plans: ReadonlyArray<PlanRegion>,
  placed: ReadonlyArray<PlacedForPlan>,
  extras: ReadonlyArray<DomainExtras>,
  trainGap: TrainClearanceGap | null,
): Evaluation {
  try {
    const domain = placed.map((placement, i) => todaysToDomain(placement, extras[i]));
    return {
      checks: plans.map((plan) => checkPlan(plan, domain, trainGap, coverageOn)),
      sandboxPlacements: domain
        .filter((placement) => regionOf(plans, placement.box) === null)
        .map((placement) => placement.key),
    };
  } catch (error) {
    return {
      checks: plans.map((plan) => uncheckedPlan(plan, [], String(error))),
      sandboxPlacements: [],
    };
  }
}

function todaysPlacementId(key: PlacementKey): string {
  return `${key.chunkKey}:${key.slot}`;
}

function todaysToDomain(placement: PlacedForPlan, extras: DomainExtras | undefined): PlanPlacement {
  const { box } = placement;
  return {
    key: placement.key,
    ref: placement.ref,
    label: placement.label,
    box: { minX: box.minX, minZ: box.minZ, maxX: box.maxX, maxZ: box.maxZ },
    unsupported: extras?.unsupported ?? false,
    heldByUnheld: extras?.heldByUnheld ?? false,
    carriedTrackUnsupported: extras?.carriedTrackUnsupported ?? false,
    ...(extras?.trainBlock ? { trainBlock: extras.trainBlock } : {}),
    ...(extras?.lowClearance ? { lowClearance: extras.lowClearance } : {}),
    shape: extras?.shape ?? null,
    anchor: extras?.anchor ?? { x: 0, z: 0 },
    ...(extras?.facts ? { facts: extras.facts } : {}),
    ...(extras?.track ? { outline: extras.track.outline, run: extras.track.run } : {}),
    meetings: extras?.meetings ?? NO_MEETINGS,
    source: extras?.source ?? NOT_A_MODEL,
    beside: extras?.beside ?? NOTHING_BESIDE,
  };
}

interface TodaysModel {
  readonly id: number;
  readonly order: number;
  readonly placeable: { readonly label: string };
  readonly todays: PlacedForPlan;
  readonly handle: { readonly x: number; readonly z: number };
  readonly shape: PlanShape | null;
  readonly facts: Int32Array;
  readonly meetings: Float64Array;
  readonly beside?: Float64Array;
}

class TodaysPlanService {
  private models: ReadonlyArray<TodaysModel> = [];
  private trackGeometry: ReadonlyArray<PieceGeometry | null> = [];
  private unsupportedTrack: ReadonlySet<number> = new Set();
  private unmeasuredTrack: ReadonlySet<number> = new Set();
  private unsupportedModels: ReadonlySet<number> = new Set();
  private unsupportedCarriers: ReadonlySet<number> = new Set();
  private trainBlocks: ReadonlyMap<number, TrainBlock> = new Map();
  private trainGap: TrainClearanceGap | null = null;
  private unmeasuredCarriers: ReadonlySet<number> = new Set();
  private heldByUnheld: ReadonlySet<number> = new Set();
  private readonly reachBandsByPlan = new WeakMap<PlanRegion, ReachBands | null>();
  private lowTrack: ReadonlyMap<number, PlateHeights> = new Map();
  private lowModels: ReadonlyMap<number, PlateHeights> = new Map();
  private lowTrain = "";
  private state: PlanSnapshot = {
    plans: [],
    activePlanId: null,
    checks: [],
    placements: [],
    sandboxPlacements: [],
    tableTopY: 0,
  };

  constructor(private readonly backend: Recorder) {}

  snapshot(): PlanSnapshot {
    return this.state;
  }

  private plan(planId: string): PlanRegion {
    const plan = this.state.plans.find((p) => p.id === planId);
    if (!plan) throw new Error(`no plan ${planId}`);
    return plan;
  }

  private replacePlan(planId: string, next: (plan: PlanRegion) => PlanRegion): void {
    this.commit({
      plans: this.state.plans.map((plan) =>
        plan.id === planId ? numberedByName(next(plan)) : plan,
      ),
    });
  }

  createPlan(plan: NewPlan): string {
    const id = planIdAt(this.state.plans.length);
    const region: PlanRegion = {
      id,
      name: plan.name,
      originChunkX: plan.originChunkX,
      originChunkZ: plan.originChunkZ,
      footprint: {
        roomWidthMm: plan.roomWidthMm,
        roomDepthMm: plan.roomDepthMm,
        rooms: [],
        tables: [],
        obstacles: [],
        aisles: [],
      },
      maxOverhangMm: DEFAULT_MAX_OVERHANG_MM,
      maxReachMm: DEFAULT_MAX_REACH_MM,
    };
    this.commit({ plans: [...this.state.plans, region], activePlanId: id });
    return id;
  }

  updatePlan(planId: string, patch: PlanPatch): void {
    this.replacePlan(planId, (plan) => ({
      ...plan,
      name: patch.name ?? plan.name,
      originChunkX: patch.originChunkX ?? plan.originChunkX,
      originChunkZ: patch.originChunkZ ?? plan.originChunkZ,
      maxOverhangMm: patch.maxOverhangMm ?? plan.maxOverhangMm,
      maxReachMm: patch.maxReachMm ?? plan.maxReachMm,
      footprint: {
        ...plan.footprint,
        roomWidthMm: patch.roomWidthMm ?? plan.footprint.roomWidthMm,
        roomDepthMm: patch.roomDepthMm ?? plan.footprint.roomDepthMm,
      },
    }));
  }

  removePlan(planId: string): void {
    this.plan(planId);
    const kept = this.state.plans.filter((p) => p.id !== planId);
    const plans = kept.map((plan, i) => withPlanIds(plan, i));
    const { activePlanId } = this.state;
    const active = kept.findIndex((plan) => plan.id === activePlanId);
    this.commit({
      plans,
      activePlanId:
        activePlanId === null ? null : active < 0 ? (plans[0]?.id ?? null) : planIdAt(active),
    });
  }

  activatePlan(planId: string | null): void {
    if (planId !== null) this.plan(planId);
    this.commit({ activePlanId: planId });
  }

  addTable(planId: string, table: TableInput): string {
    const number = lowestFreeTableNumber(this.plan(planId).footprint.tables);
    let id = tableIdOf(planId, number);
    this.replacePlan(planId, (plan) => {
      const numbered = numberedByName({
        ...plan,
        footprint: {
          ...plan.footprint,
          tables: [...plan.footprint.tables, { ...table, id, number }],
        },
      });
      id = numbered.footprint.tables.at(-1)?.id ?? id;
      return numbered;
    });
    return id;
  }

  updateTable(planId: string, tableId: string, patch: TablePatch): void {
    this.replacePlan(planId, (plan) => {
      const tables = plan.footprint.tables.map((t) =>
        t.id === tableId
          ? {
              ...t,
              ...patch,
              rect: patch.rect === undefined ? t.rect : { ...t.rect, ...patch.rect },
            }
          : t,
      );
      const resized = tables.find((t) => t.id === tableId);
      const next = numberedByName({ ...plan, footprint: { ...plan.footprint, tables } });
      return resized && patch.rect !== undefined
        ? regionAround(next, mmRectInWorld(next, resized.rect), oracleGrower)
        : next;
    });
  }

  removeTable(planId: string, tableId: string): void {
    this.replacePlan(planId, (plan) => ({
      ...plan,
      footprint: {
        ...plan.footprint,
        tables: plan.footprint.tables.filter((t) => t.id !== tableId),
      },
    }));
  }

  drawTable(rect: LduRect): { planId: string; tableId: string } {
    const planId = this.state.activePlanId ?? this.createPlanAround(rect);
    const tableId = tableIdOf(planId, lowestFreeTableNumber(this.plan(planId).footprint.tables));
    this.replacePlan(planId, (plan) => {
      const grown = regionAround(plan, rect, oracleGrower);
      const { tables } = grown.footprint;
      const number = lowestFreeTableNumber(tables);
      const table = {
        id: tableId,
        number,
        name: tableName(number),
        rect: mmRectFromWorld(grown, rect),
        heightMm: tables[0]?.heightMm ?? DEFAULT_TABLE_HEIGHT_MM,
      };
      return { ...grown, footprint: { ...grown.footprint, tables: [...tables, table] } };
    });
    return { planId, tableId };
  }

  placeTable(planId: string, tableId: string, rect: LduRect): void {
    this.replacePlan(planId, (plan) => {
      const grown = regionAround(plan, rect, oracleGrower);
      const placed = mmRectFromWorld(grown, rect);
      return {
        ...grown,
        footprint: {
          ...grown.footprint,
          tables: grown.footprint.tables.map((t) =>
            t.id === tableId ? { ...t, rect: placed } : t,
          ),
        },
      };
    });
  }

  private createPlanAround(rect: LduRect): string {
    const originChunkX = chunkOf(rect.minX);
    const originChunkZ = chunkOf(rect.minZ);
    return this.createPlan({
      name: lowestFreeName(PLAN_NOUN, this.state.plans),
      roomWidthMm: mmFromLdu(rect.maxX - originChunkX * CHUNK_LDU),
      roomDepthMm: mmFromLdu(rect.maxZ - originChunkZ * CHUNK_LDU),
      originChunkX,
      originChunkZ,
    });
  }

  restore(state: PlanState): void {
    this.commit({ plans: state.regions, activePlanId: state.activePlanId });
  }

  addVenueItem(planId: string, _list: "obstacles", obstacle: VenueInput<"obstacles">): string {
    const id = venueItemIdOf(planId, "obstacles", this.plan(planId).footprint.obstacles.length);
    this.replacePlan(planId, (plan) => ({
      ...plan,
      footprint: {
        ...plan.footprint,
        obstacles: [...plan.footprint.obstacles, { ...obstacle, id }],
      },
    }));
    return id;
  }

  updateVenueItem(
    planId: string,
    _list: "obstacles",
    obstacleId: string,
    patch: VenuePatch<"obstacles">,
  ): void {
    this.replacePlan(planId, (plan) => ({
      ...plan,
      footprint: {
        ...plan.footprint,
        obstacles: plan.footprint.obstacles.map((o) =>
          o.id === obstacleId
            ? {
                ...o,
                ...patch,
                rect: patch.rect === undefined ? o.rect : { ...o.rect, ...patch.rect },
              }
            : o,
        ),
      },
    }));
  }

  removeVenueItem(planId: string, _list: "obstacles", obstacleId: string): void {
    this.replacePlan(planId, (plan) => ({
      ...plan,
      footprint: {
        ...plan.footprint,
        obstacles: plan.footprint.obstacles
          .filter((o) => o.id !== obstacleId)
          .map((o, i) => ({ ...o, id: venueItemIdOf(planId, "obstacles", i) })),
      },
    }));
  }

  setPlacements(
    models: ReadonlyArray<TodaysModel>,
    track: ReadonlyArray<PlacedForPlan>,
    trackGeometry: ReadonlyArray<PieceGeometry | null>,
  ): void {
    this.models = models;
    this.trackGeometry = trackGeometry;
    this.commit({ placements: [...models.map((model) => model.todays), ...track] });
  }

  setUnsupported(
    track: SupportVerdicts,
    models: ReadonlySet<number>,
    carriers: SupportVerdicts,
    heldByUnheld: ReadonlySet<number> = new Set(),
  ): void {
    this.unsupportedTrack = new Set(track.notHeld);
    this.unmeasuredTrack = new Set(track.unmeasured);
    this.unsupportedModels = new Set(models);
    this.unsupportedCarriers = new Set(carriers.notHeld);
    this.unmeasuredCarriers = new Set(carriers.unmeasured);
    this.heldByUnheld = new Set(heldByUnheld);
    this.commit({});
  }

  setTrainClearance(models: ReadonlyMap<number, TrainBlock>, gap: TrainClearanceGap | null): void {
    this.trainBlocks = new Map(models);
    this.trainGap = gap;
    this.commit({});
  }

  supportUnmeasured(): ReadonlySet<string> {
    const models = this.models;
    const unmeasured = new Set<string>();
    this.state.placements.forEach((placement, i) => {
      const model = models[i];
      const waiting =
        model === undefined
          ? !this.unsupportedTrack.has(i - models.length) &&
            this.unmeasuredTrack.has(i - models.length)
          : !this.unsupportedModels.has(model.id) &&
            !this.heldByUnheld.has(model.id) &&
            !this.unsupportedCarriers.has(model.id) &&
            this.unmeasuredCarriers.has(model.id);
      if (waiting) unmeasured.add(todaysPlacementId(placement.key));
    });
    return unmeasured;
  }

  setLowClearance(
    track: ReadonlyMap<number, PlateHeights>,
    models: ReadonlyMap<number, PlateHeights>,
    train: string,
  ): void {
    this.lowTrack = new Map(track);
    this.lowModels = new Map(models);
    this.lowTrain = train;
    this.commit({});
  }

  private lowClearanceOf(heights: PlateHeights | undefined): PlanPlacement["lowClearance"] {
    return heights === undefined ? undefined : { train: this.lowTrain, ...heights };
  }

  private domainExtras(placements: ReadonlyArray<PlacedForPlan>): DomainExtras[] {
    const models = this.models;
    return placements.map((_, i) => {
      const model = models[i];
      if (model === undefined) {
        return {
          trainBlock: null,
          unsupported: this.unsupportedTrack.has(i - models.length),
          heldByUnheld: false,
          carriedTrackUnsupported: false,
          lowClearance: this.lowClearanceOf(this.lowTrack.get(i - models.length)),
          shape: null,
          anchor: { x: 0, z: 0 },
          facts: undefined,
          track: this.trackGeometry[i - models.length] ?? null,
          meetings: NO_MEETINGS,
        };
      }
      const unsupported = this.unsupportedModels.has(model.id);
      const heldByUnheld = !unsupported && this.heldByUnheld.has(model.id);
      return {
        trainBlock: this.trainBlocks.get(model.id) ?? null,
        unsupported,
        heldByUnheld,
        carriedTrackUnsupported:
          !unsupported && !heldByUnheld && this.unsupportedCarriers.has(model.id),
        lowClearance: this.lowClearanceOf(this.lowModels.get(model.id)),
        shape: model.shape,
        anchor: { x: model.handle.x, z: model.handle.z },
        facts: todaysFacts(model.facts, this.partnerLabel(placements, model.facts)),
        track: null,
        meetings: model.meetings,
        source: model.id,
        beside: model.beside ?? NOTHING_BESIDE,
      };
    });
  }

  private partnerLabel(placements: ReadonlyArray<PlacedForPlan>, facts: Int32Array): string | null {
    const segment = facts[FACT_OVERLAP_SEGMENT] ?? NO_OVERLAP_PARTNER;
    if (segment < 0) return null;
    const source = facts[FACT_OVERLAP_SOURCE] ?? NO_OVERLAP_PARTNER;
    const models = this.models;
    const partner =
      segment === MODEL_SEGMENT
        ? placements[models.findIndex((model) => model.id === source)]
        : source >= 0
          ? placements[models.length + source]
          : undefined;
    return partner?.label ?? "another placement";
  }

  setTableTopY(y: number): void {
    this.commit({ tableTopY: y });
  }

  private commit(patch: Partial<PlanSnapshot>): void {
    const next = { ...this.state, ...patch };
    const active = next.plans.find((plan) => plan.id === next.activePlanId);
    const regions =
      active === undefined || next.plans[0] === active
        ? next.plans
        : [active, ...next.plans.filter((plan) => plan !== active)];
    const placements = todaysLocated(this.models, next.placements, regions);
    const whole = todaysEvaluate(
      next.plans,
      placements,
      this.domainExtras(placements),
      this.trainGap,
    );
    const checks =
      next.plans.length <= 1 && (next.plans.length === 0 || next.plans[0] === regions[0])
        ? whole.checks
        : next.plans
            .map((plan, i) => {
              const own = todaysLocated(this.models, next.placements, [plan]);
              return (
                todaysEvaluate([plan], own, this.domainExtras(own), this.trainGap).checks[0] ??
                whole.checks[i]
              );
            })
            .filter((check): check is PlanCheck => check !== undefined);
    this.state = {
      ...next,
      placements,
      ...whole,
      checks,
    };
    this.draw();
  }

  private draw(): void {
    const todaysReachBands = (plan: PlanRegion): ReachBands | null => {
      const known = this.reachBandsByPlan.get(plan);
      if (known !== undefined) return known;
      const { reach, coverage } = regionContext(plan, coverageOn);
      const bands = reach ? reachBands(reach, coverage.surfaces) : null;
      this.reachBandsByPlan.set(plan, bands);
      return bands;
    };
    const { plans, checks, placements, tableTopY, activePlanId } = this.state;
    const overlays: PlanOverlay[] = plans.map((plan, i) => {
      const check = checks[i];
      const heightMm = plan.footprint.tables[0]?.heightMm ?? 0;
      const floorY = tableTopY - lduFromMm(heightMm);
      const tables = (check?.tables ?? []).map((top) => ({
        minX: top.surface.minX,
        minY: tableTopY - lduFromMm(top.heightMm),
        minZ: top.surface.minZ,
        maxX: top.surface.maxX,
        maxY: tableTopY,
        maxZ: top.surface.maxZ,
        srgb: null,
      }));
      const obstacles: WorldBox[] = [];
      const markers: WorldBox[] = [];
      (check?.obstacles ?? []).forEach((rect, j) => {
        const obstacle = plan.footprint.obstacles[j];
        const column = { ...rect, minY: floorY, maxY: tableTopY };
        (obstacle && isMarker(obstacle) ? markers : obstacles).push(column);
      });
      const onFloor = (rect: LduRect) => ({ ...rect, minY: floorY, maxY: floorY });
      const room = check?.room;
      const bands = todaysReachBands(plan);
      return {
        room: {
          minX: room?.minX ?? 0,
          minY: floorY,
          minZ: room?.minZ ?? 0,
          maxX: room?.maxX ?? 0,
          maxY: floorY,
          maxZ: room?.maxZ ?? 0,
        },
        floors: floorRects(plan).map(onFloor),
        tables,
        obstacles,
        markers,
        aisles: plan.footprint.aisles.map((aisle) => ({
          ...onFloor(mmRectInWorld(plan, aisle.rect)),
          crew: aisle.side === "crew",
        })),
        ...(bands ? { reach: { y: tableTopY, within: NO_BAND, beyond: bands.beyond } } : {}),
        active: plan.id === activePlanId,
      };
    });
    this.backend.setPlanOverlays(overlays);
    const flagged = new Set(
      checks.flatMap((c) => c.issues.flatMap((issue) => issue.placements.map(todaysPlacementId))),
    );
    this.backend.setIssueBoxes(
      flagged.size === 0
        ? []
        : placements.filter((p) => flagged.has(todaysPlacementId(p.key))).map((p) => p.box),
    );
  }
}

const EDITS = 1_000;
const MAX_MODELS = 24;
const MAX_PIECES = 10;
const CLEARANCE_TRAINS: ReadonlyArray<string> = ["my tall train", "my other train"];
const MODULE_SHAPE: PlanShape = {
  footing: Float64Array.of(0, 0, 640, 640),
  occupancy: Float64Array.of(-20, 0, 660, 640),
};
const TEST_SHAPES: ReadonlyArray<PlanShape> = [
  {
    footing: Float64Array.of(0, 0, 40, 40, 80, 0, 120, 40),
    occupancy: Float64Array.of(0, 0, 120, 60),
  },
  MODULE_SHAPE,
  { footing: Float64Array.of(-40, -40, 40, 40), occupancy: Float64Array.of(-40, -40, 40, 40) },
];
const MAX_REGIONS = 3;
const SAVED_PLAN_STATES = 4;
const CHUNK = 640;
const MANDATORY_EVERY = 12;

export function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

type BoxField = keyof WorldBox;
const BOX_FIELDS: ReadonlyArray<BoxField> = ["minX", "minY", "minZ", "maxX", "maxY", "maxZ"];

function throwingBox(box: WorldBox, field: BoxField, message: string): WorldBox {
  return Object.defineProperty({ ...box }, field, {
    get(): number {
      throw new Error(message);
    },
  });
}

interface TestModel extends PlanModelSource {
  readonly todays: PlacedForPlan;
  meetings: Float64Array;
}

function todaysEntry(model: PlanModelSource): PlacedForPlan {
  return {
    key: { chunkKey: model.handle.chunkKey, slot: model.handle.slot },
    ref: model.placeable.id,
    label: `${model.placeable.label} at stud ${model.handle.x / STUD_LDU}, ${model.handle.z / STUD_LDU}`,
    box: model.box,
  };
}

interface TestPiece {
  readonly chunkKey: number;
  readonly ref: string;
  readonly title: string;
  readonly box: WorldBox;
  readonly outline: TrackOutline | null;
  run: number;
}

const OUTLINE_UNIT = OUTLINE_UNITS_PER_LDU;
const STRAIGHT_STUDS = 16;
const STRAIGHT_LDU = STRAIGHT_STUDS * STUD_LDU;
const STRAIGHT_TAB_LDU = 9;
const STRAIGHT_HALF_WIDTH_LDU = 80;
const STRAIGHT_HEIGHT_LDU = 8;
const EAST = 0;
const WEST = 8;
const STRAIGHT_EDGES = new OutlineEdges([
  [
    [-STRAIGHT_TAB_LDU * OUTLINE_UNIT, -STRAIGHT_HALF_WIDTH_LDU * OUTLINE_UNIT],
    [(STRAIGHT_LDU + STRAIGHT_TAB_LDU) * OUTLINE_UNIT, -STRAIGHT_HALF_WIDTH_LDU * OUTLINE_UNIT],
    [(STRAIGHT_LDU + STRAIGHT_TAB_LDU) * OUTLINE_UNIT, STRAIGHT_HALF_WIDTH_LDU * OUTLINE_UNIT],
    [-STRAIGHT_TAB_LDU * OUTLINE_UNIT, STRAIGHT_HALF_WIDTH_LDU * OUTLINE_UNIT],
  ],
]);

function planeStuds(xStuds: number, zStuds: number) {
  return zeta16([BigInt(xStuds), 0n, 0n, 0n, BigInt(zStuds), 0n, 0n, 0n]);
}

const STRAIGHT_ENDS: ReadonlyArray<Pose16> = [
  pose16(planeStuds(0, 0), WEST),
  pose16(planeStuds(STRAIGHT_STUDS, 0), EAST),
];

function straightAt(xStuds: number, zStuds: number): Pick<TestPiece, "outline" | "box"> {
  const outline = new TrackOutline(
    STRAIGHT_EDGES,
    pose16(planeStuds(xStuds, zStuds), EAST),
    STRAIGHT_ENDS,
  );
  return {
    outline,
    box: {
      minX: outline.minX,
      minY: 0,
      minZ: outline.minZ,
      maxX: outline.maxX,
      maxY: STRAIGHT_HEIGHT_LDU,
      maxZ: outline.maxZ,
    },
  };
}

const NO_PIECE = -1;
const NOT_A_MODEL = -1;

function standing({ id, shape, handle, beside, todays }: TestModel): PlanPlacement {
  const { key, ref, label, box } = todays;
  return {
    key,
    ref,
    label,
    box,
    shape,
    anchor: { x: handle.x, z: handle.z },
    source: id,
    beside: beside ?? NOTHING_BESIDE,
  };
}

class TestTrack implements PlanTrackSource {
  readonly pieces: TestPiece[] = [];
  readonly joins = new Map<number, number>();
  private joined: ReadonlyMap<number, number> = new Map();

  constructor(private readonly models: () => ReadonlyArray<TestModel>) {}

  get pieceCount(): number {
    return this.pieces.length;
  }

  writeFootprint(piece: number, delta: PlanDelta, kind: number): void {
    const { chunkKey: key, ref, title, box, outline } = this.pieces[piece] ?? this.missing(piece);
    const entry = delta.write(kind, TRACK_SEGMENT, piece, piece, ref, LABEL_NUMBERED, title);
    delta.outline[entry] = outline;
    delta.chunkKey[entry] = key;
    delta.labelA[entry] = piece + 1;
    delta.labelB[entry] = 0;
    BOX_FIELDS.forEach((field, k) => {
      delta.box[entry * BOX_STRIDE + k] = box[field];
    });
  }

  writeIssues(delta: PlanDelta): void {
    delta.writeTrackIssues();
    this.writeRuns(delta);
  }

  writeRuns(delta: PlanDelta): void {
    const runs = delta.writeTrackRuns(this.pieces.length);
    this.pieces.forEach((piece, p) => {
      runs[p] = this.runOf(p, piece);
    });
    for (const { id, shape } of this.models()) {
      const p = this.joins.get(id) ?? (id % 3 === 0 ? id % this.pieces.length : NO_PIECE);
      const piece = this.pieces[p];
      if (piece && shape && shape.footing.length > 0) {
        delta.trackRunModels.set(id, this.runOf(p, piece));
      }
    }
    this.joined = new Map(delta.trackRunModels);
  }

  geometry(): Array<PieceGeometry | null> {
    const runs = new Map<number, TrackOutline[]>();
    this.pieces.forEach((piece, p) => {
      if (!piece.outline) return;
      const run = this.runOf(p, piece);
      runs.set(run, [...(runs.get(run) ?? []), piece.outline]);
    });
    const models = this.models().toSorted((a, b) => a.order - b.order);
    const bodies = new Map<number, MovingRun>();
    for (const [run, outlines] of runs) {
      const joined = models.filter(({ id }) => this.joined.get(id) === run);
      bodies.set(run, { outlines, models: joined.map(standing) });
    }
    return this.pieces.map((piece, p) => {
      const run = bodies.get(this.runOf(p, piece));
      return piece.outline && run ? { outline: piece.outline, run } : null;
    });
  }

  private runOf(p: number, piece: TestPiece): number {
    return piece.run < this.pieces.length ? piece.run : p;
  }

  todays(): PlacedForPlan[] {
    return this.pieces.map((p, i) => ({
      key: { chunkKey: p.chunkKey, slot: i },
      ref: p.ref,
      label: `${p.title} #${i + 1}`,
      box: p.box,
    }));
  }

  private missing(piece: number): never {
    throw new Error(`no test piece ${piece}`);
  }
}

function anchor(read: () => number): number {
  try {
    const value = Math.round(read());
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

function attempt<T>(read: () => T): { readonly value: T } | { readonly threw: string } {
  try {
    return { value: read() };
  } catch (error) {
    return { threw: String(error) };
  }
}

function fiveFields(snapshot: PlanSnapshot): unknown {
  return {
    plans: snapshot.plans,
    checks: snapshot.checks,
    placements: snapshot.placements,
    sandboxPlacements: snapshot.sandboxPlacements,
    tableTopY: snapshot.tableTopY,
  };
}

const coverageKernel = await layoutKernelForTests();
const oracleGrower: BoundsGrower = (room, wanted, step) =>
  coverageKernel.boundsGrow(
    room.minX,
    room.maxX,
    wanted.minX,
    wanted.maxX,
    room.minZ,
    room.maxZ,
    wanted.minZ,
    wanted.maxZ,
    step,
  );
export const coverageOn = { kernel: coverageKernel };
export const layoutLink = await layoutLinkForTests();

export class Pair {
  readonly next: () => number;
  readonly sutBackend = new RecordingBackend();
  readonly todayBackend = new RecordingBackend();
  readonly sut: PlanService;
  readonly today = new TodaysPlanService(this.todayBackend);
  readonly delta = new PlanDelta();
  readonly track = new TestTrack(() => this.models);
  readonly throwing = new Set<WorldBox>();
  models: TestModel[] = [];
  removedLast: TestModel | null = null;
  private nextModel = 1;
  private nextSlot = 1;
  private readonly saved: PlanState[] = [];
  readonly hit = new Set<string>();

  constructor(
    readonly seed: number,
    next: () => number,
    layout: ConstructorParameters<typeof PlanService>[1] = layoutLink,
  ) {
    this.next = next;
    this.sut = new PlanService(this.sutBackend, layout);
  }

  int(n: number): number {
    return Math.floor(this.next() * n);
  }

  pick<T>(values: ReadonlyArray<T>): T {
    return values[this.int(values.length)] as T;
  }

  planIds(): string[] {
    return this.today.snapshot().plans.map((plan) => plan.id);
  }

  syncToday(): void {
    this.today.setPlacements(this.models, this.track.todays(), this.track.geometry());
  }

  randomBox(): WorldBox {
    const roll = this.next();
    const x = this.int(260) * 20 - 1200 + (roll < 0.05 ? this.next() : 0);
    const z = this.int(260) * 20 - 1200;
    const width = roll > 0.97 ? 0 : (1 + this.int(32)) * 20;
    const depth = (1 + this.int(32)) * 20;
    const y = this.int(4) * 24;
    if (roll > 0.995)
      return { minX: Number.NaN, minY: y, minZ: z, maxX: x, maxY: y + 24, maxZ: z + depth };
    if (roll > 0.99)
      return { minX: x, minY: y, minZ: z, maxX: x + 1e12, maxY: y + 24, maxZ: z + depth };
    return { minX: x, minY: y, minZ: z, maxX: x + width, maxY: y + 24, maxZ: z + depth };
  }

  newModel(box: WorldBox = this.randomBox(), label?: string): TestModel {
    const id = this.nextModel++;
    const x = anchor(() => box.minX);
    const z = anchor(() => box.minZ);
    const source: PlanModelSource = {
      id,
      order: id,
      handle: {
        chunkKey: chunkKey(Math.floor(x / CHUNK), Math.floor(z / CHUNK)),
        slot: this.nextSlot++,
        x,
        z,
        name: null,
      },
      placeable: { id: `ref-${this.int(5)}`, label: label ?? `Item ${this.int(5)}` },
      box,
      shape: this.next() < 0.5 ? this.pick(TEST_SHAPES) : null,
      carried: null,
      facts: this.randomFacts(),
      meetings: this.randomMeetings(),
      beside: this.randomBeside(),
    };
    return { ...source, todays: todaysEntry(source) };
  }

  randomBeside(): Float64Array {
    if (this.models.length === 0 || this.next() < 0.7) return NOTHING_BESIDE;
    return Float64Array.of(this.pick(this.models).id, 1 + this.int(15));
  }

  randomMeetings(): Float64Array {
    if (this.next() < 0.6) return NO_MEETINGS;
    const tables = this.today.snapshot().checks.flatMap((check) => check.tables);
    const met: number[] = [];
    for (let k = 1 + this.int(2); k > 0; k--) {
      const axis = this.next() < 0.5 ? ALONG_X : ALONG_Z;
      const table = tables.length > 0 && this.next() < 0.8 ? this.pick(tables).surface : null;
      const [line, low, high] =
        table === null
          ? [this.int(120) * 20 - 1200, -1200, 1200]
          : axis === ALONG_X
            ? [this.next() < 0.5 ? table.minZ : table.maxZ, table.minX, table.maxX]
            : [this.next() < 0.5 ? table.minX : table.maxX, table.minZ, table.maxZ];
      const from = low + this.next() * (high - low) - 200;
      const to = from + (1 + this.int(32)) * 20;
      met.push(axis, line, from, to, this.next() < 0.5 ? 1 : 0);
    }
    return Float64Array.from(met);
  }

  randomFacts(): Int32Array {
    const facts = emptyFacts();
    if (this.next() < 0.1) facts[FACT_FLAGS] = FLAG_UNMEASURED;
    if (this.next() < 0.15) facts[FACT_ROAD_JOINED] = this.int(20);
    if (this.next() < 0.1) facts[FACT_ROAD_MISMATCHED] = 1 + this.int(4);
    if (this.next() < 0.1) facts[FACT_UNMAPPED_REBRICKABLE] = 1 + this.int(5);
    if (this.next() < 0.1) facts[FACT_UNMAPPED_BRICKLINK] = 1 + this.int(5);
    if (this.next() < 0.1) facts[FACT_CUSTOM_PARTS] = 1 + this.int(5);
    const partner = this.next();
    if (partner < 0.08 && this.models.length > 0) {
      facts[FACT_OVERLAP_SEGMENT] = MODEL_SEGMENT;
      facts[FACT_OVERLAP_SOURCE] = this.pick(this.models).id;
    } else if (partner < 0.12 && this.track.pieces.length > 0) {
      facts[FACT_OVERLAP_SEGMENT] = TRACK_SEGMENT;
      facts[FACT_OVERLAP_SOURCE] = this.int(this.track.pieces.length);
    }
    return facts;
  }

  renumbered(model: TestModel): TestModel {
    const id = this.nextModel++;
    return { ...model, id, order: id };
  }

  unreadableModel(field: BoxField): TestModel {
    const plain = this.randomBox();
    const box = throwingBox(plain, field, `box ${field} is gone ${this.nextModel}`);
    this.throwing.add(box);
    return this.newModel(box);
  }

  view(removed: ReadonlyArray<TestModel>, added: ReadonlyArray<TestModel>): void {
    writeViewUpdate(this.delta, { removed, added });
    const gone = new Set(removed.map((model) => model.id));
    const partnersGone = this.models.filter(
      (model) =>
        !added.includes(model) &&
        model.facts[FACT_OVERLAP_SEGMENT] === MODEL_SEGMENT &&
        gone.has(model.facts[FACT_OVERLAP_SOURCE] ?? NO_OVERLAP_PARTNER),
    );
    for (const model of partnersGone) {
      model.facts[FACT_OVERLAP_SEGMENT] = NO_OVERLAP_PARTNER;
      model.facts[FACT_OVERLAP_SOURCE] = NO_OVERLAP_PARTNER;
    }
    writeModelUpdates(this.delta, partnersGone, partnersGone.length);
    this.sut.apply(this.delta);
    this.syncToday();
  }

  factUpdate(): void {
    if (this.models.length === 0) return this.place();
    const updated: TestModel[] = [];
    for (let k = 1 + this.int(3); k > 0; k--) {
      const model = this.pick(this.models);
      if (updated.includes(model)) continue;
      model.facts.set(this.randomFacts());
      if (this.next() < 0.3) model.meetings = this.randomMeetings();
      updated.push(model);
    }
    this.delta.reset();
    writeModelUpdates(this.delta, updated, updated.length);
    this.sut.apply(this.delta);
    this.syncToday();
  }

  place(model: TestModel = this.newModel()): void {
    this.models.push(model);
    this.view([], [model]);
  }

  remove(index = this.int(this.models.length)): void {
    const [model] = this.models.splice(index, 1);
    if (!model) return;
    this.removedLast = model;
    this.view([model], []);
  }

  rotate(index = this.int(this.models.length)): void {
    const [model] = this.models.splice(index, 1);
    if (!model) return;
    const box = model.box;
    const turned = this.throwing.has(box)
      ? box
      : { ...box, maxX: box.minX + (box.maxZ - box.minZ), maxZ: box.minZ + (box.maxX - box.minX) };
    const replacement = this.newModel(turned);
    this.models.push(replacement);
    this.view([model], [replacement]);
  }

  batch(): void {
    const removed: TestModel[] = [];
    for (let k = this.int(3); k > 0 && this.models.length > 0; k--) {
      const [model] = this.models.splice(this.int(this.models.length), 1);
      if (model) removed.push(model);
    }
    const added = Array.from({ length: 1 + this.int(5) }, () => this.newModel());
    this.models.push(...added);
    this.view(removed, added);
  }

  replaceInPlace(): void {
    const refs = [...new Set(this.models.map((m) => m.placeable.id))];
    if (refs.length === 0) return this.place();
    const ref = this.pick(refs);
    const removed = this.models.filter((m) => m.placeable.id === ref);
    this.models = this.models.filter((m) => m.placeable.id !== ref);
    const added = removed.map((model) => this.copyInPlace(model));
    this.models.push(...added);
    this.view(removed, added);
  }

  copyInPlace(model: TestModel): TestModel {
    const id = this.nextModel++;
    const source: PlanModelSource = {
      id,
      order: id,
      handle: model.handle,
      placeable: { ...model.placeable },
      box: this.throwing.has(model.box) ? model.box : { ...model.box },
      shape: model.shape,
      carried: model.carried,
      facts: model.facts.slice(),
      meetings: model.meetings,
      beside: model.beside ?? NOTHING_BESIDE,
    };
    return { ...source, todays: todaysEntry(source) };
  }

  undo(): void {
    const model = this.removedLast;
    if (!model) return this.place();
    const back = this.newModel(model.box);
    this.removedLast = null;
    this.models.push(back);
    this.view([], [back]);
  }

  redo(): void {
    this.remove(this.models.length - 1);
  }

  trackLay(laid = 1 + this.int(3)): void {
    for (let k = 0; k < laid; k++) {
      const p = this.track.pieces.length;
      this.track.pieces.push({
        chunkKey: -1 - chunkKey(this.int(6) - 3, this.int(6) - 3),
        ref: this.pick(["ldraw:53401", "ldraw:74746", "ldraw:2861"]),
        title: this.pick(["Straight", "Curve", "Switch"]),
        ...this.pieceGeometry(),
        run: this.randomRun(p),
      });
    }
    writeTrackLay(this.delta, this.track, laid);
    this.sut.apply(this.delta);
    this.syncToday();
  }

  layStraights(xStuds: ReadonlyArray<number>, zStuds: number): number {
    const first = this.track.pieces.length;
    for (const x of xStuds) {
      this.track.pieces.push({
        chunkKey:
          -1 -
          chunkKey(Math.floor((x * STUD_LDU) / CHUNK), Math.floor((zStuds * STUD_LDU) / CHUNK)),
        ref: "ldraw:74746",
        title: "Straight",
        ...straightAt(x, zStuds),
        run: first,
      });
    }
    writeTrackLay(this.delta, this.track, xStuds.length);
    this.sut.apply(this.delta);
    this.syncToday();
    return first;
  }

  pieceGeometry(): Pick<TestPiece, "outline" | "box"> {
    if (this.next() < 0.5) return { outline: null, box: this.randomBox() };
    return straightAt(this.int(260) - 60, this.int(260) - 60);
  }

  randomRun(p: number): number {
    return p > 0 && this.next() < 0.6 ? this.int(p) : p;
  }

  relabel(runs: (piece: number) => number = (p) => this.randomRun(p)): void {
    this.track.pieces.forEach((piece, p) => {
      piece.run = runs(p);
    });
    this.delta.reset();
    this.track.writeRuns(this.delta);
    this.sut.apply(this.delta);
    this.syncToday();
  }

  switchThrow(piece = this.int(this.track.pieces.length)): void {
    const old = this.track.pieces[piece];
    if (!old) return this.trackLay();
    this.track.pieces[piece] = { ...old, ref: `${old.ref}-thrown`, ...this.pieceGeometry() };
    writeTrackThrow(this.delta, this.track, piece);
    this.sut.apply(this.delta);
    this.syncToday();
  }

  unsupportedEdit(): void {
    const pieces = new Set<number>();
    for (let piece = 0; piece < MAX_PIECES + 2; piece++) {
      if (this.next() < 0.3) pieces.add(piece);
    }
    const models = new Set<number>();
    for (const model of this.models) if (this.next() < 0.3) models.add(model.id);
    if (this.next() < 0.2) models.add(this.nextModel);
    const carriers = new Set<number>();
    for (const model of this.models) if (this.next() < 0.2) carriers.add(model.id);
    const unmeasuredPieces = new Set<number>();
    for (let piece = 0; piece < MAX_PIECES + 2; piece++) {
      if (this.next() < 0.3) unmeasuredPieces.add(piece);
    }
    const unmeasuredCarriers = new Set<number>();
    for (const model of this.models) if (this.next() < 0.3) unmeasuredCarriers.add(model.id);
    this.both((s) =>
      s.setUnsupported({ notHeld: pieces, unmeasured: unmeasuredPieces }, models, {
        notHeld: carriers,
        unmeasured: unmeasuredCarriers,
      }),
    );
  }

  private trainBlocks: ReadonlyMap<number, TrainBlock> = new Map();
  private trainGap: TrainClearanceGap | null = null;

  setTrainClearance(blocks: ReadonlyMap<number, TrainBlock>, gap: TrainClearanceGap | null): void {
    this.trainBlocks = blocks;
    this.trainGap = gap;
    this.both((s) => s.setTrainClearance(blocks, gap));
  }

  placeInPlan(): void {
    const region = this.sut.plans()[0];
    if (!region) return this.place();
    const room = roomRect(region);
    const x = Math.ceil(room.minX / STUD_LDU) * STUD_LDU + 2 * STUD_LDU;
    const z = Math.ceil(room.minZ / STUD_LDU) * STUD_LDU + 2 * STUD_LDU;
    this.place(
      this.newModel({
        minX: x,
        minY: 0,
        minZ: z,
        maxX: x + 2 * STUD_LDU,
        maxY: 24,
        maxZ: z + 2 * STUD_LDU,
      }),
    );
  }

  blockUpcoming(): void {
    const blocks = new Map(this.trainBlocks);
    blocks.set(this.nextModel, { train: "my-log-train.ldr", piece: "a straight", proved: true });
    this.setTrainClearance(blocks, this.trainGap);
  }

  trainClearanceEdit(): void {
    const blocks = new Map<number, TrainBlock>();
    for (const model of this.models) {
      if (this.next() < 0.4) {
        blocks.set(model.id, {
          train: this.next() < 0.5 ? "10133-1 Locomotive" : "my-log-train.ldr",
          piece: this.next() < 0.5 ? "a curve" : null,
          proved: this.next() < 0.7,
        });
      }
    }
    if (this.next() < 0.2) {
      blocks.set(this.nextModel, { train: "10133-1 Locomotive", piece: null, proved: true });
    }
    const roll = this.next();
    const gap: TrainClearanceGap | null =
      roll < 0.15
        ? { kind: "unchecked", reason: "the layout engine didn't load in this browser" }
        : roll < 0.3
          ? { kind: "checking" }
          : null;
    this.setTrainClearance(blocks, gap);
  }

  clearanceEdit(): void {
    const heights = (): PlateHeights => {
      const needPlates = 1 + this.int(40);
      return { needPlates, hasPlates: this.int(needPlates) };
    };
    const track = new Map<number, PlateHeights>();
    for (let piece = 0; piece < MAX_PIECES + 2; piece++) {
      if (this.next() < 0.2) track.set(piece, heights());
    }
    const models = new Map<number, PlateHeights>();
    for (const model of this.models) if (this.next() < 0.2) models.set(model.id, heights());
    const train = this.pick(CLEARANCE_TRAINS);
    this.both((s) => s.setLowClearance(track, models, train));
  }

  load(): void {
    this.models = this.models
      .filter(() => this.next() < 0.8)
      .toSorted(() => this.next() - 0.5)
      .map((model) => this.renumbered(model));
    for (const model of this.models) {
      model.facts[FACT_OVERLAP_SEGMENT] = NO_OVERLAP_PARTNER;
      model.facts[FACT_OVERLAP_SOURCE] = NO_OVERLAP_PARTNER;
    }
    this.track.pieces.length = Math.min(this.track.pieces.length, this.int(MAX_PIECES));
    writeFullRebuild(this.delta, this.models, this.track);
    this.sut.apply(this.delta);
    this.syncToday();
  }

  both(run: (service: TodaysPlanService | PlanService) => unknown): void {
    const today = attempt(() => run(this.today));
    const sut = attempt(() => run(this.sut));
    if ("threw" in today !== "threw" in sut) this.mismatch("region edit outcome", sut, today);
  }

  mismatchList: unknown[] = [];
  step = 0;

  mismatch(what: string, sut: unknown, today: unknown): void {
    this.mismatchList.push({ seed: this.seed, step: this.step, what, sut, today });
  }

  mm(): number {
    const roll = this.next();
    if (roll < 0.04) return this.int(2000) + 0.5;
    if (roll < 0.06) return -this.int(100);
    return this.int(4000);
  }

  newPlan(): NewPlan {
    return {
      name: `Plan ${this.int(9)}`,
      roomWidthMm: 1000 + this.int(3000),
      roomDepthMm: 1000 + this.int(3000),
      originChunkX: this.int(3) - 2,
      originChunkZ: this.int(3) - 2,
    };
  }

  table(): TableInput {
    return {
      name: `Table ${this.int(9)}`,
      rect: {
        x: this.mm(),
        z: this.mm(),
        width: 200 + this.int(2400),
        depth: 200 + this.int(1200),
      },
      heightMm: this.next() < 0.1 ? 900 : 750,
    };
  }

  obstacle(): VenueInput<"obstacles"> {
    return {
      name: `Pillar ${this.int(9)}`,
      rect: { x: this.mm(), z: this.mm(), width: 100 + this.int(400), depth: 100 + this.int(400) },
      kind: this.pick(OBSTACLE_KINDS),
    };
  }

  geometryPatch(): PlanPatch {
    return this.pick<PlanPatch>([
      { roomWidthMm: 1000 + this.int(3000) },
      { originChunkX: this.int(3) - 2 },
      { maxOverhangMm: this.int(60) },
      { maxReachMm: this.int(1500) },
      { name: `Renamed ${this.int(9)}`, roomDepthMm: 1000 + this.int(3000) },
    ]);
  }

  tableBeside(planId: string): TableInput | null {
    const tables = this.today.snapshot().plans.find((p) => p.id === planId)?.footprint.tables;
    if (!tables || tables.length === 0) return null;
    const { rect, heightMm } = this.pick(tables);
    const width = 200 + this.int(2400);
    const depth = 200 + this.int(1200);
    const along = this.int(400) - 200;
    return {
      name: `Table ${this.int(9)}`,
      rect:
        this.next() < 0.5
          ? { x: rect.x + rect.width, z: rect.z + along, width, depth }
          : { x: rect.x + along, z: rect.z + rect.depth, width, depth },
      heightMm,
    };
  }

  firstTable(planId: string): string | null {
    return (
      this.today.snapshot().plans.find((p) => p.id === planId)?.footprint.tables[0]?.id ?? null
    );
  }

  firstObstacle(planId: string): string | null {
    return (
      this.today.snapshot().plans.find((p) => p.id === planId)?.footprint.obstacles[0]?.id ?? null
    );
  }

  latticeRect(): LduRect {
    const minX = (this.int(48) - 24) * GUIDE_GRID_LDU;
    const minZ = (this.int(48) - 24) * GUIDE_GRID_LDU;
    return {
      minX,
      minZ,
      maxX: minX + (1 + this.int(16)) * GUIDE_GRID_LDU,
      maxZ: minZ + (1 + this.int(10)) * GUIDE_GRID_LDU,
    };
  }

  sutState(): PlanState {
    return {
      regions: this.sut.plans(),
      activePlanId: this.sut.activePlanId(),
      tableTypes: this.sut.tableTypes(),
    };
  }

  regionEdit(): void {
    this.saved.push(this.sutState());
    if (this.saved.length > SAVED_PLAN_STATES) this.saved.shift();
    const ids = this.planIds();
    const planId = ids.length > 0 ? this.pick(ids) : null;
    const roll = this.int(12);
    if (planId === null || (roll === 0 && ids.length < MAX_REGIONS)) {
      const plan = this.newPlan();
      this.both((s) => s.createPlan(plan));
      return;
    }
    const tableId = this.firstTable(planId);
    const obstacleId = this.firstObstacle(planId);
    const patch = this.geometryPatch();
    const table = this.table();
    const obstacle = this.obstacle();
    const name = `Renamed ${this.int(9)}`;
    const drawn = this.latticeRect();
    const saved = this.pick(this.saved);
    const edits: Array<(s: TodaysPlanService | PlanService) => unknown> = [
      (s) => s.updatePlan(planId, patch),
      (s) => s.updatePlan(planId, { name }),
      (s) => s.addTable(planId, table),
      (s) => s.addVenueItem(planId, "obstacles", obstacle),
      (s) => s.activatePlan(planId),
      (s) => s.activatePlan(null),
      (s) => s.drawTable(drawn),
      (s) => s.restore(saved),
    ];
    const beside = this.tableBeside(planId);
    if (beside) edits.push((s) => s.addTable(planId, beside));
    if (tableId) {
      edits.push((s) => s.updateTable(planId, tableId, { rect: table.rect }));
      edits.push((s) => s.updateTable(planId, tableId, { name }));
      edits.push((s) => s.removeTable(planId, tableId));
      edits.push((s) => s.placeTable(planId, tableId, drawn));
    }
    if (obstacleId) {
      edits.push((s) =>
        s.updateVenueItem(planId, "obstacles", obstacleId, { rect: obstacle.rect }),
      );
      edits.push((s) => s.removeVenueItem(planId, "obstacles", obstacleId));
    }
    if (this.next() < 0.08) edits.push((s) => s.removePlan(planId));
    this.both(this.pick(edits));
  }

  randomEdit(): void {
    const roll = this.next();
    if (roll < 0.26 && this.models.length < MAX_MODELS) return this.place();
    if (roll < 0.38) return this.models.length > 0 ? this.remove() : this.place();
    if (roll < 0.46) return this.models.length > 0 ? this.rotate() : this.place();
    if (roll < 0.51) return this.batch();
    if (roll < 0.55) return this.undo();
    if (roll < 0.57) return this.models.length > 0 ? this.redo() : this.place();
    if (roll < 0.62 && this.track.pieces.length < MAX_PIECES) return this.trackLay();
    if (roll < 0.65) return this.switchThrow();
    if (roll < 0.67) return this.track.pieces.length > 0 ? this.relabel() : this.trackLay();
    if (roll < 0.85) return this.regionEdit();
    if (roll < 0.87) return this.load();
    if (roll < 0.89) {
      const y = this.int(400) - 200;
      return this.both((s) => s.setTableTopY(y));
    }
    if (roll < 0.91) return this.place(this.unreadableModel(this.pick(BOX_FIELDS)));
    if (roll < 0.93) return this.unsupportedEdit();
    if (roll < 0.95) return this.factUpdate();
    if (roll < 0.97) return this.clearanceEdit();
    if (roll < 0.99) return this.replaceInPlace();
    const unreadable = this.models.findIndex((m) => this.throwing.has(m.box));
    if (unreadable >= 0) return this.remove(unreadable);
    return this.place();
  }

  boxesSeen(boxes: ReadonlyArray<WorldBox>): unknown[] {
    return boxes.map((box) =>
      this.throwing.has(box) ? { original: [...this.throwing].indexOf(box) } : { ...box },
    );
  }

  compare(): void {
    const todaySnap = this.today.snapshot();
    const sut = this.sut;
    const sameObject = (a: unknown, b: unknown, what: string): void => {
      if (!sameValue(a, b)) this.mismatch(what, a, b);
    };
    sameObject(sut.materialize(), fiveFields(todaySnap), "materialize");
    sameObject(sut.plans(), todaySnap.plans, "plans");
    sameObject(sut.activePlanId(), todaySnap.activePlanId, "activePlanId");
    sameObject(sut.tableTopY(), todaySnap.tableTopY, "tableTopY");
    sameObject(sut.placementCount(), todaySnap.placements.length, "placementCount");
    sameObject(sut.sandboxCount(), todaySnap.sandboxPlacements.length, "sandboxCount");
    const factsByKey = new Map(
      this.models.map((model) => [todaysPlacementId(model.todays.key), model.facts]),
    );
    const supportUnmeasured = this.today.supportUnmeasured();
    todaySnap.checks.forEach((check: PlanCheck) => {
      const id = check.regionId;
      const view = sut.regionView(id);
      sameObject(
        { room: view.room, tables: view.tables, obstacles: view.obstacles },
        { room: check.room, tables: check.tables, obstacles: check.obstacles },
        `regionView ${id}`,
      );
      sameObject(sut.insideCount(id), check.inside.length, `insideCount ${id}`);
      sameObject(sut.issueCount(id), check.issues.length, `issueCount ${id}`);
      sameObject(sut.issues(id), check.issues, `issues ${id}`);
      const notChecked = check.issues.some((issue) => issue.rule === "unchecked");
      const tally = (count: (facts: Int32Array) => number): number =>
        notChecked
          ? 0
          : check.inside.reduce((sum, key) => {
              const facts = factsByKey.get(todaysPlacementId(key));
              return sum + (facts ? count(facts) : 0);
            }, 0);
      const unmeasured = notChecked
        ? 0
        : check.inside.reduce((sum, key) => {
            const placement = todaysPlacementId(key);
            const flags = factsByKey.get(placement)?.[FACT_FLAGS] ?? 0;
            const waiting = (flags & FLAG_UNMEASURED) !== 0 || supportUnmeasured.has(placement);
            return sum + (waiting ? 1 : 0);
          }, 0);
      sameObject(
        [sut.joinedRoadCells(id), sut.unmeasuredCount(id), sut.customParts(id)],
        [
          tally((facts) => facts[FACT_ROAD_JOINED] ?? 0),
          unmeasured,
          tally((facts) => facts[FACT_CUSTOM_PARTS] ?? 0),
        ],
        `region tallies ${id}`,
      );
      sameObject(sut.seamTally(id), check.seams, `seam tally ${id}`);
    });
    sameObject(this.sutBackend.overlays, this.todayBackend.overlays, "overlays sent");
    sameObject(
      this.boxesSeen(this.sutBackend.boxes),
      this.boxesSeen(this.todayBackend.boxes),
      "issue boxes sent",
    );
    sameObject(
      attempt(() => JSON.stringify(sut.materialize())),
      attempt(() => JSON.stringify(fiveFields(todaySnap))),
      "#plan-state JSON",
    );
    sameObject(
      attempt(() => overviewWithItems(sut)),
      attempt(() => todaysOverviewOf(todaySnap)),
      "overviewOf",
    );
    sameObject(
      attempt(() => fitAllBox(sut, TODAYS_HOME_BOX)),
      attempt(() => todaysFitAllBox(todaySnap)),
      "fitAll",
    );
  }
}

export function deepSame(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every(
    (key) =>
      Object.hasOwn(b, key) &&
      deepSame((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  );
}

function sameValue(a: unknown, b: unknown): boolean {
  try {
    return deepSame(a, b);
  } catch {
    return false;
  }
}

interface MandatoryCase {
  readonly name: string;
  run(pair: Pair): void;
}

export function withPlan(pair: Pair): string {
  const ids = pair.planIds();
  if (ids[0]) return ids[0];
  const plan = pair.newPlan();
  pair.both((s) => s.createPlan(plan));
  return pair.planIds()[0] ?? "";
}

function unchecked(pair: Pair, then: (pair: Pair) => void): void {
  pair.place(pair.unreadableModel(pair.pick(["minX", "minZ", "maxX", "maxZ"])));
  then(pair);
}

const SEAM_ROOM_CHUNK_X = 20;
const SEAM_TABLE_WIDTH_MM = 1600;
const SEAM_TABLE_DEPTH_MM = 800;
const IN_STEP_STUDS = [800, 816, 832, 848];
const OUT_OF_STEP_STUDS = IN_STEP_STUDS.map((x) => x + 4);
const IN_STEP_ROW_STUDS = 30;
const OUT_OF_STEP_ROW_STUDS = 70;
const PAST_THE_SEAM_STUDS = 900;
const SEAM_TABLE_BACK_LDU = 2000;

type SeamRows = ReadonlyArray<string>;

function planWithASeam(pair: Pair): () => SeamRows {
  pair.both((s) =>
    s.createPlan({
      name: "Seam",
      roomWidthMm: 2 * SEAM_TABLE_WIDTH_MM,
      roomDepthMm: SEAM_TABLE_DEPTH_MM,
      originChunkX: SEAM_ROOM_CHUNK_X,
      originChunkZ: 0,
    }),
  );
  const planId = pair.planIds().at(-1) ?? "";
  for (const x of [0, SEAM_TABLE_WIDTH_MM]) {
    pair.both((s) =>
      s.addTable(planId, {
        name: `Seam ${x}`,
        rect: { x, z: 0, width: SEAM_TABLE_WIDTH_MM, depth: SEAM_TABLE_DEPTH_MM },
        heightMm: DEFAULT_TABLE_HEIGHT_MM,
      }),
    );
  }
  return () =>
    pair.sut
      .issues(planId)
      .filter((issue) => issue.rule === "trackSeam")
      .map((issue) => issue.message);
}

export function runsJoinedAndSplitAcrossASeam(pair: Pair): readonly [SeamRows, SeamRows, SeamRows] {
  const seamRows = planWithASeam(pair);
  const inStep = pair.layStraights(IN_STEP_STUDS, IN_STEP_ROW_STUDS);
  const outOfStep = pair.layStraights(OUT_OF_STEP_STUDS, OUT_OF_STEP_ROW_STUDS);
  pair.compare();
  const apart = seamRows();
  const runs = pair.track.pieces.map((piece) => piece.run);
  pair.relabel((p) => (p >= outOfStep ? inStep : (runs[p] ?? p)));
  pair.compare();
  const joined = seamRows();
  pair.relabel((p) => runs[p] ?? p);
  return [apart, joined, seamRows()];
}

export function moduleJoinedToARunAcrossASeam(pair: Pair): ReadonlyArray<SeamRows> {
  const seamRows = planWithASeam(pair);
  const first = pair.layStraights(OUT_OF_STEP_STUDS, OUT_OF_STEP_ROW_STUDS);
  const runs = pair.track.pieces.map((piece) => piece.run);
  const relabel = (): void => pair.relabel((p) => runs[p] ?? p);
  const [edgeX, rowZ] = [SEAM_ROOM_CHUNK_X * CHUNK, OUT_OF_STEP_ROW_STUDS * STUD_LDU - CHUNK / 2];
  const moduleAt = (minX: number, minZ: number, ...beside: number[]): TestModel => {
    const box = { minX, minY: 0, minZ, maxX: minX + CHUNK, maxY: 8, maxZ: minZ + CHUNK };
    const facts = emptyFacts();
    return { ...pair.newModel(box), shape: MODULE_SHAPE, facts, beside: Float64Array.from(beside) };
  };
  const module = moduleAt(edgeX, rowZ);
  const others = [
    moduleAt(PAST_THE_SEAM_STUDS * STUD_LDU, rowZ, module.id, flushSide(ALONG_Z, 1)),
    moduleAt(edgeX + 2 * CHUNK, SEAM_TABLE_BACK_LDU - CHUNK / 2),
  ];
  const seen: SeamRows[] = [];
  const look = (step: () => void): void => {
    step();
    pair.compare();
    seen.push(seamRows());
  };
  look(() => pair.place(module));
  pair.track.joins.set(module.id, first);
  look(relabel);
  look(() => pair.remove(pair.models.indexOf(module)));
  look(() => pair.place(module));
  for (const other of others) pair.track.joins.set(other.id, first);
  look(() => others.forEach((other) => pair.place(other)));
  look(relabel);
  pair.track.joins.set(module.id, NO_PIECE);
  look(relabel);
  pair.track.joins.clear();
  look(relabel);
  return seen;
}

function recover(pair: Pair): void {
  for (let i = pair.models.length - 1; i >= 0; i--) {
    const model = pair.models[i];
    if (model && pair.throwing.has(model.box)) pair.remove(i);
  }
}

const MANDATORY: ReadonlyArray<MandatoryCase> = [
  { name: "place", run: (p) => p.place() },
  {
    name: "replace in place: every copy of one ref rejoins the tail with a fresh id",
    run: (p) => p.replaceInPlace(),
  },
  { name: "remove", run: (p) => (p.models.length > 0 ? p.remove() : p.place()) },
  {
    name: "rotate moves the row to the tail",
    run: (p) => {
      p.place();
      p.place();
      p.rotate(0);
    },
  },
  { name: "a batch edit", run: (p) => p.batch() },
  {
    name: "undo and redo",
    run: (p) => {
      p.remove();
      p.undo();
      p.redo();
    },
  },
  {
    name: "a label-only rewrite joins two runs crossing a seam out of step, then splits them",
    run: runsJoinedAndSplitAcrossASeam,
  },
  {
    name: "a module at a table's edge joins a run crossing a seam out of step, leaves and comes back",
    run: moduleJoinedToARunAcrossASeam,
  },
  {
    name: "track lay between model edits",
    run: (p) => {
      p.place();
      p.trackLay(2);
      p.place();
    },
  },
  {
    name: "switch throw on a flagged piece mid-list",
    run: (p) => {
      const planId = withPlan(p);
      p.both((s) =>
        s.addTable(planId, {
          name: "T",
          rect: { x: 0, z: 0, width: 100, depth: 100 },
          heightMm: 750,
        }),
      );
      p.trackLay(3);
      p.switchThrow(Math.max(0, p.track.pieces.length - 2));
    },
  },
  { name: "load", run: (p) => p.load() },
  {
    name: "create a plan",
    run: (p) => {
      const plan = p.newPlan();
      p.both((s) => s.createPlan(plan));
    },
  },
  {
    name: "update a plan",
    run: (p) => {
      const id = withPlan(p);
      const patch = p.geometryPatch();
      p.both((s) => s.updatePlan(id, patch));
    },
  },
  {
    name: "remove the active plan",
    run: (p) => {
      const plan = p.newPlan();
      p.both((s) => s.createPlan(plan));
      const id = p.today.snapshot().activePlanId;
      if (id) p.both((s) => s.removePlan(id));
    },
  },
  {
    name: "name-only edit",
    run: (p) => {
      const id = withPlan(p);
      p.both((s) => s.updatePlan(id, { name: "Only a name" }));
    },
  },
  {
    name: "activatePlan",
    run: (p) => {
      const id = withPlan(p);
      p.both((s) => s.activatePlan(id));
    },
  },
  {
    name: "table add, update and remove",
    run: (p) => {
      const id = withPlan(p);
      const table = p.table();
      p.both((s) => s.addTable(id, table));
      const tableId = p.firstTable(id);
      if (!tableId) return;
      const rect = p.table().rect;
      p.both((s) => s.updateTable(id, tableId, { rect }));
      p.both((s) => s.removeTable(id, tableId));
    },
  },
  {
    name: "draw a table that starts a plan, then move it and draw another past the room",
    run: (p) => {
      p.both((s) => s.activatePlan(null));
      const rect = p.latticeRect();
      p.both((s) => s.drawTable(rect));
      const planId = p.today.snapshot().activePlanId;
      const tableId = planId === null ? null : p.firstTable(planId);
      if (planId === null || tableId === null) return;
      const moved = {
        minX: rect.minX - 3 * CHUNK_LDU,
        minZ: rect.minZ - 2 * CHUNK_LDU,
        maxX: rect.maxX + CHUNK_LDU,
        maxZ: rect.maxZ,
      };
      p.both((s) => s.placeTable(planId, tableId, moved));
      const far = p.latticeRect();
      p.both((s) => s.drawTable(far));
      p.place();
    },
  },
  {
    name: "restore earlier plan states across a created and a removed plan",
    run: (p) => {
      const before = p.sutState();
      const plan = p.newPlan();
      p.both((s) => s.createPlan(plan));
      const created = p.sutState();
      const id = withPlan(p);
      const table = p.table();
      p.both((s) => s.addTable(id, table));
      p.both((s) => s.restore(created));
      p.both((s) => s.restore(before));
      p.both((s) => s.restore(created));
      p.place();
    },
  },
  {
    name: "flag laid track and a model carrying track unsupported, other track and carriers not measured yet and some of the flagged ones too, then lay, throw, remove and rebuild around the flags",
    run: (p) => {
      withPlan(p);
      p.trackLay(3);
      p.place();
      p.place();
      const carrier = p.models.at(-1)?.id ?? -1;
      const waiting = p.models.at(-2)?.id ?? -1;
      p.both((s) =>
        s.setUnsupported(
          { notHeld: new Set([0, 2, MAX_PIECES + 1]), unmeasured: new Set([1, 2, MAX_PIECES]) },
          new Set(),
          { notHeld: new Set([carrier]), unmeasured: new Set([carrier, waiting]) },
        ),
      );
      p.trackLay(1);
      p.switchThrow(0);
      p.remove();
      p.load();
    },
  },
  {
    name: "put models in a train's way or leave them unproved, say clearance wasn't checked, then move, remove, reload and clear around them",
    run: (p) => {
      withPlan(p);
      for (let k = 0; k < 4; k++) p.place();
      p.trainClearanceEdit();
      p.compare();
      p.blockUpcoming();
      p.placeInPlan();
      p.compare();
      p.rotate();
      p.remove();
      p.undo();
      p.compare();
      p.trainClearanceEdit();
      p.load();
      p.compare();
      p.setTrainClearance(new Map(), null);
    },
  },
  {
    name: "obstacle add, update and remove",
    run: (p) => {
      const id = withPlan(p);
      const obstacle = p.obstacle();
      p.both((s) => s.addVenueItem(id, "obstacles", obstacle));
      const obstacleId = p.firstObstacle(id);
      if (!obstacleId) return;
      const rect = p.obstacle().rect;
      p.both((s) => s.updateVenueItem(id, "obstacles", obstacleId, { rect }));
      p.both((s) => s.removeVenueItem(id, "obstacles", obstacleId));
    },
  },
  {
    name: "negative and fractional mm",
    run: (p) => {
      const id = withPlan(p);
      p.both((s) =>
        s.addTable(id, {
          name: "Odd",
          rect: { x: -40, z: 12.5, width: 300.5, depth: 200 },
          heightMm: 750,
        }),
      );
    },
  },
  {
    name: "two overlapping regions",
    run: (p) => {
      const plan = p.newPlan();
      p.both((s) => s.createPlan(plan));
      p.both((s) =>
        s.createPlan({ ...plan, name: "Overlap", roomWidthMm: plan.roomWidthMm + 500 }),
      );
      p.place();
    },
  },
  {
    name: "unreadable first in order and recovery",
    run: (p) => {
      p.load();
      p.models.unshift(p.unreadableModel("minX"));
      p.load();
      recover(p);
    },
  },
  {
    name: "a second unreadable box",
    run: (p) =>
      unchecked(p, (q) => {
        q.place(q.unreadableModel("maxZ"));
        recover(q);
      }),
  },
  {
    name: "minY-only throw",
    run: (p) => {
      p.place(p.unreadableModel("minY"));
      recover(p);
    },
  },
  {
    name: "edits while unchecked",
    run: (p) =>
      unchecked(p, (q) => {
        const id = withPlan(q);
        q.place();
        q.remove(0);
        q.rotate(q.models.length - 1);
        q.batch();
        q.undo();
        q.redo();
        q.trackLay(1);
        q.switchThrow(0);
        q.both((s) => s.updatePlan(id, { roomWidthMm: 3000 }));
        const table = q.table();
        q.both((s) => s.addTable(id, table));
        const obstacle = q.obstacle();
        q.both((s) => s.addVenueItem(id, "obstacles", obstacle));
        q.both((s) => s.updatePlan(id, { name: "While unchecked" }));
        q.both((s) => s.activatePlan(id));
        q.both((s) => s.setTableTopY(16));
        q.load();
        recover(q);
      }),
  },
  {
    name: "odd boxes",
    run: (p) => {
      p.place(p.newModel({ minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 8, maxZ: 40 }));
      p.place(p.newModel({ minX: 3.25, minY: 0, minZ: 7.5, maxX: 1e15, maxY: 8, maxZ: 9 }));
      p.place(p.newModel({ minX: Number.NaN, minY: 0, minZ: 0, maxX: 10, maxY: 8, maxZ: 10 }));
    },
  },
  { name: "setTableTopY", run: (p) => p.both((s) => s.setTableTopY(-24)) },
  {
    name: "NaN reach",
    run: (p) => {
      const id = withPlan(p);
      p.both((s) => s.updatePlan(id, { maxOverhangMm: Number.NaN }));
      p.place();
    },
  },
  {
    name: "flag models too low under a train, then rename the train",
    run: (p) => {
      withPlan(p);
      p.place();
      p.place();
      const low = new Map(
        p.models.slice(-2).map((model) => [model.id, { needPlates: 9, hasPlates: 3 }]),
      );
      p.both((s) => s.setLowClearance(new Map(), low, "my tall train"));
      p.compare();
      p.both((s) => s.setLowClearance(new Map(), low, "my other train"));
    },
  },
  {
    name: "infinite reach",
    run: (p) => {
      const id = withPlan(p);
      p.both((s) => s.updatePlan(id, { maxOverhangMm: 4e307 }));
      p.place();
    },
  },
];

export function runSeed(seed: number): { mismatches: unknown[]; missed: string[] } {
  const pair = new Pair(seed, lcg(seed));
  let mandatory = 0;
  for (pair.step = 0; pair.step < EDITS; pair.step++) {
    const due = pair.step % MANDATORY_EVERY === 0 ? MANDATORY[mandatory] : undefined;
    if (due) {
      due.run(pair);
      pair.hit.add(due.name);
      mandatory++;
    } else {
      pair.randomEdit();
    }
    pair.compare();
    if (pair.mismatchList.length > 0) break;
  }
  return {
    mismatches: pair.mismatchList.slice(0, 3),
    missed: MANDATORY.map((c) => c.name).filter((name) => !pair.hit.has(name)),
  };
}
