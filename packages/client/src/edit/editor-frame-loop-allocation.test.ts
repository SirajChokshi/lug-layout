import { afterEach, expect, it, vi } from "vitest";
import { EditorFrameLoop } from "./editor-frame-loop.ts";
import { youngAllocatedBy } from "./young-allocation.test-support.ts";

const NO_INLINING: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];
const WARM_FRAMES = 20_000;
const WINDOW_FRAMES = 10_000;
const MIN_WINDOWS = 10;
const MAX_WINDOWS = 400;
const STATS_PUBLICATIONS = 3;
const RAF_TIMESTAMP = 0;
const CANVAS = { clientWidth: 640, clientHeight: 480 } as unknown as HTMLCanvasElement;

afterEach(() => {
  vi.unstubAllGlobals();
});

function collectOrThrow(): () => void {
  const collect = globalThis.gc;
  const missing = NO_INLINING.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${[...missing, ...(collect ? [] : ["--expose-gc"])].join(" and ")}`,
    );
  }
  return collect;
}

function nothing(): void {}

async function idle(): Promise<void> {}

function macrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function bytesPerFrameApart(frameBytes: number, readBytes: number): number {
  return Math.round(Math.abs(frameBytes - readBytes) / WINDOW_FRAMES);
}

function clockReads(reads: number): void {
  for (let read = 0; read < reads; read++) performance.now();
}

it("runs a frame on the real clock building nothing beyond its own clock read, in every window before, across and after its stats publications, with inlining off", async () => {
  const collect = collectOrThrow();
  let scheduled: FrameRequestCallback | null = null;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    scheduled = callback;
    return 1;
  });
  const loop = new EditorFrameLoop(
    {
      resize: nothing,
      forceTier: nothing,
      needsFrame: () => false,
      renderFrame: nothing,
      waitForGpu: idle,
    },
    { frame: nothing, resize: nothing },
    { pollCamera: nothing },
    { refresh: nothing },
  );
  let publications = 0;
  loop.subscribeStats(() => {
    publications++;
  });
  const failures: unknown[] = [];
  loop.start(CANVAS, (error) => failures.push(error));
  const scheduledStep = (): FrameRequestCallback => {
    const step = scheduled;
    if (!step) throw new Error("no frame is scheduled");
    return step;
  };
  scheduledStep()(RAF_TIMESTAMP);
  await macrotask();
  const step = scheduledStep();
  const frames = (count: number): void => {
    for (let frame = 0; frame < count; frame++) step(RAF_TIMESTAMP);
  };
  frames(WARM_FRAMES);
  clockReads(WARM_FRAMES);
  const extraBytesPerFrame: number[] = [];
  for (let window = 0; window < MAX_WINDOWS; window++) {
    if (window >= MIN_WINDOWS && publications >= STATS_PUBLICATIONS) break;
    collect();
    const frameBytes = youngAllocatedBy(() => frames(WINDOW_FRAMES)).bytes;
    collect();
    const readBytes = youngAllocatedBy(() => clockReads(WINDOW_FRAMES)).bytes;
    extraBytesPerFrame.push(bytesPerFrameApart(frameBytes, readBytes));
  }

  expect({
    failures,
    publishedEnough: publications >= STATS_PUBLICATIONS,
    extraBytesPerFrame,
  }).toEqual({
    failures: [],
    publishedEnough: true,
    extraBytesPerFrame: extraBytesPerFrame.map(() => 0),
  });
}, 240_000);
