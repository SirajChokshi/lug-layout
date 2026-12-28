import type { PlacementPose } from "@brr/domain";
import {
  QUARTER_TURN_16,
  STUD_LDU,
  addZeta16,
  isRot90,
  normalizeHeading16,
  pose16,
  rot90Cos,
  rot90Sin,
  rotateZeta16,
  subtractZeta16,
  zeta16,
  type Pose16,
  type Rot90,
  type Zeta16,
} from "@brr/math";
import type { WorldBox } from "@brr/render";
import { quarterTurned } from "./turn.ts";

export const QUAD_FLOATS = 8;
const QUAD_CORNERS = 4;

export interface LatticePoint {
  readonly x: number;
  readonly z: number;
}

export interface RunOffset {
  readonly xLdu: number;
  readonly zLdu: number;
}

export interface TurnableRun extends RunOffset {
  readonly turns: Float64Array;
  readonly turn: number;
}

export interface PiecePose extends Pose16 {
  readonly runFrame?: TurnableRun;
}

function asSmallInteger(value: number): number {
  const whole = value | 0;
  return whole === value ? whole : value;
}

function quarterTurn(turns: number): Rot90 {
  const turn = quarterTurned(0, turns);
  if (!isRot90(turn)) throw new Error(`${turns} quarter turns is not a quarter turn 0-3`);
  return turn;
}

