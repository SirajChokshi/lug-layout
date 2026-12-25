import { describe, expect, it } from "vitest";
import { SOLID_MATRIX_FLOATS, boxesCross } from "./solid-contact.ts";

type Vec = readonly [number, number, number];

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] as const;
const QUARTER_TURN = [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0] as const;
const MIRROR_X = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] as const;
const SQRT_HALF = Math.SQRT1_2;
const EIGHTH_TURN = [SQRT_HALF, 0, SQRT_HALF, 0, 0, 1, 0, 0, -SQRT_HALF, 0, SQRT_HALF, 0] as const;

function frame(rows: ReadonlyArray<number>, [x, y, z]: Vec): Float64Array {
  const m = Float64Array.from(rows);
  m[3] = x;
  m[7] = y;
  m[11] = z;
  return m;
}

describe("posed boxes cross only where their volumes meet", () => {
  const box = Float64Array.of(-10, -10, -10, 10, 10, 10);

  it("separates an eighth-turned box whose axis-aligned bounds overlap the other's", () => {
    const at = frame(IDENTITY, [0, 0, 0]);
    const turnedReach = 10 * Math.SQRT2;
    const apart = 10 + turnedReach - 2;
    const touchingDiagonal = 10 + turnedReach;
    expect(boxesCross(at, 0, box, 0, frame(EIGHTH_TURN, [apart, 0, apart]), 0, box, 0)).toBe(false);
    expect(boxesCross(at, 0, box, 0, frame(EIGHTH_TURN, [apart, 0, 0]), 0, box, 0)).toBe(true);
    expect(
      boxesCross(at, 0, box, 0, frame(EIGHTH_TURN, [touchingDiagonal + 1, 0, 0]), 0, box, 0),
    ).toBe(false);
  });

  it("counts boxes that only touch as clear and any overlap as crossing", () => {
    const at = frame(IDENTITY, [0, 0, 0]);
    expect(boxesCross(at, 0, box, 0, frame(QUARTER_TURN, [20, 0, 0]), 0, box, 0)).toBe(false);
    expect(boxesCross(at, 0, box, 0, frame(MIRROR_X, [19.75, 0, 0]), 0, box, 0)).toBe(true);
  });

  it("reads boxes from any offset in packed arrays", () => {
    const packed = new Float64Array(2 * SOLID_MATRIX_FLOATS);
    packed.set(frame(QUARTER_TURN, [0, 0, 0]), 0);
    packed.set(frame(IDENTITY, [0, 19, 0]), SOLID_MATRIX_FLOATS);
    const boxes = Float64Array.of(0, 0, 0, 0, 0, 0, ...box);
    expect(boxesCross(packed, 0, boxes, 6, packed, SOLID_MATRIX_FLOATS, boxes, 6)).toBe(true);
  });
});
