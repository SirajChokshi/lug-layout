import { CoverageEngineMissing, coverageKernelOf } from "./kernel-cover.ts";
import {
  PLAN_ASK_FINDINGS,
  PLAN_ASK_PLACE,
  PLAN_ASK_REACH,
  PLAN_ASK_SEAMS,
  PLAN_PIECE_FLOATS,
  PLAN_PIECE_WORDS,
  PLAN_TRACK_CROSSES_SEAM,
  PLAN_TRACK_MEETS_OR_OFF,
  type KernelPlanOutline,
  type KernelPlanRegion,
  type LayoutKernel,
} from "./layout-kernel.ts";
import { meetsAnySeam, seamsMovedBack, type TableSeams } from "./plan/plan-table-edges.ts";
import type { TrackOutline } from "./plan/track-outline.ts";

type PlanCoverage = KernelPlanRegion["coverage"];

const outlines: KernelPlanOutline[] = [];
const region = {
  room: { minX: -1e300, minZ: -1e300, maxX: 1e300, maxZ: 1e300 },
  obstacleEdges: new Float64Array(0),
  coverage: { surfaceEdges: new Float64Array(0), reachLdu: 0 } as KernelPlanRegion["coverage"],
  seams: { edges: new Float64Array(0) as Float64Array<ArrayBufferLike> },
  reach: null as KernelPlanRegion["reach"],
};
const EMPTY = new Float64Array(0);
const regions: KernelPlanRegion[] = [region];
function trackPlanEngine(coverage: PlanCoverage): LayoutKernel {
  const kernel = coverageKernelOf(coverage).kernel;
  if (kernel === null) throw new CoverageEngineMissing();
  return kernel;
}

function regionOf(
  coverage: KernelPlanRegion["coverage"],
  seams: Float64Array,
  reach: KernelPlanRegion["reach"],
): ReadonlyArray<KernelPlanRegion> {
  region.coverage = coverage;
  region.seams.edges = seams;
  region.reach = reach;
  return regions;
}

function outlineOf(outline: TrackOutline): void {
  outlines[0] = outline.kernelOutline();
}

export function outlinePlanFindings(
  outline: TrackOutline,
  coverage: PlanCoverage,
  seams: Float64Array,
): number {
  const kernel = trackPlanEngine(coverage);
  outlineOf(outline);
  kernel.trackPlanOpen(outlines, 1, 1, regionOf(coverage, seams, null), PLAN_ASK_FINDINGS);
  outline.writeKernelPiece(
    kernel.trackPlanWords,
    kernel.trackPlanPieceWord,
    kernel.trackPlanFloats,
    kernel.trackPlanPieceFloat,
  );
  return (kernel.trackPlanRun()[0] ?? 0) & PLAN_TRACK_MEETS_OR_OFF;
}

export function carriedTrackCrossesSeam(
  trackAtOrigin: ReadonlyArray<TrackOutline>,
  coverage: PlanCoverage,
  { edges }: TableSeams,
  x: number,
  z: number,
): boolean {
  if (edges.length === 0) return false;
  const seams = seamsMovedBack(edges, x, z);
  for (let k = 0; k < trackAtOrigin.length; k++) {
    const outline = trackAtOrigin[k];
    if (outline === undefined || !meetsAnySeam(seams, outline)) continue;
    const found = outlinePlanFindings(outline, coverage, seams);
    if ((found & PLAN_TRACK_CROSSES_SEAM) !== 0) return true;
  }
  return false;
}

export function outlineSeamFindings(
  outline: TrackOutline,
  coverage: PlanCoverage,
  seams: Float64Array,
): Int32Array {
  const kernel = trackPlanEngine(coverage);
  outlineOf(outline);
  kernel.trackPlanOpen(outlines, 1, 1, regionOf(coverage, seams, null), PLAN_ASK_SEAMS);
  outline.writeKernelPiece(
    kernel.trackPlanWords,
    kernel.trackPlanPieceWord,
    kernel.trackPlanFloats,
    kernel.trackPlanPieceFloat,
  );
  return kernel.trackPlanRun();
}

