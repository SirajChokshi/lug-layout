import { STUD_LDU, planeHypotInto } from "@brr/math";
import { BOX_FLOATS, type LocalBox } from "./local-box.ts";
import type { PierKit } from "./pier-kit.ts";
import type { Placeable } from "./placeable.ts";
import { posedBoxInto, posedCell } from "./placed-chunks.ts";

const ON_LATTICE = 1;
const QUARTER_TURNS = 4;
const CELL_INTS = 2;
const NO_KIT = -1;
const FIRST_CAPACITY = 64;
const MIN_X = 0;
const MIN_Z = 2;
const MAX_X = 3;
const MAX_Z = 5;
const ON_THE_TABLE = 0;

export interface PierGeometry {
  readonly topLdu: number;
  readonly topStuds: Int32Array;
}

export function pierGeometry({ studLattice }: Placeable): PierGeometry | null {
  const { onLattice, cellX, cellZ, baseLdu } = studLattice;
  let topLdu = Number.NEGATIVE_INFINITY;
  let count = 0;
  for (let s = 0; s < onLattice.length; s++) {
    if (onLattice[s] !== ON_LATTICE) continue;
    const base = baseLdu[s] ?? 0;
    if (base > topLdu) {
      topLdu = base;
      count = 0;
    }
    if (base === topLdu) count++;
  }
  if (count === 0) return null;
  const topStuds = new Int32Array(count * CELL_INTS);
  let at = 0;
  for (let s = 0; s < onLattice.length; s++) {
    if (onLattice[s] !== ON_LATTICE || baseLdu[s] !== topLdu) continue;
    topStuds[at++] = cellX[s] ?? 0;
    topStuds[at++] = cellZ[s] ?? 0;
  }
  return { topLdu, topStuds };
}

function before(ax: number, az: number, bx: number, bz: number): boolean {
  return ax < bx || (ax === bx && az < bz);
}

export class PierSites {
  private cellX = new Int32Array(FIRST_CAPACITY);
  private cellZ = new Int32Array(FIRST_CAPACITY);
  private cells = 0;
  private siteX = new Int32Array(FIRST_CAPACITY);
  private siteZ = new Int32Array(FIRST_CAPACITY);
  private siteRot = new Uint8Array(FIRST_CAPACITY);
  private siteMates = new Int32Array(FIRST_CAPACITY);
  private siteDistance = new Float64Array(FIRST_CAPACITY);
  private order = new Int32Array(FIRST_CAPACITY);
  private readonly cell = new Int32Array(CELL_INTS);
  private readonly posed = new Float64Array(BOX_FLOATS);
  private readonly offset = new Float64Array(CELL_INTS);

  kitOf(kits: ReadonlyArray<PierKit>, antiStuds: Int32Array): number {
    this.load(antiStuds);
    for (let kit = 0; kit < kits.length; kit++) {
      const footprint = kits[kit]?.footprint;
      if (!footprint) continue;
      const { narrow, wide } = footprint;
      for (let c = 0; c < this.cells; c++) {
        const x = this.cellX[c] ?? 0;
        const z = this.cellZ[c] ?? 0;
        if (this.liesOn(x, z, narrow, wide) || this.liesOn(x, z, wide, narrow)) return kit;
      }
    }
    return NO_KIT;
  }

  rank(
    geometry: PierGeometry,
    box: LocalBox,
    antiStuds: Int32Array,
    centreX: number,
    centreZ: number,
  ): number {
    const studs = geometry.topStuds;
    if (studs.length === 0 || antiStuds.length === 0) return 0;
    this.load(antiStuds);
    this.siteCapacity(this.cells * QUARTER_TURNS);
    const cell = this.cell;
    const posed = this.posed;
    const offset = this.offset;
    let count = 0;
    for (let rot = 0; rot < QUARTER_TURNS; rot++) {
      posedCell(0, 0, rot, studs[0] ?? 0, studs[1] ?? 0, cell);
      const onX = cell[0] ?? 0;
      const onZ = cell[1] ?? 0;
      for (let c = 0; c < this.cells; c++) {
        const x = ((this.cellX[c] ?? 0) - onX) * STUD_LDU;
        const z = ((this.cellZ[c] ?? 0) - onZ) * STUD_LDU;
        let mates = 0;
        for (let s = 0; s < studs.length; s += CELL_INTS) {
          posedCell(x, z, rot, studs[s] ?? 0, studs[s + 1] ?? 0, cell);
          if (this.holds(cell[0] ?? 0, cell[1] ?? 0)) mates++;
        }
        posedBoxInto(box, x, z, ON_THE_TABLE, rot, posed);
        offset[0] = ((posed[MIN_X] ?? 0) + (posed[MAX_X] ?? 0)) / 2 - centreX;
        offset[1] = ((posed[MIN_Z] ?? 0) + (posed[MAX_Z] ?? 0)) / 2 - centreZ;
        planeHypotInto(offset, 0, this.siteDistance, count);
        this.siteX[count] = x;
        this.siteZ[count] = z;
        this.siteRot[count] = rot;
        this.siteMates[count] = mates;
        this.order[count] = count;
        count++;
      }
    }
    this.sortSites(count);
    return count;
  }

