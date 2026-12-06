import {
  HALF_TURN_16,
  POSE16_IDENTITY,
  conjugateZeta16,
  normalizeHeading16,
  posesJoin16,
  rotateZeta16,
  subtractZeta16,
  zeta16ImaginarySign,
  zeta16ToStuds,
  type Pose16,
  type Zeta16,
} from "@brr/math";
import { connectorPose, type PlacedPiece, type TrackPieceDef } from "./track-pose.ts";

export interface ArrangedPiece {
  readonly piece: number;
  readonly placement: Pose16;
}

export interface TrackArrangement {
  readonly pieces: ReadonlyArray<ArrangedPiece>;
  readonly ends: ReadonlyArray<Pose16>;
}

export interface ArrangementSpan {
  readonly firstLine: number;
  readonly whole: number;
  readonly lines: number;
}

export function pieceArrangement(
  piece: number,
  connectors: ReadonlyArray<Pose16>,
): TrackArrangement {
  return { pieces: [{ piece, placement: POSE16_IDENTITY }], ends: connectors };
}

export function arranged(
  placed: ReadonlyArray<PlacedPiece>,
  indexOf: (piece: TrackPieceDef) => number,
): TrackArrangement {
  const ends = placed.flatMap((piece) =>
    piece.piece.connectors.map((_, connector) => connectorPose(piece, connector)),
  );
  return {
    pieces: placed.map(({ piece, placement }) => ({ piece: indexOf(piece), placement })),
    ends: ends.filter((end) => !ends.some((other) => posesJoin16(end, other))),
  };
}

export function arrangementSpan({ ends }: TrackArrangement): ArrangementSpan | null {
  const [first] = ends;
  if (!first) return null;
  const parallel = ends.every(
    (end) => normalizeHeading16(end.heading - first.heading) % HALF_TURN_16 === 0,
  );
  if (!parallel) return null;
  const offsets = ends.map((end) =>
    rotateZeta16(subtractZeta16(end.position, first.position), -first.heading),
  );
  const along = offsets.map((offset) => zeta16ToStuds(offset).x);
  const onFirst = offsets.flatMap((offset) =>
    zeta16ImaginarySign(offset) === 0 ? [zeta16ToStuds(offset).x] : [],
  );
  const lines = new Set(offsets.map((offset) => acrossKey(offset))).size;
  return { firstLine: extent(onFirst), whole: extent(along), lines };
}

function acrossKey(offset: Zeta16): string {
  return subtractZeta16(offset, conjugateZeta16(offset)).join(",");
}

function extent(values: ReadonlyArray<number>): number {
  return values.length === 0 ? 0 : Math.max(...values) - Math.min(...values);
}
