import type { Frustum, Matrix4 } from "three/webgpu";
import { grownCapacity } from "./grown-capacity.ts";
import { MATRIX4_FLOATS, TRANSLATION_FLOATS, studBasisIndexOf } from "./instance-page.ts";
import type { ColorIndexedMesh } from "./plastic-materials.ts";
import { STUD_BASIS_FLOATS } from "./stud-basis-table.ts";
import type { StudMesh } from "./stud-mesh.ts";

export const MOST_CELLS = 64;
export const OUTSIDE = 0;
export const NEARBY = 1;
export const IN_VIEW = 2;
export const NOT_MEASURED = -1;

const NEARBY_LDU = 40;
const FINEST_CELL_LDU = 160;
const BOX_FLOATS = 6;
const AXES = 3;
const PLANES = 6;
const PLANE_DOUBLES = 4;
const MOST_GRID_CELLS = 4096;
const NO_CELL = -1;
const NONE_INSIDE = -1;
const NOTHING_SORTED = new Uint8Array(0);
const NO_BOXES = new Float32Array(0);
const NO_SIZES = new Uint32Array(0);
const EACH_ITS_OWN = Uint8Array.from({ length: MOST_CELLS }, (_, i) => i);
const ONE_EACH = new Uint32Array(MOST_CELLS).fill(1);

export interface RowInView {
  dispose(): void;
}

let instanceBoxes = new Float32Array(MOST_CELLS * BOX_FLOATS);
const gridCells = new Int16Array(MOST_GRID_CELLS);
const low = new Float64Array(AXES);
const high = new Float64Array(AXES);
const steps = new Int32Array(AXES);

export class RowCells {
  instances = 0;
  cells = 0;
  cellOf = NOTHING_SORTED;
  boxes = NO_BOXES;
  sizes = NO_SIZES;

  holdMeasured(instances: number): void {
    this.instances = instances;
    if (instances <= MOST_CELLS) {
      this.cellOf = EACH_ITS_OWN;
      this.sizes = ONE_EACH;
      this.cells = instances;
    } else {
      this.sort(instances);
    }
    this.empty();
    for (let i = 0; i < instances; i++) this.widen(this.cellOf[i] ?? 0, instanceBoxes, i);
    for (let cell = 0; cell < this.cells; cell++) this.widen(this.cells, this.boxes, cell);
  }

  private sort(instances: number): void {
    if (instances > this.cellOf.length) {
      this.cellOf = new Uint8Array(grownCapacity(this.cellOf.length, instances));
      this.sizes = new Uint32Array(MOST_CELLS);
    }
    this.cells = sortIntoCells(this.cellOf, instances);
    this.sizes.fill(0);
    for (let i = 0; i < instances; i++) {
      const cell = this.cellOf[i] ?? 0;
      this.sizes[cell] = (this.sizes[cell] ?? 0) + 1;
    }
  }

  private empty(): void {
    const floats = (this.cells + 1) * BOX_FLOATS;
    if (floats > this.boxes.length) this.boxes = new Float32Array(floats);
    for (let o = 0; o < floats; o += BOX_FLOATS) {
      this.boxes.fill(Number.POSITIVE_INFINITY, o, o + AXES);
      this.boxes.fill(Number.NEGATIVE_INFINITY, o + AXES, o + BOX_FLOATS);
    }
  }

  private widen(box: number, others: Float32Array, other: number): void {
    const { boxes } = this;
    const o = box * BOX_FLOATS;
    const from = other * BOX_FLOATS;
    for (let least = 0; least < AXES; least++) {
      const most = least + AXES;
      boxes[o + least] = Math.min(boxes[o + least] ?? 0, others[from + least] ?? 0);
      boxes[o + most] = Math.max(boxes[o + most] ?? 0, others[from + most] ?? 0);
    }
  }
}

function measureInstances(instances: number): void {
  low.fill(Number.POSITIVE_INFINITY);
  high.fill(Number.NEGATIVE_INFINITY);
  for (let o = 0; o < instances * BOX_FLOATS; o += BOX_FLOATS) {
    for (let axis = 0; axis < AXES; axis++) {
      const middle = ((instanceBoxes[o + axis] ?? 0) + (instanceBoxes[o + AXES + axis] ?? 0)) / 2;
      low[axis] = Math.min(low[axis] ?? 0, middle);
      high[axis] = Math.max(high[axis] ?? 0, middle);
    }
  }
}

