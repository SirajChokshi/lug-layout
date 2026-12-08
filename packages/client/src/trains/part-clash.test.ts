import { expect, it } from "vitest";
import { PartClash, clashOut, type SolidKernel } from "./part-clash.ts";
import {
  SIDING_AT_JOINT_X,
  SidingAtRun,
  TURNED_ABOUT,
  importedSiding,
  layoutKernel,
} from "./user-siding.test-support.ts";

const PLATE_BESIDE_THE_RAILS = "1 4 160 -8 90 0 0 1 0 1 0 -1 0 0 3021.dat";

it("judges a user's own siding held at the laid straight it joins by the parts' real solids, alike through the layout module, again from its cache, and without the module: its plate resting beside the rails is clear, and turned about, its brick standing on the rails clashes", async () => {
  const siding = await importedSiding(PLATE_BESIDE_THE_RAILS);
  const atRun = new SidingAtRun(siding);
  const judged = (layout: SolidKernel) => {
    const clash = new PartClash(siding.solids, layout);
    const out = clashOut();
    const kinds: string[] = [];
    for (const rot of [0, TURNED_ABOUT, 0, TURNED_ABOUT]) {
      atRun.judge(clash, SIDING_AT_JOINT_X, 0, rot, out);
      kinds.push(out.kind);
    }
    return kinds;
  };

  const module = judged({ kernel: await layoutKernel() });
  const twin = judged({ kernel: null });

  expect({ module, twin }).toEqual({
    module: ["clear", "clash", "clear", "clash"],
    twin: ["clear", "clash", "clear", "clash"],
  });
}, 120_000);
