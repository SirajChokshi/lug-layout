import { Matrix4, Vector3 } from "three/webgpu";
import { expect, it } from "vitest";
import { writeLookRotation } from "./look-rotation.ts";

const ROTATION_ELEMENTS = [0, 1, 2, 4, 5, 6, 8, 9, 10];
const Y_UP = new Vector3(0, 1, 0);
const Z_UP = new Vector3(0, 0, 1);

interface Look {
  readonly name: string;
  readonly eye: Vector3;
  readonly target: Vector3;
  readonly up: Vector3;
}

const LOOKS: ReadonlyArray<Look> = [
  {
    name: "an orbit view",
    eye: new Vector3(1234.5, 876.25, -455.125),
    target: new Vector3(100.25, 0.5, -40.75),
    up: Y_UP,
  },
  {
    name: "straight down",
    eye: new Vector3(320, 40_000, -96),
    target: new Vector3(320, 0, -96),
    up: Y_UP,
  },
  { name: "eye on the target", eye: new Vector3(7, 8, 9), target: new Vector3(7, 8, 9), up: Y_UP },
  { name: "along a z up", eye: new Vector3(3, 4, 900), target: new Vector3(3, 4, 0), up: Z_UP },
  {
    name: "a grazing view",
    eye: new Vector3(-9150.75, 0.001, 12_800.5),
    target: new Vector3(0, 0, 0),
    up: Y_UP,
  },
];

function rotationOf(matrix: Matrix4): ReadonlyArray<number> {
  return ROTATION_ELEMENTS.map((index) => matrix.elements[index] ?? Number.NaN);
}

function bitwiseEqual(a: ReadonlyArray<number>, b: ReadonlyArray<number>): boolean {
  return a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
}

it("writes the rotation three's Matrix4.lookAt writes, bit for bit, including when up and the view line are parallel", () => {
  const mismatches = LOOKS.filter(({ eye, target, up }) => {
    const written = new Matrix4();
    writeLookRotation(eye, target, up, written);
    return !bitwiseEqual(rotationOf(written), rotationOf(new Matrix4().lookAt(eye, target, up)));
  }).map(({ name }) => name);

  expect(mismatches).toEqual([]);
});
