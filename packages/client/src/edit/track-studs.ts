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
  const minX = (rect[at] ?? 0) + UNROUNDED_TOLERANCE_LDU;
  const minZ = (rect[at + 1] ?? 0) + UNROUNDED_TOLERANCE_LDU;
  const maxX = (rect[at + 2] ?? 0) - UNROUNDED_TOLERANCE_LDU;
  const maxZ = (rect[at + 3] ?? 0) - UNROUNDED_TOLERANCE_LDU;
  if (!(minX < maxX && minZ < maxZ)) return false;
  for (const ring of rings) {
    const points = ring.length / 2;
    for (let i = 0; i < points; i++) {
      const j = (i + 1) % points;
      if (
        segmentMeetsRect(
          ring[2 * i] ?? 0,
          ring[2 * i + 1] ?? 0,
          ring[2 * j] ?? 0,
          ring[2 * j + 1] ?? 0,
          minX,
          minZ,
          maxX,
          maxZ,
        )
      ) {
        return true;
      }
    }
  }
  return insideRings((minX + maxX) / 2, (minZ + maxZ) / 2, rings);
}

const SEGMENT_START = 0;
const SEGMENT_END = 1;

function clipped(p: number, q: number, range: Float64Array): boolean {
  if (p === 0) return q >= 0;
  const t = q / p;
  if (p < 0) range[SEGMENT_START] = Math.max(range[SEGMENT_START] ?? 0, t);
  else range[SEGMENT_END] = Math.min(range[SEGMENT_END] ?? 1, t);
  return (range[SEGMENT_START] ?? 0) <= (range[SEGMENT_END] ?? 1);
}

const segmentRange = new Float64Array(2);

function segmentMeetsRect(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
): boolean {
  const range = segmentRange;
  range[SEGMENT_START] = 0;
  range[SEGMENT_END] = 1;
  const dx = bx - ax;
  const dz = bz - az;
  return (
    clipped(-dx, ax - minX, range) &&
    clipped(dx, maxX - ax, range) &&
    clipped(-dz, az - minZ, range) &&
    clipped(dz, maxZ - az, range)
  );
}

function insideRings(x: number, z: number, rings: ReadonlyArray<Float64Array>): boolean {
  let inside = false;
  for (const ring of rings) {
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