function gridCellOf(instance: number, size: number): number {
  let cell = 0;
  for (let axis = 0; axis < AXES; axis++) {
    const o = instance * BOX_FLOATS + axis;
    const middle = ((instanceBoxes[o] ?? 0) + (instanceBoxes[o + AXES] ?? 0)) / 2;
    cell = cell * (steps[axis] ?? 1) + Math.floor((middle - (low[axis] ?? 0)) / size);
  }
  return cell;
}

function gridCellCount(size: number): number {
  let cells = 1;
  for (let axis = 0; axis < AXES; axis++) {
    const step = Math.floor(((high[axis] ?? 0) - (low[axis] ?? 0)) / size) + 1;
    steps[axis] = step;
    cells *= step;
  }
  return cells;
}

function sortIntoGrid(cellOf: Uint8Array, instances: number, size: number): number {
  const grid = gridCellCount(size);
  if (grid > MOST_GRID_CELLS) return NO_CELL;
  gridCells.fill(NO_CELL, 0, grid);
  let used = 0;
  for (let i = 0; i < instances; i++) {
    const at = gridCellOf(i, size);
    let cell = gridCells[at] ?? NO_CELL;
    if (cell === NO_CELL) {
      if (used === MOST_CELLS) return NO_CELL;
      cell = used++;
      gridCells[at] = cell;
    }
    cellOf[i] = cell;
  }
  return used;
}

function sortIntoCells(cellOf: Uint8Array, instances: number): number {
  measureInstances(instances);
  let size = FINEST_CELL_LDU;
  let cells = sortIntoGrid(cellOf, instances, size);
  while (cells === NO_CELL) {
    size *= 2;
    cells = sortIntoGrid(cellOf, instances, size);
  }
  return cells;
}

function holdInstanceBoxes(instances: number): void {
  const floats = instances * BOX_FLOATS;
  if (floats > instanceBoxes.length) {
    instanceBoxes = new Float32Array(grownCapacity(instanceBoxes.length, floats));
  }
}

export function measureParts(row: ColorIndexedMesh): number {
  const { geometry, instanceMatrix, count } = row;
  const box = geometry.boundingBox;
  if (!box) return NOT_MEASURED;
  holdInstanceBoxes(count);
  const matrices = instanceMatrix.array;
  const { min, max } = box;
  const x = (min.x + max.x) / 2;
  const y = (min.y + max.y) / 2;
  const z = (min.z + max.z) / 2;
  const halfX = (max.x - min.x) / 2;
  const halfY = (max.y - min.y) / 2;
  const halfZ = (max.z - min.z) / 2;
  for (let i = 0; i < count; i++) {
    const m = i * MATRIX4_FLOATS;
    const o = i * BOX_FLOATS;
    for (let axis = 0; axis < AXES; axis++) {
      const ax = matrices[m + axis] ?? 0;
      const ay = matrices[m + 4 + axis] ?? 0;
      const az = matrices[m + 8 + axis] ?? 0;
      const middle = ax * x + ay * y + az * z + (matrices[m + 12 + axis] ?? 0);
      const reach = Math.abs(ax) * halfX + Math.abs(ay) * halfY + Math.abs(az) * halfZ;
      instanceBoxes[o + axis] = middle - reach;
      instanceBoxes[o + AXES + axis] = middle + reach;
    }
  }
  return count;
}

function longestColumn(columns: Float32Array, at: number): number {
  let longest = 0;
  for (let o = at; o < at + STUD_BASIS_FLOATS; o += 4) {
    const x = columns[o] ?? 0;
    const y = columns[o + 1] ?? 0;
    const z = columns[o + 2] ?? 0;
    longest = Math.max(longest, x * x + y * y + z * z);
  }
  return Math.sqrt(longest);
}

