const NEAR_FOOTPRINTS = 8;
const GROWTH = 1.25;
const MIN_GROWTH = 16;
export const CELL_BOX_INTS = 4;
export const HEIGHT_BOX_INTS = 2;
export const NO_PART_INSTANCE = -1;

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

export type OwnerSkip = (owner: number) => boolean;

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

export const NO_OVERLAP = -1;
