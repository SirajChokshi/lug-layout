import {
  AXIS_POS_Y,
  GENDER_MALE,
  IDENTITY_ORIENTATION,
  ORIENTATIONS,
  axisDimension,
  axisSign,
  inverseOrientation,
  orient,
  orientedAxis,
  oppositeAxis,
  rotatedAxis,
  type LatticePose,
  type ModelConnectors,
  type Orientation,
  type SnapMating,
} from "@brr/domain";
import { PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU, rot90Cos, rot90Sin, type Rot90 } from "@brr/math";

export const FRAME_OFFSET_INTS = 3;

const STUD_SIXTEENTHS = STUD_LDU * SIXTEENTHS_PER_LDU;
const PLATE_SIXTEENTHS = PLATE_LDU * SIXTEENTHS_PER_LDU;
const LATTICE_SIXTEENTHS = [STUD_SIXTEENTHS, PLATE_SIXTEENTHS, STUD_SIXTEENTHS] as const;
const VECTOR_INTS = 3;
const X = 0;
const Y = 1;
const Z = 2;
const RAY_DIRECTION = 3;
const POSITION_SPAN = 2 ** 17;
const POSITION_ORIGIN = 2 ** 16;

function positionKey(x: number, y: number, z: number): number {
  return (
    ((x + POSITION_ORIGIN) * POSITION_SPAN + (y + POSITION_ORIGIN)) * POSITION_SPAN +
    z +
    POSITION_ORIGIN
  );
}

interface TiltSeat {
  found: boolean;
  distance: number;
  engaged: number;
  turn: Orientation;
  held: number;
  model: number;
  placed: number;
  offset: number;
}

function lattice(value: number, step: number): number {
  return ((value % step) + step) % step;
}

function stepAlong(axis: number, dimension: number): number {
  return axisDimension(axis) === dimension ? axisSign(axis) : 0;
}

function seatedOffset(ranges: Int32Array): number {
  let best = Number.NaN;
  for (let r = 0; r + 1 < ranges.length; r += 2) {
    const low = ranges[r] ?? 0;
    const high = ranges[r + 1] ?? 0;
    const nearest = low > 0 ? low : high < 0 ? high : 0;
    if (Number.isNaN(best) || Math.abs(nearest) < Math.abs(best)) best = nearest;
  }
  return best;
}

export function frameOffsetKey(offset: ArrayLike<number>): string {
  return `${offset[X] ?? 0},${offset[Y] ?? 0},${offset[Z] ?? 0}`;
}

export function addFrameOffsets(a: ArrayLike<number>, b: ArrayLike<number>, out: Int32Array): void {
  for (let d = 0; d < VECTOR_INTS; d++) {
    out[d] = lattice((a[d] ?? 0) + (b[d] ?? 0), LATTICE_SIXTEENTHS[d] ?? 1);
  }
}

export class FrameSnap {
  private readonly turned = new Int32Array(VECTOR_INTS);
  private readonly oriented = new Int32Array(VECTOR_INTS);
  private readonly local = new Int32Array(VECTOR_INTS);
  private readonly positions = new WeakMap<ModelConnectors, Map<number, ReadonlyArray<number>>>();
  private readonly tilted: TiltSeat = {
    found: false,
    distance: 0,
    engaged: 0,
    turn: IDENTITY_ORIENTATION,
    held: 0,
    model: 0,
    placed: 0,
    offset: 0,
  };
  private chosenTurn: Orientation = IDENTITY_ORIENTATION;

  constructor(private readonly mating: SnapMating) {}

  get orientation(): Orientation {
    return this.chosenTurn;
  }

