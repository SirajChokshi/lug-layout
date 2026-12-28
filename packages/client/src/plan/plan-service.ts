import {
  headroomView,
  NO_HEADROOM,
  type HeadroomReport,
  type HeadroomView,
} from "./bridge-headroom.ts";
import { runJudge } from "../edit/run-frame-judge.ts";
import { PLACEMENT_SUBJECT, type Subject } from "@brr/schema/outcome";
import type { RealSetMatch } from "@brr/schema/bundle";
import {
  lowestFreeName,
  locationText,
  PLAN_NOUN,
  type CoverageKernel,
  BOX_MAX_X,
  BOX_MAX_Y,
  BOX_MAX_Z,
  BOX_MIN_X,
  BOX_MIN_Y,
  BOX_MIN_Z,
  BOX_READ,
  BOX_STRIDE,
  NO_ROW,
  PlanEvaluation,
  floorRects,
  isMarker,
  lowestFreeTableNumber,
  numberedByName,
  rememberTableEdit,
  tableName,
  isolatedLoops,
  markedEnds,
  reachBands,
  mmRectFromWorld,
  mmRectInWorld,
  wallBounds,
  MODEL_SEGMENT,
  placementInside,
  regionAround,
  regionAroundEach,
  type BoundsGrower,
  retypedRegion,
  turnsFollowed,
  turnsLostBySquaring,
  tableJoints,
  tableTypeSize,
  TRACK_SEGMENT,
  turnedTable,
  uncheckedPlan,
  withEndMarked,
  withLoopIsolated,
  withoutTable,
  withTablesJoined,
  withTypeKept,
  WRITE_UPDATE,
  type ConnectionCheck,
  type ElementsDescriber,
  type EndMark,
  type IsolatedLoop,
  type LduRect,
  type MarkedEnd,
  type MarkedEndCounts,
  type PlacementKey,
  type PlanChange,
  type PlanCheck,
  type PlanContents,
  type PlanCrossing,
  type PlanDelta,
  type PlanIssue,
  type MmRect,
  type PlanRegion,
  type PlanAisle,
  type PlanRegionContext,
  type PlanState,
  type PlanTable,
  type PieceBox,
  type PlanVenue,
  type PlateHeights,
  type ReachBands,
  type ReachContext,
  type SeamTally,
  type TableJoint,
  type ParallelTrackState,
  type TrainBlock,
  type TrainClearanceGap,
  type TableTop,
  type TableTurn,
  type TableType,
  type TrackEndPoint,
  type UnloadedPoint,
  type VenueItems,
  type VenueList,
} from "@brr/domain";
import { chunkOf, lduFromMm } from "@brr/math";
import { decode, type Decoded, type Issue } from "@brr/schema/decode";
import {
  comparePieceBoxes,
  TABLE_TYPE_ID_MAX,
  TableTypeRecordV2,
  WORLD_NAME_MAX_LENGTH,
  type PlanRecordV2,
  type AisleSide,
} from "@brr/schema/world";
import { SCENE_BACKEND, type ISceneBackend, type PlanOverlay, type WorldBox } from "@brr/render";
import { inject, injectable } from "inversify";
import {
  isLayoutPending,
  LAYOUT_PENDING,
  raiseLater,
  type LayoutLink,
} from "../layout/layout-link.ts";
import { LAYOUT_LINK } from "../tokens.ts";
import { unusedName } from "../edit/numbered-name.ts";
import { reasonLine } from "../outcomes/reason-text.ts";
import {
  marksOf,
  planIdAt,
  storedTableIdsOf,
  tableIdOf,
  venueItemIdOf,
  venueOf,
  withPlanIds,
} from "./plan-document.ts";
import { nextTableRect } from "./next-table.ts";
import { pendingPlanCoverage, planCoverage, type PlanCoverage } from "./plan-coverage.ts";
import { decodeTableFits, encodeTableFits } from "./placements-box.ts";

export const DEFAULT_MAX_OVERHANG_MM = 0;
export const DEFAULT_MAX_REACH_MM = 750;
export const DEFAULT_TABLE_HEIGHT_MM = 750;
const NO_CARRIERS: ReadonlySet<number> = new Set();

export interface PlacedForPlan {
  readonly key: PlacementKey;
  readonly ref: string;
  readonly label: string;
  readonly box: WorldBox;
}

export interface PlanStateDump {
  readonly plans: ReadonlyArray<PlanRegion>;
  readonly checks: ReadonlyArray<PlanCheck>;
  readonly placements: ReadonlyArray<PlacedForPlan>;
  readonly sandboxPlacements: ReadonlyArray<PlacementKey>;
  readonly tableTopY: number;
}

export interface PlanView {
  readonly room: LduRect;
  readonly tables: ReadonlyArray<TableTop>;
  readonly obstacles: ReadonlyArray<LduRect>;
}

export type PlanRowSegment = "model" | "track";

export interface PlanRealSet {
  readonly key: PlacementKey;
  readonly label: string;
  readonly realSet: RealSetMatch;
}

export type RealSetLookup = (ref: string) => RealSetMatch | null;

export interface PlanPlacementsView {
  first(): number;
  next(row: number): number;
  segmentOf(row: number): PlanRowSegment;
  sourceOf(row: number): number;
  refOf(row: number): string;
  nameOf(row: number): string;
  labelOf(row: number): string;
  plainLabelOf(row: number): string;
  keyOf(row: number): PlacementKey;
  minX(row: number): number;
  minY(row: number): number;
  minZ(row: number): number;
  maxX(row: number): number;
  maxY(row: number): number;
  maxZ(row: number): number;
}

export interface NewPlan {
  readonly name: string;
  readonly roomWidthMm: number;
  readonly roomDepthMm: number;
  readonly originChunkX: number;
  readonly originChunkZ: number;
}

export type PlanPatch = Partial<
  Pick<PlanRegion, "name" | "originChunkX" | "originChunkZ" | "maxOverhangMm" | "maxReachMm">
> &
  Partial<Pick<PlanRegion["footprint"], "roomWidthMm" | "roomDepthMm">>;

export type TableInput = Omit<PlanTable, "id" | "number" | "typeId" | "owner">;
export type TableTypeInput = Omit<TableType, "id">;
export type VenueInput<L extends VenueList> = Omit<VenueItems[L], "id">;
export type TablePatch = Omit<Partial<TableInput>, "rect"> & {
  readonly rect?: Readonly<Partial<MmRect>>;
};
export interface WallGap {
  readonly left?: number;
  readonly back?: number;
}
export type VenuePatch<L extends VenueList> = Omit<Partial<VenueInput<L>>, "rect"> & {
  readonly rect?: Readonly<Partial<MmRect>>;
};

export interface DrawnTable {
  readonly planId: string;
  readonly tableId: string;
}

export interface TablePlacement {
  readonly id: string;
  readonly rect: LduRect;
}

export interface MarkedEndView extends MarkedEnd {
  readonly stale: boolean;
}

export interface IsolatedLoopView extends IsolatedLoop {
  readonly stale: boolean;
}

export interface SupportVerdicts {
  readonly notHeld: ReadonlySet<number>;
  readonly unmeasured: ReadonlySet<number>;
}

export interface MarkMoves {
  readonly ends: ReadonlyArray<{
    readonly from: TrackEndPoint;
    readonly to: TrackEndPoint;
    readonly kind: EndMark;
  }>;
  readonly loops: ReadonlyArray<{
    readonly from: ReadonlyArray<PieceBox>;
    readonly to: ReadonlyArray<PieceBox>;
  }>;
}

export const NO_MARK_MOVES: MarkMoves = { ends: [], loops: [] };

function withMarksMoved(plan: PlanRegion, { ends, loops }: MarkMoves): PlanRegion {
  let moved = plan;
  for (const { from } of ends) moved = withEndMarked(moved, from, null);
  for (const { to, kind } of ends) moved = withEndMarked(moved, to, kind);
  for (const { from } of loops) moved = withLoopIsolated(moved, from, false);
  for (const { to } of loops) {
    moved = withLoopIsolated(moved, to.toSorted(comparePieceBoxes), true);
  }
  return moved;
}

export type PlanEditScope = (notify: () => void) => void;

