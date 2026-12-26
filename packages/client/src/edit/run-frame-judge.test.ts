import type { RunFrameInput, RunScene } from "@brr/domain";
import { Container } from "inversify";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { bindTestLayoutLoader } from "../layout/layout-module.test-support.ts";
import { LAYOUT_LINK } from "../tokens.ts";
import { runJudge } from "./run-frame-judge.ts";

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

it("stops waiting for a question the layout worker failed on, and answers the next one", async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  bindTestLayoutLoader(container);
  const layout = container.get(LAYOUT_LINK);
  let asks = 0;
  runJudge.prepare({
    runFrameJudge: (input) =>
      ++asks === 1
        ? Promise.reject(new Error("the layout worker stopped"))
        : layout.runFrameJudge(input),
  });

  const lost = question();
  lost();
  expect(runJudge.busy()).toBe(true);
  await vi.waitFor(() => expect(runJudge.busy()).toBe(false));
  expect(lost()).toBeNull();

  const next = question();
  await vi.waitFor(() => expect(next()).not.toBeNull());
  expect(runJudge.busy()).toBe(false);
});
