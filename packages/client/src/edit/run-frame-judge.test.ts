import type { RunFrameInput, RunScene } from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { expect, it, vi } from "vitest";
import { inProcessPlanWorker, runJudge, type PlanWorkerPort } from "./run-frame-judge.ts";

function stoppedPlanWorker(): PlanWorkerPort {
  const { port1, port2 } = new MessageChannel();
  port1.addEventListener("message", () => port2.dispatchEvent(new Event("error")));
  port1.start();
  return port2;
}

function question(): () => unknown {
  const input: RunFrameInput = {
    frame: new Float64Array(8),
    runs: Float64Array.of(0),
    body: Float64Array.of(0),
    bodyRevision: 0,
  };
  const scene: RunScene = {
    tables: Float64Array.of(0, 0, 1920, 960),
    reachLdu: 0,
    seams: new Float64Array(0),
  };
  const lookup = runJudge.lookup(input);
  return () => lookup.verdict(scene, []);
}

it("stops waiting for a question two plan workers in a row stopped on, and answers the next one once a worker runs", async () => {
  const layout = engineModuleBytes("layout").then((bytes) => new WebAssembly.Module(bytes));
  let starts = 0;
  runJudge.prepare(() => ({
    port: ++starts <= 3 ? stoppedPlanWorker() : inProcessPlanWorker(),
    layout,
  }));

  const lost = question();
  lost();
  expect(runJudge.busy()).toBe(true);
  await vi.waitFor(() => expect(runJudge.busy()).toBe(false));
  expect(lost()).toBeNull();
  expect(starts).toBe(2);

  const next = question();
  await vi.waitFor(() => expect(next()).not.toBeNull());
  expect(runJudge.busy()).toBe(false);
  expect(starts).toBe(4);
});
