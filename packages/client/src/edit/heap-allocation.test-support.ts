import { GCProfiler, getHeapSpaceStatistics, type HeapSpaceStatistics } from "node:v8";

const YOUNG_SPACES: ReadonlySet<string> = new Set(["new_space", "new_large_object_space"]);
const OLD_SPACES: ReadonlySet<string> = new Set(["old_space", "large_object_space"]);
const MEASURING_FLAGS: ReadonlyArray<string> = [
  "--expose-gc",
  "--no-turbo-inlining",
  "--no-maglev-inlining",
];
const WINDOW_WARM_CALLS = 4_000;
const OVERHEAD_WARM_BRACKETS = 10_000;
const OVERHEAD_WINDOWS = 64;
const SETTLING_WINDOWS = 64;
const SETTLED_REPEATS = 4;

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

export function missingMeasuringFlags(): ReadonlyArray<string> {
  return MEASURING_FLAGS.filter((flag) => !process.execArgv.includes(flag));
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

function minorCollection(): void {
  const collect = globalThis.gc;
  if (!collect) throw new Error("run the allocation tests with --expose-gc");
  collect({ type: "minor" });
}

function allocatedBy(window: Window, calls: number): HeapAllocation {
  const profiler = new GCProfiler();
  profiler.start();
  const before = liveGenerations();
  window(calls);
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

function sameQuietWindow(a: HeapAllocation, b: HeapAllocation | null): boolean {
  return (
    b !== null &&
    a.collections === 0 &&
    b.collections === 0 &&
    a.young === b.young &&
    a.old === b.old
  );
}

function nothing(): void {}

function nothingElse(): void {}

function probeOverhead(): Generations {
  for (let bracket = 0; bracket < OVERHEAD_WARM_BRACKETS; bracket += 2) {
    allocatedBy(nothing, 0);
    allocatedBy(nothingElse, 0);
  }
  const readings: number[][] = [];
  let previous: HeapAllocation | null = null;
  for (let window = 0; window < OVERHEAD_WINDOWS; window++) {
    minorCollection();
    const reading = allocatedBy(nothing, 0);
    readings.push([reading.young, reading.old, reading.collections]);
    if (sameQuietWindow(reading, previous)) return reading;
    previous = reading;
  }
  throw new Error(
    `the probe's own allocation never read the same twice within ${OVERHEAD_WINDOWS} empty windows: ${JSON.stringify(readings)}`,
  );
}

function measuredWindow(window: Window, calls: number, overhead: Generations): HeapAllocation {
  minorCollection();
  const { young, old, collections } = allocatedBy(window, calls);
  return { young: young - overhead.young, old: old - overhead.old, collections };
}

export function allocationWindows(
  run: () => void,
  { windowCalls, warmWindows, windows }: AllocationWindows,
): ReadonlyArray<HeapAllocation> {
  const missing = missingMeasuringFlags();
  if (missing.length > 0) throw new Error(`run the allocation tests with ${missing.join(" ")}`);
  const window: Window = (calls) => {
    for (let call = 0; call < calls; call++) run();
  };
  for (let call = 0; call < WINDOW_WARM_CALLS; call++) window(1);
  for (let warm = 0; warm < warmWindows; warm++) window(windowCalls);
  const overhead = probeOverhead();
  let previous: HeapAllocation | null = null;
  let repeats = 0;
  for (let attempt = 0; attempt < SETTLING_WINDOWS && repeats < SETTLED_REPEATS; attempt++) {
    const reading = measuredWindow(window, windowCalls, overhead);
    repeats = sameQuietWindow(reading, previous) ? repeats + 1 : 0;
    previous = reading;
  }
  return Array.from({ length: windows }, () => measuredWindow(window, windowCalls, overhead));
}
