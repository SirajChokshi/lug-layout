import {
  EMPTY_COLUMN,
  PART_CELL_HEIGHT_INTS,
  PART_CELL_PLAN_INTS,
  type InstanceFooting,
  type ModelCells,
  type ModelPartCells,
  type ModelStudCover,
  type PartShapeAsset,
  type PartModel,
  type PartModelLattice,
} from "@brr/catalog";
import {
  type CellParts,
  type PartInstances,
  type RoadSurface,
  type SubmodelInstances,
} from "@brr/domain";
import {
  IDENTIFICATION_ACCEPTED_DEVIATION_LDU,
  IDENTIFICATION_REPRESENTATION_GUARD_LDU,
  PLATE_LDU,
  SIXTEENTHS_PER_LDU,
  STUD_LDU,
} from "@brr/math";
import type { Vec3 } from "@brr/schema/bundle";
import { INSTANCE_MATRIX_FLOATS, type StudInstances } from "@brr/render";
import type { ChunkPartInstances } from "../scene/placements.ts";
import { bakedVisible, withStuds } from "../scene/stud-stream.ts";
import type { ColorTable, ModelCredit } from "../scene/viewer-scene.ts";
import { LatticeSeats } from "./lattice-seats.ts";
import { BOX_FLOATS, type LocalBox } from "./local-box.ts";
import { roadCells } from "./road-surface.ts";
import type { ItemSize, StudPair } from "./size-labels.ts";

type PlaceableKind = "baseplate" | "road-plate" | "model";

export type PlaceablePartCells = ModelPartCells & CellParts;

const CELL_SIXTEENTHS = STUD_LDU * SIXTEENTHS_PER_LDU;

export interface PlaceableCells {
  readonly cellX0: number;
  readonly cellZ0: number;
  readonly width: number;
  readonly depth: number;
  readonly footprint: Uint8Array;
  readonly columnBottom: Int16Array;
  readonly columnTop: Int16Array;
  readonly footing: InstanceFooting;
  readonly parts: PlaceablePartCells;
  readonly footprintCells: number;
  readonly flatCells: number;
  readonly heightPlates: number;
}

interface StudLattice {
  readonly onLattice: Uint8Array;
  readonly cellX: Int32Array;
  readonly cellZ: Int32Array;
  readonly baseLdu: Int32Array;
  readonly seats: LatticeSeats;
}

export interface Placeable {
  readonly id: string;
  readonly label: string;
  readonly group: string;
  readonly groupLabel: string;
  readonly kind: PlaceableKind;
  readonly worldColor: number;
  readonly parts: ChunkPartInstances;
  readonly partTransforms: PartInstances;
  readonly studs: StudInstances;
  readonly studLattice: StudLattice;
  readonly studsPending: boolean;
  readonly bakedCoveredStuds: number | null;
  readonly baseStuds: StudPair | null;
  readonly cells: PlaceableCells;
  readonly box: LocalBox;
  readonly partBoxes: Float32Array;
  readonly seatedTops: Uint8Array;
  readonly frameShift: Vec3;
  readonly seatOffset: Vec3;
  readonly farModel: number | null;
  readonly credit: ModelCredit | null;
  readonly road: RoadSurface | null;
  readonly flatTopSixteenths: number | null;
  readonly slabBoxes: Float32Array;
  readonly glyph: Uint8Array | null;
  readonly restTie: RestTie | null;
  readonly restDipLdu: number;
}

type RestVoters = "footing" | "uprightStuds";

export interface RestTie {
  readonly voters: RestVoters;
  readonly offsets: number;
  readonly studs: number;
}

const HALF_STUD_LDU = STUD_LDU / 2;
const NO_SEAT_OFFSET_3D: Vec3 = [0, 0, 0];
export const NO_VARIANT_OFFSET: Vec3 = [0, 0, 0];
export type PlacementModel = Omit<PartModel, "studCover"> & {
  readonly studCover: ModelStudCover | null;
};

export const FOOTPRINT_NONE = 0;
export const FOOTPRINT_ANTI_STUD = 1;
export const FOOTPRINT_FLAT = 2;
export const FOOTPRINT_UNENCLOSED = 3;

