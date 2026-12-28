import { NO_EDGE } from "../track/track-graph.ts";
import { wrapAngle } from "./route-geometry.ts";
import type { PathSampler } from "./running-gear.ts";
import { railUnderRay, trackLift, trackPoint, type SimTrack } from "./sim-track.ts";

export const RAIL_SPOT_FLOATS = 3;
export const SPOT_EDGE = 0;
export const SPOT_OFFSET = 1;
export const SPOT_DISTANCE = 2;
export const RAIL_AIM_FLOATS = 5;
export const AIM_X = 3;
export const AIM_Z = 4;

const FULL_TURN = 2 * Math.PI;

export class RailNetwork {
  private readonly aimed = new Float64Array(RAIL_SPOT_FLOATS);
  private readonly aimedLift = new Float64Array(1);

  constructor(
    private readonly track: SimTrack,
    private readonly switchStates: Uint8Array,
  ) {}

  get edgeCount(): number {
    return this.track.edgeCount;
  }

  edgeLength(edge: number): number {
    return this.track.edgeLength[edge] ?? 0;
  }

  successor(edge: number): number {
    const start = this.track.successorStart[edge] ?? 0;
    const count = (this.track.successorStart[edge + 1] ?? start) - start;
    if (count === 0) return NO_EDGE;
    if (count === 1) return this.track.successors[start] ?? NO_EDGE;
    const control = this.track.switchOfEdge[edge] ?? 0;
    const choice = Math.min(this.switchStates[control] ?? 0, count - 1);
    return this.track.successors[start + choice] ?? NO_EDGE;
  }

  predecessor(edge: number): number {
    const behind = this.successor(edge ^ 1);
    return behind === NO_EDGE ? NO_EDGE : behind ^ 1;
  }

  point(edge: number, io: Float64Array, at: number): void {
    trackPoint(this.track, edge, io, at);
  }

  lift(edge: number, io: Float64Array, at: number): void {
    trackLift(this.track, edge, io, at);
  }

  nearest(x: number, z: number, out: Float64Array): boolean {
    out[SPOT_DISTANCE] = Number.POSITIVE_INFINITY;
    for (let edge = 0; edge < this.track.edgeCount; edge += 2) this.closerOn(edge, x, z, out);
    return (out[SPOT_DISTANCE] ?? Number.POSITIVE_INFINITY) < Number.POSITIVE_INFINITY;
  }

  nearestUnderRay(
    ray: Float64Array,
    railTopY: number,
    withinLdu: number,
    out: Float64Array,
    holds: ((bottomLdu: number) => boolean) | null = null,
  ): boolean {
    const aimed = this.aimed;
    let bestReach = Number.POSITIVE_INFINITY;
    let bestBeside = false;
    out[SPOT_DISTANCE] = Number.POSITIVE_INFINITY;
    for (let edge = 0; edge < this.track.edgeCount; edge += 2) {
      const reach = railUnderRay(this.track, edge, ray, railTopY);
      if (reach === Number.POSITIVE_INFINITY) continue;
      const x = (ray[0] ?? 0) + (ray[3] ?? 0) * reach;
      const z = (ray[2] ?? 0) + (ray[5] ?? 0) * reach;
      this.nearestOnRoute(edge, x, z, aimed);
      const distance = aimed[SPOT_DISTANCE] ?? Number.POSITIVE_INFINITY;
      if (distance > withinLdu) continue;
      const offset = aimed[SPOT_OFFSET] ?? 0;
      if (holds !== null && !holds(this.liftAt(edge, offset))) continue;
      const beside = distance === 0 || (offset > 0 && offset < this.edgeLength(edge));
      const nearer = distance < (out[SPOT_DISTANCE] ?? Number.POSITIVE_INFINITY);
      const inFront = beside === bestBeside ? (beside ? reach < bestReach : nearer) : beside;
      if (!(reach === bestReach ? nearer : inFront)) continue;
      bestReach = reach;
      bestBeside = beside;
      out[SPOT_EDGE] = edge;
      out[SPOT_OFFSET] = offset;
      out[SPOT_DISTANCE] = distance;
      out[AIM_X] = x;
      out[AIM_Z] = z;
    }
    return bestReach < Number.POSITIVE_INFINITY;
  }

  private liftAt(edge: number, offset: number): number {
    const lift = this.aimedLift;
    lift[0] = offset;
    this.lift(edge, lift, 0);
    return lift[0] ?? 0;
  }

  nearestOnRoute(edge: number, x: number, z: number, out: Float64Array): void {
    out[SPOT_DISTANCE] = Number.POSITIVE_INFINITY;
    this.closerOn(edge & ~1, x, z, out);
  }

  private closerOn(edge: number, x: number, z: number, out: Float64Array): void {
    const track = this.track;
    const first = track.segmentStart[edge] ?? 0;
    const end = track.segmentStart[edge + 1] ?? first;
    let along = 0;
    for (let i = first; i < end; i++) {
      const length = track.segmentLength[i] ?? 0;
      const s = nearestOnSegment(
        track.segmentX[i] ?? 0,
        track.segmentZ[i] ?? 0,
        track.segmentHeading[i] ?? 0,
        track.segmentCurvature[i] ?? 0,
        length,
        x,
        z,
      );
      const distance = segmentDistance(track, i, s, x, z);
      if (distance < (out[SPOT_DISTANCE] ?? Number.POSITIVE_INFINITY)) {
        out[SPOT_EDGE] = edge;
        out[SPOT_OFFSET] = along + s;
        out[SPOT_DISTANCE] = distance;
      }
      along += length;
    }
  }