  x(rank: number): number {
    return this.siteX[this.order[rank] ?? 0] ?? 0;
  }

  z(rank: number): number {
    return this.siteZ[this.order[rank] ?? 0] ?? 0;
  }

  rot(rank: number): number {
    return this.siteRot[this.order[rank] ?? 0] ?? 0;
  }

  mates(rank: number): number {
    return this.siteMates[this.order[rank] ?? 0] ?? 0;
  }

  private load(antiStuds: Int32Array): void {
    this.cellCapacity(antiStuds.length / CELL_INTS);
    this.cells = 0;
    for (let i = 0; i + 1 < antiStuds.length; i += CELL_INTS) {
      const x = antiStuds[i] ?? 0;
      const z = antiStuds[i + 1] ?? 0;
      let at = this.cells;
      while (at > 0 && before(x, z, this.cellX[at - 1] ?? 0, this.cellZ[at - 1] ?? 0)) at--;
      if (at > 0 && this.cellX[at - 1] === x && this.cellZ[at - 1] === z) continue;
      this.cellX.copyWithin(at + 1, at, this.cells);
      this.cellZ.copyWithin(at + 1, at, this.cells);
      this.cellX[at] = x;
      this.cellZ[at] = z;
      this.cells++;
    }
  }

  private holds(x: number, z: number): boolean {
    let low = 0;
    let high = this.cells;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (before(this.cellX[middle] ?? 0, this.cellZ[middle] ?? 0, x, z)) low = middle + 1;
      else high = middle;
    }
    return low < this.cells && this.cellX[low] === x && this.cellZ[low] === z;
  }

  private liesOn(x: number, z: number, columns: number, rows: number): boolean {
    for (let i = 0; i < columns; i++) {
      for (let j = 0; j < rows; j++) {
        if (!this.holds(x + i, z + j)) return false;
      }
    }
    return true;
  }

  private ranksBefore(a: number, b: number): boolean {
    const mates = (this.siteMates[b] ?? 0) - (this.siteMates[a] ?? 0);
    if (mates !== 0) return mates < 0;
    const distanceA = this.siteDistance[a] ?? 0;
    const distanceB = this.siteDistance[b] ?? 0;
    if (distanceA !== distanceB) return distanceA < distanceB;
    const rot = (this.siteRot[a] ?? 0) - (this.siteRot[b] ?? 0);
    if (rot !== 0) return rot < 0;
    return before(this.siteX[a] ?? 0, this.siteZ[a] ?? 0, this.siteX[b] ?? 0, this.siteZ[b] ?? 0);
  }

  private sortSites(count: number): void {
    const order = this.order;
    for (let i = 1; i < count; i++) {
      const site = order[i] ?? 0;
      let at = i;
      while (at > 0 && this.ranksBefore(site, order[at - 1] ?? 0)) {
        order[at] = order[at - 1] ?? 0;
        at--;
      }
      order[at] = site;
    }
  }

  private cellCapacity(cells: number): void {
    if (cells <= this.cellX.length) return;
    const capacity = grown(this.cellX.length, cells);
    this.cellX = new Int32Array(capacity);
    this.cellZ = new Int32Array(capacity);
  }

  private siteCapacity(sites: number): void {
    if (sites <= this.order.length) return;
    const capacity = grown(this.order.length, sites);
    this.siteX = new Int32Array(capacity);
    this.siteZ = new Int32Array(capacity);
    this.siteRot = new Uint8Array(capacity);
    this.siteMates = new Int32Array(capacity);
    this.siteDistance = new Float64Array(capacity);
    this.order = new Int32Array(capacity);
  }
}

function grown(capacity: number, needed: number): number {
  let next = capacity;
  while (next < needed) next *= 2;
  return next;
}
