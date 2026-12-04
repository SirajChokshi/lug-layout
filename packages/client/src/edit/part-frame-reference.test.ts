import { readFile } from "node:fs/promises";
import { axisDimension } from "@brr/domain";
import { SIXTEENTHS_PER_LDU } from "@brr/math";
import { describe, expect, it } from "vitest";
import {
  exactLdu,
  orientationOfIndex,
  partFrameLine,
  partFrameRotation,
  type PartFrame,
} from "./part-frame-reference.ts";

const CUSTOM_MODULE = new URL(
  "../../../import/test-data/technic-bricks-and-loose-pins.ldr",
  import.meta.url,
);
const AXES = [0, 1, 2, 3, 4, 5];
const BIG_SIXTEENTHS_PER_LDU = BigInt(SIXTEENTHS_PER_LDU);
const LDRAW_FLIP = [1, -1, -1];

function flip(d: number): number {
  return LDRAW_FLIP[d] ?? 1;
}

function sixteenthsOf(decimal: string): number {
  const negative = decimal.startsWith("-");
  const [whole = "0", fraction = ""] = decimal.replace(/^-/u, "").split(".");
  const scale = 10n ** BigInt(fraction.length);
  const numerator = (BigInt(whole) * scale + BigInt(fraction || "0")) * BIG_SIXTEENTHS_PER_LDU;
  expect(numerator % scale).toBe(0n);
  const sixteenths = Number(numerator / scale);
  return negative ? -sixteenths : sixteenths;
}

function axisOf(column: ReadonlyArray<number>): number {
  const dimension = column.findIndex((entry) => entry !== 0);
  return 2 * dimension + ((column[dimension] ?? 0) < 0 ? 1 : 0);
}

function parsed(line: string): { color: number; frame: PartFrame; file: string } {
  const [kind, color, ...rest] = line.trim().split(/\s+/u);
  expect(kind).toBe("1");
  const numbers = rest.slice(0, 12);
  const file = rest[12] ?? "";
  const matrix = numbers.slice(3).map(Number);
  const column = (c: number) => [0, 1, 2].map((r) => (matrix[r * 3 + c] ?? 0) * flip(r) * flip(c));
  const offset = numbers.slice(0, 3).map((value, d) => sixteenthsOf(value) * flip(d) + 0);
  return {
    color: Number(color),
    file,
    frame: {
      xImage: axisOf(column(0)),
      yImage: axisOf(column(1)),
      offset: [offset[0] ?? 0, offset[1] ?? 0, offset[2] ?? 0],
    },
  };
}

function orientations(): Array<[number, number]> {
  return AXES.flatMap((x) =>
    AXES.filter((y) => axisDimension(y) !== axisDimension(x)).map((y): [number, number] => [x, y]),
  );
}

function determinant(m: ReadonlyArray<number>): number {
  const at = (i: number) => m[i] ?? 0;
  return (
    at(0) * (at(4) * at(8) - at(5) * at(7)) -
    at(1) * (at(3) * at(8) - at(5) * at(6)) +
    at(2) * (at(3) * at(7) - at(4) * at(6))
  );
}

describe("the LDraw reference for a part in its frame", () => {
  it("prints whole sixteenths of an LDU as exact decimals", () => {
    expect([1, -3, 17, 320, 0, -0, 319, -1].map(exactLdu)).toEqual([
      "0.0625",
      "-0.1875",
      "1.0625",
      "20",
      "0",
      "0",
      "19.9375",
      "-0.0625",
    ]);
    expect(() => exactLdu(0.5)).toThrow(RangeError);
  });

  it("writes every one of the 24 rotations with -1, 0 and 1 entries and reads back the same frame", () => {
    const all = orientations();
    expect(all).toHaveLength(24);
    for (const [xImage, yImage] of all) {
      for (const offset of [
        [0, 0, 0],
        [1, 127, 319],
        [160, 96, 7],
      ] as const) {
        const frame: PartFrame = { xImage, yImage, offset };
        const rotation = partFrameRotation(frame);
        expect(rotation.every((entry) => entry === -1 || entry === 0 || entry === 1)).toBe(true);
        expect(determinant(rotation)).toBe(1);
        const line = partFrameLine(71, "3673.dat", frame);
        expect(parsed(line)).toEqual({ color: 71, file: "3673.dat", frame });
      }
    }
  });

  it("reads each of the layout module's 24 orientation indices as a distinct rotation", () => {
    const seen = new Set<string>();
    for (let index = 0; index < 24; index++) {
      const { xImage, yImage } = orientationOfIndex(index);
      const remaining = AXES.filter((axis) => axisDimension(axis) !== axisDimension(xImage));
      expect(xImage * 4 + remaining.indexOf(yImage)).toBe(index);
      seen.add(`${xImage} ${yImage}`);
    }
    expect(seen.size).toBe(24);
    expect(() => orientationOfIndex(24)).toThrow(RangeError);
  });

  it("writes the custom module's pin standing in a vertical hole exactly as the file has it", async () => {
    const source = await readFile(CUSTOM_MODULE, "utf8");
    const line = source.split(/\r?\n/u).find((text) => text.endsWith("2780.dat"));
    if (line === undefined) throw new Error("the custom module holds a 2780");
    const { color, frame, file } = parsed(line);
    expect(axisDimension(frame.xImage)).toBe(1);
    expect(partFrameLine(color, file, frame)).toBe(line);
  });
});