  nearest(
    held: ModelConnectors,
    rot: Rot90,
    models: ReadonlyArray<ModelConnectors>,
    poses: ReadonlyArray<LatticePose>,
    count: number,
    ray: Float64Array,
    reachLdu: number,
    out: Int32Array,
    seat: Int32Array,
    tilts = false,
  ): boolean {
    this.chosenTurn = IDENTITY_ORIENTATION;
    let best = reachLdu;
    let found = false;
    const cos = rot90Cos(rot);
    const sin = rot90Sin(rot);
    for (let p = 0; p < count; p++) {
      const model = models[p];
      const pose = poses[p];
      if (!model || !pose) continue;
      const placedRot = pose.rot as Rot90;
      const pc = rot90Cos(placedRot);
      const ps = rot90Sin(placedRot);
      for (let j = 0; j < model.count; j++) {
        const o = j * VECTOR_INTS;
        const mx = model.origin[o + X] ?? 0;
        const mz = model.origin[o + Z] ?? 0;
        const sx = pc * mx + ps * mz + pose.x * SIXTEENTHS_PER_LDU;
        const sy = (model.origin[o + Y] ?? 0) + pose.yPlates * PLATE_SIXTEENTHS;
        const sz = -ps * mx + pc * mz + pose.z * SIXTEENTHS_PER_LDU;
        const distance = rayDistanceLdu(ray, sx, sy, sz);
        if (distance >= best) continue;
        const wanted = oppositeAxis(rotatedAxis(model.axis[j] ?? 0, placedRot));
        for (let i = 0; i < held.count; i++) {
          if (held.gender[i] === model.gender[j]) continue;
          if (rotatedAxis(held.axis[i] ?? 0, rot) !== wanted) continue;
          const heldMale = held.gender[i] === GENDER_MALE;
          const ranges = this.mating.ranges(
            heldMale ? (held.shape[i] ?? 0) : (model.shape[j] ?? 0),
            heldMale ? (model.shape[j] ?? 0) : (held.shape[i] ?? 0),
          );
          const offset = seatedOffset(ranges);
          if (Number.isNaN(offset)) continue;
          this.turn(held, i, cos, sin);
          const tx = sx - stepAlong(wanted, X) * offset - (this.turned[X] ?? 0);
          const ty = sy - stepAlong(wanted, Y) * offset - (this.turned[Y] ?? 0);
          const tz = sz - stepAlong(wanted, Z) * offset - (this.turned[Z] ?? 0);
          const ox = lattice(cos * tx - sin * tz, STUD_SIXTEENTHS);
          const oy = lattice(ty, PLATE_SIXTEENTHS);
          const oz = lattice(sin * tx + cos * tz, STUD_SIXTEENTHS);
          out[X] = ox;
          out[Y] = oy;
          out[Z] = oz;
          seat[X] = (tx - (cos * ox + sin * oz)) / SIXTEENTHS_PER_LDU;
          seat[Y] = (ty - oy) / PLATE_SIXTEENTHS;
          seat[Z] = (tz - (-sin * ox + cos * oz)) / SIXTEENTHS_PER_LDU;
          best = distance;
          found = true;
          break;
        }
      }
    }
    if (!tilts) return found;
    const tilt = this.nearestTilt(held, rot, models, poses, count, ray, best);
    if (!tilt.found) return found;
    const model = models[tilt.model];
    const pose = poses[tilt.model];
    if (!model || !pose) return found;
    this.placedPoint(model, pose, tilt.placed);
    const wanted = oppositeAxis(rotatedAxis(model.axis[tilt.placed] ?? 0, pose.rot as Rot90));
    this.chosenTurn = tilt.turn;
    this.seatFrom(held, tilt.held, tilt.turn, rot, wanted, tilt.offset, out, seat);
    return true;
  }

  private readonly point = new Int32Array(VECTOR_INTS);

  private placedPoint(model: ModelConnectors, pose: LatticePose, j: number): void {
    const placedRot = pose.rot as Rot90;
    const pc = rot90Cos(placedRot);
    const ps = rot90Sin(placedRot);
    const o = j * VECTOR_INTS;
    const mx = model.origin[o + X] ?? 0;
    const mz = model.origin[o + Z] ?? 0;
    this.point[X] = pc * mx + ps * mz + pose.x * SIXTEENTHS_PER_LDU;
    this.point[Y] = (model.origin[o + Y] ?? 0) + pose.yPlates * PLATE_SIXTEENTHS;
    this.point[Z] = -ps * mx + pc * mz + pose.z * SIXTEENTHS_PER_LDU;
  }