export interface IPlanService {
  subscribe(listener: () => void): () => void;
  version(): number;
  plans(): ReadonlyArray<PlanRegion>;
  storedTableIds(): ReadonlyMap<string, ReadonlyArray<string>>;
  activePlanId(): string | null;
  tableTopY(): number;
  regionView(planId: string): PlanView;
  tableRegions(): ReadonlyArray<PlanRegionContext>;
  insideCount(planId: string): number;
  issueCount(planId: string): number;
  joinedRoadCells(planId: string): number;
  unmeasuredCount(planId: string): number;
  customParts(planId: string): number;
  contents(planId: string): PlanContents | null;
  unloadedCount(planId: string): number;
  setUnloaded(points: ReadonlyArray<UnloadedPoint>): void;
  leftOutCount(planId: string): number;
  setLeftOut(points: ReadonlyArray<UnloadedPoint>): void;
  seamTally(planId: string): SeamTally;
  realSets(planId: string): ReadonlyArray<PlanRealSet>;
  contains(planId: string, row: number): boolean;
  tablesUnder(planId: string, rows: ReadonlyArray<number>): ReadonlyArray<ReadonlyArray<string>>;
  settle<T>(compute: () => T): Promise<T>;
  standingOnlyOn(planId: string, tableId: string): ReadonlyArray<PlacementKey> | null;
  containsBox(planId: string, box: WorldBox): boolean;
  issueVersion(planId: string): number;
  issues(planId: string): ReadonlyArray<PlanIssue>;
  displayedCoverage(planId: string): PlanCoverage;
  sandboxCount(): number;
  sandboxIssues(): ReadonlyArray<PlanIssue>;
  placementCount(): number;
  placements(): PlanPlacementsView;
  location(x: number, z: number, planId?: string): string;
  placedModelLocation(modelId: number, x: number, z: number): string;
  subjectLocation(x: number, z: number, subject?: Subject): string;
  locatedLabel(row: number, planId?: string): string;
  materialize(): PlanStateDump;
  apply(delta: PlanDelta): void;
  deferRebuild(rebuild: (() => PlanDelta) | null): void;
  rebuildPending(): boolean;
  setUnsupported(
    track: SupportVerdicts,
    models: ReadonlySet<number>,
    carriers: SupportVerdicts,
    heldByUnheld?: ReadonlySet<number>,
  ): void;
  setLowClearance(
    track: ReadonlyMap<number, PlateHeights>,
    models: ReadonlyMap<number, PlateHeights>,
    train: string,
  ): void;
  setRaisedTrack(track: ReadonlyMap<number, number>, models: ReadonlyMap<number, number>): void;
  setHeadroom(report: HeadroomReport): void;
  headroom(planId: string | null): HeadroomView | null;
  setTrackOverRoad(track: ReadonlySet<number>, models: ReadonlySet<number>): void;
  setCrossings(crossings: ReadonlyArray<PlanCrossing> | null): void;
  setTrainClearance(models: ReadonlyMap<number, TrainBlock>, gap: TrainClearanceGap | null): void;
  setParallelTracks(state: ParallelTrackState): void;
  setTrains(count: number): void;
  checkConnectionsWith(connections: ConnectionCheck | null): void;
  describeElementsWith(describe: ElementsDescriber | null): void;
  realSetsWith(lookup: RealSetLookup | null): void;
  createPlan(plan: NewPlan): string;
  updatePlan(planId: string, patch: PlanPatch): void;
  removePlan(planId: string): void;
  activatePlan(planId: string | null): void;
  tableTypes(): ReadonlyArray<TableType>;
  addTableType(input: TableTypeInput): Decoded<number>;
  updateTableType(typeId: number, patch: Partial<TableTypeInput>): ReadonlyArray<Issue>;
  removeTableType(typeId: number): void;
  addTable(planId: string, table: TableInput): string;
  addNextTable(planId: string, typeId?: number, turn?: TableTurn): string | null;
  updateTable(planId: string, tableId: string, patch: TablePatch): void;
  placeFromWalls(planId: string, tableId: string, gapMm: WallGap): void;
  setTableOwner(planId: string, tableId: string, owner: number | null): void;
  removeTable(planId: string, tableId: string): void;
  drawTable(rect: LduRect, typeId?: number, planId?: string): DrawnTable;
  drawAisle(rect: LduRect, planId?: string): string | null;
  placeAisle(planId: string, aisleId: string, rect: LduRect): void;
  placeTable(
    planId: string,
    tableId: string,
    rect: LduRect,
    marks?: MarkMoves,
    scope?: PlanEditScope,
  ): void;
  placeTables(
    planId: string,
    placements: ReadonlyArray<TablePlacement>,
    marks?: MarkMoves,
    scope?: PlanEditScope,
  ): void;
  turnTable(planId: string, tableId: string): void;
  fittedTable(planId: string, tableId: string): LduRect | null;
  fitTable(planId: string, tableId: string): void;
  fitVersion(): number;
  subscribeToFits(listener: () => void): () => void;
  addVenueItem<L extends VenueList>(planId: string, list: L, item: VenueInput<L>): string;
  updateVenueItem<L extends VenueList>(
    planId: string,
    list: L,
    itemId: string,
    patch: VenuePatch<L>,
  ): void;
  removeVenueItem(planId: string, list: VenueList, itemId: string): void;
  tableJoints(planId: string): ReadonlyArray<TableJoint>;
  joinTables(planId: string, first: number, second: number, oneTop: boolean): void;
  markedEnds(planId: string): ReadonlyArray<MarkedEndView>;
  markedEndCounts(planId: string): MarkedEndCounts;
  markEnd(planId: string, end: TrackEndPoint, kind: EndMark | null): void;
  isolatedLoops(planId: string): ReadonlyArray<IsolatedLoopView>;
  markLoopIsolated(planId: string, pieces: ReadonlyArray<PieceBox>, isolated: boolean): void;
  reachShown(): boolean;
  showReach(shown: boolean): void;
  tablesTakeLayout(): boolean;
  takeLayoutWithTables(taken: boolean): void;
  setTableTopY(y: number): void;
  showLayers(layers: PlanLayers): void;
  tablesShown(): boolean;
  onEdit(listener: (change: PlanChange) => void): () => void;
  editsWaiting(): boolean;
  onEditsWaiting(listener: () => void): () => void;
  onRenamed(listener: (renames: PlanRenames) => void): () => void;
  restore(state: PlanState): void;
  republish(): void;
  open(state: PlanState): void;
  reload(state: PlanState): void;
  addition(plan: PlanRecordV2): PlanChange;
}

export interface PlanLayers {
  readonly tablesShown: boolean;
  modelShown(id: number): boolean;
  pieceShown(piece: number): boolean;
  layerShown(layer: number): boolean;
}

const EVERY_LAYER_SHOWN: PlanLayers = {
  tablesShown: true,
  modelShown: () => true,
  pieceShown: () => true,
  layerShown: () => true,
};

const NO_PLAN_OVERLAYS: ReadonlyArray<PlanOverlay> = [];

interface UnreadableBox {
  readonly box: WorldBox;
  readonly caught: unknown;
}

interface CachedRealSets {
  readonly at: number;
  readonly sets: ReadonlyArray<PlanRealSet>;
}

interface UncheckedIssues {
  readonly at: number;
  readonly issues: ReadonlyArray<PlanIssue>;
}

const HEX_RADIX = 16;
const AISLE_NOUN = "Aisle";
const DRAWN_AISLE_SIDE: AisleSide = "crew";
const HEX_COLOR_DIGITS_FROM = 1;
const NO_SEAMS_MET: SeamTally = { joined: 0, butted: 0 };
const NO_SANDBOX_ISSUES: ReadonlyArray<PlanIssue> = [];
const NO_REAL_SETS: ReadonlyArray<PlanRealSet> = [];
const NO_MARKED_ENDS: MarkedEndCounts = { continues: 0, deadEnds: 0 };

function tableSrgb(top: TableTop, types: ReadonlyArray<TableType>): number | null {
  const type = top.typeId === undefined ? undefined : types.find((t) => t.id === top.typeId);
  return type ? Number.parseInt(type.color.slice(HEX_COLOR_DIGITS_FROM), HEX_RADIX) : null;
}

const knownBands = new WeakMap<PlanRegionContext, ReachBands>();

function bandsOf(view: PlanRegionContext, reach: ReachContext): ReachBands {
  const known = knownBands.get(view);
  if (known) return known;
  const bands = reachBands(reach, view.coverage.surfaces);
  knownBands.set(view, bands);
  return bands;
}

const NO_BAND = new Float64Array(0);

function reachOverlay(
  view: PlanRegionContext | undefined,
  tableTopY: number,
  bandShown: boolean,
): Pick<PlanOverlay, "reach"> {
  if (!view?.reach) return {};
  const { within, beyond } = bandsOf(view, view.reach);
  return { reach: { y: tableTopY, within: bandShown ? within : NO_BAND, beyond } };
}

function planOverlays(
  plans: ReadonlyArray<PlanRegion>,
  views: ReadonlyArray<PlanRegionContext>,
  tableTopY: number,
  activePlanId: string | null,
  types: ReadonlyArray<TableType>,
  reachShown: boolean,
): PlanOverlay[] {
  return plans.map((plan, i) => {
    const view = views[i];
    const heightMm = plan.footprint.tables[0]?.heightMm ?? 0;
    const floorY = tableTopY - lduFromMm(heightMm);
    const tables = (view?.tables ?? []).map((top) => ({
      minX: top.surface.minX,
      minY: tableTopY - lduFromMm(top.heightMm),
      minZ: top.surface.minZ,
      maxX: top.surface.maxX,
      maxY: tableTopY,
      maxZ: top.surface.maxZ,
      srgb: tableSrgb(top, types),
    }));
    const obstacles: WorldBox[] = [];
    const markers: WorldBox[] = [];
    (view?.obstacles ?? []).forEach((rect, at) => {
      const obstacle = plan.footprint.obstacles[at];
      const column = { ...rect, minY: floorY, maxY: tableTopY };
      (obstacle && isMarker(obstacle) ? markers : obstacles).push(column);
    });
    const onFloor = (rect: LduRect) => ({ ...rect, minY: floorY, maxY: floorY });
    const room = view?.room;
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
      ...reachOverlay(view, tableTopY, reachShown),
      active: plan.id === activePlanId,
    };
  });
}

function segmentName(segment: number): PlanRowSegment {
  if (segment === MODEL_SEGMENT) return "model";
  if (segment === TRACK_SEGMENT) return "track";
  throw new Error(`unknown plan row segment ${segment}`);
}

function sameSettings(a: PlanRegion, b: PlanRegion): boolean {
  return (
    a.name === b.name &&
    a.originChunkX === b.originChunkX &&
    a.originChunkZ === b.originChunkZ &&
    Object.is(a.maxOverhangMm, b.maxOverhangMm) &&
    Object.is(a.maxReachMm, b.maxReachMm) &&
    a.footprint.roomWidthMm === b.footprint.roomWidthMm &&
    a.footprint.roomDepthMm === b.footprint.roomDepthMm
  );
}

function onlyName(patch: object): boolean {
  for (const key of Object.keys(patch)) {
    if (key !== "name" && (patch as Record<string, unknown>)[key] !== undefined) return false;
  }
  return true;
}

function addedTableId(planId: string, tables: ReadonlyArray<PlanTable>): string {
  let at = tables.length + 1;
  while (tables.some((table) => table.id === `${planId}-added-${at}`)) at++;
  return `${planId}-added-${at}`;
}

