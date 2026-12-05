import { GCProfiler, getHeapSpaceStatistics } from "node:v8";

const YOUNG_GENERATION_SPACES: ReadonlyArray<string> = ["new_space", "new_large_object_space"];

export interface HeapAllocation {
  readonly young: number;
  readonly old: number;
  readonly collections: number;
}

interface HeapUse {
  readonly young: number;
  readonly old: number;
}

function heapUse(): HeapUse {
  let young = 0;
  let old = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (YOUNG_GENERATION_SPACES.includes(space.space_name)) young += space.space_used_size;
    else old += space.space_used_size;
  }
  return { young, old };
}

export function heapAllocatedBy(run: () => void): HeapAllocation {
  const profiler = new GCProfiler();
  profiler.start();
  const before = heapUse();
  run();
  const after = heapUse();
  return {
    young: after.young - before.young,
    old: after.old - before.old,
    collections: profiler.stop().statistics.length,
  };
}
