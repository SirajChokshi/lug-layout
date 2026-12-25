import { performance } from "node:perf_hooks";
import { pose16, zeta16, ZETA16_ZERO, type Pose16 } from "@brr/math";
import { nineVolt } from "../src/track/nine-volt-kit.test-support.ts";
import { closuresWithinTurns } from "../src/track/track-solver.ts";
import { allocatedBy } from "./allocation.test-support.ts";

const WARMUP_CALLS = 20_000;
const MEASURED_CALLS = 5_000;
const RECORDED_START_HEADING = 3;
const RECORDED_GOAL_HEADING = 8;
const RECORDED_CAP = 23;
const NO_CLOSURE_CAPS: ReadonlyArray<number> = [7, 17, 30, Number.POSITIVE_INFINITY];

const collect = globalThis.gc;
if (!collect) throw new Error("run with --expose-gc");
const gc: () => void = collect;
const { kit } = nineVolt();
const recordedStart = pose16(ZETA16_ZERO, RECORDED_START_HEADING);
const recordedGoal = pose16(zeta16([96n, 0n, 0n, 0n, 24n, 0n, 0n, 40n]), RECORDED_GOAL_HEADING);
const unreachable = pose16(zeta16([97n, 0n, 0n, 0n, 24n, 0n, 0n, 40n]), RECORDED_GOAL_HEADING);
let sink = 0;

function measure(label: string, start: Pose16, goal: Pose16, cap: number): string {
  const call = (): void => {
    sink += closuresWithinTurns(kit, start, goal, cap).length;
  };
  for (let i = 0; i < WARMUP_CALLS; i++) call();
  const runs = closuresWithinTurns(kit, start, goal, cap).length;
  gc();
  let elapsed = 0;
  const { bytes, collections } = allocatedBy(() => {
    const began = performance.now();
    for (let i = 0; i < MEASURED_CALLS; i++) call();
    elapsed = performance.now() - began;
  });
  const micros = (elapsed * 1000) / MEASURED_CALLS;
  return `| ${label} | ${cap === Number.POSITIVE_INFINITY ? "none" : cap} | ${runs} | ${Math.round(bytes / MEASURED_CALLS)} | ${micros.toFixed(2)} | ${collections} |`;
}

const rows = [
  ...NO_CLOSURE_CAPS.map((cap) =>
    measure("no closure (one stud off)", recordedStart, unreachable, cap),
  ),
  measure("recorded drag-join backoff point", recordedStart, recordedGoal, RECORDED_CAP),
];
process.stdout.write(
  [
    `method: closuresWithinTurns on the 9V kit (74746, 74747 from docs/verified-facts/geometry.json), start heading ${RECORDED_START_HEADING} at the origin, goal heading ${RECORDED_GOAL_HEADING}. The recorded point is a drag-join backoff point whose difference closes in 15 runs at cap ${RECORDED_CAP}; one stud off it nothing closes at any cap. ${WARMUP_CALLS.toLocaleString("en-US")} warm-up calls per row, then ${MEASURED_CALLS.toLocaleString("en-US")} measured calls; young-generation bytes are summed across any collection inside the window (GCProfiler).`,
    "",
    "| goal | cap | runs | bytes per call | µs per call | collections |",
    "|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n"),
);
if (sink < 0) throw new Error("unreachable");
