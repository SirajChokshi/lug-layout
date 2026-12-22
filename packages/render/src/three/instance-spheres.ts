import { Sphere, type BufferGeometry, type InstancedMesh } from "three/webgpu";
import { MATRIX4_FLOATS, TRANSLATION_FLOATS, studBasisIndexOf } from "./instance-page.ts";
import { STUD_BASIS_FLOATS } from "./stud-basis-table.ts";
import type { StudMesh } from "./stud-mesh.ts";

const CENTER_X = 0;
const CENTER_Y = 1;
const CENTER_Z = 2;
const RADIUS = 3;
const CANDIDATE_X = 4;
const CANDIDATE_Y = 5;
const CANDIDATE_Z = 6;
const CANDIDATE_RADIUS = 7;
const POINT_X = 8;
const POINT_Y = 9;
const POINT_Z = 10;
const SCRATCH_FLOATS = 11;
const EMPTY_RADIUS = -1;
const HALF = 0.5;

const scratch = new Float64Array(SCRATCH_FLOATS);
const matrix = new Float64Array(MATRIX4_FLOATS);

function makeEmpty(): void {
  scratch[CENTER_X] = 0;
  scratch[CENTER_Y] = 0;
  scratch[CENTER_Z] = 0;
  scratch[RADIUS] = EMPTY_RADIUS;
}

function expandByPoint(): void {
  const radius = scratch[RADIUS] ?? EMPTY_RADIUS;
  const px = scratch[POINT_X] ?? 0;
  const py = scratch[POINT_Y] ?? 0;
  const pz = scratch[POINT_Z] ?? 0;
  if (radius < 0) {
    scratch[CENTER_X] = px;
    scratch[CENTER_Y] = py;
    scratch[CENTER_Z] = pz;
    scratch[RADIUS] = 0;
    return;
  }
  const vx = px - (scratch[CENTER_X] ?? 0);
  const vy = py - (scratch[CENTER_Y] ?? 0);
  const vz = pz - (scratch[CENTER_Z] ?? 0);
  const lengthSq = vx * vx + vy * vy + vz * vz;
  if (lengthSq > radius * radius) {
    const length = Math.sqrt(lengthSq);
    const delta = (length - radius) * HALF;
    const step = delta / length;
    scratch[CENTER_X] = (scratch[CENTER_X] ?? 0) + vx * step;
    scratch[CENTER_Y] = (scratch[CENTER_Y] ?? 0) + vy * step;
    scratch[CENTER_Z] = (scratch[CENTER_Z] ?? 0) + vz * step;
    scratch[RADIUS] = radius + delta;
  }
}

function unionCandidate(): void {
  const radius = scratch[CANDIDATE_RADIUS] ?? EMPTY_RADIUS;
  if (radius < 0) return;
  const cx = scratch[CANDIDATE_X] ?? 0;
  const cy = scratch[CANDIDATE_Y] ?? 0;
  const cz = scratch[CANDIDATE_Z] ?? 0;
  if ((scratch[RADIUS] ?? EMPTY_RADIUS) < 0) {
    scratch[CENTER_X] = cx;
    scratch[CENTER_Y] = cy;
    scratch[CENTER_Z] = cz;
    scratch[RADIUS] = radius;
    return;
  }
  if (cx === scratch[CENTER_X] && cy === scratch[CENTER_Y] && cz === scratch[CENTER_Z]) {
    scratch[RADIUS] = Math.max(scratch[RADIUS] ?? 0, radius);
    return;
  }
  let vx = cx - (scratch[CENTER_X] ?? 0);
  let vy = cy - (scratch[CENTER_Y] ?? 0);
  let vz = cz - (scratch[CENTER_Z] ?? 0);
  const inverse = 1 / (Math.sqrt(vx * vx + vy * vy + vz * vz) || 1);
  vx = vx * inverse * radius;
  vy = vy * inverse * radius;
  vz = vz * inverse * radius;
  scratch[POINT_X] = cx + vx;
  scratch[POINT_Y] = cy + vy;
  scratch[POINT_Z] = cz + vz;
  expandByPoint();
  scratch[POINT_X] = cx - vx;
  scratch[POINT_Y] = cy - vy;
  scratch[POINT_Z] = cz - vz;
  expandByPoint();
}

