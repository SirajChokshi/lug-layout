import { POSE16_IDENTITY } from "@brr/math";
import { expect, it } from "vitest";
import { carriedRunInput, type RunPieceSource } from "./carried-run-input.ts";

const CORNERS = 5_000;
const PIECES = 20;
const MANY_CORNERS: RunPieceSource = {
  vertices: new Float64Array(CORNERS * 2),
  edges: new Int32Array(CORNERS * 3),
  ends: [POSE16_IDENTITY, POSE16_IDENTITY],
};

it("takes a run of twenty pieces that each have five thousand corners", () => {
  const pieces = Array.from({ length: PIECES }, () => ({
    catalogIndex: 0,
    placement: POSE16_IDENTITY,
    yPlates: 0,
    instance: 0,
  }));
  const originStuds = { x: 0, z: 0, lowX: 0, lowZ: 0, highX: 0, highZ: 0 };

  const input = carriedRunInput(POSE16_IDENTITY, [{ originStuds, pieces }], () => MANY_CORNERS);

  expect(input?.input.runs.length).toBeGreaterThan(PIECES * CORNERS * 5);
});
