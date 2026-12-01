import { SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import { CELL_BOX_INTS, type CellParts } from "../volume-index.ts";
import { GENDER_MALE, VECTOR_FLOATS, axisDimension, axisSign } from "./connector-table.ts";
import type { SnapMating } from "./mating.ts";
import type { ModelConnectors } from "./model-connectors.ts";

const CELL_SIXTEENTHS = STUD_LDU * SIXTEENTHS_PER_LDU;
const X = 0;
const Y = 1;
const Z = 2;
const BOX_X0 = 0;
const BOX_Z0 = 1;
const BOX_X1 = 2;
const BOX_Z1 = 3;

export interface PlanCells {
  readonly cellX0: number;
  readonly cellZ0: number;
  readonly width: number;
  readonly depth: number;
  readonly parts: CellParts;
}

interface Line {
  dimension: number;
  sign: number;
  end: number;
  across: number;
  half: number;
}

const line: Line = { dimension: X, sign: 1, end: 0, across: 0, half: 0 };

function overlapsBand(from: number, to: number, band: Line): boolean {
  if (band.half === 0) return from <= band.across && to >= band.across;
  return from < band.across + band.half && to > band.across - band.half;
}

function reachesPast(from: number, to: number, band: Line): boolean {
  return band.sign > 0 ? to > band.end : from < band.end;
}

function coveredBeyond(cells: PlanCells, band: Line): boolean {
  const alongX = band.dimension === X;
  const alongCells = alongX ? cells.width : cells.depth;
  const acrossCells = alongX ? cells.depth : cells.width;
  const along0 = (alongX ? cells.cellX0 : cells.cellZ0) * CELL_SIXTEENTHS;
  const across0 = (alongX ? cells.cellZ0 : cells.cellX0) * CELL_SIXTEENTHS;
  const rowFrom = Math.max(0, Math.ceil((band.across - band.half - across0) / CELL_SIXTEENTHS) - 1);
  const rowTo = Math.min(
    acrossCells - 1,
    Math.floor((band.across + band.half - across0) / CELL_SIXTEENTHS),
  );
  const cellFrom =
    band.sign > 0 ? Math.max(0, Math.floor((band.end - along0) / CELL_SIXTEENTHS)) : 0;
  const cellTo =
    band.sign > 0
      ? alongCells - 1
      : Math.min(alongCells - 1, Math.ceil((band.end - along0) / CELL_SIXTEENTHS) - 1);
  const { start, cellBox } = cells.parts;
  for (let row = rowFrom; row <= rowTo; row++) {
    for (let step = cellFrom; step <= cellTo; step++) {
      const cell = alongX ? row * cells.width + step : step * cells.width + row;
      const cornerAlong = along0 + step * CELL_SIXTEENTHS;
      const cornerAcross = across0 + row * CELL_SIXTEENTHS;
      for (let k = start[cell] ?? 0; k < (start[cell + 1] ?? 0); k++) {
        const at = k * CELL_BOX_INTS;
        const x0 = cellBox[at + BOX_X0] ?? 0;
        const z0 = cellBox[at + BOX_Z0] ?? 0;
        const x1 = cellBox[at + BOX_X1] ?? 0;
        const z1 = cellBox[at + BOX_Z1] ?? 0;
        const acrossFrom = cornerAcross + (alongX ? z0 : x0);
        const acrossTo = cornerAcross + (alongX ? z1 : x1);
        if (!overlapsBand(acrossFrom, acrossTo, band)) continue;
        const alongFrom = cornerAlong + (alongX ? x0 : z0);
        const alongTo = cornerAlong + (alongX ? x1 : z1);
        if (reachesPast(alongFrom, alongTo, band)) return true;
      }
    }
  }
  return false;
}

function engagingEnd(model: ModelConnectors, mating: SnapMating, c: number, band: Line): void {
  const axis = model.axis[c] ?? 0;
  band.dimension = axisDimension(axis);
  band.sign = axisSign(axis);
  const across = band.dimension === X ? Z : X;
  const origin = model.origin[c * VECTOR_FLOATS + band.dimension] ?? 0;
  const shape = model.shape[c] ?? 0;
  const gender = model.gender[c] ?? GENDER_MALE;
  const length = mating.shapes.length(shape) * SIXTEENTHS_PER_LDU;
  band.end = gender === GENDER_MALE ? origin + band.sign * length : origin;
  band.across = model.origin[c * VECTOR_FLOATS + across] ?? 0;
  band.half = mating.widest(shape, gender) * SIXTEENTHS_PER_LDU;
}

function isLevel(axis: number): boolean {
  return axis >= 0 && axisDimension(axis) !== Y;
}

export class SideConnectors {
  private constructor(
    readonly count: number,
    readonly connector: Uint32Array,
    readonly axis: Int8Array,
    readonly gender: Uint8Array,
    readonly endX: Float64Array,
    readonly endZ: Float64Array,
  ) {}

  static of(model: ModelConnectors, mating: SnapMating, cells: PlanCells): SideConnectors {
    const picked = new Uint32Array(model.count);
    const ends = new Float64Array(model.count);
    let count = 0;
    for (let c = 0; c < model.count; c++) {
      if (!isLevel(model.axis[c] ?? -1)) continue;
      engagingEnd(model, mating, c, line);
      if (coveredBeyond(cells, line)) continue;
      picked[count] = c;
      ends[count] = line.end;
      count++;
    }
    const connector = picked.slice(0, count);
    const axis = new Int8Array(count);
    const gender = new Uint8Array(count);
    const endX = new Float64Array(count);
    const endZ = new Float64Array(count);
    for (let k = 0; k < count; k++) {
      const c = connector[k] ?? 0;
      const code = model.axis[c] ?? 0;
      axis[k] = code;
      gender[k] = model.gender[c] ?? GENDER_MALE;
      const alongX = axisDimension(code) === X;
      const end = (ends[k] ?? 0) / SIXTEENTHS_PER_LDU;
      endX[k] = alongX ? end : (model.origin[c * VECTOR_FLOATS + X] ?? 0) / SIXTEENTHS_PER_LDU;
      endZ[k] = alongX ? (model.origin[c * VECTOR_FLOATS + Z] ?? 0) / SIXTEENTHS_PER_LDU : end;
    }
    return new SideConnectors(count, connector, axis, gender, endX, endZ);
  }
}