function unionTransformed(local: Sphere): void {
  const x = local.center.x;
  const y = local.center.y;
  const z = local.center.z;
  const e = matrix;
  const w = 1 / ((e[3] ?? 0) * x + (e[7] ?? 0) * y + (e[11] ?? 0) * z + (e[15] ?? 0));
  scratch[CANDIDATE_X] = ((e[0] ?? 0) * x + (e[4] ?? 0) * y + (e[8] ?? 0) * z + (e[12] ?? 0)) * w;
  scratch[CANDIDATE_Y] = ((e[1] ?? 0) * x + (e[5] ?? 0) * y + (e[9] ?? 0) * z + (e[13] ?? 0)) * w;
  scratch[CANDIDATE_Z] = ((e[2] ?? 0) * x + (e[6] ?? 0) * y + (e[10] ?? 0) * z + (e[14] ?? 0)) * w;
  const scaleXSq =
    (e[0] ?? 0) * (e[0] ?? 0) + (e[1] ?? 0) * (e[1] ?? 0) + (e[2] ?? 0) * (e[2] ?? 0);
  const scaleYSq =
    (e[4] ?? 0) * (e[4] ?? 0) + (e[5] ?? 0) * (e[5] ?? 0) + (e[6] ?? 0) * (e[6] ?? 0);
  const scaleZSq =
    (e[8] ?? 0) * (e[8] ?? 0) + (e[9] ?? 0) * (e[9] ?? 0) + (e[10] ?? 0) * (e[10] ?? 0);
  scratch[CANDIDATE_RADIUS] = local.radius * Math.sqrt(Math.max(scaleXSq, scaleYSq, scaleZSq));
  unionCandidate();
}

function localSphereOf(geometry: BufferGeometry): Sphere | null {
  if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
  return geometry.boundingSphere;
}

function writeSphere(sphere: Sphere): void {
  sphere.center.x = scratch[CENTER_X] ?? 0;
  sphere.center.y = scratch[CENTER_Y] ?? 0;
  sphere.center.z = scratch[CENTER_Z] ?? 0;
  sphere.radius = scratch[RADIUS] ?? EMPTY_RADIUS;
}

export function fitInstancedSphere(mesh: InstancedMesh): void {
  const local = localSphereOf(mesh.geometry);
  mesh.boundingSphere ??= new Sphere();
  makeEmpty();
  const matrices = mesh.instanceMatrix.array;
  if (local) {
    for (let i = 0; i < mesh.count; i++) {
      const o = i * MATRIX4_FLOATS;
      for (let f = 0; f < MATRIX4_FLOATS; f++) matrix[f] = matrices[o + f] ?? 0;
      unionTransformed(local);
    }
  }
  writeSphere(mesh.boundingSphere);
}

export function fitStudSphere(mesh: StudMesh, columns: Float32Array): void {
  const geometry = mesh.geometry;
  const local = localSphereOf(geometry);
  makeEmpty();
  if (local) {
    const translations = mesh.studTranslations.array;
    const basisAndColorIndex = mesh.studBasisAndColorIndex.array;
    for (let i = 0; i < geometry.instanceCount; i++) {
      const c = studBasisIndexOf(basisAndColorIndex[i] ?? 0) * STUD_BASIS_FLOATS;
      const t = i * TRANSLATION_FLOATS;
      for (let f = 0; f < STUD_BASIS_FLOATS; f++) matrix[f] = columns[c + f] ?? 0;
      matrix[12] = translations[t] ?? 0;
      matrix[13] = translations[t + 1] ?? 0;
      matrix[14] = translations[t + 2] ?? 0;
      matrix[15] = 1;
      unionTransformed(local);
    }
  }
  writeSphere(mesh.boundingSphere);
}

