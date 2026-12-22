import {
  CHUNK_LDU,
  HALF_TURN_16,
  addZeta16,
  pose16,
  zeta16,
  STUD_LDU,
  ZETA16_COEFFICIENT_COUNT as N,
  ZETA16_ORDER,
  assertChunkInRange,
  normalizeHeading16,
  writeZeta16Numbers,
  zeta16StudsInto,
  zeta16ToStuds,
  type Pose16,
  planeHypotInto,
} from "@brr/math";
import type { TrackMove } from "./track-pose.ts";

const OUTLINE_POINT_FLOATS = 2;
export const OUTLINE_BOX_FLOATS = 4;
const HEADING_RADIANS = (2 * Math.PI) / ZETA16_ORDER;
const REPRESENTATION_LDU = 1e-6;

export type PlacementFrame = { readonly xLdu: number; readonly zLdu: number };

export type TrackOutlineSource = {
  readonly footprints: ArrayLike<number>;
  readonly hull?: ArrayLike<number>;
};

const FOOTPRINT_FLOATS = 4;
const MIN_POLYGON_FLOATS = 3 * OUTLINE_POINT_FLOATS;

function clipped(polygon: ReadonlyArray<number>, a: number, b: number, d: number): number[] {
  const out: number[] = [];
  const count = polygon.length / OUTLINE_POINT_FLOATS;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    const px = polygon[2 * i] ?? 0;
    const pz = polygon[2 * i + 1] ?? 0;
    const qx = polygon[2 * j] ?? 0;
    const qz = polygon[2 * j + 1] ?? 0;
    const pInside = d - (a * px + b * pz);
    const qInside = d - (a * qx + b * qz);
    if (pInside >= 0) out.push(px, pz);
    if (pInside >= 0 !== qInside >= 0) {
      const t = pInside / (pInside - qInside);
      out.push(px + t * (qx - px), pz + t * (qz - pz));
    }
  }
  return out;
}

function clippedInto(poly: ArrayLike<number>, n: number, plane: Float64Array, out: Float64Array) {
  const a = plane[0] ?? 0;
  const b = plane[1] ?? 0;
  const d = plane[2] ?? 0;
  let written = 0;
  const count = n / OUTLINE_POINT_FLOATS;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    const px = poly[2 * i] ?? 0;
    const pz = poly[2 * i + 1] ?? 0;
    const qx = poly[2 * j] ?? 0;
    const qz = poly[2 * j + 1] ?? 0;
    const pInside = d - (a * px + b * pz);
    const qInside = d - (a * qx + b * qz);
    if (pInside >= 0) {
      out[written++] = px;
      out[written++] = pz;
    }
    if (pInside >= 0 !== qInside >= 0) {
      const t = pInside / (pInside - qInside);
      out[written++] = px + t * (qx - px);
      out[written++] = pz + t * (qz - pz);
    }
  }
  return written;
}

function translated(polygon: ArrayLike<number>, frame: PlacementFrame): Float64Array {
  const outline = Float64Array.from(polygon);
  for (let p = 0; p < outline.length; p += OUTLINE_POINT_FLOATS) {
    outline[p] = (outline[p] ?? 0) + frame.xLdu;
    outline[p + 1] = (outline[p + 1] ?? 0) + frame.zLdu;
  }
  return outline;
}

export function footprintOutline(shape: TrackOutlineSource, frame: PlacementFrame): Float64Array {
  if (shape.hull && shape.hull.length >= MIN_POLYGON_FLOATS) return translated(shape.hull, frame);
  const { footprints } = shape;
  const minX = footprints[0] ?? 0;
  const minZ = footprints[1] ?? 0;
  const maxX = footprints[2] ?? 0;
  const maxZ = footprints[3] ?? 0;
  let polygon = [minX, minZ, maxX, minZ, maxX, maxZ, minX, maxZ];
  for (let heading = 1; heading < ZETA16_ORDER; heading++) {
    const o = heading * FOOTPRINT_FLOATS;
    const c = Math.cos(heading * HEADING_RADIANS);
    const s = Math.sin(heading * HEADING_RADIANS);
    polygon = clipped(polygon, c, -s, footprints[o + 2] ?? 0);
    polygon = clipped(polygon, -c, s, -(footprints[o] ?? 0));
    polygon = clipped(polygon, s, c, footprints[o + 3] ?? 0);
    polygon = clipped(polygon, -s, -c, -(footprints[o + 1] ?? 0));
  }
  return translated(polygon, frame);
}

