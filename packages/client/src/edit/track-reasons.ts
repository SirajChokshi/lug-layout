import type { Reason } from "@brr/schema/outcome";
import type { REASON } from "../outcomes/outcome-codes.ts";

export const TRACK_REASON = {
  crossesPiece: "brick-track:crosses-piece",
  crossesRun: "brick-track:crosses-run",
  runsInto: "brick-track:runs-into",
  onStudlessTop: "brick-track:on-studless-top",
  trainOnPiece: "brick-track:train-on-piece",
} as const;

export type TrackReasonCode = (typeof TRACK_REASON)[keyof typeof TRACK_REASON];

export type TrackBlock = Reason & {
  readonly code: TrackReasonCode | typeof REASON.trackLocked;
};