export class RowBounds {
  private count = 0;
  private minX = 0;
  private minY = 0;
  private minZ = 0;
  private maxX = 0;
  private maxY = 0;
  private maxZ = 0;
  private maxScaleSq = 0;

  fitParts(matrices: Float32Array, from: number, count: number): void {
    this.begin(count);
    for (let i = 0; i < count; i++) {
      const o = (from + i) * MATRIX4_FLOATS;
      this.widen(matrices[o + 12] ?? 0, matrices[o + 13] ?? 0, matrices[o + 14] ?? 0);
      this.scaleBy(
        columnLengthSq(matrices, o),
        columnLengthSq(matrices, o + 4),
        columnLengthSq(matrices, o + 8),
      );
    }
  }

  fitStuds(
    translations: Float32Array,
    basisAndColorIndex: Uint32Array,
    from: number,
    count: number,
    columns: Float32Array,
  ): void {
    this.begin(count);
    let lastBasis = -1;
    for (let i = 0; i < count; i++) {
      const t = (from + i) * TRANSLATION_FLOATS;
      this.widen(translations[t] ?? 0, translations[t + 1] ?? 0, translations[t + 2] ?? 0);
      const basis = studBasisIndexOf(basisAndColorIndex[from + i] ?? 0);
      if (basis === lastBasis) continue;
      lastBasis = basis;
      const c = basis * STUD_BASIS_FLOATS;
      this.scaleBy(
        columnLengthSq(columns, c),
        columnLengthSq(columns, c + 4),
        columnLengthSq(columns, c + 8),
      );
    }
  }

  write(geometry: BufferGeometry, out: Sphere): void {
    const local = localSphereOf(geometry);
    if (this.count === 0 || !local) {
      out.center.set(0, 0, 0);
      out.radius = EMPTY_RADIUS;
      return;
    }
    const dx = this.maxX - this.minX;
    const dy = this.maxY - this.minY;
    const dz = this.maxZ - this.minZ;
    const { x, y, z } = local.center;
    const reach = Math.sqrt(x * x + y * y + z * z) + local.radius;
    out.center.set(
      (this.minX + this.maxX) * HALF,
      (this.minY + this.maxY) * HALF,
      (this.minZ + this.maxZ) * HALF,
    );
    out.radius = Math.sqrt(dx * dx + dy * dy + dz * dz) * HALF + Math.sqrt(this.maxScaleSq) * reach;
  }

  private begin(count: number): void {
    this.count = count;
    this.minX = Number.POSITIVE_INFINITY;
    this.minY = Number.POSITIVE_INFINITY;
    this.minZ = Number.POSITIVE_INFINITY;
    this.maxX = Number.NEGATIVE_INFINITY;
    this.maxY = Number.NEGATIVE_INFINITY;
    this.maxZ = Number.NEGATIVE_INFINITY;
    this.maxScaleSq = 0;
  }

  private widen(x: number, y: number, z: number): void {
    if (x < this.minX) this.minX = x;
    if (x > this.maxX) this.maxX = x;
    if (y < this.minY) this.minY = y;
    if (y > this.maxY) this.maxY = y;
    if (z < this.minZ) this.minZ = z;
    if (z > this.maxZ) this.maxZ = z;
  }

  private scaleBy(xSq: number, ySq: number, zSq: number): void {
    const largest = Math.max(xSq, ySq, zSq);
    if (largest > this.maxScaleSq) this.maxScaleSq = largest;
  }
}

function columnLengthSq(values: Float32Array, o: number): number {
  const x = values[o] ?? 0;
  const y = values[o + 1] ?? 0;
  const z = values[o + 2] ?? 0;
  return x * x + y * y + z * z;
}