function instanceBoxes(
  instances: ChunkPartInstances,
  parts: ReadonlyArray<PartShapeAsset>,
): Float32Array {
  const boxes = new Float32Array(instances.count * BOX_FLOATS);
  for (let i = 0; i < instances.count; i++) {
    const part = parts[instances.partIndex[i] ?? 0];
    if (!part) continue;
    const m = instances.matrices;
    const o = i * INSTANCE_MATRIX_FLOATS;
    const b = i * BOX_FLOATS;
    for (let axis = 0; axis < 3; axis++) {
      let lo = m[o + axis * 4 + 3] ?? 0;
      let hi = lo;
      for (let k = 0; k < 3; k++) {
        const coefficient = m[o + axis * 4 + k] ?? 0;
        const a = coefficient * (part.boundsMin[k] ?? 0);
        const c = coefficient * (part.boundsMax[k] ?? 0);
        lo += Math.min(a, c);
        hi += Math.max(a, c);
      }
      boxes[b + axis] = lo;
      boxes[b + 3 + axis] = hi;
    }
  }
  return boxes;
}

function identifiedLdu(value: number): number | null {
  const sixteenth = Math.round(value * SIXTEENTHS_PER_LDU) / SIXTEENTHS_PER_LDU + 0;
  return Math.abs(value - sixteenth) <= IDENTIFICATION_ACCEPTED_DEVIATION_LDU ? sixteenth : null;
}

function latticeCell(centre: number): number | null {
  const identified = identifiedLdu(centre);
  if (identified === null) return null;
  const cell = (identified - HALF_STUD_LDU) / STUD_LDU;
  return Number.isInteger(cell) ? cell : null;
}

const ROW_X = 0;
const ROW_Y = 1;
const ROW_Z = 2;
const COLUMN_Y = 1;
const COLUMN_TRANSLATION = 3;

function composed(
  outer: Float64Array,
  o: number,
  inner: Float32Array,
  n: number,
  row: number,
  column: number,
): number {
  const translation = column === COLUMN_TRANSLATION ? (outer[o + row * 4 + 3] ?? 0) : 0;
  return (
    (outer[o + row * 4] ?? 0) * (inner[n + column] ?? 0) +
    (outer[o + row * 4 + 1] ?? 0) * (inner[n + 4 + column] ?? 0) +
    (outer[o + row * 4 + 2] ?? 0) * (inner[n + 8 + column] ?? 0) +
    translation
  );
}

function studLattice(
  transforms: PartInstances,
  parts: ReadonlyArray<PartShapeAsset>,
  cover: ModelStudCover | undefined,
  count: number,
): StudLattice {
  const onLattice = new Uint8Array(count);
  const cellX = new Int32Array(count);
  const cellZ = new Int32Array(count);
  const baseLdu = new Int32Array(count);
  const m = transforms.matrices;
  let stud = 0;
  let visible = 0;
  for (let i = 0; i < transforms.count; i++) {
    const part = parts[transforms.partIndex[i] ?? 0];
    if (!part) continue;
    const o = i * INSTANCE_MATRIX_FLOATS;
    for (let s = 0; s < part.studPrimitiveIndex.length; s++, stud++) {
      if (!bakedVisible(cover, stud)) continue;
      const at = visible++;
      const n = s * INSTANCE_MATRIX_FLOATS;
      const local = part.studMatrices;
      const upright =
        composed(m, o, local, n, ROW_X, COLUMN_Y) === 0 &&
        composed(m, o, local, n, ROW_Z, COLUMN_Y) === 0 &&
        composed(m, o, local, n, ROW_Y, COLUMN_Y) > 0;
      const x = latticeCell(composed(m, o, local, n, ROW_X, COLUMN_TRANSLATION));
      const z = latticeCell(composed(m, o, local, n, ROW_Z, COLUMN_TRANSLATION));
      const base = identifiedLdu(composed(m, o, local, n, ROW_Y, COLUMN_TRANSLATION));
      if (!upright || x === null || z === null || base === null || !Number.isInteger(base)) {
        continue;
      }
      onLattice[at] = 1;
      cellX[at] = x;
      cellZ[at] = z;
      baseLdu[at] = base;
    }
  }
  if (visible !== count) {
    throw new Error(
      `the part transforms give ${visible} visible studs but the render has ${count}`,
    );
  }
  return {
    onLattice,
    cellX,
    cellZ,
    baseLdu,
    seats: new LatticeSeats(onLattice, cellX, cellZ, baseLdu),
  };
}

function noStudsOffered(count: number): StudLattice {
  const onLattice = new Uint8Array(count);
  const cellX = new Int32Array(count);
  const cellZ = new Int32Array(count);
  const baseLdu = new Int32Array(count);
  return {
    onLattice,
    cellX,
    cellZ,
    baseLdu,
    seats: new LatticeSeats(onLattice, cellX, cellZ, baseLdu),
  };
}

function wholeCells(ldu: number, what: string): number {
  const cells = ldu / STUD_LDU;
  if (!Number.isInteger(cells)) {
    throw new Error(`${what} ${ldu} LDU is not on the 20 LDU cell grid after the lattice shift`);
  }
  return cells;
}

