import { STUD_LDU } from "@brr/math";
import type { WorldBox } from "@brr/render";
import type { PlacedModel } from "./placed-chunks.ts";
import type { PierGrounding } from "./pier-sites.ts";

const MIN_X = 0;
const MIN_Y = 1;
const MIN_Z = 2;
const MAX_X = 3;
const MAX_Z = 5;
const SEATED = 1;

export interface PlacedModels {
  touching(box: WorldBox, out: PlacedModel[]): void;
}

interface Box {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

function emptyBox(): Box {
  return { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
}

export class PierGround {
  private readonly models: PlacedModel[] = [];
  private readonly region = emptyBox();
  private readonly cellBox = emptyBox();
  private seated = new Uint8Array(0);
  private cellX0 = 0;
  private cellZ0 = 0;
  private columns = 0;
  private rows = 0;
  private base = Number.NaN;

  constructor(private readonly placed: PlacedModels) {}

  readonly grounded: PierGrounding = (posed) => {
    if ((posed[MIN_Y] ?? 0) !== this.base) this.load(posed);
    let grounded = 0;
    const cellX0 = Math.floor((posed[MIN_X] ?? 0) / STUD_LDU) | 0;
    const cellZ0 = Math.floor((posed[MIN_Z] ?? 0) / STUD_LDU) | 0;
    const cellX1 = Math.ceil((posed[MAX_X] ?? 0) / STUD_LDU) | 0;
    const cellZ1 = Math.ceil((posed[MAX_Z] ?? 0) / STUD_LDU) | 0;
    for (let cellZ = cellZ0; cellZ < cellZ1; cellZ++) {
      for (let cellX = cellX0; cellX < cellX1; cellX++) {
        if (this.seatedAt(cellX, cellZ)) grounded++;
      }
    }
    return grounded;
  };

  around(minX: number, minZ: number, maxX: number, maxZ: number): void {
    this.region.minX = minX;
    this.region.minZ = minZ;
    this.region.maxX = maxX;
    this.region.maxZ = maxZ;
    this.base = Number.NaN;
  }

  private seatedAt(cellX: number, cellZ: number): boolean {
    const column = cellX - this.cellX0;
    const row = cellZ - this.cellZ0;
    if (column >= 0 && column < this.columns && row >= 0 && row < this.rows) {
      return this.seated[row * this.columns + column] === SEATED;
    }
    const box = this.cellBox;
    box.minX = cellX * STUD_LDU;
    box.minZ = cellZ * STUD_LDU;
    box.maxX = box.minX + STUD_LDU;
    box.maxZ = box.minZ + STUD_LDU;
    box.minY = this.base;
    box.maxY = this.base;
    this.placed.touching(box, this.models);
    return this.anySeats(cellX, cellZ, this.base);
  }

  private load(posed: Float64Array): void {
    const region = this.region;
    const base = posed[MIN_Y] ?? 0;
    this.base = base;
    this.cellX0 = Math.floor(region.minX / STUD_LDU);
    this.cellZ0 = Math.floor(region.minZ / STUD_LDU);
    this.columns = Math.max(0, Math.ceil(region.maxX / STUD_LDU) - this.cellX0);
    this.rows = Math.max(0, Math.ceil(region.maxZ / STUD_LDU) - this.cellZ0);
    const cells = this.columns * this.rows;
    if (cells > this.seated.length) this.seated = new Uint8Array(cells);
    else this.seated.fill(0, 0, cells);
    region.minY = base;
    region.maxY = base;
    this.placed.touching(region, this.models);
    for (let row = 0; row < this.rows; row++) {
      for (let column = 0; column < this.columns; column++) {
        if (this.anySeats(this.cellX0 + column, this.cellZ0 + row, base)) {
          this.seated[row * this.columns + column] = SEATED;
        }
      }
    }
  }

  private anySeats(cellX: number, cellZ: number, base: number): boolean {
    for (let m = 0; m < this.models.length; m++) {
      if (this.models[m]?.seatsStudAt(cellX, cellZ, base)) return true;
    }
    return false;
  }
}
