import { freshLayoutKernel } from "../layout-kernel.test-support.ts";
import { allocationWindows, MIN_WARM_CALLS } from "@brr/config/allocation";
import { expect, it } from "vitest";
import { PlanEvaluation } from "./plan-evaluation.ts";
import type { PlanRegion } from "./plan-region.ts";
import type { UnloadedPoint } from "./unloaded-placements.ts";

const layoutKernel = freshLayoutKernel();
const ON_KERNEL = { kernel: layoutKernel };

const WINDOW_READS = 1_000;
const MEASURED_WINDOWS = 10;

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

it("reads a region's issue and unloaded counts without allocating a byte in either generation in any measured window of 1,000 reads, with placements unloaded inside and outside the room", () => {
  const evaluation = new PlanEvaluation(ON_KERNEL);
  evaluation.addRegion(ROOM);
  const loadedIssues = evaluation.issueCount(0);
  evaluation.setUnloaded(UNLOADED);
  const readCounts = (): void => {
    evaluation.issueCount(0);
    evaluation.unloadedCount(0);
  };

  const measured = allocationWindows(readCounts, {
    windowCalls: WINDOW_READS,
    warmWindows: MIN_WARM_CALLS / WINDOW_READS,
    windows: MEASURED_WINDOWS,
  });

  expect({
    measured,
    unloaded: evaluation.unloadedCount(0),
    addedIssues: evaluation.issueCount(0) - loadedIssues,
  }).toEqual({
    measured: Array.from({ length: MEASURED_WINDOWS }, () => ({
      young: 0,
      old: 0,
      collections: 0,
    })),
    unloaded: 2,
    addedIssues: 2,
  });
});
