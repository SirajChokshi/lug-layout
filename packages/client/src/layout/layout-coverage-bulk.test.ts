import type { CoverAnswer, EngineCall, RequiredTrackPlan } from "@brr/domain";
import { expect, it } from "vitest";
import { LayoutCoverage } from "./layout-coverage.ts";

type CoverageCall = Extract<EngineCall, { op: "planCoverage" }>;

const OVERHANGS = 2;
const EACH = 8;
const TABLE_SET = 1;
const TABLE_EDGES = Float64Array.of(0, 0, 400, 400);

it("does not answer for one model with what it knows about a longer one from the same corner", () => {
  const calls: CoverageCall[] = [];
  const answer: CoverAnswer = { status: 0, pending: false };
  const coverage = new LayoutCoverage({
    sendCoverage: (call) => calls.push(call),
    coverageState: () => "ready",
    coverageAnswersNow: () => false,
    trackEngine: (): RequiredTrackPlan => {
      throw new Error("not used");
    },
  });
  const ask = (op: number, box: readonly number[]): number | "pending" => {
    const subjects = Float64Array.from(box);
    coverage.cover(TABLE_SET, TABLE_EDGES, op, 1, 0, subjects, 4, new Float64Array(8), answer);
    return answer.pending ? "pending" : answer.status;
  };
  const overhanging = [0, 0, 500, 20];
  const shorter = [0, 0, 300, 20];

  ask(EACH, overhanging);
  coverage.settle();
  coverage.landed(calls[0]?.ticket ?? -1, {
    op: "planCoverage",
    status: Int32Array.of(0),
    out: new Float64Array(Uint8Array.of(1, 0, 0, 0, 0, 0, 0, 0).buffer),
    outStarts: Uint32Array.of(0, 1),
    tracks: new Int32Array(0),
    trackStarts: Uint32Array.of(0),
  });

  expect({ same: ask(OVERHANGS, overhanging), shorter: ask(OVERHANGS, shorter) }).toEqual({
    same: 1,
    shorter: "pending",
  });
});