function bakedPartCells(parts: ModelPartCells | null, label: string): PlaceablePartCells {
  if (!parts)
    throw new Error(`model ${label} has no part cells from the bake, so it cannot be placed`);
  return parts;
}

function slabPartCells(cells: number, bottomLdu: number, topLdu: number): PlaceablePartCells {
  const start = Int32Array.from({ length: cells + 1 }, (_, c) => c);
  const cellBox = new Int16Array(cells * PART_CELL_PLAN_INTS);
  const heightBox = new Int32Array(cells * PART_CELL_HEIGHT_INTS);
  for (let c = 0; c < cells; c++) {
    cellBox[c * PART_CELL_PLAN_INTS + 2] = CELL_SIXTEENTHS;
    cellBox[c * PART_CELL_PLAN_INTS + 3] = CELL_SIXTEENTHS;
    heightBox[c * PART_CELL_HEIGHT_INTS] = Math.floor(bottomLdu * SIXTEENTHS_PER_LDU);
    heightBox[c * PART_CELL_HEIGHT_INTS + 1] = Math.ceil(topLdu * SIXTEENTHS_PER_LDU);
  }
  return { start, instance: new Uint32Array(cells), cellBox, heightBox };
}

function modelCells(cells: ModelCells, shift: Vec3, label: string): PlaceableCells {
  const footprint = new Uint8Array(cells.width * cells.depth);
  for (const cell of cells.footprint) footprint[cell] = FOOTPRINT_ANTI_STUD;
  for (const cell of cells.flat) footprint[cell] = FOOTPRINT_FLAT;
  for (const cell of cells.unenclosed) footprint[cell] = FOOTPRINT_UNENCLOSED;
  const columnBottom = new Int16Array(cells.columnBottom.length);
  const columnTop = new Int16Array(cells.columnTop.length);
  let heightPlates = 0;
  for (let i = 0; i < columnTop.length; i++) {
    const top = cells.columnTop[i] ?? EMPTY_COLUMN;
    if (top === EMPTY_COLUMN) {
      columnBottom[i] = EMPTY_COLUMN;
      columnTop[i] = EMPTY_COLUMN;
      continue;
    }
    columnBottom[i] = Math.max(0, cells.columnBottom[i] ?? 0);
    columnTop[i] = Math.max(0, top);
    heightPlates = Math.max(heightPlates, columnTop[i] ?? 0);
  }
  return {
    cellX0: wholeCells(cells.originX + shift[0], `${label} cell origin x`),
    cellZ0: wholeCells(cells.originZ + shift[2], `${label} cell origin z`),
    width: cells.width,
    depth: cells.depth,
    footprint,
    columnBottom,
    columnTop,
    footing: cells.footing,
    parts: bakedPartCells(cells.partCells, label),
    footprintCells: cells.footprint.length,
    flatCells: cells.flat.length,
    heightPlates,
  };
}

function everyCellOfOneInstance(cells: number): InstanceFooting {
  const cell = new Uint32Array(cells);
  for (let c = 0; c < cells; c++) cell[c] = c;
  return { instance: new Uint32Array(cells), cell };
}

function partCells(part: PartShapeAsset, shift: Vec3): PlaceableCells {
  if (part.cells) return modelCells(part.cells, shift, part.id);
  const cellX0 = wholeCells(part.boundsMin[0], `${part.id} min x`);
  const cellZ0 = wholeCells(part.boundsMin[2], `${part.id} min z`);
  const width = wholeCells(part.boundsMax[0], `${part.id} max x`) - cellX0;
  const depth = wholeCells(part.boundsMax[2], `${part.id} max z`) - cellZ0;
  const heightPlates = Math.max(0, Math.ceil((part.boundsMax[1] + shift[1]) / PLATE_LDU));
  return {
    cellX0,
    cellZ0,
    width,
    depth,
    footprint: new Uint8Array(width * depth),
    columnBottom: new Int16Array(width * depth),
    columnTop: new Int16Array(width * depth).fill(heightPlates),
    footing: everyCellOfOneInstance(width * depth),
    parts: slabPartCells(width * depth, part.boundsMin[1] + shift[1], part.boundsMax[1] + shift[1]),
    footprintCells: 0,
    flatCells: 0,
    heightPlates,
  };
}

interface PlanBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

