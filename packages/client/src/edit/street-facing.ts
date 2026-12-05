import type { StreetSide } from "@brr/domain";
import { isRot90, rot90Cos, rot90Sin } from "@brr/math";
import type { IEditorCamera } from "../camera/editor-camera.ts";

export type ScreenSide = "near" | "far" | "left" | "right";

export interface StreetFacing {
  readonly sides: ReadonlyArray<ScreenSide>;
  readonly plan: boolean;
}

export type FacingCamera = Pick<IEditorCamera, "groundDirectionInto" | "snapshot">;

const DOWN_AT = 0;
const RIGHT_AT = 2;
const GROUND_FLOATS = 4;
const NO_STREETS: ReadonlyArray<StreetSide> = [];
const NO_ROT = -1;

function screenSideOf(
  outwardX: number,
  outwardZ: number,
  rot: number,
  ground: Float64Array,
): ScreenSide {
  if (!isRot90(rot)) throw new Error(`rotation ${rot} is not a quarter turn 0-3`);
  const cos = rot90Cos(rot);
  const sin = rot90Sin(rot);
  const worldX = cos * outwardX + sin * outwardZ;
  const worldZ = -sin * outwardX + cos * outwardZ;
  const down = worldX * (ground[DOWN_AT] ?? 0) + worldZ * (ground[DOWN_AT + 1] ?? 0);
  const right = worldX * (ground[RIGHT_AT] ?? 0) + worldZ * (ground[RIGHT_AT + 1] ?? 0);
  if (Math.abs(down) >= Math.abs(right)) return down > 0 ? "near" : "far";
  return right > 0 ? "right" : "left";
}

export class HeldStreetFacing {
  private readonly ground = new Float64Array(GROUND_FLOATS);
  private readonly shownGround = new Float64Array(GROUND_FLOATS);
  private shownStreets: ReadonlyArray<StreetSide> = NO_STREETS;
  private shownRot = NO_ROT;
  private shownPlan = false;
  private shown: StreetFacing | null = null;

  of(streets: ReadonlyArray<StreetSide>, rot: number, camera: FacingCamera): StreetFacing | null {
    if (streets.length === 0) return null;
    camera.groundDirectionInto(0, 1, this.ground, DOWN_AT);
    camera.groundDirectionInto(1, 0, this.ground, RIGHT_AT);
    const plan = camera.snapshot().mode === "plan";
    if (
      streets === this.shownStreets &&
      rot === this.shownRot &&
      plan === this.shownPlan &&
      this.groundShown()
    ) {
      return this.shown;
    }
    this.shownStreets = streets;
    this.shownRot = rot;
    this.shownPlan = plan;
    this.shownGround.set(this.ground);
    if (!this.showsSides(streets, rot, plan))
      this.shown = { sides: this.sides(streets, rot), plan };
    return this.shown;
  }

  private groundShown(): boolean {
    for (let k = 0; k < GROUND_FLOATS; k++) {
      if (this.ground[k] !== this.shownGround[k]) return false;
    }
    return true;
  }

  private showsSides(streets: ReadonlyArray<StreetSide>, rot: number, plan: boolean): boolean {
    const shown = this.shown;
    if (shown === null || shown.plan !== plan || shown.sides.length !== streets.length) {
      return false;
    }
    for (let k = 0; k < streets.length; k++) {
      const street = streets[k];
      if (!street) return false;
      const side = screenSideOf(street.outwardX, street.outwardZ, rot, this.ground);
      if (shown.sides[k] !== side) return false;
    }
    return true;
  }

  private sides(streets: ReadonlyArray<StreetSide>, rot: number): ReadonlyArray<ScreenSide> {
    const sides: ScreenSide[] = [];
    for (let k = 0; k < streets.length; k++) {
      const street = streets[k];
      if (street) sides.push(screenSideOf(street.outwardX, street.outwardZ, rot, this.ground));
    }
    return sides;
  }
}
