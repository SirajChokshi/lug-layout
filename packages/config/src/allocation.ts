import { GCProfiler, getHeapSpaceStatistics, type HeapSpaceStatistics } from "node:v8";

const YOUNG_SPACES: ReadonlySet<string> = new Set(["new_space", "new_large_object_space"]);
const UNCHANGING_SPACES: ReadonlySet<string> = new Set(["read_only_space"]);
const OVERHEAD_PROBE_WINDOWS = 64;
const MEASURING_WARM_BRACKETS = 2_000;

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

export interface SteadyWindows {
  readonly windowCalls: number;
  readonly warmWindows: number;
  readonly maxWindows: number;
}

export interface PerCallAllocation {
  readonly young: number;
  readonly old: number;
}

interface Generations {
  readonly young: number;
  readonly old: number;
}

function liveGenerations(): Generations {
  let young = 0;
  let old = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (UNCHANGING_SPACES.has(space.space_name)) continue;
    if (YOUNG_SPACES.has(space.space_name)) young += space.space_used_size;
    else old += space.space_used_size;
  }
  return { young, old };
}

function generationsAt(spaces: ReadonlyArray<HeapSpaceStatistics>): Generations {
  let young = 0;
  let old = 0;
  for (const space of spaces) {
    if (UNCHANGING_SPACES.has(space.spaceName)) continue;
    if (YOUNG_SPACES.has(space.spaceName)) young += space.spaceUsedSize;
    else old += space.spaceUsedSize;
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

function allocatedBy(run: () => void): HeapAllocation {
  const stop = bracketStart();
  run();
  return stop();
}

function describe({ young, old, collections }: HeapAllocation): string {
  const bytes = `${young} young + ${old} old`;
  return collections === 0 ? bytes : `${bytes} (${collections} collections)`;
}

function nothing(): void {}

function probeOverhead(maxWindows: number): Generations {
  for (let bracket = 0; bracket < MEASURING_WARM_BRACKETS; bracket++) allocatedBy(nothing);
  const readings: string[] = [];
  let previous: HeapAllocation | null = null;
  for (let window = 0; window < maxWindows; window++) {
    minorCollection();
    const reading = allocatedBy(nothing);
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

function windowOf(run: () => void, windowCalls: number): () => void {
  return () => {
    for (let call = 0; call < windowCalls; call++) run();
  };
}

function beyondOverhead(
  { young, old, collections }: HeapAllocation,
  overhead: Generations,
): HeapAllocation {
  return { young: young - overhead.young, old: old - overhead.old, collections };
}

function measuredWindow(window: () => void, overhead: Generations): HeapAllocation {
  minorCollection();
  return beyondOverhead(allocatedBy(window), overhead);
}

export function allocationWindows(
  run: () => void,
  { windowCalls, warmWindows, windows }: AllocationWindows,
): ReadonlyArray<HeapAllocation> {
  const window = windowOf(run, windowCalls);
  const overhead = probeOverhead(OVERHEAD_PROBE_WINDOWS);
  for (let warm = 0; warm < warmWindows; warm++) window();
  return Array.from({ length: windows }, () => measuredWindow(window, overhead));
}

export function measureSteady(
  run: () => void,
  { windowCalls, warmWindows, maxWindows }: SteadyWindows,
): PerCallAllocation {
  const window = windowOf(run, windowCalls);
  const overhead = probeOverhead(maxWindows);
  for (let warm = 0; warm < warmWindows; warm++) window();
  const readings: string[] = [];
  let previous: HeapAllocation | null = null;
  let settled: PerCallAllocation | null = null;
  for (let attempt = 0; attempt < maxWindows; attempt++) {
    const reading = measuredWindow(window, overhead);
    readings.push(describe(reading));
    const quiet = reading.collections === 0 && reading.young >= 0 && reading.old >= 0;
    const repeated =
      quiet &&
      previous !== null &&
      reading.young === previous.young &&
      reading.old === previous.old;
    if (!repeated) {
      previous = quiet ? reading : null;
      continue;
    }
    previous = null;
    const perCall = { young: reading.young / windowCalls, old: reading.old / windowCalls };
    if (
      settled !== null &&
      Math.round(perCall.young) === Math.round(settled.young) &&
      Math.round(perCall.old) === Math.round(settled.old)
    ) {
      return perCall;
    }
    settled = perCall;
  }
  throw new Error(
    `no two settled readings of ${windowCalls} calls agreed within ${maxWindows} windows; bytes per window beyond the probe's own: ${readings.join(", ")}`,
  );
}
