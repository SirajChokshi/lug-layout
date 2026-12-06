import type { AuthoredPlacement, AuthoredTurn } from "@brr/import";
import { IDENTIFICATION_ACCEPTED_DEVIATION_LDU, PLATE_LDU } from "@brr/math";

const AXES = 3;
const X = 0;
const Y = 1;
const Z = 2;
const IDENTITY_TURN: AuthoredTurn = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const DEGREES_PER_RADIAN = 180 / Math.PI;
const SHOWN_DECIMALS = 4;
const THE_FILE_AXES = "the file's axes";

export interface LayoutAnchorPlacement {
  readonly label: string;
  readonly placedAt: AuthoredPlacement | null;
}

function entry(turn: ReadonlyArray<number>, row: number, column: number): number {
  return turn[row * AXES + column] ?? 0;
}

function turnFrom(anchor: AuthoredTurn, turn: AuthoredTurn): ReadonlyArray<number> {
  return Array.from({ length: AXES * AXES }, (_, at) => {
    const row = Math.floor(at / AXES);
    const column = at % AXES;
    let sum = 0;
    for (let k = 0; k < AXES; k++) sum += entry(anchor, k, row) * entry(turn, k, column);
    return sum;
  });
}

function isUpright(turn: ReadonlyArray<number>): boolean {
  return (
    entry(turn, Y, Y) === 1 &&
    entry(turn, X, Y) === 0 &&
    entry(turn, Z, Y) === 0 &&
    entry(turn, Y, X) === 0 &&
    entry(turn, Y, Z) === 0
  );
}

function isSignedPermutation(turn: ReadonlyArray<number>): boolean {
  return turn.every((value) => value === 0 || value === 1 || value === -1);
}

function shown(value: number): number {
  return Number(value.toFixed(SHOWN_DECIMALS)) + 0;
}

function degrees(radians: number): number {
  return shown(radians * DEGREES_PER_RADIAN);
}

function offWholeLdu(ldu: number): number {
  return Math.abs(ldu - Math.round(ldu));
}

function betweenWholeLdu(ldu: number, axis: string): ReadonlyArray<string> {
  const off = offWholeLdu(ldu);
  return off > IDENTIFICATION_ACCEPTED_DEVIATION_LDU ? [`${shown(off)} LDU in ${axis}`] : [];
}

export function heightApartReason(
  apartLdu: number,
  placedAt: AuthoredPlacement | null,
  anchorLabel: string,
): string {
  const side = apartLdu < 0 ? "below" : "above";
  const ldu = Math.abs(apartLdu);
  const at = placedAt === null ? "" : `, at y = ${shown(placedAt.position[Y])}`;
  return `sits ${shown(ldu)} LDU (${shown(ldu / PLATE_LDU)} plates) ${side} ${anchorLabel}, between whole plates${at}`;
}

export function unseatedReason(
  placedAt: AuthoredPlacement | null,
  anchor: LayoutAnchorPlacement | null,
): string | null {
  if (placedAt === null) return null;
  const turn = turnFrom(anchor?.placedAt?.turn ?? IDENTITY_TURN, placedAt.turn);
  if (!isUpright(turn)) {
    const tipped = Math.acos(Math.min(1, Math.max(-1, entry(turn, Y, Y))));
    return `tipped ${degrees(tipped)}° from upright`;
  }
  if (!isSignedPermutation(turn)) {
    const yaw = Math.atan2(entry(turn, X, Z), entry(turn, X, X));
    return `not turned a quarter turn from ${anchor?.label ?? THE_FILE_AXES}, at ${degrees(yaw)}°`;
  }
  const [x, , z] = placedAt.position;
  const along = [...betweenWholeLdu(x, "x"), ...betweenWholeLdu(z, "z")];
  if (along.length === 0) return null;
  return `sits ${along.join(" and ")} between whole LDU, at x = ${shown(x)}, z = ${shown(z)}`;
}
