import type { LayoutRequest, RunFrameInput, RunScene } from "@brr/domain";
import type { RpcPort } from "@brr/rpc";
import { Container } from "inversify";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { layoutEngine, loopbackLayout } from "../layout/layout-module.test-support.ts";
import { LAYOUT_LINK } from "../tokens.ts";
import { runJudge } from "./run-frame-judge.ts";

async function judgeWith(
  failures: number,
): Promise<{ starts: () => number; requests: () => number }> {
  let requests = 0;
  const loopback = loopbackLayout();
  let starts = 0;
  const startLayoutWorker = (): RpcPort => {
    const port = loopback.start();
    const failing = ++starts <= failures;
    let failure: ((reason: string) => void) | null = null;
    return {
      postMessage: (message, transfer) => {
        const body = (message as { readonly body?: LayoutRequest }).body;
        if (body?.kind === "engine" && body.call.op === "runFrameJudge") {
          requests++;
          if (failing) {
            queueMicrotask(() => failure?.("the layout worker stopped"));
            return;
          }
        }
        port.postMessage(message, transfer);
      },
      addEventListener: (type, listener) => port.addEventListener(type, listener),
      onFailure: (listener) => {
        failure = listener;
      },
    };
  };
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
      startLayoutWorker,
      layoutDrive: loopback.drive,
    }),
  );
  runJudge.prepare(container.get(LAYOUT_LINK));
  return { starts: () => starts, requests: () => requests };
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

it("answers a question again with a new layout worker when the first one stops", async () => {
  const workers = await judgeWith(1);
  const asked = question();
  asked();
  expect(runJudge.busy()).toBe(true);
  await vi.waitFor(() => expect(runJudge.busy()).toBe(false));
  expect(asked()).not.toBeNull();
  expect(workers.starts()).toBe(2);
});

it("stops waiting for a question two layout workers in a row stopped on, and answers the next one", async () => {
  const workers = await judgeWith(2);
  const lost = question();
  lost();
  expect(runJudge.busy()).toBe(true);
  await vi.waitFor(() => expect(runJudge.busy()).toBe(false));
  expect(workers.requests()).toBe(2);
  expect(lost()).toBeNull();

  const next = question();
  next();
  await vi.waitFor(() => expect(next()).not.toBeNull());
  expect(runJudge.busy()).toBe(false);
  expect(workers.starts()).toBe(3);
});
