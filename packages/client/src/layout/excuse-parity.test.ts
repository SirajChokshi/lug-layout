import { expect, it } from "vitest";
import {
  RECORDED_SEEDS,
  compareExcuses,
  recordExcuseCases,
  type ExcuseRun,
} from "./excuse-cases.test-support.ts";

const FRESH_SEEDS = Array.from({ length: 16 }, (_, s) => 1_001 + s);
const RECORDING = process.env["RECORD_EXCUSE_CASES"] === "1";
const DIFFERENCES_SHOWN = 5;
const MIN_ZONED = 240;
const MIN_PUSHED_IN = 1_200;
const MIN_EARLIER_BLOCKERS = 170;
const TIMEOUT_MS = 600_000;

function run(): Promise<ExcuseRun> {
  return RECORDING ? recordExcuseCases(RECORDED_SEEDS) : compareExcuses(FRESH_SEEDS);
}

it(
  "the TypeScript excuses and the layout module answer every excuse-checked scan alike, over random worlds of users' models built from official parts: zones and their Technic waivers, the earliest blocker and the stud push-in",
  async () => {
    const { differences, counts } = await run();

    expect({
      differences: differences.slice(0, DIFFERENCES_SHOWN),
      zoned: (counts.get("zoned") ?? 0) >= MIN_ZONED,
      pushedIn: (counts.get("pushed in") ?? 0) >= MIN_PUSHED_IN,
      earlierBlockers: (counts.get("named an earlier blocker") ?? 0) >= MIN_EARLIER_BLOCKERS,
    }).toEqual({ differences: [], zoned: true, pushedIn: true, earlierBlockers: true });
  },
  TIMEOUT_MS,
);
