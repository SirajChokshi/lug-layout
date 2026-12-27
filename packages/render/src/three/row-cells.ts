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

const NEARBY_LDU = 40;
const FINEST_CELL_LDU = 160;
const BOX_FLOATS = 6;
const AXES = 3;
const PLANES = 6;
const PLANE_DOUBLES = 4;
const MOST_GRID_CELLS = 4096;
const NO_CELL = -1;

export interface RowInView {
  dispose(): void;
}

let instanceBoxes = new Float32Array(MOST_CELLS * BOX_FLOATS);
const gridCells = new Int16Array(MOST_GRID_CELLS);
const low = new Float64Array(AXES);
const high = new Float64Array(AXES);
const steps = new Int32Array(AXES);

export class RowCells {
  readonly boxes: Float32Array;
  readonly sizes: Uint32Array;

  constructor(
    readonly instances: number,
    readonly cells: number,
    readonly cellOf: Uint8Array,
  ) {
    this.boxes = new Float32Array(cells * BOX_FLOATS);
    this.sizes = new Uint32Array(cells);
    for (let cell = 0; cell < cells; cell++) {
      const o = cell * BOX_FLOATS;
      for (let axis = 0; axis < AXES; axis++) {
        this.boxes[o + axis] = Number.POSITIVE_INFINITY;
        this.boxes[o + AXES + axis] = Number.NEGATIVE_INFINITY;
      }
    }
    for (let i = 0; i < instances; i++) this.hold(cellOf[i] ?? 0, i * BOX_FLOATS);
  }

  private hold(cell: number, from: number): void {
    const { boxes, sizes } = this;
    const o = cell * BOX_FLOATS;
    sizes[cell] = (sizes[cell] ?? 0) + 1;
    for (let axis = 0; axis < AXES; axis++) {
      const least = o + axis;
      const most = least + AXES;
      boxes[least] = Math.min(boxes[least] ?? 0, instanceBoxes[from + axis] ?? 0);
      boxes[most] = Math.max(boxes[most] ?? 0, instanceBoxes[from + AXES + axis] ?? 0);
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

function cellsOfBoxes(instances: number): RowCells {
  const cellOf = new Uint8Array(instances);
  if (instances <= MOST_CELLS) {
    for (let i = 0; i < instances; i++) cellOf[i] = i;
    return new RowCells(instances, instances, cellOf);
  }
  measureInstances(instances);
  let size = FINEST_CELL_LDU;
  let cells = sortIntoGrid(cellOf, instances, size);
  while (cells === NO_CELL) {
    size *= 2;
    cells = sortIntoGrid(cellOf, instances, size);
  }
  return new RowCells(instances, cells, cellOf);
}

function holdInstanceBoxes(instances: number): void {
  const floats = instances * BOX_FLOATS;
  if (floats > instanceBoxes.length) {
    instanceBoxes = new Float32Array(grownCapacity(instanceBoxes.length, floats));
  }
}

export function partRowCells({
  geometry,
  instanceMatrix,
  count,
}: ColorIndexedMesh): RowCells | null {
  const box = geometry.boundingBox;
  if (!box) return null;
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
  return cellsOfBoxes(count);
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

export function studRowCells(mesh: StudMesh): RowCells | null {
  const { geometry, studTranslations, studBasisAndColorIndex, studBases } = mesh;
  const sphere = geometry.boundingSphere;
  if (!sphere) return null;
  const count = geometry.instanceCount;
  holdInstanceBoxes(count);
  const translations = studTranslations.array;
  const basisAndColorIndex = studBasisAndColorIndex.array;
  const reach = sphere.center.length() + sphere.radius;
  for (let i = 0; i < count; i++) {
    const basis = studBasisIndexOf(basisAndColorIndex[i] ?? 0) * STUD_BASIS_FLOATS;
    const scaled = reach * longestColumn(studBases.columns, basis);
    for (let axis = 0; axis < AXES; axis++) {
      const at = translations[i * TRANSLATION_FLOATS + axis] ?? 0;
      instanceBoxes[i * BOX_FLOATS + axis] = at - scaled;
      instanceBoxes[i * BOX_FLOATS + AXES + axis] = at + scaled;
    }
  }
  return cellsOfBoxes(count);
}

export class ViewPlanes {
  private readonly planes = new Float64Array(PLANES * PLANE_DOUBLES);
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

  look({ boxes, cells }: RowCells, seen: Uint8Array): void {
    const { planes } = this;
    for (let cell = 0; cell < cells; cell++) {
      const o = cell * BOX_FLOATS;
      let state = IN_VIEW;
      for (let p = 0; p < planes.length; p += PLANE_DOUBLES) {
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
  }
}
