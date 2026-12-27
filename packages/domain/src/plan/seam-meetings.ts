import { RECT_FLOATS } from "./plan-shape.ts";
import {
  ALONG_X,
  ALONG_Z,
  EDGE_AXIS,
  EDGE_FROM,
  EDGE_LINE,
  EDGE_TO,
  SEAM_FLOATS,
} from "./plan-table-edges.ts";

export const MEETING_FLOATS = 5;
export const MEETING_AXIS = 0;
export const MEETING_LINE = 1;
export const MEETING_FROM = 2;
export const MEETING_TO = 3;
export const MEETING_JOINED = 4;
export const NO_MEETINGS: Float64Array = new Float64Array(0);
export const SEAMS_JOINED = 0;
export const SEAMS_BUTTED = 1;
export const SEAM_TALLY_INTS = 2;

export interface SeamTally {
  readonly joined: number;
  readonly butted: number;
}

const PIECE_FLOATS = 4;

function sideBit(axis: number, towards: number): number {
  return 1 << ((axis === ALONG_X ? 0 : 2) + (towards < 0 ? 0 : 1));
}

export function besideOn(sides: number, axis: number, towards: number): boolean {
  return (sides & sideBit(axis, towards)) !== 0;
}

function sortedPieces(pieces: number[]): number[] {
  const count = pieces.length / PIECE_FLOATS;
  const order = Array.from({ length: count }, (_, k) => k * PIECE_FLOATS).toSorted(
    (a, b) =>
      (pieces[a] ?? 0) - (pieces[b] ?? 0) ||
      (pieces[a + 1] ?? 0) - (pieces[b + 1] ?? 0) ||
      (pieces[a + 2] ?? 0) - (pieces[b + 2] ?? 0),
  );
  return order.flatMap((at) => pieces.slice(at, at + PIECE_FLOATS));
}

export function meetingStretches(
  low: Float64Array,
  lowX: number,
  lowZ: number,
  high: Float64Array,
  highX: number,
  highZ: number,
  out: number[],
): number {
  const pieces: number[] = [];
  let sides = 0;
  for (let a = 0; a < low.length; a += RECT_FLOATS) {
    const aMinX = (low[a] ?? Number.NaN) + lowX;
    const aMinZ = (low[a + 1] ?? Number.NaN) + lowZ;
    const aMaxX = (low[a + 2] ?? Number.NaN) + lowX;
    const aMaxZ = (low[a + 3] ?? Number.NaN) + lowZ;
    for (let b = 0; b < high.length; b += RECT_FLOATS) {
      const bMinX = (high[b] ?? Number.NaN) + highX;
      const bMinZ = (high[b + 1] ?? Number.NaN) + highZ;
      const bMaxX = (high[b + 2] ?? Number.NaN) + highX;
      const bMaxZ = (high[b + 3] ?? Number.NaN) + highZ;
      if (aMaxZ === bMinZ || aMinZ === bMaxZ) {
        const from = Math.max(aMinX, bMinX);
        const to = Math.min(aMaxX, bMaxX);
        if (from < to) sides |= sideBit(ALONG_X, aMaxZ === bMinZ ? 1 : -1);
        if (from < to && aMaxZ === bMinZ) pieces.push(ALONG_X, aMaxZ, from, to);
      }
      if (aMaxX === bMinX || aMinX === bMaxX) {
        const from = Math.max(aMinZ, bMinZ);
        const to = Math.min(aMaxZ, bMaxZ);
        if (from < to) sides |= sideBit(ALONG_Z, aMaxX === bMinX ? 1 : -1);
        if (from < to && aMaxX === bMinX) pieces.push(ALONG_Z, aMaxX, from, to);
      }
    }
  }
  if (pieces.length === 0) return sides;
  const sorted = sortedPieces(pieces);
  for (let p = 0; p < sorted.length; p += PIECE_FLOATS) {
    const axis = sorted[p] ?? ALONG_X;
    const line = sorted[p + 1] ?? Number.NaN;
    const from = sorted[p + 2] ?? Number.NaN;
    let to = sorted[p + 3] ?? Number.NaN;
    while (
      p + PIECE_FLOATS < sorted.length &&
      sorted[p + PIECE_FLOATS] === axis &&
      sorted[p + PIECE_FLOATS + 1] === line &&
      (sorted[p + PIECE_FLOATS + 2] ?? Number.NaN) <= to
    ) {
      p += PIECE_FLOATS;
      to = Math.max(to, sorted[p + 3] ?? Number.NaN);
    }
    out.push(axis, line, from, to, 0);
  }
  return sides;
}

export function tallySeamMeetings(
  seams: Float64Array,
  meetings: Float64Array,
  sign: number,
  out: Int32Array,
): void {
  for (let m = 0; m < meetings.length; m += MEETING_FLOATS) {
    const axis = meetings[m + MEETING_AXIS] ?? Number.NaN;
    const line = meetings[m + MEETING_LINE] ?? Number.NaN;
    const from = meetings[m + MEETING_FROM] ?? Number.NaN;
    const to = meetings[m + MEETING_TO] ?? Number.NaN;
    const kind = meetings[m + MEETING_JOINED] === 1 ? SEAMS_JOINED : SEAMS_BUTTED;
    for (let seam = 0; seam < seams.length; seam += SEAM_FLOATS) {
      if (seams[seam + EDGE_AXIS] !== axis || seams[seam + EDGE_LINE] !== line) continue;
      const lo = Math.max(from, seams[seam + EDGE_FROM] ?? Number.NaN);
      const hi = Math.min(to, seams[seam + EDGE_TO] ?? Number.NaN);
      if (lo < hi) out[kind] = (out[kind] ?? 0) + sign;
    }
  }
}

export function sameMeetings(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false;
  return true;
}
