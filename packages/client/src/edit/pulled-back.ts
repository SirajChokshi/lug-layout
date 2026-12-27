import type { StrokePath } from "@brr/domain";
import { planeHypot } from "@brr/math";

export const POINTER_MOVE_FLOATS = 5;
export const MOVE_TO_X = 0;
export const MOVE_TO_Z = 1;
export const MOVE_BY_X = 2;
export const MOVE_BY_Z = 3;
export const MOVE_LDU = 4;

export const STROKE_POINT_FLOATS = 3;
const POINT_ARC = 2;
const STRAIGHT_BACK = Math.SQRT1_2;

export function headsAlong(move: Float64Array, alongX: number, alongZ: number): boolean {
  const ahead = (move[MOVE_BY_X] ?? 0) * alongX + (move[MOVE_BY_Z] ?? 0) * alongZ;
  return ahead >= STRAIGHT_BACK * (move[MOVE_LDU] ?? 0) * planeHypot(alongX, alongZ);
}

function besideMove(move: Float64Array, x: number, z: number, reachLdu: number): boolean {
  const byX = move[MOVE_BY_X] ?? 0;
  const byZ = move[MOVE_BY_Z] ?? 0;
  const backX = (move[MOVE_TO_X] ?? 0) - x;
  const backZ = (move[MOVE_TO_Z] ?? 0) - z;
  const left = (backX * byX + backZ * byZ) / (move[MOVE_LDU] ?? 1) ** 2;
  const share = Math.min(1, Math.max(0, left));
  return planeHypot(backX - share * byX, backZ - share * byZ) <= reachLdu;
}

export class PulledBack {
  points = new Float64Array(0);
  readonly to = new Float64Array(1);
  pastStart = false;
  private readonly ahead = new Float64Array(2);

  read(stroke: StrokePath): void {
    const floats = STROKE_POINT_FLOATS * stroke.points;
    if (this.points.length < floats) this.points = new Float64Array(2 * floats);
    stroke.copyInto(this.points, 0);
  }

  along(stroke: StrokePath, move: Float64Array, reachLdu: number): boolean {
    this.read(stroke);
    const { points, ahead } = this;
    const toX = move[MOVE_TO_X] ?? 0;
    const toZ = move[MOVE_TO_Z] ?? 0;
    let from = stroke.points - 1;
    while (from >= 0) {
      const at = from * STROKE_POINT_FLOATS;
      if (!besideMove(move, points[at] ?? 0, points[at + 1] ?? 0, reachLdu)) break;
      from--;
    }
    let nearing = from < 0;
    for (let i = Math.max(0, from); i + 1 < stroke.points; i++) {
      const at = i * STROKE_POINT_FLOATS;
      const next = at + STROKE_POINT_FLOATS;
      const arc = points[at + POINT_ARC] ?? 0;
      const span = (points[next + POINT_ARC] ?? 0) - arc;
      if (span === 0) continue;
      const x = points[at] ?? 0;
      const z = points[at + 1] ?? 0;
      const alongX = ((points[next] ?? 0) - x) / span;
      const alongZ = ((points[next + 1] ?? 0) - z) / span;
      const along = (toX - x) * alongX + (toZ - z) * alongZ;
      const nearest = along < span && (nearing || along > 0);
      nearing = along >= span;
      if (!nearest) continue;
      const into = Math.max(0, along);
      const nearX = x + into * alongX;
      const nearZ = z + into * alongZ;
      const far = planeHypot(toX - nearX, toZ - nearZ) > reachLdu;
      this.pastStart = far && arc + into === 0;
      if (far && !this.pastStart) continue;
      this.to[0] = arc + into;
      stroke.pointAt(arc + into + (move[MOVE_LDU] ?? 0), ahead);
      if (headsAlong(move, nearX - (ahead[0] ?? 0), nearZ - (ahead[1] ?? 0))) return true;
    }
    return false;
  }
}
