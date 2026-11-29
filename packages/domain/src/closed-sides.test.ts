import { describe, expect, it } from "vitest";
import { sidesClosed, type SixteenthBox } from "./closed-sides.ts";

type Point = readonly [number, number, number];

const SIXTEENTHS = 16;
const BRICK: SixteenthBox = {
  minX: -40 * SIXTEENTHS,
  maxX: 40 * SIXTEENTHS,
  minY: -24 * SIXTEENTHS,
  maxY: 0,
  minZ: -20 * SIXTEENTHS,
  maxZ: 20 * SIXTEENTHS,
};

function quad(a: Point, b: Point, c: Point, d: Point): number[] {
  return [...a, ...b, ...c, ...a, ...c, ...d];
}

function wallX(x: number, z0: number, z1: number, y0: number, y1: number): number[] {
  return quad([x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0]);
}

function wallZ(z: number, x0: number, x1: number, y0: number, y1: number): number[] {
  return quad([x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]);
}

const LEFT = wallX(-40, -20, 20, -24, 0);
const RIGHT = wallX(40, -20, 20, -24, 0);
const BACK = wallZ(-20, -40, 40, -24, 0);
const FRONT = wallZ(20, -40, 40, -24, 0);

function mesh(...faces: ReadonlyArray<ReadonlyArray<number>>): Float32Array {
  return Float32Array.from(faces.flat());
}

describe("sidesClosed", () => {
  it("finds a brick's four walls closed over its whole height, however each wall is cut into triangles", () => {
    const fannedFront = [
      [-40, -24, 20, 40, -24, 20, 0, -12, 20],
      [40, -24, 20, 40, 0, 20, 0, -12, 20],
      [40, 0, 20, -40, 0, 20, 0, -12, 20],
      [-40, 0, 20, -40, -24, 20, 0, -12, 20],
    ].flat();
    const overlappingBack = [...BACK, ...wallZ(-20, -10, 30, -20, -4)];
    expect(sidesClosed(mesh(LEFT, RIGHT, BACK, FRONT), BRICK)).toBe(true);
    expect(sidesClosed(mesh(LEFT, RIGHT, overlappingBack, fannedFront), BRICK)).toBe(true);
  });

  it.each([
    ["a missing wall", mesh(LEFT, RIGHT, BACK)],
    ["a wall stopping short of the bottom", mesh(LEFT, RIGHT, BACK, wallZ(20, -40, 40, -16, 0))],
    [
      "a window through a wall",
      mesh(
        LEFT,
        RIGHT,
        BACK,
        wallZ(20, -40, -10, -24, 0),
        wallZ(20, 10, 40, -24, 0),
        wallZ(20, -10, 10, -24, -20),
        wallZ(20, -10, 10, -4, 0),
        wallZ(20, -40, -10, -24, 0),
      ),
    ],
    [
      "a slit along a wall's diagonal",
      mesh(
        LEFT,
        RIGHT,
        BACK,
        [-40, -24, 20, 40, -24, 20, 40, 0, 20],
        [-40, -24, 20, 39.9375, 0, 20, -40, 0, 20],
        wallZ(20, -10, 30, -20, -4),
      ),
    ],
    ["a wall set back from the plan bounds", mesh(LEFT, RIGHT, BACK, wallZ(19, -40, 40, -24, 0))],
    ["a wall corner off the sixteenths", mesh(LEFT, RIGHT, BACK, wallZ(20, -40, 40, -24, 0.1))],
  ])("finds the walls open with %s", (_, walls) => {
    expect(sidesClosed(walls, BRICK)).toBe(false);
  });
});
