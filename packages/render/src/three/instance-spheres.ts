import { Box3, Sphere, type BufferGeometry, type InstancedMesh } from "three/webgpu";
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

const NO_FLOATS = new Float32Array(0);

export class RowBounds {
  readonly box = new Box3();
  private readonly centers = new Box3();
  private maxRadius = 0;
  chunkBox: Box3 | null = null;
  private count = 0;
  private from = 0;
  private positions: Float32Array = NO_FLOATS;
  private bases: Uint32Array | null = null;
  private columns: Float32Array = NO_FLOATS;
  private readonly linear = new Float64Array(9);
  private minX = 0;
  private minY = 0;
  private minZ = 0;
  private maxX = 0;
  private maxY = 0;
  private maxZ = 0;
  private readonly fittedBox = new Box3();
  private fitted = false;
  private fittedCount = 0;
  private readonly fittedSphere = new Sphere();

  fitParts(matrices: Float32Array, from: number, count: number): void {
    this.count = count;
    this.from = from;
    this.positions = matrices;
    this.bases = null;
    this.columns = NO_FLOATS;
    this.fitted = false;
  }

  fitStuds(
    translations: Float32Array,
    basisAndColorIndex: Uint32Array,
    from: number,
    count: number,
    columns: Float32Array,
  ): void {
    this.count = count;
    this.from = from;
    this.positions = translations;
    this.bases = basisAndColorIndex;
    this.columns = columns;
    this.fitted = false;
  }

  release(): void {
    this.positions = NO_FLOATS;
    this.bases = null;
    this.columns = NO_FLOATS;
    this.count = 0;
  }

  write(geometry: BufferGeometry, out: Sphere, count: number = this.count): void {
    const local = localSphereOf(geometry);
    if (count === 0 || !local) {
      this.box.makeEmpty();
      this.fitted = false;
      out.center.set(0, 0, 0);
      out.radius = EMPTY_RADIUS;
      return;
    }
    if (geometry.boundingBox === null) geometry.computeBoundingBox();
    const bounds = geometry.boundingBox;
    if (bounds === null || bounds.isEmpty()) {
      this.box.makeEmpty();
      this.fitted = false;
      out.center.set(0, 0, 0);
      out.radius = EMPTY_RADIUS;
      return;
    }
    if (this.fitted && this.fittedCount === count && this.fittedBox.equals(bounds)) {
      out.copy(this.fittedSphere);
      return;
    }
    this.box.makeEmpty();
    this.centers.makeEmpty();
    this.maxRadius = 0;
    const bases = this.bases;
    let lastBasis = -1;
    for (let i = 0; i < count; i++) {
      const index = this.from + i;
      let m: Float32Array;
      let c: number;
      let t: number;
      if (bases === null) {
        m = this.positions;
        c = index * MATRIX4_FLOATS;
        t = c + 12;
        if (i === 0 || !this.sameLinear(m, c)) {
          if (i > 0) this.addRun(bounds, local);
          this.startRun(m, c);
        }
      } else {
        m = this.columns;
        const basis = studBasisIndexOf(bases[index] ?? 0);
        c = basis * STUD_BASIS_FLOATS;
        t = index * TRANSLATION_FLOATS;
        if (i === 0 || basis !== lastBasis) {
          if (i > 0) this.addRun(bounds, local);
          this.startRun(m, c);
          lastBasis = basis;
        }
      }
      const x = this.positions[t] ?? 0;
      const y = this.positions[t + 1] ?? 0;
      const z = this.positions[t + 2] ?? 0;
      if (x < this.minX) this.minX = x;
      if (x > this.maxX) this.maxX = x;
      if (y < this.minY) this.minY = y;
      if (y > this.maxY) this.maxY = y;
      if (z < this.minZ) this.minZ = z;
      if (z > this.maxZ) this.maxZ = z;
    }
    this.addRun(bounds, local);
    this.box.getBoundingSphere(out);
    const cmin = this.centers.min;
    const cmax = this.centers.max;
    const dx = cmax.x - cmin.x;
    const dy = cmax.y - cmin.y;
    const dz = cmax.z - cmin.z;
    const radius = Math.sqrt(dx * dx + dy * dy + dz * dz) * HALF + this.maxRadius;
    if (radius < out.radius) {
      out.center.set((cmin.x + cmax.x) * HALF, (cmin.y + cmax.y) * HALF, (cmin.z + cmax.z) * HALF);
      out.radius = radius;
    }
    this.fitted = true;
    this.fittedCount = count;
    this.fittedBox.copy(bounds);
    this.fittedSphere.copy(out);
    this.chunkBox?.union(this.box);
  }

