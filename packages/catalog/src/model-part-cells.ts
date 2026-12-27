import { PART_CELL_BOX_INTS } from "@brr/schema/bundle";

const BAKED_X0 = 0;
const BAKED_Z0 = 1;
const BAKED_BOTTOM = 2;
const BAKED_X1 = 3;
const BAKED_Z1 = 4;
const BAKED_TOP = 5;
export const PART_CELL_PLAN_INTS = 4;
export const PART_CELL_HEIGHT_INTS = 2;

export interface ModelPartCells {
  readonly start: Int32Array;
  readonly instance: Uint32Array;
  readonly cellBox: Int16Array;
  readonly heightBox: Int32Array;
  readonly surfaces?: BakedSurfaces;
  readonly aims?: Int32Array;
}

export interface BakedSurfaces {
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
  readonly meshes: Uint32Array;
  readonly instanceMesh: Uint32Array;
  readonly instanceMatrix: Float32Array;
  readonly width: number;
}

function noSurfaces(): BakedSurfaces {
  return {
    vertices: new Float32Array(0),
    indices: new Uint32Array(0),
    meshes: new Uint32Array(0),
    instanceMesh: new Uint32Array(0),
    instanceMatrix: new Float32Array(0),
    width: 0,
  };
}

const MESH_WORDS = 4;
const MATRIX_FLOATS = 12;
const NO_MESH = 0xffffffff;
export const NO_BAKED_AIM = -2147483648;
export const AIM_X = 0;
export const AIM_Z = 1;
const STUD_LDU = 20;
const SIXTEENTHS_PER_LDU = 16;

function bytesOfBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let k = 0; k < binary.length; k++) bytes[k] = binary.charCodeAt(k);
  return bytes;
}

export function packedSurfaces(
  packed: {
    readonly surfaceVertices?: string | undefined;
    readonly surfaceIndices?: string | undefined;
    readonly surfaceMeshes?: string | undefined;
    readonly surfaceInstanceMesh?: string | undefined;
    readonly surfaceInstanceMatrix?: string | undefined;
  },
  width: number,
): BakedSurfaces | undefined {
  const {
    surfaceVertices,
    surfaceIndices,
    surfaceMeshes,
    surfaceInstanceMesh,
    surfaceInstanceMatrix,
  } = packed;
  if (
    surfaceVertices === undefined ||
    surfaceIndices === undefined ||
    surfaceMeshes === undefined ||
    surfaceInstanceMesh === undefined ||
    surfaceInstanceMatrix === undefined
  ) {
    return undefined;
  }
  return {
    vertices: new Float32Array(bytesOfBase64(surfaceVertices).buffer),
    indices: new Uint32Array(bytesOfBase64(surfaceIndices).buffer),
    meshes: new Uint32Array(bytesOfBase64(surfaceMeshes).buffer),
    instanceMesh: new Uint32Array(bytesOfBase64(surfaceInstanceMesh).buffer),
    instanceMatrix: new Float32Array(bytesOfBase64(surfaceInstanceMatrix).buffer),
    width,
  };
}

function checkedSurfaces(baked: BakedSurfaces, label: string): BakedSurfaces {
  const meshes = baked.meshes.length / MESH_WORDS;
  let meshed = 0;
  for (let i = 0; i < baked.instanceMesh.length; i++) {
    const mesh = baked.instanceMesh[i] ?? NO_MESH;
    if (mesh === NO_MESH) continue;
    if (mesh >= meshes) {
      throw new Error(`${label} part surface mesh ${i} is outside its meshes`);
    }
    meshed++;
  }
  if (
    baked.meshes.length % MESH_WORDS !== 0 ||
    baked.instanceMatrix.length !== meshed * MATRIX_FLOATS
  ) {
    throw new Error(`${label} part surfaces do not match their instances`);
  }
  return baked;
}