export function rotateOutline(o: Float64Array, h: number, x: number, z: number): Float64Array {
  return rotateOutlineInto(o, h, x, z, new Float64Array(o.length));
}

const OFFSET_SCRATCH = new Float64Array(OUTLINE_POINT_FLOATS);

function rotateOutlineInto(
  outline: Float64Array,
  headingSteps: number,
  offsetX: number,
  offsetZ: number,
  out: Float64Array,
): Float64Array {
  OFFSET_SCRATCH[0] = offsetX;
  OFFSET_SCRATCH[1] = offsetZ;
  return rotateOutlineOffsetInto(outline, headingSteps, OFFSET_SCRATCH, 0, out);
}

export function rotateOutlineOffsetInto(
  outline: Float64Array,
  headingSteps: number,
  offsets: Float64Array,
  at: number,
  out: Float64Array,
): Float64Array {
  const offsetX = offsets[at] ?? 0;
  const offsetZ = offsets[at + 1] ?? 0;
  const theta = headingSteps * HEADING_RADIANS;
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  for (let p = 0; p < outline.length; p += 2) {
    const x = outline[p] ?? 0;
    const z = outline[p + 1] ?? 0;
    out[p] = offsetX + c * x - s * z;
    out[p + 1] = offsetZ + s * x + c * z;
  }
  return out;
}

export function outlineBox(outline: Float64Array, out: Float64Array, at: number): void {
  let minX = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (let p = 0; p < outline.length; p += 2) {
    const x = outline[p] ?? 0;
    const z = outline[p + 1] ?? 0;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  out[at] = minX;
  out[at + 1] = minZ;
  out[at + 2] = maxX;
  out[at + 3] = maxZ;
}

export function poseLdu(pose: Pose16): { readonly x: number; readonly z: number } {
  const studs = zeta16ToStuds(pose.position);
  return { x: studs.x * STUD_LDU, z: studs.z * STUD_LDU };
}

export function placedOutline(outline: Float64Array, placement: Pose16): Float64Array {
  return placedOutlineInto(outline, placement, new Float64Array(outline.length));
}

export function placedOutlineInto(outline: Float64Array, placement: Pose16, out: Float64Array) {
  const at = poseLdu(placement);
  return rotateOutlineInto(outline, placement.heading, at.x, at.z, out);
}

export function outlineContains(outline: Float64Array, x: number, z: number): boolean {
  const count = outline.length / OUTLINE_POINT_FLOATS;
  let sign = 0;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    const ax = outline[2 * i] ?? 0;
    const az = outline[2 * i + 1] ?? 0;
    const cross =
      ((outline[2 * j] ?? 0) - ax) * (z - az) - ((outline[2 * j + 1] ?? 0) - az) * (x - ax);
    if (cross === 0) continue;
    if (sign === 0) sign = Math.sign(cross);
    else if (Math.sign(cross) !== sign) return false;
  }
  return count >= MIN_POLYGON_FLOATS / OUTLINE_POINT_FLOATS;
}

const EDGE_LENGTH_AT = OUTLINE_POINT_FLOATS;
const EDGE_SCRATCH = new Float64Array(OUTLINE_POINT_FLOATS + 1);
const PLANE_SCRATCH = new Float64Array(3);
const SHIFT_SCRATCH = new Float64Array(2 * OUTLINE_POINT_FLOATS);
const FIRST_SHIFT = 0;
const SECOND_SHIFT = OUTLINE_POINT_FLOATS;

function edgeInto(polygon: Float64Array, i: number, j: number, out: Float64Array): void {
  out[0] = (polygon[2 * j] ?? 0) - (polygon[2 * i] ?? 0);
  out[1] = (polygon[2 * j + 1] ?? 0) - (polygon[2 * i + 1] ?? 0);
  planeHypotInto(out, 0, out, EDGE_LENGTH_AT);
}

