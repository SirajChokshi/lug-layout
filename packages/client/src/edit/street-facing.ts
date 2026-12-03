import type { StreetSide } from "@brr/domain";
import { isRot90, rot90Cos, rot90Sin } from "@brr/math";
import type { GroundDirection } from "../camera/editor-camera.ts";

export type ScreenSide = "near" | "far" | "left" | "right";

export interface StreetFacing {
  readonly sides: ReadonlyArray<ScreenSide>;
  readonly plan: boolean;
}

export interface ScreenGround {
  readonly down: GroundDirection;
  readonly right: GroundDirection;
  readonly plan: boolean;
}

export function screenSideOf(
  outwardX: number,
  outwardZ: number,
  rot: number,
  ground: ScreenGround,
): ScreenSide {
  if (!isRot90(rot)) throw new Error(`rotation ${rot} is not a quarter turn 0-3`);
  const cos = rot90Cos(rot);
  const sin = rot90Sin(rot);
  const worldX = cos * outwardX + sin * outwardZ;
  const worldZ = -sin * outwardX + cos * outwardZ;
  const down = worldX * ground.down.x + worldZ * ground.down.z;
  const right = worldX * ground.right.x + worldZ * ground.right.z;
  if (Math.abs(down) >= Math.abs(right)) return down > 0 ? "near" : "far";
  return right > 0 ? "right" : "left";
}

export function streetFacing(
  streets: ReadonlyArray<StreetSide>,
  rot: number,
  ground: ScreenGround,
): StreetFacing | null {
  if (streets.length === 0) return null;
  const sides = streets.map((street) =>
    screenSideOf(street.outwardX, street.outwardZ, rot, ground),
  );
  return { sides, plan: ground.plan };
}

export function sameFacing(a: StreetFacing | null, b: StreetFacing | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.plan !== b.plan || a.sides.length !== b.sides.length) return false;
  return a.sides.every((side, k) => side === b.sides[k]);
}
