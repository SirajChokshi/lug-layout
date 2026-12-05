import { GCProfiler, getHeapSpaceStatistics } from "node:v8";

const MEASURING_FLAGS: ReadonlyArray<string> = [
  "--no-turbo-inlining",
  "--no-maglev-inlining",
  "--no-concurrent-recompilation",
];
const YOUNG_SPACES: ReadonlySet<string> = new Set(["new_space", "new_large_object_space"]);
const UNCOUNTED_SPACES: ReadonlySet<string> = new Set(["read_only_space"]);

export interface AllocationWindow {
  readonly young: number;
  readonly old: number;
  readonly collections: number;
}

export interface WindowCounts {
  readonly warmUp: number;
  readonly measured: number;
}

const QUIET_WINDOW: AllocationWindow = { young: 0, old: 0, collections: 0 };

function collectOrThrow(): NodeJS.GCFunction {
  const collect = globalThis.gc;
  const missing = [
    ...(collect ? [] : ["--expose-gc"]),
    ...MEASURING_FLAGS.filter((flag) => !process.execArgv.includes(flag)),
  ];
  if (!collect || missing.length > 0) {
    throw new Error(`run the allocation tests with ${missing.join(" and ")}`);
  }
  return collect;
}

function spaceBytes(young: boolean): number {
  let bytes = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (UNCOUNTED_SPACES.has(space.space_name)) continue;
    if (YOUNG_SPACES.has(space.space_name) === young) bytes += space.space_used_size;
  }
  return bytes;
}

function bracket(collect: NodeJS.GCFunction, run: () => void): AllocationWindow {
  collect({ type: "minor" });
  const profiler = new GCProfiler();
  profiler.start();
  const youngBefore = spaceBytes(true);
  const oldBefore = spaceBytes(false);
  run();
  const youngAfter = spaceBytes(true);
  const oldAfter = spaceBytes(false);
  return {
    young: youngAfter - youngBefore,
    old: oldAfter - oldBefore,
    collections: profiler.stop().statistics.length,
  };
}

function nothing(): void {}

function windowOf(collect: NodeJS.GCFunction, run: () => void): AllocationWindow {
  const empty = bracket(collect, nothing);
  const full = bracket(collect, run);
  return {
    young: full.young - empty.young,
    old: full.old - empty.old,
    collections: full.collections + empty.collections,
  };
}

export function allocationWindows(
  run: () => void,
  { warmUp, measured }: WindowCounts,
): ReadonlyArray<AllocationWindow> {
  const collect = collectOrThrow();
  for (let window = 0; window < warmUp; window++) windowOf(collect, run);
  return Array.from({ length: measured }, () => windowOf(collect, run));
}

export function quietWindows(count: number): ReadonlyArray<AllocationWindow> {
  return Array.from({ length: count }, () => QUIET_WINDOW);
}
