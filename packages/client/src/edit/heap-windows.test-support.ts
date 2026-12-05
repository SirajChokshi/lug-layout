import { GCProfiler, getHeapSpaceStatistics, type HeapSpaceInfo } from "node:v8";

const YOUNG_SPACES: ReadonlySet<string> = new Set(["new_space", "new_large_object_space"]);
const INLINING_OFF: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];
const HARNESS_WARMUP_WINDOWS = 8;
const PROBE_WARMUP_READINGS = 20_000;
const EMPTY_AGREEMENT_WINDOWS = 16;
const SETTLED_QUIET_WINDOWS = 8;
const SETTLING_MAX_WINDOWS = 64;

export interface HeapWindow {
  readonly young: number;
  readonly old: number;
  readonly collections: number;
}

export interface StrictWindows {
  readonly warmupCalls: number;
  readonly windows: number;
  readonly windowCalls: number;
}

export const QUIET_WINDOW: HeapWindow = { young: 0, old: 0, collections: 0 };

type Collect = NonNullable<typeof globalThis.gc>;

export function quietWindows({ windows }: StrictWindows): ReadonlyArray<HeapWindow> {
  return Array.from({ length: windows }, () => QUIET_WINDOW);
}

function collectorOrThrow(): Collect {
  const collect = globalThis.gc;
  const missing = INLINING_OFF.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${[...missing, ...(collect ? [] : ["--expose-gc"])].join(" and ")}`,
    );
  }
  return collect;
}

function spaceBytes(spaces: ReadonlyArray<HeapSpaceInfo>, young: boolean): number {
  let bytes = 0;
  for (const space of spaces) {
    if (YOUNG_SPACES.has(space.space_name) === young) bytes += space.space_used_size;
  }
  return bytes;
}

function heapWindow(collect: Collect, run: () => void): HeapWindow {
  collect({ type: "minor" });
  const profiler = new GCProfiler();
  profiler.start();
  const before = getHeapSpaceStatistics();
  run();
  const after = getHeapSpaceStatistics();
  const collections = profiler.stop().statistics.length;
  return {
    young: spaceBytes(after, true) - spaceBytes(before, true),
    old: spaceBytes(after, false) - spaceBytes(before, false),
    collections,
  };
}

function nothing(): void {}

function sameWindow(a: HeapWindow, b: HeapWindow): boolean {
  return a.young === b.young && a.old === b.old && a.collections === b.collections;
}

function emptyWindow(collect: Collect): HeapWindow {
  const readings: string[] = [];
  let previous: HeapWindow | null = null;
  for (let window = 0; window < EMPTY_AGREEMENT_WINDOWS; window++) {
    const reading = heapWindow(collect, nothing);
    readings.push(windowText(reading));
    if (previous !== null && reading.collections === 0 && sameWindow(previous, reading)) {
      return reading;
    }
    previous = reading;
  }
  throw new Error(
    `the empty window never read the same young, old and collections twice in a row within ${EMPTY_AGREEMENT_WINDOWS} windows: ${readings.join(", ")}`,
  );
}

function windowText({ young, old, collections }: HeapWindow): string {
  return `${young}/${old}/${collections}`;
}

function settle(collect: Collect, run: () => void, empty: HeapWindow): void {
  const readings: string[] = [];
  let quiet = 0;
  for (let window = 0; window < SETTLING_MAX_WINDOWS; window++) {
    const reading = heapWindow(collect, run);
    readings.push(windowText(reading));
    quiet = sameWindow(reading, empty) ? quiet + 1 : 0;
    if (quiet === SETTLED_QUIET_WINDOWS) return;
  }
  throw new Error(
    `the calls never ran ${SETTLED_QUIET_WINDOWS} windows in a row reading the empty window's ${windowText(empty)} (young/old/collections) within ${SETTLING_MAX_WINDOWS} windows: ${readings.join(", ")}`,
  );
}

export function windowsBeyondEmpty(
  call: () => void,
  { warmupCalls, windows, windowCalls }: StrictWindows,
): ReadonlyArray<HeapWindow> {
  const collect = collectorOrThrow();
  const run = (): void => {
    for (let i = 0; i < windowCalls; i++) call();
  };
  for (let i = 0; i < warmupCalls; i++) call();
  for (let i = 0; i < PROBE_WARMUP_READINGS; i++) getHeapSpaceStatistics();
  for (let window = 0; window < HARNESS_WARMUP_WINDOWS; window++) {
    heapWindow(collect, nothing);
    heapWindow(collect, run);
  }
  const empty = emptyWindow(collect);
  settle(collect, run, empty);
  const beyond: HeapWindow[] = [];
  for (let window = 0; window < windows; window++) {
    const reading = heapWindow(collect, run);
    beyond.push({
      young: reading.young - empty.young,
      old: reading.old - empty.old,
      collections: reading.collections - empty.collections,
    });
  }
  const emptyAfter = heapWindow(collect, nothing);
  if (!sameWindow(empty, emptyAfter)) {
    throw new Error(
      `the empty window read ${windowText(empty)} (young/old/collections) before the windows and ${windowText(emptyAfter)} after them, so the probe's own allocation changed while measuring`,
    );
  }
  return beyond;
}
