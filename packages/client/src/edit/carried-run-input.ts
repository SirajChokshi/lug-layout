import { carriedRuns, type CarriedRuns } from "@brr/domain";
import { STUD_LDU, type Pose16 } from "@brr/math";
import type { HeldTrackPiece, TrackRun } from "../connect/model-track-ends.ts";
export { attachRunJudge } from "./run-frame-judge.ts";

export interface RunPieceSource {
  readonly vertices: Float64Array;
  readonly edges: Int32Array;
  readonly ends: ReadonlyArray<Pose16>;
}

export type RunPieceSourceOf = (catalogIndex: number) => RunPieceSource | null;

function pushPose(out: number[], pose: Pose16): void {
  for (const coefficient of pose.position) out.push(Number(coefficient));
  out.push(pose.heading);
}

function pushPiece(out: number[], piece: HeldTrackPiece, source: RunPieceSource): void {
  pushPose(out, piece.placement);
  out.push(source.vertices.length / 2);
  for (const value of source.vertices) out.push(value);
  out.push(source.edges.length / 3);
  for (const value of source.edges) out.push(value);
  out.push(source.ends.length);
  for (const end of source.ends) pushPose(out, end);
}

export function carriedRunInput(
  frame: Pose16,
  runs: ReadonlyArray<TrackRun>,
  sourceOf: RunPieceSourceOf,
): CarriedRuns | null {
  const encoded: number[] = [0];
  let count = 0;
  for (const run of runs) {
    const { lowX, lowZ, highX, highZ } = run.originStuds;
    const start = encoded.length;
    encoded.push(lowX * STUD_LDU, lowZ * STUD_LDU, highX * STUD_LDU, highZ * STUD_LDU, 0);
    let kept = 0;
    for (const piece of run.pieces) {
      const source = sourceOf(piece.catalogIndex);
      if (source === null) continue;
      pushPiece(encoded, piece, source);
      kept++;
    }
    if (kept === 0) {
      encoded.length = start;
      continue;
    }
    encoded[start + 4] = kept;
    count++;
  }
  if (count === 0) return null;
  encoded[0] = count;
  const frameWords: number[] = [];
  pushPose(frameWords, frame);
  return carriedRuns({
    frame: Float64Array.from(frameWords),
    runs: Float64Array.from(encoded),
  });
}
