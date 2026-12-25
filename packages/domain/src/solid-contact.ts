export const SOLID_MATRIX_FLOATS = 12;
export const SOLID_BOX_FLOATS = 6;
export const SOLID_TRIANGLE_FLOATS = 9;

export interface StudSolid {
  readonly box: Float64Array;
  readonly triangles: Float64Array;
}

export interface PartSolid {
  readonly box: Float64Array;
  readonly triangles: Float64Array;
  readonly bodyTriangles: number;
  readonly studFrames: Float64Array;
  readonly studPrimitive: Uint8Array;
  readonly primitives: ReadonlyArray<StudSolid>;
}

const ROW = 4;
const AXES = 3;
const MAX = 3;
export const PROBE_RAYS = Float64Array.of(
  0.2838293811,
  0.9182612753,
  0.2763519473,
  -0.4213480125,
  0.8137529414,
  0.4002183071,
  0.3518520962,
  0.7253791128,
  -0.5915720381,
);

const sat = new Float64Array(24);
const SAT_CA = 0;
const SAT_EA = 3;
const SAT_CB = 12;
const SAT_EB = 15;
export function invertAffine(m: ArrayLike<number>, at: number, out: Float64Array): boolean {
  const a = m[at] ?? 0;
  const b = m[at + 1] ?? 0;
  const c = m[at + 2] ?? 0;
  const d = m[at + 4] ?? 0;
  const e = m[at + 5] ?? 0;
  const f = m[at + 6] ?? 0;
  const g = m[at + 8] ?? 0;
  const h = m[at + 9] ?? 0;
  const k = m[at + 10] ?? 0;
  const ca = e * k - f * h;
  const cb = f * g - d * k;
  const cc = d * h - e * g;
  const det = a * ca + b * cb + c * cc;
  if (det === 0) return false;
  const tx = m[at + 3] ?? 0;
  const ty = m[at + 7] ?? 0;
  const tz = m[at + 11] ?? 0;
  out[0] = ca / det;
  out[1] = (c * h - b * k) / det;
  out[2] = (b * f - c * e) / det;
  out[4] = cb / det;
  out[5] = (a * k - c * g) / det;
  out[6] = (c * d - a * f) / det;
  out[8] = cc / det;
  out[9] = (b * g - a * h) / det;
  out[10] = (a * e - b * d) / det;
  out[3] = -(out[0] * tx + out[1] * ty + out[2] * tz);
  out[7] = -(out[4] * tx + out[5] * ty + out[6] * tz);
  out[11] = -(out[8] * tx + out[9] * ty + out[10] * tz);
  return true;
}

export function composeAffine(
  outer: ArrayLike<number>,
  outerAt: number,
  inner: ArrayLike<number>,
  innerAt: number,
  out: Float64Array,
  outAt: number,
): void {
  for (let row = 0; row < AXES; row++) {
    const r0 = outer[outerAt + row * ROW] ?? 0;
    const r1 = outer[outerAt + row * ROW + 1] ?? 0;
    const r2 = outer[outerAt + row * ROW + 2] ?? 0;
    for (let col = 0; col < ROW; col++) {
      out[outAt + row * ROW + col] =
        r0 * (inner[innerAt + col] ?? 0) +
        r1 * (inner[innerAt + ROW + col] ?? 0) +
        r2 * (inner[innerAt + 2 * ROW + col] ?? 0) +
        (col === MAX ? (outer[outerAt + row * ROW + MAX] ?? 0) : 0);
    }
  }
}

export function posedBoxBounds(
  m: ArrayLike<number>,
  at: number,
  box: ArrayLike<number>,
  boxAt: number,
  out: Float64Array,
  outAt: number,
): void {
  for (let row = 0; row < AXES; row++) {
    const r = at + row * ROW;
    let lo = m[r + MAX] ?? 0;
    let hi = lo;
    for (let k = 0; k < AXES; k++) {
      const coefficient = m[r + k] ?? 0;
      const a = coefficient * (box[boxAt + k] ?? 0);
      const b = coefficient * (box[boxAt + MAX + k] ?? 0);
      lo += Math.min(a, b);
      hi += Math.max(a, b);
    }
    out[outAt + row] = lo;
    out[outAt + MAX + row] = hi;
  }
}