export function outlineOutOfReach(
  coverage: PlanCoverage,
  reach: NonNullable<KernelPlanRegion["reach"]>,
  outline: TrackOutline,
): boolean {
  const kernel = trackPlanEngine(coverage);
  outlineOf(outline);
  kernel.trackPlanOpen(outlines, 1, 1, regionOf(coverage, EMPTY, reach), PLAN_ASK_REACH);
  outline.writeKernelPiece(
    kernel.trackPlanWords,
    kernel.trackPlanPieceWord,
    kernel.trackPlanFloats,
    kernel.trackPlanPieceFloat,
  );
  return (kernel.trackPlanRun()[0] ?? 0) !== 0;
}

export function rectsOutOfReach(
  coverage: PlanCoverage,
  reach: NonNullable<KernelPlanRegion["reach"]>,
  rects: Float64Array,
  count: number,
): boolean {
  if (count === 0) return false;
  const kernel = trackPlanEngine(coverage);
  kernel.trackPlanOpen(outlines, 0, count, regionOf(coverage, EMPTY, reach), PLAN_ASK_REACH);
  const words = kernel.trackPlanWords;
  const floats = kernel.trackPlanFloats;
  let wordAt = kernel.trackPlanPieceWord;
  let floatAt = kernel.trackPlanPieceFloat;
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < PLAN_PIECE_WORDS; k++) words[wordAt + k] = 0;
    for (let k = 0; k < PLAN_PIECE_FLOATS; k++)
      floats[floatAt + k] = rects[i * 4 + k] ?? Number.NaN;
    wordAt += PLAN_PIECE_WORDS;
    floatAt += PLAN_PIECE_FLOATS;
  }
  const found = kernel.trackPlanRun();
  for (let i = 0; i < count; i++) if ((found[i] ?? 0) !== 0) return true;
  return false;
}

const ON_TABLE = 1;
const OVER_OBSTACLE = 2;
const NO_EDGES = new Float64Array(0);
const placeTable = new Float64Array(4);
const tableCoverage = { surfaceEdges: placeTable, reachLdu: 0 };
const obstacleCoverage = { surfaceEdges: NO_EDGES, reachLdu: 0 };
const placeRegion = {
  room: { minX: -1e300, minZ: -1e300, maxX: 1e300, maxZ: 1e300 },
  obstacleEdges: NO_EDGES,
  coverage: tableCoverage as KernelPlanRegion["coverage"],
  seams: { edges: NO_EDGES as Float64Array<ArrayBufferLike> },
  reach: null as KernelPlanRegion["reach"],
};
const placeRegions: ReadonlyArray<KernelPlanRegion> = [placeRegion];

function outlinePlace(
  engine: PlanCoverage,
  outline: TrackOutline,
  rect: Float64Array,
  at: number,
  asTable: boolean,
): number {
  const kernel = trackPlanEngine(engine);
  for (let k = 0; k < 4; k++) placeTable[k] = rect[at + k] ?? Number.NaN;
  outlineOf(outline);
  placeRegion.coverage = asTable ? tableCoverage : obstacleCoverage;
  placeRegion.obstacleEdges = asTable ? NO_EDGES : placeTable;
  kernel.trackPlanOpen(outlines, 1, 1, placeRegions, PLAN_ASK_PLACE);
  outline.writeKernelPiece(
    kernel.trackPlanWords,
    kernel.trackPlanPieceWord,
    kernel.trackPlanFloats,
    kernel.trackPlanPieceFloat,
  );
  return kernel.trackPlanRun()[0] ?? 0;
}

export function outlineLiesOn(
  engine: PlanCoverage,
  outline: TrackOutline,
  table: Float64Array,
  at = 0,
): boolean {
  return (outlinePlace(engine, outline, table, at, true) & ON_TABLE) !== 0;
}

export function outlineMeetsObstacle(
  engine: PlanCoverage,
  outline: TrackOutline,
  obstacles: Float64Array,
  at: number,
): boolean {
  return (outlinePlace(engine, outline, obstacles, at, false) & OVER_OBSTACLE) !== 0;
}