export function unionBox(boxes: ReadonlyArray<WorldBox>): WorldBox {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const box of boxes) {
    minX = Math.min(minX, box.minX);
    minY = Math.min(minY, box.minY);
    minZ = Math.min(minZ, box.minZ);
    maxX = Math.max(maxX, box.maxX);
    maxY = Math.max(maxY, box.maxY);
    maxZ = Math.max(maxZ, box.maxZ);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

export function nearestStud(ldu: number): number {
  return Math.round(ldu / STUD_LDU) * STUD_LDU + 0;
}

export function nearestStudAt(values: Float64Array, at: number): number {
  return Math.round((values[at] ?? 0) / STUD_LDU) * STUD_LDU + 0;
}

export function latticeCentre(box: WorldBox): LatticePoint {
  return { x: nearestStud((box.minX + box.maxX) / 2), z: nearestStud((box.minZ + box.maxZ) / 2) };
}

export function translated<P extends PlacementPose>(pose: P, dx: number, dz: number): P {
  return { ...pose, x: pose.x + dx + 0, z: pose.z + dz + 0 };
}

export function liftedBy<P extends PlacementPose>(pose: P, dyPlates: number): P {
  return dyPlates === 0 ? pose : { ...pose, yPlates: pose.yPlates + dyPlates };
}

export function pointTurnedAbout<P extends LatticePoint>(
  point: P,
  pivot: LatticePoint,
  turns: number,
): P {
  const turn = quarterTurn(turns);
  const cos = rot90Cos(turn);
  const sin = rot90Sin(turn);
  const dx = point.x - pivot.x;
  const dz = point.z - pivot.z;
  return {
    ...point,
    x: pivot.x + cos * dx + sin * dz + 0,
    z: pivot.z - sin * dx + cos * dz + 0,
  };
}

export function turnedAbout<P extends PlacementPose>(
  pose: P,
  pivot: LatticePoint,
  turns: number,
): P {
  return { ...pointTurnedAbout(pose, pivot, turns), rot: quarterTurned(pose.rot, turns) };
}

function latticeZeta16(x: number, z: number): Zeta16 {
  return zeta16([BigInt(x / STUD_LDU), 0n, 0n, 0n, BigInt(z / STUD_LDU), 0n, 0n, 0n]);
}

export function turnableRun(turns: Float64Array, turn = 0): TurnableRun {
  const at = quarterTurn(turn);
  return { xLdu: turns[2 * at] ?? 0, zLdu: turns[2 * at + 1] ?? 0, turns, turn: at };
}

export function piecePose(pose: Pose16, runFrame: TurnableRun | undefined, turns = 0): PiecePose {
  if (!runFrame) return pose;
  return {
    ...pose,
    runFrame: turns === 0 ? runFrame : turnableRun(runFrame.turns, runFrame.turn + turns),
  };
}

export function pieceTranslated(pose: PiecePose, dx: number, dz: number): PiecePose {
  const moved = pose16(addZeta16(pose.position, latticeZeta16(dx, dz)), pose.heading);
  return piecePose(moved, pose.runFrame);
}

export function pieceTurnedAbout(pose: PiecePose, pivot: LatticePoint, turns: number): PiecePose {
  const centre = latticeZeta16(pivot.x, pivot.z);
  const steps = -QUARTER_TURN_16 * turns;
  const offset = rotateZeta16(subtractZeta16(pose.position, centre), steps);
  const turned = pose16(addZeta16(centre, offset), normalizeHeading16(pose.heading + steps));
  return piecePose(turned, pose.runFrame, turns);
}

export function pieceRelativePose(
  pose: PiecePose,
  frame: Pick<PlacementPose, "x" | "z" | "rot">,
): PiecePose {
  const steps = QUARTER_TURN_16 * frame.rot;
  const offset = subtractZeta16(pose.position, latticeZeta16(frame.x, frame.z));
  const relative = pose16(rotateZeta16(offset, steps), normalizeHeading16(pose.heading + steps));
  return piecePose(relative, pose.runFrame, -frame.rot);
}

export function relativePose<P extends PlacementPose>(pose: P, frame: PlacementPose): P {
  const back = quarterTurn(-frame.rot);
  const cos = rot90Cos(back);
  const sin = rot90Sin(back);
  const dx = pose.x - frame.x;
  const dz = pose.z - frame.z;
  return {
    ...pose,
    x: asSmallInteger(cos * dx + sin * dz),
    z: asSmallInteger(-sin * dx + cos * dz),
    yPlates: asSmallInteger(pose.yPlates - frame.yPlates),
    rot: asSmallInteger(quarterTurned(pose.rot, -frame.rot)),
  };
}

function sideOf(quad: Float64Array, corner: number, x: number, z: number): number {
  const next = (corner + 1) % QUAD_CORNERS;
  const ax = quad[corner * 2] ?? 0;
  const az = quad[corner * 2 + 1] ?? 0;
  const bx = quad[next * 2] ?? 0;
  const bz = quad[next * 2 + 1] ?? 0;
  return Math.sign((bx - ax) * (z - az) - (bz - az) * (x - ax));
}

function insideQuad(quad: Float64Array, x: number, z: number): boolean {
  let positive = false;
  let negative = false;
  for (let corner = 0; corner < QUAD_CORNERS; corner++) {
    const side = sideOf(quad, corner, x, z);
    if (side > 0) positive = true;
    if (side < 0) negative = true;
  }
  return !(positive && negative);
}

function signedTwiceArea(quad: Float64Array): number {
  let twiceArea = 0;
  for (let corner = 0; corner < QUAD_CORNERS; corner++) {
    const next = (corner + 1) % QUAD_CORNERS;
    twiceArea +=
      (quad[corner * 2] ?? 0) * (quad[next * 2 + 1] ?? 0) -
      (quad[next * 2] ?? 0) * (quad[corner * 2 + 1] ?? 0);
  }
  return twiceArea;
}

function boxOutsideEdge(quad: Float64Array, corner: number, winding: number, box: WorldBox) {
  return (
    sideOf(quad, corner, box.minX, box.minZ) * winding < 0 &&
    sideOf(quad, corner, box.maxX, box.minZ) * winding < 0 &&
    sideOf(quad, corner, box.maxX, box.maxZ) * winding < 0 &&
    sideOf(quad, corner, box.minX, box.maxZ) * winding < 0
  );
}

export function footprintTouches(quad: Float64Array, box: WorldBox): boolean {
  const winding = Math.sign(signedTwiceArea(quad));
  if (winding === 0) return false;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (let corner = 0; corner < QUAD_CORNERS; corner++) {
    const x = quad[corner * 2] ?? 0;
    const z = quad[corner * 2 + 1] ?? 0;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  if (maxX < box.minX || minX > box.maxX || maxZ < box.minZ || minZ > box.maxZ) return false;
  for (let corner = 0; corner < QUAD_CORNERS; corner++) {
    if (boxOutsideEdge(quad, corner, winding, box)) return false;
  }
  return true;
}

export function footprintInside(quad: Float64Array, box: WorldBox): boolean {
  return (
    signedTwiceArea(quad) !== 0 &&
    insideQuad(quad, box.minX, box.minZ) &&
    insideQuad(quad, box.maxX, box.minZ) &&
    insideQuad(quad, box.maxX, box.maxZ) &&
    insideQuad(quad, box.minX, box.maxZ)
  );
}
