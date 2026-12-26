import { GCProfiler, getHeapSpaceStatistics, type HeapSpaceStatistics } from "node:v8";

type SpaceFilter = (space: string) => boolean;

const YOUNG_GENERATION_SPACES: ReadonlyArray<string> = ["new_space", "new_large_object_space"];
const inYoungGeneration: SpaceFilter = (space) => YOUNG_GENERATION_SPACES.includes(space);
export const inAnySpace: SpaceFilter = () => true;

function usedNow(counts: SpaceFilter): number {
  let bytes = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (counts(space.space_name)) bytes += space.space_used_size;
  }
  return bytes;
}

function usedIn(spaces: ReadonlyArray<HeapSpaceStatistics>, counts: SpaceFilter): number {
  let bytes = 0;
  for (const space of spaces) if (counts(space.spaceName)) bytes += space.spaceUsedSize;
  return bytes;
}

export function allocatedBy(
  run: () => void,
  counts: SpaceFilter = inYoungGeneration,
): { readonly bytes: number; readonly collections: number } {
  const profiler = new GCProfiler();
  profiler.start();
  const before = usedNow(counts);
  run();
  let bytes = usedNow(counts) - before;
  const { statistics } = profiler.stop();
  for (const { beforeGC, afterGC } of statistics) {
    bytes +=
      usedIn(beforeGC.heapSpaceStatistics, counts) - usedIn(afterGC.heapSpaceStatistics, counts);
  }
  return { bytes, collections: statistics.length };
}
