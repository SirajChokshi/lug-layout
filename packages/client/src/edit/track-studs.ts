import {
  AXIS_NEG_Y,
  GENDER_FEMALE,
  SECTION_SQUARE,
  type LatticePose,
  type ModelConnectors,
  type SnapMating,
} from "@brr/domain";
import {
  PLATE_LDU,
  SIXTEENTHS_PER_LDU,
  UNROUNDED_TOLERANCE_LDU,
  isRot90,
  rot90Cos,
  rot90Sin,
} from "@brr/math";

const ORIGIN_INTS = 3;

export function takesStudAt(
  model: ModelConnectors,
  mating: SnapMating,
  pose: LatticePose,
  x16: number,
  z16: number,
  y16: number,
  maleShape: number,
): boolean {
  if (!isRot90(pose.rot)) return false;
  const cos = rot90Cos(pose.rot);
  const sin = rot90Sin(pose.rot);
  const poseX = pose.x * SIXTEENTHS_PER_LDU;
  const poseZ = pose.z * SIXTEENTHS_PER_LDU;
  const poseY = pose.yPlates * PLATE_LDU * SIXTEENTHS_PER_LDU;
  for (let c = 0; c < model.count; c++) {
    if (model.gender[c] !== GENDER_FEMALE || model.axis[c] !== AXIS_NEG_Y) continue;
    const at = c * ORIGIN_INTS;
    const x = model.origin[at] ?? 0;
    const z = model.origin[at + 2] ?? 0;
    if (cos * x + sin * z + poseX !== x16 || -sin * x + cos * z + poseZ !== z16) continue;
    const offset = (model.origin[at + 1] ?? 0) + poseY - y16;
    if (mating.engages(maleShape, model.shape[c] ?? 0, offset)) return true;
  }
  return false;
}

export function rectMeetsSection(
  rect: ArrayLike<number>,
  at: number,
  centreX: number,
  centreZ: number,
  code: number,
  size: number,
): boolean {
  const minX = rect[at] ?? 0;
  const minZ = rect[at + 1] ?? 0;
  const maxX = rect[at + 2] ?? 0;
  const maxZ = rect[at + 3] ?? 0;
  const reach = size - UNROUNDED_TOLERANCE_LDU;
  if (!(reach > 0)) return false;
  if (code === SECTION_SQUARE) {
    return (
      minX < centreX + reach &&
      centreX - reach < maxX &&
      minZ < centreZ + reach &&
      centreZ - reach < maxZ
    );
  }
  const dx = Math.max(minX - centreX, 0, centreX - maxX);
  const dz = Math.max(minZ - centreZ, 0, centreZ - maxZ);
  return dx * dx + dz * dz < reach * reach;
}

export function rectMeetsRings(
  rect: ArrayLike<number>,
  at: number,
  rings: ReadonlyArray<Float64Array>,
): boolean {
  const box = shrunkRect;
  box[RECT_MIN_X] = (rect[at] ?? 0) + UNROUNDED_TOLERANCE_LDU;
  box[RECT_MIN_Z] = (rect[at + 1] ?? 0) + UNROUNDED_TOLERANCE_LDU;
  box[RECT_MAX_X] = (rect[at + 2] ?? 0) - UNROUNDED_TOLERANCE_LDU;
  box[RECT_MAX_Z] = (rect[at + 3] ?? 0) - UNROUNDED_TOLERANCE_LDU;
  if (!((box[RECT_MIN_X] ?? 0) < (box[RECT_MAX_X] ?? 0))) return false;
  if (!((box[RECT_MIN_Z] ?? 0) < (box[RECT_MAX_Z] ?? 0))) return false;
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    if (!ring) continue;
    const points = ring.length / 2;
    for (let i = 0; i < points; i++) {
      if (segmentMeetsRect(ring, i, (i + 1) % points, box)) return true;
    }
  }
  return insideRings(box, rings);
}

const RECT_MIN_X = 0;
const RECT_MIN_Z = 1;
const RECT_MAX_X = 2;
const RECT_MAX_Z = 3;
const RECT_FLOATS = 4;
const CLIP_FLOATS = 8;

const shrunkRect = new Float64Array(RECT_FLOATS);
const clipBounds = new Float64Array(CLIP_FLOATS);

function segmentMeetsRect(ring: Float64Array, i: number, j: number, box: Float64Array): boolean {
  const ax = ring[2 * i] ?? 0;
  const az = ring[2 * i + 1] ?? 0;
  const dx = (ring[2 * j] ?? 0) - ax;
  const dz = (ring[2 * j + 1] ?? 0) - az;
  const bounds = clipBounds;
  bounds[0] = -dx;
  bounds[1] = ax - (box[RECT_MIN_X] ?? 0);
  bounds[2] = dx;
  bounds[3] = (box[RECT_MAX_X] ?? 0) - ax;
  bounds[4] = -dz;
  bounds[5] = az - (box[RECT_MIN_Z] ?? 0);
  bounds[6] = dz;
  bounds[7] = (box[RECT_MAX_Z] ?? 0) - az;
  let start = 0;
  let end = 1;
  for (let k = 0; k < CLIP_FLOATS; k += 2) {
    const p = bounds[k] ?? 0;
    const q = bounds[k + 1] ?? 0;
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > start) start = t;
    } else if (t < end) {
      end = t;
    }
    if (start > end) return false;
  }
  return true;
}

function insideRings(box: Float64Array, rings: ReadonlyArray<Float64Array>): boolean {
  const x = ((box[RECT_MIN_X] ?? 0) + (box[RECT_MAX_X] ?? 0)) / 2;
  const z = ((box[RECT_MIN_Z] ?? 0) + (box[RECT_MAX_Z] ?? 0)) / 2;
  let inside = false;
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    if (!ring) continue;
    const points = ring.length / 2;
    for (let i = 0, j = points - 1; i < points; j = i++) {
      const xi = ring[2 * i] ?? 0;
      const zi = ring[2 * i + 1] ?? 0;
      const xj = ring[2 * j] ?? 0;
      const zj = ring[2 * j + 1] ?? 0;
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    }
  }
  return inside;
}
