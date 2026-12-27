import {
  IDENTIFICATION_ACCEPTED_DEVIATION_LDU,
  IDENTIFICATION_REPRESENTATION_GUARD_LDU,
  PLATE_SIXTEENTHS,
  SIXTEENTHS_PER_LDU,
  STUD_SIXTEENTHS,
} from "@brr/math";

export const FRAME_OFFSET_INTS = 3;

const LATTICE_SIXTEENTHS = [STUD_SIXTEENTHS, PLATE_SIXTEENTHS, STUD_SIXTEENTHS] as const;
const VECTOR_INTS = 3;
const X = 0;
const Y = 1;
const Z = 2;
const RAY_DIRECTION = 3;
const RAY_INTS = 6;

export function sightThrough(
  ray: Float64Array,
  x16: number,
  y16: number,
  z16: number,
  out: Float64Array,
): number {
  const dx = ray[RAY_DIRECTION + X] ?? 0;
  const dy = ray[RAY_DIRECTION + Y] ?? 0;
  const dz = ray[RAY_DIRECTION + Z] ?? 0;
  const squared = dx * dx + dy * dy + dz * dz;
  if (squared === 0) return Number.NaN;
  const x = x16 / SIXTEENTHS_PER_LDU;
  const y = y16 / SIXTEENTHS_PER_LDU;
  const z = z16 / SIXTEENTHS_PER_LDU;
  const depth =
    ((x - (ray[X] ?? 0)) * dx + (y - (ray[Y] ?? 0)) * dy + (z - (ray[Z] ?? 0)) * dz) / squared;
  out[X] = x - dx * depth;
  out[Y] = y - dy * depth;
  out[Z] = z - dz * depth;
  out[RAY_DIRECTION + X] = dx;
  out[RAY_DIRECTION + Y] = dy;
  out[RAY_DIRECTION + Z] = dz;
  return depth;
}

export function sightRay(): Float64Array {
  return new Float64Array(RAY_INTS);
}

function lattice(value: number, step: number): number {
  return ((value % step) + step) % step;
}

function nearestToZero(value: number, step: number): number {
  const remainder = lattice(value, step);
  return remainder > step / 2 ? remainder - step : remainder;
}

export function restFrameOffset(undersideLdu: number, out: Int32Array): void {
  out.fill(0);
  const steps = Math.round(undersideLdu * SIXTEENTHS_PER_LDU);
  const residual = Math.abs(undersideLdu - steps / SIXTEENTHS_PER_LDU);
  if (residual > IDENTIFICATION_ACCEPTED_DEVIATION_LDU + IDENTIFICATION_REPRESENTATION_GUARD_LDU) {
    return;
  }
  out[Y] = lattice(-steps, PLATE_SIXTEENTHS);
}

export function frameOffsetKey(offset: ArrayLike<number>): string {
  return `${offset[X] ?? 0},${offset[Y] ?? 0},${offset[Z] ?? 0}`;
}

export function addFrameOffsets(a: ArrayLike<number>, b: ArrayLike<number>, out: Int32Array): void {
  for (let d = 0; d < VECTOR_INTS; d++) {
    out[d] = nearestToZero((a[d] ?? 0) + (b[d] ?? 0), LATTICE_SIXTEENTHS[d] ?? 1);
  }
}
