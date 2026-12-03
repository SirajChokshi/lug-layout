import type { Reason } from "@brr/domain";

export type TrackBlock =
  | Reason<"track.crosses-piece">
  | Reason<"track.crosses-run">
  | Reason<"track.runs-into-model">
  | Reason<"track.on-studless-top">
  | Reason<"track.locked-layer">
  | Reason<"track.train-on-piece">;

export type TrackReason = TrackBlock;
