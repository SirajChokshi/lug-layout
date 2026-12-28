import { FACT_FLAGS } from "@brr/domain";
import { expect, it } from "vitest";
import type { SupportVerdicts } from "./plan-service.ts";
import {
  lcg,
  moduleJoinedToARunAcrossASeam,
  Pair,
  runsJoinedAndSplitAcrossASeam,
  withPlan,
} from "./plan-sync.test-support.ts";
import { sweepSeeds } from "./seed-sweep.test-support.ts";

const ALL_HELD: SupportVerdicts = { notHeld: new Set(), unmeasured: new Set() };

sweepSeeds(1);

it("gives today's results for a NaN reach and an infinite reach", () => {
  const pair = new Pair(7, lcg(7));
  const planId = withPlan(pair);
  pair.both((s) =>
    s.addTable(planId, { name: "T", rect: { x: 0, z: 0, width: 600, depth: 600 }, heightMm: 750 }),
  );
  for (let k = 0; k < 12; k++) pair.place();
  for (const reach of [Number.NaN, 4e307, 0]) {
    pair.both((s) => s.updatePlan(planId, { maxOverhangMm: reach }));
    pair.compare();
  }
  expect(pair.mismatchList).toEqual([]);
});

it("flags both rows of a user's pinned pair held only by each other's pin when their rows are added after the pair was found unheld, so a table drawn over them lists both, and matches today's full recompute", () => {
  const pair = new Pair(9, lcg(9));
  pair.both((s) => s.drawTable({ minX: -1280, minZ: -1280, maxX: -640, maxZ: -640 }));
  const pinned = pair.newModel(
    { minX: 640, minY: 32, minZ: 320, maxX: 660, maxY: 56, maxZ: 360 },
    "my-pinned-brick.ldr",
  );
  const hanging = pair.newModel(
    { minX: 660, minY: 32, minZ: 320, maxX: 680, maxY: 56, maxZ: 360 },
    "my-technic-brick.ldr",
  );
  pair.both((s) =>
    s.setUnsupported(ALL_HELD, new Set(), ALL_HELD, new Set([pinned.id, hanging.id])),
  );
  pair.place(pinned);
  pair.place(hanging);
  pair.both((s) => s.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 }));
  pair.compare();
  const planId = pair.planIds()[0] ?? "";

  expect(pair.mismatchList).toEqual([]);
  expect(
    pair.sut
      .issues(planId)
      .filter((issue) => issue.rule === "unsupported")
      .map((issue) => issue.message),
  ).toEqual([
    "my-pinned-brick.ldr (on Table 2, 32 studs from the left and 16 studs from the back) isn't held: what holds it doesn't reach the table.",
    "my-technic-brick.ldr (on Table 2, 33 studs from the left and 16 studs from the back) isn't held: what holds it doesn't reach the table.",
  ]);
});

it("lists a user's pair of track containers held only by each other as not held while their own track's support is still loading, and as not measured yet once that chain reaches the table, and matches today's full recompute", () => {
  const pair = new Pair(10, lcg(10));
  const first = pair.newModel(
    { minX: 640, minY: 32, minZ: 320, maxX: 800, maxY: 56, maxZ: 480 },
    "my-track-container.ldr",
  );
  const second = pair.newModel(
    { minX: 800, minY: 32, minZ: 320, maxX: 960, maxY: 56, maxZ: 480 },
    "my-track-container-2.ldr",
  );
  first.facts[FACT_FLAGS] = 0;
  second.facts[FACT_FLAGS] = 0;
  const loading: SupportVerdicts = {
    notHeld: new Set(),
    unmeasured: new Set([first.id, second.id]),
  };
  pair.both((s) => s.setUnsupported(ALL_HELD, new Set(), loading, new Set([first.id, second.id])));
  pair.place(first);
  pair.place(second);
  pair.both((s) => s.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 }));
  pair.compare();
  const planId = pair.planIds()[0] ?? "";
  const unsupported = (): ReadonlyArray<string> =>
    pair.sut
      .issues(planId)
      .filter((issue) => issue.rule === "unsupported")
      .map((issue) => issue.message);
  const floating = { unsupported: unsupported(), unmeasured: pair.sut.unmeasuredCount(planId) };
  pair.both((s) => s.setUnsupported(ALL_HELD, new Set(), loading, new Set()));
  pair.compare();
  const reached = { unsupported: unsupported(), unmeasured: pair.sut.unmeasuredCount(planId) };

  expect(pair.mismatchList).toEqual([]);
  expect(floating).toEqual({
    unsupported: [
      "my-track-container.ldr (on Table 1, 32 studs from the left and 16 studs from the back) isn't held: what holds it doesn't reach the table.",
      "my-track-container-2.ldr (on Table 1, 40 studs from the left and 16 studs from the back) isn't held: what holds it doesn't reach the table.",
    ],
    unmeasured: 0,
  });
  expect(reached).toEqual({ unsupported: [], unmeasured: 2 });
});

it("rewrites only the run labels of two runs crossing a seam out of step, joining their seam rows' moves into one body and splitting them again, and matches today's full recompute after each", () => {
  const pair = new Pair(8, lcg(8));
  const [apart, joined, split] = runsJoinedAndSplitAcrossASeam(pair);
  pair.compare();

  expect(pair.mismatchList).toEqual([]);
  expect(apart).toHaveLength(2);
  expect({ joined: joined.every((row) => !apart.includes(row)), split }).toEqual({
    joined: true,
    split: apart,
  });
});

it("counts each module joined to a run on its own in the run's moves off a seam while it's there, so none pushes one off its table, says when what's beside one goes along unless it's on the run too, and matches today's full recompute at each step", () => {
  const pair = new Pair(8, lcg(8));
  const moves = moduleJoinedToARunAcrossASeam(pair).map((rows) =>
    rows.map((row) => /Move the whole run.*?\./.exec(row)?.[0]),
  );
  const alone = 'Move the whole run 4 studs toward "Seam 1600" or 12 toward "Seam 0".';
  const joined = 'Move the whole run 4 studs toward "Seam 1600".';

  expect(pair.mismatchList).toEqual([]);
  const besideOne =
    'Move the whole run 4 studs toward "Seam 1600", along with what\'s beside its modules there, or 12 toward "Seam 0".';
  expect(moves).toEqual([
    [alone],
    [joined],
    [alone],
    [joined],
    [joined],
    [joined],
    [besideOne],
    [alone],
  ]);
});
