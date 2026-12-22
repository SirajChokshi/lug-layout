import { STUD_LDU, ZETA16_ORDER, zeta16ToStuds, type Pose16, planeHypotInto } from "@brr/math";
import {
  TRACK_DRAG_BESIDE,
  TRACK_DRAG_BOX,
  TRACK_DRAG_COVERING,
  trackDrag,
  type TrackDrag,
} from "../kernel-track-drag.ts";

const OUTLINE_POINT_FLOATS = 2;
export const OUTLINE_BOX_FLOATS = 4;
const HEADING_RADIANS = (2 * Math.PI) / ZETA16_ORDER;
const REPRESENTATION_LDU = 1e-6;

export interface PlacementFrame {
  readonly xLdu: number;
  readonly zLdu: number;
}

export interface TrackOutlineSource {
  readonly footprints: ArrayLike<number>;
  readonly hull?: ArrayLike<number>;
}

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

export function rotateOutline(
  outline: Float64Array,
  headingSteps: number,
  offsetX: number,
  offsetZ: number,
): Float64Array {
  return rotateOutlineInto(
    outline,
    headingSteps,
    offsetX,
    offsetZ,
    new Float64Array(outline.length),
  );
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

export function placedOutlineInto(
  outline: Float64Array,
  placement: Pose16,
  out: Float64Array,
): Float64Array {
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

export function outlinesOverlap(
  a: Float64Array,
  ax: number,
  az: number,
  b: Float64Array,
  bx: number,
  bz: number,
): boolean {
  return polygonsOverlap(a, a.length, ax, az, b, b.length, bx, bz);
}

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

const NO_IDS: ArrayLike<number> = [];
const INITIAL_SKIPS = 16;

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

const UNBOUND = -1;

export class TrackClearance {
  private readonly outlines: Float64Array[] = [];
  private readonly pooled: Float64Array[] = [];
  private readonly joinedPair = [NO_OBSTACLE, NO_OBSTACLE];
  private readonly covering: number[] = [];
  private engine: TrackDrag | null = null;
  private bound = UNBOUND;
  private mirrored = 0;

  engineHandle(engine: TrackDrag = trackDrag()): number {
    if (this.engine !== engine) {
      this.bound = engine.clearanceNew(this);
      this.engine = engine;
      this.mirrored = 0;
    }
    if (this.mirrored < this.outlines.length) {
      engine.clearanceAddMany(this.bound, this.outlines.slice(this.mirrored));
      this.mirrored = this.outlines.length;
    }
    return this.bound;
  }

  private engineFor(): TrackDrag {
    this.engineHandle();
    return trackDrag();
  }

  get count(): number {
    return this.outlines.length;
  }

  outlineAt(id: number): Float64Array {
    const outline = this.outlines[id];
    if (!outline) throw new RangeError(`no outline ${id} in a clearance of ${this.count}`);
    return outline;
  }

  takeUnchangedPrefix(): number {
    return this.outlines.length;
  }

  truncate(count: number): void {
    if (count < this.outlines.length) this.outlines.length = Math.max(0, count);
    if (this.engine !== null && this.mirrored > this.outlines.length) {
      this.engine.clearanceTruncate(this.bound, this.outlines.length);
      this.mirrored = this.outlines.length;
    }
  }

  addRotated(
    outline: Float64Array,
    headingSteps: number,
    offsetX: number,
    offsetZ: number,
  ): number {
    const id = this.outlines.length;
    let buffer = this.pooled[id];
    if (!buffer || buffer.length !== outline.length) {
      buffer = new Float64Array(outline.length);
      this.pooled[id] = buffer;
    }
    return this.add(rotateOutlineInto(outline, headingSteps, offsetX, offsetZ, buffer));
  }

  add(outline: Float64Array): number {
    const id = this.outlines.length;
    this.outlines.push(outline);
    if (this.engine !== null && this.mirrored === id) {
      this.engine.clearanceAdd(this.bound, outline);
      this.mirrored++;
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
    const at = poseLdu(placement);
    const pair = this.joinedPair;
    pair[0] = exceptA;
    pair[1] = exceptB;
    return this.query(
      outline,
      null,
      0,
      at.x,
      at.z,
      placement.heading,
      this,
      pair,
      skipped,
      skippedCount,
    );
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
    return this.query(outline, box, boxAt, x, z, 0, this, pair, skipped, skippedCount);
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
    return this.query(outline, box, 0, x, z, 0, this, except, skipped, skippedCount);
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
    return this.query(outline, box, boxAt, x, z, 0, joinedIn, pair, NO_IDS, 0);
  }

  private query(
    outline: Float64Array,
    box: Float64Array | null,
    boxAt: number,
    x: number,
    z: number,
    heading: number,
    joinedIn: TrackClearance,
    joined: ArrayLike<number>,
    skipped: ArrayLike<number>,
    skippedCount: number,
  ): number {
    const engine = this.engineFor();
    const beside = joinedIn !== this;
    const words = engine.wordSpace(3 + joined.length + skippedCount);
    words[0] = (box === null ? 0 : TRACK_DRAG_BOX) | (beside ? TRACK_DRAG_BESIDE : 0);
    words[1] = joined.length;
    words[2] = skippedCount;
    let w = 3;
    for (let i = 0; i < joined.length; i++) words[w++] = joined[i] ?? NO_OBSTACLE;
    for (let i = 0; i < skippedCount; i++) words[w++] = skipped[i] ?? NO_OBSTACLE;
    const floats = engine.floatSpace(2 + OUTLINE_BOX_FLOATS + outline.length);
    floats[0] = x;
    floats[1] = z;
    let f = 2;
    if (box !== null) {
      for (let k = 0; k < OUTLINE_BOX_FLOATS; k++) floats[f++] = box[boxAt + k] ?? 0;
    }
    floats.set(outline, f);
    f += outline.length;
    const joinedHandle = beside ? joinedIn.engineHandle() : this.bound;
    return engine.blocker(this.bound, joinedHandle, heading, w, f);
  }

  covers(x: number, z: number): boolean {
    this.coveringIds(x, z, this.covering);
    return this.covering.length > 0;
  }

  coveringIds(x: number, z: number, out: number[]): void {
    out.length = 0;
    const engine = this.engineFor();
    const floats = engine.floatSpace(2);
    floats[0] = x;
    floats[1] = z;
    const count = engine.call(TRACK_DRAG_COVERING, 0, this.bound, this.bound, 0, 0, 0, 0, 0, 2);
    const found = engine.out();
    for (let i = 0; i < count; i++) out.push(found[i] ?? NO_OBSTACLE);
  }
}
