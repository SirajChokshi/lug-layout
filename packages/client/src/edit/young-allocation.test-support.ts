import {
  GCProfiler,
  getHeapSpaceStatistics,
  type GCProfilerResult,
  type HeapSpaceStatistics,
} from "node:v8";

const YOUNG_GENERATION_SPACES: ReadonlyArray<string> = ["new_space", "new_large_object_space"];
const INLINING_OFF: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];

export function inliningFlagsMissing(): ReadonlyArray<string> {
  return INLINING_OFF.filter((flag) => !process.execArgv.includes(flag));
}

export interface YoungAllocation {
  readonly bytes: number;
  readonly collections: number;
}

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
