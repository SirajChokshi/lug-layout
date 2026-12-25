import { STUD_LDU, lduFromMm } from "@brr/math";
import type { Reason } from "@brr/schema/outcome";
import { ExactFrame, exactGrown, exactUncovered } from "./exact-rect.ts";
import type { PlanDelta } from "./plan-delta.ts";
import {
  HELD_OFF,
  HELD_OVER,
  NO_COVERAGE_KERNEL,
  type CoverageKernel,
  HELD_UNSETTLED,
  attachCoverage,
  coverSet,
  coverageKernelOf,
  coverBoxes,
  coverEach,
  coverFitsExactly,
  coverFloats,
  coverBytes,
  stagedByteAt,
  coverHeld,
  prefetchDeltaFits,
  coverOverhangs,
  coverPieces,
  coverReport,
  stageSubjects,
  stagedAt,
  type CoverSet,
} from "../kernel-cover.ts";
import {
  blockingObstacles,
  crewAisleRects,
  publicAisleRects,
  floorRects,
  mmRectInWorld,
  rectsOverlap,
  roomRect,
  studsInside,
  type LduRect,
  type MmRect,
  type PlanRegion,
  type StudRect,
} from "./plan-region.ts";
import {
  FACT_OVERLAP_SEGMENT,
  FACT_ROAD_MISMATCHED,
  FACT_STRIDE,
  type PlacementFacts,
} from "./plan-facts.ts";
import type { PlacedRealElements, RealElementsRuleId } from "./real-element-issues.ts";
import { realElementsIssueCount, realElementsIssues } from "./real-element-issues.ts";
import { LoopMarks, isolatedLoops, type ReversingLoop } from "./isolated-loops.ts";
import { EndMarks, markedEnds, type TrackEndPoint } from "./marked-ends.ts";
import { ReachScratch, reachContext, reachFails, type ReachContext } from "./plan-reach.ts";
import { NO_ROW, notHeld, type PlanRows } from "./plan-rows.ts";
import { RECT_FLOATS, type PlanShape } from "./plan-shape.ts";
import { joinedTables, topOfEachTable } from "./table-tops.ts";
import {
  ALONG_X,
  ALONG_Z,
  EDGE_AXIS,
  EDGE_FLOATS,
  EDGE_FROM,
  EDGE_LINE,
  EDGE_TO,
  SEAM_FLOATS,
  SEAM_PAIR,
  freeTableEdges,
  type OpenFloor,
  tableSeams,
  type SeamSides,
  type TableSeams,
} from "./plan-table-edges.ts";
import { RECT_STRIDE, growTo } from "./rect-cut.ts";
import {
  NO_MEETINGS,
  SEAMS_BUTTED,
  SEAMS_JOINED,
  SEAM_TALLY_INTS,
  tallySeamMeetings,
  type SeamTally,
} from "./seam-meetings.ts";
import type { TrackOutline } from "./track-outline.ts";

export type PlanRuleId =
  | "footprint"
  | "fit"
  | "crossesRegion"
  | "unsupported"
  | "clearance"
  | "trainClearance"
  | "seam"
  | "reach"
  | "overlap"
  | "roadJoin"
  | "bomMapping"
  | RealElementsRuleId
  | "unloaded"
  | "leftOut"
  | "unchecked"
  | "trackOpenEnd"
  | "trackJoin"
  | "trackUnverified"
  | "trackUnidentified"
  | "trackReversing"
  | "trackMixedPower"
  | "trackOffTable"
  | "trackSeam";
export type IssueSeverity = "error" | "warning";

export interface PlacementKey {
  readonly chunkKey: number;
  readonly slot: number;
}

export function placementKeyText(key: PlacementKey): string {
  return `${key.chunkKey}:${key.slot}`;
}

interface PlateClearance {
  readonly train: string;
  readonly needPlates: number;
  readonly hasPlates: number;
}

export interface TrainBlock {
  readonly train: string;
  readonly piece: string | null;
  readonly proved: boolean;
}

export interface PlanPlacement extends PlacedRealElements {
  readonly key: PlacementKey;
  readonly ref: string;
  readonly label: string;
  readonly box: LduRect;
  readonly unsupported?: boolean;
  readonly carriedTrackUnsupported?: boolean;
  readonly heldByUnheld?: boolean;
  readonly lowClearance?: PlateClearance;
  readonly trainBlock?: TrainBlock | null;
  readonly shape?: PlanShape | null;
  readonly outline?: TrackOutline | null;
  readonly run?: ReadonlyArray<TrackOutline> | null;
  readonly carried?: CarriedTrack | null;
  readonly keepsConnections?: KeepsConnections | null;
  readonly anchor?: { readonly x: number; readonly z: number };
  readonly facts?: PlacementFacts;
  readonly meetings?: Float64Array;
}

export interface RunsGate {
  allows(coverage: CoverageContext, axis: number, move: number): boolean;
}
export interface CarriedTrack {
  readonly outlines: ReadonlyArray<TrackOutline>;
  readonly bodyBox: Float64Array | null;
  readonly runs?: RunsGate | null;
}

type KeepsConnections = (dxLdu: number, dzLdu: number) => boolean;

export type ConnectionCheck = (key: PlacementKey, dxLdu: number, dzLdu: number) => boolean;

interface PlanItemRef {
  readonly list: "rooms" | "tables" | "obstacles" | "aisles";
  readonly id: string;
}

interface IssueGroup {
  readonly id: string;
  readonly label: string;
  readonly order: number;
}

export interface PlanIssue extends OffTable {
  readonly rule: PlanRuleId;
  readonly severity: IssueSeverity;
  readonly placements: ReadonlyArray<PlacementKey>;
  readonly message: string;
  readonly reason?: Reason;
  readonly item?: PlanItemRef;
  readonly group?: IssueGroup;
  readonly end?: TrackEndPoint;
  readonly loop?: ReversingLoop;
}

export interface TableTop {
  readonly id: string;
  readonly number: number;
  readonly name: string;
  readonly heightMm: number;
  readonly typeId?: number;
  readonly surface: LduRect;
  readonly studs: StudRect;
}

export interface PlanCheck {
  readonly regionId: string;
  readonly room: LduRect;
  readonly tables: ReadonlyArray<TableTop>;
  readonly obstacles: ReadonlyArray<LduRect>;
  readonly inside: ReadonlyArray<PlacementKey>;
  readonly issues: ReadonlyArray<PlanIssue>;
  readonly seams: SeamTally;
}

const NO_SEAM_TALLY: SeamTally = { joined: 0, butted: 0 };

export interface OffTable {
  readonly overhangMm: number;
  readonly overhangShownMm: number;
  readonly nearestTableMm: number;
  readonly entirelyOffTables: boolean;
  readonly offTableMm2: number;
}

interface ShownOffTable {
  readonly overhangTenthsUp: number;
  readonly offTableMm2Up: number;
  readonly nearestTenths: number;
}

const ON_TABLE: OffTable = {
  overhangMm: 0,
  overhangShownMm: 0,
  nearestTableMm: 0,
  entirelyOffTables: false,
  offTableMm2: 0,
};

function issue(
  rule: PlanRuleId,
  placements: ReadonlyArray<PlacementKey>,
  message: string,
  offTable: OffTable = ON_TABLE,
): PlanIssue {
  return { rule, severity: "error", placements, message, ...offTable };
}

function isWholeMm(value: number): boolean {
  return Number.isInteger(value);
}

function reachLimitValid(region: PlanRegion): boolean {
  return isWholeMm(region.maxReachMm) && region.maxReachMm >= 0;
}

function rectProblem(rect: MmRect): string | null {
  if (![rect.x, rect.z, rect.width, rect.depth].every(isWholeMm)) {
    return "is not in whole millimetres";
  }
  if (rect.width <= 0 || rect.depth <= 0) return "has no area";
  return null;
}

function itemIssue(item: PlanItemRef, message: string): PlanIssue {
  return { ...issue("footprint", [], message), item };
}

function footprintIssues(region: PlanRegion, kernel: CoverageKernel): PlanIssue[] {
  const { footprint } = region;
  const floor =
    footprint.tables.length > 0 || footprint.aisles.length > 0
      ? coverSet(rectEdges(floorRects(region)), kernel)
      : NO_FLOOR;
  const blocking = blockingObstacles(region);
  const issues: PlanIssue[] = [];
  if (
    !isWholeMm(footprint.roomWidthMm) ||
    !isWholeMm(footprint.roomDepthMm) ||
    footprint.roomWidthMm <= 0 ||
    footprint.roomDepthMm <= 0
  ) {
    issues.push(issue("footprint", [], "The room needs a positive width and depth in whole mm."));
  }
  if (!isWholeMm(region.maxOverhangMm) || region.maxOverhangMm < 0) {
    issues.push(issue("footprint", [], "The overhang limit must be zero or more whole mm."));
  }
  if (!reachLimitValid(region)) {
    issues.push(issue("footprint", [], "The reach limit must be zero or more whole mm."));
  }
  footprint.rooms.forEach((room) => {
    const problem = rectProblem(room.rect);
    if (problem) {
      issues.push(itemIssue({ list: "rooms", id: room.id }, `Room "${room.name}" ${problem}.`));
    }
  });
  const datum = footprint.tables[0];
  footprint.tables.forEach((table, i) => {
    const ofTable = { list: "tables", id: table.id } as const;
    const problem = rectProblem(table.rect);
    if (problem) issues.push(itemIssue(ofTable, `Table "${table.name}" ${problem}.`));
    if (!isWholeMm(table.heightMm) || table.heightMm <= 0) {
      issues.push(itemIssue(ofTable, `Table "${table.name}" needs a height in whole mm.`));
    }
    const surface = mmRectInWorld(region, table.rect);
    if (!fitsExactly(surface, floor, 0)) {
      issues.push(itemIssue(ofTable, `Table "${table.name}" is not inside the room.`));
    }
    if (datum && table.heightMm !== datum.heightMm) {
      issues.push(
        itemIssue(
          ofTable,
          `Table "${table.name}" is ${table.heightMm} mm high, but "${datum.name}" sets the layout at ${datum.heightMm} mm; layouts are flat.`,
        ),
      );
    }
    footprint.tables.slice(i + 1).forEach((other) => {
      if (rectsOverlap(surface, mmRectInWorld(region, other.rect))) {
        issues.push(itemIssue(ofTable, `Tables "${table.name}" and "${other.name}" overlap.`));
      }
    });
    blocking.forEach((obstacle) => {
      if (rectsOverlap(surface, mmRectInWorld(region, obstacle.rect))) {
        issues.push(
          itemIssue(ofTable, `Table "${table.name}" overlaps obstacle "${obstacle.name}".`),
        );
      }
    });
    footprint.aisles.forEach((aisle) => {
      if (rectsOverlap(surface, mmRectInWorld(region, aisle.rect))) {
        issues.push(itemIssue(ofTable, `Table "${table.name}" stands in aisle "${aisle.name}".`));
      }
    });
  });
  footprint.obstacles.forEach((obstacle) => {
    const problem = rectProblem(obstacle.rect);
    if (problem) {
      issues.push(
        itemIssue(
          { list: "obstacles", id: obstacle.id },
          `Obstacle "${obstacle.name}" ${problem}.`,
        ),
      );
    }
  });
  footprint.aisles.forEach((aisle) => {
    const ofAisle = { list: "aisles", id: aisle.id } as const;
    const problem = rectProblem(aisle.rect);
    if (problem) issues.push(itemIssue(ofAisle, `Aisle "${aisle.name}" ${problem}.`));
    else if (!fitsExactly(mmRectInWorld(region, aisle.rect), floor, 0)) {
      issues.push(itemIssue(ofAisle, `Aisle "${aisle.name}" is not inside the room.`));
    }
  });
  return issues;
}

