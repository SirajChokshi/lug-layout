import { measureSteady } from "@brr/config/allocation";
import { expect, it } from "vitest";
import { PartClash, clashOut } from "./part-clash.ts";
import {
  SIDING_AT_JOINT_X,
  SidingAtRun,
  TURNED_ABOUT,
  importedSiding,
} from "./user-siding.test-support.ts";
import { layoutKernelForTests } from "../layout/layout-module.test-support.ts";

const ONE_BY_ONE_PLATE_BESIDE_THE_RAILS = "1 4 180 -8 88 1 0 0 0 1 0 0 0 1 3024.dat";
const POSES_ACROSS_LDU = 320;
const POSES_DEEP_LDU = 160;
const POSES = POSES_ACROSS_LDU * POSES_DEEP_LDU;
const WINDOW_ROUNDS = 200;
const WARM_WINDOWS = 20;
const MAX_WINDOWS = 1_000;
const CONFIRM_ROUNDS = 60_000;
const BUDGET_MS = 200_000;

it("judges a user's siding against the laid straight it joins through the layout module, on poses no recent round has seen and on one it has judged before, allocating nothing in either generation for 60,000 rounds once warm over every pose, with inlining off", async () => {
  const siding = await importedSiding(ONE_BY_ONE_PLATE_BESIDE_THE_RAILS);
  const atRun = new SidingAtRun(siding);
  const clash = new PartClash(siding.solids, { kernel: await layoutKernelForTests() });
  const out = clashOut();
  const across = new Int32Array(POSES);
  const deep = new Int32Array(POSES);
  for (let pose = 0; pose < POSES; pose++) {
    across[pose] = SIDING_AT_JOINT_X + (pose % POSES_ACROSS_LDU);
    deep[pose] = Math.floor(pose / POSES_ACROSS_LDU) - POSES_DEEP_LDU / 2;
  }
  let clashes = 0;
  let clears = 0;
  let next = 0;
  const round = (): void => {
    const x = across[next] ?? 0;
    const z = deep[next] ?? 0;
    next = (next + 1) % POSES;
    atRun.judge(clash, x, z, 0, out);
    clashes += Number(out.kind === "clash");
    atRun.judge(clash, x, z, TURNED_ABOUT, out);
    clashes += Number(out.kind === "clash");
    atRun.judge(clash, SIDING_AT_JOINT_X, 0, 0, out);
    clears += Number(out.kind === "clear");
  };
  for (let pose = 0; pose < POSES; pose++) round();

  const perRound = measureSteady(round, {
    windowCalls: WINDOW_ROUNDS,
    warmWindows: WARM_WINDOWS,
    maxWindows: MAX_WINDOWS,
    budgetMs: BUDGET_MS,
    confirmCalls: CONFIRM_ROUNDS,
  });

  expect({
    perRound,
    judged: {
      clashes: clashes > POSES / 10,
      clears: clears > POSES,
    },
  }).toEqual({ perRound: { young: 0, old: 0 }, judged: { clashes: true, clears: true } });
}, 240_000);