function withDrawnTable(
  plan: PlanRegion,
  rect: LduRect,
  type: TableType | undefined,
  grow: BoundsGrower,
): { readonly region: PlanRegion } {
  const grown = regionAround(plan, rect, grow);
  const { tables } = grown.footprint;
  const number = lowestFreeTableNumber(tables);
  const table: PlanTable = {
    id: addedTableId(plan.id, tables),
    number,
    name: tableName(number),
    rect: mmRectFromWorld(grown, rect),
    heightMm: type?.heightMm ?? tables[0]?.heightMm ?? DEFAULT_TABLE_HEIGHT_MM,
    ...(type ? { typeId: type.id } : {}),
  };
  const drawn = withTypeKept(table, type ? [type] : []);
  return {
    region: { ...grown, footprint: { ...grown.footprint, tables: [...tables, drawn] } },
  };
}

function withDrawnAisle(
  plan: PlanRegion,
  aisleId: string,
  rect: LduRect,
  grow: BoundsGrower,
): PlanRegion {
  const grown = regionAround(plan, rect, grow);
  const { aisles } = grown.footprint;
  const aisle: PlanAisle = {
    id: aisleId,
    name: lowestFreeName(AISLE_NOUN, aisles),
    rect: mmRectFromWorld(grown, rect),
    side: DRAWN_AISLE_SIDE,
  };
  return { ...grown, footprint: { ...grown.footprint, aisles: [...aisles, aisle] } };
}

function withPlacedAisle(
  plan: PlanRegion,
  aisleId: string,
  rect: LduRect,
  grow: BoundsGrower,
): PlanRegion {
  const grown = regionAround(plan, rect, grow);
  const placed = mmRectFromWorld(grown, rect);
  const aisles = grown.footprint.aisles.map((aisle) =>
    aisle.id === aisleId ? { ...aisle, rect: placed } : aisle,
  );
  return { ...grown, footprint: { ...grown.footprint, aisles } };
}

function withPlacedTable(
  plan: PlanRegion,
  tableId: string,
  rect: LduRect,
  types: ReadonlyArray<TableType>,
  grow: BoundsGrower,
): PlanRegion {
  const grown = regionAround(plan, rect, grow);
  const placed = mmRectFromWorld(grown, rect);
  return {
    ...grown,
    footprint: {
      ...grown.footprint,
      tables: grown.footprint.tables.map((t) =>
        t.id === tableId ? withTypeKept({ ...t, rect: placed }, types) : t,
      ),
    },
  };
}

function mergedRect(current: MmRect, patch: Readonly<Partial<MmRect>>): MmRect {
  return {
    x: patch.x ?? current.x,
    z: patch.z ?? current.z,
    width: patch.width ?? current.width,
    depth: patch.depth ?? current.depth,
  };
}

function withResizedTable(
  plan: PlanRegion,
  tableId: string,
  patch: TablePatch,
  types: ReadonlyArray<TableType>,
  grow: BoundsGrower,
): PlanRegion {
  const tables = plan.footprint.tables.map((t) =>
    t.id === tableId
      ? withTypeKept(
          {
            ...t,
            ...patch,
            rect: patch.rect === undefined ? t.rect : mergedRect(t.rect, patch.rect),
          },
          types,
        )
      : t,
  );
  const resized = tables.find((t) => t.id === tableId);
  const next = { ...plan, footprint: { ...plan.footprint, tables } };
  return resized && patch.rect !== undefined
    ? regionAround(next, mmRectInWorld(next, resized.rect), grow)
    : next;
}

function tableBlocks(plan: PlanRegion): LduRect[] {
  const { obstacles, aisles } = plan.footprint;
  return [...obstacles.filter((obstacle) => !isMarker(obstacle)), ...aisles].map((area) =>
    mmRectInWorld(plan, area.rect),
  );
}

function withTurnedTable(plan: PlanRegion, tableId: string, grow: BoundsGrower): PlanRegion {
  const tables = plan.footprint.tables.map((t) => (t.id === tableId ? turnedTable(t) : t));
  const turned = tables.find((t) => t.id === tableId);
  if (!turned) return plan;
  const next = { ...plan, footprint: { ...plan.footprint, tables } };
  return regionAround(next, mmRectInWorld(next, turned.rect), grow);
}

export interface PlanRenames {
  readonly renamed: ReadonlyMap<string, string>;
  readonly dropped: ReadonlyMap<string, PlanRegion>;
  readonly returned: ReadonlyMap<string, PlanRegion>;
  readonly opened: boolean;
  readonly reloaded: boolean;
}

export function followedPlanId(planId: string, renames: PlanRenames): string | null {
  if (renames.opened || renames.dropped.has(planId)) return null;
  return renames.renamed.get(planId) ?? planId;
}

export class HeldPlan {
  private now: string | null;
  private readonly unfollow: () => void;

  constructor(
    private readonly plans: IPlanService,
    private readonly was: string,
  ) {
    this.now = was;
    this.unfollow = plans.onRenamed((renames) => {
      if (this.now !== null) this.now = followedPlanId(this.now, renames);
    });
  }

  get id(): string | null {
    const now = this.now;
    return now !== null && this.plans.plans().some(({ id }) => id === now) ? now : null;
  }

  item(id: string): string {
    return (this.now ?? this.was) + id.slice(this.was.length);
  }

  release(): void {
    this.unfollow();
  }
}

const NO_REGIONS: ReadonlyMap<string, PlanRegion> = new Map();
const OPENED: PlanRenames = {
  renamed: new Map(),
  dropped: NO_REGIONS,
  returned: NO_REGIONS,
  opened: true,
  reloaded: false,
};
const RELOADED: PlanRenames = { ...OPENED, reloaded: true };

function sameRegionIds(a: ReadonlyArray<PlanRegion>, b: ReadonlyArray<PlanRegion>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]?.id !== b[i]?.id) return false;
  }
  return true;
}

const worded = new WeakMap<ReadonlyArray<PlanIssue>, ReadonlyArray<PlanIssue>>();

function wordedIssues(issues: ReadonlyArray<PlanIssue>): ReadonlyArray<PlanIssue> {
  const known = worded.get(issues);
  if (known !== undefined) return known;
  const words = issues.some((issue) => issue.reason !== undefined)
    ? issues.map((issue) =>
        issue.reason === undefined ? issue : { ...issue, message: reasonLine(issue.reason) },
      )
    : issues;
  worded.set(issues, words);
  return words;
}

function farEdges(items: ReadonlyArray<{ readonly rect: MmRect }>) {
  return {
    width: Math.max(0, ...items.map(({ rect }) => rect.x + rect.width)),
    depth: Math.max(0, ...items.map(({ rect }) => rect.z + rect.depth)),
  };
}

function sizedByRooms(before: PlanRegion, edited: PlanRegion): PlanRegion {
  const { rooms, tables, obstacles, aisles } = edited.footprint;
  if (rooms.length === 0) return edited;
  const walls = farEdges(before.footprint.rooms);
  const holds = farEdges([...rooms, ...tables, ...obstacles, ...aisles]);
  const { roomWidthMm, roomDepthMm } = edited.footprint;
  return {
    ...edited,
    footprint: {
      ...edited.footprint,
      roomWidthMm:
        walls.width === before.footprint.roomWidthMm
          ? Math.min(roomWidthMm, holds.width)
          : roomWidthMm,
      roomDepthMm:
        walls.depth === before.footprint.roomDepthMm
          ? Math.min(roomDepthMm, holds.depth)
          : roomDepthMm,
    },
  };
}

@injectable()
export class PlanService implements IPlanService {
  private readonly grow: BoundsGrower = (room, wanted, step) => {
    const layout = this.layout;
    return layout.boundsGrow(
      Float64Array.of(
        room.minX,
        room.maxX,
        wanted.minX,
        wanted.maxX,
        room.minZ,
        room.maxZ,
        wanted.minZ,
        wanted.maxZ,
        step,
      ),
    );
  };
  private readonly listeners = new Set<() => void>();
  private readonly editListeners = new Set<(change: PlanChange) => void>();
  private readonly deliver = (listener: () => void): void => listener();
  private readonly evaluation: PlanEvaluation;
  private headroomReport: HeadroomReport = NO_HEADROOM;
  private realSetOf: RealSetLookup | null = null;
  private readonly realSetsRead = new Map<string, CachedRealSets>();
  private realSetsReadFor: RealSetLookup | null = null;
  private realSetsReadIn: ReadonlyArray<PlanRegion> = [];
  private readonly unreadable = new Map<number, UnreadableBox>();
  private readonly uncheckedIssues = new Map<string, UncheckedIssues>();
  private readonly displayed = new Map<string, PlanCoverage>();
  private readonly boxScratch = new Float64Array(BOX_STRIDE);
  private readonly renameListeners = new Set<(renames: PlanRenames) => void>();
  private readonly shiftedFrom = new WeakMap<PlanRegion, PlanRegion>();
  private storedIds: ReadonlyMap<string, ReadonlyArray<string>> = new Map();
  private regions: ReadonlyArray<PlanRegion> = [];
  private active: string | null = null;
  private types: ReadonlyArray<TableType> = [];
  private turnedBeforeSquare = new Map<number, ReadonlySet<string>>();
  private readonly turnsAt = new WeakMap<
    ReadonlyArray<PlanRegion>,
    ReadonlyMap<number, ReadonlySet<string>>
  >();
  private topY = 0;
  private reach = false;
  private layoutTaken = true;
  private changes = 0;
  private fitAnswers = 0;
  private readonly fitListeners = new Set<() => void>();
  private fitPending = false;
  private fits: {
    readonly changes: number;
    readonly fitted: ReadonlyMap<string, LduRect> | null;
  } | null = null;
  private regionContexts: ReadonlyArray<PlanRegionContext> = [];
  private tabledRegions: ReadonlyArray<PlanRegionContext> = [];
  private readonly view: PlanPlacementsView;

  private layers: PlanLayers = EVERY_LAYER_SHOWN;
  private issueBoxesStale = false;

  private static runsJudged(service: PlanService): void {
    service.evaluation.resetChanges();
    if (service.evaluation.recountRuns()) service.afterChange(false);
  }

