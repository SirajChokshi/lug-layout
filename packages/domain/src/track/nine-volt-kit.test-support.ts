import { conjugateZeta16, pose16, zeta16, type Pose16 } from "@brr/math";
import { TrackCatalog, type TrackPiece } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import measured from "../../../../docs/verified-facts/geometry.json" with { type: "json" };
import catalogJson from "../../../../docs/verified-facts/track-catalog.json" with { type: "json" };
import { drawingKit, type DrawingKit } from "./drawing-kit.ts";
import type { TrackPieceSpec } from "./track-layout.ts";
import type { TrackPieceDef } from "./track-pose.ts";

const NINE_VOLT_SYSTEMS: ReadonlySet<string> = new Set(["ldraw:74746", "ldraw:32087"]);

export const pieces = decodedOrThrow(
  decode(TrackCatalog, catalogJson),
  "track-catalog.json",
).pieces.filter((piece) => NINE_VOLT_SYSTEMS.has(piece.system) && piece.status === "certified");

export const defs: ReadonlyArray<TrackPieceDef> = pieces.map((piece) => ({
  id: piece.id,
  connectors: piece.connectors.map((connector) => connector.pose),
}));

export const specs: ReadonlyArray<TrackPieceSpec> = pieces.map((piece, index) => ({
  connectors: defs[index]?.connectors ?? [],
  routes: piece.routes.map(({ from, to }) => ({ from, to })),
}));

export function indexOfKind(kind: TrackPiece["kind"]): number {
  const index = pieces.findIndex((piece) => piece.kind === kind);
  if (index < 0) throw new Error(`the certified 9V catalog has no ${kind}`);
  return index;
}

export function onLattice(xStuds: bigint, zStuds: bigint): Pose16 {
  return pose16(zeta16([xStuds, 0n, 0n, 0n, zStuds, 0n, 0n, 0n]), 0);
}

export function switchEnds() {
  const routes = specs[indexOfKind("switch")]?.routes ?? [];
  const points = routes.find(
    (route) => routes.filter((other) => other.from === route.from).length > 1,
  )?.from;
  const [straightExit, divergingExit] = routes.map((route) => route.to);
  if (points === undefined || straightExit === undefined || divergingExit === undefined) {
    throw new Error("the switch has no end with two routes");
  }
  return { points, straightExit, divergingExit };
}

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
  const measuredPieces = ["74746", "74747"].map((part) => ({
    id: `ldraw:${part}`,
    connectors: certifiedEnds(part),
  }));
  const result = drawingKit(measuredPieces);
  if (result.kind !== "kit") throw new Error(result.reason);
  return { kit: result.kit, pieces: measuredPieces };
}
