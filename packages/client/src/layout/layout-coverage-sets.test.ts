import type { CoverAnswer } from "@brr/domain";
import { expect, it } from "vitest";
import { layoutLinkForTests } from "./layout-module.test-support.ts";

const OVERHANGS = 2;
const SEAMS = 11;
const SET = 900_001;
const SPARE_SETS = 20;

it("answers from the tables and seams it was given last, however many sets came between", async () => {
  const { coverage } = await layoutLinkForTests();
  const answer: CoverAnswer = { status: -1, pending: false };
  const model = Float64Array.of(300, 100, 500, 140);
  const ask = (op: number, set: number, edges: readonly number[]): number => {
    coverage.cover(set, Float64Array.from(edges), op, 1, 0, model, 4, new Float64Array(8), answer);
    expect(answer.pending).toBe(false);
    return answer.status;
  };
  const wide = [0, 0, 800, 800];
  const narrow = [0, 0, 400, 800];
  const seamUnderIt = [1, 400, 0, 800];
  const seamBesideIt = [1, 600, 0, 800];

  expect(ask(OVERHANGS, SET, wide)).toBe(0);
  coverage.forget();
  expect(ask(OVERHANGS, SET, narrow)).toBe(1);

  expect(ask(SEAMS, SET + 1, seamUnderIt)).toBe(1);
  coverage.forget();
  expect(ask(SEAMS, SET + 1, seamBesideIt)).toBe(0);

  for (let n = 2; n < SPARE_SETS; n++) expect(ask(SEAMS, SET + n, seamUnderIt)).toBe(1);
  model[0] = 550;
  model[2] = 650;
  expect(ask(SEAMS, SET + 1, seamBesideIt)).toBe(1);
  expect(ask(OVERHANGS, SET, narrow)).toBe(1);
});
