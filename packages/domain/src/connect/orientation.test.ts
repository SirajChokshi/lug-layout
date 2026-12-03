import { describe, expect, it } from "vitest";
import {
  IDENTITY_ORIENTATION,
  ORIENTATIONS,
  inverseOrientation,
  orient,
  orientationRows,
  orientedAxis,
} from "./orientation.ts";

const AXES = [0, 1, 2, 3, 4, 5];
const POINTS = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
  [16, -7, 320],
  [-5, 128, 3],
] as const;

function determinant(rows: ReadonlyArray<ReadonlyArray<number>>): number {
  const [a = [], b = [], c = []] = rows;
  const at = (row: ReadonlyArray<number>, k: number) => row[k] ?? 0;
  return (
    at(a, 0) * (at(b, 1) * at(c, 2) - at(b, 2) * at(c, 1)) -
    at(a, 1) * (at(b, 0) * at(c, 2) - at(b, 2) * at(c, 0)) +
    at(a, 2) * (at(b, 0) * at(c, 1) - at(b, 1) * at(c, 0))
  );
}

describe("the 24 orientations a part can take", () => {
  it("are 24 distinct proper rotations, the identity first, each undone by its inverse", () => {
    expect(ORIENTATIONS).toHaveLength(24);
    expect(ORIENTATIONS[0]).toBe(IDENTITY_ORIENTATION);
    const rows = ORIENTATIONS.map((turn) => JSON.stringify(orientationRows(turn)));
    expect(new Set(rows).size).toBe(24);
    const out = new Int32Array(3);
    const back = new Int32Array(3);
    for (const turn of ORIENTATIONS) {
      expect(determinant(orientationRows(turn))).toBe(1);
      const inverse = inverseOrientation(turn);
      for (const [x, y, z] of POINTS) {
        orient(turn, x, y, z, out);
        orient(inverse, out[0] ?? 0, out[1] ?? 0, out[2] ?? 0, back);
        expect([...back]).toEqual([x, y, z]);
      }
    }
  });

  it("turn an axis code exactly as they turn its unit vector", () => {
    const unit = new Int32Array(3);
    for (const turn of ORIENTATIONS) {
      for (const axis of AXES) {
        const dimension = axis >> 1;
        const sign = (axis & 1) === 0 ? 1 : -1;
        orient(
          turn,
          dimension === 0 ? sign : 0,
          dimension === 1 ? sign : 0,
          dimension === 2 ? sign : 0,
          unit,
        );
        const turned = orientedAxis(turn, axis);
        const expected = [0, 0, 0];
        expected[turned >> 1] = (turned & 1) === 0 ? 1 : -1;
        expect([...unit]).toEqual(expected);
      }
    }
  });
});
