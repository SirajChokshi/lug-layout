import { expect, it } from "vitest";
import { runWithLateAnswers, type LateRun } from "./plan-late-answers.test-support.ts";

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 100, 1259];

it("shows only true issues of random halls while the layout worker's answers come late, shuffled or not at all, and what a full recheck shows once they are in", async () => {
  const runs: LateRun[] = [];
  for (const seed of SEEDS) runs.push(await runWithLateAnswers(seed));
  const total = (count: (run: LateRun) => number): number =>
    runs.reduce((sum, run) => sum + count(run), 0);

  expect(runs.flatMap((run) => run.mismatches)).toEqual([]);
  expect(total((run) => run.outOfOrder)).toBeGreaterThan(10);
  expect(total((run) => run.changedByAnAnswer)).toBeGreaterThan(50);
  expect(total((run) => run.comparedWhileWaiting)).toBeGreaterThan(100);
  expect(total((run) => run.comparedInFull)).toBeGreaterThan(100);
  expect(total((run) => run.restarts)).toBeGreaterThan(5);
});
