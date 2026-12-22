import {
  GENDER_MALE,
  axisDimension,
  axisSign,
  oppositeAxis,
  rotatedAxis,
  type LatticePose,
  type ModelConnectors,
  type SnapMating,
} from "@brr/domain";
import {
  IDENTIFICATION_ACCEPTED_DEVIATION_LDU,
  IDENTIFICATION_REPRESENTATION_GUARD_LDU,
  PLATE_LDU,
  SIXTEENTHS_PER_LDU,
  STUD_LDU,
  rot90Cos,
  rot90Sin,
  type Rot90,
} from "@brr/math";
import { acrossU, acrossV, type ConnectorLines } from "./connector-lines.ts";

export const FRAME_OFFSET_INTS = 3;

export interface LinedConnectors {
  readonly model: ModelConnectors;
  readonly lines: ConnectorLines;
}

const STUD_SIXTEENTHS = STUD_LDU * SIXTEENTHS_PER_LDU;
const PLATE_SIXTEENTHS = PLATE_LDU * SIXTEENTHS_PER_LDU;
const LATTICE_SIXTEENTHS = [STUD_SIXTEENTHS, PLATE_SIXTEENTHS, STUD_SIXTEENTHS] as const;
const VECTOR_INTS = 3;
const X = 0;
const Y = 1;
const Z = 2;
const RAY_DIRECTION = 3;
const NO_SKIPPED_MALE = (): boolean => false;
const RAY_INTS = 6;
const QUARTER_TURNS = 4;

export interface SeatSight {
  seen(placed: number, x16: number, y16: number, z16: number): boolean;
}

export function sightThrough(
  ray: Float64Array,
  x16: number,
  y16: number,
  z16: number,
  out: Float64Array,
): number {
  const dx = ray[RAY_DIRECTION + X] ?? 0;
  const dy = ray[RAY_DIRECTION + Y] ?? 0;
  const dz = ray[RAY_DIRECTION + Z] ?? 0;
  const squared = dx * dx + dy * dy + dz * dz;
  if (squared === 0) return Number.NaN;
  const x = x16 / SIXTEENTHS_PER_LDU;
  const y = y16 / SIXTEENTHS_PER_LDU;
  const z = z16 / SIXTEENTHS_PER_LDU;
  const depth =
    ((x - (ray[X] ?? 0)) * dx + (y - (ray[Y] ?? 0)) * dy + (z - (ray[Z] ?? 0)) * dz) / squared;
  out[X] = x - dx * depth;
  out[Y] = y - dy * depth;
  out[Z] = z - dz * depth;
  out[RAY_DIRECTION + X] = dx;
  out[RAY_DIRECTION + Y] = dy;
  out[RAY_DIRECTION + Z] = dz;
  return depth;
}

export const sightRay = () => new Float64Array(RAY_INTS);
const lattice = (value: number, step: number) => ((value % step) + step) % step;

function nearestToZero(value: number, step: number): number {
  const remainder = lattice(value, step);
  return remainder > step / 2 ? remainder - step : remainder;
}

let balls: SnapMating["shapes"];
const ball = (model: ModelConnectors, k: number) => balls.directionless(model.shape[k] ?? 0);
const pairs = (
  held: ModelConnectors,
  i: number,
  rot: Rot90,
  model: ModelConnectors,
  j: number,
  w: number,
) => (ball(model, j) ? ball(held, i) : rotatedAxis(held.axis[i] ?? 0, rot) === w);

const stepAlong = (axis: number, dimension: number) =>
  axisDimension(axis) === dimension ? axisSign(axis) : 0;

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

export function restFrameOffset(undersideLdu: number, out: Int32Array): void {
  out.fill(0);
  const steps = Math.round(undersideLdu * SIXTEENTHS_PER_LDU);
  const residual = Math.abs(undersideLdu - steps / SIXTEENTHS_PER_LDU);
  if (residual > IDENTIFICATION_ACCEPTED_DEVIATION_LDU + IDENTIFICATION_REPRESENTATION_GUARD_LDU) {
    return;
  }
  out[Y] = lattice(-steps, PLATE_SIXTEENTHS);
}