function enclosedFootprintBounds(cells: ModelCells): PlanBounds | null {
  let minI = Number.POSITIVE_INFINITY;
  let maxI = Number.NEGATIVE_INFINITY;
  let minJ = Number.POSITIVE_INFINITY;
  let maxJ = Number.NEGATIVE_INFINITY;
  let unenclosed = 0;
  for (const cell of cells.footprint) {
    while (unenclosed < cells.unenclosed.length && (cells.unenclosed[unenclosed] ?? 0) < cell) {
      unenclosed++;
    }
    if (cells.unenclosed[unenclosed] === cell) continue;
    const i = cell % cells.width;
    const j = Math.floor(cell / cells.width);
    minI = Math.min(minI, i);
    maxI = Math.max(maxI, i);
    minJ = Math.min(minJ, j);
    maxJ = Math.max(maxJ, j);
  }
  if (minI > maxI) return null;
  return {
    minX: cells.originX + minI * STUD_LDU,
    maxX: cells.originX + (maxI + 1) * STUD_LDU,
    minZ: cells.originZ + minJ * STUD_LDU,
    maxZ: cells.originZ + (maxJ + 1) * STUD_LDU,
  };
}

function phaseShift(phase: number): number {
  return HALF_STUD_LDU - phase;
}

function pivotOnStudCorner(centre: number): number {
  return Math.round(centre / STUD_LDU) * STUD_LDU;
}

interface RestHeight {
  readonly restingOn: number;
  readonly dipLdu: number;
  readonly tie: RestTie | null;
}

interface OffsetTie {
  readonly offsets: number;
  readonly votes: number;
}

interface OffsetVote {
  readonly offset: number | null;
  readonly tie: OffsetTie | null;
}

const IDENTIFIED_SIXTEENTHS = IDENTIFICATION_ACCEPTED_DEVIATION_LDU * SIXTEENTHS_PER_LDU;
const NO_DIP_LDU = 0;
const ONE_SIXTEENTH = 1;

function offsetFromGrid(ldu: number): number {
  const sixteenths = ldu * SIXTEENTHS_PER_LDU;
  return sixteenths - Math.round(sixteenths);
}

function apart(a: number, b: number): number {
  const along = Math.abs(a - b);
  return Math.min(along, ONE_SIXTEENTH - along);
}

function undersideLdu(transforms: PartInstances, part: PartShapeAsset, instance: number): number {
  const m = transforms.matrices;
  const o = instance * INSTANCE_MATRIX_FLOATS;
  let lowest = m[o + ROW_Y * 4 + COLUMN_TRANSLATION] ?? 0;
  for (let k = 0; k < 3; k++) {
    const coefficient = m[o + ROW_Y * 4 + k] ?? 0;
    lowest += Math.min(
      coefficient * (part.boundsMin[k] ?? 0),
      coefficient * (part.boundsMax[k] ?? 0),
    );
  }
  return lowest;
}

function footingOffsets(
  transforms: PartInstances,
  parts: ReadonlyArray<PartShapeAsset>,
  footing: InstanceFooting,
): Float64Array {
  const offsets = new Float64Array(footing.instance.length);
  let count = 0;
  let instance = -1;
  let offset = 0;
  for (let f = 0; f < footing.instance.length; f++) {
    const seated = footing.instance[f] ?? 0;
    if (seated !== instance) {
      const part = parts[transforms.partIndex[seated] ?? -1];
      if (!part) continue;
      instance = seated;
      offset = offsetFromGrid(undersideLdu(transforms, part, seated));
    }
    offsets[count++] = offset;
  }
  return offsets.subarray(0, count).toSorted();
}

function footingUnderside(
  transforms: PartInstances,
  parts: ReadonlyArray<PartShapeAsset>,
  footing: InstanceFooting,
  offset: number,
): number | null {
  for (let f = 0; f < footing.instance.length; f++) {
    const seated = footing.instance[f] ?? 0;
    const part = parts[transforms.partIndex[seated] ?? -1];
    if (!part) continue;
    const underside = undersideLdu(transforms, part, seated);
    if (offsetFromGrid(underside) === offset) return underside;
  }
  return null;
}

function uprightStudOffsets(
  transforms: PartInstances,
  parts: ReadonlyArray<PartShapeAsset>,
): Float64Array {
  let total = 0;
  for (let i = 0; i < transforms.count; i++) {
    total += parts[transforms.partIndex[i] ?? 0]?.studPrimitiveIndex.length ?? 0;
  }
  const offsets = new Float64Array(total);
  const m = transforms.matrices;
  let count = 0;
  for (let i = 0; i < transforms.count; i++) {
    const part = parts[transforms.partIndex[i] ?? 0];
    if (!part) continue;
    const o = i * INSTANCE_MATRIX_FLOATS;
    const local = part.studMatrices;
    for (let s = 0; s < part.studPrimitiveIndex.length; s++) {
      const n = s * INSTANCE_MATRIX_FLOATS;
      const upright =
        composed(m, o, local, n, ROW_X, COLUMN_Y) === 0 &&
        composed(m, o, local, n, ROW_Z, COLUMN_Y) === 0 &&
        composed(m, o, local, n, ROW_Y, COLUMN_Y) > 0;
      if (upright) {
        offsets[count++] = offsetFromGrid(composed(m, o, local, n, ROW_Y, COLUMN_TRANSLATION));
      }
    }
  }
  return offsets.subarray(0, count).toSorted();
}