export function measureStuds(row: StudMesh): number {
  const { geometry, studTranslations, studBasisAndColorIndex, studBases } = row;
  const sphere = geometry.boundingSphere;
  if (!sphere) return NOT_MEASURED;
  const count = geometry.instanceCount;
  holdInstanceBoxes(count);
  const translations = studTranslations.array;
  const basisAndColorIndex = studBasisAndColorIndex.array;
  const { x, y, z } = sphere.center;
  const reach = Math.sqrt(x * x + y * y + z * z) + sphere.radius;
  for (let i = 0; i < count; i++) {
    const basis = studBasisIndexOf(basisAndColorIndex[i] ?? 0) * STUD_BASIS_FLOATS;
    const scaled = reach * longestColumn(studBases.columns, basis);
    for (let axis = 0; axis < AXES; axis++) {
      const at = translations[i * TRANSLATION_FLOATS + axis] ?? 0;
      instanceBoxes[i * BOX_FLOATS + axis] = at - scaled;
      instanceBoxes[i * BOX_FLOATS + AXES + axis] = at + scaled;
    }
  }
  return count;
}

export class ViewPlanes {
  private readonly planes = new Float64Array(PLANES * PLANE_DOUBLES);
  private readonly crossed = new Uint8Array(PLANES);
  private placedIn: Matrix4 | null = null;
  private frustum: Frustum | null = null;

  aim(frustum: Frustum): void {
    this.frustum = frustum;
    this.placedIn = null;
  }

  placeIn(matrixWorld: Matrix4): void {
    const { frustum } = this;
    if (this.placedIn === matrixWorld || !frustum) return;
    this.placedIn = matrixWorld;
    const e = matrixWorld.elements;
    for (let p = 0; p < PLANES; p++) {
      const plane = frustum.planes[p];
      if (!plane) continue;
      const { x, y, z } = plane.normal;
      const o = p * PLANE_DOUBLES;
      this.planes[o] = x * e[0] + y * e[1] + z * e[2];
      this.planes[o + 1] = x * e[4] + y * e[5] + z * e[6];
      this.planes[o + 2] = x * e[8] + y * e[9] + z * e[10];
      this.planes[o + 3] = x * e[12] + y * e[13] + z * e[14] + plane.constant;
    }
  }

  look({ boxes, cells }: RowCells, seen: Uint8Array): boolean {
    const { planes, crossed } = this;
    const crossedPlanes = this.findCrossed(boxes, cells * BOX_FLOATS);
    if (crossedPlanes === NONE_INSIDE) return false;
    for (let cell = 0; cell < cells; cell++) {
      const o = cell * BOX_FLOATS;
      let state = IN_VIEW;
      for (let c = 0; c < crossedPlanes; c++) {
        const p = crossed[c] ?? 0;
        const x = planes[p] ?? 0;
        const y = planes[p + 1] ?? 0;
        const z = planes[p + 2] ?? 0;
        const farthest =
          x * (boxes[o + (x > 0 ? AXES : 0)] ?? 0) +
          y * (boxes[o + 1 + (y > 0 ? AXES : 0)] ?? 0) +
          z * (boxes[o + 2 + (z > 0 ? AXES : 0)] ?? 0) +
          (planes[p + 3] ?? 0);
        if (farthest < -NEARBY_LDU) {
          state = OUTSIDE;
          break;
        }
        if (farthest < 0) state = NEARBY;
      }
      seen[cell] = state;
    }
    return true;
  }

  private findCrossed(boxes: Float32Array, o: number): number {
    const { planes, crossed } = this;
    let found = 0;
    for (let p = 0; p < planes.length; p += PLANE_DOUBLES) {
      const x = planes[p] ?? 0;
      const y = planes[p + 1] ?? 0;
      const z = planes[p + 2] ?? 0;
      const above = planes[p + 3] ?? 0;
      const farthest =
        x * (boxes[o + (x > 0 ? AXES : 0)] ?? 0) +
        y * (boxes[o + 1 + (y > 0 ? AXES : 0)] ?? 0) +
        z * (boxes[o + 2 + (z > 0 ? AXES : 0)] ?? 0) +
        above;
      if (farthest < 0) return NONE_INSIDE;
      const nearest =
        x * (boxes[o + (x > 0 ? 0 : AXES)] ?? 0) +
        y * (boxes[o + 1 + (y > 0 ? 0 : AXES)] ?? 0) +
        z * (boxes[o + 2 + (z > 0 ? 0 : AXES)] ?? 0) +
        above;
      if (nearest < 0) crossed[found++] = p;
    }
    return found;
  }
}
