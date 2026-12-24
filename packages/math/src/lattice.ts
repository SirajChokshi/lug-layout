import { isRot90 } from "./rot90.ts";
import { REACH_LDU, STUD_LDU } from "./units.ts";

const INT32_MIN = -(2 ** 31);
const INT32_MAX = 2 ** 31 - 1;
const INT16_MIN = -(2 ** 15);
const INT16_MAX = 2 ** 15 - 1;

function isIntegerIn(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

export function isLatticePose(x: number, z: number, yPlates: number): boolean {
  return (
    isIntegerIn(x, INT32_MIN, INT32_MAX) &&
    isIntegerIn(z, INT32_MIN, INT32_MAX) &&
    isIntegerIn(yPlates, INT16_MIN, INT16_MAX)
  );
}

export function isPlacementLdu(ldu: number): boolean {
  return isIntegerIn(ldu, INT32_MIN, INT32_MAX);
}

export function isWithinReachLdu(ldu: number): boolean {
  return Math.abs(ldu) <= REACH_LDU;
}

export function isStudLatticeLdu(ldu: number): boolean {
  return isPlacementLdu(ldu) && ldu % STUD_LDU === 0;
}

export function isPlacementPose(x: number, z: number, yPlates: number, rot: number): boolean {
  return (
    isPlacementLdu(x) &&
    isPlacementLdu(z) &&
    isIntegerIn(yPlates, INT16_MIN, INT16_MAX) &&
    isRot90(rot)
  );
}

export function offStudLatticeLdu(ldu: number): number {
  const off = ((ldu % STUD_LDU) + STUD_LDU) % STUD_LDU;
  return Math.min(off, STUD_LDU - off);
}

export const LATTICE_LIMITS = { INT32_MIN, INT32_MAX } as const;