function denseAims(sparse: ArrayLike<number>, entries: number, label: string): Int32Array {
  if (sparse.length === 0) return new Int32Array(0);
  if (sparse.length % 2 !== 0) {
    throw new Error(`${label} part aims are not entry and level pairs`);
  }
  const aims = new Int32Array(entries).fill(NO_BAKED_AIM);
  for (let k = 0; k < sparse.length; k += 2) {
    const entry = sparse[k] ?? -1;
    if (entry < 0 || entry >= entries) {
      throw new Error(`${label} part aim ${k / 2} is outside its entries`);
    }
    aims[entry] = sparse[k + 1] ?? NO_BAKED_AIM;
  }
  return aims;
}

export function modelPartCells(
  cell: ArrayLike<number>,
  instance: ArrayLike<number>,
  boxes: ArrayLike<number>,
  cells: number,
  label: string,
  surface: BakedSurfaces = noSurfaces(),
  aims: ArrayLike<number> = [],
): ModelPartCells {
  const count = cell.length;
  const start = new Int32Array(cells + 1);
  const instances = new Uint32Array(count);
  const cellBox = new Int16Array(count * PART_CELL_PLAN_INTS);
  const heightBox = new Int32Array(count * PART_CELL_HEIGHT_INTS);
  for (let k = 0; k < count; k++) {
    const at = cell[k] ?? 0;
    if (at >= cells || (k > 0 && at < (cell[k - 1] ?? 0))) {
      throw new Error(`${label} part cell ${k} is outside its grid or out of cell order`);
    }
    start[at + 1] = (start[at + 1] ?? 0) + 1;
    instances[k] = instance[k] ?? 0;
    const baked = k * PART_CELL_BOX_INTS;
    const plan = k * PART_CELL_PLAN_INTS;
    cellBox[plan] = boxes[baked + BAKED_X0] ?? 0;
    cellBox[plan + 1] = boxes[baked + BAKED_Z0] ?? 0;
    cellBox[plan + 2] = boxes[baked + BAKED_X1] ?? 0;
    cellBox[plan + 3] = boxes[baked + BAKED_Z1] ?? 0;
    heightBox[k * PART_CELL_HEIGHT_INTS] = boxes[baked + BAKED_BOTTOM] ?? 0;
    heightBox[k * PART_CELL_HEIGHT_INTS + 1] = boxes[baked + BAKED_TOP] ?? 0;
  }
  for (let c = 0; c < cells; c++) start[c + 1] = (start[c + 1] ?? 0) + (start[c] ?? 0);
  return {
    start,
    instance: instances,
    cellBox,
    heightBox,
    surfaces: checkedSurfaces(surface, label),
    aims: denseAims(aims, count, label),
  };
}

export interface AimCells {
  readonly cellX0: number;
  readonly cellZ0: number;
  readonly width: number;
  readonly depth: number;
  readonly parts: ModelPartCells;
}

export function bakedAim(cells: AimCells, instance: number, at: Float64Array): number {
  const parts = cells.parts;
  const aims = parts.aims;
  if (!aims) return NO_BAKED_AIM;
  const x = at[AIM_X] ?? 0;
  const z = at[AIM_Z] ?? 0;
  const columnX = Math.floor(x / STUD_LDU);
  const columnZ = Math.floor(z / STUD_LDU);
  const i = columnX - cells.cellX0;
  const j = columnZ - cells.cellZ0;
  if (i < 0 || j < 0 || i >= cells.width || j >= cells.depth) return NO_BAKED_AIM;
  const cell = j * cells.width + i;
  const inX = (x - columnX * STUD_LDU) * SIXTEENTHS_PER_LDU;
  const inZ = (z - columnZ * STUD_LDU) * SIXTEENTHS_PER_LDU;
  let level = NO_BAKED_AIM;
  for (let e = parts.start[cell] ?? 0; e < (parts.start[cell + 1] ?? 0); e++) {
    if (parts.instance[e] !== instance) continue;
    const plan = e * PART_CELL_PLAN_INTS;
    if (
      inX < (parts.cellBox[plan] ?? 0) ||
      inX > (parts.cellBox[plan + 2] ?? 0) ||
      inZ < (parts.cellBox[plan + 1] ?? 0) ||
      inZ > (parts.cellBox[plan + 3] ?? 0)
    ) {
      continue;
    }
    const aim = aims[e] ?? NO_BAKED_AIM;
    if (aim > level) level = aim;
  }
  return level;
}
