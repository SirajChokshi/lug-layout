import { planeHypot } from "@brr/math";

export const PROJECTION_FLOATS = 3;
export const PROJECTED_DISTANCE = 0;
export const PROJECTED_ARC = 1;
export const PROJECTED_TANGENT = 2;
export const PROJECTION_QUERY_FLOATS = 5;
export const QUERY_X = 0;
export const QUERY_Z = 1;
export const QUERY_FROM_ARC = 2;
export const QUERY_TO_ARC = 3;
export const QUERY_TANGENT_HALF_SPAN = 4;

const INITIAL_POINTS = 64;
const BEHIND = 0;
const AHEAD = 1;
const PROBE = 2;
const ARC_SLOTS = 3;

export class StrokePath {
  private xs = new Float64Array(INITIAL_POINTS);
  private zs = new Float64Array(INITIAL_POINTS);
  private arcs = new Float64Array(INITIAL_POINTS);
  private count = 1;

  constructor(
    x: number,
    z: number,
    private readonly spacingLdu: number,
  ) {
    this.xs[0] = x;
    this.zs[0] = z;
    this.xs[1] = x;
    this.zs[1] = z;
  }

  get points(): number {
    return this.count;
  }

  get length(): number {
    return this.arcs[this.count - 1] ?? 0;
  }

  get fixedLength(): number {
    return this.count < 2 ? 0 : (this.arcs[this.count - 2] ?? 0);
  }

  get startX(): number {
    return this.xs[0] ?? 0;
  }

  get startZ(): number {
    return this.zs[0] ?? 0;
  }

  extend(x: number, z: number): void {
    const last = this.count - 1;
    const placed = this.count;
    const drift = planeHypot(x - (this.xs[placed] ?? 0), z - (this.zs[placed] ?? 0));
    if (drift < this.spacingLdu) {
      if (last === 0) return;
      this.xs[last] = x;
      this.zs[last] = z;
      const before = last - 1;
      this.arcs[last] =
        (this.arcs[before] ?? 0) +
        planeHypot(x - (this.xs[before] ?? 0), z - (this.zs[before] ?? 0));
      return;
    }
    this.grow();
    const placedArc = this.arcs[placed] ?? 0;
    this.xs[last] = this.xs[placed] ?? 0;
    this.zs[last] = this.zs[placed] ?? 0;
    this.arcs[last] = placedArc;
    const arc = placedArc + drift;
    this.xs[placed] = x;
    this.zs[placed] = z;
    this.arcs[placed] = arc;
    this.count++;
    this.xs[this.count] = x;
    this.zs[this.count] = z;
    this.arcs[this.count] = arc;
  }

  private grow(): void {
    if (this.count + 1 < this.xs.length) return;
    const capacity = this.xs.length * 2;
    const xs = new Float64Array(capacity);
    const zs = new Float64Array(capacity);
    const arcs = new Float64Array(capacity);
    xs.set(this.xs);
    zs.set(this.zs);
    arcs.set(this.arcs);
    this.xs = xs;
    this.zs = zs;
    this.arcs = arcs;
  }

  reversedUntil(arc: number): StrokePath {
    const end = new Float64Array(2);
    this.pointAt(arc, end);
    const reversed = new StrokePath(end[0] ?? 0, end[1] ?? 0, this.spacingLdu);
    const clamped = Math.min(Math.max(arc, 0), this.length);
    for (let i = this.segmentAt(clamped); i >= 0; i--) {
      if ((this.arcs[i] ?? 0) >= clamped) continue;
      reversed.extend(this.xs[i] ?? 0, this.zs[i] ?? 0);
    }
    return reversed;
  }

  private segmentAt(arc: number): number {
    let lo = 0;
    let hi = this.count - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if ((this.arcs[mid] ?? 0) <= arc) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  pointAt(arc: number, out: Float64Array): void {
    this.around[PROBE] = arc;
    this.pointAround(PROBE, out);
  }

  private pointAround(slot: number, out: Float64Array): void {
    if (this.count === 1) {
      out[0] = this.xs[0] ?? 0;
      out[1] = this.zs[0] ?? 0;
      return;
    }
    const clamped = Math.min(Math.max(this.around[slot] ?? 0, 0), this.length);
    const i = this.segmentAt(clamped);
    const a = this.arcs[i] ?? 0;
    const span = (this.arcs[i + 1] ?? a) - a;
    const t = span > 0 ? (clamped - a) / span : 0;
    out[0] = (this.xs[i] ?? 0) + t * ((this.xs[i + 1] ?? 0) - (this.xs[i] ?? 0));
    out[1] = (this.zs[i] ?? 0) + t * ((this.zs[i + 1] ?? 0) - (this.zs[i] ?? 0));
  }

  private readonly ahead = new Float64Array(2);
  private readonly behind = new Float64Array(2);
  private readonly around = new Float64Array(ARC_SLOTS);

  private writeTangent(out: Float64Array): void {
    this.pointAround(BEHIND, this.behind);
    this.pointAround(AHEAD, this.ahead);
    const dx = (this.ahead[0] ?? 0) - (this.behind[0] ?? 0);
    const dz = (this.ahead[1] ?? 0) - (this.behind[1] ?? 0);
    if (dx === 0 && dz === 0) out[PROJECTED_TANGENT] = Number.NaN;
    else out[PROJECTED_TANGENT] = Math.atan2(dz, dx);
  }

  project(query: Float64Array, out: Float64Array): void {
    const x = query[QUERY_X] ?? 0;
    const z = query[QUERY_Z] ?? 0;
    const fromArc = query[QUERY_FROM_ARC] ?? 0;
    const toArc = query[QUERY_TO_ARC] ?? 0;
    const tangentHalfSpanLdu = query[QUERY_TANGENT_HALF_SPAN] ?? 0;
    if (this.count === 1) {
      out[PROJECTED_DISTANCE] = planeHypot(x - (this.xs[0] ?? 0), z - (this.zs[0] ?? 0));
      out[PROJECTED_ARC] = 0;
      out[PROJECTED_TANGENT] = Number.NaN;
      return;
    }
    const from = Math.min(Math.max(fromArc, 0), this.length);
    const to = Math.min(Math.max(toArc, from), this.length);
    let bestDistance = Number.POSITIVE_INFINITY;
    let bestArc = from;
    for (let i = this.segmentAt(from); i < this.count - 1; i++) {
      const a = this.arcs[i] ?? 0;
      if (a > to) break;
      const span = (this.arcs[i + 1] ?? a) - a;
      if (span <= 0) continue;
      const ax = this.xs[i] ?? 0;
      const az = this.zs[i] ?? 0;
      const dx = ((this.xs[i + 1] ?? 0) - ax) / span;
      const dz = ((this.zs[i + 1] ?? 0) - az) / span;
      const along = (x - ax) * dx + (z - az) * dz;
      const t = Math.min(Math.max(along, from - a, 0), to - a, span);
      const distance = planeHypot(x - (ax + t * dx), z - (az + t * dz));
      if (distance < bestDistance) {
        bestDistance = distance;
        bestArc = a + t;
      }
    }
    out[PROJECTED_DISTANCE] = bestDistance;
    out[PROJECTED_ARC] = bestArc;
    this.around[BEHIND] = bestArc - tangentHalfSpanLdu;
    this.around[AHEAD] = bestArc + tangentHalfSpanLdu;
    this.writeTangent(out);
  }
}
