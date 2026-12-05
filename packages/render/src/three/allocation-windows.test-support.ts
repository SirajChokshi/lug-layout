import { GCProfiler, getHeapSpaceStatistics, type HeapSpaceStatistics } from "node:v8";

const YOUNG_SPACES: ReadonlySet<string> = new Set(["new_space", "new_large_object_space"]);
const OLD_SPACES: ReadonlySet<string> = new Set(["old_space", "large_object_space"]);
const OVERHEAD_PROBE_WINDOWS = 64;
const MEASURING_WARM_BRACKETS = 10_000;
const WINDOW_WARM_CALLS = 4_000;
const MIN_WARM_CALLS = 4_000;
const SETTLING_WINDOWS = 64;
const SETTLED_REPEATS = 4;
const INLINING_OFF: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];

export interface HeapAllocation {
  readonly young: number;
  readonly old: number;
  readonly collections: number;
}

export interface AllocationWindows {
  readonly windowCalls: number;
  readonly warmWindows: number;
  readonly windows: number;
}

interface Generations {
  readonly young: number;
  readonly old: number;
}

type Window = (calls: number) => void;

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

function minorCollection(): void {
  const collect = globalThis.gc;
  if (!collect) throw new Error("run the allocation tests with --expose-gc");
  collect({ type: "minor" });
}

function bracketStart(): () => HeapAllocation {
  const profiler = new GCProfiler();
  profiler.start();
  const before = liveGenerations();
  return () => {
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
  };
}

function allocatedBy(window: Window, calls: number): HeapAllocation {
  const stop = bracketStart();
  window(calls);
  return stop();
}

function describe({ young, old, collections }: HeapAllocation): string {
  const bytes = `${young} young + ${old} old`;
  return collections === 0 ? bytes : `${bytes} (${collections} collections)`;
}

function nothing(): void {}

function nothingElse(): void {}

function probeOverhead(maxWindows: number): Generations {
  for (let bracket = 0; bracket < MEASURING_WARM_BRACKETS; bracket += 2) {
    allocatedBy(nothing, 0);
    allocatedBy(nothingElse, 0);
  }
  const readings: string[] = [];
  let previous: HeapAllocation | null = null;
  for (let window = 0; window < maxWindows; window++) {
    minorCollection();
    const reading = allocatedBy(nothing, 0);
    readings.push(describe(reading));
    const quiet = reading.collections === 0;
    if (quiet && previous && reading.young === previous.young && reading.old === previous.old) {
      return { young: reading.young, old: reading.old };
    }
    previous = quiet ? reading : null;
  }
  throw new Error(
    `the probe's own allocation never read the same twice within ${maxWindows} empty windows: ${readings.join(", ")}`,
  );
}

function requireMeasuringFlags(): void {
  if (!globalThis.gc) throw new Error("run the allocation tests with --expose-gc");
  const missing = INLINING_OFF.filter((flag) => !process.execArgv.includes(flag));
  if (missing.length > 0) throw new Error(`run the allocation tests with ${missing.join(" and ")}`);
}

function requireWarmCalls(windowCalls: number, warmWindows: number): void {
  if (warmWindows * windowCalls >= MIN_WARM_CALLS) return;
  throw new Error(
    `pre-warm at least ${MIN_WARM_CALLS} calls through the window, past TurboFan's tier-up; ${warmWindows} windows of ${windowCalls} calls is ${warmWindows * windowCalls}`,
  );
}

function warmedWindow(run: () => void, windowCalls: number, warmWindows: number): Window {
  const window: Window = (calls) => {
    for (let call = 0; call < calls; call++) run();
  };
  for (let call = 0; call < WINDOW_WARM_CALLS; call++) window(1);
  for (let warm = 0; warm < warmWindows; warm++) window(windowCalls);
  return window;
}

function measuredWindow(window: Window, calls: number, overhead: Generations): HeapAllocation {
  minorCollection();
  const { young, old, collections } = allocatedBy(window, calls);
  return { young: young - overhead.young, old: old - overhead.old, collections };
}

function sameQuietWindow(a: HeapAllocation, b: HeapAllocation): boolean {
  return a.collections === 0 && b.collections === 0 && a.young === b.young && a.old === b.old;
}

function settleTierUps(window: Window, calls: number, overhead: Generations): void {
  let previous: HeapAllocation | null = null;
  let repeats = 0;
  for (let attempt = 0; attempt < SETTLING_WINDOWS && repeats < SETTLED_REPEATS; attempt++) {
    const reading = measuredWindow(window, calls, overhead);
    repeats = previous && sameQuietWindow(previous, reading) ? repeats + 1 : 0;
    previous = reading;
  }
}

export function allocationWindows(
  run: () => void,
  { windowCalls, warmWindows, windows }: AllocationWindows,
): ReadonlyArray<HeapAllocation> {
  requireMeasuringFlags();
  requireWarmCalls(windowCalls, warmWindows);
  const window = warmedWindow(run, windowCalls, warmWindows);
  const overhead = probeOverhead(OVERHEAD_PROBE_WINDOWS);
  settleTierUps(window, windowCalls, overhead);
  return Array.from({ length: windows }, () => measuredWindow(window, windowCalls, overhead));
}