  private seatFrom(
    held: ModelConnectors,
    i: number,
    turn: Orientation,
    rot: Rot90,
    wanted: number,
    offset: number,
    out: Int32Array,
    seat: Int32Array,
  ): void {
    const cos = rot90Cos(rot);
    const sin = rot90Sin(rot);
    this.turnOriented(held, i, turn, cos, sin);
    const tx = (this.point[X] ?? 0) - stepAlong(wanted, X) * offset - (this.turned[X] ?? 0);
    const ty = (this.point[Y] ?? 0) - stepAlong(wanted, Y) * offset - (this.turned[Y] ?? 0);
    const tz = (this.point[Z] ?? 0) - stepAlong(wanted, Z) * offset - (this.turned[Z] ?? 0);
    const ox = lattice(cos * tx - sin * tz, STUD_SIXTEENTHS);
    const oy = lattice(ty, PLATE_SIXTEENTHS);
    const oz = lattice(sin * tx + cos * tz, STUD_SIXTEENTHS);
    out[X] = ox;
    out[Y] = oy;
    out[Z] = oz;
    seat[X] = (tx - (cos * ox + sin * oz)) / SIXTEENTHS_PER_LDU;
    seat[Y] = (ty - oy) / PLATE_SIXTEENTHS;
    seat[Z] = (tz - (-sin * ox + cos * oz)) / SIXTEENTHS_PER_LDU;
  }

  private nearestTilt(
    held: ModelConnectors,
    rot: Rot90,
    models: ReadonlyArray<ModelConnectors>,
    poses: ReadonlyArray<LatticePose>,
    count: number,
    ray: Float64Array,
    within: number,
  ): TiltSeat {
    const tilt = this.tilted;
    tilt.found = false;
    tilt.distance = within;
    for (let p = 0; p < count; p++) {
      const model = models[p];
      const pose = poses[p];
      if (!model || !pose) continue;
      for (let j = 0; j < model.count; j++) {
        this.placedPoint(model, pose, j);
        const distance = rayDistanceLdu(
          ray,
          this.point[X] ?? 0,
          this.point[Y] ?? 0,
          this.point[Z] ?? 0,
        );
        if (tilt.found ? distance > tilt.distance : distance >= within) continue;
        const wanted = oppositeAxis(rotatedAxis(model.axis[j] ?? 0, pose.rot as Rot90));
        for (let i = 0; i < held.count; i++) {
          if (held.gender[i] === model.gender[j]) continue;
          const heldMale = held.gender[i] === GENDER_MALE;
          const offset = seatedOffset(
            this.mating.ranges(
              heldMale ? (held.shape[i] ?? 0) : (model.shape[j] ?? 0),
              heldMale ? (model.shape[j] ?? 0) : (held.shape[i] ?? 0),
            ),
          );
          if (Number.isNaN(offset)) continue;
          for (let t = 1; t < ORIENTATIONS.length; t++) {
            const turn = ORIENTATIONS[t] ?? IDENTITY_ORIENTATION;
            if (turn.y === AXIS_POS_Y) continue;
            if (rotatedAxis(orientedAxis(turn, held.axis[i] ?? 0), rot) !== wanted) continue;
            const engaged = this.engagedAt(held, i, turn, rot, model, pose, j);
            const nearer = !tilt.found || distance < tilt.distance;
            if (!nearer && engaged <= tilt.engaged) continue;
            tilt.found = true;
            tilt.distance = distance;
            tilt.engaged = engaged;
            tilt.turn = turn;
            tilt.held = i;
            tilt.model = p;
            tilt.placed = j;
            tilt.offset = offset;
          }
        }
      }
    }
    return tilt;
  }

