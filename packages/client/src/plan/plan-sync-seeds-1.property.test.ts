import { expect, it } from "vitest";
import {
  lcg,
  Pair,
  runSeed,
  runsJoinedAndSplitAcrossASeam,
  seamHeadline,
  withPlan,
} from "./plan-sync.test-support.ts";

const FIRST_SEED = 1;
const SEEDS = 6;
const SWEEP_TIMEOUT_MS = 120_000;

it(
  "matches today's full recompute after every edit for seeds 1–6, with every mandatory case hit",
  () => {
    const results = Array.from({ length: SEEDS }, (_, i) => runSeed(FIRST_SEED + i));
    expect(results.flatMap((r) => r.mismatches)).toEqual([]);
    expect(results.flatMap((r) => r.missed)).toEqual([]);
  },
  SWEEP_TIMEOUT_MS,
);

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

it("rewrites only the run labels of two runs crossing a seam out of step, joining their seam rows' moves into one body and splitting them again, shows the joined rows without their moves until something reads them, and matches today's full recompute after each", () => {
  const pair = new Pair(8, lcg(8));
  const { apart, shownOnJoining, joined, split } = runsJoinedAndSplitAcrossASeam(pair);
  pair.compare();

  expect(pair.mismatchList).toEqual([]);
  expect(apart).toHaveLength(2);
  expect({
    joined: joined.every((row) => !apart.includes(row)),
    shownOnJoining,
    movesRead: joined.every((row, k) => row !== shownOnJoining[k]),
    split,
  }).toEqual({
    joined: true,
    shownOnJoining: joined.map(seamHeadline),
    movesRead: true,
    split: apart,
  });
});