const frameValues: number[] = [];

function pushRectValues(rect: LduRect): void {
  frameValues.push(rect.minX, rect.minZ, rect.maxX, rect.maxZ);
}

function frameFor(box: LduRect, tables: ReadonlyArray<LduRect>, extra: number): ExactFrame {
  frameValues.length = 0;
  pushRectValues(box);
  return frameWithTables(tables, extra);
}

function frameWithTables(tables: ReadonlyArray<LduRect>, extra: number): ExactFrame {
  for (const table of tables) pushRectValues(table);
  frameValues.push(extra);
  return new ExactFrame(frameValues);
}

function isFiniteRect(rect: LduRect): boolean {
  return [rect.minX, rect.minZ, rect.maxX, rect.maxZ].every(Number.isFinite);
}

function nearestTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

type StandingMeasure = "footing" | "footprint box";

interface Standing {
  readonly rects: ReadonlyArray<LduRect>;
  readonly measure: StandingMeasure;
}

function offTableMessage(
  label: string,
  shown: ShownOffTable,
  entirelyOff: boolean,
  limitMm: number,
  measure: StandingMeasure,
): string {
  const where = measure === "footing" ? "where it stands on studs, it reaches" : "it reaches";
  const reach = `${label} overhangs the tables: ${where} ${shown.overhangTenthsUp} mm past the nearest table edge along x or z (Overhang limit ${limitMm} mm), with ${shown.offTableMm2Up} mm² of its ${measure} off the table tops.`;
  if (!entirelyOff) return reach;
  return shown.nearestTenths === 0
    ? `${reach} It is entirely off the tables, touching the edge of the nearest one.`
    : `${reach} It is entirely off the tables, ${shown.nearestTenths} mm from the nearest one along x or z (the larger of the two axis gaps).`;
}

function offTableIssue(
  key: PlacementKey,
  label: string,
  standing: Standing,
  coverage: CoverSet,
  limitMm: number,
): PlanIssue | null {
  const rects = standing.rects;
  const at = stageSubjects(coverage, rects.length);
  const floats = coverFloats(coverage);
  for (let r = 0; r < rects.length; r++) writeRect(floats, at + r * 4, rects[r]);
  if (!coverReport(coverage, rects.length, lduFromMm(limitMm), limitMm >= 0)) return null;
  const report = coverFloats(coverage);
  const from = stagedAt(coverage);
  const reach = report[from] ?? Number.NaN;
  const nearest = report[from + 2] ?? Number.NaN;
  const entirelyOffTables = report[from + 4] === 1;
  const nearestTableMm = (nearest * 2) / 5;
  const shown: ShownOffTable = {
    overhangTenthsUp: report[from + 1] ?? Number.NaN,
    offTableMm2Up: report[from + 3] ?? Number.NaN,
    nearestTenths: nearestTenth(nearestTableMm),
  };
  const offTable: OffTable = {
    overhangMm: (reach * 2) / 5,
    overhangShownMm: shown.overhangTenthsUp,
    nearestTableMm,
    entirelyOffTables,
    offTableMm2: report[from + 5] ?? Number.NaN,
  };
  return issue(
    "fit",
    [key],
    offTableMessage(label, shown, entirelyOffTables, limitMm, standing.measure),
    offTable,
  );
}

const NO_FLOOR = coverSet(new Float64Array(0), NO_COVERAGE_KERNEL);

function writeRect(floats: Float64Array, at: number, rect: LduRect | undefined): void {
  floats[at] = rect?.minX ?? Number.NaN;
  floats[at + 1] = rect?.minZ ?? Number.NaN;
  floats[at + 2] = rect?.maxX ?? Number.NaN;
  floats[at + 3] = rect?.maxZ ?? Number.NaN;
}

function fitsExactly(box: LduRect, covers: CoverSet, reachLdu: number): boolean {
  const at = stageSubjects(covers, 1);
  writeRect(coverFloats(covers), at, box);
  return coverFitsExactly(covers, reachLdu);
}

function placementInRegion(region: PlanRegion, box: LduRect): boolean {
  return rectsOverlap(roomRect(region), box);
}

function tableTops(region: PlanRegion): TableTop[] {
  return region.footprint.tables.map((table) => ({
    id: table.id,
    number: table.number,
    name: table.name,
    heightMm: table.heightMm,
    ...(table.typeId === undefined ? {} : { typeId: table.typeId }),
    surface: mmRectInWorld(region, table.rect),
    studs: studsInside(region, table.rect),
  }));
}

export const UNDECIDED = -1;
export const BOX_STRIDE = 6;
export const BOX_MIN_X = 0;
export const BOX_MIN_Y = 1;
export const BOX_MIN_Z = 2;
export const BOX_MAX_X = 3;
export const BOX_MAX_Y = 4;
export const BOX_MAX_Z = 5;

const INITIAL_PIECE_FLOATS = 64;

export interface CoverageContext {
  readonly surfaceEdges: Float64Array;
  readonly surfaces: ReadonlyArray<LduRect>;
  readonly surfacesFinite: boolean;
  readonly reachLdu: number;
}

interface StandingObstacle {
  readonly name: string;
  readonly rect: LduRect;
}

interface ReachStanding {
  readonly standing: ReadonlyArray<LduRect>;
  readonly open: OpenFloor | null;
  readonly obstacles: ReadonlyArray<StandingObstacle>;
  readonly limitLdu: number;
}

export interface PlanRegionContext {
  readonly region: PlanRegion;
  readonly room: LduRect;
  readonly walls: CoverageContext | null;
  readonly tables: ReadonlyArray<TableTop>;
  readonly obstacles: ReadonlyArray<LduRect>;
  readonly obstacleEdges: Float64Array;
  readonly footprintIssues: ReadonlyArray<PlanIssue>;
  readonly coverage: CoverageContext;
  readonly seams: TableSeams;
  readonly reach: ReachContext | null;
  readonly reachStanding: ReachStanding | null;
  readonly marks: EndMarks;
  readonly loops: LoopMarks;
}

const FIT_UNKNOWN = 0;
const FIT_COVERED = 1;
const FIT_OVERHANGS = 2;

export class CoverageScratch {
  fits = new Uint8Array(0);
  fitCoverage: CoverageContext | null = null;
  fitBoxes: Float64Array | null = null;
  fitRows = new Uint32Array(0);
  deltaFits = new Uint8Array(0);
  readonly deltaCoverages: CoverageContext[] = [];
  deltaRegions = 0;
  deltaCount = 0;
  deltaEntry = -1;
  deltaOutlines = false;
  outlineAhead = FIT_UNKNOWN;

  deltaEntryOf(row: number, entry: number, box: Float64Array): void {
    if (this.deltaRegions === 0) return;
    this.deltaEntry = entry;
    this.fitBoxes = box;
    if (this.fits.length <= row) {
      const grown = new Uint8Array(row * 2 + 1);
      grown.set(this.fits);
      this.fits = grown;
    }
    this.fits[row] = this.deltaFits[entry] ?? FIT_UNKNOWN;
  }
  pieces = new Float64Array(INITIAL_PIECE_FLOATS);
  occupancy = new Float64Array(INITIAL_PIECE_FLOATS);
  footing = new Float64Array(INITIAL_PIECE_FLOATS);
  readonly overhang = new Float64Array(1);
  readonly reach = new ReachScratch();

  prefetch(ctx: PlanRegionContext, rows: PlanRows): void {
    prefetchRowFits(ctx, rows, this);
  }

  prefetchDelta(
    regions: ReadonlyArray<{ readonly ctx: PlanRegionContext }>,
    rows: PlanRows,
    delta: PlanDelta,
  ): void {
    this.dropPrefetch();
    const count = delta.writeCount;
    if (count < 2) return;
    let batched = 0;
    for (let r = 0; r < regions.length; r++) {
      const ctx = regions[r]?.ctx;
      if (ctx === undefined) continue;
      if (prefetchDeltaFits(ctx.coverage, ctx.room, delta, this, batched * count)) {
        this.deltaCoverages[batched++] = ctx.coverage;
      }
    }
    this.deltaRegions = batched;
    this.deltaCount = count;
    this.fitBoxes = batched > 0 ? rows.box : null;
    this.fitCoverage = batched > 0 ? (this.deltaCoverages[0] ?? null) : null;
  }

  dropPrefetch(): void {
    this.deltaOutlines = false;
    this.outlineAhead = FIT_UNKNOWN;
    this.fitCoverage = null;
    this.fitBoxes = null;
    this.deltaRegions = 0;
    this.deltaEntry = -1;
  }
}

function rectEdges(rects: ReadonlyArray<LduRect>): Float64Array {
  return Float64Array.from(rects.flatMap((r) => [r.minX, r.minZ, r.maxX, r.maxZ]));
}

export function coverageContext(
  surfaces: ReadonlyArray<LduRect>,
  reachLdu: number,
  kernel: CoverageKernel = NO_COVERAGE_KERNEL,
): CoverageContext {
  const coverage = {
    surfaceEdges: rectEdges(surfaces),
    surfaces,
    surfacesFinite: surfaces.every(isFiniteRect),
    reachLdu,
  };
  return attachCoverage(coverage, kernel);
}

const NO_SEAMS: TableSeams = { edges: new Float64Array(0), pairs: [], sides: [] };
const NO_STANDING_OBSTACLES: ReadonlyArray<StandingObstacle> = [];

function sameEdges(a: Float64Array, b: Float64Array): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

function obstaclesCuttingStanding(
  standing: ReadonlyArray<LduRect>,
  open: OpenFloor | null,
  obstacles: ReadonlyArray<StandingObstacle>,
): ReadonlyArray<StandingObstacle> {
  const unblocked = freeTableEdges(standing, [], open);
  return obstacles.filter(
    (obstacle) => !sameEdges(freeTableEdges(standing, [obstacle.rect], open), unblocked),
  );
}