  constructor(
    @inject(SCENE_BACKEND) private readonly backend: ISceneBackend,
    @inject(LAYOUT_LINK)
    private readonly layout: Pick<
      LayoutLink,
      "boundsGrow" | "planCoverage" | "start" | "onAnswers" | "waiting" | "settle"
    >,
  ) {
    void layout.start();
    layout.onAnswers(this.resumeEdits);
    const coverage: CoverageKernel = layout.planCoverage;
    this.evaluation = new PlanEvaluation(coverage);
    runJudge.subscribe(this, PlanService.runsJudged);
    coverage.remote?.onSettled(() => {
      if (coverage.remote?.installed === false) return;
      this.evaluation.resetChanges();
      const changed = this.evaluation.recheckCoverage();
      if (changed || !this.evaluation.coverageUnsettled()) this.afterChange(false);
    });
    const rows = this.evaluation.rows;
    this.view = {
      first: () => rows.first(),
      next: (row) => rows.after(row),
      segmentOf: (row) => segmentName(rows.segment[row] ?? -1),
      sourceOf: (row) => rows.source[row] ?? -1,
      refOf: (row) => rows.refOf(row),
      nameOf: (row) => rows.nameOf(row),
      labelOf: (row) => this.locatedLabel(row),
      plainLabelOf: (row) => rows.labelOf(row),
      keyOf: (row) => rows.keyOf(row),
      minX: (row) => this.edge(row, BOX_MIN_X, "minX"),
      minY: (row) => this.edge(row, BOX_MIN_Y, "minY"),
      minZ: (row) => this.edge(row, BOX_MIN_Z, "minZ"),
      maxX: (row) => this.edge(row, BOX_MAX_X, "maxX"),
      maxY: (row) => this.edge(row, BOX_MAX_Y, "maxY"),
      maxZ: (row) => this.edge(row, BOX_MAX_Z, "maxZ"),
    };
  }

