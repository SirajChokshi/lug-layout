import { STUD_LDU, isRot90, rot90Cos, rot90Sin } from "@brr/math";
import type { TextNoteV2 } from "@brr/schema/world";

export const TEXT_LINE_HEIGHT_EM = 1.2;
export const TEXT_ADVANCE_EM = 0.6;

export interface TextAxes {
  alongX: number;
  alongZ: number;
  upX: number;
  upZ: number;
}

export function writeTextAxes(rot: number, out: TextAxes): TextAxes {
  if (!isRot90(rot)) throw new Error(`rotation ${rot} is not a quarter turn 0-3`);
  const cos = rot90Cos(rot);
  const sin = rot90Sin(rot);
  out.alongX = cos;
  out.alongZ = -sin + 0;
  out.upX = -sin + 0;
  out.upZ = -cos + 0;
  return out;
}

const axes: TextAxes = { alongX: 0, alongZ: 0, upX: 0, upZ: 0 };
const CORNER_SIGNS = [
  [-1, 1],
  [1, 1],
  [1, -1],
  [-1, -1],
] as const;
const half = { along: 0, across: 0 };

export function textHeightLdu(note: Pick<TextNoteV2, "heightStuds">): number {
  return note.heightStuds * STUD_LDU;
}

function halfExtents(note: TextNoteV2): typeof half {
  const { text } = note;
  let lines = 1;
  let longest = 0;
  let start = 0;
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", start)) {
    longest = Math.max(longest, at - start);
    lines++;
    start = at + 1;
  }
  longest = Math.max(longest, text.length - start);
  const height = textHeightLdu(note);
  half.along = (longest * TEXT_ADVANCE_EM * height) / 2;
  half.across = (lines * TEXT_LINE_HEIGHT_EM * height) / 2;
  return half;
}

export function textContains(note: TextNoteV2, x: number, z: number, margin: number): boolean {
  writeTextAxes(note.rot, axes);
  const dx = x - note.x;
  const dz = z - note.z;
  const along = dx * axes.alongX + dz * axes.alongZ;
  const across = dx * axes.upX + dz * axes.upZ;
  halfExtents(note);
  return Math.abs(along) <= half.along + margin && Math.abs(across) <= half.across + margin;
}

export function writeTextCorners(
  note: TextNoteV2,
  dx: number,
  dz: number,
  out: Float64Array,
): void {
  writeTextAxes(note.rot, axes);
  halfExtents(note);
  const x = note.x + dx;
  const z = note.z + dz;
  for (let i = 0; i < CORNER_SIGNS.length; i++) {
    const along = (CORNER_SIGNS[i]?.[0] ?? 0) * half.along;
    const across = (CORNER_SIGNS[i]?.[1] ?? 0) * half.across;
    out[i * 2] = x + along * axes.alongX + across * axes.upX;
    out[i * 2 + 1] = z + along * axes.alongZ + across * axes.upZ;
  }
}

export function textCorners(note: TextNoteV2): Float64Array {
  const corners = new Float64Array(8);
  writeTextCorners(note, 0, 0, corners);
  return corners;
}