  private sameLinear(m: Float32Array, c: number): boolean {
    const l = this.linear;
    return (
      l[0] === m[c] &&
      l[1] === m[c + 1] &&
      l[2] === m[c + 2] &&
      l[3] === m[c + 4] &&
      l[4] === m[c + 5] &&
      l[5] === m[c + 6] &&
      l[6] === m[c + 8] &&
      l[7] === m[c + 9] &&
      l[8] === m[c + 10]
    );
  }

  private startRun(m: Float32Array, c: number): void {
    const l = this.linear;
    l[0] = m[c] ?? 0;
    l[1] = m[c + 1] ?? 0;
    l[2] = m[c + 2] ?? 0;
    l[3] = m[c + 4] ?? 0;
    l[4] = m[c + 5] ?? 0;
    l[5] = m[c + 6] ?? 0;
    l[6] = m[c + 8] ?? 0;
    l[7] = m[c + 9] ?? 0;
    l[8] = m[c + 10] ?? 0;
    this.minX = Number.POSITIVE_INFINITY;
    this.minY = Number.POSITIVE_INFINITY;
    this.minZ = Number.POSITIVE_INFINITY;
    this.maxX = Number.NEGATIVE_INFINITY;
    this.maxY = Number.NEGATIVE_INFINITY;
    this.maxZ = Number.NEGATIVE_INFINITY;
  }

  private addRun(bounds: Box3, local: Sphere): void {
    const l = this.linear;
    const { min, max } = this.box;
    const { x, y, z } = local.center;
    let scaleSq = 0;
    for (let k = 0; k < 3; k++) {
      const a = l[k * 3] ?? 0;
      const b = l[k * 3 + 1] ?? 0;
      const c = l[k * 3 + 2] ?? 0;
      scaleSq = Math.max(scaleSq, a * a + b * b + c * c);
    }
    this.maxRadius = Math.max(this.maxRadius, local.radius * Math.sqrt(scaleSq));
    const cx = (l[0] ?? 0) * x + (l[3] ?? 0) * y + (l[6] ?? 0) * z;
    const cy = (l[1] ?? 0) * x + (l[4] ?? 0) * y + (l[7] ?? 0) * z;
    const cz = (l[2] ?? 0) * x + (l[5] ?? 0) * y + (l[8] ?? 0) * z;
    const centers = this.centers;
    centers.min.x = Math.min(centers.min.x, cx + this.minX);
    centers.min.y = Math.min(centers.min.y, cy + this.minY);
    centers.min.z = Math.min(centers.min.z, cz + this.minZ);
    centers.max.x = Math.max(centers.max.x, cx + this.maxX);
    centers.max.y = Math.max(centers.max.y, cy + this.maxY);
    centers.max.z = Math.max(centers.max.z, cz + this.maxZ);
    for (let axis = 0; axis < 3; axis++) {
      let lo = 0;
      let hi = 0;
      for (let k = 0; k < 3; k++) {
        const v = l[k * 3 + axis] ?? 0;
        const a = v * (k === 0 ? bounds.min.x : k === 1 ? bounds.min.y : bounds.min.z);
        const b = v * (k === 0 ? bounds.max.x : k === 1 ? bounds.max.y : bounds.max.z);
        lo += a < b ? a : b;
        hi += a < b ? b : a;
      }
      if (axis === 0) {
        if (lo + this.minX < min.x) min.x = lo + this.minX;
        if (hi + this.maxX > max.x) max.x = hi + this.maxX;
      } else if (axis === 1) {
        if (lo + this.minY < min.y) min.y = lo + this.minY;
        if (hi + this.maxY > max.y) max.y = hi + this.maxY;
      } else {
        if (lo + this.minZ < min.z) min.z = lo + this.minZ;
        if (hi + this.maxZ > max.z) max.z = hi + this.maxZ;
      }
    }
  }
}
