import { SIXTEENTHS_PER_LDU, STUD_LDU, isRot90, rot90Cos, rot90Sin } from "@brr/math";

const NEAR_FOOTPRINTS = 8;
const GROWTH = 1.25;
const MIN_GROWTH = 16;
export const CELL_BOX_INTS = 4;
export const HEIGHT_BOX_INTS = 2;
export const NO_PART_INSTANCE = -1;
const CELL_SIXTEENTHS = STUD_LDU * SIXTEENTHS_PER_LDU;
const HALF_CELL_SIXTEENTHS = CELL_SIXTEENTHS / 2;
const BOX_X0 = 0;
const BOX_Z0 = 1;
const BOX_X1 = 2;
const BOX_Z1 = 3;

function grown(array: Int32Array<ArrayBuffer>, needed: number): Int32Array<ArrayBuffer> {
  if (needed <= array.length) return array;
  const length = Math.max(needed, Math.ceil(array.length * GROWTH), array.length + MIN_GROWTH);
  const next = new Int32Array(length);
  next.set(array);
  return next;
}

export interface VolumeHit {
  owner: number;
  instance: number;
  bottomLdu: number;
  topLdu: number;
}

export type OwnerFilter = (
  owner: number,
  cellX: number,
  cellZ: number,
  heldCell: number,
) => boolean;

export type OwnerSkip = (owner: number) => boolean;

export interface PartOverlaps {
  add(owner: number, heldInstance: number, placedInstance: number): void;
}

export interface PlacedPartVisitor {
  part(owner: number, placedInstance: number): void;
}

export interface PlacedPartIndex {
  overlappingParts(
    cellX: number,
    cellZ: number,
    held: CellVolumes,
    heldCell: number,
    ignore: OwnerFilter,
    out: PartOverlaps,
  ): void;
  placedPartsAt(
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    out: PlacedPartVisitor,
  ): void;
}

export class NearFootprints {
  count = 0;
  cellX0 = new Int32Array(NEAR_FOOTPRINTS);
  cellZ0 = new Int32Array(NEAR_FOOTPRINTS);
  cellX1 = new Int32Array(NEAR_FOOTPRINTS);
  cellZ1 = new Int32Array(NEAR_FOOTPRINTS);

  clear(): void {
    this.count = 0;
  }

  add(cellX0: number, cellZ0: number, cellX1: number, cellZ1: number): void {
    if (this.count === this.cellX0.length) {
      this.cellX0 = grown(this.cellX0, this.count * 2);
      this.cellZ0 = grown(this.cellZ0, this.count * 2);
      this.cellX1 = grown(this.cellX1, this.count * 2);
      this.cellZ1 = grown(this.cellZ1, this.count * 2);
    }
    this.cellX0[this.count] = cellX0;
    this.cellZ0[this.count] = cellZ0;
    this.cellX1[this.count] = cellX1;
    this.cellZ1[this.count] = cellZ1;
    this.count++;
  }

  contains(cellX: number, cellZ: number): boolean {
    for (let k = 0; k < this.count; k++) {
      if (cellX < (this.cellX0[k] ?? 0) || cellX > (this.cellX1[k] ?? 0)) continue;
      if (cellZ < (this.cellZ0[k] ?? 0) || cellZ > (this.cellZ1[k] ?? 0)) continue;
      return true;
    }
    return false;
  }
}

export interface CellParts {
  readonly start: ArrayLike<number>;
  readonly instance: ArrayLike<number>;
  readonly cellBox: ArrayLike<number>;
  readonly heightBox: ArrayLike<number>;
}

export interface CellVolumes {
  readonly count: number;
  readonly cellX: ArrayLike<number>;
  readonly cellZ: ArrayLike<number>;
  readonly bottomLdu: ArrayLike<number>;
  readonly topLdu: ArrayLike<number>;
  readonly partsAt: ArrayLike<number>;
  readonly parts: CellParts;
  readonly turn: number;
  readonly sixteenthsUp: number;
}

export interface OverlapHit extends VolumeHit {
  cellX: number;
  cellZ: number;
  candidateInstance: number;
  candidateBottomLdu: number;
  candidateTopLdu: number;
}

export function turnedCellBox(
  cellBox: ArrayLike<number>,
  entry: number,
  turn: number,
  out: Int32Array,
): void {
  const rot = isRot90(turn) ? turn : 0;
  const cos = rot90Cos(rot);
  const sin = rot90Sin(rot);
  const at = entry * CELL_BOX_INTS;
  const u0 = (cellBox[at + BOX_X0] ?? 0) - HALF_CELL_SIXTEENTHS;
  const v0 = (cellBox[at + BOX_Z0] ?? 0) - HALF_CELL_SIXTEENTHS;
  const u1 = (cellBox[at + BOX_X1] ?? 0) - HALF_CELL_SIXTEENTHS;
  const v1 = (cellBox[at + BOX_Z1] ?? 0) - HALF_CELL_SIXTEENTHS;
  const xa = cos * u0 + sin * v0;
  const za = -sin * u0 + cos * v0;
  const xb = cos * u1 + sin * v1;
  const zb = -sin * u1 + cos * v1;
  out[BOX_X0] = Math.min(xa, xb) + HALF_CELL_SIXTEENTHS;
  out[BOX_Z0] = Math.min(za, zb) + HALF_CELL_SIXTEENTHS;
  out[BOX_X1] = Math.max(xa, xb) + HALF_CELL_SIXTEENTHS;
  out[BOX_Z1] = Math.max(za, zb) + HALF_CELL_SIXTEENTHS;
}

export const NO_OVERLAP = -1;
