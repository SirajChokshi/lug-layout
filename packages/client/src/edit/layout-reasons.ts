import type { AuthoredPlacement, AuthoredTurn } from "@brr/import";
import { LABEL_MAX_LENGTH, LONG_TEXT_MAX_LENGTH, type LeftOutPieceV2 } from "@brr/schema/world";
import {
  IDENTIFICATION_ACCEPTED_DEVIATION_LDU,
  IDENTIFICATION_REPRESENTATION_GUARD_LDU,
  PLATE_LDU,
  STUD_LDU,
} from "@brr/math";

const AXES = 3;
const X = 0;
const Y = 1;
const Z = 2;
const IDENTITY_TURN: AuthoredTurn = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const DEGREES_PER_RADIAN = 180 / Math.PI;
const SHOWN_DECIMALS = 4;
const THE_FILE_AXES = "the file's axes";
const CLIPPED = "…";
const FILE_ORIGIN: readonly [number, number, number] = [0, 0, 0];
const BLANK_LAYOUT = "unnamed layout";
export const BLANK_LEFT_OUT_NAME = "unnamed piece";
const BLANK_REASON = "no reason given";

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

function betweenWholeLdu(ldu: number, axis: string, within: number): ReadonlyArray<string> {
  const off = offWholeLdu(ldu);
  return off > within ? [`${Number((off / STUD_LDU).toFixed(6))} studs ${axis}`] : [];
}

function atPlan(placedAt: AuthoredPlacement | null): string {
  if (placedAt === null) return "";
  const [x, , z] = placedAt.position;
  return `, ${shown(x / STUD_LDU)} studs across and ${shown(-z / STUD_LDU)} studs forward in the file`;
}

function atHeight(placedAt: AuthoredPlacement | null): string {
  return placedAt === null
    ? ""
    : `, ${shown(-placedAt.position[Y] / PLATE_LDU)} plates up in the file`;
}

export function seatApartReason(
  apartX: number,
  apartZ: number,
  placedAt: AuthoredPlacement | null,
  anchorLabel: string,
): string {
  const along = [
    ...betweenWholeLdu(apartX, "across", IDENTIFICATION_REPRESENTATION_GUARD_LDU),
    ...betweenWholeLdu(apartZ, "front to back", IDENTIFICATION_REPRESENTATION_GUARD_LDU),
  ];
  return `sits ${along.join(" and ")} off the placement grid from ${anchorLabel}${atPlan(placedAt)}`;
}

export function heightApartReason(
  apartLdu: number,
  placedAt: AuthoredPlacement | null,
  anchorLabel: string,
): string {
  const side = apartLdu < 0 ? "below" : "above";
  const ldu = Math.abs(apartLdu);
  return `sits ${shown(ldu / PLATE_LDU)} plates ${side} ${anchorLabel}, between whole plates${atHeight(placedAt)}`;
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
  const along = [
    ...betweenWholeLdu(x, "across", IDENTIFICATION_ACCEPTED_DEVIATION_LDU),
    ...betweenWholeLdu(z, "front to back", IDENTIFICATION_ACCEPTED_DEVIATION_LDU),
  ];
  if (along.length === 0) return null;
  return `sits ${along.join(" and ")} off the placement grid${atPlan(placedAt)}`;
}

export interface LeftOutAt {
  readonly x: number;
  readonly z: number;
}

export function authoredAt(
  placedAt: AuthoredPlacement | null,
  anchorShift: readonly [number, number, number],
): LeftOutAt {
  const authored = placedAt?.position.every(Number.isFinite) ? placedAt.position : FILE_ORIGIN;
  const [x, , z] = authored;
  return { x: anchorShift[X] + x + 0, z: anchorShift[Z] - z + 0 };
}

function clipped(text: string, maxLength: number): string {
  return text.length <= maxLength ? text : `${text.slice(0, maxLength - CLIPPED.length)}${CLIPPED}`;
}

function storable(text: string, maxLength: number, blank: string): string {
  return text.trim() === "" ? blank : clipped(text, maxLength);
}

export function leftOutRecord(
  layout: string,
  name: string,
  reason: string,
  { x, z }: LeftOutAt,
): LeftOutPieceV2 {
  return {
    layout: storable(layout, LABEL_MAX_LENGTH, BLANK_LAYOUT),
    name: storable(name, LABEL_MAX_LENGTH, BLANK_LEFT_OUT_NAME),
    reason: storable(reason, LONG_TEXT_MAX_LENGTH, BLANK_REASON),
    x,
    z,
  };
}