  private edge(row: number, offset: number, field: keyof WorldBox): number {
    const rows = this.evaluation.rows;
    if (rows.boxState[row] === BOX_READ) return rows.box[row * BOX_STRIDE + offset] ?? Number.NaN;
    const original = this.unreadable.get(row);
    return original ? original.box[field] : Number.NaN;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  version(): number {
    return this.changes;
  }

  plans(): ReadonlyArray<PlanRegion> {
    return this.regions;
  }

  activePlanId(): string | null {
    return this.active;
  }

  tableTopY(): number {
    return this.topY;
  }

  regionView(planId: string): PlanView {
    return this.evaluation.context(this.indexOf(planId));
  }

  tableRegions(): ReadonlyArray<PlanRegionContext> {
    const evaluation = this.evaluation;
    const count = evaluation.regionCount;
    const known = this.regionContexts;
    let same = known.length === count;
    for (let index = 0; same && index < count; index++) {
      same = known[index] === evaluation.context(index);
    }
    if (same) return this.tabledRegions;
    const contexts: PlanRegionContext[] = [];
    for (let index = 0; index < count; index++) contexts.push(evaluation.context(index));
    this.regionContexts = contexts;
    this.tabledRegions = contexts.filter((ctx) => ctx.tables.length > 0);
    return this.tabledRegions;
  }

  insideCount(planId: string): number {
    const index = this.indexOf(planId);
    return this.evaluation.unchecked() ? 0 : this.evaluation.insideCount(index);
  }

  issueCount(planId: string): number {
    const index = this.indexOf(planId);
    return this.evaluation.unchecked() ? 1 : this.evaluation.issueCount(index);
  }

  joinedRoadCells(planId: string): number {
    const index = this.indexOf(planId);
    return this.evaluation.unchecked() ? 0 : this.evaluation.joinedRoadCells(index);
  }

  unmeasuredCount(planId: string): number {
    const index = this.indexOf(planId);
    return this.evaluation.unchecked()
      ? 0
      : this.evaluation.unmeasuredCount(index) +
          this.evaluation.pendingRuns(index) +
          (runJudge.busy() ? 1 : 0) +
          (this.evaluation.coverageUnsettled() ? 1 : 0);
  }

  customParts(planId: string): number {
    const index = this.indexOf(planId);
    return this.evaluation.unchecked() ? 0 : this.evaluation.customParts(index);
  }

  contents(planId: string): PlanContents | null {
    const index = this.indexOf(planId);
    if (this.evaluation.unchecked()) return null;
    const contents = this.evaluation.contents(index);
    return this.headroomReport.pending ? { ...contents, clearanceMeasured: false } : contents;
  }

  unloadedCount(planId: string): number {
    return this.evaluation.unloadedCount(this.indexOf(planId));
  }

  setUnloaded(points: ReadonlyArray<UnloadedPoint>): void {
    const evaluation = this.evaluation;
    evaluation.resetChanges();
    const before = evaluation.version;
    evaluation.setUnloaded(points);
    if (evaluation.version !== before) this.afterChange(false);
  }

  leftOutCount(planId: string): number {
    return this.evaluation.leftOutCount(this.indexOf(planId));
  }

  setLeftOut(points: ReadonlyArray<UnloadedPoint>): void {
    const evaluation = this.evaluation;
    evaluation.resetChanges();
    const before = evaluation.version;
    evaluation.setLeftOut(points);
    if (evaluation.version !== before) this.afterChange(false);
  }

  seamTally(planId: string): SeamTally {
    const index = this.indexOf(planId);
    return this.evaluation.unchecked() ? NO_SEAMS_MET : this.evaluation.seamTally(index);
  }

  realSets(planId: string): ReadonlyArray<PlanRealSet> {
    const lookup = this.realSetOf;
    if (lookup === null || this.evaluation.unchecked()) return NO_REAL_SETS;
    const index = this.indexOf(planId);
    const at = this.evaluation.version;
    if (lookup !== this.realSetsReadFor || this.regions !== this.realSetsReadIn) {
      this.realSetsRead.clear();
      this.realSetsReadFor = lookup;
      this.realSetsReadIn = this.regions;
    }
    const cached = this.realSetsRead.get(planId);
    if (cached !== undefined && cached.at === at) return cached.sets;
    const rows = this.evaluation.rows;
    const sets: PlanRealSet[] = [];
    for (let row = rows.first(); row !== NO_ROW; row = rows.after(row)) {
      if (!this.evaluation.isInside(index, row)) continue;
      const realSet = lookup(rows.refOf(row));
      if (realSet !== null)
        sets.push({ key: rows.keyOf(row), label: this.locatedLabel(row, planId), realSet });
    }
    this.realSetsRead.set(planId, { at, sets });
    return sets;
  }

  contains(planId: string, row: number): boolean {
    const index = this.indexOf(planId);
    return !this.evaluation.unchecked() && this.evaluation.isInside(index, row);
  }

  settle<T>(compute: () => T): Promise<T> {
    return this.layout.settle(() => {
      const result = compute();
      if (this.evaluation.coverageUnsettled()) throw LAYOUT_PENDING;
      return result;
    });
  }

  tablesUnder(planId: string, rows: ReadonlyArray<number>): ReadonlyArray<ReadonlyArray<string>> {
    return this.evaluation.tablesOfRows(this.indexOf(planId), rows, false);
  }

  standingOnlyOn(planId: string, tableId: string): ReadonlyArray<PlacementKey> | null {
    const evaluation = this.evaluation;
    const rows = evaluation.rows;
    const index = this.indexOf(planId);
    if (evaluation.unchecked() || evaluation.unloadedOn(index, tableId)) return null;
    const asked: number[] = [];
    for (let row = rows.first(); row !== NO_ROW; row = rows.after(row)) asked.push(row);
    const tables = evaluation.tablesOfRows(index, asked, true);
    return asked.flatMap((row, i) => {
      const [under, other] = tables[i] ?? [];
      return under === tableId && other === undefined ? [rows.keyOf(row)] : [];
    });
  }

  containsBox(planId: string, box: WorldBox): boolean {
    const index = this.indexOf(planId);
    if (this.evaluation.unchecked()) return false;
    const scratch = this.boxScratch;
    scratch[BOX_MIN_X] = box.minX;
    scratch[BOX_MIN_Y] = box.minY;
    scratch[BOX_MIN_Z] = box.minZ;
    scratch[BOX_MAX_X] = box.maxX;
    scratch[BOX_MAX_Y] = box.maxY;
    scratch[BOX_MAX_Z] = box.maxZ;
    return placementInside(this.evaluation.context(index), scratch, 0);
  }

  issueVersion(planId: string): number {
    return this.evaluation.issueVersion(this.indexOf(planId));
  }

  issues(planId: string): ReadonlyArray<PlanIssue> {
    const index = this.indexOf(planId);
    if (!this.evaluation.unchecked()) return wordedIssues(this.evaluation.issues(index));
    const at = this.evaluation.issueVersion(index);
    const cached = this.uncheckedIssues.get(planId);
    if (cached && cached.at === at) return cached.issues;
    const region = this.regions[index];
    if (!region) throw new Error(`no plan ${planId}`);
    const issues = uncheckedPlan(region, [], this.uncheckedReason()).issues;
    this.uncheckedIssues.set(planId, { at, issues });
    return issues;
  }

  displayedCoverage(planId: string): PlanCoverage {
    const current = planCoverage(this, planId);
    if (current.verdict.kind === "unchecked") {
      this.displayed.delete(planId);
      return current;
    }
    const previous = this.displayed.get(planId);
    if (!this.evaluation.coverageUnsettled() || previous === undefined) {
      this.displayed.set(planId, current);
      return current;
    }
    const index = this.indexOf(planId);
    const ctx = this.evaluation.context(index);
    let placements: Map<string, boolean> | null = null;
    const shown = pendingPlanCoverage(this, planId, current, previous, (issue) => {
      if (issue.item !== undefined) {
        const { list, id } = issue.item;
        const items: ReadonlyArray<{ readonly id: string }> =
          list === "tables" ? ctx.region.footprint.tables : ctx.region.footprint[list];
        return items.some((item) => item.id === id);
      }
      const obstacle =
        issue.rule === "fit" &&
        issue.overhangMm === 0 &&
        issue.overhangShownMm === 0 &&
        issue.nearestTableMm === 0 &&
        !issue.entirelyOffTables &&
        issue.offTableMm2 === 0;
      if (
        (!obstacle &&
          (issue.rule === "fit" || issue.rule === "trackOffTable") &&
          (ctx.coverage.surfaces.length === 0 || !ctx.coverage.surfacesFinite)) ||
        (issue.rule === "reach" && ctx.reach === null) ||
        (issue.rule === "crossesRegion" && ctx.walls === null) ||
        (issue.rule === "trackSeam" && ctx.seams.edges.length === 0)
      ) {
        return false;
      }
      if (placements === null) {
        placements = new Map();
        const rows = this.evaluation.rows;
        for (let row = rows.first(); row !== NO_ROW; row = rows.after(row)) {
          if (this.evaluation.isInside(index, row)) {
            placements.set(
              `${rows.chunkKey[row]}:${rows.slot[row]}`,
              (rows.outline[row] ?? null) !== null,
            );
          }
        }
      }
      const inside = placements;
      return issue.placements.every((key) => {
        const track = inside.get(`${key.chunkKey}:${key.slot}`);
        return track !== undefined && (!obstacle || track);
      });
    });
    this.displayed.set(planId, shown);
    return shown;
  }

  sandboxCount(): number {
    return this.evaluation.unchecked() ? 0 : this.evaluation.sandboxCount;
  }

  sandboxIssues(): ReadonlyArray<PlanIssue> {
    return this.evaluation.unchecked()
      ? NO_SANDBOX_ISSUES
      : wordedIssues(this.evaluation.sandboxIssues());
  }

  placementCount(): number {
    return this.evaluation.rows.count;
  }

  placements(): PlanPlacementsView {
    return this.view;
  }

  private locationRegions(planId?: string): ReadonlyArray<PlanRegion> {
    const chosen = planId === undefined ? undefined : this.regions.find((r) => r.id === planId);
    if (chosen !== undefined) return [chosen];
    const active = this.regions.find((r) => r.id === this.active);
    return active === undefined || this.regions[0] === active
      ? this.regions
      : [active, ...this.regions.filter((r) => r !== active)];
  }

  location(x: number, z: number, planId?: string): string {
    const rows = this.evaluation.rows;
    return locationText(x, z, this.locationRegions(planId), (px, pz) => rows.moduleAt(px, pz));
  }

  subjectLocation(x: number, z: number, subject?: Subject): string {
    const regions = this.locationRegions();
    if (
      subject === undefined ||
      subject.kind !== PLACEMENT_SUBJECT ||
      regions.some((region) => region.footprint.tables.length > 0)
    ) {
      return this.location(x, z);
    }
    const [chunkKey, slot] = subject.id.split(":").map(Number);
    if (chunkKey === undefined || slot === undefined) return this.location(x, z);
    const rows = this.evaluation.rows;
    const self = rows.modelAtKey(chunkKey, slot);
    if (self === NO_ROW) return this.location(x, z);
    return this.placedModelLocation(rows.source[self] ?? NO_ROW, x, z);
  }

  placedModelLocation(modelId: number, x: number, z: number): string {
    const rows = this.evaluation.rows;
    const self = rows.find(MODEL_SEGMENT, modelId);
    if (self === NO_ROW) return this.location(x, z);
    const bottom =
      rows.boxState[self] === BOX_READ
        ? (rows.box[self * BOX_STRIDE + BOX_MIN_Y] ?? Number.NaN)
        : Number.NaN;
    return locationText(x, z, this.locationRegions(), (px, pz) =>
      rows.moduleAt(px, pz, self, Number.isFinite(bottom) ? bottom : Number.NEGATIVE_INFINITY),
    );
  }

  locatedLabel(row: number, planId?: string): string {
    return this.evaluation.rows.locatedLabelOf(row, this.locationRegions(planId));
  }

  materialize(): PlanStateDump {
    const evaluation = this.evaluation;
    const rows = evaluation.rows;
    const placements: PlacedForPlan[] = [];
    for (let row = rows.first(); row !== NO_ROW; row = rows.after(row)) {
      placements.push({
        key: rows.keyOf(row),
        ref: rows.refOf(row),
        label: this.locatedLabel(row),
        box: this.boxOf(row),
      });
    }
    if (evaluation.unchecked()) {
      const reason = this.uncheckedReason();
      return {
        plans: this.regions,
        checks: this.regions.map((plan) => uncheckedPlan(plan, [], reason)),
        placements,
        sandboxPlacements: [],
        tableTopY: this.topY,
      };
    }
    const checks = this.regions.map((plan, index): PlanCheck => {
      const ctx = evaluation.context(index);
      const inside: PlacementKey[] = [];
      for (let row = rows.first(); row !== NO_ROW; row = rows.after(row)) {
        if (evaluation.isInside(index, row)) inside.push(rows.keyOf(row));
      }
      return {
        regionId: plan.id,
        room: ctx.room,
        tables: ctx.tables,
        obstacles: ctx.obstacles,
        inside,
        issues: wordedIssues(evaluation.issues(index)),
        seams: evaluation.seamTally(index),
      };
    });
    const sandboxPlacements: PlacementKey[] = [];
    for (let row = rows.first(); row !== NO_ROW; row = rows.after(row)) {
      if (evaluation.regionsInOf(row) === 0) sandboxPlacements.push(rows.keyOf(row));
    }
    return { plans: this.regions, checks, placements, sandboxPlacements, tableTopY: this.topY };
  }

  private rebuildOwed: (() => PlanDelta) | null = null;

  rebuildPending(): boolean {
    return this.rebuildOwed !== null;
  }

  deferRebuild(rebuild: (() => PlanDelta) | null): void {
    this.rebuildOwed = rebuild;
  }

  apply(delta: PlanDelta): void {
    const rebuild = this.rebuildOwed;
    if (rebuild === null) {
      this.applyDelta(delta);
      return;
    }
    try {
      const full = delta.cleared ? delta : rebuild();
      this.rebuildOwed = null;
      this.applyDelta(full);
      if (
        delta.trackRunsWritten &&
        delta !== full &&
        delta.removalCount === 0 &&
        delta.writeCount === 0
      ) {
        this.applyDelta(delta);
      }
    } catch (error) {
      if (isLayoutPending(error)) this.rebuildOwed = rebuild;
      throw error;
    }
  }

  private applyDelta(delta: PlanDelta): void {
    const evaluation = this.evaluation;
    const rows = evaluation.rows;
    evaluation.resetChanges();
    if (delta.cleared) this.unreadable.clear();
    if (this.unreadable.size > 0) {
      for (let k = 0; k < delta.removalCount; k++) {
        this.unreadable.delete(
          rows.find(delta.removalSegment[k] ?? 0, delta.removalSource[k] ?? 0),
        );
      }
      for (let e = 0; e < delta.writeCount; e++) {
        if (delta.writeKind[e] !== WRITE_UPDATE) continue;
        this.unreadable.delete(rows.find(delta.writeSegment[e] ?? 0, delta.writeSource[e] ?? 0));
      }
    }
    evaluation.apply(delta);
    for (let e = 0; e < delta.writeCount; e++) {
      if (delta.boxState[e] === BOX_READ) continue;
      const row = rows.find(delta.writeSegment[e] ?? 0, delta.writeSource[e] ?? 0);
      this.unreadable.set(row, {
        box: delta.original[e] as WorldBox,
        caught: delta.caught[e],
      });
    }
    this.afterChange(false);
  }

  setUnsupported(
    track: SupportVerdicts,
    models: ReadonlySet<number>,
    carriers: SupportVerdicts,
    heldByUnheld: ReadonlySet<number> = NO_CARRIERS,
  ): void {
    const evaluation = this.evaluation;
    evaluation.resetChanges();
    const trackChanged = evaluation.setUnsupported(
      TRACK_SEGMENT,
      track.notHeld,
      NO_CARRIERS,
      track.unmeasured,
    );
    const modelsChanged = evaluation.setUnsupported(
      MODEL_SEGMENT,
      models,
      carriers.notHeld,
      carriers.unmeasured,
      heldByUnheld,
    );
    if (trackChanged || modelsChanged) this.afterChange(false);
  }

  setLowClearance(
    track: ReadonlyMap<number, PlateHeights>,
    models: ReadonlyMap<number, PlateHeights>,
    train: string,
  ): void {
    const evaluation = this.evaluation;
    evaluation.resetChanges();
    const trackChanged = evaluation.setLowClearance(TRACK_SEGMENT, track, train);
    const modelsChanged = evaluation.setLowClearance(MODEL_SEGMENT, models, train);
    if (trackChanged || modelsChanged) this.afterChange(false);
  }

  setRaisedTrack(track: ReadonlyMap<number, number>, models: ReadonlyMap<number, number>): void {
    const evaluation = this.evaluation;
    evaluation.resetChanges();
    const trackChanged = evaluation.setRaisedTrack(TRACK_SEGMENT, track);
    const modelsChanged = evaluation.setRaisedTrack(MODEL_SEGMENT, models);
    if (trackChanged || modelsChanged) this.afterChange(false);
  }

  setHeadroom(report: HeadroomReport): void {
    if (this.headroomReport === report) return;
    this.headroomReport = report;
    this.afterChange(false);
  }

  headroom(planId: string | null): HeadroomView | null {
    const rows = this.evaluation.rows;
    const rooms =
      planId === null
        ? this.regions.map((_, index) => this.evaluation.context(index).room)
        : [this.evaluation.context(this.indexOf(planId)).room];
    return headroomView(this.headroomReport, (owner) => {
      const row = rows.find(owner.kind === "track" ? TRACK_SEGMENT : MODEL_SEGMENT, owner.id);
      if (row === undefined || row === NO_ROW) return null;
      const box = this.boxOf(row);
      const meets = rooms.some(
        (room) =>
          room.minX < box.maxX &&
          box.minX < room.maxX &&
          room.minZ < box.maxZ &&
          box.minZ < room.maxZ,
      );
      return {
        key: rows.keyOf(row),
        label: this.locatedLabel(row, planId ?? undefined),
        inside: planId === null ? !meets : meets,
      };
    });
  }

  setTrackOverRoad(track: ReadonlySet<number>, models: ReadonlySet<number>): void {
    const evaluation = this.evaluation;
    evaluation.resetChanges();
    const trackChanged = evaluation.setTrackOverRoad(TRACK_SEGMENT, track);
    const modelsChanged = evaluation.setTrackOverRoad(MODEL_SEGMENT, models);
    if (trackChanged || modelsChanged) this.afterChange(false);
  }

  setCrossings(crossings: ReadonlyArray<PlanCrossing> | null): void {
    const evaluation = this.evaluation;
    evaluation.resetChanges();
    if (evaluation.setCrossings(crossings)) this.afterChange(false);
  }

  setTrainClearance(models: ReadonlyMap<number, TrainBlock>, gap: TrainClearanceGap | null): void {
    const evaluation = this.evaluation;
    evaluation.resetChanges();
    const blocksChanged = evaluation.setTrainClearance(MODEL_SEGMENT, models);
    const gapChanged = evaluation.setTrainClearanceGap(gap);
    if (blocksChanged || gapChanged) this.afterChange(false);
  }

  setParallelTracks(state: ParallelTrackState): void {
    const evaluation = this.evaluation;
    evaluation.resetChanges();
    if (evaluation.setParallelTracks(state)) this.afterChange(false);
  }

  setTrains(count: number): void {
    const evaluation = this.evaluation;
    evaluation.resetChanges();
    if (evaluation.setTrains(count)) this.afterChange(false);
  }

  checkConnectionsWith(connections: ConnectionCheck | null): void {
    this.evaluation.resetChanges();
    this.evaluation.checkConnectionsWith(connections);
    this.afterChange(false);
  }

  describeElementsWith(describe: ElementsDescriber | null): void {
    this.evaluation.resetChanges();
    this.evaluation.describeElementsWith(describe);
    this.afterChange(false);
  }

  realSetsWith(lookup: RealSetLookup | null): void {
    this.realSetOf = lookup;
    this.evaluation.resetChanges();
    this.afterChange(false);
  }

  private indexOf(planId: string): number {
    const regions = this.regions;
    for (let i = 0; i < regions.length; i++) {
      if (regions[i]?.id === planId) return i;
    }
    throw new Error(`no plan ${planId}`);
  }

  private boxOf(row: number): WorldBox {
    const rows = this.evaluation.rows;
    if (rows.boxState[row] !== BOX_READ) {
      const original = this.unreadable.get(row);
      if (original) return original.box;
    }
    const at = row * BOX_STRIDE;
    return {
      minX: rows.box[at + BOX_MIN_X] ?? Number.NaN,
      minY: rows.box[at + BOX_MIN_Y] ?? Number.NaN,
      minZ: rows.box[at + BOX_MIN_Z] ?? Number.NaN,
      maxX: rows.box[at + BOX_MAX_X] ?? Number.NaN,
      maxY: rows.box[at + BOX_MAX_Y] ?? Number.NaN,
      maxZ: rows.box[at + BOX_MAX_Z] ?? Number.NaN,
    };
  }

  private uncheckedReason(): string {
    return String(this.unreadable.get(this.evaluation.firstPlanUnreadable)?.caught);
  }

  private editRegion(
    planId: string,
    next: (plan: PlanRegion) => PlanRegion,
    geometry: boolean,
    scope?: PlanEditScope,
  ): void {
    this.edit(() => {
      this.evaluation.resetChanges();
      const index = this.regions.findIndex((plan) => plan.id === planId);
      const plan = this.regions[index];
      const edited = plan && next(plan);
      const replaced = edited && numberedByName(edited);
      if (plan && edited && replaced && replaced !== plan) {
        rememberTableEdit(
          plan.footprint.tables,
          edited.footprint.tables,
          replaced.footprint.tables,
        );
        this.followTurned(plan.footprint.tables, replaced.footprint.tables);
        this.regions = this.regions.map((p, i) => (i === index ? replaced : p));
        if (geometry || replaced !== edited) this.evaluation.replaceRegion(index, replaced);
        else this.evaluation.renameRegion(index, replaced);
      }
      this.afterChange(true);
    }, scope);
  }

  private followTurned(before: ReadonlyArray<PlanTable>, after: ReadonlyArray<PlanTable>): void {
    for (const [typeId, turned] of this.turnedBeforeSquare) {
      this.turnedBeforeSquare.set(typeId, turnsFollowed(turned, before, after));
    }
  }

  private newRegion(plan: NewPlan): PlanRegion {
    return {
      id: planIdAt(this.regions.length),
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
  }

  private insertRegion(region: PlanRegion): void {
    this.edit(() => {
      this.evaluation.resetChanges();
      this.regions = [...this.regions, region];
      this.active = region.id;
      this.evaluation.addRegion(region);
      this.afterChange(true);
    });
  }

  private planState(): PlanState {
    return { regions: this.regions, activePlanId: this.active, tableTypes: this.types };
  }

  private sameState(state: PlanState): boolean {
    return (
      state.regions === this.regions &&
      state.activePlanId === this.active &&
      state.tableTypes === this.types
    );
  }

  private readonly waitingEdits: Array<() => void> = [];
  private readonly waitingEditListeners = new Set<() => void>();
  private waitingEditsShown = false;

  editsWaiting(): boolean {
    return this.waitingEdits.length > 0;
  }

  onEditsWaiting(listener: () => void): () => void {
    this.waitingEditListeners.add(listener);
    return () => this.waitingEditListeners.delete(listener);
  }

  private noteWaitingEdits(): void {
    const waiting = this.editsWaiting();
    if (waiting === this.waitingEditsShown) return;
    this.waitingEditsShown = waiting;
    for (const listener of this.waitingEditListeners) listener();
  }

  private waitForEdit(run: () => void): void {
    this.waitingEdits.push(run);
    this.noteWaitingEdits();
  }

  private dropWaitingEdits(): void {
    this.waitingEdits.length = 0;
    this.noteWaitingEdits();
  }

  private readonly resumeEdits = (): void => {
    if (this.layout.waiting) return;
    try {
      while (this.waitingEdits.length > 0) {
        const next = this.waitingEdits[0];
        if (!next) return;
        try {
          if (!this.editNow(next)) return;
        } catch (error) {
          raiseLater(error);
        }
        this.waitingEdits.shift();
      }
    } finally {
      this.noteWaitingEdits();
    }
  };

  private readonly editScopes = new WeakMap<() => void, PlanEditScope>();

  private edit(run: () => void, scope?: PlanEditScope): void {
    if (scope) this.editScopes.set(run, scope);
    if (this.waitingEdits.length > 0 || !this.editNow(run)) this.waitForEdit(run);
  }

  private editNow(run: () => void): boolean {
    const before = this.planState();
    try {
      run();
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      if (this.sameState(before)) return false;
    }
    if (this.sameState(before)) return true;
    if (this.turnedBeforeSquare.size > 0) {
      this.turnsAt.set(this.regions, new Map(this.turnedBeforeSquare));
    }
    const change = { before, after: this.planState() };
    const notify = (): void => {
      for (const listener of this.editListeners) listener(change);
    };
    const scope = this.editScopes.get(run);
    if (scope) scope(notify);
    else notify();
    return true;
  }

  onEdit(listener: (change: PlanChange) => void): () => void {
    this.editListeners.add(listener);
    return () => this.editListeners.delete(listener);
  }

  onRenamed(listener: (renames: PlanRenames) => void): () => void {
    this.renameListeners.add(listener);
    return () => this.renameListeners.delete(listener);
  }

  private announce(renames: PlanRenames): void {
    for (const listener of this.renameListeners) listener(renames);
  }

  private renamesTo(target: ReadonlyArray<PlanRegion>): PlanRenames {
    const renamed = new Map<string, string>();
    const dropped = new Map<string, PlanRegion>();
    const kept = new Set<PlanRegion>();
    for (const region of this.regions) {
      const origin = this.shiftedFrom.get(region);
      const next = target.find(
        (candidate) =>
          candidate === region ||
          candidate === origin ||
          this.shiftedFrom.get(candidate) === region,
      );
      if (!next) {
        dropped.set(region.id, region);
        continue;
      }
      kept.add(next);
      if (next.id !== region.id) renamed.set(region.id, next.id);
    }
    const returned = new Map<string, PlanRegion>();
    for (const region of target) if (!kept.has(region)) returned.set(region.id, region);
    return { renamed, dropped, returned, opened: false, reloaded: false };
  }

  storedTableIds(): ReadonlyMap<string, ReadonlyArray<string>> {
    return this.storedIds;
  }

  open(state: PlanState): void {
    this.displayed.clear();
    this.turnedBeforeSquare.clear();
    this.dropWaitingEdits();
    this.storedIds = storedTableIdsOf(state.regions);
    this.replace(state);
    this.announce(OPENED);
  }

  reload(state: PlanState): void {
    this.displayed.clear();
    this.turnedBeforeSquare.clear();
    this.dropWaitingEdits();
    this.storedIds = storedTableIdsOf(state.regions);
    this.replace(state);
    this.announce(RELOADED);
  }

  restore(state: PlanState): void {
    try {
      this.replace(state, true);
    } finally {
      this.turnedBeforeSquare = new Map(this.turnsAt.get(this.regions));
    }
  }

  republish(): void {
    this.afterChange(true);
  }

  private replace(state: PlanState, announceFirst = false): PlanRenames | null {
    if (this.sameState(state)) return null;
    const renames = sameRegionIds(this.regions, state.regions)
      ? null
      : this.renamesTo(state.regions);
    this.types = state.tableTypes;
    this.evaluation.resetChanges();
    const target = state.regions;
    if (sameRegionIds(this.regions, target)) {
      for (let i = 0; i < target.length; i++) {
        const region = target[i];
        if (region && region !== this.regions[i]) this.evaluation.replaceRegion(i, region);
      }
    } else {
      for (let i = this.regions.length - 1; i >= 0; i--) this.evaluation.removeRegion(i);
      for (const region of target) this.evaluation.addRegion(region);
      this.uncheckedIssues.clear();
    }
    this.regions = target;
    this.active = state.activePlanId;
    if (announceFirst && renames) this.announce(renames);
    this.afterChange(true);
    return renames;
  }

  addition(plan: PlanRecordV2): PlanChange {
    const { footprint } = plan;
    const index = this.regions.length;
    const id = planIdAt(index);
    const region: PlanRegion = withPlanIds(
      {
        id,
        name: unusedName(
          plan.name,
          new Set(this.regions.map((existing) => existing.name)),
          WORLD_NAME_MAX_LENGTH,
        ),
        originChunkX: plan.originChunkX,
        originChunkZ: plan.originChunkZ,
        footprint: {
          roomWidthMm: footprint.roomWidthMm,
          roomDepthMm: footprint.roomDepthMm,
          tables: footprint.tables.map((table, i) => ({
            id: tableIdOf(id, i + 1),
            number: i + 1,
            ...table,
          })),
          ...venueOf(footprint, (list, i) => venueItemIdOf(id, list, i)),
          ...marksOf(footprint),
        },
        maxOverhangMm: plan.maxOverhangMm,
        maxReachMm: plan.maxReachMm,
      },
      index,
    );
    return {
      before: this.planState(),
      after: {
        regions: [...this.regions, region],
        activePlanId: region.id,
        tableTypes: this.types,
      },
    };
  }

  createPlan(plan: NewPlan): string {
    const region = this.newRegion(plan);
    this.insertRegion(region);
    return region.id;
  }

  updatePlan(planId: string, patch: PlanPatch): void {
    this.editRegion(
      planId,
      (plan) => {
        const edited = regionAroundEach(
          {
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
          },
          "rooms",
          this.grow,
        );
        return sameSettings(plan, edited) ? plan : edited;
      },
      !onlyName(patch),
    );
  }

  removePlan(planId: string): void {
    const index = this.indexOf(planId);
    const removed = this.regions[index];
    const renamed = new Map<string, string>();
    this.edit(() => {
      this.evaluation.resetChanges();
      this.evaluation.removeRegion(index);
      this.followTurned(removed?.footprint.tables ?? [], []);
      const plans = this.regions
        .filter((p) => p.id !== planId)
        .map((region, i) => {
          if (i < index) {
            const kept = numberedByName(region);
            rememberTableEdit(
              region.footprint.tables,
              region.footprint.tables,
              kept.footprint.tables,
            );
            this.followTurned(region.footprint.tables, kept.footprint.tables);
            return kept;
          }
          const shifted = withPlanIds(region, i);
          rememberTableEdit(
            region.footprint.tables,
            shifted.footprint.tables.map((table, at) => ({
              ...table,
              id: region.footprint.tables[at]?.id ?? table.id,
            })),
            shifted.footprint.tables,
          );
          this.followTurned(region.footprint.tables, shifted.footprint.tables);
          this.shiftedFrom.set(shifted, region);
          renamed.set(region.id, shifted.id);
          this.evaluation.renameRegion(i, shifted);
          return shifted;
        });
      const active = this.active;
      this.regions = plans;
      this.active =
        active === planId ? (plans[0]?.id ?? null) : active && (renamed.get(active) ?? active);
      this.uncheckedIssues.clear();
      this.displayed.clear();
      const dropped = new Map(removed ? [[planId, removed]] : []);
      this.announce({ renamed, dropped, returned: NO_REGIONS, opened: false, reloaded: false });
      this.afterChange(true);
    });
  }

  activatePlan(planId: string | null): void {
    if (planId !== null) this.indexOf(planId);
    this.evaluation.resetChanges();
    this.active = planId;
    this.afterChange(true);
  }

  tableTypes(): ReadonlyArray<TableType> {
    return this.types;
  }

  addTableType(input: TableTypeInput): Decoded<number> {
    const last = this.types.at(-1)?.id ?? -1;
    if (last === TABLE_TYPE_ID_MAX) {
      return { ok: false, issues: [{ path: "tableTypes", message: "is full" }] };
    }
    const added = decode(TableTypeRecordV2, { ...input, id: last + 1 }, "table type");
    if (!added.ok) return added;
    this.setTableTypes([...this.types, added.value]);
    return { ok: true, value: added.value.id };
  }

  updateTableType(typeId: number, patch: Partial<TableTypeInput>): ReadonlyArray<Issue> {
    const type = this.types.find((t) => t.id === typeId);
    if (!type) throw new Error(`no table type ${typeId}`);
    const updated = decode(TableTypeRecordV2, { ...type, ...patch, id: typeId }, "table type");
    if (!updated.ok) return updated.issues;
    this.setTableTypes(this.types.map((t) => (t.id === typeId ? updated.value : t)));
    return [];
  }

  removeTableType(typeId: number): void {
    this.setTableTypes(this.types.filter((t) => t.id !== typeId));
  }

  private setTableTypes(types: ReadonlyArray<TableType>): void {
    this.edit(() => {
      this.evaluation.resetChanges();
      for (const type of this.types) {
        const next = types.find(({ id }) => id === type.id);
        if (!next) this.turnedBeforeSquare.delete(type.id);
        const turned = next && turnsLostBySquaring(this.regions, type, next);
        if (turned) this.turnedBeforeSquare.set(type.id, turned);
      }
      this.regions = this.regions.map((region, i) => {
        const retyped = retypedRegion(
          region,
          this.types,
          types,
          this.grow,
          this.turnedBeforeSquare,
        );
        if (retyped !== region) this.evaluation.replaceRegion(i, retyped);
        return retyped;
      });
      this.types = types;
      this.afterChange(true);
    });
  }

  addTable(planId: string, table: TableInput): string {
    const number = lowestFreeTableNumber(this.regionOf(planId)?.footprint.tables ?? []);
    this.editRegion(
      planId,
      (plan) => {
        const { tables } = plan.footprint;
        const added = { ...table, id: addedTableId(planId, tables), number };
        return { ...plan, footprint: { ...plan.footprint, tables: [...tables, added] } };
      },
      true,
    );
    return this.regionOf(planId)?.footprint.tables.at(-1)?.id ?? tableIdOf(planId, number);
  }

  addNextTable(planId: string, typeId?: number, turn?: TableTurn): string | null {
    const plan = this.regionOf(planId);
    if (!plan) return null;
    const last = plan.footprint.tables.at(-1);
    const usual = last
      ? this.types.find((t) => t.id === last.typeId)
      : (this.types.find((t) => t.owned > 0) ?? this.types[0]);
    const type = typeId === undefined ? usual : this.types.find((t) => t.id === typeId);
    if (typeId !== undefined && !type) throw new Error(`no table type ${typeId}`);
    const size = type && tableTypeSize(type, turn ?? 0);
    const sizeMm = size && { width: size.widthMm, depth: size.depthMm };
    const rect = nextTableRect(plan, sizeMm, turn === undefined && type === usual);
    if (!rect) return null;
    const added = tableIdOf(planId, lowestFreeTableNumber(plan.footprint.tables));
    this.editRegion(planId, (region) => withDrawnTable(region, rect, type, this.grow).region, true);
    return added;
  }

  private regionOf(planId: string): PlanRegion | undefined {
    return this.regions.find((plan) => plan.id === planId);
  }

  updateTable(planId: string, tableId: string, patch: TablePatch): void {
    this.editRegion(
      planId,
      (plan) => withResizedTable(plan, tableId, patch, this.types, this.grow),
      !onlyName(patch),
    );
  }

  placeFromWalls(planId: string, tableId: string, gapMm: WallGap): void {
    this.editRegion(
      planId,
      (plan) => {
        const walls = mmRectFromWorld(plan, wallBounds(plan));
        const rect = {
          ...(gapMm.left === undefined ? {} : { x: walls.x + gapMm.left }),
          ...(gapMm.back === undefined ? {} : { z: walls.z + gapMm.back }),
        };
        return withResizedTable(plan, tableId, { rect }, this.types, this.grow);
      },
      true,
    );
  }

  setTableOwner(planId: string, tableId: string, owner: number | null): void {
    this.editRegion(
      planId,
      (plan) => ({
        ...plan,
        footprint: {
          ...plan.footprint,
          tables: plan.footprint.tables.map((table) => {
            if (table.id !== tableId) return table;
            const { owner: _before, ...unowned } = table;
            return owner === null ? unowned : { ...unowned, owner };
          }),
        },
      }),
      false,
    );
  }

  removeTable(planId: string, tableId: string): void {
    this.editRegion(planId, (plan) => withoutTable(plan, tableId), true);
  }

  tableJoints(planId: string): ReadonlyArray<TableJoint> {
    const region = this.regions[this.indexOf(planId)];
    return region ? tableJoints(region) : [];
  }

  joinTables(planId: string, first: number, second: number, oneTop: boolean): void {
    this.editRegion(planId, (plan) => withTablesJoined(plan, first, second, oneTop), true);
  }

  markedEnds(planId: string): ReadonlyArray<MarkedEndView> {
    const index = this.indexOf(planId);
    const region = this.regions[index];
    if (!region) return [];
    const { marks } = this.evaluation.context(index);
    return markedEnds(region).map((mark) => ({
      ...mark,
      stale: this.checkedAndUnmatched(
        this.evaluation.markMatches(index, marks.find(mark.x, mark.z)),
      ),
    }));
  }

  private checkedAndUnmatched(matched: boolean): boolean {
    return !matched && !this.evaluation.unchecked();
  }

  markedEndCounts(planId: string): MarkedEndCounts {
    const index = this.indexOf(planId);
    return this.evaluation.unchecked() ? NO_MARKED_ENDS : this.evaluation.markedEndCounts(index);
  }

  markEnd(planId: string, end: TrackEndPoint, kind: EndMark | null): void {
    this.editRegion(planId, (plan) => withEndMarked(plan, end, kind), true);
  }

  isolatedLoops(planId: string): ReadonlyArray<IsolatedLoopView> {
    const index = this.indexOf(planId);
    const region = this.regions[index];
    if (!region) return [];
    return isolatedLoops(region).map((loop, i) => ({
      ...loop,
      stale: this.checkedAndUnmatched(this.evaluation.isolatedLoopMatches(index, i)),
    }));
  }

  markLoopIsolated(planId: string, pieces: ReadonlyArray<PieceBox>, isolated: boolean): void {
    this.editRegion(planId, (plan) => withLoopIsolated(plan, pieces, isolated), true);
  }

  reachShown(): boolean {
    return this.reach;
  }

  showReach(shown: boolean): void {
    if (shown === this.reach) return;
    this.evaluation.resetChanges();
    this.reach = shown;
    this.afterChange(true);
  }

  tablesTakeLayout(): boolean {
    return this.layoutTaken;
  }

  takeLayoutWithTables(taken: boolean): void {
    if (taken === this.layoutTaken) return;
    this.evaluation.resetChanges();
    this.layoutTaken = taken;
    this.afterChange(false);
  }

  drawTable(rect: LduRect, typeId?: number, planId?: string): DrawnTable {
    const type = typeId === undefined ? undefined : this.types.find((t) => t.id === typeId);
    if (typeId !== undefined && !type) throw new Error(`no table type ${typeId}`);
    const active = planId ?? this.active;
    if (active === null) {
      const region = this.newRegion({
        name: lowestFreeName(PLAN_NOUN, this.regions),
        roomWidthMm: 0,
        roomDepthMm: 0,
        originChunkX: chunkOf(rect.minX),
        originChunkZ: chunkOf(rect.minZ),
      });
      let drawn = region;
      try {
        drawn = numberedByName(withDrawnTable(region, rect, type, this.grow).region);
      } catch (error) {
        if (!isLayoutPending(error)) throw error;
        this.waitForEdit(() => {
          this.insertRegion(numberedByName(withDrawnTable(region, rect, type, this.grow).region));
        });
        return { planId: region.id, tableId: "" };
      }
      this.insertRegion(drawn);
      return { planId: drawn.id, tableId: drawn.footprint.tables.at(-1)?.id ?? "" };
    }
    this.editRegion(active, (plan) => withDrawnTable(plan, rect, type, this.grow).region, true);
    return {
      planId: active,
      tableId: this.regionOf(active)?.footprint.tables.at(-1)?.id ?? "",
    };
  }

  placeTable(
    planId: string,
    tableId: string,
    rect: LduRect,
    marks: MarkMoves = NO_MARK_MOVES,
    scope?: PlanEditScope,
  ): void {
    this.placeTables(planId, [{ id: tableId, rect }], marks, scope);
  }

  placeTables(
    planId: string,
    placements: ReadonlyArray<TablePlacement>,
    marks: MarkMoves = NO_MARK_MOVES,
    scope?: PlanEditScope,
  ): void {
    this.editRegion(
      planId,
      (plan) =>
        withMarksMoved(
          placements.reduce(
            (placed, { id, rect }) => withPlacedTable(placed, id, rect, this.types, this.grow),
            plan,
          ),
          marks,
        ),
      true,
      scope,
    );
  }

  turnTable(planId: string, tableId: string): void {
    this.editRegion(planId, (plan) => withTurnedTable(plan, tableId, this.grow), true);
  }

  fitVersion(): number {
    return this.fitAnswers;
  }

  subscribeToFits(listener: () => void): () => void {
    this.fitListeners.add(listener);
    return () => {
      this.fitListeners.delete(listener);
    };
  }

  fittedTable(planId: string, tableId: string): LduRect | null {
    if (!this.regionView(planId).tables.some((top) => top.id === tableId)) return null;
    if (this.fits?.changes !== this.changes && !this.fitPending) {
      const changes = this.changes;
      const plans = this.tableRegions().map((region) => ({
        tables: region.tables,
        obstacles: tableBlocks(region.region),
        rooms: region.region.footprint.rooms.length > 0 ? floorRects(region.region) : [],
      }));
      const tables = plans.flatMap((plan) => plan.tables);
      this.fits = { changes, fitted: null };
      this.fitPending = true;
      void runJudge.fitSurfaces(encodeTableFits(this.view, plans)).then((output) => {
        this.fitPending = false;
        this.fits =
          changes === this.changes
            ? { changes, fitted: output === null ? null : decodeTableFits(tables, output) }
            : null;
        this.fitAnswers++;
        this.fitListeners.forEach(this.deliver);
      });
    }
    return this.fits?.changes === this.changes ? (this.fits.fitted?.get(tableId) ?? null) : null;
  }

  fitTable(planId: string, tableId: string): void {
    const fitted = this.fittedTable(planId, tableId);
    if (fitted) this.placeTable(planId, tableId, fitted);
  }

  drawAisle(rect: LduRect, planId = this.active): string | null {
    if (planId === null) return null;
    const id = venueItemIdOf(planId, "aisles", this.regionOf(planId)?.footprint.aisles.length ?? 0);
    this.editRegion(planId, (plan) => withDrawnAisle(plan, id, rect, this.grow), true);
    return id;
  }

  placeAisle(planId: string, aisleId: string, rect: LduRect): void {
    this.editRegion(planId, (plan) => withPlacedAisle(plan, aisleId, rect, this.grow), true);
  }

  addVenueItem<L extends VenueList>(planId: string, list: L, item: VenueInput<L>): string {
    const id = venueItemIdOf(planId, list, this.regionOf(planId)?.footprint[list].length ?? 0);
    const added = { ...item, id } as VenueItems[L];
    this.editVenue(planId, list, (items) => [...items, added], true);
    return id;
  }

  updateVenueItem<L extends VenueList>(
    planId: string,
    list: L,
    itemId: string,
    patch: VenuePatch<L>,
  ): void {
    this.editVenue(
      planId,
      list,
      (items) =>
        items.map((item) =>
          item.id === itemId
            ? {
                ...item,
                ...patch,
                rect: patch.rect === undefined ? item.rect : mergedRect(item.rect, patch.rect),
              }
            : item,
        ),
      !onlyName(patch),
    );
  }

  removeVenueItem(planId: string, list: VenueList, itemId: string): void {
    this.editVenue(
      planId,
      list,
      (items) =>
        items
          .filter((item) => item.id !== itemId)
          .map((item, i) => ({ ...item, id: venueItemIdOf(planId, list, i) })),
      true,
    );
  }

  private editVenue<L extends VenueList>(
    planId: string,
    list: L,
    next: (items: ReadonlyArray<VenueItems[L]>) => ReadonlyArray<VenueItems[L]>,
    geometry: boolean,
  ): void {
    this.editRegion(
      planId,
      (plan) => {
        const venue: PlanVenue = plan.footprint;
        const footprint = { ...plan.footprint, [list]: next(venue[list]) };
        const edited = regionAroundEach({ ...plan, footprint }, "rooms", this.grow);
        return list === "rooms" ? sizedByRooms(plan, edited) : edited;
      },
      geometry,
    );
  }

  setTableTopY(y: number): void {
    this.evaluation.resetChanges();
    this.topY = y;
    this.afterChange(true);
  }

  private afterChange(overlays: boolean): void {
    if (overlays) this.drawOverlays();
    this.drawIssueBoxes();
    this.changes++;
    this.listeners.forEach(this.deliver);
  }

  showLayers(layers: PlanLayers): void {
    this.layers = layers;
    this.drawOverlays();
    this.issueBoxesStale = true;
    this.drawIssueBoxes();
  }

  tablesShown(): boolean {
    return this.layers.tablesShown;
  }

  private drawOverlays(): void {
    if (!this.layers.tablesShown) {
      this.backend.setPlanOverlays(NO_PLAN_OVERLAYS);
      return;
    }
    const views: PlanRegionContext[] = [];
    for (let i = 0; i < this.regions.length; i++) views.push(this.evaluation.context(i));
    this.backend.setPlanOverlays(
      planOverlays(this.regions, views, this.topY, this.active, this.types, this.reach),
    );
  }

  private drawIssueBoxes(): void {
    const evaluation = this.evaluation;
    if (evaluation.unchecked()) {
      if (evaluation.uncheckedChanged) this.backend.setIssueBoxes([]);
      return;
    }
    const changed =
      this.issueBoxesStale ||
      evaluation.uncheckedChanged ||
      evaluation.flaggedMembershipChanged ||
      evaluation.flaggedBoxChanged ||
      evaluation.trackIssuesChanged;
    if (!changed) return;
    this.issueBoxesStale = false;
    const layers = this.layers;
    const rows = evaluation.rows;
    const boxes: WorldBox[] = [];
    for (let row = evaluation.firstFlagged(); row !== NO_ROW; row = evaluation.nextFlagged(row)) {
      const source = rows.source[row] ?? -1;
      const shown =
        rows.segment[row] === TRACK_SEGMENT ? layers.pieceShown(source) : layers.modelShown(source);
      if (shown) boxes.push(this.boxOf(row));
    }
    const track = evaluation.trackIssues;
    for (let issue = 0; issue < track.count; issue++) {
      if (!evaluation.trackIssueListed(issue)) continue;
      const last = track.ownerStart[issue + 1] ?? 0;
      for (let owner = track.ownerStart[issue] ?? 0; owner < last; owner++) {
        if (!layers.layerShown(track.ownerLayer[owner] ?? 0)) continue;
        const at = owner * BOX_STRIDE;
        boxes.push({
          minX: track.ownerBox[at + BOX_MIN_X] ?? Number.NaN,
          minY: track.ownerBox[at + BOX_MIN_Y] ?? Number.NaN,
          minZ: track.ownerBox[at + BOX_MIN_Z] ?? Number.NaN,
          maxX: track.ownerBox[at + BOX_MAX_X] ?? Number.NaN,
          maxY: track.ownerBox[at + BOX_MAX_Y] ?? Number.NaN,
          maxZ: track.ownerBox[at + BOX_MAX_Z] ?? Number.NaN,
        });
      }
    }
    this.backend.setIssueBoxes(boxes);
  }
}
