import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { afterEach, expect, it, vi } from "vitest";
import { EditorFrameLoop } from "./editor-frame-loop.ts";

const WHOLE_CLOCK_ORIGIN_MS = 1000;
const BOXED_CLOCK_ORIGIN_MS = 1000.5;
const STATS_INTERVAL_MS = 500;
const PUBLISHING_TICK_MS = 16;
const FRAMES_PER_PUBLICATION = Math.ceil(STATS_INTERVAL_MS / PUBLISHING_TICK_MS);
const WINDOW_FRAMES = 32 * FRAMES_PER_PUBLICATION;
const PUBLICATIONS_PER_WINDOW = WINDOW_FRAMES / FRAMES_PER_PUBLICATION;
const CLOCK_READ_BYTES = 16;
const PUBLICATION_BYTES = 120;
const GATE_WARM_WINDOWS = 8;
const GATE_WINDOWS = 20;
const GATE_CONFIRM_FRAMES = 400_000;
const COST_WARM_WINDOWS = 150;
const COST_WINDOWS = 10;
const RAF_TIMESTAMP = 0;
const CANVAS = { clientWidth: 640, clientHeight: 480 } as unknown as HTMLCanvasElement;

interface StartedLoop {
  readonly failures: ReadonlyArray<unknown>;
  publications(): number;
  wholeClockFrame(): void;
  boxedClockFrame(): void;
  publishingFrame(): void;
}

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(performance, "now");
});

function nothing(): void {}

function windowsOf(windows: number, young: number): ReadonlyArray<HeapAllocation> {
  return Array.from({ length: windows }, () => ({ young, old: 0, collections: 0 }));
}

async function startedLoop(): Promise<StartedLoop> {
  let originMs = WHOLE_CLOCK_ORIGIN_MS;
  let elapsedMs = 0;
  Object.defineProperty(performance, "now", {
    configurable: true,
    value: () => originMs + elapsedMs,
  });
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
      waitForGpu: async () => {},
    },
    { frame: nothing, resize: nothing },
    { pollCamera: nothing },
    { refresh: nothing },
    { refresh: nothing },
    { refresh: nothing },
  );
  let publications = 0;
  loop.subscribeStats(() => {
    publications++;
  });
  const failures: unknown[] = [];
  loop.start(CANVAS, { pixelRatio: 1 }, (error) => failures.push(error));
  const scheduledStep = (): FrameRequestCallback => {
    const step = scheduled;
    if (!step) throw new Error("no frame is scheduled");
    return step;
  };
  scheduledStep()(RAF_TIMESTAMP);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const step = scheduledStep();
  return {
    failures,
    publications: () => publications,
    wholeClockFrame: () => {
      originMs = WHOLE_CLOCK_ORIGIN_MS;
      step(RAF_TIMESTAMP);
    },
    boxedClockFrame: () => {
      originMs = BOXED_CLOCK_ORIGIN_MS;
      step(RAF_TIMESTAMP);
    },
    publishingFrame: () => {
      originMs = WHOLE_CLOCK_ORIGIN_MS;
      elapsedMs += PUBLISHING_TICK_MS;
      step(RAF_TIMESTAMP);
    },
  };
}

it("runs a frame building nothing in either generation on a whole-number clock, held for 400,000 more frames after it settles, so a leak however rare in that span reads as bytes: the frame loop's own step through the shared allocation probe, with inlining off", async () => {
  const loop = await startedLoop();
  const publishedBefore = loop.publications();
  const frames = allocationWindows(loop.wholeClockFrame, {
    windowCalls: WINDOW_FRAMES,
    warmWindows: GATE_WARM_WINDOWS,
    windows: GATE_WINDOWS,
    confirmCalls: GATE_CONFIRM_FRAMES,
  });

  expect({
    failures: loop.failures,
    published: loop.publications() - publishedBefore,
    frames,
  }).toEqual({
    failures: [],
    published: 0,
    frames: windowsOf(GATE_WINDOWS, 0),
  });
}, 240_000);

it("costs a frame exactly its one clock read on a clock that boxes each read like performance.now(), and each stats publication exactly its stats object, in raw windows of 1,024 frames after 150 warm windows, through the shared allocation probe with inlining off", async () => {
  const loop = await startedLoop();
  const boxedFrames = allocationWindows(loop.boxedClockFrame, {
    windowCalls: WINDOW_FRAMES,
    warmWindows: COST_WARM_WINDOWS,
    windows: COST_WINDOWS,
  });
  const publishingFrames = allocationWindows(loop.publishingFrame, {
    windowCalls: WINDOW_FRAMES,
    warmWindows: COST_WARM_WINDOWS,
    windows: COST_WINDOWS,
  });
  const publishedBefore = loop.publications();
  for (let frame = 0; frame < WINDOW_FRAMES; frame++) loop.publishingFrame();
  const publishedInWindow = loop.publications() - publishedBefore;
  for (let frame = 0; frame < WINDOW_FRAMES; frame++) loop.boxedClockFrame();

  expect({
    failures: loop.failures,
    publishedInWindow,
    publishedOnBoxedFrames: loop.publications() - publishedBefore - publishedInWindow,
    boxedFrames,
    publishingFrames,
  }).toEqual({
    failures: [],
    publishedInWindow: PUBLICATIONS_PER_WINDOW,
    publishedOnBoxedFrames: 0,
    boxedFrames: windowsOf(COST_WINDOWS, WINDOW_FRAMES * CLOCK_READ_BYTES),
    publishingFrames: windowsOf(COST_WINDOWS, PUBLICATIONS_PER_WINDOW * PUBLICATION_BYTES),
  });
}, 240_000);
