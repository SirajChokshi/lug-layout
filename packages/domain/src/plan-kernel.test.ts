import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { describe, expect, it } from "vitest";
import { PLAN_MODULE_PROTOCOL, PlanKernel } from "./plan-kernel.ts";
import { RUN_CLEAR, decodeRunVerdict, encodeRunInput, type RunScene } from "./plan/carried-runs.ts";

const RUN_ACROSS = 1;
const OUTLINE_UNITS_PER_LDU = 1_000_000;
const HALF_TURN_16 = 8;
const AT_ORIGIN = [0, 0, 0, 0, 0, 0, 0];
const TWO_TABLES_MEETING_AT_X_0: RunScene = {
  tables: Float64Array.of(-800, -400, 0, 400, 0, -400, 800, 400),
  reachLdu: 0,
  seams: Float64Array.of(1, 0, -400, 400),
};
const CORNERS_LDU = [-170, -70, 170, -70, 170, 70, -170, 70];
const EDGES = [0, 1, 1, 1, 2, 1, 2, 3, 1, 3, 0, 1];
const ENDS = [-8, ...AT_ORIGIN, HALF_TURN_16, 8, ...AT_ORIGIN, 0];
const STRAIGHT_16_STUDS = [
  0,
  ...AT_ORIGIN,
  0,
  CORNERS_LDU.length / 2,
  ...CORNERS_LDU.map((ldu) => ldu * OUTLINE_UNITS_PER_LDU),
  EDGES.length / 3,
  ...EDGES,
  2,
  ...ENDS,
];

const planModule = new WebAssembly.Module(await engineModuleBytes("plan"));

function planExports(): Readonly<Record<string, unknown>> {
  return new WebAssembly.Instance(planModule).exports;
}

function straightCentredAt(studs: number): Float64Array {
  return encodeRunInput(TWO_TABLES_MEETING_AT_X_0, [], {
    frame: Float64Array.of(studs, ...AT_ORIGIN, 0),
    runs: Float64Array.of(1, 0, 0, 0, 0, 1, ...STRAIGHT_16_STUDS),
    body: Float64Array.of(1, 0, 0, 0),
    bodyRevision: 0,
  });
}

describe("the brick-plan module through its driver", () => {
  it("tells a run that ends on a seam from one across it, with the move that clears it", () => {
    const plan = new PlanKernel(planExports());
    expect(decodeRunVerdict(plan.runFrame(straightCentredAt(-8)))?.seams).toMatchObject([
      { verdict: RUN_CLEAR },
    ]);
    expect(decodeRunVerdict(plan.runFrame(straightCentredAt(-4)))?.seams).toMatchObject([
      { verdict: RUN_ACROSS, towardLow: -100 },
    ]);
  });

  it("refuses runs it can't read, and still judges the next ones", () => {
    const plan = new PlanKernel(planExports());
    const input = straightCentredAt(-4);
    const verdict = plan.runFrame(input);
    expect(() => plan.runFrame(input.subarray(0, input.length - 1))).toThrow(
      "the plan module could not read the runs staged for it",
    );
    expect(plan.runFrame(input)).toEqual(verdict);
  });

  it("refuses a module that speaks another protocol, naming both", () => {
    const speaksNext = { ...planExports(), brr_plan_protocol: () => PLAN_MODULE_PROTOCOL + 1 };
    expect(() => new PlanKernel(speaksNext)).toThrow(
      `the plan module speaks protocol ${PLAN_MODULE_PROTOCOL + 1}, but this app speaks protocol ${PLAN_MODULE_PROTOCOL}`,
    );
  });
});