interface DistinctOffsets {
  readonly values: Float64Array;
  readonly below: Uint32Array;
}

function distinctOffsets(sorted: Float64Array): DistinctOffsets {
  const values = new Float64Array(sorted.length);
  const below = new Uint32Array(sorted.length + 1);
  let distinct = 0;
  for (let i = 0; i < sorted.length; i++) {
    const offset = sorted[i] ?? 0;
    if (distinct > 0 && values[distinct - 1] === offset) continue;
    values[distinct] = offset;
    below[distinct] = i;
    distinct++;
  }
  below[distinct] = sorted.length;
  return { values: values.slice(0, distinct), below: below.slice(0, distinct + 1) };
}

function firstAtLeast(values: Float64Array, value: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((values[mid] ?? 0) < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function firstAbove(values: Float64Array, value: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((values[mid] ?? 0) <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function votesBetween({ values, below }: DistinctOffsets, from: number, to: number): number {
  return (below[firstAbove(values, to)] ?? 0) - (below[firstAtLeast(values, from)] ?? 0);
}

function sharingOffset(offsets: DistinctOffsets, offset: number): number {
  const from = offset - IDENTIFIED_SIXTEENTHS;
  const to = offset + IDENTIFIED_SIXTEENTHS;
  return (
    votesBetween(offsets, from - ONE_SIXTEENTH, to - ONE_SIXTEENTH) +
    votesBetween(offsets, from, to) +
    votesBetween(offsets, from + ONE_SIXTEENTH, to + ONE_SIXTEENTH)
  );
}

function offsetVote(sorted: Float64Array): OffsetVote {
  const offsets = distinctOffsets(sorted);
  const { values, below } = offsets;
  const shared = Uint32Array.from(values, (offset) => sharingOffset(offsets, offset));
  const most = shared.reduce((a, b) => Math.max(a, b), 0);
  if (most === 0) return { offset: null, tie: null };
  let winner: number | null = null;
  let winnerVotes = 0;
  let first: number | null = null;
  let previous: number | null = null;
  let groups = 0;
  for (let k = 0; k < values.length; k++) {
    if (shared[k] !== most) continue;
    const offset = values[k] ?? 0;
    if (previous === null || offset - previous > IDENTIFIED_SIXTEENTHS) groups++;
    first ??= offset;
    previous = offset;
    const votes = (below[k + 1] ?? 0) - (below[k] ?? 0);
    if (votes > winnerVotes) {
      winner = offset;
      winnerVotes = votes;
    }
  }
  if (groups > 1 && first !== null && previous !== null) {
    if (apart(first, previous) <= IDENTIFIED_SIXTEENTHS) groups--;
  }
  return groups > 1
    ? { offset: null, tie: { offsets: groups, votes: most } }
    : { offset: winner, tie: null };
}

function asRepresented(cells: ModelCells, restingOn: number): number {
  return Math.abs(restingOn - cells.restY) <= IDENTIFICATION_REPRESENTATION_GUARD_LDU
    ? cells.restY
    : restingOn;
}

function asAuthored(cells: ModelCells, voters: RestVoters, tie: OffsetTie | null): RestHeight {
  return {
    restingOn: cells.restY,
    dipLdu: 0,
    tie: tie === null ? null : { voters, offsets: tie.offsets, studs: tie.votes },
  };
}

function sixteenthsAtOrAbove(ldu: number): number {
  const sixteenths = (ldu - IDENTIFICATION_REPRESENTATION_GUARD_LDU) * SIXTEENTHS_PER_LDU;
  return Math.ceil(sixteenths) / SIXTEENTHS_PER_LDU;
}

function restOnFooting(
  transforms: PartInstances,
  parts: ReadonlyArray<PartShapeAsset>,
  cells: ModelCells,
  sorted: Float64Array,
): RestHeight {
  const { offset, tie } = offsetVote(sorted);
  const underside =
    offset === null ? null : footingUnderside(transforms, parts, cells.footing, offset);
  if (offset === null || underside === null) return asAuthored(cells, "footing", tie);
  const restingOn = asRepresented(cells, underside + sixteenthsAtOrAbove(cells.restY - underside));
  return { restingOn, dipLdu: Math.max(0, restingOn - cells.restY), tie: null };
}

function restOnUprightStuds(cells: ModelCells, sorted: Float64Array): RestHeight {
  const { offset, tie } = offsetVote(sorted);
  if (offset === null) return asAuthored(cells, "uprightStuds", tie);
  const steps = Math.round(cells.restY * SIXTEENTHS_PER_LDU - offset);
  const restingOn = asRepresented(cells, (steps + offset) / SIXTEENTHS_PER_LDU);
  return { restingOn, dipLdu: Math.max(0, restingOn - cells.restY), tie: null };
}

function restHeight(
  transforms: PartInstances,
  parts: ReadonlyArray<PartShapeAsset>,
  cells: ModelCells,
): RestHeight {
  const footing = footingOffsets(transforms, parts, cells.footing);
  return footing.length > 0
    ? restOnFooting(transforms, parts, cells, footing)
    : restOnUprightStuds(cells, uprightStudOffsets(transforms, parts));
}

function modelFrameShift(
  lattice: PartModelLattice,
  cells: ModelCells,
  restingOn: number,
  variantOffset: Vec3,
): Vec3 {
  const shiftX = phaseShift(lattice.phaseX);
  const shiftZ = phaseShift(lattice.phaseZ);
  const plan = enclosedFootprintBounds(cells) ?? {
    minX: lattice.aabbMin[0],
    maxX: lattice.aabbMax[0],
    minZ: lattice.aabbMin[2],
    maxZ: lattice.aabbMax[2],
  };
  const centreX = (plan.minX + plan.maxX) / 2 + shiftX - variantOffset[0];
  const centreZ = (plan.minZ + plan.maxZ) / 2 + shiftZ - variantOffset[2];
  return [shiftX - pivotOnStudCorner(centreX), -restingOn, shiftZ - pivotOnStudCorner(centreZ)];
}

function shiftTranslations(out: Float32Array | Float64Array, count: number, shift: Vec3): void {
  for (let i = 0; i < count; i++) {
    const o = i * INSTANCE_MATRIX_FLOATS;
    out[o + 3] = (out[o + 3] ?? 0) + shift[0];
    out[o + 7] = (out[o + 7] ?? 0) + shift[1];
    out[o + 11] = (out[o + 11] ?? 0) + shift[2];
  }
}

function shifted(matrices: Float32Array, count: number, shift: Vec3): Float32Array {
  const out = Float32Array.from(matrices);
  shiftTranslations(out, count, shift);
  return out;
}

function shiftedTransforms(matrices: Float64Array, count: number, shift: Vec3): Float64Array {
  const out = Float64Array.from(matrices);
  shiftTranslations(out, count, shift);
  return out;
}

function shiftedSubmodels(submodels: SubmodelInstances, shift: Vec3): SubmodelInstances {
  return { ...submodels, matrices: shiftedTransforms(submodels.matrices, submodels.count, shift) };
}

function restPlaneSixteenths(dipLdu: number, ldu: number): number {
  return Math.round((ldu + dipLdu / 2) * SIXTEENTHS_PER_LDU);
}

export function restPlaneLdu(dipLdu: number, ldu: number): number {
  return restPlaneSixteenths(dipLdu, ldu) / SIXTEENTHS_PER_LDU;
}

function isAxisAligned(matrices: Float32Array, o: number): boolean {
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      const entry = matrices[o + row * 4 + col] ?? 0;
      if (entry !== 0 && entry !== 1 && entry !== -1) return false;
    }
  }
  return true;
}

function belowRestPlane(
  instances: ChunkPartInstances,
  partBoxes: Float32Array,
  dipLdu: number,
): Float32Array {
  const slab: number[] = [];
  for (let i = 0; i < instances.count; i++) {
    const b = i * BOX_FLOATS;
    const bottom = partBoxes[b + 1] ?? 0;
    if (restPlaneSixteenths(dipLdu, bottom) >= 0) continue;
    if (!isAxisAligned(instances.matrices, i * INSTANCE_MATRIX_FLOATS)) continue;
    slab.push(
      partBoxes[b] ?? 0,
      bottom,
      partBoxes[b + 2] ?? 0,
      partBoxes[b + 3] ?? 0,
      Math.min(0, partBoxes[b + 4] ?? 0),
      partBoxes[b + 5] ?? 0,
    );
  }
  return Float32Array.from(slab);
}

function shiftedBox(min: Vec3, max: Vec3, shift: Vec3): LocalBox {
  return {
    min: [min[0] + shift[0], min[1] + shift[1], min[2] + shift[2]],
    max: [max[0] + shift[0], max[1] + shift[1], max[2] + shift[2]],
  };
}

export function modelPlaceable(
  id: string,
  name: string,
  label: string,
  model: PlacementModel,
  credit: ModelCredit,
  parts: ReadonlyArray<PartShapeAsset>,
  colors: ColorTable,
  farModel: number | null,
  variantOffset: Vec3 = NO_VARIANT_OFFSET,
  frame: Vec3 | null = null,
): Placeable {
  const { lattice, cells } = model;
  if (lattice === null || cells === null) {
    throw new Error(`model ${name} has no stud lattice from the bake, so it cannot be placed`);
  }
  const rest = restHeight(
    { count: model.instanceCount, partIndex: model.partIndex, matrices: model.partTransforms },
    parts,
    cells,
  );
  const shift = frame ?? modelFrameShift(lattice, cells, rest.restingOn, variantOffset);
  const colorIndex = new Uint16Array(model.instanceCount);
  for (let i = 0; i < model.instanceCount; i++) {
    colorIndex[i] = colors.indexOfCode(model.ldrawColor[i] ?? 0);
  }
  const local: ChunkPartInstances = {
    originX: 0,
    originZ: 0,
    count: model.instanceCount,
    partIndex: model.partIndex,
    colorIndex,
    matrices: shifted(model.matrices, model.instanceCount, shift),
  };
  const box = shiftedBox(lattice.aabbMin, lattice.aabbMax, shift);
  const partBoxes = instanceBoxes(local, parts);
  const cover = model.studCover ?? undefined;
  const studs = withStuds(local, parts, colors, cover).studs;
  const partTransforms: PartInstances = {
    count: model.instanceCount,
    partIndex: model.partIndex,
    matrices: shiftedTransforms(model.partTransforms, model.instanceCount, shift),
    submodels: shiftedSubmodels(model.submodels, shift),
  };
  const offeredStuds =
    cover === undefined
      ? noStudsOffered(studs.count)
      : studLattice(partTransforms, parts, cover, studs.count);
  const placedCells = modelCells(cells, shift, name);
  const { road, flatTopSixteenths } = roadCells(partTransforms, partBoxes, placedCells, parts);
  return {
    id,
    label,
    group: id,
    groupLabel: label,
    kind: "model",
    worldColor: 0,
    parts: local,
    partTransforms,
    studs,
    studLattice: offeredStuds,
    studsPending: cover === undefined,
    bakedCoveredStuds: cover?.covered ?? null,
    baseStuds: baseStudsOf(lattice.baseStuds, footingStuds(placedCells)),
    cells: placedCells,
    box,
    partBoxes,
    seatedTops: offeredStuds.seats.seatedTops(partBoxes),
    frameShift: shift,
    seatOffset: [lattice.seatOffset[0], 0, lattice.seatOffset[1]],
    farModel,
    credit,
    road,
    flatTopSixteenths,
    slabBoxes: belowRestPlane(local, partBoxes, rest.dipLdu),
    glyph: model.glyph ?? null,
    restTie: rest.tie,
    restDipLdu: rest.dipLdu,
  };
}

export const IDENTITY_MATRIX = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0);
const IDENTITY_TRANSFORM = Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0);
const PART_ITEM = /^(?<partId>.+)@(?<ldrawColor>\d+)$/u;

