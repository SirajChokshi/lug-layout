import type { LatticePose } from "@brr/domain";
import {
  IDENTIFICATION_ACCEPTED_DEVIATION_LDU,
  PLATE_LDU,
  SIXTEENTHS_PER_LDU,
  isRot90,
  rot90Cos,
  rot90Sin,
} from "@brr/math";

export const PART_BOX_INTS = 6;
const X = 0;
const Y = 1;
const Z = 2;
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

function cosOf(pose: LatticePose): number {
  return isRot90(pose.rot) ? rot90Cos(pose.rot) : 1;
}

function sinOf(pose: LatticePose): number {
  return isRot90(pose.rot) ? rot90Sin(pose.rot) : 0;
}

export function posedBox(
  boxes: ArrayLike<number>,
  instance: number,
  pose: LatticePose,
  out: Float64Array,
  at = 0,
): void {
  const b = instance * PART_BOX_INTS;
  const cos = cosOf(pose);
  const sin = sinOf(pose);
  const loX = boxes[b + X] ?? 0;
  const loZ = boxes[b + Z] ?? 0;
  const hiX = boxes[b + MAX + X] ?? 0;
  const hiZ = boxes[b + MAX + Z] ?? 0;
  const x = pose.x * SIXTEENTHS_PER_LDU;
  const z = pose.z * SIXTEENTHS_PER_LDU;
  const y = pose.yPlates * PLATE_LDU * SIXTEENTHS_PER_LDU;
  out[at + X] =
    (Math.min(cos * loX, cos * hiX) + Math.min(sin * loZ, sin * hiZ) + x) / SIXTEENTHS_PER_LDU;
  out[at + MAX + X] =
    (Math.max(cos * loX, cos * hiX) + Math.max(sin * loZ, sin * hiZ) + x) / SIXTEENTHS_PER_LDU;
  out[at + Z] =
    (Math.min(-sin * loX, -sin * hiX) + Math.min(cos * loZ, cos * hiZ) + z) / SIXTEENTHS_PER_LDU;
  out[at + MAX + Z] =
    (Math.max(-sin * loX, -sin * hiX) + Math.max(cos * loZ, cos * hiZ) + z) / SIXTEENTHS_PER_LDU;
  out[at + Y] = ((boxes[b + Y] ?? 0) + y) / SIXTEENTHS_PER_LDU;
  out[at + MAX + Y] = ((boxes[b + MAX + Y] ?? 0) + y) / SIXTEENTHS_PER_LDU;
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
