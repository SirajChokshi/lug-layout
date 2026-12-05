import { expect, it } from "vitest";
import {
  allocationWindows,
  missingMeasuringFlags,
  type HeapAllocation,
} from "../edit/heap-allocation.test-support.ts";
import { PartClash, clashOut } from "./part-clash.ts";
import {
  SIDING_AT_JOINT_X,
  SidingAtRun,
  TURNED_ABOUT,
  importedSiding,
  layoutKernel,
} from "./user-siding.test-support.ts";

const ONE_BY_ONE_PLATE_BESIDE_THE_RAILS = "1 4 180 -8 88 1 0 0 0 1 0 0 0 1 3024.dat";
const UNSEEN_ACROSS_LDU = 320;
const UNSEEN_DEEP_LDU = 160;
const WINDOW_ROUNDS = 200;
const WARM_WINDOWS = 20;
const WINDOWS = 5;
const ALLOCATES_NOTHING: ReadonlyArray<HeapAllocation> = Array.from({ length: WINDOWS }, () => ({
  young: 0,
  old: 0,
  collections: 0,
}));

it("judges a user's siding against the laid straight it joins through the layout module, on poses it has never seen and on one it has judged before, allocating nothing in either generation in every measured window once warm, with inlining off", async () => {
  expect(missingMeasuringFlags()).toEqual([]);
  const siding = await importedSiding(ONE_BY_ONE_PLATE_BESIDE_THE_RAILS);
  const atRun = new SidingAtRun(siding);
  const clash = new PartClash(siding.solids, { kernel: await layoutKernel() });
  const out = clashOut();
  const seen = { clear: 0, clash: 0, waiting: 0, missing: 0 };
  let unseen = 0;
  const round = (): void => {
    const across = SIDING_AT_JOINT_X + (unseen % UNSEEN_ACROSS_LDU);
    const deep = (Math.floor(unseen / UNSEEN_ACROSS_LDU) % UNSEEN_DEEP_LDU) - UNSEEN_DEEP_LDU / 2;
    unseen++;
    atRun.judge(clash, across, deep, 0, out);
    seen[out.kind]++;
    atRun.judge(clash, across, deep, TURNED_ABOUT, out);
    seen[out.kind]++;
    atRun.judge(clash, SIDING_AT_JOINT_X, 0, 0, out);
    seen[out.kind]++;
  };

  const windows = allocationWindows(round, {
    windowCalls: WINDOW_ROUNDS,
    warmWindows: WARM_WINDOWS,
    windows: WINDOWS,
  });

  expect({
    windows,
    neverRepeated: unseen <= UNSEEN_ACROSS_LDU * UNSEEN_DEEP_LDU,
    judged: { clash: seen.clash > unseen / 10, clear: seen.clear > unseen },
  }).toEqual({
    windows: ALLOCATES_NOTHING,
    neverRepeated: true,
    judged: { clash: true, clear: true },
  });
}, 240_000);