function separatedByEdgesOf(
  a: Float64Array,
  aFloats: number,
  b: Float64Array,
  bFloats: number,
  shifts: Float64Array,
  aShift: number,
  bShift: number,
): boolean {
  const ax = shifts[aShift] ?? 0;
  const az = shifts[aShift + 1] ?? 0;
  const bx = shifts[bShift] ?? 0;
  const bz = shifts[bShift + 1] ?? 0;
  const count = aFloats / OUTLINE_POINT_FLOATS;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    edgeInto(a, i, j, EDGE_SCRATCH);
    const ex = EDGE_SCRATCH[0] ?? 0;
    const ez = EDGE_SCRATCH[1] ?? 0;
    const length = EDGE_SCRATCH[EDGE_LENGTH_AT] ?? 0;
    if (length === 0) continue;
    const nx = -ez / length;
    const nz = ex / length;
    let minA = Number.POSITIVE_INFINITY;
    let maxA = Number.NEGATIVE_INFINITY;
    for (let p = 0; p < aFloats; p += 2) {
      const d = ((a[p] ?? 0) + ax) * nx + ((a[p + 1] ?? 0) + az) * nz;
      if (d < minA) minA = d;
      if (d > maxA) maxA = d;
    }
    let minB = Number.POSITIVE_INFINITY;
    let maxB = Number.NEGATIVE_INFINITY;
    for (let p = 0; p < bFloats; p += 2) {
      const d = ((b[p] ?? 0) + bx) * nx + ((b[p + 1] ?? 0) + bz) * nz;
      if (d < minB) minB = d;
      if (d > maxB) maxB = d;
    }
    if (maxA <= minB + REPRESENTATION_LDU || maxB <= minA + REPRESENTATION_LDU) return true;
  }
  return false;
}

export const outlinesOverlap = (
  a: Float64Array,
  ax: number,
  az: number,
  b: Float64Array,
  bx: number,
  bz: number,
) => polygonsOverlap(a, a.length, ax, az, b, b.length, bx, bz);

function polygonsOverlap(
  a: Float64Array,
  aFloats: number,
  ax: number,
  az: number,
  b: Float64Array,
  bFloats: number,
  bx: number,
  bz: number,
): boolean {
  SHIFT_SCRATCH[FIRST_SHIFT] = ax;
  SHIFT_SCRATCH[FIRST_SHIFT + 1] = az;
  SHIFT_SCRATCH[SECOND_SHIFT] = bx;
  SHIFT_SCRATCH[SECOND_SHIFT + 1] = bz;
  return (
    !separatedByEdgesOf(a, aFloats, b, bFloats, SHIFT_SCRATCH, FIRST_SHIFT, SECOND_SHIFT) &&
    !separatedByEdgesOf(b, bFloats, a, aFloats, SHIFT_SCRATCH, SECOND_SHIFT, FIRST_SHIFT)
  );
}

export function boxesOverlap(
  a: Float64Array,
  ao: number,
  ax: number,
  az: number,
  b: Float64Array,
  bo: number,
): boolean {
  return (
    (a[ao] ?? 0) + ax < (b[bo + 2] ?? 0) - REPRESENTATION_LDU &&
    (b[bo] ?? 0) < (a[ao + 2] ?? 0) + ax - REPRESENTATION_LDU &&
    (a[ao + 1] ?? 0) + az < (b[bo + 3] ?? 0) - REPRESENTATION_LDU &&
    (b[bo + 1] ?? 0) < (a[ao + 3] ?? 0) + az - REPRESENTATION_LDU
  );
}

export const NO_OBSTACLE = -1;
export const RUN_CROSSING = -2;
const FIRST_STUDLESS_TOP = -3;

export function studlessTopBlocker(id: number): number {
  return FIRST_STUDLESS_TOP - id;
}

export function studlessTopOf(blocker: number): number {
  return blocker <= FIRST_STUDLESS_TOP ? FIRST_STUDLESS_TOP - blocker : NO_OBSTACLE;
}

function clockwise(polygon: ArrayLike<number>): boolean {
  const count = polygon.length / OUTLINE_POINT_FLOATS;
  let twice = 0;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    twice +=
      (polygon[2 * i] ?? 0) * (polygon[2 * j + 1] ?? 0) -
      (polygon[2 * j] ?? 0) * (polygon[2 * i + 1] ?? 0);
  }
  return twice / 2 < 0;
}

