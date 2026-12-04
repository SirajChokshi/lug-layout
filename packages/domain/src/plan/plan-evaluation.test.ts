import { expect, it } from "vitest";
import { PlanEvaluation } from "./plan-evaluation.ts";
import type { PlanRegion } from "./plan-region.ts";
import type { UnloadedPoint } from "./unloaded-placements.ts";
import { youngAllocatedBy } from "./young-allocation.test-support.ts";

const PRE_WARM_READS = 200_000;
const WINDOW_READS = 1_000;
const CALLS_PER_READ = 2;
const MAX_WARM_UP_WINDOWS = 50;
const MEASURED_WINDOWS = 10;
const TRIES_PER_WINDOW = 20;

const ROOM: PlanRegion = {
  id: "plan",
  name: "Test room",
  originChunkX: 0,
  originChunkZ: 0,
  footprint: {
    roomWidthMm: 4000,
    roomDepthMm: 4000,
    rooms: [],
    tables: [],
    obstacles: [],
    aisles: [],
  },
  maxOverhangMm: 0,
  maxReachMm: 700,
};

const UNLOADED: ReadonlyArray<UnloadedPoint> = [
  { x: 100, z: 100, label: "3811 in Yellow" },
  { x: 5000, z: 9000, label: "3811m in Green" },
  { x: -50, z: 100, label: "3811 west of the room" },
  { x: 20_000, z: 0, label: "3811 east of the room" },
];

function readCounts(evaluation: PlanEvaluation, reads: number): number {
  let total = 0;
  for (let read = 0; read < reads; read++) {
    total += evaluation.issueCount(0) + evaluation.unloadedCount(0);
  }
  return total;
}

function collectionFreeBytesPerCall(evaluation: PlanEvaluation): number | null {
  for (let attempt = 0; attempt < TRIES_PER_WINDOW; attempt++) {
    const probe = youngAllocatedBy(() => readCounts(evaluation, 0));
    const reads = youngAllocatedBy(() => readCounts(evaluation, WINDOW_READS));
    if (probe.collections === 0 && reads.collections === 0) {
      const perCall = Math.round((reads.bytes - probe.bytes) / (WINDOW_READS * CALLS_PER_READ));
      return perCall === 0 ? 0 : perCall;
    }
  }
  return null;
}

it("reads a region's issue and unloaded counts without allocating: once a warm-up window of reads allocates 0 young bytes beyond the probe's own, every measured window does too, with placements unloaded inside and outside the room", () => {
  const evaluation = new PlanEvaluation();
  evaluation.addRegion(ROOM);
  const loadedIssues = evaluation.issueCount(0);
  evaluation.setUnloaded(UNLOADED);

  readCounts(evaluation, PRE_WARM_READS);
  let warmUpWindows = 0;
  let warm = false;
  while (!warm && warmUpWindows < MAX_WARM_UP_WINDOWS) {
    warmUpWindows++;
    warm = collectionFreeBytesPerCall(evaluation) === 0;
  }
  const measured = Array.from({ length: MEASURED_WINDOWS }, () =>
    collectionFreeBytesPerCall(evaluation),
  );

  expect({
    warm,
    measured,
    unloaded: evaluation.unloadedCount(0),
    addedIssues: evaluation.issueCount(0) - loadedIssues,
  }).toEqual({
    warm: true,
    measured: Array.from({ length: MEASURED_WINDOWS }, () => 0),
    unloaded: 2,
    addedIssues: 2,
  });
});
