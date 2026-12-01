import type { CellVolumes } from "@brr/domain";
import { STUD_LDU, isRot90, rot90Cos, rot90Sin } from "@brr/math";

export type LiftVerdict = "apart" | "covered" | "exposed";

const HALF_STUD_LDU = STUD_LDU / 2;
const CELL_INTS = 2;
const X0 = 0;
const Z0 = 1;
const X1 = 2;
const Z1 = 3;
const SOLID = 4;
const BOUND_INTS = 5;
const LOWEST = 5;
const SHAPE_INTS = 2 * BOUND_INTS + 1;

function filled(cells: CellVolumes, c: number): boolean {
  return (cells.topLdu[c] ?? 0) > (cells.bottomLdu[c] ?? 0);
}

function lowestBottom(cells: CellVolumes): number {
  let lowest = Number.POSITIVE_INFINITY;
  for (let c = 0; c < cells.count; c++) {
    if (filled(cells, c)) lowest = Math.min(lowest, cells.bottomLdu[c] ?? 0);
  }
  return lowest;
}

function measureBounds(
  cells: CellVolumes,
  keep: (c: number) => boolean,
  out: Int32Array,
  at: number,
): void {
  let x0 = Number.POSITIVE_INFINITY;
  let z0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let z1 = Number.NEGATIVE_INFINITY;
  let count = 0;
  for (let c = 0; c < cells.count; c++) {
    if (!keep(c)) continue;
    const x = cells.cellX[c] ?? 0;
    const z = cells.cellZ[c] ?? 0;
    x0 = Math.min(x0, x);
    z0 = Math.min(z0, z);
    x1 = Math.max(x1, x);
    z1 = Math.max(z1, z);
    count++;
  }
  if (count === 0) {
    out.fill(0, at, at + BOUND_INTS);
    out[at + X1] = -1;
    return;
  }
  out[at + X0] = x0;
  out[at + Z0] = z0;
  out[at + X1] = x1;
  out[at + Z1] = z1;
  out[at + SOLID] = count === (x1 - x0 + 1) * (z1 - z0 + 1) ? 1 : 0;
}

class CellTurn {
  private cos = 1;
  private sin = 0;
  private x = 0;
  private z = 0;

  at(x: number, z: number, rot: number): this {
    const turn = isRot90(rot) ? rot : 0;
    this.cos = rot90Cos(turn);
    this.sin = rot90Sin(turn);
    this.x = x;
    this.z = z;
    return this;
  }

  cellX(localX: number, localZ: number): number {
    const cx = localX * STUD_LDU + HALF_STUD_LDU;
    const cz = localZ * STUD_LDU + HALF_STUD_LDU;
    return Math.floor((this.cos * cx + this.sin * cz + this.x) / STUD_LDU);
  }

  cellZ(localX: number, localZ: number): number {
    const cx = localX * STUD_LDU + HALF_STUD_LDU;
    const cz = localZ * STUD_LDU + HALF_STUD_LDU;
    return Math.floor((-this.sin * cx + this.cos * cz + this.z) / STUD_LDU);
  }

  bounds(local: Int32Array, from: number, out: Int32Array, at: number): void {
    const ax = this.cellX(local[from + X0] ?? 0, local[from + Z0] ?? 0);
    const az = this.cellZ(local[from + X0] ?? 0, local[from + Z0] ?? 0);
    const bx = this.cellX(local[from + X1] ?? 0, local[from + Z1] ?? 0);
    const bz = this.cellZ(local[from + X1] ?? 0, local[from + Z1] ?? 0);
    out[at + X0] = Math.min(ax, bx);
    out[at + Z0] = Math.min(az, bz);
    out[at + X1] = Math.max(ax, bx);
    out[at + Z1] = Math.max(az, bz);
    out[at + SOLID] = local[from + SOLID] ?? 0;
  }
}

export class LiftCover {
  private readonly turn = new CellTurn();
  private readonly shapes = new WeakMap<CellVolumes, Int32Array>();
  private readonly held = new Int32Array(BOUND_INTS);
  private mask = new Uint8Array(0);
  private cells = new Int32Array(0);
  private starts = new Int32Array(1);
  private bounds = new Int32Array(0);
  private footprints = 0;

  coverWith(held: CellVolumes, x: number, z: number, rot: number): void {
    const shape = this.shapeOf(held);
    const turn = this.turn.at(x, z, rot);
    this.footprints = 0;
    this.starts[0] = 0;
    turn.bounds(shape, LOWEST, this.held, 0);
    const width = this.width(this.held, 0);
    const depth = this.depth(this.held, 0);
    if (width <= 0 || this.held[SOLID] === 1) return;
    const lowest = shape[SHAPE_INTS - 1] ?? 0;
    if (this.mask.length < width * depth) this.mask = new Uint8Array(width * depth);
    this.mask.fill(0, 0, width * depth);
    for (let c = 0; c < held.count; c++) {
      if (!filled(held, c) || held.bottomLdu[c] !== lowest) continue;
      const localX = held.cellX[c] ?? 0;
      const localZ = held.cellZ[c] ?? 0;
      const i = turn.cellX(localX, localZ) - (this.held[X0] ?? 0);
      const j = turn.cellZ(localX, localZ) - (this.held[Z0] ?? 0);
      this.mask[j * width + i] = 1;
    }
  }