  private engagedAt(
    held: ModelConnectors,
    i: number,
    turn: Orientation,
    rot: Rot90,
    model: ModelConnectors,
    pose: LatticePose,
    j: number,
  ): number {
    const positions = this.positionsOf(held);
    const inverse = inverseOrientation(turn);
    const cos = rot90Cos(rot);
    const sin = rot90Sin(rot);
    const placedRot = pose.rot as Rot90;
    const pc = rot90Cos(placedRot);
    const ps = rot90Sin(placedRot);
    const io = i * VECTOR_INTS;
    const jo = j * VECTOR_INTS;
    let engaged = 0;
    for (let q = 0; q < model.count; q++) {
      const qo = q * VECTOR_INTS;
      const mx = (model.origin[qo + X] ?? 0) - (model.origin[jo + X] ?? 0);
      const mz = (model.origin[qo + Z] ?? 0) - (model.origin[jo + Z] ?? 0);
      const wx = pc * mx + ps * mz;
      const wy = (model.origin[qo + Y] ?? 0) - (model.origin[jo + Y] ?? 0);
      const wz = -ps * mx + pc * mz;
      orient(inverse, cos * wx - sin * wz, wy, sin * wx + cos * wz, this.local);
      const candidates = positions.get(
        positionKey(
          (held.origin[io + X] ?? 0) + (this.local[X] ?? 0),
          (held.origin[io + Y] ?? 0) + (this.local[Y] ?? 0),
          (held.origin[io + Z] ?? 0) + (this.local[Z] ?? 0),
        ),
      );
      if (!candidates) continue;
      const wanted = oppositeAxis(rotatedAxis(model.axis[q] ?? 0, placedRot));
      for (const k of candidates) {
        if (held.gender[k] === model.gender[q]) continue;
        if (rotatedAxis(orientedAxis(turn, held.axis[k] ?? 0), rot) !== wanted) continue;
        const kMale = held.gender[k] === GENDER_MALE;
        const ranges = this.mating.ranges(
          kMale ? (held.shape[k] ?? 0) : (model.shape[q] ?? 0),
          kMale ? (model.shape[q] ?? 0) : (held.shape[k] ?? 0),
        );
        if (Number.isNaN(seatedOffset(ranges))) continue;
        engaged++;
        break;
      }
    }
    return engaged;
  }

  private positionsOf(held: ModelConnectors): Map<number, ReadonlyArray<number>> {
    const known = this.positions.get(held);
    if (known) return known;
    const grouped = new Map<number, number[]>();
    for (let k = 0; k < held.count; k++) {
      const o = k * VECTOR_INTS;
      const key = positionKey(
        held.origin[o + X] ?? 0,
        held.origin[o + Y] ?? 0,
        held.origin[o + Z] ?? 0,
      );
      const at = grouped.get(key);
      if (at) at.push(k);
      else grouped.set(key, [k]);
    }
    this.positions.set(held, grouped);
    return grouped;
  }

  private turnOriented(
    held: ModelConnectors,
    i: number,
    turn: Orientation,
    cos: number,
    sin: number,
  ): void {
    const o = i * VECTOR_INTS;
    orient(
      turn,
      held.origin[o + X] ?? 0,
      held.origin[o + Y] ?? 0,
      held.origin[o + Z] ?? 0,
      this.oriented,
    );
    const x = this.oriented[X] ?? 0;
    const z = this.oriented[Z] ?? 0;
    this.turned[X] = cos * x + sin * z;
    this.turned[Y] = this.oriented[Y] ?? 0;
    this.turned[Z] = -sin * x + cos * z;
  }

  private turn(held: ModelConnectors, i: number, cos: number, sin: number): void {
    const o = i * VECTOR_INTS;
    const x = held.origin[o + X] ?? 0;
    const z = held.origin[o + Z] ?? 0;
    this.turned[X] = cos * x + sin * z;
    this.turned[Y] = held.origin[o + Y] ?? 0;
    this.turned[Z] = -sin * x + cos * z;
  }
}

function rayDistanceLdu(ray: Float64Array, x16: number, y16: number, z16: number): number {
  const px = x16 / SIXTEENTHS_PER_LDU - (ray[X] ?? 0);
  const py = y16 / SIXTEENTHS_PER_LDU - (ray[Y] ?? 0);
  const pz = z16 / SIXTEENTHS_PER_LDU - (ray[Z] ?? 0);
  const dx = ray[RAY_DIRECTION + X] ?? 0;
  const dy = ray[RAY_DIRECTION + Y] ?? 0;
  const dz = ray[RAY_DIRECTION + Z] ?? 0;
  const length = Math.hypot(dx, dy, dz);
  if (length === 0) return Number.POSITIVE_INFINITY;
  const along = (px * dx + py * dy + pz * dz) / length;
  const squared = px * px + py * py + pz * pz - along * along;
  return Math.sqrt(Math.max(0, squared));
}
