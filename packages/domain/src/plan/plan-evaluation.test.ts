import { expect, it } from "vitest";
import { heapAllocatedBy } from "./heap-allocation.test-support.ts";
import { PlanEvaluation } from "./plan-evaluation.ts";
import type { PlanRegion } from "./plan-region.ts";
import type { UnloadedPoint } from "./unloaded-placements.ts";

const PRE_WARM_CALLS = 4_000;
const WINDOW_READS = 1_000;
const CALLS_PER_READ = 2;
const MAX_WARM_UP_WINDOWS = 50;
const MEASURED_WINDOWS = 10;
const TRIES_PER_WINDOW = 20;

const ROOM: PlanRegion = {
  id: "plan",
  name: "Test room",
  originChunkX: 0,
  originChunkZ: 0,
  footprint: {
    roomWidthMm: 4000,
    roomDepthMm: 4000,
    rooms: [],
    tables: [],
    obstacles: [],
    aisles: [],
  },
  maxOverhangMm: 0,
  maxReachMm: 700,
};

const UNLOADED: ReadonlyArray<UnloadedPoint> = [
  { x: 100, z: 100, label: "3811 in Yellow" },
  { x: 5000, z: 9000, label: "3811m in Green" },
  { x: -50, z: 100, label: "3811 west of the room" },
  { x: 20_000, z: 0, label: "3811 east of the room" },
];

interface HeapBytes {
  readonly young: number;
  readonly old: number;
}

interface Window {
  readonly probe: () => void;
  readonly reads: () => void;
  readonly collectYoung: () => void;
}

function readCounts(evaluation: PlanEvaluation, reads: number): number {
  let total = 0;
  for (let read = 0; read < reads; read++) {
    total += evaluation.issueCount(0) + evaluation.unloadedCount(0);
  }
  return total;
}

function minorCollectionOrThrow(): () => void {
  const collect = globalThis.gc;
  if (!collect) throw new Error("run the domain tests with --expose-gc, as vitest.config.ts does");
  return () => collect({ type: "minor" });
}

function bytesBeyondProbe({ probe, reads, collectYoung }: Window): HeapBytes | null {
  for (let attempt = 0; attempt < TRIES_PER_WINDOW; attempt++) {
    collectYoung();
    const probed = heapAllocatedBy(probe);
    const read = heapAllocatedBy(reads);
    if (probed.collections === 0 && read.collections === 0) {
      return { young: read.young - probed.young, old: read.old - probed.old };
    }
  }
  return null;
}

function perCall(bytes: number): number {
  const rounded = Math.round(bytes / (WINDOW_READS * CALLS_PER_READ));
  return rounded === 0 ? 0 : rounded;
}

function bytesPerCall(bytes: HeapBytes | null): HeapBytes | null {
  return bytes && { young: perCall(bytes.young), old: perCall(bytes.old) };
}

function sameBytes(bytes: HeapBytes | null, previous: HeapBytes | null | undefined): boolean {
  return !!bytes && !!previous && bytes.young === previous.young && bytes.old === previous.old;
}

function described(bytes: HeapBytes | null): string {
  return bytes ? `${bytes.young} young + ${bytes.old} old` : "collected";
}

function warmUntilSettled(window: Window): void {
  const windows: Array<HeapBytes | null> = [bytesBeyondProbe(window)];
  while (windows.length < MAX_WARM_UP_WINDOWS) {
    const bytes = bytesBeyondProbe(window);
    if (sameBytes(bytes, windows.at(-1))) return;
    windows.push(bytes);
  }
  throw new Error(
    `the reads never allocated the same young and old bytes beyond the probe's own in two warm-up windows running, in ${MAX_WARM_UP_WINDOWS} windows: ${windows.map(described).join(", ")}`,
  );
}

it("reads a region's issue and unloaded counts without allocating: once two warm-up windows of reads running allocate the same young and old bytes beyond the probe's own, every measured window allocates 0 young and 0 old bytes per read, with placements unloaded inside and outside the room", () => {
  const collectYoung = minorCollectionOrThrow();
  const evaluation = new PlanEvaluation();
  evaluation.addRegion(ROOM);
  const loadedIssues = evaluation.issueCount(0);
  evaluation.setUnloaded(UNLOADED);
  const window: Window = {
    probe: () => readCounts(evaluation, 0),
    reads: () => readCounts(evaluation, WINDOW_READS),
    collectYoung,
  };

  for (let call = 0; call < PRE_WARM_CALLS; call++) {
    heapAllocatedBy(window.reads);
    heapAllocatedBy(window.probe);
  }
  warmUntilSettled(window);
  const measured = Array.from({ length: MEASURED_WINDOWS }, () =>
    bytesPerCall(bytesBeyondProbe(window)),
  );

  expect({
    measured,
    unloaded: evaluation.unloadedCount(0),
    addedIssues: evaluation.issueCount(0) - loadedIssues,
  }).toEqual({
    measured: Array.from({ length: MEASURED_WINDOWS }, () => ({ young: 0, old: 0 })),
    unloaded: 2,
    addedIssues: 2,
  });
});
