import {
  GCProfiler,
  getHeapSpaceStatistics,
  type GCProfilerResult,
  type HeapSpaceStatistics,
} from "node:v8";

const YOUNG_GENERATION_SPACES: ReadonlyArray<string> = ["new_space", "new_large_object_space"];
const OLD_GENERATION_SPACES: ReadonlyArray<string> = [
  "old_space",
  "code_space",
  "large_object_space",
  "code_large_object_space",
  "trusted_space",
  "trusted_large_object_space",
];

export interface YoungAllocation {
  readonly bytes: number;
  readonly collections: number;
}

export interface GenerationAllocation {
  readonly young: number;
  readonly old: number;
  readonly collections: number;
}

function usedNow(spaces: ReadonlyArray<string>): number {
  let bytes = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (spaces.includes(space.space_name)) bytes += space.space_used_size;
  }
  return bytes;
}

export function youngBytes(): number {
  return usedNow(YOUNG_GENERATION_SPACES);
}

function used(heap: ReadonlyArray<HeapSpaceStatistics>, spaces: ReadonlyArray<string>): number {
  let bytes = 0;
  for (const space of heap) {
    if (spaces.includes(space.spaceName)) bytes += space.spaceUsedSize;
  }
  return bytes;
}

function across(
  spaces: ReadonlyArray<string>,
  from: number,
  to: number,
  collections: GCProfilerResult["statistics"],
): number {
  let bytes = 0;
  let segmentStart = from;
  for (const collection of collections) {
    bytes += used(collection.beforeGC.heapSpaceStatistics, spaces) - segmentStart;
    segmentStart = used(collection.afterGC.heapSpaceStatistics, spaces);
  }
  return bytes + to - segmentStart;
}

export function allocatedAcross(
  from: number,
  to: number,
  collections: GCProfilerResult["statistics"],
): YoungAllocation {
  return {
    bytes: across(YOUNG_GENERATION_SPACES, from, to, collections),
    collections: collections.length,
  };
}

export function generationsAllocatedBy(run: () => void): GenerationAllocation {
  const profiler = new GCProfiler();
  profiler.start();
  const youngBefore = usedNow(YOUNG_GENERATION_SPACES);
  const oldBefore = usedNow(OLD_GENERATION_SPACES);
  run();
  const youngAfter = usedNow(YOUNG_GENERATION_SPACES);
  const oldAfter = usedNow(OLD_GENERATION_SPACES);
  const collections = profiler.stop().statistics;
  return {
    young: across(YOUNG_GENERATION_SPACES, youngBefore, youngAfter, collections),
    old: across(OLD_GENERATION_SPACES, oldBefore, oldAfter, collections),
    collections: collections.length,
  };
}

export function youngAllocatedBy(run: () => void): YoungAllocation {
  const profiler = new GCProfiler();
  profiler.start();
  const before = youngBytes();
  run();
  const after = youngBytes();
  return allocatedAcross(before, after, profiler.stop().statistics);
}