export function regionContext(region: PlanRegion, kernel: CoverageKernel): PlanRegionContext {
  const room = roomRect(region);
  const tables = tableTops(region);
  const obstacles = region.footprint.obstacles.map((o) => mmRectInWorld(region, o.rect));
  const blockers = blockingObstacles(region).map((o) => ({
    name: o.name,
    rect: mmRectInWorld(region, o.rect),
  }));
  const blocking = blockers.map((blocker) => blocker.rect);
  const crewAisles = crewAisleRects(region);
  const surfaces = tables.map((table) => table.surface);
  const coverage = coverageContext(surfaces, lduFromMm(region.maxOverhangMm), kernel);
  const measurable = coverage.surfacesFinite && surfaces.length > 0;
  const standing = crewAisles.length > 0 ? crewAisles : surfaces;
  const walls =
    region.footprint.rooms.length > 0 ? coverageContext(floorRects(region), 0, kernel) : null;
  const floor = walls?.surfaces ?? null;
  const open = crewAisles.length > 0 ? null : { walls: floor, closed: publicAisleRects(region) };
  const limitLdu = lduFromMm(region.maxReachMm);
  const reachable = measurable && reachLimitValid(region);
  let found: ReadonlyArray<PlanIssue> | null = null;
  return {
    region,
    room,
    walls,
    tables,
    obstacles,
    obstacleEdges: rectEdges(blocking),
    get footprintIssues() {
      found ??= footprintIssues(region, kernel);
      return found;
    },
    coverage,
    seams: coverage.surfacesFinite
      ? tableSeams(tables, topOfEachTable(tables, joinedTables(region)))
      : NO_SEAMS,
    reach: reachable ? reachContext(freeTableEdges(standing, blocking, open), limitLdu) : null,
    reachStanding: reachable
      ? { standing, open, obstacles: obstaclesCuttingStanding(standing, open, blockers), limitLdu }
      : null,
    marks: new EndMarks(markedEnds(region)),
    loops: new LoopMarks(isolatedLoops(region)),
  };
}

function stageBox(coverage: CoverSet, box: Float64Array, offset: number): void {
  const at = stageSubjects(coverage, 1);
  const floats = coverFloats(coverage);
  floats[at] = box[offset + BOX_MIN_X] ?? Number.NaN;
  floats[at + 1] = box[offset + BOX_MIN_Z] ?? Number.NaN;
  floats[at + 2] = box[offset + BOX_MAX_X] ?? Number.NaN;
  floats[at + 3] = box[offset + BOX_MAX_Z] ?? Number.NaN;
}

function stageRects(coverage: CoverSet, rects: Float64Array, count: number): void {
  const at = stageSubjects(coverage, count);
  const floats = coverFloats(coverage);
  for (let i = 0; i < count * RECT_STRIDE; i++) floats[at + i] = rects[i] ?? Number.NaN;
}

export function uncoveredPieces(
  coverage: CoverageContext,
  box: Float64Array,
  offset: number,
  scratch: CoverageScratch,
): number {
  stageBox(coverage, box, offset);
  const count = coverPieces(coverage, coverage.reachLdu);
  if (count <= 0) return count;
  scratch.pieces = growTo(scratch.pieces, count * RECT_STRIDE);
  const pieces = scratch.pieces;
  const floats = coverFloats(coverage);
  const at = stagedAt(coverage);
  for (let i = 0; i < count * RECT_STRIDE; i++) pieces[i] = floats[at + i] ?? Number.NaN;
  return count;
}

export function placementInside(
  ctx: PlanRegionContext,
  box: Float64Array,
  offset: number,
): boolean {
  const room = ctx.room;
  const minX = box[offset + BOX_MIN_X] ?? Number.NaN;
  const minZ = box[offset + BOX_MIN_Z] ?? Number.NaN;
  const maxX = box[offset + BOX_MAX_X] ?? Number.NaN;
  const maxZ = box[offset + BOX_MAX_Z] ?? Number.NaN;
  return room.minX < maxX && minX < room.maxX && room.minZ < maxZ && minZ < room.maxZ;
}

const FIT_MEASURED = 0;
const FIT_NO_TABLES = 1;
const FIT_NOT_FINITE = 2;
const NO_ANCHOR = { x: 0, z: 0 } as const;
const BOM_CATALOGS = ["Rebrickable", "BrickLink"] as const;

function fitArm(coverage: CoverageContext, box: Float64Array, offset: number): number {
  if (coverage.surfaces.length === 0) return FIT_NO_TABLES;
  const finite =
    Number.isFinite(box[offset + BOX_MIN_X] ?? Number.NaN) &&
    Number.isFinite(box[offset + BOX_MIN_Z] ?? Number.NaN) &&
    Number.isFinite(box[offset + BOX_MAX_X] ?? Number.NaN) &&
    Number.isFinite(box[offset + BOX_MAX_Z] ?? Number.NaN) &&
    coverage.surfacesFinite;
  return finite ? FIT_MEASURED : FIT_NOT_FINITE;
}

function prefetchRowFits(ctx: PlanRegionContext, rows: PlanRows, scratch: CoverageScratch): void {
  scratch.dropPrefetch();
  const box = rows.box;
  const capacity = box.length / BOX_STRIDE;
  if (capacity === 0 || !ctx.coverage.surfacesFinite || ctx.coverage.surfaces.length === 0) return;
  if (scratch.fits.length < capacity) scratch.fits = new Uint8Array(capacity);
  if (scratch.fitRows.length < capacity) scratch.fitRows = new Uint32Array(capacity);
  const fits = scratch.fits;
  coverBoxes(ctx.coverage, box, capacity, ctx.coverage.reachLdu);
  let answers = coverBytes(ctx.coverage);
  let from = stagedByteAt(ctx.coverage);
  for (let row = 0; row < capacity; row++) {
    fits[row] = answers[from + row] === 1 ? FIT_OVERHANGS : FIT_COVERED;
  }
  const listed = scratch.fitRows;
  let listedCount = 0;
  let count = 0;
  for (let row = rows.shapes.empty ? NO_ROW : rows.first(); row !== NO_ROW; row = rows.after(row)) {
    if ((rows.outline[row] ?? null) !== null) continue;
    const shape = rows.shapeOf(row);
    if (shape === null || shape.footing.length === 0) continue;
    listed[listedCount++] = row;
    count += shape.footing.length / RECT_FLOATS;
  }
  if (count > 0) {
    let into = stageSubjects(ctx.coverage, count);
    const floats = coverFloats(ctx.coverage);
    for (let k = 0; k < listedCount; k++) {
      const row = listed[k] ?? 0;
      const footing = rows.shapeOf(row)?.footing;
      if (footing === undefined) continue;
      const anchorX = rows.labelA[row] ?? Number.NaN;
      const anchorZ = rows.labelB[row] ?? Number.NaN;
      for (let i = 0; i < footing.length; i += RECT_FLOATS) {
        floats[into++] = (footing[i] ?? Number.NaN) + anchorX;
        floats[into++] = (footing[i + 1] ?? Number.NaN) + anchorZ;
        floats[into++] = (footing[i + 2] ?? Number.NaN) + anchorX;
        floats[into++] = (footing[i + 3] ?? Number.NaN) + anchorZ;
      }
    }
    coverEach(ctx.coverage, count, ctx.coverage.reachLdu);
    answers = coverBytes(ctx.coverage);
    from = stagedByteAt(ctx.coverage);
    for (let k = 0; k < listedCount; k++) {
      const row = listed[k] ?? 0;
      const span = (rows.shapeOf(row)?.footing.length ?? 0) / RECT_FLOATS;
      fits[row] = FIT_COVERED;
      for (let i = 0; i < span; i++) if (answers[from + i] === 1) fits[row] = FIT_OVERHANGS;
      from += span;
    }
  }
  scratch.fitCoverage = ctx.coverage;
  scratch.fitBoxes = box;
}

function prefetchedFit(
  ahead: CoverageScratch | null,
  coverage: CoverageContext,
  box: Float64Array,
  row: number,
): number {
  if (ahead === null || ahead.fitBoxes !== box) return FIT_UNKNOWN;
  if (ahead.fitCoverage === coverage) return ahead.fits[row] ?? FIT_UNKNOWN;
  if (ahead.deltaEntry < 0) return FIT_UNKNOWN;
  const coverages = ahead.deltaCoverages;
  for (let r = 1; r < ahead.deltaRegions; r++) {
    if (coverages[r] === coverage) {
      return ahead.deltaFits[r * ahead.deltaCount + ahead.deltaEntry] ?? FIT_UNKNOWN;
    }
  }
  return FIT_UNKNOWN;
}

function measuredFitIssueCount(
  coverage: CoverageContext,
  box: Float64Array,
  offset: number,
  scratch: CoverageScratch,
): number {
  const known =
    scratch.fitBoxes === box && scratch.fitCoverage === coverage
      ? (scratch.fits[offset / BOX_STRIDE] ?? FIT_UNKNOWN)
      : prefetchedFit(scratch, coverage, box, offset / BOX_STRIDE);
  if (known !== FIT_UNKNOWN) return known - FIT_COVERED;
  stageBox(coverage, box, offset);
  return coverOverhangs(coverage, 1, coverage.reachLdu) ? 1 : 0;
}

function rectsFitIssueCount(coverage: CoverageContext, rects: Float64Array, count: number): number {
  stageRects(coverage, rects, count);
  return coverOverhangs(coverage, count, coverage.reachLdu) ? 1 : 0;
}

function placedRects(
  rects: Float64Array,
  anchorsX: Float64Array,
  anchorsZ: Float64Array,
  at: number,
  into: Float64Array<ArrayBuffer>,
): Float64Array<ArrayBuffer> {
  const out = growTo(into, rects.length);
  for (let i = 0; i < rects.length; i += RECT_FLOATS) {
    out[i] = (rects[i] ?? Number.NaN) + (anchorsX[at] ?? Number.NaN);
    out[i + 1] = (rects[i + 1] ?? Number.NaN) + (anchorsZ[at] ?? Number.NaN);
    out[i + 2] = (rects[i + 2] ?? Number.NaN) + (anchorsX[at] ?? Number.NaN);
    out[i + 3] = (rects[i + 3] ?? Number.NaN) + (anchorsZ[at] ?? Number.NaN);
  }
  return out;
}

const EVERYWHERE = Float64Array.of(-Infinity, -Infinity, Infinity, Infinity);

