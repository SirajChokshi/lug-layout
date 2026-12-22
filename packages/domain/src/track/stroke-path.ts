import { planeHypot } from "@brr/math";
import { TRACK_DRAG_PROJECT, trackDrag } from "../kernel-track-drag.ts";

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

function grow(from: Float64Array): Float64Array<ArrayBuffer> {
  const to = new Float64Array(from.length * 2);
  to.set(from);
  return to;
}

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

  copyInto(out: Float64Array, at: number): void {
    for (let i = 0; i < this.count; i++) {
      out[at + 3 * i] = this.xs[i] ?? 0;
      out[at + 3 * i + 1] = this.zs[i] ?? 0;
      out[at + 3 * i + 2] = this.arcs[i] ?? 0;
    }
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
    this.xs = grow(this.xs);
    this.zs = grow(this.zs);
    this.arcs = grow(this.arcs);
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
    if (this.count === 1) {
      out[0] = this.xs[0] ?? 0;
      out[1] = this.zs[0] ?? 0;
      return;
    }
    const clamped = Math.min(Math.max(arc, 0), this.length);
    const i = this.segmentAt(clamped);
    const a = this.arcs[i] ?? 0;
    const span = (this.arcs[i + 1] ?? a) - a;
    const t = span > 0 ? (clamped - a) / span : 0;
    out[0] = (this.xs[i] ?? 0) + t * ((this.xs[i + 1] ?? 0) - (this.xs[i] ?? 0));
    out[1] = (this.zs[i] ?? 0) + t * ((this.zs[i + 1] ?? 0) - (this.zs[i] ?? 0));
  }

  project(query: Float64Array, out: Float64Array): void {
    const engine = trackDrag();
    const floats = engine.floatSpace(PROJECTION_QUERY_FLOATS + 3 * this.count);
    floats.set(query.subarray(0, PROJECTION_QUERY_FLOATS), 0);
    this.copyInto(floats, PROJECTION_QUERY_FLOATS);
    engine.call(
      TRACK_DRAG_PROJECT,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      PROJECTION_QUERY_FLOATS + 3 * this.count,
    );
    const found = engine.out();
    for (let k = 0; k < PROJECTION_FLOATS; k++) out[k] = engine.floatAt(found, 2 * k);
  }
}
