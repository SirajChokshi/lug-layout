export const CELL_BOX_INTS = 4;
export const HEIGHT_BOX_INTS = 2;
export const NO_PART_INSTANCE = -1;

export interface VolumeHit {
  owner: number;
  instance: number;
  bottomLdu: number;
  topLdu: number;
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