function overlapsOutside(
  piece: Float64Array,
  pieceFloats: number,
  other: Float64Array,
  joined: Float64Array,
  beyond: Float64Array,
): boolean {
  const count = joined.length / OUTLINE_POINT_FLOATS;
  const outward = clockwise(joined) ? -1 : 1;
  const plane = PLANE_SCRATCH;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    const ax = joined[2 * i] ?? 0;
    const az = joined[2 * i + 1] ?? 0;
    edgeInto(joined, i, j, EDGE_SCRATCH);
    const ex = EDGE_SCRATCH[0] ?? 0;
    const ez = EDGE_SCRATCH[1] ?? 0;
    const length = EDGE_SCRATCH[EDGE_LENGTH_AT] ?? 0;
    if (length === 0) continue;
    const nx = (outward * ez) / length;
    const nz = (-outward * ex) / length;
    plane[0] = -nx;
    plane[1] = -nz;
    plane[2] = -(nx * ax + nz * az + REPRESENTATION_LDU);
    const kept = clippedInto(piece, pieceFloats, plane, beyond);
    if (kept < MIN_POLYGON_FLOATS) continue;
    if (polygonsOverlap(beyond, kept, 0, 0, other, other.length, 0, 0)) return true;
  }
  return false;
}

const NO_IDS: ArrayLike<number> = [];
const INITIAL_SKIPS = 16;

export const supportPose = (s: Pose16, q: Int32Array, at: number) =>
  pose16(addZeta16(s.position, zeta16(Array.from(q.subarray(at, at + N), BigInt))), q[at - 1] ?? 0);

export class PlacementStuds {
  readonly studs = new Float64Array(2);
  private readonly shift = new Float64Array(N);
  private readonly entry = new Float64Array(N);

  of(start: Pose16, steps: ArrayLike<number>, at: number, h: number, move: TrackMove): number {
    const { shift, entry } = this;
    const c = move.piece.connectors[move.from];
    if (!c || !writeZeta16Numbers(c.position, entry, 0))
      throw new RangeError(`${move.piece.id} connector ${move.from} isn't exact`);
    const placed = normalizeHeading16(h + HALF_TURN_16 - c.heading);
    for (let k = 0; k < N; k++) {
      const j = k - placed;
      shift[k] = (steps[at + k] ?? 0) - (j >= 0 ? (entry[j] ?? 0) : -(entry[j + N] ?? 0));
    }
    zeta16StudsInto(start.position, shift, entry, this.studs);
    return placed;
  }
}

export class ObstacleSkips {
  ids = new Int32Array(INITIAL_SKIPS);
  length = 0;

  clear(): void {
    this.length = 0;
  }

  push(id: number): void {
    if (this.length === this.ids.length) {
      const wider = new Int32Array(this.ids.length * 2);
      wider.set(this.ids);
      this.ids = wider;
    }
    this.ids[this.length++] = id;
  }

  pushAll(ids: ArrayLike<number>): void {
    for (let i = 0; i < ids.length; i++) this.push(ids[i] ?? NO_OBSTACLE);
  }
}

export class TrackClearance {
  private readonly outlines: Float64Array[] = [];
  private readonly pooled: Float64Array[] = [];
  private boxes = new Float64Array(64 * OUTLINE_BOX_FLOATS);
  private readonly cells = new Map<number, Map<number, number[]>>();
  private readonly queryBox = new Float64Array(OUTLINE_BOX_FLOATS);
  private readonly pieceBox = new Float64Array(OUTLINE_BOX_FLOATS);
  private readonly joinedPair = [NO_OBSTACLE, NO_OBSTACLE];
  private visit = new Uint32Array(64);
  private generation = 0;
  private readonly pointBox = new Float64Array(OUTLINE_BOX_FLOATS);
  private readonly covering: number[] = [];
  private cellX0 = 0;
  private cellZ0 = 0;
  private cellX1 = -1;
  private cellZ1 = -1;
  private placedPiece = new Float64Array(0);
  private beyondPiece = new Float64Array(0);
  private unchangedSinceTaken = 0;

  get count(): number {
    return this.outlines.length;
  }

  outlineAt(id: number): Float64Array {
    const outline = this.outlines[id];
    if (!outline) throw new RangeError(`no outline ${id} in a clearance of ${this.count}`);
    return outline;
  }

  takeUnchangedPrefix(): number {
    const kept = Math.min(this.unchangedSinceTaken, this.outlines.length);
    this.unchangedSinceTaken = this.outlines.length;
    return kept;
  }

  truncate(count: number): void {
    this.unchangedSinceTaken = Math.min(this.unchangedSinceTaken, count);
    for (let id = this.outlines.length - 1; id >= count; id--) {
      this.cellRange(this.boxes, id * OUTLINE_BOX_FLOATS, 0, 0);
      for (let cx = this.cellX0; cx <= this.cellX1; cx++) {
        for (let cz = this.cellZ0; cz <= this.cellZ1; cz++) {
          const members = this.cells.get(cx)?.get(cz);
          if (members && members[members.length - 1] === id) members.pop();
        }
      }
      this.outlines.pop();
    }
  }

