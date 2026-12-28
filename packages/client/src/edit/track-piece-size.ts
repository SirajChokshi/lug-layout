import { SIXTEENTHS_OF_A_TURN } from "@brr/schema/outcome";
import { NO_SIZE, type ItemSize } from "./size-labels.ts";
import type { KitPart } from "./track-drawing.ts";

export const DEGREES_PER_SIXTEENTH = 360 / SIXTEENTHS_OF_A_TURN;

export function trackPieceSize({ piece }: KitPart): ItemSize {
  const { straightStuds, turnSteps, radiusStuds } = piece.size;
  switch (piece.kind) {
    case "straight":
    case "crossing":
      return straightStuds === null ? NO_SIZE : { kind: "straight", lengthStuds: straightStuds };
    case "curve":
      return radiusStuds === null || turnSteps === null
        ? NO_SIZE
        : { kind: "curve", radiusStuds, degrees: turnSteps * DEGREES_PER_SIXTEENTH };
    case "switch":
      return { kind: "switch", lengthStuds: straightStuds, radiusStuds };
    default: {
      const unhandled: never = piece.kind;
      throw new Error(`unhandled track piece kind ${String(unhandled)}`);
    }
  }
}
