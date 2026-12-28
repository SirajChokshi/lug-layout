import { allocationSession } from "@brr/config/allocation";
import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { KitOutlines, TrackClearance, type ClearClosureJob, type ClosureSite } from "@brr/domain";
import { pose16, zeta16, type Pose16 } from "@brr/math";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { workerTrackKernel } from "../layout/layout-module.test-support.ts";
import { ColorTable } from "../scene/viewer-scene.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { TrackDrawing } from "./track-drawing.ts";

const onKernel = await workerTrackKernel();

const STEP_WORK = 1;
const WARMUP_ROUNDS = 2;
const JOBS_PER_WINDOW = 3;
const WINDOWS = 5;
const BUDGET_MS = 60_000;
const WINDOW_STEPS = 10_000;
const GOAL_AHEAD_STUDS = 80;
const GOAL_OFF_LATTICE_STUDS = 1;
const HALF_TURN = 8;
const NO_OWNER = -1;
const NO_ALGEBRAIC_RUN = { run: null, fewestPieces: 1, withinTurns: [] };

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
  const drawing = new TrackDrawing(
    bundle,
    bundle.parts,
    new ColorTable(bundle),
    onKernel[0],
    onKernel[1],
  );
  const parts = drawing.kitParts();
  return new KitOutlines(drawing.kit, (piece) => {
    const part = parts.find((kitPart) => kitPart.piece.id === piece.id);
    if (!part) throw new Error(`${piece.id} is not in the drawing kit`);
    return part.outline;
  });
}

it("steps a pending layout module closure search a frame at a time without allocating, with inlining off", async () => {
  const outlines = await trackKitOutlines();
  const search = onKernel[1]();
  const site: ClosureSite = {
    clearance: new TrackClearance(),
    support: { studlessTops: new TrackClearance(), supported: () => true },
    outlines,
    startOwner: NO_OWNER,
    goalOwner: NO_OWNER,
  };
  let searches = 0;
  const begun = (): ClearClosureJob => {
    const z = searches++;
    const start = studPose(0, z, 0);
    const goal = studPose(GOAL_AHEAD_STUDS, z + GOAL_OFF_LATTICE_STUDS, HALF_TURN);
    const job = search.begin(outlines.kit, start, goal, site, NO_ALGEBRAIC_RUN);
    if (job.advance(STEP_WORK) !== null) throw new Error("the search settled on its first step");
    return job;
  };
  let jobs: ClearClosureJob[] = [];
  let current = 0;
  const ranOut = (): boolean => current >= JOBS_PER_WINDOW;
  const session = allocationSession(
    () => {
      const job = jobs[current];
      if (job && job.advance(STEP_WORK) !== null) current++;
    },
    { windowCalls: WINDOW_STEPS, budgetMs: BUDGET_MS },
  );
  const freshJobs = (): void => {
    for (const job of jobs) job.drop();
    jobs = Array.from({ length: JOBS_PER_WINDOW }, begun);
    current = 0;
  };
  for (let round = 0; round < WARMUP_ROUNDS; round++) {
    freshJobs();
    while (!ranOut()) session.call();
  }
  const warmSteps = session.calls;
  const windows: Array<{ bytesPerStep: number; ranOut: boolean }> = [];
  for (let window = 0; window < WINDOWS; window++) {
    freshJobs();
    const stop = session.startAllocationWindow();
    for (let s = 0; s < WINDOW_STEPS; s++) session.call();
    windows.push({ bytesPerStep: Math.round(stop().young / WINDOW_STEPS), ranOut: ranOut() });
  }
  freshJobs();

  expect(warmSteps).toBeGreaterThan(WARMUP_ROUNDS * WINDOW_STEPS);
  expect(windows).toEqual(
    Array.from({ length: WINDOWS }, () => ({ bytesPerStep: 0, ranOut: false })),
  );
});