  addRotated(outline: Float64Array, h: number, x: number, z: number): number {
    const id = this.outlines.length;
    let buffer = this.pooled[id];
    if (!buffer || buffer.length !== outline.length) {
      buffer = new Float64Array(outline.length);
      this.pooled[id] = buffer;
    }
    return this.add(rotateOutlineInto(outline, h, x, z, buffer));
  }

  add(outline: Float64Array): number {
    const id = this.outlines.length;
    this.outlines.push(outline);
    if ((id + 1) * OUTLINE_BOX_FLOATS > this.boxes.length) {
      const grown = new Float64Array(this.boxes.length * 2);
      grown.set(this.boxes);
      this.boxes = grown;
      const visit = new Uint32Array(this.visit.length * 2);
      visit.set(this.visit);
      this.visit = visit;
    }
    const at = id * OUTLINE_BOX_FLOATS;
    outlineBox(outline, this.boxes, at);
    this.cellRange(this.boxes, at, 0, 0);
    for (let cx = this.cellX0; cx <= this.cellX1; cx++) {
      for (let cz = this.cellZ0; cz <= this.cellZ1; cz++) {
        this.membersAt(cx, cz).push(id);
      }
    }
    return id;
  }

  addRect(minX: number, minZ: number, maxX: number, maxZ: number): number {
    return this.add(Float64Array.of(minX, minZ, maxX, minZ, maxX, maxZ, minX, maxZ));
  }

  pieceBlocker(
    outline: Float64Array,
    placement: Pose16,
    exceptA: number,
    exceptB: number,
    skipped: ArrayLike<number> = NO_IDS,
    skippedCount = skipped.length,
  ): number {
    const placed = placedOutline(outline, placement);
    outlineBox(placed, this.pieceBox, 0);
    const pair = this.joinedPair;
    pair[0] = exceptA;
    pair[1] = exceptB;
    return this.firstOverlap(placed, this.pieceBox, 0, 0, 0, this, pair, skipped, skippedCount);
  }

  blocker(
    outline: Float64Array,
    box: Float64Array,
    boxAt: number,
    x: number,
    z: number,
    exceptA: number,
    exceptB: number,
    skipped: ArrayLike<number> = NO_IDS,
    skippedCount = skipped.length,
  ): number {
    const pair = this.joinedPair;
    pair[0] = exceptA;
    pair[1] = exceptB;
    return this.firstOverlap(outline, box, boxAt, x, z, this, pair, skipped, skippedCount);
  }

  blockerExcept(
    outline: Float64Array,
    box: Float64Array,
    x: number,
    z: number,
    except: ArrayLike<number>,
    skipped: ArrayLike<number> = NO_IDS,
    skippedCount = skipped.length,
  ): number {
    return this.firstOverlap(outline, box, 0, x, z, this, except, skipped, skippedCount);
  }

  blockerBesideJoins(
    outline: Float64Array,
    box: Float64Array,
    boxAt: number,
    x: number,
    z: number,
    joinedIn: TrackClearance,
    exceptA: number,
    exceptB: number,
  ): number {
    const pair = this.joinedPair;
    pair[0] = exceptA;
    pair[1] = exceptB;
    return this.firstOverlap(outline, box, boxAt, x, z, joinedIn, pair, NO_IDS, 0);
  }

  private nextGeneration(): number {
    if (++this.generation !== 0xffffffff) return this.generation;
    this.visit.fill(0);
    return (this.generation = 1);
  }

  private markVisited(ids: ArrayLike<number>, count: number, generation: number): void {
    for (let i = 0; i < count; i++) {
      const id = ids[i] ?? NO_OBSTACLE;
      if (id >= 0 && id < this.outlines.length) this.visit[id] = generation;
    }
  }