export function frameOffsetKey(offset: ArrayLike<number>): string {
  return `${offset[X] ?? 0},${offset[Y] ?? 0},${offset[Z] ?? 0}`;
}

export function addFrameOffsets(a: ArrayLike<number>, b: ArrayLike<number>, out: Int32Array): void {
  for (let d = 0; d < VECTOR_INTS; d++) {
    out[d] = nearestToZero((a[d] ?? 0) + (b[d] ?? 0), LATTICE_SIXTEENTHS[d] ?? 1);
  }
}

export class FrameSnap {
  private readonly turned = new Int32Array(VECTOR_INTS);
  private readonly candidate = new Int32Array(VECTOR_INTS);
  private readonly candidateSeat = new Int32Array(VECTOR_INTS);
  private readonly candidateOrigin = new Float64Array(VECTOR_INTS);
  private readonly local = new Float64Array(VECTOR_INTS);

  constructor(private readonly mating: SnapMating) {
    balls = mating.shapes;
  }

  nearest(
    held: ModelConnectors,
    rot: Rot90,
    placed: ReadonlyArray<LinedConnectors | undefined>,
    poses: ReadonlyArray<LatticePose | undefined>,
    count: number,
    ray: Float64Array,
    partUnderCursorEnd: Float64Array,
    sight: SeatSight,
    reachLdu: number,
    tableYPlates: number,
    out: Int32Array,
    seat: Int32Array,
    skipsMale: (shape: number) => boolean = NO_SKIPPED_MALE,
  ): boolean {
    const tableSixteenths = tableYPlates * PLATE_SIXTEENTHS;
    for (let pass = 0; pass < 2; pass++)
      if (
        this.scan(
          held,
          rot,
          placed,
          poses,
          count,
          ray,
          partUnderCursorEnd,
          sight,
          reachLdu,
          tableSixteenths,
          pass === 0,
          out,
          seat,
          skipsMale,
        )
      )
        return true;
    return false;
  }

