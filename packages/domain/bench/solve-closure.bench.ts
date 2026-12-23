import { performance } from "node:perf_hooks";
import { pose16, zeta16, ZETA16_ZERO, type Pose16 } from "@brr/math";
import { nineVolt } from "../src/track/nine-volt-kit.test-support.ts";
import { solveClosure } from "../src/track/closure.ts";
import { allocatedBy, inAnySpace } from "./allocation.test-support.ts";

const WARMUP_CALLS = 200;
const MEASURED_CALLS = 200;

const collect = globalThis.gc;
if (!collect) throw new Error("run with --expose-gc");
const gc: () => void = collect;
const { kit } = nineVolt();
const benchStart = pose16(zeta16([-80n, 0n, 0n, 0n, 256n, 0n, 0n, 0n]), 0);
const cases: ReadonlyArray<readonly [string, Pose16, Pose16]> = [
  [
    "one stud off the drag-join goal (impossible)",
    benchStart,
    pose16(zeta16([17n, 0n, 0n, 0n, 320n, 0n, 0n, 0n]), 8),
  ],
  [
    "the bench drag-join's whole closure",
    benchStart,
    pose16(zeta16([16n, 0n, 0n, 0n, 320n, 0n, 0n, 0n]), 8),
  ],
  [
    "a five-turn gap only the complete search closes",
    pose16(ZETA16_ZERO, 0),
    pose16(zeta16([112n, 16n, 0n, 0n, 72n, 0n, 0n, -56n]), 3),
  ],
];

function measure(label: string, start: Pose16, goal: Pose16): string {
  for (let i = 0; i < WARMUP_CALLS; i++) solveClosure(kit, start, goal);
  const kind = solveClosure(kit, start, goal).kind;
  gc();
  let elapsed = 0;
  const { bytes, collections } = allocatedBy(() => {
    const began = performance.now();
    for (let i = 0; i < MEASURED_CALLS; i++) solveClosure(kit, start, goal);
    elapsed = performance.now() - began;
  }, inAnySpace);
  const micros = (elapsed * 1000) / MEASURED_CALLS;
  return `| ${label} | ${kind} | ${Math.round(bytes / MEASURED_CALLS)} | ${micros.toFixed(1)} | ${collections} |`;
}

const rows = cases.map(([label, start, goal]) => measure(label, start, goal));
process.stdout.write(
  [
    `method: solveClosure on the 9V kit (74746, 74747 from docs/verified-facts/geometry.json) with no site and an unlimited budget, so the solve is closuresWithinTurns plus completeClosure. ${WARMUP_CALLS.toLocaleString("en-US")} warm-up calls per row, then ${MEASURED_CALLS.toLocaleString("en-US")} measured calls; heap bytes are counted across every heap space and summed across any collection inside the window (GCProfiler).`,
    "",
    "| goal | result | bytes per call | µs per call | collections |",
    "|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n"),
);