  private firstOverlap(
    outline: Float64Array,
    box: Float64Array,
    boxAt: number,
    x: number,
    z: number,
    joinedIn: TrackClearance,
    joined: ArrayLike<number>,
    skipped: ArrayLike<number>,
    skippedCount: number,
  ): number {
    const generation = this.nextGeneration();
    if (joinedIn === this) this.markVisited(joined, joined.length, generation);
    this.markVisited(skipped, skippedCount, generation);
    let found = NO_OBSTACLE;
    this.cellRange(box, boxAt, x, z);
    const { cellX0, cellZ0, cellX1, cellZ1 } = this;
    for (let cx = cellX0; cx <= cellX1; cx++) {
      for (let cz = cellZ0; cz <= cellZ1; cz++) {
        const members = this.cells.get(cx)?.get(cz);
        if (!members) continue;
        for (let m = 0; m < members.length; m++) {
          const id = members[m] ?? NO_OBSTACLE;
          if (found !== NO_OBSTACLE && id >= found) break;
          if (this.visit[id] === generation) continue;
          this.visit[id] = generation;
          if (!boxesOverlap(box, boxAt, x, z, this.boxes, id * OUTLINE_BOX_FLOATS)) continue;
          const other = this.outlines[id];
          if (!other || !outlinesOverlap(outline, x, z, other, 0, 0)) continue;
          if (!joinedIn.insideJoined(outline, x, z, other, joined)) found = id;
        }
        if (found === 0) return found;
      }
    }
    return found;
  }

  private insideJoined(
    outline: Float64Array,
    x: number,
    z: number,
    other: Float64Array,
    joined: ArrayLike<number>,
  ): boolean {
    let placed = false;
    for (let i = 0; i < joined.length; i++) {
      const id = joined[i] ?? NO_OBSTACLE;
      const shape = id < 0 ? undefined : this.outlines[id];
      if (!shape) continue;
      if (!placed) {
        this.placePiece(outline, x, z);
        placed = true;
      }
      if (!overlapsOutside(this.placedPiece, outline.length, other, shape, this.beyondPiece)) {
        return true;
      }
    }
    return false;
  }

  private placePiece(outline: Float64Array, x: number, z: number): void {
    if (this.placedPiece.length < outline.length) {
      this.placedPiece = new Float64Array(outline.length);
      this.beyondPiece = new Float64Array(2 * outline.length + 2 * OUTLINE_POINT_FLOATS);
    }
    const placed = this.placedPiece;
    for (let p = 0; p < outline.length; p += OUTLINE_POINT_FLOATS) {
      placed[p] = (outline[p] ?? 0) + x;
      placed[p + 1] = (outline[p + 1] ?? 0) + z;
    }
  }

  covers(x: number, z: number): boolean {
    this.coveringIds(x, z, this.covering);
    return this.covering.length > 0;
  }

  coveringIds(x: number, z: number, out: number[]): void {
    out.length = 0;
    const box = this.pointBox;
    box[0] = x;
    box[1] = z;
    box[2] = x;
    box[3] = z;
    this.cellRange(box, 0, 0, 0);
    for (let cx = this.cellX0; cx <= this.cellX1; cx++) {
      for (let cz = this.cellZ0; cz <= this.cellZ1; cz++) {
        const members = this.cells.get(cx)?.get(cz);
        if (!members) continue;
        for (let m = 0; m < members.length; m++) {
          const id = members[m] ?? NO_OBSTACLE;
          const outline = this.outlines[id];
          if (outline && outlineContains(outline, x, z) && !out.includes(id)) out.push(id);
        }
      }
    }
  }

  private membersAt(cx: number, cz: number): number[] {
    let column = this.cells.get(cx);
    if (!column) {
      column = new Map();
      this.cells.set(cx, column);
    }
    let members = column.get(cz);
    if (!members) {
      members = [];
      column.set(cz, members);
    }
    return members;
  }

  private cellRange(box: Float64Array, at: number, x: number, z: number): void {
    const box0 = this.queryBox;
    box0[0] = (box[at] ?? 0) + x;
    box0[1] = (box[at + 1] ?? 0) + z;
    box0[2] = (box[at + 2] ?? 0) + x;
    box0[3] = (box[at + 3] ?? 0) + z;
    this.cellX0 = Math.floor((box0[0] ?? 0) / CHUNK_LDU);
    this.cellZ0 = Math.floor((box0[1] ?? 0) / CHUNK_LDU);
    this.cellX1 = Math.floor((box0[2] ?? 0) / CHUNK_LDU);
    this.cellZ1 = Math.floor((box0[3] ?? 0) / CHUNK_LDU);
    assertChunkInRange(this.cellX0, this.cellZ0);
    assertChunkInRange(this.cellX1, this.cellZ1);
  }
}
