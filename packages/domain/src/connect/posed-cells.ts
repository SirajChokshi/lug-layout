import type { CellParts, CellVolumes } from "../volume-index.ts";
import type { LatticePose } from "./candidate-poses.ts";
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
    this.prepare(local, pose);
    for (let c = 0; c < local.count; c++) placeCell(local, pose, c, this, c);
    return this;
  }

  prepare(local: CellVolumes, pose: LatticePose): this {
    if (this.cellX.length < local.count) {
      this.cellX = new Int32Array(local.count);
      this.cellZ = new Int32Array(local.count);
      this.bottomLdu = new Int32Array(local.count);
      this.topLdu = new Int32Array(local.count);
      this.partsAt = new Int32Array(local.count);
    }
    this.posedAs(local, pose);
    this.count = local.count;
    return this;
  }

  posedAs(local: CellVolumes, pose: LatticePose): void {
    this.parts = local.parts;
    this.turn = (local.turn + (isRot90(pose.rot) ? pose.rot : 0)) % TURNS;
    this.sixteenthsUp = local.sixteenthsUp + pose.yPlates * PLATE_LDU * SIXTEENTHS_PER_LDU;
  }
}

export function placeCell(
  local: CellVolumes,
  pose: LatticePose,
  c: number,
  out: PosedCells,
  at: number,
): void {
  const yLdu = pose.yPlates * PLATE_LDU;
  const cellX = local.cellX[c] ?? 0;
  const cellZ = local.cellZ[c] ?? 0;
  out.cellX[at] = posedCellX(cellX, cellZ, pose);
  out.cellZ[at] = posedCellZ(cellX, cellZ, pose);
  out.bottomLdu[at] = (local.bottomLdu[c] ?? 0) + yLdu;
  out.topLdu[at] = (local.topLdu[c] ?? 0) + yLdu;
  out.partsAt[at] = local.partsAt[c] ?? 0;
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
