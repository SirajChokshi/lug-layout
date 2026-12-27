import type { PlanPlacement } from "./plan-rules.ts";
import type { TrackOutline } from "./track-outline.ts";

export const RUN_ALONE = 0;
export const RUN_SELECTED = 1;

export interface MovingRun {
  readonly outlines: ReadonlyArray<TrackOutline>;
  readonly models: ReadonlyArray<PlanPlacement>;
}