  private scan(
    held: ModelConnectors,
    rot: Rot90,
    placed: ReadonlyArray<LinedConnectors | undefined>,
    poses: ReadonlyArray<LatticePose | undefined>,
    count: number,
    ray: Float64Array,
    partUnderCursorEnd: Float64Array,
    sight: SeatSight,
    reachLdu: number,
    tableSixteenths: number,
    skipsBelowTable: boolean,
    out: Int32Array,
    seat: Int32Array,
    skipsMale: (shape: number) => boolean,
  ): boolean {
    const heldSeatsMale = hasSeatingMale(held, skipsMale);
    const heldSeatsFemale = hasFemale(held);
    if (!heldSeatsMale && !heldSeatsFemale) return false;
    const directionX = ray[RAY_DIRECTION + X] ?? 0;
    const directionY = ray[RAY_DIRECTION + Y] ?? 0;
    const directionZ = ray[RAY_DIRECTION + Z] ?? 0;
    const length = Math.sqrt(
      directionX * directionX + directionY * directionY + directionZ * directionZ,
    );
    if (length === 0) return false;
    const unitX = directionX / length;
    const unitY = directionY / length;
    const unitZ = directionZ / length;
    const rayX = ray[X] ?? 0;
    const rayY = ray[Y] ?? 0;
    const rayZ = ray[Z] ?? 0;
    const frontDepthLdu = (partUnderCursorEnd[0] ?? Number.POSITIVE_INFINITY) * length;
    const reachSquared = reachLdu * reachLdu;
    let bestSquared = reachSquared;
    let bestFront = false;
    let found = false;
    const cos = rot90Cos(rot);
    const sin = rot90Sin(rot);
    for (let p = 0; p < count; p++) {
      const target = placed[p];
      const pose = poses[p];
      if (!target || !pose) continue;
      const model = target.model;
      const placedRot = pose.rot as Rot90;
      const pc = rot90Cos(placedRot);
      const ps = rot90Sin(placedRot);
      for (let j = 0; j < model.count; j++) {
        const placedMale = model.gender[j] === GENDER_MALE;
        if (placedMale ? !heldSeatsFemale || skipsMale(model.shape[j] ?? -1) : !heldSeatsMale) {
          continue;
        }
        const o = j * VECTOR_INTS;
        const mx = model.origin[o + X] ?? 0;
        const mz = model.origin[o + Z] ?? 0;
        const sx = pc * mx + ps * mz + pose.x * SIXTEENTHS_PER_LDU;
        const sy = (model.origin[o + Y] ?? 0) + pose.yPlates * PLATE_SIXTEENTHS;
        const sz = -ps * mx + pc * mz + pose.z * SIXTEENTHS_PER_LDU;
        const px = sx / SIXTEENTHS_PER_LDU - rayX;
        const py = sy / SIXTEENTHS_PER_LDU - rayY;
        const pz = sz / SIXTEENTHS_PER_LDU - rayZ;
        const along = px * unitX + py * unitY + pz * unitZ;
        const squared = Math.max(0, px * px + py * py + pz * pz - along * along);
        const front = along <= frontDepthLdu;
        if (bestFront && !front) continue;
        if (squared >= (front === bestFront ? bestSquared : reachSquared)) continue;
        const facing = rotatedAxis(model.axis[j] ?? 0, placedRot);
        if (!ball(model, j) && facesAwayFrom(ray, facing)) continue;
        const wanted = oppositeAxis(facing);
        let candidates = 0;
        let candidateEngaged = 0;
        for (let i = 0; i < held.count; i++) {
          if (held.gender[i] === model.gender[j]) continue;
          if (!pairs(held, i, rot, model, j, wanted)) continue;
          const offset = this.seatedOffsetOf(held, i, model, j, skipsMale);
          if (Number.isNaN(offset)) continue;
          this.turn(held, i, cos, sin);
          const tx = sx - stepAlong(wanted, X) * offset - (this.turned[X] ?? 0);
          const ty = sy - stepAlong(wanted, Y) * offset - (this.turned[Y] ?? 0);
          if (skipsBelowTable && ty < tableSixteenths) continue;
          const tz = sz - stepAlong(wanted, Z) * offset - (this.turned[Z] ?? 0);
          candidates++;
          if (candidates === 2) {
            candidateEngaged = this.engaged(
              held,
              rot,
              target,
              pose,
              this.candidateOrigin[X] ?? 0,
              this.candidateOrigin[Y] ?? 0,
              this.candidateOrigin[Z] ?? 0,
              skipsMale,
            );
          }
          if (candidates > 1) {
            const engaged = this.engaged(held, rot, target, pose, tx, ty, tz, skipsMale);
            if (engaged <= candidateEngaged) continue;
            candidateEngaged = engaged;
          }
          this.candidateOrigin[X] = tx;
          this.candidateOrigin[Y] = ty;
          this.candidateOrigin[Z] = tz;
          const ox = nearestToZero(cos * tx - sin * tz, STUD_SIXTEENTHS);
          const oy = nearestToZero(ty, PLATE_SIXTEENTHS);
          const oz = nearestToZero(sin * tx + cos * tz, STUD_SIXTEENTHS);
          this.candidate[X] = ox;
          this.candidate[Y] = oy;
          this.candidate[Z] = oz;
          this.candidateSeat[X] = (tx - (cos * ox + sin * oz)) / SIXTEENTHS_PER_LDU;
          this.candidateSeat[Y] = (ty - oy) / PLATE_SIXTEENTHS;
          this.candidateSeat[Z] = (tz - (-sin * ox + cos * oz)) / SIXTEENTHS_PER_LDU;
        }
        if (candidates === 0 || !sight.seen(p, sx, sy, sz)) continue;
        if (this.studSeatEngagesMore(held, rot, target, pose, j, skipsMale)) continue;
        out.set(this.candidate);
        seat.set(this.candidateSeat);
        bestSquared = squared;
        bestFront = front;
        found = true;
      }
    }
    return found;
  }

