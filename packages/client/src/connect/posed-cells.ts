import type { CellParts, CellVolumes, LatticePose } from "@brr/domain";
import { PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU, isRot90, rot90Cos, rot90Sin } from "@brr/math";

const HALF_STUD_LDU = STUD_LDU / 2;
const TURNS = 4;

const NO_CELL_PARTS: CellParts = {
  start: new Int32Array(1),
  instance: new Uint32Array(0),
  cellBox: new Int16Array(0),
  heightBox: new Int32Array(0),
};

export class PosedCells implements CellVolumes {
  count = 0;
  cellX: Int32Array;
  cellZ: Int32Array;
  bottomLdu: Int32Array;
  topLdu: Int32Array;
  partsAt: Int32Array;
  parts: CellParts = NO_CELL_PARTS;
  turn = 0;
  sixteenthsUp = 0;

  constructor(capacity: number) {
    this.cellX = new Int32Array(capacity);
    this.cellZ = new Int32Array(capacity);
    this.bottomLdu = new Int32Array(capacity);
    this.topLdu = new Int32Array(capacity);
    this.partsAt = new Int32Array(capacity);
  }

  place(local: CellVolumes, pose: LatticePose): this {
    if (this.cellX.length < local.count) {
      this.cellX = new Int32Array(local.count);
      this.cellZ = new Int32Array(local.count);
      this.bottomLdu = new Int32Array(local.count);
      this.topLdu = new Int32Array(local.count);
      this.partsAt = new Int32Array(local.count);
    }
    this.parts = local.parts;
    this.turn = (local.turn + (isRot90(pose.rot) ? pose.rot : 0)) % TURNS;
    this.sixteenthsUp = local.sixteenthsUp + pose.yPlates * PLATE_LDU * SIXTEENTHS_PER_LDU;
    this.count = local.count;
    const yLdu = pose.yPlates * PLATE_LDU;
    for (let c = 0; c < local.count; c++) {
      const cellX = local.cellX[c] ?? 0;
      const cellZ = local.cellZ[c] ?? 0;
      this.cellX[c] = posedCellX(cellX, cellZ, pose);
      this.cellZ[c] = posedCellZ(cellX, cellZ, pose);
      this.bottomLdu[c] = (local.bottomLdu[c] ?? 0) + yLdu;
      this.topLdu[c] = (local.topLdu[c] ?? 0) + yLdu;
      this.partsAt[c] = local.partsAt[c] ?? 0;
    }
    return this;
  }
}

export function posedCellX(cellX: number, cellZ: number, pose: LatticePose): number {
  const rot = isRot90(pose.rot) ? pose.rot : 0;
  const cx = cellX * STUD_LDU + HALF_STUD_LDU;
  const cz = cellZ * STUD_LDU + HALF_STUD_LDU;
  return Math.floor((rot90Cos(rot) * cx + rot90Sin(rot) * cz + pose.x) / STUD_LDU);
}

export function posedCellZ(cellX: number, cellZ: number, pose: LatticePose): number {
  const rot = isRot90(pose.rot) ? pose.rot : 0;
  const cx = cellX * STUD_LDU + HALF_STUD_LDU;
  const cz = cellZ * STUD_LDU + HALF_STUD_LDU;
  return Math.floor((-rot90Sin(rot) * cx + rot90Cos(rot) * cz + pose.z) / STUD_LDU);
}
