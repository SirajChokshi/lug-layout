import { STUD_LDU, lduFromMm, type Sign } from "@brr/math";
import {
  ExactFrame,
  exactArea,
  exactCoveredWithin,
  exactGrown,
  exactNearest,
  exactOverlap,
  exactReach,
  exactUncovered,
} from "./exact-rect.ts";
import {
  blockingObstacles,
  crewAisleRects,
  publicAisleRects,
  floorRects,
  isMarker,
  mmRectInWorld,
  rectContains,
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
import { ReachScratch, reachContext, reachFails, type ReachContext } from "./plan-reach.ts";
import { notHeld, type PlanRows } from "./plan-rows.ts";
import { RECT_FLOATS, type PlanShape } from "./plan-shape.ts";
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
import { PIECES_PER_CUT, RECT_STRIDE, growTo, subtractCut } from "./rect-cut.ts";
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
  | "seam"
  | "reach"
  | "overlap"
  | "roadJoin"
  | "bomMapping"
  | "unloaded"
  | "unchecked"
  | "trackOpenEnd"
  | "trackJoin"
  | "trackUnverified"
  | "trackUnidentified"
  | "trackReversing"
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

export interface PlateClearance {
  readonly train: string;
  readonly needPlates: number;
  readonly hasPlates: number;
}

export interface PlanPlacement {
  readonly key: PlacementKey;
  readonly ref: string;
  readonly label: string;
  readonly box: LduRect;
  readonly unsupported?: boolean;
  readonly carriedTrackUnsupported?: boolean;
  readonly lowClearance?: PlateClearance;
  readonly shape?: PlanShape | null;
  readonly outline?: TrackOutline | null;
  readonly run?: ReadonlyArray<TrackOutline> | null;
  readonly carried?: CarriedTrack | null;
  readonly keepsConnections?: KeepsConnections | null;
  readonly anchor?: { readonly x: number; readonly z: number };
  readonly facts?: PlacementFacts;
  readonly meetings?: Float64Array;
}

export interface RunFrameTrack {
  readonly outlines: ReadonlyArray<TrackOutline>;
  readonly shift: LduRect;
}

export interface CarriedTrack {
  readonly outlines: ReadonlyArray<TrackOutline>;
  readonly runs: ReadonlyArray<RunFrameTrack>;
  readonly bodyBox: Float64Array | null;
}

export type KeepsConnections = (dxLdu: number, dzLdu: number) => boolean;

export type ConnectionCheck = (key: PlacementKey, dxLdu: number, dzLdu: number) => boolean;

export interface PlanItemRef {
  readonly list: "rooms" | "tables" | "obstacles" | "aisles";
  readonly id: string;
}

export interface IssueGroup {
  readonly id: string;
  readonly label: string;
  readonly order: number;
}

export interface PlanIssue {
  readonly rule: PlanRuleId;
  readonly severity: IssueSeverity;
  readonly placements: ReadonlyArray<PlacementKey>;
  readonly message: string;
  readonly item?: PlanItemRef;
  readonly group?: IssueGroup;
  readonly overhangMm: number;
  readonly nearestTableMm: number;
  readonly entirelyOffTables: boolean;
  readonly offTableMm2: number;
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

interface OffTable {
  readonly overhangMm: number;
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

function footprintIssues(region: PlanRegion): PlanIssue[] {
  const { footprint } = region;
  const floor = floorRects(region);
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

function frameFor(box: LduRect, tables: ReadonlyArray<LduRect>, extra: number): ExactFrame {
  const values = [box, ...tables].flatMap((r) => [r.minX, r.minZ, r.maxX, r.maxZ]);
  return new ExactFrame([...values, extra]);
}

function isFiniteRect(rect: LduRect): boolean {
  return [rect.minX, rect.minZ, rect.maxX, rect.maxZ].every(Number.isFinite);
}

function nearestTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

function offTableMessage(
  label: string,
  shown: ShownOffTable,
  entirelyOff: boolean,
  limitMm: number,
): string {
  const reach = `${label} overhangs the tables: it reaches ${shown.overhangTenthsUp} mm past the nearest table edge along x or z (limit ${limitMm} mm), with ${shown.offTableMm2Up} mm² of its footprint box off the table tops.`;
  if (!entirelyOff) return reach;
  return shown.nearestTenths === 0
    ? `${reach} It is entirely off the tables, touching the edge of the nearest one.`
    : `${reach} It is entirely off the tables, ${shown.nearestTenths} mm from the nearest one along x or z (the larger of the two axis gaps).`;
}

function offTableIssue(
  placement: PlanPlacement,
  surfaces: ReadonlyArray<LduRect>,
  limitMm: number,
): PlanIssue | null {
  const limitLdu = lduFromMm(limitMm);
  const frame = frameFor(placement.box, surfaces, limitLdu);
  const box = frame.rect(placement.box);
  const tables = surfaces.map((t) => frame.rect(t));
  if (exactCoveredWithin(box, tables, frame.of(limitLdu))) return null;
  const reach = exactReach(box, tables);
  const nearest = exactNearest(box, tables);
  const offArea = exactArea(exactUncovered(box, tables));
  const entirelyOffTables = !tables.some((t) => exactOverlap(t, box));
  const offTable: OffTable = {
    overhangMm: (frame.toLdu(reach) * 2) / 5,
    nearestTableMm: (frame.toLdu(nearest) * 2) / 5,
    entirelyOffTables,
    offTableMm2: frame.toMm2(offArea),
  };
  const shown: ShownOffTable = {
    overhangTenthsUp: frame.ceilTenthsOfMm(reach),
    offTableMm2Up: frame.ceilMm2(offArea),
    nearestTenths: nearestTenth(offTable.nearestTableMm),
  };
  return issue(
    "fit",
    [placement.key],
    offTableMessage(placement.label, shown, entirelyOffTables, limitMm),
    offTable,
  );
}

function fitsExactly(box: LduRect, surfaces: ReadonlyArray<LduRect>, reachLdu: number): boolean {
  const frame = frameFor(box, surfaces, reachLdu);
  return exactCoveredWithin(
    frame.rect(box),
    surfaces.map((t) => frame.rect(t)),
    frame.of(reachLdu),
  );
}

export function placementInRegion(region: PlanRegion, box: LduRect): boolean {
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

const CERTIFIED_MAGNITUDE = 2 ** 1021;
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
  readonly tables: ReadonlyArray<TableTop>;
  readonly obstacles: ReadonlyArray<LduRect>;
  readonly obstacleEdges: Float64Array;
  readonly footprintIssues: ReadonlyArray<PlanIssue>;
  readonly coverage: CoverageContext;
  readonly seams: TableSeams;
  readonly reach: ReachContext | null;
  readonly reachStanding: ReachStanding | null;
}

export class CoverageScratch {
  grown = new Float64Array(INITIAL_PIECE_FLOATS);
  pieces = new Float64Array(INITIAL_PIECE_FLOATS);
  spare = new Float64Array(INITIAL_PIECE_FLOATS);
  occupancy = new Float64Array(INITIAL_PIECE_FLOATS);
  footing = new Float64Array(INITIAL_PIECE_FLOATS);
  readonly reach = new ReachScratch();
}

function rectEdges(rects: ReadonlyArray<LduRect>): Float64Array {
  return Float64Array.from(rects.flatMap((r) => [r.minX, r.minZ, r.maxX, r.maxZ]));
}

export function coverageContext(
  surfaces: ReadonlyArray<LduRect>,
  reachLdu: number,
): CoverageContext {
  return {
    surfaceEdges: rectEdges(surfaces),
    surfaces,
    surfacesFinite: surfaces.every(isFiniteRect),
    reachLdu,
  };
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

export function regionContext(region: PlanRegion): PlanRegionContext {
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
  const coverage = coverageContext(surfaces, lduFromMm(region.maxOverhangMm));
  const measurable = coverage.surfacesFinite && surfaces.length > 0;
  const standing = crewAisles.length > 0 ? crewAisles : surfaces;
  const walls = region.footprint.rooms.length > 0 ? floorRects(region) : null;
  const open = crewAisles.length > 0 ? null : { walls, closed: publicAisleRects(region) };
  const limitLdu = lduFromMm(region.maxReachMm);
  const reachable = measurable && reachLimitValid(region);
  return {
    region,
    room,
    tables,
    obstacles,
    obstacleEdges: rectEdges(blocking),
    footprintIssues: footprintIssues(region),
    coverage,
    seams: coverage.surfacesFinite ? tableSeams(tables) : NO_SEAMS,
    reach: reachable ? reachContext(freeTableEdges(standing, blocking, open), limitLdu) : null,
    reachStanding: reachable
      ? { standing, open, obstacles: obstaclesCuttingStanding(standing, open, blockers), limitLdu }
      : null,
  };
}

const INWARD = -1;
const OUTWARD = 1;

function certifiedEdge(
  edges: Float64Array,
  grown: Float64Array,
  at: number,
  coverage: CoverageContext,
  direction: number,
): boolean {
  const t = edges[at] ?? Number.NaN;
  const q = direction * coverage.reachLdu;
  const s = t + q;
  if (!(Math.abs(t) <= CERTIFIED_MAGNITUDE) || !(Math.abs(q) <= CERTIFIED_MAGNITUDE)) return false;
  if (!Number.isFinite(s)) return false;
  const bb = s - t;
  if (t - (s - bb) + (q - bb) !== 0) return false;
  grown[at] = s;
  return true;
}

function certifyGrownEdges(coverage: CoverageContext, scratch: CoverageScratch): boolean {
  const edges = coverage.surfaceEdges;
  scratch.grown = growTo(scratch.grown, edges.length);
  const grown = scratch.grown;
  for (let i = 0; i < edges.length; i += RECT_STRIDE) {
    if (
      !certifiedEdge(edges, grown, i, coverage, INWARD) ||
      !certifiedEdge(edges, grown, i + 1, coverage, INWARD) ||
      !certifiedEdge(edges, grown, i + 2, coverage, OUTWARD) ||
      !certifiedEdge(edges, grown, i + 3, coverage, OUTWARD)
    ) {
      return false;
    }
  }
  return true;
}

export function uncoveredPieces(
  coverage: CoverageContext,
  box: Float64Array,
  offset: number,
  scratch: CoverageScratch,
): number {
  if (!certifyGrownEdges(coverage, scratch)) return UNDECIDED;
  const grown = scratch.grown;
  const cuts = coverage.surfaceEdges.length;
  let current = growTo(scratch.pieces, RECT_STRIDE);
  let next = scratch.spare;
  current[0] = box[offset + BOX_MIN_X] ?? Number.NaN;
  current[1] = box[offset + BOX_MIN_Z] ?? Number.NaN;
  current[2] = box[offset + BOX_MAX_X] ?? Number.NaN;
  current[3] = box[offset + BOX_MAX_Z] ?? Number.NaN;
  let count = 1;
  for (let i = 0; i < cuts && count > 0; i += RECT_STRIDE) {
    next = growTo(next, count * PIECES_PER_CUT * RECT_STRIDE);
    count = subtractCut(current, count, next, grown, i);
    const swap = current;
    current = next;
    next = swap;
  }
  scratch.pieces = current;
  scratch.spare = next;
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

function measuredFitIssueCount(
  coverage: CoverageContext,
  box: Float64Array,
  offset: number,
  scratch: CoverageScratch,
): number {
  const pieces = uncoveredPieces(coverage, box, offset, scratch);
  if (pieces !== UNDECIDED) return pieces === 0 ? 0 : 1;
  const minX = box[offset + BOX_MIN_X] ?? Number.NaN;
  const minZ = box[offset + BOX_MIN_Z] ?? Number.NaN;
  const maxX = box[offset + BOX_MAX_X] ?? Number.NaN;
  const maxZ = box[offset + BOX_MAX_Z] ?? Number.NaN;
  return fitsExactly({ minX, minZ, maxX, maxZ }, coverage.surfaces, coverage.reachLdu) ? 0 : 1;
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

function boxRect(
  box: Float64Array,
  offset: number,
  into: Float64Array<ArrayBuffer>,
): Float64Array<ArrayBuffer> {
  const out = growTo(into, RECT_FLOATS);
  out[0] = box[offset + BOX_MIN_X] ?? Number.NaN;
  out[1] = box[offset + BOX_MIN_Z] ?? Number.NaN;
  out[2] = box[offset + BOX_MAX_X] ?? Number.NaN;
  out[3] = box[offset + BOX_MAX_Z] ?? Number.NaN;
  return out;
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

function clipTabs(coverage: CoverageContext, outline: TrackOutline): void {
  tabClip[TAB_MIN_X] = Number.NEGATIVE_INFINITY;
  tabClip[TAB_MIN_Z] = Number.NEGATIVE_INFINITY;
  tabClip[TAB_MAX_X] = Number.POSITIVE_INFINITY;
  tabClip[TAB_MAX_Z] = Number.POSITIVE_INFINITY;
  const tables = coverage.surfaceEdges;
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

function outlineUncoveredPieces(
  coverage: CoverageContext,
  outline: TrackOutline,
  scratch: CoverageScratch,
): number {
  outlineBox[BOX_MIN_X] = outline.minX;
  outlineBox[BOX_MIN_Z] = outline.minZ;
  outlineBox[BOX_MAX_X] = outline.maxX;
  outlineBox[BOX_MAX_Z] = outline.maxZ;
  return uncoveredPieces(coverage, outlineBox, 0, scratch);
}

function outlineOffTable(
  coverage: CoverageContext,
  outline: TrackOutline,
  scratch: CoverageScratch,
): boolean {
  const pieces = outlineUncoveredPieces(coverage, outline, scratch);
  if (pieces === 0) return false;
  clipTabs(coverage, outline);
  return clippedPiecesMet(coverage, outline, pieces, scratch);
}

function clippedPiecesMet(
  coverage: CoverageContext,
  outline: TrackOutline,
  pieces: number,
  scratch: CoverageScratch,
): boolean {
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

function spansSides(
  outline: TrackOutline,
  alongX: boolean,
  seamFrom: number,
  seamTo: number,
  below: number,
  above: number,
): boolean {
  const from = Math.max(seamFrom, alongX ? outline.minX : outline.minZ);
  const to = Math.min(seamTo, alongX ? outline.maxX : outline.maxZ);
  const acrossMin = alongX ? outline.minZ : outline.minX;
  const acrossMax = alongX ? outline.maxZ : outline.maxX;
  return from < to && acrossMin < below && above < acrossMax;
}

function meetsSides(
  outline: TrackOutline,
  alongX: boolean,
  seamFrom: number,
  seamTo: number,
  below: number,
  above: number,
): boolean {
  if (!spansSides(outline, alongX, seamFrom, seamTo, below, above)) return false;
  const from = Math.max(seamFrom, alongX ? outline.minX : outline.minZ);
  const to = Math.min(seamTo, alongX ? outline.maxX : outline.maxZ);
  const acrossMin = alongX ? outline.minZ : outline.minX;
  const acrossMax = alongX ? outline.maxZ : outline.maxX;
  const near = alongX ? 1 : 0;
  const far = 1 - near;
  seamSides[far] = from;
  seamSides[near] = acrossMin;
  seamSides[far + 2] = to;
  seamSides[near + 2] = below;
  seamSides[RECT_STRIDE + far] = from;
  seamSides[RECT_STRIDE + near] = above;
  seamSides[RECT_STRIDE + far + 2] = to;
  seamSides[RECT_STRIDE + near + 2] = acrossMax;
  return outline.meetsOpenRect(seamSides, 0) && outline.meetsOpenRect(seamSides, RECT_STRIDE);
}

function outlineCrossesSeam(seams: Float64Array, seam: number, outline: TrackOutline): boolean {
  const alongX = seams[seam + EDGE_AXIS] === ALONG_X;
  const line = seams[seam + EDGE_LINE] ?? Number.NaN;
  const from = seams[seam + EDGE_FROM] ?? Number.NaN;
  const to = seams[seam + EDGE_TO] ?? Number.NaN;
  if (!spansSides(outline, alongX, from, to, line, line)) return false;
  if (outline.jointOnSeam(seams, seam)) return false;
  return meetsSides(outline, alongX, from, to, line, line);
}

const RUN_CLEAR = 0;
const RUN_ACROSS = 1;
const RUN_UNDECIDED = 2;
const NO_RUNS: ReadonlyArray<RunFrameTrack> = [];

function runOutlineSeamVerdict(
  seams: Float64Array,
  seam: number,
  outline: TrackOutline,
  shift: LduRect,
): number {
  const alongX = seams[seam + EDGE_AXIS] === ALONG_X;
  const line = seams[seam + EDGE_LINE] ?? Number.NaN;
  const from = seams[seam + EDGE_FROM] ?? Number.NaN;
  const to = seams[seam + EDGE_TO] ?? Number.NaN;
  const alongLow = alongX ? shift.minX : shift.minZ;
  const alongHigh = alongX ? shift.maxX : shift.maxZ;
  const acrossLow = alongX ? shift.minZ : shift.minX;
  const acrossHigh = alongX ? shift.maxZ : shift.maxX;
  const reachFrom = from - alongHigh;
  const reachTo = to - alongLow;
  if (!meetsSides(outline, alongX, reachFrom, reachTo, line - acrossLow, line - acrossHigh)) {
    return RUN_CLEAR;
  }
  if (outline.endFacingWithin(alongX, line - acrossHigh, line - acrossLow, reachFrom, reachTo)) {
    return RUN_UNDECIDED;
  }
  const certain = meetsSides(
    outline,
    alongX,
    from - alongLow,
    to - alongHigh,
    line - acrossHigh,
    line - acrossLow,
  );
  return certain ? RUN_ACROSS : RUN_UNDECIDED;
}

function runsSeamVerdict(
  seams: Float64Array,
  seam: number,
  runs: ReadonlyArray<RunFrameTrack>,
): number {
  let verdict = RUN_CLEAR;
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r];
    if (run === undefined) continue;
    for (let k = 0; k < run.outlines.length; k++) {
      const outline = run.outlines[k];
      if (outline === undefined) continue;
      const found = runOutlineSeamVerdict(seams, seam, outline, run.shift);
      if (found === RUN_ACROSS) return RUN_ACROSS;
      if (found === RUN_UNDECIDED) verdict = RUN_UNDECIDED;
    }
  }
  return verdict;
}

const shiftedPiece = new Float64Array(RECT_STRIDE);

function shiftedPieceMet(
  rects: Float64Array,
  pieces: number,
  outline: TrackOutline,
  shift: LduRect,
): boolean {
  for (let p = 0; p < pieces; p++) {
    const at = p * RECT_STRIDE;
    shiftedPiece[0] = (rects[at] ?? Number.NaN) - shift.maxX;
    shiftedPiece[1] = (rects[at + 1] ?? Number.NaN) - shift.maxZ;
    shiftedPiece[2] = (rects[at + 2] ?? Number.NaN) - shift.minX;
    shiftedPiece[3] = (rects[at + 3] ?? Number.NaN) - shift.minZ;
    if (outline.meetsOpenRect(shiftedPiece, 0)) return true;
  }
  return false;
}

function excuseRunTabs(
  outline: TrackOutline,
  alongX: boolean,
  line: number,
  low: number,
  high: number,
  from: number,
  to: number,
  outward: Sign,
): void {
  if (!outline.endFacingWithin(alongX, line - high, line - low, from, to, outward)) return;
  const slot = alongX ? (outward > 0 ? TAB_MAX_Z : TAB_MIN_Z) : outward > 0 ? TAB_MAX_X : TAB_MIN_X;
  const bound = tabClip[slot] ?? Number.NaN;
  tabClip[slot] = outward > 0 ? Math.min(bound, line - high) : Math.max(bound, line - low);
}

function clipRunTabs(coverage: CoverageContext, outline: TrackOutline, shift: LduRect): void {
  tabClip[TAB_MIN_X] = Number.NEGATIVE_INFINITY;
  tabClip[TAB_MIN_Z] = Number.NEGATIVE_INFINITY;
  tabClip[TAB_MAX_X] = Number.POSITIVE_INFINITY;
  tabClip[TAB_MAX_Z] = Number.POSITIVE_INFINITY;
  const tables = coverage.surfaceEdges;
  for (let t = 0; t < tables.length; t += RECT_STRIDE) {
    const minX = tables[t] ?? Number.NaN;
    const minZ = tables[t + 1] ?? Number.NaN;
    const maxX = tables[t + 2] ?? Number.NaN;
    const maxZ = tables[t + 3] ?? Number.NaN;
    const alongXFrom = minX - shift.maxX;
    const alongXTo = maxX - shift.minX;
    const alongZFrom = minZ - shift.maxZ;
    const alongZTo = maxZ - shift.minZ;
    excuseRunTabs(outline, true, minZ, shift.minZ, shift.maxZ, alongXFrom, alongXTo, -1);
    excuseRunTabs(outline, true, maxZ, shift.minZ, shift.maxZ, alongXFrom, alongXTo, 1);
    excuseRunTabs(outline, false, minX, shift.minX, shift.maxX, alongZFrom, alongZTo, -1);
    excuseRunTabs(outline, false, maxX, shift.minX, shift.maxX, alongZFrom, alongZTo, 1);
  }
}

function tablesShiftedBack(coverage: CoverageContext, shift: LduRect): CoverageContext {
  return coverageContext(
    coverage.surfaces.map((table) => ({
      ...table,
      minX: table.minX - shift.maxX,
      minZ: table.minZ - shift.maxZ,
      maxX: table.maxX - shift.minX,
      maxZ: table.maxZ - shift.minZ,
    })),
    coverage.reachLdu,
  );
}

function runOutlineOffTableVerdict(
  coverage: CoverageContext,
  outline: TrackOutline,
  shift: LduRect,
  scratch: CoverageScratch,
): number {
  outlineBox[BOX_MIN_X] = outline.minX + shift.minX;
  outlineBox[BOX_MIN_Z] = outline.minZ + shift.minZ;
  outlineBox[BOX_MAX_X] = outline.maxX + shift.maxX;
  outlineBox[BOX_MAX_Z] = outline.maxZ + shift.maxZ;
  const pieces = uncoveredPieces(coverage, outlineBox, 0, scratch);
  if (pieces === 0) return RUN_CLEAR;
  if (pieces !== UNDECIDED && !shiftedPieceMet(scratch.pieces, pieces, outline, shift)) {
    return RUN_CLEAR;
  }
  return runOutlineCertainlyOff(coverage, outline, shift, scratch) ? RUN_ACROSS : RUN_UNDECIDED;
}

function runOutlineCertainlyOff(
  coverage: CoverageContext,
  outline: TrackOutline,
  shift: LduRect,
  scratch: CoverageScratch,
): boolean {
  const everyTranslation = tablesShiftedBack(coverage, shift);
  const pieces = outlineUncoveredPieces(everyTranslation, outline, scratch);
  if (pieces === 0) return false;
  clipRunTabs(coverage, outline, shift);
  return clippedPiecesMet(everyTranslation, outline, pieces, scratch);
}

function runsOffTableVerdict(
  coverage: CoverageContext,
  runs: ReadonlyArray<RunFrameTrack>,
  scratch: CoverageScratch,
): number {
  let verdict = RUN_CLEAR;
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r];
    if (run === undefined) continue;
    for (let k = 0; k < run.outlines.length; k++) {
      const outline = run.outlines[k];
      if (outline === undefined) continue;
      const found = runOutlineOffTableVerdict(coverage, outline, run.shift, scratch);
      if (found === RUN_ACROSS) return RUN_ACROSS;
      if (found === RUN_UNDECIDED) verdict = RUN_UNDECIDED;
    }
  }
  return verdict;
}

function carriedOffTableVerdict(
  coverage: CoverageContext,
  carried: CarriedTrack,
  scratch: CoverageScratch,
): number {
  if (anyOutlineOffTable(coverage, carried.outlines, scratch)) return RUN_ACROSS;
  return runsOffTableVerdict(coverage, carried.runs, scratch);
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
  rects: Float64Array,
  count: number,
  scratch: CoverageScratch,
): boolean {
  const { coverage } = ctx;
  return reachFails(reach, coverage.surfaceEdges, coverage.surfaces, rects, count, scratch.reach);
}

function obstaclesInTheWay(
  ctx: PlanRegionContext,
  rects: Float64Array,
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
      rects,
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

export function placementIssueCount(
  ctx: PlanRegionContext,
  rows: PlanRows,
  row: number,
  scratch: CoverageScratch,
): number {
  const box = rows.box;
  const offset = row * BOX_STRIDE;
  if (!placementInside(ctx, box, offset)) return 0;
  const room = ctx.room;
  const minX = box[offset + BOX_MIN_X] ?? Number.NaN;
  const minZ = box[offset + BOX_MIN_Z] ?? Number.NaN;
  const maxX = box[offset + BOX_MAX_X] ?? Number.NaN;
  const maxZ = box[offset + BOX_MAX_Z] ?? Number.NaN;
  let count = notHeld(rows.unsupported[row] ?? 0) ? 1 : 0;
  if ((rows.clearanceNeed[row] ?? 0) > 0) count++;
  if (!(minX >= room.minX && maxX <= room.maxX && minZ >= room.minZ && maxZ <= room.maxZ)) count++;
  const obstacles = ctx.obstacleEdges;
  for (let i = 0; i < obstacles.length; i += RECT_STRIDE) {
    const oMinX = obstacles[i] ?? Number.NaN;
    const oMinZ = obstacles[i + 1] ?? Number.NaN;
    const oMaxX = obstacles[i + 2] ?? Number.NaN;
    const oMaxZ = obstacles[i + 3] ?? Number.NaN;
    if (oMinX < maxX && minX < oMaxX && oMinZ < maxZ && minZ < oMaxZ) count++;
  }
  const arm = fitArm(ctx.coverage, box, offset);
  const outline = rows.outline[row] ?? null;
  const carried = rows.carried[row] ?? null;
  if (arm !== FIT_MEASURED) count++;
  else if (outline !== null) {
    if (trackOffTables(ctx, box, offset, outline, scratch)) count++;
  } else if (carried === null) {
    count += measuredFitIssueCount(ctx.coverage, box, offset, scratch);
  } else {
    if (carried.bodyBox !== null) {
      count += measuredFitIssueCount(ctx.coverage, carried.bodyBox, 0, scratch);
    }
    if (carriedOffTableVerdict(ctx.coverage, carried, scratch) !== RUN_CLEAR) count++;
  }
  const shape = rows.shapeOf(row);
  const seamed = ctx.seams.edges.length > 0;
  if (outline !== null) {
    if (seamed && outlineCrossesAnySeam(ctx.seams, outline)) count++;
  } else {
    if (shape !== null && seamed) {
      scratch.footing = placedRects(shape.footing, rows.labelA, rows.labelB, row, scratch.footing);
      if (crossesAnySeam(ctx.seams, scratch.footing, shape.footing.length / RECT_FLOATS)) count++;
    }
    if (carried !== null && seamed) count += carriedSeamIssueCount(ctx, carried);
  }
  const reach = ctx.reach;
  if (arm === FIT_MEASURED && reach !== null) {
    scratch.occupancy =
      shape === null
        ? boxRect(box, offset, scratch.occupancy)
        : placedRects(shape.occupancy, rows.labelA, rows.labelB, row, scratch.occupancy);
    const rects = shape === null ? 1 : shape.occupancy.length / RECT_FLOATS;
    if (rowReachFails(ctx, reach, scratch.occupancy, rects, scratch)) count++;
  }
  const facts = rows.facts;
  const at = row * FACT_STRIDE;
  if ((facts[at + FACT_OVERLAP_SEGMENT] ?? -1) >= 0) count++;
  if ((facts[at + FACT_ROAD_MISMATCHED] ?? 0) > 0) count++;
  return count;
}

const listScratch = new CoverageScratch();

function cellsText(count: number): string {
  return `${count} edge ${count === 1 ? "cell" : "cells"}`;
}

function seamPairs(ctx: PlanRegionContext, rects: Float64Array, count: number): string[] {
  const pairs: string[] = [];
  const edges = ctx.seams.edges;
  for (let seam = 0; seam < edges.length; seam += SEAM_FLOATS) {
    if (!crossesSeam(edges, seam, rects, count)) continue;
    const pair = ctx.seams.pairs[edges[seam + SEAM_PAIR] ?? -1];
    if (pair !== undefined && !pairs.includes(pair)) pairs.push(pair);
  }
  return pairs;
}

const movedSeam = new Float64Array(SEAM_FLOATS);
const moveScratch = new CoverageScratch();

interface MovingBody {
  readonly outlines: ReadonlyArray<TrackOutline>;
  readonly runs: ReadonlyArray<RunFrameTrack>;
  readonly footing: Float64Array | null;
  readonly keepsConnections: KeepsConnections | null;
}

function keepsConnectionsMoved(body: MovingBody, axis: number, move: number): boolean {
  if (body.keepsConnections === null) return true;
  return axis === ALONG_X ? body.keepsConnections(0, move) : body.keepsConnections(move, 0);
}

function runsKeptClearOfSeam(
  edges: Float64Array,
  seam: number,
  moved: Float64Array,
  runs: ReadonlyArray<RunFrameTrack>,
): boolean {
  return runs.every((run) =>
    run.outlines.every(
      (outline) =>
        runOutlineSeamVerdict(edges, seam, outline, run.shift) !== RUN_CLEAR ||
        runOutlineSeamVerdict(moved, 0, outline, run.shift) === RUN_CLEAR,
    ),
  );
}

function clearedByMove(edges: Float64Array, axis: number, body: MovingBody, move: number): boolean {
  for (let seam = 0; seam < edges.length; seam += SEAM_FLOATS) {
    if (edges[seam + EDGE_AXIS] !== axis) continue;
    movedSeam.set(edges.subarray(seam, seam + SEAM_FLOATS));
    movedSeam[EDGE_LINE] = (edges[seam + EDGE_LINE] ?? Number.NaN) - move;
    if (body.outlines.some((outline) => outlineCrossesSeam(movedSeam, 0, outline))) return false;
    if (!runsKeptClearOfSeam(edges, seam, movedSeam, body.runs)) return false;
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
  );
}

interface TablesNow {
  readonly outlines: ReadonlyArray<boolean>;
  readonly runs: ReadonlyArray<ReadonlyArray<boolean>>;
  readonly footing: boolean;
}

function runOutlineOffTable(
  coverage: CoverageContext,
  outline: TrackOutline,
  shift: LduRect,
): boolean {
  return runOutlineOffTableVerdict(coverage, outline, shift, moveScratch) !== RUN_CLEAR;
}

function offTablesNow(coverage: CoverageContext, body: MovingBody): TablesNow {
  return {
    outlines: body.outlines.map((outline) => outlineOffTable(coverage, outline, moveScratch)),
    runs: body.runs.map((run) =>
      run.outlines.map((outline) => runOutlineOffTable(coverage, outline, run.shift)),
    ),
    footing:
      body.footing !== null && measuredFitIssueCount(coverage, body.footing, 0, moveScratch) > 0,
  };
}

function keptOnTables(
  outlines: ReadonlyArray<TrackOutline>,
  offNow: ReadonlyArray<boolean>,
  offMoved: (outline: TrackOutline) => boolean,
): boolean {
  return outlines.every((outline, k) => offNow[k] === true || !offMoved(outline));
}

function staysOnTables(
  coverage: CoverageContext,
  axis: number,
  body: MovingBody,
  now: TablesNow,
  move: number,
): boolean {
  const moved = coverageMovedBack(coverage, axis, move);
  const footing = body.footing;
  if (
    footing !== null &&
    !now.footing &&
    measuredFitIssueCount(moved, footing, 0, moveScratch) > 0
  ) {
    return false;
  }
  return (
    keptOnTables(body.outlines, now.outlines, (outline) =>
      outlineOffTable(moved, outline, moveScratch),
    ) &&
    body.runs.every((run, r) =>
      keptOnTables(run.outlines, now.runs[r] ?? [], (outline) =>
        runOutlineOffTable(moved, outline, run.shift),
      ),
    )
  );
}

interface AxisMoves {
  readonly square: number;
  readonly onGrid: number;
  readonly lines: number;
  readonly under: number;
  readonly apartStuds: number;
  readonly pitchStuds: number;
  readonly towardLow: number;
  readonly towardHigh: number;
  readonly offTables: boolean;
  readonly disconnects: boolean;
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
  body: MovingBody,
  withJoints: boolean,
): ReadonlyArray<number> {
  const lines: number[] = [];
  for (let seam = 0; seam < edges.length; seam += SEAM_FLOATS) {
    const line = edges[seam + EDGE_LINE] ?? Number.NaN;
    if (edges[seam + EDGE_AXIS] !== axis || lines.includes(line)) continue;
    const reaches = body.outlines.some(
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
): NearestMoves {
  const edges = ctx.seams.edges;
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
    if (!open || !clearedByMove(edges, axis, body, move)) continue;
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
  const lines = seamLinesUnder(edges, axis, body, false);
  const under = seamLinesUnder(edges, axis, body, true).filter((line) => line % STUD_LDU === 0);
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
    ...nearestMoves(ctx, axis, body, candidates),
  };
}

const knownMoves = new WeakMap<
  Float64Array,
  WeakMap<ReadonlyArray<TrackOutline>, Map<number, AxisMoves>>
>();

function bodyMoves(ctx: PlanRegionContext, axis: number, body: MovingBody): AxisMoves {
  if (body.keepsConnections !== null || body.runs.length > 0) return axisMoves(ctx, axis, body);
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

function studsText(studs: number): string {
  return `${studs} ${studs === 1 ? "stud" : "studs"}`;
}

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
  const seams = under === 2 ? "seams" : "two seams";
  return `no single move · ${seams} ${apartStuds} studs apart, joints every ${pitchStuds}`;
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
    return "no move · no end faces across the seam";
  }
  if ((edges[seam + EDGE_LINE] ?? Number.NaN) % STUD_LDU !== 0) {
    return "no move · seam off the stud grid";
  }
  if (moves.onGrid === 0) {
    return "no move · ends off the stud grid";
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

function sentence(clause: string): string {
  return `${clause.charAt(0).toUpperCase()}${clause.slice(1)}.`;
}

const RUN_FRAME_NO_MOVE = "no move · run frame has no exact position";

interface SeamCrossing {
  readonly pair: string;
  readonly sides: SeamSides;
  readonly seam: number;
  readonly exactly: boolean;
}

interface SeamCrossings {
  readonly across: ReadonlyArray<SeamCrossing>;
  readonly undecided: ReadonlyArray<string>;
}

const NOTHING_ACROSS: SeamCrossings = { across: [], undecided: [] };

function crossesPair(across: ReadonlyArray<SeamCrossing>, pair: string): boolean {
  return across.some((crossing) => crossing.pair === pair);
}

function seamCrossings(
  ctx: PlanRegionContext,
  outlines: ReadonlyArray<TrackOutline>,
  runs: ReadonlyArray<RunFrameTrack>,
): SeamCrossings {
  const { edges, pairs, sides } = ctx.seams;
  const across: SeamCrossing[] = [];
  const undecided: string[] = [];
  for (let seam = 0; seam < edges.length; seam += SEAM_FLOATS) {
    const index = edges[seam + SEAM_PAIR] ?? -1;
    const pair = pairs[index];
    const side = sides[index];
    if (pair === undefined || side === undefined || crossesPair(across, pair)) continue;
    const exactly = outlines.some((outline) => outlineCrossesSeam(edges, seam, outline));
    const run = exactly ? RUN_CLEAR : runsSeamVerdict(edges, seam, runs);
    if (exactly || run === RUN_ACROSS) across.push({ pair, sides: side, seam, exactly });
    else if (run === RUN_UNDECIDED && !undecided.includes(pair)) undecided.push(pair);
  }
  if (across.length === 0 && undecided.length === 0) return NOTHING_ACROSS;
  return { across, undecided: undecided.filter((pair) => !crossesPair(across, pair)) };
}

function carriedSeamIssueCount(ctx: PlanRegionContext, carried: CarriedTrack): number {
  if (carried.runs.length === 0) {
    return anyOutlineCrossesAnySeam(ctx.seams, carried.outlines) ? 1 : 0;
  }
  const { across, undecided } = seamCrossings(ctx, carried.outlines, carried.runs);
  return (across.length > 0 ? 1 : 0) + (undecided.length > 0 ? 1 : 0);
}

function outlineSeamIssue(
  ctx: PlanRegionContext,
  key: PlacementKey,
  subject: string,
  across: ReadonlyArray<SeamCrossing>,
  body: MovingBody,
): PlanIssue | null {
  if (across.length === 0) return null;
  const clauses = across.map(({ seam, sides, exactly }) =>
    exactly ? seamMoveClause(ctx, seam, body, sides) : RUN_FRAME_NO_MOVE,
  );
  const moves =
    clauses.length === 1
      ? sentence(clauses[0] ?? "")
      : clauses.map((clause, i) => `Between ${across[i]?.pair ?? ""}, ${clause}.`).join(" ");
  const crossed = across.map(({ pair }) => pair);
  return issue(
    "trackSeam",
    [key],
    `${subject} stands across the seam between tables ${crossed.join("; ")}; a seam must fall between placements. ${moves}`,
  );
}

function undecidedIssue(
  rule: PlanRuleId,
  key: PlacementKey,
  subject: string,
  near: string,
  whether: string,
): PlanIssue {
  return issue(
    rule,
    [key],
    `${subject} is within its run frame's identification residual of ${near}; whether it ${whether} can't be decided.`,
  );
}

function undecidedSeamIssue(
  key: PlacementKey,
  subject: string,
  undecided: ReadonlyArray<string>,
): PlanIssue | null {
  if (undecided.length === 0) return null;
  const near = `the seam between tables ${undecided.join("; ")}`;
  return undecidedIssue("trackSeam", key, subject, near, "crosses");
}

function overhangIssue(
  ctx: PlanRegionContext,
  key: PlacementKey,
  subject: string,
  entirelyOffTables: boolean,
): PlanIssue {
  const limit = `${ctx.region.maxOverhangMm} mm`;
  const reach = `${subject} overhangs the tables: part of its outline is more than ${limit} past the edge of every table.`;
  return issue(
    "trackOffTable",
    [key],
    entirelyOffTables ? `${reach} It is entirely off the tables.` : reach,
    { ...ON_TABLE, entirelyOffTables },
  );
}

function meetsAnyTable(
  coverage: CoverageContext,
  outlines: ReadonlyArray<TrackOutline>,
  shift: LduRect,
): boolean {
  return coverage.surfaces.some((table) =>
    outlines.some((outline) =>
      outline.meetsOpenRect(
        Float64Array.of(
          table.minX - shift.maxX,
          table.minZ - shift.maxZ,
          table.maxX - shift.minX,
          table.maxZ - shift.minZ,
        ),
        0,
      ),
    ),
  );
}

const NO_SHIFT: LduRect = { minX: 0, minZ: 0, maxX: 0, maxZ: 0 };

function outlineOffTableIssue(
  ctx: PlanRegionContext,
  key: PlacementKey,
  subject: string,
  outlines: ReadonlyArray<TrackOutline>,
): PlanIssue | null {
  if (!anyOutlineOffTable(ctx.coverage, outlines, listScratch)) return null;
  return overhangIssue(ctx, key, subject, !meetsAnyTable(ctx.coverage, outlines, NO_SHIFT));
}

function carriedOffTableIssue(
  ctx: PlanRegionContext,
  key: PlacementKey,
  subject: string,
  carried: CarriedTrack,
): PlanIssue | null {
  const { coverage } = ctx;
  const verdict = carriedOffTableVerdict(coverage, carried, listScratch);
  if (verdict === RUN_CLEAR) return null;
  if (verdict === RUN_UNDECIDED) {
    return undecidedIssue("trackOffTable", key, subject, "a table edge", "overhangs");
  }
  const onAnyTable =
    meetsAnyTable(coverage, carried.outlines, NO_SHIFT) ||
    carried.runs.some((run) => meetsAnyTable(coverage, run.outlines, run.shift));
  return overhangIssue(ctx, key, subject, !onAnyTable);
}

function carriedTrackSubject(label: string): string {
  return `Track carried by ${label}`;
}

function bodyRect(bodyBox: Float64Array): LduRect {
  return {
    minX: bodyBox[BOX_MIN_X] ?? Number.NaN,
    minZ: bodyBox[BOX_MIN_Z] ?? Number.NaN,
    maxX: bodyBox[BOX_MAX_X] ?? Number.NaN,
    maxZ: bodyBox[BOX_MAX_Z] ?? Number.NaN,
  };
}

function placedShapeRects(
  rects: Float64Array,
  anchor: { readonly x: number; readonly z: number },
  into: Float64Array<ArrayBuffer>,
): Float64Array<ArrayBuffer> {
  return placedRects(rects, Float64Array.of(anchor.x), Float64Array.of(anchor.z), 0, into);
}

function overlapArea(a: LduRect, b: LduRect): number {
  const width = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const depth = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ);
  return width > 0 && depth > 0 ? width * depth : 0;
}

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
  const { across } = seamCrossings(ctx, [outline], NO_RUNS);
  return outlineSeamIssue(ctx, placement.key, placement.label, across, {
    outlines: placement.run ?? [outline],
    runs: NO_RUNS,
    footing: null,
    keepsConnections: null,
  });
}

function carriedTrackSeamIssues(
  ctx: PlanRegionContext,
  placement: PlanPlacement,
  carried: CarriedTrack,
  out: PlanIssue[],
): void {
  const subject = carriedTrackSubject(placement.label);
  const { across, undecided } = seamCrossings(ctx, carried.outlines, carried.runs);
  const crossing = outlineSeamIssue(ctx, placement.key, subject, across, {
    outlines: carried.outlines,
    runs: carried.runs,
    footing: carried.bodyBox,
    keepsConnections: placement.keepsConnections ?? null,
  });
  if (crossing) out.push(crossing);
  const uncertain = undecidedSeamIssue(placement.key, subject, undecided);
  if (uncertain) out.push(uncertain);
}

export function placementIssues(
  ctx: PlanRegionContext,
  placement: PlanPlacement,
  out: PlanIssue[],
): void {
  const { region, room, obstacles, coverage } = ctx;
  if (!rectsOverlap(room, placement.box)) return;
  const { key, label } = placement;
  const outline = placement.outline ?? null;
  const carried = placement.carried ?? null;
  if (placement.unsupported) {
    out.push(
      issue(
        "unsupported",
        [key],
        `${label} isn't held: none of its anti-studs sits on a stud, and it doesn't stand on the bare table.`,
      ),
    );
  } else if (placement.carriedTrackUnsupported) {
    out.push(
      issue(
        "unsupported",
        [key],
        `${label} carries track that isn't held: none of that track's anti-studs sits on a stud, and it doesn't stand on the bare table.`,
      ),
    );
  }
  if (placement.lowClearance) {
    const { train, needPlates, hasPlates } = placement.lowClearance;
    out.push(
      issue(
        "clearance",
        [key],
        `${label} is too low: ${train} needs ${needPlates} plates, has ${hasPlates}`,
      ),
    );
  }
  if (!rectContains(room, placement.box)) {
    out.push(issue("crossesRegion", [key], `${label} crosses the edge of plan "${region.name}".`));
  }
  region.footprint.obstacles.forEach((obstacle, i) => {
    const rect = obstacles[i];
    if (rect && !isMarker(obstacle) && rectsOverlap(rect, placement.box)) {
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
    const offTables =
      outline !== null
        ? [outlineOffTableIssue(ctx, key, label, [outline])]
        : carried === null
          ? [offTableIssue(placement, coverage.surfaces, region.maxOverhangMm)]
          : [
              carried.bodyBox === null
                ? null
                : offTableIssue(
                    {
                      ...placement,
                      label: `${label}, apart from the track it carries,`,
                      box: bodyRect(carried.bodyBox),
                    },
                    coverage.surfaces,
                    region.maxOverhangMm,
                  ),
              carriedOffTableIssue(ctx, key, carriedTrackSubject(label), carried),
            ];
    for (const offTable of offTables) if (offTable) out.push(offTable);
  }
  const shape = placement.shape ?? null;
  const anchor = placement.anchor ?? NO_ANCHOR;
  const scratch = listScratch;
  if (outline !== null) {
    const crossing = laidTrackSeamIssue(ctx, placement, outline);
    if (crossing) out.push(crossing);
  } else {
    if (shape !== null && ctx.seams.edges.length > 0) {
      scratch.footing = placedShapeRects(shape.footing, anchor, scratch.footing);
      const pairs = seamPairs(ctx, scratch.footing, shape.footing.length / RECT_FLOATS);
      if (pairs.length > 0) {
        out.push(
          issue(
            "seam",
            [key],
            `${label} stands across the seam between tables ${pairs.join("; ")}; a seam must fall between placements.`,
          ),
        );
      }
    }
    if (carried !== null) carriedTrackSeamIssues(ctx, placement, carried, out);
  }
  const reach = ctx.reach;
  if (measured && reach !== null) {
    const { box } = placement;
    scratch.occupancy =
      shape === null
        ? boxRect(
            Float64Array.of(box.minX, 0, box.minZ, box.maxX, 0, box.maxZ),
            0,
            scratch.occupancy,
          )
        : placedShapeRects(shape.occupancy, anchor, scratch.occupancy);
    const rects = shape === null ? 1 : shape.occupancy.length / RECT_FLOATS;
    if (rowReachFails(ctx, reach, scratch.occupancy, rects, scratch)) {
      const inTheWay = obstaclesInTheWay(ctx, scratch.occupancy, rects, scratch);
      const outOfReach = issue(
        "reach",
        [key],
        `${label} is out of reach: ${outOfReachText(region, inTheWay)}.`,
      );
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

export function checkPlan(region: PlanRegion, placements: ReadonlyArray<PlanPlacement>): PlanCheck {
  const ctx = regionContext(region);
  const issues = [...ctx.footprintIssues];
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
