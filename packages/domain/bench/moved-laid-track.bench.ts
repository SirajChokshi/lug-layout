import { cpus } from "node:os";
import { PerformanceObserver, performance } from "node:perf_hooks";
import { getHeapSpaceStatistics } from "node:v8";
import { pose16, zeta16 } from "@brr/math";
import { OUTLINE_UNITS_PER_LDU } from "@brr/schema/bundle";
import {
  PLAN_ASK_FINDINGS,
  PLAN_MEETS_TABLE,
  PLAN_PIECE_FLOATS,
  PLAN_PIECE_WORDS,
  writeNetworkPose,
  type KernelPlanOutline,
} from "../src/layout-kernel.ts";
import { freshLayoutKernel } from "../src/layout-kernel.test-support.ts";
import type { PlanRegion, PlanTable } from "../src/plan/plan-region.ts";
import { regionContext } from "../src/plan/plan-rules.ts";

const kernel = freshLayoutKernel();

const PIECES = 1_200;
const PER_ROW = 40;
const LENGTH_STUDS = 16;
const HALF_WIDTH = 80;
const TABLES = 10;
const TABLE_MM = 3000;
const REACH_MM = 700;
const WARMUP = 20;
const PASSES = 30;
const SETTLE_MS = 50;
const COUNTED_SPACES = new Set([
  "new_space",
  "new_large_object_space",
  "old_space",
  "large_object_space",
]);

const units = (ldu: number) => ldu * OUTLINE_UNITS_PER_LDU;
const straight: KernelPlanOutline = {
  x: Float64Array.of(0, units(320), units(320), 0),
  z: Float64Array.of(units(-HALF_WIDTH), units(-HALF_WIDTH), units(HALF_WIDTH), units(HALF_WIDTH)),
  from: Int32Array.of(0, 1, 2, 3),
  to: Int32Array.of(1, 2, 3, 0),
  weight: Int32Array.of(1, 1, 1, 1),
  ends: [
    pose16(zeta16([0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 8),
    pose16(zeta16([BigInt(LENGTH_STUDS), 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 0),
  ],
};
const outlines = [straight];

const tables: PlanTable[] = Array.from({ length: TABLES }, (_, t) => ({
  id: `t${t}`,
  number: t + 1,
  name: `Table ${t + 1}`,
  rect: { x: t * TABLE_MM, z: 0, width: TABLE_MM, depth: TABLE_MM },
  heightMm: 750,
}));
const region: PlanRegion = {
  id: "p",
  name: "Plan 1",
  originChunkX: 0,
  originChunkZ: 0,
  footprint: {
    roomWidthMm: TABLES * TABLE_MM,
    roomDepthMm: TABLE_MM,
    rooms: [],
    tables,
    obstacles: [],
    aisles: [],
  },
  maxOverhangMm: 0,
  maxReachMm: REACH_MM,
};
const regions = [regionContext(region, { kernel })];

const poses = Array.from({ length: PIECES }, (_, i) => {
  const column = i % PER_ROW;
  const row = Math.floor(i / PER_ROW);
  return pose16(
    zeta16([BigInt(10 + column * LENGTH_STUDS), 0n, 0n, 0n, BigInt(10 + row * 12), 0n, 0n, 0n]),
    0,
  );
});

let collections = 0;
const observer = new PerformanceObserver((list) => {
  collections += list.getEntries().length;
});
observer.observe({ entryTypes: ["gc"] });
const collectGarbage = (globalThis as { gc?: () => void }).gc;

function heapBytes(): number {
  let bytes = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (COUNTED_SPACES.has(space.space_name)) bytes += space.space_used_size;
  }
  return bytes;
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
}

function check(shift: number): number {
  kernel.trackPlanOpen(outlines, 1, PIECES, regions, PLAN_ASK_FINDINGS);
  const words = kernel.trackPlanWords;
  const floats = kernel.trackPlanFloats;
  let wordAt = kernel.trackPlanPieceWord;
  let floatAt = kernel.trackPlanPieceFloat;
  for (let i = 0; i < PIECES; i++) {
    const pose = poses[i];
    if (pose === undefined) continue;
    words[wordAt] = 0;
    writeNetworkPose(words, wordAt + 1, pose);
    words[wordAt + 1] = (words[wordAt + 1] ?? 0) + shift;
    const x = (Number(pose.position[0]) + shift) * 20;
    const z = Number(pose.position[4]) * 20;
    floats[floatAt] = x;
    floats[floatAt + 1] = z - HALF_WIDTH;
    floats[floatAt + 2] = x + 320;
    floats[floatAt + 3] = z + HALF_WIDTH;
    floats[floatAt + 4] = 0;
    floats[floatAt + 5] = 0;
    wordAt += PLAN_PIECE_WORDS;
    floatAt += PLAN_PIECE_FLOATS;
  }
  const found = kernel.trackPlanRun();
  let all = 0;
  for (let i = 0; i < PIECES; i++) all |= found[i] ?? 0;
  return all & ~PLAN_MEETS_TABLE;
}

function percentile(values: ReadonlyArray<number>, p: number): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
}

for (let k = 0; k < WARMUP; k++) check(k & 1);
collectGarbage?.();
await settle();
const gcBefore = collections;
const before = heapBytes();
const times: number[] = [];
let findings = 0;
for (let k = 0; k < PASSES; k++) {
  const start = performance.now();
  findings |= check(k & 1);
  times.push(performance.now() - start);
}
const bytes = heapBytes() - before;
await settle();
const gcs = collections - gcBefore;
observer.disconnect();

process.stdout.write(
  [
    `node ${process.version}, ${cpus()[0]?.model ?? "unknown CPU"} (${cpus().length} threads)`,
    `${PIECES} laid straight track pieces moved over ${TABLES} tables of ${TABLE_MM} mm, reach ${REACH_MM} mm`,
    "",
    "| Work | Passes | p50 ms | p95 ms | Findings | GCs | Heap growth (bytes) |",
    "|---|---|---|---|---|---|---|",
    `| brr_layout_track_plan over every moved piece | ${PASSES} | ${percentile(times, 0.5).toFixed(2)} | ${percentile(times, 0.95).toFixed(2)} | ${findings} | ${gcs} | ${bytes} |`,
    "",
  ].join("\n"),
);
