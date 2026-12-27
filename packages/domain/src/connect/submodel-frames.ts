import {
  CERTIFIED_RESIDUAL_LIMIT_LDU,
  IDENTIFICATION_ACCEPTED_DEVIATION_LDU,
  SIXTEENTHS_PER_LDU,
} from "@brr/math";
import { AXIS_FREE, AXIS_NEG_Z, VECTOR_FLOATS, axisDimension } from "./connector-table.ts";

export const IDENTIFICATION_RESIDUAL_LDU = CERTIFIED_RESIDUAL_LIMIT_LDU;
export const MODEL_ROOT = -1;
export const TRANSFORM_FLOATS = 12;
export const ALL_COORDINATES = 0b111;
const X = 0;
const Y = 1;
const Z = 2;

export interface SubmodelInstances {
  readonly count: number;
  readonly parent: ArrayLike<number>;
  readonly matrices: Float64Array;
  readonly ofPart: ArrayLike<number>;
}

export interface PartInstances {
  readonly count: number;
  readonly partIndex: ArrayLike<number>;
  readonly matrices: Float64Array;
  readonly submodels?: SubmodelInstances;
}

export class IdentifiedPoint {
  readonly sixteenths = new Int32Array(VECTOR_FLOATS);
  residual = 0;
}

export function coordinatesAcross(axis: number): number {
  if (!Number.isInteger(axis) || axis < 0 || axis > AXIS_NEG_Z) {
    throw new RangeError(`axis code ${axis} names no axis to take coordinates across`);
  }
  return ALL_COORDINATES & ~(1 << axisDimension(axis));
}

function checkTransform(transform: Float64Array): void {
  if (transform.length < TRANSFORM_FLOATS) {
    throw new RangeError(`a transform needs ${TRANSFORM_FLOATS} doubles, got ${transform.length}`);
  }
}

function identifiedAxis(x: number, y: number, z: number): number {
  const ux = Math.round(x);
  const uy = Math.round(y);
  const uz = Math.round(z);
  const unit = Math.abs(ux) + Math.abs(uy) + Math.abs(uz) === 1;
  const close =
    Math.abs(x - ux) <= IDENTIFICATION_ACCEPTED_DEVIATION_LDU &&
    Math.abs(y - uy) <= IDENTIFICATION_ACCEPTED_DEVIATION_LDU &&
    Math.abs(z - uz) <= IDENTIFICATION_ACCEPTED_DEVIATION_LDU;
  if (!unit || !close) return AXIS_FREE;
  const dimension = ux !== 0 ? X : uy !== 0 ? Y : Z;
  const negative = ux + uy + uz < 0 ? 1 : 0;
  return dimension * 2 + negative;
}

export function identifyDirection(
  transform: Float64Array,
  x: number,
  y: number,
  z: number,
): number {
  checkTransform(transform);
  const t = transform;
  return identifiedAxis(
    (t[0] ?? 0) * x + (t[1] ?? 0) * y + (t[2] ?? 0) * z,
    (t[4] ?? 0) * x + (t[5] ?? 0) * y + (t[6] ?? 0) * z,
    (t[8] ?? 0) * x + (t[9] ?? 0) * y + (t[10] ?? 0) * z,
  );
}

export function identifyPoint(
  transform: Float64Array,
  x: number,
  y: number,
  z: number,
  coordinates: number,
  out: IdentifiedPoint,
): boolean {
  checkTransform(transform);
  if (!Number.isInteger(coordinates) || coordinates <= 0 || coordinates > ALL_COORDINATES) {
    throw new RangeError(`coordinates ${coordinates} must be a non-empty subset of x, y and z`);
  }
  const t = transform;
  const sx =
    ((t[0] ?? 0) * x + (t[1] ?? 0) * y + (t[2] ?? 0) * z + (t[3] ?? 0)) * SIXTEENTHS_PER_LDU;
  const sy =
    ((t[4] ?? 0) * x + (t[5] ?? 0) * y + (t[6] ?? 0) * z + (t[7] ?? 0)) * SIXTEENTHS_PER_LDU;
  const sz =
    ((t[8] ?? 0) * x + (t[9] ?? 0) * y + (t[10] ?? 0) * z + (t[11] ?? 0)) * SIXTEENTHS_PER_LDU;
  const ix = Math.round(sx);
  const iy = Math.round(sy);
  const iz = Math.round(sz);
  const wantX = (coordinates & (1 << X)) !== 0;
  const wantY = (coordinates & (1 << Y)) !== 0;
  const wantZ = (coordinates & (1 << Z)) !== 0;
  const residual =
    Math.max(
      wantX ? Math.abs(sx - ix) : 0,
      wantY ? Math.abs(sy - iy) : 0,
      wantZ ? Math.abs(sz - iz) : 0,
    ) / SIXTEENTHS_PER_LDU;
  out.residual = residual;
  out.sixteenths.fill(0);
  if (!(residual <= IDENTIFICATION_ACCEPTED_DEVIATION_LDU)) return false;
  if (wantX) out.sixteenths[X] = ix;
  if (wantY) out.sixteenths[Y] = iy;
  if (wantZ) out.sixteenths[Z] = iz;
  return true;
}
