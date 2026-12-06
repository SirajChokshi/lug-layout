import { EMPTY_COLUMN } from "@brr/catalog";
import { CELL_BOX_INTS, HEIGHT_BOX_INTS, type CellParts, type CellVolumes } from "@brr/domain";
import { PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import { BOX_FLOATS } from "../edit/local-box.ts";
import { FOOTPRINT_FLAT, type PlaceableCells } from "../edit/placeable.ts";

type ColumnCells = Pick<
  PlaceableCells,
  "cellX0" | "cellZ0" | "width" | "depth" | "footprint" | "columnBottom" | "columnTop" | "parts"
>;

const CELL_SIXTEENTHS = STUD_LDU * SIXTEENTHS_PER_LDU;
const NO_PART = -1;

export interface PlaceableColumns {
  readonly cells: ColumnCells;
  readonly slabBoxes: Float32Array;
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

function lowestPartIn(parts: CellParts, cell: number): number {
  let lowest = NO_PART;
  for (let p = parts.start[cell] ?? 0; p < (parts.start[cell + 1] ?? 0); p++) {
    if (
      lowest === NO_PART ||
      (parts.heightBox[p * HEIGHT_BOX_INTS] ?? 0) < (parts.heightBox[lowest * HEIGHT_BOX_INTS] ?? 0)
    ) {
      lowest = p;
    }
  }
  return lowest;
}

export class UndersideCells implements CellVolumes {
  readonly turn = 0;
  readonly sixteenthsUp = 0;

  private constructor(
    readonly count: number,
    readonly cellX: Int32Array,
    readonly cellZ: Int32Array,
    readonly bottomLdu: Int32Array,
    readonly topLdu: Int32Array,
    readonly partsAt: Int32Array,
    readonly parts: CellParts,
  ) {}

  static ofFlat(cells: ColumnCells): UndersideCells {
    const flat: number[] = [];
    const lowest: number[] = [];
    for (let c = 0; c < cells.width * cells.depth; c++) {
      if (cells.footprint[c] !== FOOTPRINT_FLAT) continue;
      const part = lowestPartIn(cells.parts, c);
      if (part === NO_PART) continue;
      flat.push(c);
      lowest.push(part);
    }
    const count = flat.length;
    const cellX = new Int32Array(count);
    const cellZ = new Int32Array(count);
    const bottomLdu = new Int32Array(count);
    const topLdu = new Int32Array(count);
    const partsAt = Int32Array.from({ length: count }, (_, n) => n);
    const start = Int32Array.from({ length: count + 1 }, (_, n) => n);
    const instance = new Int32Array(count);
    const cellBox = new Int32Array(count * CELL_BOX_INTS);
    const heightBox = new Int32Array(count * HEIGHT_BOX_INTS);
    flat.forEach((c, n) => {
      const part = lowest[n] ?? 0;
      const bottom = cells.parts.heightBox[part * HEIGHT_BOX_INTS] ?? 0;
      cellX[n] = cells.cellX0 + (c % cells.width);
      cellZ[n] = cells.cellZ0 + Math.floor(c / cells.width);
      bottomLdu[n] = Math.floor(bottom / SIXTEENTHS_PER_LDU);
      topLdu[n] = bottomLdu[n] + 1;
      instance[n] = cells.parts.instance[part] ?? 0;
      cellBox.set([0, 0, CELL_SIXTEENTHS, CELL_SIXTEENTHS], n * CELL_BOX_INTS);
      heightBox.set([bottom, bottom + 1], n * HEIGHT_BOX_INTS);
    });
    return new UndersideCells(count, cellX, cellZ, bottomLdu, topLdu, partsAt, {
      start,
      instance,
      cellBox,
      heightBox,
    });
  }
}

export class FrozenVolumes implements CellVolumes {
  readonly #cellX: Int32Array;
  readonly #cellZ: Int32Array;
  readonly #bottomLdu: Int32Array;
  readonly #topLdu: Int32Array;
  readonly #partsAt: Int32Array;
  readonly turn = 0;
  readonly sixteenthsUp = 0;

  private constructor(
    readonly count: number,
    cellX: Int32Array,
    cellZ: Int32Array,
    bottomLdu: Int32Array,
    topLdu: Int32Array,
    partsAt: Int32Array,
    readonly parts: CellParts,
    readonly underside: UndersideCells,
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
      count,
      cellX,
      cellZ,
      bottomLdu,
      topLdu,
      partsAt,
      cells.parts,
      UndersideCells.ofFlat(cells),
    );
  }
}
