import { expect, it } from "vitest";
import { PartClash, clashOut } from "./part-clash.ts";
import {
  SIDING_AT_JOINT_X,
  SidingAtRun,
  TURNED_ABOUT,
  importedSiding,
} from "./user-siding.test-support.ts";
import { layoutKernelForTests } from "../layout/layout-module.test-support.ts";

const PLATE_BESIDE_THE_RAILS = "1 4 160 -8 90 0 0 1 0 1 0 -1 0 0 3021.dat";

it("judges a user's own siding held at the laid straight it joins by the parts' real solids through the layout module, and again from its cache: its plate resting beside the rails is clear, and turned about, its brick standing on the rails clashes", async () => {
  const siding = await importedSiding(PLATE_BESIDE_THE_RAILS);
  const atRun = new SidingAtRun(siding);
  const clash = new PartClash(siding.solids, { kernel: await layoutKernelForTests() });
  const out = clashOut();
  const kinds: string[] = [];
  for (const rot of [0, TURNED_ABOUT, 0, TURNED_ABOUT]) {
    atRun.judge(clash, SIDING_AT_JOINT_X, 0, rot, out);
    kinds.push(out.kind);
  }

  expect(kinds).toEqual(["clear", "clash", "clear", "clash"]);
}, 120_000);
