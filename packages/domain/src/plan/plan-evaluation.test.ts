import { PerformanceObserver, performance } from "node:perf_hooks";
import { afterAll, expect, it } from "vitest";
import { PlanEvaluation } from "./plan-evaluation.ts";
import type { PlanRegion } from "./plan-region.ts";
import type { UnloadedPoint } from "./unloaded-placements.ts";

const WARM_UP_READS = 200_000;
const MEASURED_READS = 4_000_000;
const SETTLE_MS = 50;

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

const collectionsStartedAt: number[] = [];
const observer = new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) collectionsStartedAt.push(entry.startTime);
});
observer.observe({ entryTypes: ["gc"] });
afterAll(() => observer.disconnect());

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
}

function readCounts(evaluation: PlanEvaluation, reads: number): number {
  let total = 0;
  for (let read = 0; read < reads; read++) {
    total += evaluation.issueCount(0) + evaluation.unloadedCount(0);
  }
  return total;
}

it("reads a region's issue and unloaded counts without allocating: after warm-up, four million reads with placements unloaded inside and outside the room run no garbage collection", async () => {
  const evaluation = new PlanEvaluation();
  evaluation.addRegion(ROOM);
  const loadedIssues = evaluation.issueCount(0);
  evaluation.setUnloaded(UNLOADED);

  readCounts(evaluation, WARM_UP_READS);
  await settle();
  const started = performance.now();
  const total = readCounts(evaluation, MEASURED_READS);
  const finished = performance.now();
  await settle();

  expect({
    collections: collectionsStartedAt.filter((at) => at >= started && at <= finished).length,
    unloaded: evaluation.unloadedCount(0),
    addedIssues: evaluation.issueCount(0) - loadedIssues,
    total,
  }).toEqual({
    collections: 0,
    unloaded: 2,
    addedIssues: 2,
    total: MEASURED_READS * (loadedIssues + 4),
  });
});
