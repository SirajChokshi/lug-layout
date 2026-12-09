import { FootprintGrid, type CellParts, type CellVolumes, type LatticePose } from "@brr/domain";
import { PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU, isRot90, rot90Cos, rot90Sin } from "@brr/math";

const HALF_STUD_LDU = STUD_LDU / 2;
const TURNS = 4;

const NO_CELL_PARTS: CellParts = {
  start: new Int32Array(1),
  instance: new Uint32Array(0),
  cellBox: new Int16Array(0),
  heightBox: new Int32Array(0),
};

export class CellBounds {
  cellX0 = 0;
  cellZ0 = 0;
  width = 0;
  depth = 0;

  measure(world: CellVolumes): this {
    let x0 = 0;
    let z0 = 0;
    let x1 = -1;
    let z1 = -1;
    for (let c = 0; c < world.count; c++) {
      const x = world.cellX[c] ?? 0;
      const z = world.cellZ[c] ?? 0;
      if (c === 0 || x < x0) x0 = x;
      if (c === 0 || z < z0) z0 = z;
      if (c === 0 || x > x1) x1 = x;
      if (c === 0 || z > z1) z1 = z;
    }
    this.cellX0 = x0;
    this.cellZ0 = z0;
    this.width = x1 - x0 + 1;
    this.depth = z1 - z0 + 1;
    return this;
  }
}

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

export class TurnedGrids<Key extends object> {
  private readonly grids = new Map<Key, Array<FootprintGrid | undefined>>();
  private readonly uses = new Map<FootprintGrid, number>();

  take(key: Key, rot: number, world: CellVolumes, bounds: CellBounds, yLdu: number): FootprintGrid {
    const turn = isRot90(rot) ? rot : 0;
    let byTurn = this.grids.get(key);
    if (!byTurn) {
      byTurn = Array.from<FootprintGrid | undefined>({ length: TURNS });
      this.grids.set(key, byTurn);
    }
    const { cellX0, cellZ0, width, depth } = bounds;
    let grid = byTurn[turn];
    if (!grid) {
      grid = FootprintGrid.of(world, cellX0, cellZ0, width, depth, yLdu);
      byTurn[turn] = grid;
    } else if (grid.width !== width || grid.depth !== depth) {
      throw new RangeError(`a placed footprint changed shape under translation`);
    }
    this.uses.set(grid, (this.uses.get(grid) ?? 0) + 1);
    return grid;
  }

  release(key: Key, rot: number, grid: FootprintGrid): void {
    const uses = (this.uses.get(grid) ?? 0) - 1;
    if (uses > 0) {
      this.uses.set(grid, uses);
      return;
    }
    this.uses.delete(grid);
    const byTurn = this.grids.get(key);
    if (!byTurn) return;
    byTurn[isRot90(rot) ? rot : 0] = undefined;
    for (let turn = 0; turn < TURNS; turn++) {
      if (byTurn[turn] !== undefined) return;
    }
    this.grids.delete(key);
  }

  clear(): void {
    this.grids.clear();
    this.uses.clear();
  }
}
