import type { Reason } from "@brr/schema/outcome";
import type { LayerReasonCode, REASON } from "../outcomes/outcome-codes.ts";

export const TRACK_REASON = {
  crossesPiece: "brick-track:crosses-piece",
  crossesRun: "brick-track:crosses-run",
  runsInto: "brick-track:runs-into",
  noSecondLine: "brick-track:no-second-line",
  outerLoopWontClose: "brick-track:outer-loop-wont-close",
  outerLoopNoSpacing: "brick-track:outer-loop-no-spacing",
  outerLoopUnevenSide: "brick-track:outer-loop-uneven-side",
  outerLoopOffLattice: "brick-track:outer-loop-off-lattice",
  onStudlessTop: "brick-track:on-studless-top",
  trainOnPiece: "brick-track:train-on-piece",
  endHigher: "brick-track:end-higher",
  endLower: "brick-track:end-lower",
  endTurned: "brick-track:end-turned",
  endShort: "brick-track:end-short",
  endPast: "brick-track:end-past",
  endLeft: "brick-track:end-left",
  endRight: "brick-track:end-right",
  endSkewed: "brick-track:end-skewed",
  endQuarter: "brick-track:end-quarter",
  fitRight: "brick-track:fit-right",
  fitLeft: "brick-track:fit-left",
  fitNearer: "brick-track:fit-nearer",
  fitFurther: "brick-track:fit-further",
  strokeAhead: "brick-track:stroke-ahead",
  strokeBehind: "brick-track:stroke-behind",
  strokeLeft: "brick-track:stroke-left",
  strokeRight: "brick-track:stroke-right",
  strokeApart: "brick-track:stroke-apart",
  strokeHigher: "brick-track:stroke-higher",
  strokeLower: "brick-track:stroke-lower",
  strokeTurned: "brick-track:stroke-turned",
  strokeQuarter: "brick-track:stroke-quarter",
  strokeReach: "brick-track:stroke-reach",
  strokeStart: "brick-track:stroke-start",
  moduleAhead: "brick-track:module-ahead",
  moduleBehind: "brick-track:module-behind",
  moduleLeft: "brick-track:module-left",
  moduleRight: "brick-track:module-right",
  moduleHigher: "brick-track:module-higher",
  moduleLower: "brick-track:module-lower",
  moduleTurned: "brick-track:module-turned",
  moduleUnreachable: "brick-track:module-unreachable",
} as const;

export type TrackReasonCode = (typeof TRACK_REASON)[keyof typeof TRACK_REASON];

export const TRACK_REMEDY = {
  moveTrainOff: "brick-track:move-train-off",
} as const;

export type TrackBlock = Reason & {
  readonly code: TrackReasonCode | typeof REASON.trackLocked | LayerReasonCode;
};