  private studSeatEngagesMore(
    held: ModelConnectors,
    rot: Rot90,
    target: LinedConnectors,
    pose: LatticePose,
    anchor: number,
    skippedMale: (shape: number) => boolean,
  ): boolean {
    const model = target.model;
    const lines = target.lines;
    const cos = rot90Cos(rot);
    const sin = rot90Sin(rot);
    const placedRot = pose.rot as Rot90;
    const pc = rot90Cos(placedRot);
    const ps = rot90Sin(placedRot);
    const axis = model.axis[anchor] ?? 0;
    const wanted = oppositeAxis(rotatedAxis(axis, placedRot));
    const dimension = axisDimension(axis);
    const at = anchor * VECTOR_INTS;
    const u = model.origin[at + acrossU(dimension)] ?? 0;
    const v = model.origin[at + acrossV(dimension)] ?? 0;
    let seatEngaged = Number.NaN;
    for (let e = lines.first(dimension, u, v); lines.holds(e, dimension, u, v); e++) {
      const m = lines.connector[e] ?? 0;
      if (model.axis[m] !== axis && !ball(model, m)) continue;
      const o = m * VECTOR_INTS;
      const mx = model.origin[o + X] ?? 0;
      const mz = model.origin[o + Z] ?? 0;
      const ax = pc * mx + ps * mz + pose.x * SIXTEENTHS_PER_LDU;
      const ay = (model.origin[o + Y] ?? 0) + pose.yPlates * PLATE_SIXTEENTHS;
      const az = -ps * mx + pc * mz + pose.z * SIXTEENTHS_PER_LDU;
      const placedMale = model.gender[m] === GENDER_MALE;
      for (let k = 0; k < held.count; k++) {
        if (held.gender[k] === model.gender[m]) continue;
        if (!pairs(held, k, rot, model, m, wanted)) continue;
        if (!skippedMale(placedMale ? (model.shape[m] ?? -1) : (held.shape[k] ?? -1))) continue;
        const offset = this.seatedOffsetOf(held, k, model, m, NO_SKIPPED_MALE);
        if (Number.isNaN(offset)) continue;
        if (Number.isNaN(seatEngaged)) {
          seatEngaged = this.engaged(
            held,
            rot,
            target,
            pose,
            this.candidateOrigin[X] ?? 0,
            this.candidateOrigin[Y] ?? 0,
            this.candidateOrigin[Z] ?? 0,
            NO_SKIPPED_MALE,
          );
        }
        this.turn(held, k, cos, sin);
        const engaged = this.engaged(
          held,
          rot,
          target,
          pose,
          ax - stepAlong(wanted, X) * offset - (this.turned[X] ?? 0),
          ay - stepAlong(wanted, Y) * offset - (this.turned[Y] ?? 0),
          az - stepAlong(wanted, Z) * offset - (this.turned[Z] ?? 0),
          NO_SKIPPED_MALE,
        );
        if (engaged > seatEngaged) return true;
      }
    }
    return false;
  }

  private seatedOffsetOf(
    held: ModelConnectors,
    i: number,
    model: ModelConnectors,
    j: number,
    skipsMale: (shape: number) => boolean,
  ): number {
    const heldMale = held.gender[i] === GENDER_MALE;
    if (skipsMale(heldMale ? (held.shape[i] ?? -1) : (model.shape[j] ?? -1))) return Number.NaN;
    return seatedOffset(
      this.mating.ranges(
        heldMale ? (held.shape[i] ?? 0) : (model.shape[j] ?? 0),
        heldMale ? (model.shape[j] ?? 0) : (held.shape[i] ?? 0),
      ),
    );
  }

