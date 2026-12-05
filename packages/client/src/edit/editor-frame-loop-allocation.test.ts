import { GCProfiler, getHeapSpaceStatistics, type HeapSpaceStatistics } from "node:v8";
import { afterEach, expect, it, vi } from "vitest";
import { EditorFrameLoop } from "./editor-frame-loop.ts";

const NO_INLINING: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];
const YOUNG_SPACES: ReadonlySet<string> = new Set(["new_space", "new_large_object_space"]);
const OLD_SPACES: ReadonlySet<string> = new Set(["old_space", "large_object_space"]);
const WHOLE_CLOCK_ORIGIN_MS = 1000;
const BOXED_CLOCK_ORIGIN_MS = 1000.5;
const STATS_INTERVAL_MS = 500;
const PUBLISHING_TICK_MS = 16;
const FRAMES_PER_PUBLICATION = Math.ceil(STATS_INTERVAL_MS / PUBLISHING_TICK_MS);
const WINDOW_FRAMES = 32 * FRAMES_PER_PUBLICATION;
const PUBLICATIONS_PER_WINDOW = WINDOW_FRAMES / FRAMES_PER_PUBLICATION;
const CLOCK_READ_BYTES = 16;
const PUBLICATION_BYTES = 120;
const WARM_WINDOWS = 8;
const PROBE_WARM_BRACKETS = 4_000;
const PROBE_SETTLE_WINDOWS = 64;
const SETTLE_PAIRS = 64;
const SETTLED_REPEATS = 4;
const MEASURED_PAIRS = 10;
const RAF_TIMESTAMP = 0;
const CANVAS = { clientWidth: 640, clientHeight: 480 } as unknown as HTMLCanvasElement;

interface Generations {
  readonly young: number;
  readonly old: number;
}

interface WindowReading extends Generations {
  readonly collections: number;
}

interface WindowPair {
  readonly steady: WindowReading;
  readonly publishing: WindowReading;
}

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(performance, "now");
});

function minorCollectionOrThrow(): () => void {
  const collect = globalThis.gc;
  const missing = NO_INLINING.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${[...missing, ...(collect ? [] : ["--expose-gc"])].join(" and ")}`,
    );
  }
  return () => collect({ type: "minor" });
}

function liveGenerations(): Generations {
  let young = 0;
  let old = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (YOUNG_SPACES.has(space.space_name)) young += space.space_used_size;
    else if (OLD_SPACES.has(space.space_name)) old += space.space_used_size;
  }
  return { young, old };
}

function generationsAt(spaces: ReadonlyArray<HeapSpaceStatistics>): Generations {
  let young = 0;
  let old = 0;
  for (const space of spaces) {
    if (YOUNG_SPACES.has(space.spaceName)) young += space.spaceUsedSize;
    else if (OLD_SPACES.has(space.spaceName)) old += space.spaceUsedSize;
  }
  return { young, old };
}

function allocatedBy(run: () => void): WindowReading {
  const profiler = new GCProfiler();
  profiler.start();
  const before = liveGenerations();
  run();
  const after = liveGenerations();
  const { statistics } = profiler.stop();
  let young = 0;
  let old = 0;
  let segmentStart = before;
  for (const collection of statistics) {
    const atCollection = generationsAt(collection.beforeGC.heapSpaceStatistics);
    young += atCollection.young - segmentStart.young;
    old += atCollection.old - segmentStart.old;
    segmentStart = generationsAt(collection.afterGC.heapSpaceStatistics);
  }
  return {
    young: young + after.young - segmentStart.young,
    old: old + after.old - segmentStart.old,
    collections: statistics.length,
  };
}

function nothing(): void {}

function nothingElse(): void {}

function sameQuietReading(a: WindowReading, b: WindowReading): boolean {
  return a.collections === 0 && b.collections === 0 && a.young === b.young && a.old === b.old;
}

function samePair(a: WindowPair, b: WindowPair): boolean {
  return sameQuietReading(a.steady, b.steady) && sameQuietReading(a.publishing, b.publishing);
}

function probeOverhead(minorCollection: () => void): Generations {
  for (let bracket = 0; bracket < PROBE_WARM_BRACKETS; bracket += 2) {
    allocatedBy(nothing);
    allocatedBy(nothingElse);
  }
  const readings: WindowReading[] = [];
  for (let window = 0; window < PROBE_SETTLE_WINDOWS; window++) {
    minorCollection();
    const reading = allocatedBy(nothing);
    const previous = readings.at(-1);
    if (previous && sameQuietReading(previous, reading)) return reading;
    readings.push(reading);
  }
  throw new Error(
    `the probe's own allocation never read the same twice within ${PROBE_SETTLE_WINDOWS} empty windows: ${JSON.stringify(readings)}`,
  );
}

it("runs a frame building nothing in either generation but its one clock read, and each stats publication only its stats object, in raw windows of 1,024 frames on a clock that boxes each read like performance.now(), with inlining off", async () => {
  const minorCollection = minorCollectionOrThrow();
  let originMs = BOXED_CLOCK_ORIGIN_MS;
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
  await new Promise((resolve) => setTimeout(resolve, 0));
  const step = scheduledStep();
  const steadyWindow = (): void => {
    originMs = BOXED_CLOCK_ORIGIN_MS;
    for (let frame = 0; frame < WINDOW_FRAMES; frame++) step(RAF_TIMESTAMP);
  };
  const publishingWindow = (): void => {
    originMs = WHOLE_CLOCK_ORIGIN_MS;
    for (let frame = 0; frame < WINDOW_FRAMES; frame++) {
      elapsedMs += PUBLISHING_TICK_MS;
      step(RAF_TIMESTAMP);
    }
  };
  for (let window = 0; window < WARM_WINDOWS; window++) {
    publishingWindow();
    steadyWindow();
  }
  const overhead = probeOverhead(minorCollection);
  const reading = (window: () => void): WindowReading => {
    minorCollection();
    const { young, old, collections } = allocatedBy(window);
    return { young: young - overhead.young, old: old - overhead.old, collections };
  };
  const pair = (): WindowPair => ({
    steady: reading(steadyWindow),
    publishing: reading(publishingWindow),
  });
  const settling: WindowPair[] = [];
  let repeats = 0;
  while (repeats < SETTLED_REPEATS && settling.length < SETTLE_PAIRS) {
    const next = pair();
    const previous = settling.at(-1);
    repeats = previous && samePair(previous, next) ? repeats + 1 : 1;
    settling.push(next);
  }
  const publishedBefore = publications;
  const measured: WindowPair[] = [];
  for (let window = 0; window < MEASURED_PAIRS; window++) measured.push(pair());

  expect({
    failures,
    publications: publications - publishedBefore,
    measured,
  }).toEqual({
    failures: [],
    publications: MEASURED_PAIRS * PUBLICATIONS_PER_WINDOW,
    measured: measured.map(() => ({
      steady: { young: WINDOW_FRAMES * CLOCK_READ_BYTES, old: 0, collections: 0 },
      publishing: { young: PUBLICATIONS_PER_WINDOW * PUBLICATION_BYTES, old: 0, collections: 0 },
    })),
  });
}, 240_000);