function placeOccupancy(
  shape: PlanShape | null,
  box: Float64Array,
  offset: number,
  anchorsX: Float64Array,
  anchorsZ: Float64Array,
  at: number,
  scratch: CoverageScratch,
): number {
  const occupancy = shape === null ? EVERYWHERE : shape.occupancy;
  const out = placedRects(occupancy, anchorsX, anchorsZ, at, scratch.occupancy);
  scratch.occupancy = out;
  let kept = 0;
  for (let i = 0; i < occupancy.length; i += RECT_FLOATS) {
    const fromX = Math.max(out[i] ?? Number.NaN, box[offset + BOX_MIN_X] ?? Number.NaN);
    const fromZ = Math.max(out[i + 1] ?? Number.NaN, box[offset + BOX_MIN_Z] ?? Number.NaN);
    const toX = Math.min(out[i + 2] ?? Number.NaN, box[offset + BOX_MAX_X] ?? Number.NaN);
    const toZ = Math.min(out[i + 3] ?? Number.NaN, box[offset + BOX_MAX_Z] ?? Number.NaN);
    if (!(fromX < toX && fromZ < toZ)) continue;
    out[kept] = fromX;
    out[kept + 1] = fromZ;
    out[kept + 2] = toX;
    out[kept + 3] = toZ;
    kept += RECT_FLOATS;
  }
  return kept / RECT_FLOATS;
}

function crossesSeam(
  seams: Float64Array,
  seam: number,
  rects: Float64Array,
  count: number,
): boolean {
  const alongX = seams[seam + EDGE_AXIS] === ALONG_X;
  const line = seams[seam + EDGE_LINE] ?? Number.NaN;
  const from = seams[seam + EDGE_FROM] ?? Number.NaN;
  const to = seams[seam + EDGE_TO] ?? Number.NaN;
  let below = false;
  let above = false;
  for (let r = 0; r < count; r++) {
    const at = r * RECT_FLOATS;
    const alongMin = (alongX ? rects[at] : rects[at + 1]) ?? Number.NaN;
    const alongMax = (alongX ? rects[at + 2] : rects[at + 3]) ?? Number.NaN;
    const acrossMin = (alongX ? rects[at + 1] : rects[at]) ?? Number.NaN;
    const acrossMax = (alongX ? rects[at + 3] : rects[at + 2]) ?? Number.NaN;
    if (!(alongMin < alongMax && acrossMin < acrossMax)) continue;
    if (!(Math.max(alongMin, from) < Math.min(alongMax, to))) continue;
    if (acrossMin < line) below = true;
    if (acrossMax > line) above = true;
  }
  return below && above;
}

const outlineBox = new Float64Array(BOX_STRIDE);
const seamSides = new Float64Array(2 * RECT_STRIDE);

const tableEdge = new Float64Array(EDGE_FLOATS);
const tabClip = new Float64Array(RECT_STRIDE);
const clippedPiece = new Float64Array(RECT_STRIDE);
const TAB_MIN_X = 0;
const TAB_MIN_Z = 1;
const TAB_MAX_X = 2;
const TAB_MAX_Z = 3;

function excuseTabs(
  outline: TrackOutline,
  axis: number,
  line: number,
  from: number,
  to: number,
): void {
  const alongX = axis === ALONG_X;
  const acrossMin = alongX ? outline.minZ : outline.minX;
  const acrossMax = alongX ? outline.maxZ : outline.maxX;
  const alongMin = alongX ? outline.minX : outline.minZ;
  const alongMax = alongX ? outline.maxX : outline.maxZ;
  if (!(acrossMin < line && line < acrossMax && alongMin < to && from < alongMax)) return;
  tableEdge[EDGE_AXIS] = axis;
  tableEdge[EDGE_LINE] = line;
  tableEdge[EDGE_FROM] = from;
  tableEdge[EDGE_TO] = to;
  const facing = outline.endFacingOff(tableEdge, 0);
  if (facing === 0) return;
  const slot = alongX ? (facing > 0 ? TAB_MAX_Z : TAB_MIN_Z) : facing > 0 ? TAB_MAX_X : TAB_MIN_X;
  const bound = tabClip[slot] ?? Number.NaN;
  tabClip[slot] = facing > 0 ? Math.min(bound, line) : Math.max(bound, line);
}

function clipTabs(tables: Float64Array, outline: TrackOutline): void {
  tabClip[TAB_MIN_X] = Number.NEGATIVE_INFINITY;
  tabClip[TAB_MIN_Z] = Number.NEGATIVE_INFINITY;
  tabClip[TAB_MAX_X] = Number.POSITIVE_INFINITY;
  tabClip[TAB_MAX_Z] = Number.POSITIVE_INFINITY;
  for (let t = 0; t < tables.length; t += RECT_STRIDE) {
    const minX = tables[t] ?? Number.NaN;
    const minZ = tables[t + 1] ?? Number.NaN;
    const maxX = tables[t + 2] ?? Number.NaN;
    const maxZ = tables[t + 3] ?? Number.NaN;
    excuseTabs(outline, ALONG_X, minZ, minX, maxX);
    excuseTabs(outline, ALONG_X, maxZ, minX, maxX);
    excuseTabs(outline, ALONG_Z, minX, minZ, maxZ);
    excuseTabs(outline, ALONG_Z, maxX, minZ, maxZ);
  }
}

function outlineOffTableExactly(coverage: CoverageContext, outline: TrackOutline): boolean {
  const box = {
    minX: Math.max(outline.minX, tabClip[TAB_MIN_X] ?? Number.NaN),
    minZ: Math.max(outline.minZ, tabClip[TAB_MIN_Z] ?? Number.NaN),
    maxX: Math.min(outline.maxX, tabClip[TAB_MAX_X] ?? Number.NaN),
    maxZ: Math.min(outline.maxZ, tabClip[TAB_MAX_Z] ?? Number.NaN),
  };
  if (!(box.minX < box.maxX && box.minZ < box.maxZ)) return false;
  const frame = frameFor(box, coverage.surfaces, coverage.reachLdu);
  const grow = frame.of(coverage.reachLdu);
  const pieces = exactUncovered(
    frame.rect(box),
    coverage.surfaces.map((table) => exactGrown(frame.rect(table), grow)),
  );
  return pieces.some((piece) => outline.meetsExactRect(piece, frame.shift));
}

function outlineOffTable(
  coverage: CoverageContext,
  outline: TrackOutline,
  scratch: CoverageScratch,
  excusing: Float64Array = coverage.surfaceEdges,
): boolean {
  outlineBox[BOX_MIN_X] = outline.minX;
  outlineBox[BOX_MIN_Z] = outline.minZ;
  outlineBox[BOX_MAX_X] = outline.maxX;
  outlineBox[BOX_MAX_Z] = outline.maxZ;
  if (scratch.outlineAhead === FIT_COVERED) return false;
  const pieces = uncoveredPieces(coverage, outlineBox, 0, scratch);
  if (pieces === 0) return false;
  clipTabs(excusing, outline);
  if (pieces === UNDECIDED) return outlineOffTableExactly(coverage, outline);
  const rects = scratch.pieces;
  for (let p = 0; p < pieces; p++) {
    const at = p * RECT_STRIDE;
    clippedPiece[0] = Math.max(rects[at] ?? Number.NaN, tabClip[TAB_MIN_X] ?? Number.NaN);
    clippedPiece[1] = Math.max(rects[at + 1] ?? Number.NaN, tabClip[TAB_MIN_Z] ?? Number.NaN);
    clippedPiece[2] = Math.min(rects[at + 2] ?? Number.NaN, tabClip[TAB_MAX_X] ?? Number.NaN);
    clippedPiece[3] = Math.min(rects[at + 3] ?? Number.NaN, tabClip[TAB_MAX_Z] ?? Number.NaN);
    if (outline.meetsOpenRect(clippedPiece, 0)) return true;
  }
  return false;
}

function crossesWalls(
  ctx: PlanRegionContext,
  box: Float64Array,
  offset: number,
  outline: TrackOutline | null,
  rects: number,
  scratch: CoverageScratch,
): boolean {
  const { walls } = ctx;
  if (walls === null) return false;
  if (fitArm(walls, box, offset) !== FIT_MEASURED) return true;
  return outline === null
    ? rectsFitIssueCount(walls, scratch.occupancy, rects) > 0
    : outlineOffTable(walls, outline, scratch, NO_SEAMS.edges);
}

export function trackOffTables(
  ctx: PlanRegionContext,
  box: Float64Array,
  offset: number,
  outline: TrackOutline,
  scratch: CoverageScratch,
): boolean {
  return (
    placementInside(ctx, box, offset) &&
    fitArm(ctx.coverage, box, offset) === FIT_MEASURED &&
    outlineOffTable(ctx.coverage, outline, scratch)
  );
}

export function trackCrossesSeam(
  ctx: PlanRegionContext,
  box: Float64Array,
  offset: number,
  outline: TrackOutline,
): boolean {
  return placementInside(ctx, box, offset) && outlineCrossesAnySeam(ctx.seams, outline);
}

export function boundsMeetSeam(seams: TableSeams, bounds: Float64Array, offset: number): boolean {
  const edges = seams.edges;
  const minX = bounds[offset + BOX_MIN_X] ?? Number.NaN;
  const minZ = bounds[offset + BOX_MIN_Z] ?? Number.NaN;
  const maxX = bounds[offset + BOX_MAX_X] ?? Number.NaN;
  const maxZ = bounds[offset + BOX_MAX_Z] ?? Number.NaN;
  for (let seam = 0; seam < edges.length; seam += SEAM_FLOATS) {
    const alongX = edges[seam + EDGE_AXIS] === ALONG_X;
    const line = edges[seam + EDGE_LINE] ?? Number.NaN;
    const from = Math.max(edges[seam + EDGE_FROM] ?? Number.NaN, alongX ? minX : minZ);
    const to = Math.min(edges[seam + EDGE_TO] ?? Number.NaN, alongX ? maxX : maxZ);
    const acrossMin = alongX ? minZ : minX;
    const acrossMax = alongX ? maxZ : maxX;
    if (from < to && acrossMin < line && line < acrossMax) return true;
  }
  return false;
}

function anyOutlineOffTable(
  coverage: CoverageContext,
  outlines: ReadonlyArray<TrackOutline>,
  scratch: CoverageScratch,
): boolean {
  for (let k = 0; k < outlines.length; k++) {
    const outline = outlines[k];
    if (outline !== undefined && outlineOffTable(coverage, outline, scratch)) return true;
  }
  return false;
}

