import type { RoadSurface } from "../road-joins.ts";
import type { CellParts } from "../volume-index.ts";
import type { RestModel } from "./kernel-rest-faces.ts";
import { SOLID_BOX_FLOATS as BOX_FLOATS } from "../solid-contact.ts";
import { PLATE_LDU, STUD_LDU } from "@brr/math";
import { EMPTY_COLUMN } from "@brr/schema/bundle";

type ColumnCells = Readonly<Record<"cellX0" | "cellZ0" | "width" | "depth", number>> & {
  readonly columnBottom: Int16Array;
  readonly columnTop: Int16Array;
  readonly parts: CellParts;
};

export interface PlaceableColumns {
  readonly cells: ColumnCells;
  readonly slabBoxes: Float32Array;
  readonly road?: RoadSurface | null;
}

function slabBottoms(cells: ColumnCells, slabBoxes: Float32Array): Float64Array {
  const bottoms = new Float64Array(cells.width * cells.depth);
  for (let b = 0; b < slabBoxes.length; b += BOX_FLOATS) {
    const i0 = Math.max(0, Math.floor((slabBoxes[b] ?? 0) / STUD_LDU) - cells.cellX0);
    const i1 = Math.min(cells.width, Math.ceil((slabBoxes[b + 3] ?? 0) / STUD_LDU) - cells.cellX0);
    const j0 = Math.max(0, Math.floor((slabBoxes[b + 2] ?? 0) / STUD_LDU) - cells.cellZ0);
    const j1 = Math.min(cells.depth, Math.ceil((slabBoxes[b + 5] ?? 0) / STUD_LDU) - cells.cellZ0);
    const bottom = slabBoxes[b + 1] ?? 0;
    for (let j = j0; j < j1; j++) {
      for (let i = i0; i < i1; i++) {
        const c = j * cells.width + i;
        bottoms[c] = Math.min(bottoms[c] ?? 0, bottom);
      }
    }
  }
  return bottoms;
}

export const NO_CELL = -1;

export class FrozenVolumes implements RestModel {
  readonly #cellX: Int32Array;
  readonly #cellZ: Int32Array;
  readonly #bottomLdu: Int32Array;
  readonly #topLdu: Int32Array;
  readonly #partsAt: Int32Array;
  #cellAt: Int32Array | null = null;
  readonly turn = 0;
  readonly sixteenthsUp = 0;

  private constructor(
    readonly minCellX: number,
    readonly minCellZ: number,
    readonly maxCellX: number,
    readonly maxCellZ: number,
    readonly count: number,
    cellX: Int32Array,
    cellZ: Int32Array,
    bottomLdu: Int32Array,
    topLdu: Int32Array,
    partsAt: Int32Array,
    readonly parts: CellParts,
    readonly road: RoadSurface | null,
  ) {
    this.#cellX = cellX;
    this.#cellZ = cellZ;
    this.#bottomLdu = bottomLdu;
    this.#topLdu = topLdu;
    this.#partsAt = partsAt;
  }

  get cellX(): ArrayLike<number> {
    return this.#cellX;
  }

  get cellZ(): ArrayLike<number> {
    return this.#cellZ;
  }

  get bottomLdu(): ArrayLike<number> {
    return this.#bottomLdu;
  }

  get topLdu(): ArrayLike<number> {
    return this.#topLdu;
  }

  get partsAt(): ArrayLike<number> {
    return this.#partsAt;
  }

  cellAt(cellX: number, cellZ: number): number {
    const width = this.maxCellX - this.minCellX + 1;
    const i = cellX - this.minCellX;
    const j = cellZ - this.minCellZ;
    if (i < 0 || j < 0 || i >= width || cellZ > this.maxCellZ) return NO_CELL;
    this.#cellAt ??= this.cellGrid(width);
    return this.#cellAt[j * width + i] ?? NO_CELL;
  }

  private cellGrid(width: number): Int32Array {
    const grid = new Int32Array(width * (this.maxCellZ - this.minCellZ + 1)).fill(NO_CELL);
    for (let n = 0; n < this.count; n++) grid[this.#partsAt[n] ?? 0] = n;
    return grid;
  }

  static ofPlaceable(placeable: PlaceableColumns): FrozenVolumes {
    const { cells, slabBoxes } = placeable;
    const slab = slabBottoms(cells, slabBoxes);
    let count = 0;
    for (let c = 0; c < cells.width * cells.depth; c++) {
      if ((cells.columnTop[c] ?? EMPTY_COLUMN) !== EMPTY_COLUMN) count++;
    }
    const cellX = new Int32Array(count);
    const cellZ = new Int32Array(count);
    const bottomLdu = new Int32Array(count);
    const topLdu = new Int32Array(count);
    const partsAt = new Int32Array(count);
    let n = 0;
    for (let j = 0; j < cells.depth; j++) {
      for (let i = 0; i < cells.width; i++) {
        const c = j * cells.width + i;
        const top = cells.columnTop[c] ?? EMPTY_COLUMN;
        if (top === EMPTY_COLUMN) continue;
        const bottom = (cells.columnBottom[c] ?? 0) * PLATE_LDU;
        cellX[n] = cells.cellX0 + i;
        cellZ[n] = cells.cellZ0 + j;
        bottomLdu[n] = bottom === 0 ? Math.floor(slab[c] ?? 0) : bottom;
        topLdu[n] = top * PLATE_LDU;
        partsAt[n] = c;
        n++;
      }
    }
    return new FrozenVolumes(
      cells.cellX0,
      cells.cellZ0,
      cells.cellX0 + cells.width - 1,
      cells.cellZ0 + cells.depth - 1,
      count,
      cellX,
      cellZ,
      bottomLdu,
      topLdu,
      partsAt,
      cells.parts,
      placeable.road ?? null,
    );
  }
}
