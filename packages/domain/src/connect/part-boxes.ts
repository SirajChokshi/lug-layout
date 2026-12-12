import { IDENTIFICATION_ACCEPTED_DEVIATION_LDU, SIXTEENTHS_PER_LDU } from "@brr/math";

export const PART_BOX_INTS = 6;
const MAX = 3;

export interface PartBoxes {
  readonly boxes: Int32Array;
}

function identifiedSixteenths(ldu: number): number | null {
  const sixteenths = Math.round(ldu * SIXTEENTHS_PER_LDU);
  const residual = Math.abs(ldu * SIXTEENTHS_PER_LDU - sixteenths) / SIXTEENTHS_PER_LDU;
  return residual <= IDENTIFICATION_ACCEPTED_DEVIATION_LDU ? sixteenths : null;
}

export function lowSixteenths(ldu: number): number {
  return identifiedSixteenths(ldu) ?? Math.floor(ldu * SIXTEENTHS_PER_LDU);
}

export function highSixteenths(ldu: number): number {
  return identifiedSixteenths(ldu) ?? Math.ceil(ldu * SIXTEENTHS_PER_LDU);
}

export function boxSixteenths(measured: ArrayLike<number>, from: number, out: Int32Array): void {
  for (let k = 0; k < PART_BOX_INTS; k++) {
    const ldu = measured[from + k] ?? 0;
    out[from + k] = k < MAX ? lowSixteenths(ldu) : highSixteenths(ldu);
  }
}

export function partBoxes(measured: ArrayLike<number>): PartBoxes {
  const count = Math.floor(measured.length / PART_BOX_INTS);
  const boxes = new Int32Array(count * PART_BOX_INTS);
  for (let i = 0; i < count; i++) boxSixteenths(measured, i * PART_BOX_INTS, boxes);
  return { boxes };
}

export function boxesInLdu(boxes: PartBoxes): Float64Array {
  const ldu = new Float64Array(boxes.boxes.length);
  for (let k = 0; k < ldu.length; k++) ldu[k] = (boxes.boxes[k] ?? 0) / SIXTEENTHS_PER_LDU;
  return ldu;
}