export function partItemId(partId: string, ldrawColor: number): string {
  return `${partId}@${ldrawColor}`;
}

export function partOfItem(
  itemId: string,
): { readonly partId: string; readonly ldrawColor: number } | null {
  const groups = PART_ITEM.exec(itemId)?.groups;
  if (groups?.["partId"] === undefined || groups["ldrawColor"] === undefined) return null;
  return { partId: groups["partId"], ldrawColor: Number(groups["ldrawColor"]) };
}

export function partTitle(partId: string, title: string): string {
  return `${partId.replace("ldraw:", "")} ${title}`;
}

function lowestStudLayerY(part: PartShapeAsset): number | null {
  const m = part.studMatrices;
  let lowest: number | null = null;
  for (let o = 0; o < m.length; o += INSTANCE_MATRIX_FLOATS) {
    if (!Number.isInteger(m[o + 3]) || !Number.isInteger(m[o + 11])) continue;
    const base = m[o + 7] ?? 0;
    lowest = lowest === null ? base : Math.min(lowest, base);
  }
  return lowest;
}

function lowestStudLayerStuds(part: PartShapeAsset): StudPair | null {
  const layerY = lowestStudLayerY(part);
  if (layerY === null) return null;
  const m = part.studMatrices;
  const xs: number[] = [];
  const zs: number[] = [];
  for (let o = 0; o < m.length; o += INSTANCE_MATRIX_FLOATS) {
    const x = m[o + 3] ?? 0;
    const z = m[o + 11] ?? 0;
    if (!Number.isInteger(x) || !Number.isInteger(z) || m[o + 7] !== layerY) continue;
    xs.push(x);
    zs.push(z);
  }
  return [studsSpanned(xs), studsSpanned(zs)];
}

