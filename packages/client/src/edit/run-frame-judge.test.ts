import type { RunFrameInput, RunScene } from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { expect, it, vi } from "vitest";
import { inProcessPlanWorker, runJudge } from "./run-frame-judge.ts";

const ONE_TABLE: RunScene = {
  tables: Float64Array.of(-800, -400, 800, 400),
  reachLdu: 0,
  seams: new Float64Array(0),
};
const NO_RUNS_ON_AN_EMPTY_BODY: RunFrameInput = {
  frame: new Float64Array(9),
  runs: Float64Array.of(0),
  body: Float64Array.of(1, 0, 0, 0),
  bodyRevision: 0,
};

it("asks for the plan module again after a download that failed, and leaves the runs unjudged until it has it", async () => {
  const bytes = await engineModuleBytes("plan");
  const engine = vi
    .fn<() => Promise<WebAssembly.Module>>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockImplementation(() => WebAssembly.compile(bytes));
  runJudge.prepare(() => ({ port: inProcessPlanWorker(), engine }));
  const runs = runJudge.lookup(NO_RUNS_ON_AN_EMPTY_BODY);

  expect(runs.verdict(ONE_TABLE, [])).toBeNull();
  await vi.waitFor(() => expect(runJudge.busy()).toBe(false));
  expect(runJudge.revision()).toBe(0);

  expect(runs.verdict(ONE_TABLE, [])).toBeNull();
  await vi.waitFor(() => expect(runJudge.revision()).toBe(1));
  expect(runs.verdict(ONE_TABLE, [])).toMatchObject({ offTables: 0, seams: [] });
});