function outlineCrossesSeam(seams: Float64Array, seam: number, outline: TrackOutline): boolean {
  const alongX = seams[seam + EDGE_AXIS] === ALONG_X;
  const line = seams[seam + EDGE_LINE] ?? Number.NaN;
  const from = Math.max(
    seams[seam + EDGE_FROM] ?? Number.NaN,
    alongX ? outline.minX : outline.minZ,
  );
  const to = Math.min(seams[seam + EDGE_TO] ?? Number.NaN, alongX ? outline.maxX : outline.maxZ);
  const acrossMin = alongX ? outline.minZ : outline.minX;
  const acrossMax = alongX ? outline.maxZ : outline.maxX;
  if (!(from < to && acrossMin < line && line < acrossMax)) return false;
  if (outline.jointOnSeam(seams, seam)) return false;
  const near = alongX ? 1 : 0;
  const far = 1 - near;
  seamSides[far] = from;
  seamSides[near] = acrossMin;
  seamSides[far + 2] = to;
  seamSides[near + 2] = line;
  seamSides[RECT_STRIDE + far] = from;
  seamSides[RECT_STRIDE + near] = line;
  seamSides[RECT_STRIDE + far + 2] = to;
  seamSides[RECT_STRIDE + near + 2] = acrossMax;
  return outline.meetsOpenRect(seamSides, 0) && outline.meetsOpenRect(seamSides, RECT_STRIDE);
}

function outlineCrossesAnySeam(seams: TableSeams, outline: TrackOutline): boolean {
  const edges = seams.edges;
  for (let seam = 0; seam < edges.length; seam += SEAM_FLOATS) {
    if (outlineCrossesSeam(edges, seam, outline)) return true;
  }
  return false;
}

function anyOutlineCrossesAnySeam(
  seams: TableSeams,
  outlines: ReadonlyArray<TrackOutline>,
): boolean {
  for (let k = 0; k < outlines.length; k++) {
    const outline = outlines[k];
    if (outline !== undefined && outlineCrossesAnySeam(seams, outline)) return true;
  }
  return false;
}

function crossesAnySeam(seams: TableSeams, rects: Float64Array, count: number): boolean {
  const edges = seams.edges;
  for (let seam = 0; seam < edges.length; seam += SEAM_FLOATS) {
    if (crossesSeam(edges, seam, rects, count)) return true;
  }
  return false;
}

function rowReachFails(
  ctx: PlanRegionContext,
  reach: ReachContext,
  outline: TrackOutline | null,
  count: number,
  scratch: CoverageScratch,
): boolean {
  const { surfaceEdges, surfaces } = ctx.coverage;
  const rects = scratch.occupancy;
  return reachFails(reach, surfaceEdges, surfaces, rects, count, scratch.reach, outline);
}

function obstaclesInTheWay(
  ctx: PlanRegionContext,
  outline: TrackOutline | null,
  count: number,
  scratch: CoverageScratch,
): ReadonlyArray<StandingObstacle> {
  const standing = ctx.reachStanding;
  if (standing === null || standing.obstacles.length === 0) return NO_STANDING_OBSTACLES;
  const failsAmong = (present: ReadonlyArray<StandingObstacle>) =>
    rowReachFails(
      ctx,
      reachContext(
        freeTableEdges(
          standing.standing,
          present.map((obstacle) => obstacle.rect),
          standing.open,
        ),
        standing.limitLdu,
      ),
      outline,
      count,
      scratch,
    );
  if (failsAmong(NO_STANDING_OBSTACLES)) return NO_STANDING_OBSTACLES;
  let present: ReadonlyArray<StandingObstacle> = NO_STANDING_OBSTACLES;
  const inTheWay: StandingObstacle[] = [];
  for (const obstacle of standing.obstacles) {
    const restored = [...present, obstacle];
    if (failsAmong(restored)) inTheWay.push(obstacle);
    else present = restored;
  }
  return inTheWay;
}

function outOfReachText(region: PlanRegion, inTheWay: ReadonlyArray<StandingObstacle>): string {
  const [only] = inTheWay;
  if (only === undefined) {
    return `part of it is more than ${region.maxReachMm} mm from ${reachSource(region)}`;
  }
  return inTheWay.length === 1
    ? `${only.name} is in the way`
    : `${inTheWay.length} obstacles are in the way`;
}

export interface HeldPlanFacts {
  planEdge: boolean;
  obstacle: boolean;
  offTables: boolean;
  overhangShownMm: number;
  seam: boolean;
  reach: boolean;
}

const TENTHS_OF_MM_PER_LDU = 4;
const TENTHS_PER_MM = 10;
const heldAnchorX = new Float64Array(1);
const heldAnchorZ = new Float64Array(1);

function meetsObstacle(
  ctx: PlanRegionContext,
  at: number,
  outline: TrackOutline | null,
  rects: number,
  scratch: CoverageScratch,
): boolean {
  if (outline !== null) return outline.meetsOpenRect(ctx.obstacleEdges, at);
  const edges = ctx.obstacleEdges;
  const minX = edges[at] ?? Number.NaN;
  const minZ = edges[at + 1] ?? Number.NaN;
  const maxX = edges[at + 2] ?? Number.NaN;
  const maxZ = edges[at + 3] ?? Number.NaN;
  const occupancy = scratch.occupancy;
  for (let i = 0; i < rects * RECT_FLOATS; i += RECT_FLOATS) {
    if (
      (occupancy[i] ?? Number.NaN) < maxX &&
      minX < (occupancy[i + 2] ?? Number.NaN) &&
      (occupancy[i + 1] ?? Number.NaN) < maxZ &&
      minZ < (occupancy[i + 3] ?? Number.NaN)
    ) {
      return true;
    }
  }
  return false;
}

const footingReach = new Float64Array(1);

function recordHeldOverhang(reachSlot: Float64Array, out: HeldPlanFacts): boolean {
  const reach = reachSlot[0] ?? Number.NaN;
  if (!(reach > 0)) return false;
  const shownMm = Math.ceil(reach * TENTHS_OF_MM_PER_LDU) / TENTHS_PER_MM;
  out.overhangShownMm = Math.max(out.overhangShownMm, shownMm);
  return true;
}

function heldAnswer(
  coverage: CoverSet,
  status: number,
  reachSlot: Float64Array,
  out: HeldPlanFacts,
): boolean {
  if (status === HELD_UNSETTLED) return false;
  if (status === HELD_OFF) {
    out.offTables = true;
    return true;
  }
  if (status !== HELD_OVER) return true;
  reachSlot[0] = coverFloats(coverage)[stagedAt(coverage)] ?? Number.NaN;
  return recordHeldOverhang(reachSlot, out);
}

function heldOffTable(
  coverage: CoverageContext,
  box: Float64Array,
  offset: number,
  scratch: CoverageScratch,
  out: HeldPlanFacts,
): boolean {
  stageBox(coverage, box, offset);
  return heldAnswer(
    coverage,
    coverHeld(coverage, 1, coverage.reachLdu, false),
    scratch.overhang,
    out,
  );
}

function heldFootingOffTable(
  coverage: CoverageContext,
  rects: Float64Array,
  count: number,
  out: HeldPlanFacts,
): boolean {
  stageRects(coverage, rects, count);
  return heldAnswer(
    coverage,
    coverHeld(coverage, count, coverage.reachLdu, true),
    footingReach,
    out,
  );
}

export function heldPlanFacts(
  ctx: PlanRegionContext,
  box: Float64Array,
  shape: PlanShape | null,
  bodyBox: Float64Array | null,
  carriesTrack: boolean,
  anchorX: number,
  anchorZ: number,
  scratch: CoverageScratch,
  out: HeldPlanFacts,
): boolean {
  if (!placementInside(ctx, box, 0)) return true;
  heldAnchorX[0] = anchorX;
  heldAnchorZ[0] = anchorZ;
  const rects = placeOccupancy(shape, box, 0, heldAnchorX, heldAnchorZ, 0, scratch);
  if (crossesWalls(ctx, box, 0, null, rects, scratch)) out.planEdge = true;
  for (let i = 0; i < ctx.obstacleEdges.length; i += RECT_STRIDE) {
    if (meetsObstacle(ctx, i, null, rects, scratch)) out.obstacle = true;
  }
  const footingCount = shape === null ? 0 : shape.footing.length / RECT_FLOATS;
  if (shape !== null && footingCount > 0) {
    scratch.footing = placedRects(shape.footing, heldAnchorX, heldAnchorZ, 0, scratch.footing);
  }
  const arm = fitArm(ctx.coverage, box, 0);
  if (arm !== FIT_MEASURED) out.obstacle = true;
  else if (footingCount > 0) {
    if (!heldFootingOffTable(ctx.coverage, scratch.footing, footingCount, out)) {
      return false;
    }
  } else {
    const fitBox = carriesTrack ? bodyBox : box;
    if (fitBox !== null && !heldOffTable(ctx.coverage, fitBox, 0, scratch, out)) return false;
  }
  if (footingCount > 0 && ctx.seams.edges.length > 0) {
    if (crossesAnySeam(ctx.seams, scratch.footing, footingCount)) out.seam = true;
  }
  const reach = ctx.reach;
  if (arm === FIT_MEASURED && reach !== null) {
    if (rowReachFails(ctx, reach, null, rects, scratch)) out.reach = true;
  }
  return true;
}

