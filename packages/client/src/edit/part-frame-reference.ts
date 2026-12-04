import { axisDimension, axisSign } from "@brr/domain";
import { SIXTEENTHS_PER_LDU } from "@brr/math";

const DIMENSIONS = 3;
const LDRAW_FLIP = [1, -1, -1] as const;
const FRACTION_DIGITS = 4;
const DECIMALS_PER_SIXTEENTH = 10 ** FRACTION_DIGITS / SIXTEENTHS_PER_LDU;
const AXIS_CODES = [0, 1, 2, 3, 4, 5];
const IMAGES_PER_X = 4;

export interface PartFrame {
  readonly xImage: number;
  readonly yImage: number;
  readonly offset: readonly [number, number, number];
}

type Vector = [number, number, number];

function unit(axis: number): Vector {
  const vector: Vector = [0, 0, 0];
  vector[axisDimension(axis)] = axisSign(axis);
  return vector;
}

function cross(a: Vector, b: Vector): Vector {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function flip(d: number): number {
  return LDRAW_FLIP[d] ?? 1;
}

export interface Orientation {
  readonly xImage: number;
  readonly yImage: number;
}

export function orientationOfIndex(index: number): Orientation {
  const xImage = Math.floor(index / IMAGES_PER_X);
  const across = AXIS_CODES.filter((code) => axisDimension(code) !== axisDimension(xImage));
  const yImage = across[index % IMAGES_PER_X];
  if (xImage >= AXIS_CODES.length || yImage === undefined) {
    throw new RangeError(`${index} is not one of the 24 orientation indices`);
  }
  return { xImage, yImage };
}

export function partFrameRotation(frame: PartFrame): ReadonlyArray<number> {
  const columns = [unit(frame.xImage), unit(frame.yImage)];
  const [x, y] = columns as [Vector, Vector];
  const z = cross(x, y);
  const rotation: number[] = [];
  for (let row = 0; row < DIMENSIONS; row++) {
    for (const column of [x, y, z]) rotation.push(column[row] ?? 0);
  }
  return rotation;
}

export function exactLdu(sixteenths: number): string {
  if (!Number.isSafeInteger(sixteenths)) {
    throw new RangeError(`${sixteenths} is not a whole number of sixteenths`);
  }
  const magnitude = Math.abs(sixteenths);
  const whole = Math.floor(magnitude / SIXTEENTHS_PER_LDU);
  const part = magnitude % SIXTEENTHS_PER_LDU;
  const sign = sixteenths < 0 ? "-" : "";
  if (part === 0) return `${sign}${whole}`;
  const digits = String(part * DECIMALS_PER_SIXTEENTH)
    .padStart(FRACTION_DIGITS, "0")
    .replace(/0+$/u, "");
  return `${sign}${whole}.${digits}`;
}

export function partFrameLine(color: number, file: string, frame: PartFrame): string {
  const rotation = partFrameRotation(frame);
  const matrix: string[] = [];
  for (let row = 0; row < DIMENSIONS; row++) {
    for (let column = 0; column < DIMENSIONS; column++) {
      const entry = (rotation[row * DIMENSIONS + column] ?? 0) * flip(row) * flip(column);
      matrix.push(String(entry + 0));
    }
  }
  const at = frame.offset.map((sixteenths, d) => exactLdu(sixteenths * flip(d)));
  return `1 ${color} ${at.join(" ")} ${matrix.join(" ")} ${file}`;
}
