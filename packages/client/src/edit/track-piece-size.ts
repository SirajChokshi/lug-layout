import { pieceStraightStuds, pieceTurnSteps } from "@brr/domain";
import { STUD_LDU, ZETA16_ORDER } from "@brr/math";
import { NO_SIZE, type ItemSize } from "./size-labels.ts";
import type { KitPart } from "./track-drawing.ts";

const DEGREES_PER_STEP = 360 / ZETA16_ORDER;

function branchRadiusStuds({ piece }: KitPart): number | null {
  const arc = piece.routes
    .flatMap((route) => route.segments)
    .find((segment) => segment.kind === "arc");
  return arc?.kind === "arc" ? Math.round(arc.radiusLdu / STUD_LDU) : null;
}

function routeStraightStuds({ piece, def }: KitPart): number | null {
  for (const route of piece.routes) {
    if (!route.segments.every((segment) => segment.kind === "straight")) continue;
    const studs = pieceStraightStuds(def, route.from, route.to);
    if (studs !== undefined) return Number(studs);
  }
  return null;
}

export function trackPieceSize(kit: KitPart): ItemSize {
  switch (kit.piece.kind) {
    case "straight":
    case "crossing": {
      const lengthStuds = routeStraightStuds(kit);
      return lengthStuds === null ? NO_SIZE : { kind: "straight", lengthStuds };
    }
    case "curve": {
      const radiusStuds = branchRadiusStuds(kit);
      const steps = pieceTurnSteps(kit.def);
      return radiusStuds === null || steps === undefined
        ? NO_SIZE
        : { kind: "curve", radiusStuds, degrees: steps * DEGREES_PER_STEP };
    }
    case "switch":
      return {
        kind: "switch",
        lengthStuds: routeStraightStuds(kit),
        radiusStuds: branchRadiusStuds(kit),
      };
    default: {
      const unhandled: never = kit.piece.kind;
      throw new Error(`unhandled track piece kind ${String(unhandled)}`);
    }
  }
}