function studsSpanned(centres: ReadonlyArray<number>): number {
  return Math.round((Math.max(...centres) - Math.min(...centres)) / STUD_LDU) + 1;
}

export function baseStudsOf(
  lowestLayer: StudPair | null,
  footing: StudPair | null,
): StudPair | null {
  return footing === null ? null : (lowestLayer ?? footing);
}

function footingStuds({ width, depth, footprint }: PlaceableCells): StudPair | null {
  const xs: number[] = [];
  const zs: number[] = [];
  for (let cell = 0; cell < width * depth; cell++) {
    if ((footprint[cell] ?? FOOTPRINT_NONE) === FOOTPRINT_NONE) continue;
    xs.push(cell % width);
    zs.push(Math.floor(cell / width));
  }
  if (xs.length === 0) return null;
  return [Math.max(...xs) - Math.min(...xs) + 1, Math.max(...zs) - Math.min(...zs) + 1];
}

const PLACEABLE_SIZE = new WeakMap<Pick<Placeable, "baseStuds" | "box">, ItemSize>();

export function placeableSize(placeable: Pick<Placeable, "baseStuds" | "box">): ItemSize {
  const known = PLACEABLE_SIZE.get(placeable);
  if (known !== undefined) return known;
  const { baseStuds, box } = placeable;
  const size: ItemSize = {
    kind: "field",
    studs: baseStuds,
    reachLdu: [box.max[0] - box.min[0], box.max[2] - box.min[2]],
  };
  PLACEABLE_SIZE.set(placeable, size);
  return size;
}