export function placementIssueCount(
  ctx: PlanRegionContext,
  rows: PlanRows,
  row: number,
  scratch: CoverageScratch,
): number {
  const box = rows.box;
  const offset = row * BOX_STRIDE;
  if (!placementInside(ctx, box, offset)) return 0;
  const outline = rows.outline[row] ?? null;
  const shape = rows.shapeOf(row);
  const rects = placeOccupancy(shape, box, offset, rows.labelA, rows.labelB, row, scratch);
  let count = notHeld(rows.unsupported[row] ?? 0) ? 1 : 0;
  if ((rows.clearanceNeed[row] ?? 0) > 0) count++;
  if (rows.trainBlock[row]) count++;
  if (crossesWalls(ctx, box, offset, outline, rects, scratch)) count++;
  for (let i = 0; i < ctx.obstacleEdges.length; i += RECT_STRIDE) {
    if (meetsObstacle(ctx, i, outline, rects, scratch)) count++;
  }
  const arm = fitArm(ctx.coverage, box, offset);
  const carried = rows.carried[row] ?? null;
  const footingCount = shape === null ? 0 : shape.footing.length / RECT_FLOATS;
  if (arm !== FIT_MEASURED) count++;
  else if (outline !== null) {
    if (scratch.deltaOutlines) {
      scratch.outlineAhead = prefetchedFit(scratch, ctx.coverage, box, row);
      if (trackOffTables(ctx, box, offset, outline, scratch)) count++;
      scratch.outlineAhead = FIT_UNKNOWN;
    } else if (trackOffTables(ctx, box, offset, outline, scratch)) count++;
  } else {
    if (shape !== null && footingCount > 0) {
      const ahead = prefetchedFit(scratch, ctx.coverage, box, row);
      if (ahead !== FIT_UNKNOWN) count += ahead === FIT_OVERHANGS ? 1 : 0;
      else {
        scratch.footing = placedRects(
          shape.footing,
          rows.labelA,
          rows.labelB,
          row,
          scratch.footing,
        );
        count += rectsFitIssueCount(ctx.coverage, scratch.footing, footingCount);
      }
    } else if (carried === null) {
      count += measuredFitIssueCount(ctx.coverage, box, offset, scratch);
    } else if (carried.bodyBox !== null) {
      count += measuredFitIssueCount(ctx.coverage, carried.bodyBox, 0, scratch);
    }
    if (carried !== null && anyOutlineOffTable(ctx.coverage, carried.outlines, scratch)) count++;
  }
  const seamed = ctx.seams.edges.length > 0;
  if (outline !== null) {
    if (seamed && outlineCrossesAnySeam(ctx.seams, outline)) count++;
  } else {
    if (shape !== null && seamed) {
      scratch.footing = placedRects(shape.footing, rows.labelA, rows.labelB, row, scratch.footing);
      if (crossesAnySeam(ctx.seams, scratch.footing, shape.footing.length / RECT_FLOATS)) count++;
    }
    if (carried !== null && seamed && anyOutlineCrossesAnySeam(ctx.seams, carried.outlines)) {
      count++;
    }
  }
  const reach = ctx.reach;
  if (arm === FIT_MEASURED && reach !== null) {
    if (rowReachFails(ctx, reach, outline, rects, scratch)) count++;
  }
  const facts = rows.facts;
  const at = row * FACT_STRIDE;
  if ((facts[at + FACT_OVERLAP_SEGMENT] ?? -1) >= 0) count++;
  if ((facts[at + FACT_ROAD_MISMATCHED] ?? 0) > 0) count++;
  return count + realElementsIssueCount(facts, at);
}

const listScratch = new CoverageScratch();

function cellsText(count: number): string {
  return `${count} edge ${count === 1 ? "cell" : "cells"}`;
}

const movedSeam = new Float64Array(SEAM_FLOATS);
const moveScratch = new CoverageScratch();

interface MovingBody {
  readonly outlines: ReadonlyArray<TrackOutline>;
  readonly footing: Float64Array | null;
  readonly keepsConnections: KeepsConnections | null;
  readonly runs?: RunsGate | null;
}

function footingOffTables(coverage: CoverageContext, footing: Float64Array): boolean {
  return rectsFitIssueCount(coverage, footing, footing.length / RECT_FLOATS) > 0;
}

function keepsConnectionsMoved(body: MovingBody, axis: number, move: number): boolean {
  if (body.keepsConnections === null) return true;
  return axis === ALONG_X ? body.keepsConnections(0, move) : body.keepsConnections(move, 0);
}

function clearedByMove(
  edges: Float64Array,
  axis: number,
  body: ReadonlyArray<TrackOutline>,
  move: number,
): boolean {
  for (let seam = 0; seam < edges.length; seam += SEAM_FLOATS) {
    if (edges[seam + EDGE_AXIS] !== axis) continue;
    movedSeam.set(edges.subarray(seam, seam + SEAM_FLOATS));
    movedSeam[EDGE_LINE] = (edges[seam + EDGE_LINE] ?? Number.NaN) - move;
    if (body.some((outline) => outlineCrossesSeam(movedSeam, 0, outline))) return false;
  }
  return true;
}

function coverageMovedBack(coverage: CoverageContext, axis: number, move: number): CoverageContext {
  const alongX = axis === ALONG_X;
  return coverageContext(
    coverage.surfaces.map((table) =>
      alongX
        ? { ...table, minZ: table.minZ - move, maxZ: table.maxZ - move }
        : { ...table, minX: table.minX - move, maxX: table.maxX - move },
    ),
    coverage.reachLdu,
    coverageKernelOf(coverage),
  );
}

interface TablesNow {
  readonly outlines: ReadonlyArray<boolean>;
  readonly footing: boolean;
}

function offTablesNow(coverage: CoverageContext, body: MovingBody): TablesNow {
  return {
    outlines: body.outlines.map((outline) => outlineOffTable(coverage, outline, moveScratch)),
    footing: body.footing !== null && footingOffTables(coverage, body.footing),
  };
}

function staysOnTables(
  coverage: CoverageContext,
  axis: number,
  body: MovingBody,
  now: TablesNow,
  move: number,
): boolean {
  if (body.runs?.allows(coverage, axis, move) === false) return false;
  const moved = coverageMovedBack(coverage, axis, move);
  const footing = body.footing;
  if (footing !== null && !now.footing && footingOffTables(moved, footing)) return false;
  return body.outlines.every(
    (outline, k) => now.outlines[k] === true || !outlineOffTable(moved, outline, moveScratch),
  );
}

interface AxisMoves extends NearestMoves {
  readonly square: number;
  readonly onGrid: number;
  readonly lines: number;
  readonly under: number;
  readonly apartStuds: number;
  readonly pitchStuds: number;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) [x, y] = [y, x % y];
  return x;
}

function jointPitchStuds(across: ReadonlyArray<number>): number {
  const first = across[0] ?? 0;
  return across.reduce((pitch, at) => gcd(pitch, (at - first) / STUD_LDU), 0);
}

function linesApartStuds(lines: ReadonlyArray<number>, pitchStuds: number): number {
  if (pitchStuds === 0) return 0;
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const apart = Math.abs((lines[j] ?? 0) - (lines[i] ?? 0)) / STUD_LDU;
      if (apart % pitchStuds !== 0) return apart;
    }
  }
  return 0;
}

function seamLinesUnder(
  edges: Float64Array,
  axis: number,
  body: ReadonlyArray<TrackOutline>,
  withJoints: boolean,
): ReadonlyArray<number> {
  const lines: number[] = [];
  for (let seam = 0; seam < edges.length; seam += SEAM_FLOATS) {
    const line = edges[seam + EDGE_LINE] ?? Number.NaN;
    if (edges[seam + EDGE_AXIS] !== axis || lines.includes(line)) continue;
    const reaches = body.some(
      (outline) =>
        outlineCrossesSeam(edges, seam, outline) ||
        (withJoints && outline.jointOnSeam(edges, seam)),
    );
    if (reaches) lines.push(line);
  }
  return lines.toSorted((a, b) => a - b);
}

interface NearestMoves {
  readonly towardLow: number;
  readonly towardHigh: number;
  readonly offTables: boolean;
  readonly disconnects: boolean;
}

function nearestMoves(
  ctx: PlanRegionContext,
  axis: number,
  body: MovingBody,
  candidates: ReadonlyArray<number>,
  clears: (move: number) => boolean,
): NearestMoves {
  let towardLow = Number.NEGATIVE_INFINITY;
  let towardHigh = Number.POSITIVE_INFINITY;
  let offTables = false;
  let disconnects = false;
  let now: TablesNow | null = null;
  const ordered = [...new Set(candidates)].toSorted((a, b) => Math.abs(a) - Math.abs(b));
  for (const move of ordered) {
    const open =
      move < 0
        ? towardLow === Number.NEGATIVE_INFINITY
        : move > 0 && towardHigh === Number.POSITIVE_INFINITY;
    if (!open || !clears(move)) continue;
    now ??= offTablesNow(ctx.coverage, body);
    if (!staysOnTables(ctx.coverage, axis, body, now, move)) {
      offTables = true;
      continue;
    }
    if (!keepsConnectionsMoved(body, axis, move)) {
      disconnects = true;
      continue;
    }
    if (move < 0) towardLow = move;
    else towardHigh = move;
    if (Number.isFinite(towardLow) && Number.isFinite(towardHigh)) break;
  }
  return { towardLow, towardHigh, offTables, disconnects };
}

function axisMoves(ctx: PlanRegionContext, axis: number, body: MovingBody): AxisMoves {
  const edges = ctx.seams.edges;
  const outlines = body.outlines;
  const lines = seamLinesUnder(edges, axis, outlines, false);
  const under = seamLinesUnder(edges, axis, outlines, true).filter((line) => line % STUD_LDU === 0);
  let square = 0;
  const across: number[] = [];
  for (const outline of outlines) {
    const ends = outline.squareEnds(axis);
    square += ends.count;
    across.push(...ends.across);
  }
  const gridLines = lines.filter((line) => line % STUD_LDU === 0);
  const pitchStuds = jointPitchStuds(across);
  const apartStuds = linesApartStuds(under, pitchStuds);
  const candidates =
    apartStuds === 0 ? gridLines.flatMap((line) => across.map((at) => line - at)) : [];
  return {
    square,
    onGrid: across.length,
    lines: lines.length,
    under: under.length,
    apartStuds,
    pitchStuds,
    ...nearestMoves(ctx, axis, body, candidates, (move) =>
      clearedByMove(edges, axis, outlines, move),
    ),
  };
}

function footingClearedByMove(
  edges: Float64Array,
  axis: number,
  footing: Float64Array,
  move: number,
): boolean {
  const count = footing.length / RECT_FLOATS;
  for (let seam = 0; seam < edges.length; seam += SEAM_FLOATS) {
    if (edges[seam + EDGE_AXIS] !== axis) continue;
    movedSeam.set(edges.subarray(seam, seam + SEAM_FLOATS));
    movedSeam[EDGE_LINE] = (edges[seam + EDGE_LINE] ?? Number.NaN) - move;
    if (crossesSeam(movedSeam, 0, footing, count)) return false;
  }
  return true;
}

function footingClearances(
  edges: Float64Array,
  axis: number,
  footing: Float64Array,
): ReadonlyArray<number> {
  const count = footing.length / RECT_FLOATS;
  const alongX = axis === ALONG_X;
  const moves: number[] = [];
  for (let seam = 0; seam < edges.length; seam += SEAM_FLOATS) {
    if (edges[seam + EDGE_AXIS] !== axis || !crossesSeam(edges, seam, footing, count)) continue;
    const line = edges[seam + EDGE_LINE] ?? Number.NaN;
    const from = edges[seam + EDGE_FROM] ?? Number.NaN;
    const to = edges[seam + EDGE_TO] ?? Number.NaN;
    let acrossMin = Number.POSITIVE_INFINITY;
    let acrossMax = Number.NEGATIVE_INFINITY;
    for (let r = 0; r < count; r++) {
      const at = r * RECT_FLOATS;
      const alongMin = (alongX ? footing[at] : footing[at + 1]) ?? Number.NaN;
      const alongMax = (alongX ? footing[at + 2] : footing[at + 3]) ?? Number.NaN;
      if (!(Math.max(alongMin, from) < Math.min(alongMax, to))) continue;
      acrossMin = Math.min(acrossMin, (alongX ? footing[at + 1] : footing[at]) ?? Number.NaN);
      acrossMax = Math.max(acrossMax, (alongX ? footing[at + 3] : footing[at + 2]) ?? Number.NaN);
    }
    moves.push(
      -Math.ceil((acrossMax - line) / STUD_LDU) * STUD_LDU,
      Math.ceil((line - acrossMin) / STUD_LDU) * STUD_LDU,
    );
  }
  return moves;
}

