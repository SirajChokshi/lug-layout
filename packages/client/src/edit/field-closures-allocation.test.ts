import { trackKernelFor } from "../layout/layout-module.test-support.ts";
import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import {
  KernelClearClosure,
  KitOutlines,
  TrackClearance,
  type ClearClosureJob,
  type ClosureSite,
} from "@brr/domain";
import { pose16, zeta16, type Pose16 } from "@brr/math";
import { Container } from "inversify";
import {
  GCProfiler,
  getHeapSpaceStatistics,
  type GCProfilerResult,
  type HeapSpaceStatistics,
} from "node:v8";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { ColorTable } from "../scene/viewer-scene.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { TrackDrawing } from "./track-drawing.ts";
import { layoutKernelForTests } from "../layout/layout-module.test-support.ts";

const kernel = await layoutKernelForTests();
const onKernel = trackKernelFor(kernel);

const ALLOCATION_FLAGS: ReadonlyArray<string> = [
  "--expose-gc",
  "--no-turbo-inlining",
  "--no-maglev-inlining",
];
const YOUNG_GENERATION: ReadonlySet<string> = new Set(["new_space", "new_large_object_space"]);
const STEP_WORK = 1;
const WARMUP_ROUNDS = 2;
const JOBS_PER_WINDOW = 3;
const WINDOWS = 5;
const WINDOW_STEPS = 10_000;
const GOAL_AHEAD_STUDS = 80;
const GOAL_OFF_LATTICE_STUDS = 1;
const HALF_TURN = 8;
const NO_OWNER = -1;
const NO_ALGEBRAIC_RUN = { run: null, fewestPieces: 1, withinTurns: [] };

function youngUsed(spaces: ReadonlyArray<HeapSpaceStatistics>): number {
  let bytes = 0;
  for (const space of spaces) {
    if (YOUNG_GENERATION.has(space.spaceName)) bytes += space.spaceUsedSize;
  }
  return bytes;
}

function youngBytes(): number {
  let bytes = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (YOUNG_GENERATION.has(space.space_name)) bytes += space.space_used_size;
  }
  return bytes;
}

function youngAllocatedBy(run: () => void): number {
  const profiler = new GCProfiler();
  profiler.start();
  const before = youngBytes();
  run();
  const after = youngBytes();
  const collections: GCProfilerResult["statistics"] = profiler.stop().statistics;
  let bytes = 0;
  let segmentStart = before;
  for (const collection of collections) {
    bytes += youngUsed(collection.beforeGC.heapSpaceStatistics) - segmentStart;
    segmentStart = youngUsed(collection.afterGC.heapSpaceStatistics);
  }
  return bytes + after - segmentStart;
}

function studPose(xStuds: number, zStuds: number, heading: number): Pose16 {
  return pose16(zeta16([BigInt(xStuds), 0n, 0n, 0n, BigInt(zStuds), 0n, 0n, 0n]), heading);
}

async function trackKitOutlines(): Promise<KitOutlines> {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  const bundle = await container
    .get(PART_BUNDLE_LOADER)
    .load("standard", (part) => part.role === "track");
  const drawing = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const parts = drawing.kitParts();
  return new KitOutlines(drawing.kit, (piece) => {
    const part = parts.find((kitPart) => kitPart.piece.id === piece.id);
    if (!part) throw new Error(`${piece.id} is not in the drawing kit`);
    return part.outline;
  });
}

it("steps a pending layout module closure search a frame at a time without allocating, with inlining off", async () => {
  const collect = globalThis.gc;
  const missing = ALLOCATION_FLAGS.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${ALLOCATION_FLAGS.join(" ")}; missing ${missing.join(" ") || "gc"}`,
    );
  }
  const outlines = await trackKitOutlines();
  const search = new KernelClearClosure(kernel);
  const site: ClosureSite = {
    clearance: new TrackClearance(),
    support: { studlessTops: new TrackClearance(), supported: () => true },
    outlines,
    startOwner: NO_OWNER,
    goalOwner: NO_OWNER,
  };
  const start = studPose(0, 0, 0);
  const goal = studPose(GOAL_AHEAD_STUDS, GOAL_OFF_LATTICE_STUDS, HALF_TURN);
  const begun = (): ClearClosureJob => {
    const job = search.begin(outlines.kit, start, goal, site, NO_ALGEBRAIC_RUN);
    if (job.advance(STEP_WORK) !== null) throw new Error("the search settled on its first step");
    return job;
  };
  let jobs: ClearClosureJob[] = [];
  let current = 0;
  const step = (): boolean => {
    const job = jobs[current];
    if (job && job.advance(STEP_WORK) !== null) current++;
    return current < JOBS_PER_WINDOW;
  };
  const freshJobs = (): void => {
    for (const job of jobs) job.drop();
    jobs = Array.from({ length: JOBS_PER_WINDOW }, begun);
    current = 0;
  };
  let warmSteps = 0;
  for (let round = 0; round < WARMUP_ROUNDS; round++) {
    freshJobs();
    while (step()) warmSteps++;
  }
  const perStep: number[] = [];
  let ranOut = false;
  for (let window = 0; window < WINDOWS; window++) {
    freshJobs();
    collect();
    const bytes = youngAllocatedBy(() => {
      for (let s = 0; s < WINDOW_STEPS; s++) step();
    });
    ranOut ||= current >= JOBS_PER_WINDOW;
    perStep.push(Math.round(bytes / WINDOW_STEPS));
  }
  freshJobs();
  const bytesPerStep = perStep.toSorted((a, b) => a - b)[Math.floor(WINDOWS / 2)];

  expect(warmSteps).toBeGreaterThan(WARMUP_ROUNDS * WINDOW_STEPS);
  expect({ bytesPerStep, ranOut }).toEqual({ bytesPerStep: 0, ranOut: false });
});
