import { AXIS_POS_X, AXIS_POS_Y, AXIS_POS_Z, axisDimension, axisSign } from "./connector-table.ts";

export interface Orientation {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface PartFrame {
  readonly orientation: Orientation;
  readonly offsetSixteenths: Int32Array;
}

const DIMENSIONS = 3;
const AXIS_CODES = 6;
const IDENTITY_IMAGES = [AXIS_POS_X, AXIS_POS_Y] as const;

function axisCode(dimension: number, sign: number): number {
  return dimension * 2 + (sign > 0 ? 0 : 1);
}

function crossImage(x: number, y: number): number {
  const dx = axisDimension(x);
  const dy = axisDimension(y);
  const dz = DIMENSIONS - dx - dy;
  const cyclic = (dy - dx + DIMENSIONS) % DIMENSIONS === 1;
  return axisCode(dz, axisSign(x) * axisSign(y) * (cyclic ? 1 : -1));
}

function allOrientations(): ReadonlyArray<Orientation> {
  const images: Array<readonly [number, number]> = [IDENTITY_IMAGES];
  for (let x = 0; x < AXIS_CODES; x++) {
    for (let y = 0; y < AXIS_CODES; y++) {
      if (axisDimension(x) === axisDimension(y)) continue;
      if (x === AXIS_POS_X && y === AXIS_POS_Y) continue;
      images.push([x, y]);
    }
  }
  return images.map(([x, y], index) => ({ index, x, y, z: crossImage(x, y) }));
}

export const ORIENTATIONS: ReadonlyArray<Orientation> = allOrientations();

export function orientation(index: number): Orientation {
  const found = ORIENTATIONS[index];
  if (!found) throw new RangeError(`there is no orientation ${index}`);
  return found;
}

export const IDENTITY_ORIENTATION: Orientation = orientation(0);

function imageOf(turn: Orientation, dimension: number): number {
  return dimension === 0 ? turn.x : dimension === 1 ? turn.y : turn.z;
}

export function orientedAxis(turn: Orientation, code: number): number {
  const image = imageOf(turn, axisDimension(code));
  return axisCode(axisDimension(image), axisSign(image) * axisSign(code));
}

function addImage(image: number, value: number, out: Int32Array): void {
  const into = axisDimension(image);
  out[into] = (out[into] ?? 0) + axisSign(image) * value;
}

export function orient(turn: Orientation, x: number, y: number, z: number, out: Int32Array): void {
  out[0] = 0;
  out[1] = 0;
  out[2] = 0;
  addImage(turn.x, x, out);
  addImage(turn.y, y, out);
  addImage(turn.z, z, out);
}

export function inverseOrientation(turn: Orientation): Orientation {
  const images = [AXIS_POS_X, AXIS_POS_Y, AXIS_POS_Z].map((axis) => {
    for (let dimension = 0; dimension < DIMENSIONS; dimension++) {
      const image = imageOf(turn, dimension);
      if (axisDimension(image) === axisDimension(axis)) {
        return axisCode(dimension, axisSign(image));
      }
    }
    throw new Error(`orientation ${turn.index} doesn't reach axis ${axis}`);
  });
  return orientationWith(images[0] ?? AXIS_POS_X, images[1] ?? AXIS_POS_Y);
}

export function orientationWith(x: number, y: number): Orientation {
  const found = ORIENTATIONS.find((turn) => turn.x === x && turn.y === y);
  if (!found) throw new RangeError(`+X to ${x} and +Y to ${y} isn't a proper rotation`);
  return found;
}

export function orientationRows(turn: Orientation): ReadonlyArray<ReadonlyArray<number>> {
  const rows = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let dimension = 0; dimension < DIMENSIONS; dimension++) {
    const image = imageOf(turn, dimension);
    const row = rows[axisDimension(image)];
    if (row) row[dimension] = axisSign(image);
  }
  return rows;
}
