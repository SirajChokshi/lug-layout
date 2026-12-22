import { CoverageEngineMissing, type CoverageKernel } from "./kernel-cover.ts";
import {
  PLAN_ASK_FINDINGS,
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

type PlanCoverage = KernelPlanRegion["coverage"] & { readonly kernel: CoverageKernel };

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
  const kernel = coverage.kernel.kernel;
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
  outlines.length = 0;
  outlines.push(outline.kernelOutline());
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

export function rectsOutOfReach(
  coverage: PlanCoverage,
  reach: NonNullable<KernelPlanRegion["reach"]>,
  rects: Float64Array,
  count: number,
): boolean {
  if (count === 0) return false;
  const kernel = trackPlanEngine(coverage);
  outlines.length = 0;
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
