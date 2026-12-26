import { CoverageEngineMissing, coverageKernelOf, type CoverageRemote } from "./kernel-cover.ts";
import {
  packTrackPlan,
  type TrackPlanStaging,
  PLAN_ASK_FINDINGS,
  PLAN_ASK_PLACE,
  PLAN_ASK_REACH,
  PLAN_ASK_SEAMS,
  PLAN_PIECE_FLOATS,
  PLAN_PIECE_WORDS,
  PLAN_TRACK_MEETS_OR_OFF,
  type KernelPlanOutline,
  type KernelPlanRegion,
  type LayoutKernel,
} from "./layout-kernel.ts";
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
