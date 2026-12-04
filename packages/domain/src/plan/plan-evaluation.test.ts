import { expect, it } from "vitest";
import { PlanEvaluation } from "./plan-evaluation.ts";
import type { PlanRegion } from "./plan-region.ts";
import type { UnloadedPoint } from "./unloaded-placements.ts";
import { youngAllocatedBy } from "./young-allocation.test-support.ts";

const PRE_WARM_CALLS = 4_000;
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

function collectOrThrow(): () => void {
  const collect = globalThis.gc;
  if (!collect) throw new Error("run the domain tests with --expose-gc, as vitest.config.ts does");
  return collect;
}

function bytesBeyondProbe(evaluation: PlanEvaluation, collect: () => void): number | null {
  for (let attempt = 0; attempt < TRIES_PER_WINDOW; attempt++) {
    collect();
    const probe = youngAllocatedBy(() => readCounts(evaluation, 0));
    const reads = youngAllocatedBy(() => readCounts(evaluation, WINDOW_READS));
    if (probe.collections === 0 && reads.collections === 0) return reads.bytes - probe.bytes;
  }
  return null;
}

function bytesPerCall(bytes: number | null): number | null {
  if (bytes === null) return null;
  const perCall = Math.round(bytes / (WINDOW_READS * CALLS_PER_READ));
  return perCall === 0 ? 0 : perCall;
}

function warmUntilSettled(evaluation: PlanEvaluation, collect: () => void): void {
  const windows: Array<number | null> = [bytesBeyondProbe(evaluation, collect)];
  while (windows.length < MAX_WARM_UP_WINDOWS) {
    const bytes = bytesBeyondProbe(evaluation, collect);
    if (bytes !== null && bytes === windows.at(-1)) return;
    windows.push(bytes);
  }
  throw new Error(
    `the reads never allocated the same young bytes beyond the probe's own in two warm-up windows running, in ${MAX_WARM_UP_WINDOWS} windows: ${windows.join(", ")}`,
  );
}

it("reads a region's issue and unloaded counts without allocating: once two warm-up windows of reads running allocate the same young bytes beyond the probe's own, every measured window allocates 0 bytes per read, with placements unloaded inside and outside the room", () => {
  const collect = collectOrThrow();
  const evaluation = new PlanEvaluation();
  evaluation.addRegion(ROOM);
  const loadedIssues = evaluation.issueCount(0);
  evaluation.setUnloaded(UNLOADED);

  for (let call = 0; call < PRE_WARM_CALLS; call++) {
    readCounts(evaluation, WINDOW_READS);
    youngAllocatedBy(() => readCounts(evaluation, 0));
  }
  warmUntilSettled(evaluation, collect);
  const measured = Array.from({ length: MEASURED_WINDOWS }, () =>
    bytesPerCall(bytesBeyondProbe(evaluation, collect)),
  );

  expect({
    measured,
    unloaded: evaluation.unloadedCount(0),
    addedIssues: evaluation.issueCount(0) - loadedIssues,
  }).toEqual({
    measured: Array.from({ length: MEASURED_WINDOWS }, () => 0),
    unloaded: 2,
    addedIssues: 2,
  });
});
