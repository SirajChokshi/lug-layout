import {
  LayoutKernel,
  readModelVolumes,
  type KernelVolumeColumns,
  type ModelJobResult,
} from "../layout-kernel.ts";
import { NO_STUD, type RoadSurface } from "../road-joins.ts";
import type { CellParts } from "../volume-index.ts";
import type { RestModel } from "./kernel-rest-faces.ts";

export interface PlaceableColumns {
  readonly cells: KernelVolumeColumns["cells"] & { readonly parts: CellParts };
  readonly slabBoxes: Float32Array;
  readonly road?: RoadSurface | null;
}

export const NO_CELL = -1;

export class FrozenVolumes implements RestModel {
  readonly #cellX: Int32Array;
  readonly #cellZ: Int32Array;
  readonly #bottomLdu: Int32Array;
  readonly #topLdu: Int32Array;
  readonly #partsAt: Int32Array;
  readonly #grid: Int32Array;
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
    grid: Int32Array,
    readonly parts: CellParts,
    readonly road: RoadSurface | null,
  ) {
    this.#cellX = cellX;
    this.#cellZ = cellZ;
    this.#bottomLdu = bottomLdu;
    this.#topLdu = topLdu;
    this.#partsAt = partsAt;
    this.#grid = grid;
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
    return this.#grid[j * width + i] ?? NO_CELL;
  }

  static ofPlaceable(placeable: PlaceableColumns, from: LayoutKernel | ModelJobResult | null) {
    if (from === null) throw new Error("a model's volumes need the layout module");
    const built =
      from instanceof LayoutKernel
        ? from.modelVolumes(placeable, NO_STUD)
        : readModelVolumes(from.out);
    return new FrozenVolumes(
      built.minCellX,
      built.minCellZ,
      built.maxCellX,
      built.maxCellZ,
      built.count,
      built.cellX,
      built.cellZ,
      built.bottomLdu,
      built.topLdu,
      built.partsAt,
      built.grid,
      placeable.cells.parts,
      placeable.road ?? null,
    );
  }
}