function writeParallelepiped(
  m: ArrayLike<number>,
  at: number,
  box: ArrayLike<number>,
  boxAt: number,
  centre: number,
  edges: number,
): void {
  const cx = ((box[boxAt] ?? 0) + (box[boxAt + MAX] ?? 0)) / 2;
  const cy = ((box[boxAt + 1] ?? 0) + (box[boxAt + MAX + 1] ?? 0)) / 2;
  const cz = ((box[boxAt + 2] ?? 0) + (box[boxAt + MAX + 2] ?? 0)) / 2;
  for (let row = 0; row < AXES; row++) {
    const r = at + row * ROW;
    sat[centre + row] =
      (m[r] ?? 0) * cx + (m[r + 1] ?? 0) * cy + (m[r + 2] ?? 0) * cz + (m[r + MAX] ?? 0);
  }
  for (let k = 0; k < AXES; k++) {
    const half = ((box[boxAt + MAX + k] ?? 0) - (box[boxAt + k] ?? 0)) / 2;
    for (let row = 0; row < AXES; row++) {
      sat[edges + k * AXES + row] = (m[at + row * ROW + k] ?? 0) * half;
    }
  }
}

const satAxis = new Float64Array(AXES);

function separatedOnAxis(): boolean {
  const lx = satAxis[0] ?? 0;
  const ly = satAxis[1] ?? 0;
  const lz = satAxis[2] ?? 0;
  if (lx === 0 && ly === 0 && lz === 0) return false;
  let radii = 0;
  for (let k = 0; k < AXES; k++) {
    const a = SAT_EA + k * AXES;
    const b = SAT_EB + k * AXES;
    radii += Math.abs((sat[a] ?? 0) * lx + (sat[a + 1] ?? 0) * ly + (sat[a + 2] ?? 0) * lz);
    radii += Math.abs((sat[b] ?? 0) * lx + (sat[b + 1] ?? 0) * ly + (sat[b + 2] ?? 0) * lz);
  }
  const dx = (sat[SAT_CB] ?? 0) - (sat[SAT_CA] ?? 0);
  const dy = (sat[SAT_CB + 1] ?? 0) - (sat[SAT_CA + 1] ?? 0);
  const dz = (sat[SAT_CB + 2] ?? 0) - (sat[SAT_CA + 2] ?? 0);
  return Math.abs(dx * lx + dy * ly + dz * lz) >= radii;
}

function separatedOnCross(p: number, q: number): boolean {
  const px = sat[p] ?? 0;
  const py = sat[p + 1] ?? 0;
  const pz = sat[p + 2] ?? 0;
  const qx = sat[q] ?? 0;
  const qy = sat[q + 1] ?? 0;
  const qz = sat[q + 2] ?? 0;
  satAxis[0] = py * qz - pz * qy;
  satAxis[1] = pz * qx - px * qz;
  satAxis[2] = px * qy - py * qx;
  return separatedOnAxis();
}

function separatedOnFaces(edges: number): boolean {
  return (
    separatedOnCross(edges + AXES, edges + 2 * AXES) ||
    separatedOnCross(edges + 2 * AXES, edges) ||
    separatedOnCross(edges, edges + AXES)
  );
}

export function boxesCross(
  ma: ArrayLike<number>,
  maAt: number,
  boxA: ArrayLike<number>,
  boxAAt: number,
  mb: ArrayLike<number>,
  mbAt: number,
  boxB: ArrayLike<number>,
  boxBAt: number,
): boolean {
  writeParallelepiped(ma, maAt, boxA, boxAAt, SAT_CA, SAT_EA);
  writeParallelepiped(mb, mbAt, boxB, boxBAt, SAT_CB, SAT_EB);
  if (separatedOnFaces(SAT_EA) || separatedOnFaces(SAT_EB)) return false;
  for (let i = 0; i < AXES; i++) {
    for (let j = 0; j < AXES; j++) {
      if (separatedOnCross(SAT_EA + i * AXES, SAT_EB + j * AXES)) return false;
    }
  }
  return true;
}
