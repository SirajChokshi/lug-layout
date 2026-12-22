import brickMath from "../../../crates/brick-math/constants.json" with { type: "json" };

export const STUD_LDU = 20;
export const PLATE_LDU = 8;
export const BRICK_LDU = 24;
export const SIXTEENTHS_PER_LDU = brickMath.units.sixteenthsPerLdu;
export const REACH_SIXTEENTHS = brickMath.units.reachSixteenths;
export const REACH_LDU = REACH_SIXTEENTHS / SIXTEENTHS_PER_LDU;
export const STUD_SIXTEENTHS = STUD_LDU * SIXTEENTHS_PER_LDU;
export const PLATE_SIXTEENTHS = PLATE_LDU * SIXTEENTHS_PER_LDU;
export const CHUNK_STUDS = 32;
export const CHUNK_LDU = CHUNK_STUDS * STUD_LDU;
const MM_PER_LDU_NUMERATOR = 2;
const MM_PER_LDU_DENOMINATOR = 5;
export const MM_PER_STUD = (STUD_LDU * MM_PER_LDU_NUMERATOR) / MM_PER_LDU_DENOMINATOR;

export function lduFromMm(mm: number): number {
  return (mm * MM_PER_LDU_DENOMINATOR) / MM_PER_LDU_NUMERATOR;
}

export function mmFromLdu(ldu: number): number {
  return (ldu * MM_PER_LDU_NUMERATOR) / MM_PER_LDU_DENOMINATOR;
}
