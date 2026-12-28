import { rigidLift } from "@brr/domain";

export const POSE_FRONT_PIVOT = 3;
export const POSE_REAR_PIVOT = 6;
const POSE_YAW = 2;
const BODY = 0;
const RAY_DIRECTION = 3;

export interface VehicleExtent {
  readonly lengthLdu: number;
  readonly halfWidthLdu: number;
  readonly heightLdu: number;
  readonly railTopY: number;
}

export function rayMeetsVehicle(
  ray: Float64Array,
  poses: Float64Array,
  at: number,
  extent: VehicleExtent,
): number {
  const frontX = poses[at + POSE_FRONT_PIVOT] ?? 0;
  const frontZ = poses[at + POSE_FRONT_PIVOT + 1] ?? 0;
  const rearX = poses[at + POSE_REAR_PIVOT] ?? 0;
  const rearZ = poses[at + POSE_REAR_PIVOT + 1] ?? 0;
  const spacing = Math.hypot(frontX - rearX, frontZ - rearZ);
  const yaw = poses[at + POSE_YAW] ?? 0;
  const ux = spacing === 0 ? Math.cos(yaw) : (frontX - rearX) / spacing;
  const uz = spacing === 0 ? Math.sin(yaw) : (frontZ - rearZ) / spacing;
  const ox = (ray[0] ?? 0) - (frontX + rearX) / 2;
  const oy = (ray[1] ?? 0) - extent.railTopY - rigidLift(poses, at, BODY);
  const oz = (ray[2] ?? 0) - (frontZ + rearZ) / 2;
  const dx = ray[RAY_DIRECTION] ?? 0;
  const dy = ray[RAY_DIRECTION + 1] ?? 0;
  const dz = ray[RAY_DIRECTION + 2] ?? 0;
  const half = Math.max(extent.lengthLdu, spacing) / 2;
  const wide = extent.halfWidthLdu;
  let enter = 0;
  let leave = Number.POSITIVE_INFINITY;
  for (let axis = 0; axis < 3; axis++) {
    const from = axis === 0 ? ox * ux + oz * uz : axis === 1 ? oy : oz * ux - ox * uz;
    const along = axis === 0 ? dx * ux + dz * uz : axis === 1 ? dy : dz * ux - dx * uz;
    const low = axis === 0 ? -half : axis === 1 ? 0 : -wide;
    const high = axis === 0 ? half : axis === 1 ? extent.heightLdu : wide;
    if (along === 0) {
      if (from < low || from > high) return Number.POSITIVE_INFINITY;
      continue;
    }
    const a = (low - from) / along;
    const b = (high - from) / along;
    enter = Math.max(enter, Math.min(a, b));
    leave = Math.min(leave, Math.max(a, b));
  }
  return enter <= leave ? enter : Number.POSITIVE_INFINITY;
}