function restPlaneY(lowestY: number, studLayerY: number | null, tableDepthLdu: number): number {
  const onTable = lowestY + tableDepthLdu;
  return studLayerY !== null && (studLayerY - onTable) % PLATE_LDU === 0 ? onTable : lowestY;
}

export function partPlaceable(
  part: PartShapeAsset,
  partIndex: number,
  ldrawColor: number,
  colorName: string,
  parts: ReadonlyArray<PartShapeAsset>,
  colors: ColorTable,
  tableDepthLdu: number,
): Placeable {
  const restY = restPlaneY(part.boundsMin[1], lowestStudLayerY(part), tableDepthLdu);
  const shift: Vec3 = [0, 0 - restY, 0];
  const local: ChunkPartInstances = {
    originX: 0,
    originZ: 0,
    count: 1,
    partIndex: Uint16Array.of(partIndex),
    colorIndex: Uint16Array.of(colors.indexOfCode(ldrawColor)),
    matrices: shifted(IDENTITY_MATRIX, 1, shift),
  };
  const box = shiftedBox(part.boundsMin, part.boundsMax, shift);
  const partBoxes = instanceBoxes(local, parts);
  const studs = withStuds(local, parts, colors).studs;
  const partTransforms: PartInstances = {
    count: 1,
    partIndex: local.partIndex,
    matrices: shiftedTransforms(IDENTITY_TRANSFORM, 1, shift),
  };
  const offeredStuds = studLattice(partTransforms, parts, undefined, studs.count);
  const placedCells = partCells(part, shift);
  const { road, flatTopSixteenths } = roadCells(partTransforms, partBoxes, placedCells, parts);
  return {
    id: partItemId(part.id, ldrawColor),
    label: `${partTitle(part.id, part.title)}, ${colorName}`,
    group: part.id,
    groupLabel: partTitle(part.id, part.title),
    kind: road ? "road-plate" : "baseplate",
    worldColor: ldrawColor,
    parts: local,
    partTransforms,
    studs,
    studLattice: offeredStuds,
    studsPending: false,
    bakedCoveredStuds: 0,
    baseStuds: baseStudsOf(lowestStudLayerStuds(part), footingStuds(placedCells)),
    cells: placedCells,
    box,
    partBoxes,
    seatedTops: offeredStuds.seats.seatedTops(partBoxes),
    frameShift: shift,
    seatOffset: NO_SEAT_OFFSET_3D,
    farModel: null,
    credit: null,
    road,
    flatTopSixteenths,
    slabBoxes: belowRestPlane(local, partBoxes, NO_DIP_LDU),
    glyph: part.glyph ?? null,
    restTie: null,
    restDipLdu: NO_DIP_LDU,
  };
}
