export const BOX_FLOATS = 6;

const BOX_CORNERS = 8;
const CENTRING_STEPS = 60;

export interface FitView {
  readonly yaw: number;
  readonly pitch: number;
  readonly tanX: number;
  readonly tanY: number;
  readonly centreNdcX: number;
  readonly centreNdcY: number;
  readonly reachNdcX: number;
  readonly reachNdcY: number;
  readonly minDistance: number;
  readonly maxDistance: number;
}

export interface FitPose {
  targetX: number;
  targetY: number;
  targetZ: number;
  distance: number;
}

export interface FitBox {
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
}

export function boxFloats(box: FitBox): Float64Array {
  return Float64Array.of(box.minX, box.minY, box.minZ, box.maxX, box.maxY, box.maxZ);
}

export function unionBox(boxes: Float64Array): FitBox {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (let box = 0; box < boxes.length; box += BOX_FLOATS) {
    minX = Math.min(minX, boxes[box] ?? 0);
    minY = Math.min(minY, boxes[box + 1] ?? 0);
    minZ = Math.min(minZ, boxes[box + 2] ?? 0);
    maxX = Math.max(maxX, boxes[box + 3] ?? 0);
    maxY = Math.max(maxY, boxes[box + 4] ?? 0);
    maxZ = Math.max(maxZ, boxes[box + 5] ?? 0);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function corner(boxes: Float64Array, box: number, index: number, axis: number): number {
  const high = (index >> axis) & 1;
  return boxes[box + axis + high * 3] ?? 0;
}

class Basis {
  readonly forward: readonly [number, number, number];
  readonly right: readonly [number, number, number];
  readonly up: readonly [number, number, number];

  constructor(yaw: number, pitch: number) {
    const cosPitch = Math.cos(pitch);
    const sinPitch = Math.sin(pitch);
    const cosYaw = Math.cos(yaw);
    const sinYaw = Math.sin(yaw);
    this.forward = [-cosPitch * cosYaw, -sinPitch, -cosPitch * sinYaw];
    this.right = [sinYaw, 0, -cosYaw];
    this.up = [-sinPitch * cosYaw, cosPitch, -sinPitch * sinYaw];
  }
}

function dot(axis: readonly [number, number, number], x: number, y: number, z: number): number {
  return axis[0] * x + axis[1] * y + axis[2] * z;
}

function spreadAt(
  boxes: Float64Array,
  axis: readonly [number, number, number],
  forward: readonly [number, number, number],
  eyeAhead: number,
  eyeAcross: number,
): number {
  let highest = Number.NEGATIVE_INFINITY;
  let lowest = Number.POSITIVE_INFINITY;
  for (let box = 0; box < boxes.length; box += BOX_FLOATS) {
    for (let index = 0; index < BOX_CORNERS; index++) {
      const x = corner(boxes, box, index, 0);
      const y = corner(boxes, box, index, 1);
      const z = corner(boxes, box, index, 2);
      const slope = (dot(axis, x, y, z) - eyeAcross) / (dot(forward, x, y, z) - eyeAhead);
      highest = Math.max(highest, slope);
      lowest = Math.min(lowest, slope);
    }
  }
  return highest + lowest;
}

function centredAcross(
  boxes: Float64Array,
  axis: readonly [number, number, number],
  forward: readonly [number, number, number],
  eyeAhead: number,
  range: readonly [number, number],
  centreSlope: number,
): number {
  let [low, high] = range;
  if (!(high > low)) return (low + high) / 2;
  for (let step = 0; step < CENTRING_STEPS; step++) {
    const middle = (low + high) / 2;
    if (spreadAt(boxes, axis, forward, eyeAhead, middle) > 2 * centreSlope) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

export function fitBoxes(boxes: Float64Array, view: FitView, out: FitPose): void {
  const { forward, right, up } = new Basis(view.yaw, view.pitch);
  const rightSlope = (view.centreNdcX + view.reachNdcX) * view.tanX;
  const leftSlope = (view.centreNdcX - view.reachNdcX) * view.tanX;
  const topSlope = (view.centreNdcY + view.reachNdcY) * view.tanY;
  const bottomSlope = (view.centreNdcY - view.reachNdcY) * view.tanY;
  let rightmost = Number.NEGATIVE_INFINITY;
  let leftmost = Number.POSITIVE_INFINITY;
  let topmost = Number.NEGATIVE_INFINITY;
  let bottommost = Number.POSITIVE_INFINITY;
  for (let box = 0; box < boxes.length; box += BOX_FLOATS) {
    for (let index = 0; index < BOX_CORNERS; index++) {
      const x = corner(boxes, box, index, 0);
      const y = corner(boxes, box, index, 1);
      const z = corner(boxes, box, index, 2);
      const across = dot(right, x, y, z);
      const along = dot(up, x, y, z);
      const ahead = dot(forward, x, y, z);
      rightmost = Math.max(rightmost, across - rightSlope * ahead);
      leftmost = Math.min(leftmost, across - leftSlope * ahead);
      topmost = Math.max(topmost, along - topSlope * ahead);
      bottommost = Math.min(bottommost, along - bottomSlope * ahead);
    }
  }
  const { minX, minY, minZ, maxX, maxY, maxZ } = unionBox(boxes);
  const centreAhead = dot(forward, (minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
  const tightAhead = Math.min(
    (leftmost - rightmost) / (rightSlope - leftSlope),
    (bottommost - topmost) / (topSlope - bottomSlope),
  );
  const eyeAhead = Math.min(
    Math.max(tightAhead, centreAhead - view.maxDistance),
    centreAhead - view.minDistance,
  );
  const eyeAcross = centredAcross(
    boxes,
    right,
    forward,
    eyeAhead,
    [rightmost + rightSlope * eyeAhead, leftmost + leftSlope * eyeAhead],
    view.centreNdcX * view.tanX,
  );
  const eyeAlong = centredAcross(
    boxes,
    up,
    forward,
    eyeAhead,
    [topmost + topSlope * eyeAhead, bottommost + bottomSlope * eyeAhead],
    view.centreNdcY * view.tanY,
  );
  out.distance = centreAhead - eyeAhead;
  out.targetX = right[0] * eyeAcross + up[0] * eyeAlong + forward[0] * centreAhead;
  out.targetY = up[1] * eyeAlong + forward[1] * centreAhead;
  out.targetZ = right[2] * eyeAcross + up[2] * eyeAlong + forward[2] * centreAhead;
}