function footingMoves(ctx: PlanRegionContext, axis: number, body: MovingBody): NearestMoves {
  const edges = ctx.seams.edges;
  const footing = body.footing ?? new Float64Array(0);
  return nearestMoves(ctx, axis, body, footingClearances(edges, axis, footing), (move) =>
    footingClearedByMove(edges, axis, footing, move),
  );
}

const knownMoves = new WeakMap<
  Float64Array,
  WeakMap<ReadonlyArray<TrackOutline>, Map<number, AxisMoves>>
>();

function bodyMoves(ctx: PlanRegionContext, axis: number, body: MovingBody): AxisMoves {
  if (body.keepsConnections !== null || body.runs) return axisMoves(ctx, axis, body);
  const edges = ctx.seams.edges;
  const bySeams = knownMoves.get(edges) ?? new WeakMap();
  knownMoves.set(edges, bySeams);
  const byAxis = bySeams.get(body.outlines) ?? new Map<number, AxisMoves>();
  bySeams.set(body.outlines, byAxis);
  const known = byAxis.get(axis);
  if (known) return known;
  const moves = axisMoves(ctx, axis, body);
  byAxis.set(axis, moves);
  return moves;
}

const studsText = (studs: number): string => `${studs} ${studs === 1 ? "stud" : "studs"}`;

interface SeamMove {
  readonly studs: number;
  readonly table: string;
}

function noMoveText(lines: number, offTables: boolean, disconnects: boolean): string {
  if (disconnects && offTables) {
    return "no move of the model alone keeps its connections and track on the tables";
  }
  if (disconnects) return "no move of the model alone keeps its connections";
  if (offTables) return "no move keeps track on the tables";
  return lines > 1
    ? "no single move lands joints on every seam"
    : "no move lands a joint on the seam";
}

function movesText(
  [nearest, other]: ReadonlyArray<SeamMove>,
  { lines, offTables, disconnects }: AxisMoves,
): string {
  if (nearest === undefined) return noMoveText(lines, offTables, disconnects);
  const first = `move ${studsText(nearest.studs)} toward "${nearest.table}"`;
  if (other === undefined) return first;
  const studs = nearest.studs === 1 ? studsText(other.studs) : `${other.studs}`;
  return `${first} or ${studs} toward "${other.table}"`;
}

function apartText({ under, apartStuds, pitchStuds }: AxisMoves): string {
  const seams = under === 2 ? "both seams: they're" : "every seam: two of them are";
  return `no single move puts joints on ${seams} ${apartStuds} studs apart, and its joints are every ${pitchStuds}`;
}

function modelNoMoveText({ offTables, disconnects }: NearestMoves): string {
  if (disconnects && offTables) {
    return "no move of the model alone keeps its connections and keeps it on the tables";
  }
  if (disconnects) return "no move of the model alone keeps its connections";
  if (offTables) return "no move keeps it on the tables";
  return "no single move clears every seam";
}

function modelMoveClause(
  ctx: PlanRegionContext,
  seam: number,
  body: MovingBody,
  sides: SeamSides,
): string {
  const moves = footingMoves(ctx, ctx.seams.edges[seam + EDGE_AXIS] ?? ALONG_X, body);
  const [nearest, other] = [
    { studs: -moves.towardLow / STUD_LDU, table: sides.low },
    { studs: moves.towardHigh / STUD_LDU, table: sides.high },
  ]
    .filter((move) => Number.isFinite(move.studs))
    .toSorted((a, b) => a.studs - b.studs);
  if (nearest === undefined) return modelNoMoveText(moves);
  const first = `move it ${studsText(nearest.studs)} toward "${nearest.table}"`;
  if (other === undefined) return first;
  const studs = nearest.studs === 1 ? studsText(other.studs) : `${other.studs}`;
  return `${first} or ${studs} toward "${other.table}"`;
}

function seamMoveClause(
  ctx: PlanRegionContext,
  seam: number,
  body: MovingBody,
  sides: SeamSides,
): string {
  const edges = ctx.seams.edges;
  const moves = bodyMoves(ctx, edges[seam + EDGE_AXIS] ?? ALONG_X, body);
  if (moves.square === 0) {
    return "no move puts a joint on the seam: none of its ends faces straight across it";
  }
  if ((edges[seam + EDGE_LINE] ?? Number.NaN) % STUD_LDU !== 0) {
    return "no move of whole studs puts a joint on the seam: the seam is off the stud grid";
  }
  if (moves.onGrid === 0) {
    return "no move of whole studs puts a joint on the seam: its ends across it are off the stud grid";
  }
  if (moves.apartStuds > 0) return apartText(moves);
  return movesText(
    [
      { studs: -moves.towardLow / STUD_LDU, table: sides.low },
      { studs: moves.towardHigh / STUD_LDU, table: sides.high },
    ]
      .filter((move) => Number.isFinite(move.studs))
      .toSorted((a, b) => a.studs - b.studs),
    moves,
  );
}

const sentence = (clause: string): string => `${clause.charAt(0).toUpperCase()}${clause.slice(1)}.`;

const ONE_TOP_HINT = "If these tables are one fixed top, mark them as one top under Tables.";

type SeamClause = (seam: number, sides: SeamSides) => string;

function seamIssue(
  ctx: PlanRegionContext,
  rule: "seam" | "trackSeam",
  key: PlacementKey,
  subject: string,
  crosses: (seam: number) => boolean,
  clause: SeamClause,
): PlanIssue | null {
  const { edges, pairs, sides } = ctx.seams;
  const crossed: string[] = [];
  const clauses: string[] = [];
  for (let seam = 0; seam < edges.length; seam += SEAM_FLOATS) {
    if (!crosses(seam)) continue;
    const index = edges[seam + SEAM_PAIR] ?? -1;
    const pair = pairs[index];
    const side = sides[index];
    if (pair === undefined || side === undefined || crossed.includes(pair)) continue;
    crossed.push(pair);
    clauses.push(clause(seam, side));
  }
  if (crossed.length === 0) return null;
  const moves =
    clauses.length === 1
      ? sentence(clauses[0] ?? "")
      : clauses.map((text, i) => `Between ${crossed[i] ?? ""}, ${text}.`).join(" ");
  return issue(
    rule,
    [key],
    `${subject} stands across the seam between tables ${crossed.join("; ")}; a seam must fall between placements. ${moves} ${ONE_TOP_HINT}`,
  );
}

function outlineSeamIssue(
  ctx: PlanRegionContext,
  key: PlacementKey,
  subject: string,
  outlines: ReadonlyArray<TrackOutline>,
  body: MovingBody,
): PlanIssue | null {
  const { edges } = ctx.seams;
  return seamIssue(
    ctx,
    "trackSeam",
    key,
    subject,
    (seam) => outlines.some((outline) => outlineCrossesSeam(edges, seam, outline)),
    (seam, sides) => seamMoveClause(ctx, seam, body, sides),
  );
}

function footingSeamIssue(
  ctx: PlanRegionContext,
  key: PlacementKey,
  label: string,
  body: MovingBody,
): PlanIssue | null {
  const footing = body.footing ?? new Float64Array(0);
  const count = footing.length / RECT_FLOATS;
  return seamIssue(
    ctx,
    "seam",
    key,
    label,
    (seam) => crossesSeam(ctx.seams.edges, seam, footing, count),
    (seam, sides) => modelMoveClause(ctx, seam, body, sides),
  );
}

function outlineOffTableIssue(
  ctx: PlanRegionContext,
  key: PlacementKey,
  subject: string,
  outlines: ReadonlyArray<TrackOutline>,
): PlanIssue | null {
  const { coverage, region } = ctx;
  if (!anyOutlineOffTable(coverage, outlines, listScratch)) return null;
  const entirelyOffTables = !coverage.surfaces.some((table) =>
    outlines.some((outline) =>
      outline.meetsOpenRect(Float64Array.of(table.minX, table.minZ, table.maxX, table.maxZ), 0),
    ),
  );
  const limit = `${region.maxOverhangMm} mm`;
  const reach = `${subject} overhangs the tables: part of its outline is more than ${limit} past the edge of every table.`;
  return issue(
    "trackOffTable",
    [key],
    entirelyOffTables ? `${reach} It is entirely off the tables.` : reach,
    { ...ON_TABLE, entirelyOffTables },
  );
}

const carriedTrackSubject = (label: string): string => `Track carried by ${label}`;

function boxRect(box: Float64Array, offset: number): LduRect {
  return {
    minX: box[offset + BOX_MIN_X] ?? Number.NaN,
    minZ: box[offset + BOX_MIN_Z] ?? Number.NaN,
    maxX: box[offset + BOX_MAX_X] ?? Number.NaN,
    maxZ: box[offset + BOX_MAX_Z] ?? Number.NaN,
  };
}

function footingRects(
  shape: PlanShape | null,
  anchor: { readonly x: number; readonly z: number },
): LduRect[] {
  const footing = shape?.footing;
  const rects: LduRect[] = [];
  if (!footing) return rects;
  for (let at = 0; at < footing.length; at += RECT_FLOATS) {
    rects.push({
      minX: (footing[at] ?? Number.NaN) + anchor.x,
      minZ: (footing[at + 1] ?? Number.NaN) + anchor.z,
      maxX: (footing[at + 2] ?? Number.NaN) + anchor.x,
      maxZ: (footing[at + 3] ?? Number.NaN) + anchor.z,
    });
  }
  return rects;
}

const NO_OUTLINES: ReadonlyArray<TrackOutline> = [];

function standingFloats(standing: Standing | null): Float64Array | null {
  if (standing === null) return null;
  return Float64Array.from(standing.rects.flatMap((r) => [r.minX, r.minZ, r.maxX, r.maxZ]));
}

function standingOf(
  placement: PlanPlacement,
  shape: PlanShape | null,
  anchor: { readonly x: number; readonly z: number },
): Standing | null {
  const footing = footingRects(shape, anchor);
  if (footing.length > 0) return { rects: footing, measure: "footing" };
  const carried = placement.carried ?? null;
  if (carried === null) return { rects: [placement.box], measure: "footprint box" };
  return carried.bodyBox === null
    ? null
    : { rects: [boxRect(carried.bodyBox, 0)], measure: "footprint box" };
}

const overlapArea = (a: LduRect, b: LduRect): number =>
  Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)) *
  Math.max(0, Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ));

