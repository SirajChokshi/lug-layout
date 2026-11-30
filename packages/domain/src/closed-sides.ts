import {
  SIXTEENTHS_PER_LDU,
  compareExactRational,
  divideExactRational,
  exactRational,
  meanExactRational,
  multiplyExactRational,
  subtractExactRational,
  addExactRational,
  type ExactRational,
} from "@brr/math";

export interface SixteenthBox {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
}

interface Corner {
  readonly u: bigint;
  readonly v: bigint;
}

type Triangle = readonly [Corner, Corner, Corner];
type Edge = readonly [Corner, Corner];

interface Rectangle {
  readonly u0: bigint;
  readonly u1: bigint;
  readonly v0: bigint;
  readonly v1: bigint;
}

const TRIANGLE_FLOATS = 9;
const VERTEX_FLOATS = 3;
const X = 0;
const Y = 1;
const Z = 2;
const CROSS_PER_AREA = 2n;

function sixteenths(ldu: number | undefined): bigint | null {
  const value = (ldu ?? Number.NaN) * SIXTEENTHS_PER_LDU;
  return Number.isInteger(value) ? BigInt(value) : null;
}

function cross(a: Corner, b: Corner, c: Corner): bigint {
  return (b.u - a.u) * (c.v - a.v) - (b.v - a.v) * (c.u - a.u);
}

function inPlane(
  triangles: Float32Array,
  normal: number,
  at: number,
  along: number,
): ReadonlyArray<Triangle> | null {
  const found: Triangle[] = [];
  for (let t = 0; t + TRIANGLE_FLOATS <= triangles.length; t += TRIANGLE_FLOATS) {
    let onPlane = true;
    for (let k = 0; k < VERTEX_FLOATS; k++) {
      if ((triangles[t + k * VERTEX_FLOATS + normal] ?? 0) * SIXTEENTHS_PER_LDU !== at) {
        onPlane = false;
      }
    }
    if (!onPlane) continue;
    const corners: Corner[] = [];
    for (let k = 0; k < VERTEX_FLOATS; k++) {
      const u = sixteenths(triangles[t + k * VERTEX_FLOATS + along]);
      const v = sixteenths(triangles[t + k * VERTEX_FLOATS + Y]);
      if (u === null || v === null) return null;
      corners.push({ u, v });
    }
    const [a, b, c] = corners;
    if (a && b && c && cross(a, b, c) !== 0n) found.push([a, b, c]);
  }
  return found;
}

function edgesOf(triangles: ReadonlyArray<Triangle>): ReadonlyArray<Edge> {
  return triangles.flatMap(([a, b, c]): Edge[] => [
    [a, b],
    [b, c],
    [c, a],
  ]);
}

function uAlong(p: Corner, q: Corner, numerator: bigint, denominator: bigint): ExactRational {
  return exactRational(p.u * denominator + numerator * (q.u - p.u), denominator);
}

function crossing([p, q]: Edge, [r, s]: Edge): ExactRational | null {
  let denominator = (q.u - p.u) * (s.v - r.v) - (q.v - p.v) * (s.u - r.u);
  if (denominator === 0n) return null;
  let t = (r.u - p.u) * (s.v - r.v) - (r.v - p.v) * (s.u - r.u);
  let w = (r.u - p.u) * (q.v - p.v) - (r.v - p.v) * (q.u - p.u);
  if (denominator < 0n) {
    denominator = -denominator;
    t = -t;
    w = -w;
  }
  if (t < 0n || t > denominator || w < 0n || w > denominator) return null;
  return uAlong(p, q, t, denominator);
}

function meetsLevel([p, q]: Edge, level: bigint): ExactRational | null {
  let denominator = q.v - p.v;
  let t = level - p.v;
  if (denominator === 0n) return null;
  if (denominator < 0n) {
    denominator = -denominator;
    t = -t;
  }
  return t < 0n || t > denominator ? null : uAlong(p, q, t, denominator);
}

