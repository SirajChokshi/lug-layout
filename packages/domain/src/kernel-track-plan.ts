import { CoverageEngineMissing, coverageKernelOf, type CoverageRemote } from "./kernel-cover.ts";
import {
  packTrackPlan,
  type TrackPlanStaging,
  PLAN_ASK_FINDINGS,
  PLAN_ASK_PLACE,
  PLAN_ASK_REACH,
  PLAN_ASK_CURVE_SEAM,
  PLAN_TRACK_CROSSES_PLAN_EDGE,
  PLAN_ASK_SEAMS,
  PLAN_PIECE_FLOATS,
  PLAN_PIECE_WORDS,
  PLAN_TRACK_CROSSES_SEAM,
  PLAN_TRACK_MEETS_OR_OFF,
  type KernelPlanOutline,
  type KernelPlanRegion,
  type LayoutKernel,
} from "./layout-kernel.ts";
import { engineBoundsMeetSeam, seamsMovedBack, type TableSeams } from "./plan/plan-table-edges.ts";
import type { TrackOutline } from "./plan/track-outline.ts";

type PlanCoverage = KernelPlanRegion["coverage"];

const outlines: KernelPlanOutline[] = [];
const region = {
  room: { minX: -1e300, minZ: -1e300, maxX: 1e300, maxZ: 1e300 },
  walls: null as PlanCoverage | null,
  obstacleEdges: new Float64Array(0),
  coverage: { surfaceEdges: new Float64Array(0), reachLdu: 0 } as KernelPlanRegion["coverage"],
  seams: { edges: new Float64Array(0) as Float64Array<ArrayBufferLike> },
  reach: null as KernelPlanRegion["reach"],
};
const EMPTY = new Float64Array(0);
const NO_TABLES = { surfaceEdges: EMPTY, reachLdu: 0 };
const regions: KernelPlanRegion[] = [region];
interface TrackPlanEngine {
  readonly trackPlanWords: Uint32Array;
  readonly trackPlanFloats: Float64Array;
  readonly trackPlanPieceWord: number;
  readonly trackPlanPieceFloat: number;
  trackPlanOpen(
    outlines: ReadonlyArray<KernelPlanOutline | undefined>,
    outlineCount: number,
    pieceCount: number,
    regions: ReadonlyArray<KernelPlanRegion>,
    ask: number,
  ): void;
  trackPlanRun(): Int32Array;
  curveOutlineCrossesSeam(): boolean;
}

class RemoteTrackPlan implements TrackPlanEngine {
  trackPlanWords: Uint32Array = new Uint32Array(64);
  trackPlanFloats: Float64Array = new Float64Array(64);
  trackPlanPieceWord = 0;
  trackPlanPieceFloat = 0;
  private readonly staging: TrackPlanStaging;

  constructor(private readonly remote: CoverageRemote) {
    this.staging = {
      words: this.trackPlanWords,
      floats: this.trackPlanFloats,
      cursor: new Int32Array(4),
      pieceWord: 0,
      pieceFloat: 0,
      wordCount: 0,
      floatCount: 0,
      reserve: (words, floats) => {
        const staging = this.staging;
        if (staging.words.length < words) staging.words = new Uint32Array(words * 2);
        if (staging.floats.length < floats) staging.floats = new Float64Array(floats * 2);
        staging.words.fill(0, 0, words);
        staging.floats.fill(0, 0, floats);
        this.trackPlanWords = staging.words;
        this.trackPlanFloats = staging.floats;
      },
    };
  }

  trackPlanOpen(
    givenOutlines: ReadonlyArray<KernelPlanOutline | undefined>,
    outlineCount: number,
    pieceCount: number,
    givenRegions: ReadonlyArray<KernelPlanRegion>,
    ask: number,
  ): void {
    packTrackPlan(this.staging, givenOutlines, outlineCount, pieceCount, givenRegions, ask);
    this.trackPlanPieceWord = this.staging.pieceWord;
    this.trackPlanPieceFloat = this.staging.pieceFloat;
  }

  trackPlanRun(): Int32Array {
    return this.remote.trackPlan(
      this.trackPlanWords,
      this.staging.wordCount,
      this.trackPlanFloats,
      this.staging.floatCount,
    );
  }

  curveOutlineCrossesSeam(): boolean {
    this.trackPlanWords[3] = PLAN_ASK_CURVE_SEAM;
    return this.trackPlanRun()[0] === 1;
  }
}

const remotePlans = new WeakMap<CoverageRemote, RemoteTrackPlan>();

function trackPlanEngine(coverage: PlanCoverage): TrackPlanEngine {
  const holder = coverageKernelOf(coverage);
  const kernel: LayoutKernel | null = holder.kernel;
  if (kernel !== null) return kernel;
  const remote = holder.remote;
  if (remote === undefined || !remote.installed) throw new CoverageEngineMissing();
  let plan = remotePlans.get(remote);
  if (plan === undefined) {
    plan = new RemoteTrackPlan(remote);
    remotePlans.set(remote, plan);
  }
  return plan;
}

function regionOf(
  coverage: KernelPlanRegion["coverage"],
  seams: Float64Array,
  reach: KernelPlanRegion["reach"],
  walls: PlanCoverage | null = null,
): ReadonlyArray<KernelPlanRegion> {
  region.coverage = coverage;
  region.seams.edges = seams;
  region.reach = reach;
  region.walls = walls;
  return regions;
}