  advance(edge: number, offset: number, distance: number, out: Float64Array): number {
    let current = edge;
    let at = offset + distance;
    let length = this.edgeLength(current);
    while (at > length) {
      const next = this.successor(current);
      if (next === NO_EDGE) {
        out[SPOT_EDGE] = current;
        out[SPOT_OFFSET] = length;
        return distance - (at - length);
      }
      at -= length;
      current = next;
      length = this.edgeLength(current);
    }
    out[SPOT_EDGE] = current;
    out[SPOT_OFFSET] = at;
    return distance;
  }

  reachBehind(edge: number, offset: number, limit: number): number {
    let covered = offset;
    let current = edge;
    while (covered < limit) {
      const behind = this.predecessor(current);
      if (behind === NO_EDGE) return covered;
      current = behind;
      covered += this.edgeLength(current);
    }
    return covered;
  }

  seat(edge: number, offset: number, lengthLdu: number, out: Float64Array): boolean {
    const ahead = this.advance(edge, offset, lengthLdu / 2, out);
    const short = lengthLdu - ahead - this.reachBehind(edge, offset, lengthLdu - ahead);
    if (short > 0) this.advance(out[SPOT_EDGE] ?? edge, out[SPOT_OFFSET] ?? 0, short, out);
    const headEdge = out[SPOT_EDGE] ?? edge;
    const headOffset = out[SPOT_OFFSET] ?? 0;
    return (
      this.headFits(headEdge, Math.floor(headOffset), lengthLdu, out) ||
      this.headFits(headEdge, Math.ceil(headOffset), lengthLdu, out)
    );
  }

  private headFits(edge: number, offset: number, lengthLdu: number, out: Float64Array): boolean {
    if (offset > this.edgeLength(edge)) return false;
    if (this.reachBehind(edge, offset, lengthLdu) < lengthLdu) return false;
    out[SPOT_EDGE] = edge;
    out[SPOT_OFFSET] = offset;
    return true;
  }
}

function nearestOnSegment(
  x0: number,
  z0: number,
  heading: number,
  curvature: number,
  length: number,
  x: number,
  z: number,
): number {
  if (curvature === 0) {
    const along = (x - x0) * Math.cos(heading) + (z - z0) * Math.sin(heading);
    return Math.min(Math.max(along, 0), length);
  }
  const cx = x0 - Math.sin(heading) / curvature;
  const cz = z0 + Math.cos(heading) / curvature;
  const start = Math.atan2(z0 - cz, x0 - cx);
  const turn = wrapAngle(Math.atan2(z - cz, x - cx) - start);
  const sweep = curvature > 0 ? (turn + FULL_TURN) % FULL_TURN : -((FULL_TURN - turn) % FULL_TURN);
  const s = sweep / curvature;
  if (s <= length) return s;
  const pastEnd = s - length;
  const beforeStart = FULL_TURN / Math.abs(curvature) - s;
  return pastEnd < beforeStart ? length : 0;
}

function segmentDistance(
  track: SimTrack,
  segment: number,
  s: number,
  x: number,
  z: number,
): number {
  const x0 = track.segmentX[segment] ?? 0;
  const z0 = track.segmentZ[segment] ?? 0;
  const heading = track.segmentHeading[segment] ?? 0;
  const curvature = track.segmentCurvature[segment] ?? 0;
  if (curvature === 0) {
    return planDistance(x0 + s * Math.cos(heading) - x, z0 + s * Math.sin(heading) - z);
  }
  const turned = heading + curvature * s;
  const px = x0 + (Math.sin(turned) - Math.sin(heading)) / curvature;
  const pz = z0 - (Math.cos(turned) - Math.cos(heading)) / curvature;
  return planDistance(px - x, pz - z);
}

function planDistance(dx: number, dz: number): number {
  return Math.sqrt(dx * dx + dz * dz);
}

export class RailRun implements PathSampler {
  private readonly edges: Int32Array;
  private count = 0;
  private headOffset = 0;
  private deepest = 0;

  constructor(private readonly network: RailNetwork) {
    this.edges = new Int32Array(network.edgeCount / 2 + 1);
  }

  get edgeCount(): number {
    return this.count;
  }

  get sampledLdu(): number {
    return this.deepest;
  }

  edge(index: number): number {
    return this.edges[index] ?? NO_EDGE;
  }

  standAt(edge: number, offset: number, lengthLdu: number): boolean {
    this.count = 0;
    this.headOffset = offset;
    this.deepest = 0;
    let current = edge;
    let covered = offset;
    this.edges[this.count++] = current;
    while (covered < lengthLdu) {
      const behind = this.network.predecessor(current);
      if (behind === NO_EDGE || this.holdsRoute(behind)) return false;
      current = behind;
      this.edges[this.count++] = current;
      covered += this.network.edgeLength(current);
    }
    return true;
  }

  private holdsRoute(edge: number): boolean {
    for (let i = 0; i < this.count; i++) {
      if ((this.edges[i] ?? NO_EDGE) >> 1 === edge >> 1) return true;
    }
    return this.count >= this.edges.length;
  }

  pointBehind(io: Float64Array, at: number): void {
    this.network.point(this.edgeBehind(io, at), io, at);
  }

  liftBehind(io: Float64Array, at: number): void {
    this.network.lift(this.edgeBehind(io, at), io, at);
  }

  private edgeBehind(io: Float64Array, at: number): number {
    let i = 0;
    let edge = this.edges[0] ?? 0;
    const behind = io[at] ?? 0;
    if (behind > this.deepest) this.deepest = behind;
    let offset = this.headOffset - behind;
    while (offset < 0 && i + 1 < this.count) {
      i++;
      edge = this.edges[i] ?? 0;
      offset += this.network.edgeLength(edge);
    }
    io[at] = Math.max(offset, 0);
    return edge;
  }
}
