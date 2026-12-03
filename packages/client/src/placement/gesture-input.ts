import type { LatticePose } from "@brr/domain";
import {
  HELD_FIRST_TURN,
  HELD_TURN_ONLY,
  PRECISE_RADIUS,
  RESTS_ON_TABLE_Y_PLATES,
  cellsWithin,
  platesWithin,
  type CursorPick,
} from "../edit/cursor-pick.ts";

export interface PointerInput {
  readonly kind: "pointer";
  readonly aim: CursorPick;
}

export interface DragInput {
  readonly kind: "drag";
  readonly from: LatticePose;
  readonly dx: number;
  readonly dz: number;
  readonly dyPlates: number;
  readonly reachLdu: number;
  readonly heightFixed: boolean;
}

export type GestureInput = PointerInput | DragInput;

export function searchWindow(input: GestureInput, out: CursorPick): void {
  switch (input.kind) {
    case "pointer":
      out.copy(input.aim);
      return;
    case "drag": {
      const { from, dx, dz, dyPlates, reachLdu, heightFixed } = input;
      out.x = from.x + dx;
      out.z = from.z + dz;
      out.yPlates = Math.max(RESTS_ON_TABLE_Y_PLATES, from.yPlates + dyPlates);
      out.rot = from.rot;
      out.radiusLdu = reachLdu;
      out.cells = cellsWithin(reachLdu);
      out.plates = heightFixed ? PRECISE_RADIUS : platesWithin(reachLdu);
      out.turns = HELD_TURN_ONLY;
      out.firstTurn = HELD_FIRST_TURN;
      return;
    }
    default: {
      const unhandled: never = input;
      throw new Error(`unhandled gesture input ${String(unhandled)}`);
    }
  }
}