  private engaged(
    held: ModelConnectors,
    rot: Rot90,
    target: LinedConnectors,
    pose: LatticePose,
    tx: number,
    ty: number,
    tz: number,
    skipsMale: (shape: number) => boolean,
  ): number {
    const model = target.model;
    const lines = target.lines;
    const cos = rot90Cos(rot);
    const sin = rot90Sin(rot);
    const placedRot = pose.rot as Rot90;
    const pc = rot90Cos(placedRot);
    const ps = rot90Sin(placedRot);
    const toPlaced = (QUARTER_TURNS - placedRot) % QUARTER_TURNS;
    const poseX = pose.x * SIXTEENTHS_PER_LDU;
    const poseY = pose.yPlates * PLATE_SIXTEENTHS;
    const poseZ = pose.z * SIXTEENTHS_PER_LDU;
    let engaged = 0;
    for (let k = 0; k < held.count; k++) {
      this.turn(held, k, cos, sin);
      const hx = tx + (this.turned[X] ?? 0);
      const hy = ty + (this.turned[Y] ?? 0);
      const hz = tz + (this.turned[Z] ?? 0);
      const wanted = rotatedAxis(held.axis[k] ?? 0, rot);
      const axis = ball(held, k)
        ? (held.axis[k] ?? X)
        : rotatedAxis(oppositeAxis(wanted), toPlaced);
      const dimension = axisDimension(axis);
      this.local[X] = pc * (hx - poseX) - ps * (hz - poseZ);
      this.local[Y] = hy - poseY;
      this.local[Z] = ps * (hx - poseX) + pc * (hz - poseZ);
      const u = this.local[acrossU(dimension)] ?? 0;
      const v = this.local[acrossV(dimension)] ?? 0;
      for (let e = lines.first(dimension, u, v); lines.holds(e, dimension, u, v); e++) {
        const m = lines.connector[e] ?? 0;
        if (held.gender[k] === model.gender[m] || !pairs(held, k, rot, model, m, wanted)) continue;
        const o = m * VECTOR_INTS;
        const mx = model.origin[o + X] ?? 0;
        const mz = model.origin[o + Z] ?? 0;
        const offset = this.seatedOffsetOf(held, k, model, m, skipsMale);
        if (Number.isNaN(offset)) continue;
        const placedX = pc * mx + ps * mz + poseX;
        const placedY = (model.origin[o + Y] ?? 0) + poseY;
        const placedZ = -ps * mx + pc * mz + poseZ;
        if (
          placedX === hx + stepAlong(wanted, X) * offset &&
          placedY === hy + stepAlong(wanted, Y) * offset &&
          placedZ === hz + stepAlong(wanted, Z) * offset
        ) {
          engaged++;
          break;
        }
      }
    }
    return engaged;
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

function hasSeatingMale(model: ModelConnectors, skipsMale: (shape: number) => boolean): boolean {
  for (let i = 0; i < model.count; i++) {
    if (model.gender[i] === GENDER_MALE && !skipsMale(model.shape[i] ?? -1)) return true;
  }
  return false;
}

function hasFemale(model: ModelConnectors): boolean {
  for (let i = 0; i < model.count; i++) {
    if (model.gender[i] !== GENDER_MALE) return true;
  }
  return false;
}

function facesAwayFrom(ray: Float64Array, axis: number): boolean {
  const along =
    stepAlong(axis, X) * (ray[RAY_DIRECTION + X] ?? 0) +
    stepAlong(axis, Y) * (ray[RAY_DIRECTION + Y] ?? 0) +
    stepAlong(axis, Z) * (ray[RAY_DIRECTION + Z] ?? 0);
  return along > 0;
}
