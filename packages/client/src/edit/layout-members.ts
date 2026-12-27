import type { LayoutFrameMember, LayoutFramePiece, LayoutFrames } from "@brr/import";
import type { OffGrid } from "@brr/domain";
import { isRot90, rot90Cos, rot90Sin } from "@brr/math";
import type { Placeable } from "./placeable.ts";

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

export function keptPhase(member: LayoutFrameMember): OffGrid | undefined {
  switch (member.kind) {
    case "plain":
    case "frame": {
      const [x, z] = member.offGrid;
      return x === 0 && z === 0 ? undefined : [x, z];
    }
    case "out":
      return undefined;
    default: {
      const unhandled: never = member;
      throw new Error(`unhandled layout member ${String(unhandled)}`);
    }
  }
}

export function contentAt(
  phase: OffGrid,
  x: number,
  z: number,
  rot: number,
): readonly [number, number] {
  const turn = isRot90(rot) ? rot : 0;
  const cos = rot90Cos(turn);
  const sin = rot90Sin(turn);
  return [x + cos * phase[0] - sin * phase[1], z + sin * phase[0] + cos * phase[1]];
}
