import type { LayoutFrameMember, LayoutFramePiece, LayoutFrames } from "@brr/import";
import { STUD_LDU } from "@brr/math";
import type { Placeable } from "./placeable.ts";

const SHOWN_DECIMALS = 4;
const FILE_META = /^[ \t]*0[ \t]+FILE(?:[ \t]|$)/iu;
const DRAWN_LINE = /^[ \t]*[1-4](?:[ \t]|$)/u;
const ORIGIN_META = /^[ \t]*0[ \t]+!BRR[ \t]+FRAME[ \t]+ORIGIN[ \t]*$/iu;

export function framedByOrigin(text: string): boolean {
  const lines = text.split(/\r?\n/u);
  const first = lines.findIndex((line) => FILE_META.test(line));
  const start =
    first >= 0 && !lines.slice(0, first).some((line) => DRAWN_LINE.test(line)) ? first + 1 : 0;
  const rest = lines.slice(start);
  const end = rest.findIndex((line) => FILE_META.test(line));
  return (end < 0 ? rest : rest.slice(0, end)).some((line) => ORIGIN_META.test(line));
}

export function frameOf({
  frameShift,
  seatOffset,
  parts,
}: Placeable): NonNullable<LayoutFramePiece["plain"]> {
  return {
    parts: parts.count,
    shift: [
      frameShift[0] + seatOffset[0],
      frameShift[1] + seatOffset[1],
      frameShift[2] + seatOffset[2],
    ],
  };
}

export function wrappersWanted({ members }: LayoutFrames): ReadonlyArray<number> {
  return members.flatMap((member, index) =>
    member.kind === "frame" && member.pose === null ? [index] : [],
  );
}

const MATRIX_FLOATS = 12;

function alongGrid(ldu: number): number {
  const phase = ((ldu % STUD_LDU) + STUD_LDU) % STUD_LDU;
  return shown(Math.min(phase, STUD_LDU - phase));
}

export function openedOffGrid(
  placeable: Placeable,
  x: number,
  z: number,
  rot: number,
): readonly [number, number] {
  const { count, matrices } = placeable.partTransforms;
  const phases: Array<[number, number, number]> = [];
  for (let at = 0; at < count; at++) {
    const localX = matrices[at * MATRIX_FLOATS + 3] ?? 0;
    const localZ = matrices[at * MATRIX_FLOATS + 11] ?? 0;
    const turnedX = rot === 0 ? localX : rot === 1 ? localZ : rot === 2 ? -localX : -localZ;
    const turnedZ = rot === 0 ? localZ : rot === 1 ? -localX : rot === 2 ? -localZ : localX;
    const offX = alongGrid(x + turnedX);
    const offZ = alongGrid(z + turnedZ);
    const known = phases.find(([px, pz]) => px === offX && pz === offZ);
    if (known) known[2]++;
    else phases.push([offX, offZ, 1]);
  }
  let most: [number, number, number] = [0, 0, 0];
  for (const phase of phases) if (phase[2] > most[2]) most = phase;
  return [most[0], most[1]];
}

function shown(value: number): number {
  return Number(value.toFixed(SHOWN_DECIMALS)) + 0;
}

export function offGridText(label: string, member: LayoutFrameMember): string | null {
  switch (member.kind) {
    case "plain":
    case "frame": {
      const [x, z] = member.offGrid;
      const along = [
        ...(x === 0 ? [] : [`${shown(x)} LDU in x`]),
        ...(z === 0 ? [] : [`${shown(z)} LDU in z`]),
      ];
      return along.length === 0 ? null : `${label} by ${along.join(" and ")}`;
    }
    case "out":
      return null;
    default: {
      const unhandled: never = member;
      throw new Error(`unhandled layout member ${String(unhandled)}`);
    }
  }
}
