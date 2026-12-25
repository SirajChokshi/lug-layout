import { conjugateZeta16, pose16, zeta16, type Pose16 } from "@brr/math";
import measured from "../../../../docs/verified-facts/geometry.json" with { type: "json" };
import { drawingKit, type DrawingKit } from "./drawing-kit.ts";
import type { TrackPieceDef } from "./track-pose.ts";

export function certifiedEnds(part: string): ReadonlyArray<Pose16> {
  const track = measured.trackEnds.find((entry) => entry.part === part);
  if (!track) throw new Error(`${part} is not in geometry.json`);
  return track.relative.map((end) => {
    if (!end.fieldCertified || !end.coefficients) throw new Error(`${part} end is not certified`);
    return pose16(conjugateZeta16(zeta16(end.coefficients.map(BigInt))), -end.headingSteps);
  });
}

export function nineVolt(): {
  readonly kit: DrawingKit;
  readonly pieces: ReadonlyArray<TrackPieceDef>;
} {
  const pieces = ["74746", "74747"].map((part) => ({
    id: `ldraw:${part}`,
    connectors: certifiedEnds(part),
  }));
  const result = drawingKit(pieces);
  if (result.kind !== "kit") throw new Error(result.reason);
  return { kit: result.kit, pieces };
}
