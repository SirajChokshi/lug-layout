import {
  GCProfiler,
  getHeapSpaceStatistics,
  type GCProfilerResult,
  type HeapSpaceStatistics,
} from "node:v8";

const YOUNG_GENERATION_SPACES: ReadonlyArray<string> = ["new_space", "new_large_object_space"];
const NO_INLINING: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];
const WARM_UP_CALLS = 200_000;
const WINDOW_CALLS = 100_000;
const WINDOWS = 5;

export interface YoungAllocation {
  readonly bytes: number;
  readonly collections: number;
}

export interface WarmedAllocation {
  readonly lastWarmUpBytesPerCall: number;
  readonly measuredBytesPerCall: ReadonlyArray<number>;
}

export const ALLOCATES_NOTHING: WarmedAllocation = {
  lastWarmUpBytesPerCall: 0,
  measuredBytesPerCall: Array.from({ length: WINDOWS }, () => 0),
};

export function youngBytes(): number {
  let bytes = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (YOUNG_GENERATION_SPACES.includes(space.space_name)) bytes += space.space_used_size;
  }
  return bytes;
}

function youngUsed(spaces: ReadonlyArray<HeapSpaceStatistics>): number {
  let bytes = 0;
  for (const space of spaces) {
    if (YOUNG_GENERATION_SPACES.includes(space.spaceName)) bytes += space.spaceUsedSize;
  }
  return bytes;
}

export function allocatedAcross(
  from: number,
  to: number,
  collections: GCProfilerResult["statistics"],
): YoungAllocation {
  let bytes = 0;
  let segmentStart = from;
  for (const collection of collections) {
    bytes += youngUsed(collection.beforeGC.heapSpaceStatistics) - segmentStart;
    segmentStart = youngUsed(collection.afterGC.heapSpaceStatistics);
  }
  return { bytes: bytes + to - segmentStart, collections: collections.length };
}

export function youngAllocatedBy(run: () => void): YoungAllocation {
  const profiler = new GCProfiler();
  profiler.start();
  const before = youngBytes();
  run();
  const after = youngBytes();
  return allocatedAcross(before, after, profiler.stop().statistics);
}

export function collectOrThrow(): () => void {
  const collect = globalThis.gc;
  const missing = NO_INLINING.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${[...missing, ...(collect ? [] : ["--expose-gc"])].join(" and ")}`,
    );
  }
  return collect;
}

function bytesPerCall(call: () => void): number {
  return Math.round(youngAllocatedBy(call).bytes / WINDOW_CALLS);
}

export function warmedThenMeasured(
  calls: (count: number) => void,
  collect: () => void,
): WarmedAllocation {
  calls(WARM_UP_CALLS);
  collect();
  const lastWarmUp = bytesPerCall(() => calls(WINDOW_CALLS));
  const measured: number[] = [];
  for (let window = 0; window < WINDOWS; window++) {
    collect();
    measured.push(bytesPerCall(() => calls(WINDOW_CALLS)));
  }
  return { lastWarmUpBytesPerCall: lastWarmUp, measuredBytesPerCall: measured };
}