function runOutline(
  kernel: TrackPlanEngine,
  outline: TrackOutline,
  asked: ReadonlyArray<KernelPlanRegion>,
  ask: number,
  box: Float64Array | null = null,
): Int32Array {
  outlines[0] = outline.kernelOutline();
  kernel.trackPlanOpen(outlines, 1, 1, asked, ask);
  outline.writeKernelPiece(
    kernel.trackPlanWords,
    kernel.trackPlanPieceWord,
    kernel.trackPlanFloats,
    kernel.trackPlanPieceFloat,
  );
  if (box !== null) {
    for (let k = 0; k < PLAN_PIECE_FLOATS; k++) {
      kernel.trackPlanFloats[kernel.trackPlanPieceFloat + k] = box[k] ?? Number.NaN;
    }
  }
  return kernel.trackPlanRun();
}

export function outlinePlanFindings(
  outline: TrackOutline,
  coverage: PlanCoverage,
  seams: Float64Array,
): number {
  const asked = regionOf(coverage, seams, null);
  const found = runOutline(trackPlanEngine(coverage), outline, asked, PLAN_ASK_FINDINGS);
  return (found[0] ?? 0) & PLAN_TRACK_MEETS_OR_OFF;
}

export function outlineCrossesWalls(outline: TrackOutline, walls: PlanCoverage): boolean {
  const asked = regionOf(NO_TABLES, EMPTY, null, walls);
  const found = runOutline(trackPlanEngine(walls), outline, asked, PLAN_ASK_FINDINGS);
  return ((found[0] ?? 0) & PLAN_TRACK_CROSSES_PLAN_EDGE) !== 0;
}

const carriedBounds = new Float64Array(6);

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
    if (outline === undefined) continue;
    carriedBounds[0] = outline.minX;
    carriedBounds[2] = outline.minZ;
    carriedBounds[3] = outline.maxX;
    carriedBounds[5] = outline.maxZ;
    if (!engineBoundsMeetSeam(seams, carriedBounds, 0)) continue;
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
  const asked = regionOf(coverage, seams, null);
  return runOutline(trackPlanEngine(coverage), outline, asked, PLAN_ASK_SEAMS);
}

const seamOutlines: KernelPlanOutline[] = [];
const NO_SEAM_FINDINGS = new Int32Array(0);

export function outlinesSeamFindings(
  row: ReadonlyArray<TrackOutline>,
  coverage: PlanCoverage,
  seams: Float64Array,
): Int32Array {
  if (row.length === 0 || seams.length === 0) return NO_SEAM_FINDINGS;
  const kernel = trackPlanEngine(coverage);
  seamOutlines.length = row.length;
  for (let i = 0; i < row.length; i++) {
    const outline = row[i];
    if (outline !== undefined) seamOutlines[i] = outline.kernelOutline();
  }
  kernel.trackPlanOpen(
    seamOutlines,
    row.length,
    row.length,
    regionOf(coverage, seams, null),
    PLAN_ASK_SEAMS,
  );
  for (let i = 0; i < row.length; i++) {
    const wordAt = kernel.trackPlanPieceWord + i * PLAN_PIECE_WORDS;
    row[i]?.writeKernelPiece(
      kernel.trackPlanWords,
      wordAt,
      kernel.trackPlanFloats,
      kernel.trackPlanPieceFloat + i * PLAN_PIECE_FLOATS,
    );
    kernel.trackPlanWords[wordAt] = i;
  }
  return kernel.trackPlanRun();
}

const curveOutlines: KernelPlanOutline[] = [];
const oneSeam = new Float64Array(5);

export function curveOutlineCrossesSeam(
  coverage: PlanCoverage,
  seams: Float64Array,
  seam: number,
  row: ReadonlyArray<TrackOutline>,
): boolean {
  for (let k = 0; k < 5; k++) oneSeam[k] = seams[seam + k] ?? Number.NaN;
  curveOutlines.length = row.length;
  for (let i = 0; i < row.length; i++) {
    const outline = row[i];
    if (outline === undefined) continue;
    curveOutlines[i] = outline.kernelOutline();
  }
  const kernel = trackPlanEngine(coverage);
  kernel.trackPlanOpen(
    curveOutlines,
    row.length,
    row.length,
    regionOf(coverage, oneSeam, null),
    PLAN_ASK_SEAMS,
  );
  for (let i = 0; i < row.length; i++) {
    const outline = row[i];
    if (outline === undefined) continue;
    const wordAt = kernel.trackPlanPieceWord + i * PLAN_PIECE_WORDS;
    outline.writeKernelPiece(
      kernel.trackPlanWords,
      wordAt,
      kernel.trackPlanFloats,
      kernel.trackPlanPieceFloat + i * PLAN_PIECE_FLOATS,
    );
    kernel.trackPlanWords[wordAt] = i;
  }
  return kernel.curveOutlineCrossesSeam();
}

export function outlineOutOfReach(
  coverage: PlanCoverage,
  reach: NonNullable<KernelPlanRegion["reach"]>,
  outline: TrackOutline,
  box: Float64Array,
): boolean {
  const asked = regionOf(coverage, EMPTY, reach);
  const kernel = trackPlanEngine(coverage);
  return (runOutline(kernel, outline, asked, PLAN_ASK_REACH, box)[0] ?? 0) !== 0;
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
  walls: null,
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
  for (let k = 0; k < 4; k++) placeTable[k] = rect[at + k] ?? Number.NaN;
  placeRegion.coverage = asTable ? tableCoverage : obstacleCoverage;
  placeRegion.obstacleEdges = asTable ? NO_EDGES : placeTable;
  return runOutline(trackPlanEngine(engine), outline, placeRegions, PLAN_ASK_PLACE)[0] ?? 0;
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