function breaksAcross(
  triangles: ReadonlyArray<Triangle>,
  { u0, u1, v0, v1 }: Rectangle,
): ReadonlyArray<ExactRational> {
  const low = exactRational(u0, 1n);
  const high = exactRational(u1, 1n);
  const breaks: ExactRational[] = [low, high];
  const keep = (u: ExactRational | null) => {
    if (u && compareExactRational(u, low) > 0 && compareExactRational(u, high) < 0) breaks.push(u);
  };
  for (const triangle of triangles)
    for (const corner of triangle) keep(exactRational(corner.u, 1n));
  const edges = edgesOf(triangles);
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i];
    if (!edge) continue;
    keep(meetsLevel(edge, v0));
    keep(meetsLevel(edge, v1));
    for (let j = i + 1; j < edges.length; j++) {
      const other = edges[j];
      if (other) keep(crossing(edge, other));
    }
  }
  const sorted = breaks.toSorted(compareExactRational);
  return sorted.filter((u, i) => i === 0 || compareExactRational(u, sorted[i - 1] ?? u) !== 0);
}

function heightAt([p, q]: Edge, u: ExactRational): ExactRational | null {
  const pu = exactRational(p.u, 1n);
  const qu = exactRational(q.u, 1n);
  const between =
    (compareExactRational(pu, u) < 0 && compareExactRational(u, qu) < 0) ||
    (compareExactRational(qu, u) < 0 && compareExactRational(u, pu) < 0);
  if (!between) return null;
  const rise = divideExactRational(exactRational(q.v - p.v, 1n), exactRational(q.u - p.u, 1n));
  return addExactRational(
    exactRational(p.v, 1n),
    multiplyExactRational(subtractExactRational(u, pu), rise),
  );
}

function coveredAt(
  triangles: ReadonlyArray<Triangle>,
  u: ExactRational,
  { v0, v1 }: Rectangle,
): boolean {
  const spans: Array<readonly [ExactRational, ExactRational]> = [];
  for (const [a, b, c] of triangles) {
    const heights = [heightAt([a, b], u), heightAt([b, c], u), heightAt([c, a], u)].filter(
      (height): height is ExactRational => height !== null,
    );
    const [first, second] = heights;
    if (!first || !second) continue;
    spans.push(compareExactRational(first, second) <= 0 ? [first, second] : [second, first]);
  }
  spans.sort(([a], [b]) => compareExactRational(a, b));
  let reached = exactRational(v0, 1n);
  const top = exactRational(v1, 1n);
  for (const [from, to] of spans) {
    if (compareExactRational(reached, top) >= 0) return true;
    if (compareExactRational(from, reached) > 0) return false;
    if (compareExactRational(to, reached) > 0) reached = to;
  }
  return compareExactRational(reached, top) >= 0;
}

function doubleArea(triangles: ReadonlyArray<Triangle>): bigint {
  let sum = 0n;
  for (const [a, b, c] of triangles) {
    const doubled = cross(a, b, c);
    sum += doubled < 0n ? -doubled : doubled;
  }
  return sum;
}

function covers(triangles: ReadonlyArray<Triangle>, rectangle: Rectangle): boolean {
  const { u0, u1, v0, v1 } = rectangle;
  if (doubleArea(triangles) < CROSS_PER_AREA * (u1 - u0) * (v1 - v0)) return false;
  const breaks = breaksAcross(triangles, rectangle);
  for (let i = 1; i < breaks.length; i++) {
    const from = breaks[i - 1];
    const to = breaks[i];
    if (from && to && !coveredAt(triangles, meanExactRational(from, to), rectangle)) return false;
  }
  return true;
}

export function sidesClosed(triangles: Float32Array, box: SixteenthBox): boolean {
  const heights = { v0: BigInt(box.minY), v1: BigInt(box.maxY) };
  const xSpan = { u0: BigInt(box.minX), u1: BigInt(box.maxX), ...heights };
  const zSpan = { u0: BigInt(box.minZ), u1: BigInt(box.maxZ), ...heights };
  const sides: ReadonlyArray<readonly [number, number, number, Rectangle]> = [
    [X, box.minX, Z, zSpan],
    [X, box.maxX, Z, zSpan],
    [Z, box.minZ, X, xSpan],
    [Z, box.maxZ, X, xSpan],
  ];
  return sides.every(([normal, at, across, rectangle]) => {
    const found = inPlane(triangles, normal, at, across);
    return found !== null && covers(found, rectangle);
  });
}