  addFootprint(placed: CellVolumes, x: number, z: number, rot: number): number {
    const shape = this.shapeOf(placed);
    const turn = this.turn.at(x, z, rot);
    const footprint = this.footprints++;
    this.reserve(footprint, shape[SOLID] === 1 ? 0 : placed.count);
    const bound = footprint * BOUND_INTS;
    turn.bounds(shape, 0, this.bounds, bound);
    let at = this.starts[footprint] ?? 0;
    if (shape[SOLID] !== 1) {
      for (let c = 0; c < placed.count; c++) {
        if (!filled(placed, c)) continue;
        const localX = placed.cellX[c] ?? 0;
        const localZ = placed.cellZ[c] ?? 0;
        this.cells[at * CELL_INTS] = turn.cellX(localX, localZ);
        this.cells[at * CELL_INTS + 1] = turn.cellZ(localX, localZ);
        at++;
      }
    }
    this.starts[footprint + 1] = at;
    return footprint;
  }

  verdict(footprint: number, dxCells: number, dzCells: number): LiftVerdict {
    const bound = footprint * BOUND_INTS;
    const held = this.held;
    if (this.width(held, 0) <= 0 || this.width(this.bounds, bound) <= 0) return "apart";
    const hx0 = (held[X0] ?? 0) + dxCells;
    const hz0 = (held[Z0] ?? 0) + dzCells;
    const hx1 = (held[X1] ?? 0) + dxCells;
    const hz1 = (held[Z1] ?? 0) + dzCells;
    const fx0 = this.bounds[bound + X0] ?? 0;
    const fz0 = this.bounds[bound + Z0] ?? 0;
    const fx1 = this.bounds[bound + X1] ?? 0;
    const fz1 = this.bounds[bound + Z1] ?? 0;
    if (fx1 < hx0 || fx0 > hx1 || fz1 < hz0 || fz0 > hz1) return "apart";
    const inside = fx0 >= hx0 && fx1 <= hx1 && fz0 >= hz0 && fz1 <= hz1;
    const solidFootprint = this.bounds[bound + SOLID] === 1;
    if (solidFootprint && held[SOLID] === 1) return inside ? "covered" : "exposed";
    if (solidFootprint) return this.solidVerdict(fx0, fz0, fx1, fz1, dxCells, dzCells);
    return this.cellVerdict(footprint, dxCells, dzCells);
  }

  private solidVerdict(
    fx0: number,
    fz0: number,
    fx1: number,
    fz1: number,
    dxCells: number,
    dzCells: number,
  ): LiftVerdict {
    let met = false;
    let missed = false;
    for (let z = fz0; z <= fz1; z++) {
      for (let x = fx0; x <= fx1; x++) {
        if (this.under(x - dxCells, z - dzCells)) met = true;
        else missed = true;
        if (met && missed) return "exposed";
      }
    }
    return met ? "covered" : "apart";
  }

  private cellVerdict(footprint: number, dxCells: number, dzCells: number): LiftVerdict {
    let met = false;
    let missed = false;
    const end = this.starts[footprint + 1] ?? 0;
    for (let at = this.starts[footprint] ?? 0; at < end; at++) {
      const x = (this.cells[at * CELL_INTS] ?? 0) - dxCells;
      const z = (this.cells[at * CELL_INTS + 1] ?? 0) - dzCells;
      if (this.under(x, z)) met = true;
      else missed = true;
      if (met && missed) return "exposed";
    }
    return met ? "covered" : "apart";
  }

  private under(x: number, z: number): boolean {
    const held = this.held;
    const i = x - (held[X0] ?? 0);
    const j = z - (held[Z0] ?? 0);
    const width = this.width(held, 0);
    if (i < 0 || j < 0 || i >= width || j >= this.depth(held, 0)) return false;
    return held[SOLID] === 1 || this.mask[j * width + i] === 1;
  }

  private width(bounds: Int32Array, at: number): number {
    return (bounds[at + X1] ?? 0) - (bounds[at + X0] ?? 0) + 1;
  }

  private depth(bounds: Int32Array, at: number): number {
    return (bounds[at + Z1] ?? 0) - (bounds[at + Z0] ?? 0) + 1;
  }

  private shapeOf(cells: CellVolumes): Int32Array {
    let shape = this.shapes.get(cells);
    if (!shape) {
      shape = new Int32Array(SHAPE_INTS);
      measureBounds(cells, (c) => filled(cells, c), shape, 0);
      const lowest = lowestBottom(cells);
      measureBounds(cells, (c) => filled(cells, c) && cells.bottomLdu[c] === lowest, shape, LOWEST);
      shape[SHAPE_INTS - 1] = Number.isFinite(lowest) ? lowest : 0;
      this.shapes.set(cells, shape);
    }
    return shape;
  }

  private reserve(footprint: number, cells: number): void {
    if (this.starts.length < footprint + 2) {
      const starts = new Int32Array((footprint + 2) * 2);
      starts.set(this.starts);
      this.starts = starts;
    }
    if (this.bounds.length < (footprint + 1) * BOUND_INTS) {
      const bounds = new Int32Array((footprint + 1) * 2 * BOUND_INTS);
      bounds.set(this.bounds);
      this.bounds = bounds;
    }
    const needed = ((this.starts[footprint] ?? 0) + cells) * CELL_INTS;
    if (this.cells.length < needed) {
      const grown = new Int32Array(needed * 2);
      grown.set(this.cells);
      this.cells = grown;
    }
  }
}