function standingTable(tables: ReadonlyArray<TableTop>, box: LduRect): IssueGroup | null {
  let best: TableTop | null = null;
  let bestArea = 0;
  for (const table of tables) {
    const area = overlapArea(table.surface, box);
    if (area > bestArea) {
      best = table;
      bestArea = area;
    }
  }
  return best === null ? null : { id: best.id, label: best.name, order: best.number };
}

function reachSource(region: PlanRegion): string {
  return region.footprint.aisles.some((aisle) => aisle.side === "crew")
    ? "every crew aisle"
    : "every table edge you can stand at";
}

export function laidTrackSeamIssue(
  ctx: PlanRegionContext,
  placement: PlanPlacement,
  outline: TrackOutline,
): PlanIssue | null {
  return outlineSeamIssue(ctx, placement.key, placement.label, [outline], {
    outlines: placement.run ?? [outline],
    footing: null,
    keepsConnections: null,
  });
}

function unheldReason(placement: PlanPlacement): string | null {
  const bare = "sits on a stud, and it doesn't stand on the bare table.";
  if (placement.unsupported) return `isn't held: none of its anti-studs ${bare}`;
  if (placement.heldByUnheld) return "isn't held: what holds it doesn't reach the table.";
  if (placement.carriedTrackUnsupported)
    return `carries track that isn't held: none of that track's anti-studs ${bare}`;
  return null;
}

export function placementIssues(
  ctx: PlanRegionContext,
  placement: PlanPlacement,
  out: PlanIssue[],
): void {
  const { region, room, coverage } = ctx;
  if (!rectsOverlap(room, placement.box)) return;
  const { key, label } = placement;
  const outline = placement.outline ?? null;
  const carried = placement.carried ?? null;
  const unheld = unheldReason(placement);
  if (unheld) out.push(issue("unsupported", [key], `${label} ${unheld}`));
  if (placement.lowClearance) {
    const { train, needPlates, hasPlates } = placement.lowClearance;
    const plates = `needs ${needPlates} plates, has ${hasPlates}`;
    out.push(issue("clearance", [key], `${label} is too low: ${train} ${plates}`));
  }
  if (placement.trainBlock) out.push(trainBlockIssue(key, label, placement.trainBlock));
  const shape = placement.shape ?? null;
  const anchor = placement.anchor ?? NO_ANCHOR;
  const scratch = listScratch;
  const { box: b } = placement;
  const box = Float64Array.of(b.minX, 0, b.minZ, b.maxX, 0, b.maxZ);
  const anchorX = Float64Array.of(anchor.x);
  const anchorZ = Float64Array.of(anchor.z);
  const rects = placeOccupancy(shape, box, 0, anchorX, anchorZ, 0, scratch);
  if (crossesWalls(ctx, box, 0, outline, rects, scratch)) {
    out.push(issue("crossesRegion", [key], `${label} crosses the edge of plan "${region.name}".`));
  }
  blockingObstacles(region).forEach((obstacle, i) => {
    if (meetsObstacle(ctx, i * RECT_STRIDE, outline, rects, scratch)) {
      out.push(issue("fit", [key], `${label} stands over obstacle "${obstacle.name}".`));
    }
  });
  let measured = false;
  if (coverage.surfaces.length === 0) {
    out.push(issue("fit", [key], `${label} is in a plan with no tables.`));
  } else if (!isFiniteRect(placement.box) || !coverage.surfacesFinite) {
    out.push(issue("fit", [key], `${label} has no finite footprint to measure.`));
  } else {
    measured = true;
    if (outline !== null) {
      const offTable = outlineOffTableIssue(ctx, key, label, [outline]);
      if (offTable) out.push(offTable);
    } else {
      const standing = standingOf(placement, shape, anchor);
      const bodyLabel = carried === null ? label : `${label}, apart from the track it carries,`;
      const body =
        standing === null
          ? null
          : offTableIssue(key, bodyLabel, standing, coverage, region.maxOverhangMm);
      if (body) out.push(body);
      const track =
        carried === null
          ? null
          : outlineOffTableIssue(ctx, key, carriedTrackSubject(label), carried.outlines);
      if (track) out.push(track);
    }
  }
  if (outline !== null) {
    const crossing = laidTrackSeamIssue(ctx, placement, outline);
    if (crossing) out.push(crossing);
  } else {
    const keepsConnections = placement.keepsConnections ?? null;
    if (shape !== null && ctx.seams.edges.length > 0) {
      const footing = placedRects(shape.footing, anchorX, anchorZ, 0, new Float64Array(0));
      const crossing = footingSeamIssue(ctx, key, label, {
        outlines: NO_OUTLINES,
        footing,
        keepsConnections,
        runs: carried?.runs ?? null,
      });
      if (crossing) out.push(crossing);
    }
    if (carried !== null) {
      const crossing = outlineSeamIssue(ctx, key, carriedTrackSubject(label), carried.outlines, {
        outlines: carried.outlines,
        footing: standingFloats(standingOf(placement, shape, anchor)),
        keepsConnections,
        runs: carried.runs ?? null,
      });
      if (crossing) out.push(crossing);
    }
  }
  const reach = ctx.reach;
  if (measured && reach !== null) {
    if (rowReachFails(ctx, reach, outline, rects, scratch)) {
      const why = outOfReachText(region, obstaclesInTheWay(ctx, outline, rects, scratch));
      const outOfReach = issue("reach", [key], `${label} is out of reach: ${why}.`);
      const table = standingTable(ctx.tables, placement.box);
      out.push(table === null ? outOfReach : { ...outOfReach, group: table });
    }
  }
  const facts = placement.facts;
  if (facts?.overlapWith != null) {
    out.push(issue("overlap", [key], `${label} overlaps ${facts.overlapWith}.`));
  }
  const mismatched = facts?.roadMismatchedCells ?? 0;
  if (mismatched > 0) {
    out.push(
      issue(
        "roadJoin",
        [key],
        `${label}'s road doesn't continue into its neighbour on ${cellsText(mismatched)}: the lanes or curbs differ.`,
      ),
    );
  }
  realElementsIssues(placement, out);
}

function trainBlockIssue(key: PlacementKey, label: string, block: TrainBlock): PlanIssue {
  if (!block.proved) {
    return {
      ...issue(
        "trainClearance",
        [key],
        `${label} couldn't be proved clear of where ${block.train} runs: a part only touches the space the train sweeps.`,
      ),
      severity: "warning",
    };
  }
  const where = block.piece === null ? "" : ` on ${block.piece}`;
  return issue(
    "trainClearance",
    [key],
    `${label} is in the way of ${block.train}: the train sweeps into it as it runs past${where}.`,
  );
}

export type TrainClearanceGap =
  | { readonly kind: "unchecked"; readonly reason: string }
  | { readonly kind: "checking" };

export function sameTrainClearanceGap(
  a: TrainClearanceGap | null,
  b: TrainClearanceGap | null,
): boolean {
  if (a === null || b === null) return a === b;
  switch (a.kind) {
    case "unchecked":
      return b.kind === "unchecked" && a.reason === b.reason;
    case "checking":
      return b.kind === "checking";
    default: {
      const unhandled: never = a;
      throw new Error(`unhandled train clearance gap ${String(unhandled)}`);
    }
  }
}

function trainClearanceGapText(gap: TrainClearanceGap): string {
  switch (gap.kind) {
    case "unchecked":
      return `Trains weren't checked against the models: ${gap.reason}`;
    case "checking":
      return "Checking the trains against the models…";
    default: {
      const unhandled: never = gap;
      throw new Error(`unhandled train clearance gap ${String(unhandled)}`);
    }
  }
}

export function trainClearanceGapIssue(gap: TrainClearanceGap): PlanIssue {
  return { ...issue("trainClearance", [], trainClearanceGapText(gap)), severity: "warning" };
}

export function bomMappingIssueCount(rebrickable: number, brickLink: number): number {
  return (rebrickable > 0 ? 1 : 0) + (brickLink > 0 ? 1 : 0);
}

export function bomMappingIssues(rebrickable: number, brickLink: number, out: PlanIssue[]): void {
  [rebrickable, brickLink].forEach((parts, i) => {
    if (parts <= 0) return;
    const one = parts === 1;
    out.push({
      ...issue(
        "bomMapping",
        [],
        `${parts} ${one ? "part" : "parts"} in this plan ${one ? "has" : "have"} no ${BOM_CATALOGS[i] ?? ""} part or colour id; the parts list names them.`,
      ),
      severity: "warning",
    });
  });
}

export function checkPlan(
  region: PlanRegion,
  placements: ReadonlyArray<PlanPlacement>,
  trainGap: TrainClearanceGap | null = null,
  kernel: CoverageKernel = NO_COVERAGE_KERNEL,
): PlanCheck {
  const ctx = regionContext(region, kernel);
  const issues = [...ctx.footprintIssues];
  if (trainGap !== null) issues.push(trainClearanceGapIssue(trainGap));
  const inside: PlanPlacement[] = [];
  let rebrickable = 0;
  let brickLink = 0;
  for (const placement of placements) {
    if (!placementInRegion(region, placement.box)) continue;
    inside.push(placement);
    rebrickable += placement.facts?.unmappedRebrickable ?? 0;
    brickLink += placement.facts?.unmappedBrickLink ?? 0;
  }
  bomMappingIssues(rebrickable, brickLink, issues);
  for (const placement of inside) placementIssues(ctx, placement, issues);
  const seams = new Int32Array(SEAM_TALLY_INTS);
  for (const placement of inside) {
    tallySeamMeetings(ctx.seams.edges, placement.meetings ?? NO_MEETINGS, 1, seams);
  }
  return {
    regionId: region.id,
    room: ctx.room,
    tables: ctx.tables,
    obstacles: ctx.obstacles,
    inside: inside.map((placement) => placement.key),
    issues,
    seams: { joined: seams[SEAMS_JOINED] ?? 0, butted: seams[SEAMS_BUTTED] ?? 0 },
  };
}

export function uncheckedPlan(
  region: PlanRegion,
  placements: ReadonlyArray<PlanPlacement>,
  reason: string,
): PlanCheck {
  const inside = placements
    .filter((placement) => placementInRegion(region, placement.box))
    .map((placement) => placement.key);
  return {
    regionId: region.id,
    room: roomRect(region),
    tables: tableTops(region),
    obstacles: region.footprint.obstacles.map((o) => mmRectInWorld(region, o.rect)),
    inside,
    issues: [issue("unchecked", inside, `Plan "${region.name}" could not be checked: ${reason}`)],
    seams: NO_SEAM_TALLY,
  };
}

export function regionOf(regions: ReadonlyArray<PlanRegion>, box: LduRect): PlanRegion | null {
  return regions.find((region) => placementInRegion(region, box)) ?? null;
}
