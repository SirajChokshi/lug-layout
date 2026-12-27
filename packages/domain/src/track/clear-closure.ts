import type { Pose16 } from "@brr/math";
import type { ClearsModel, KernelClosureBegin, KernelSeamOffset } from "../layout-kernel.ts";
import type { ResumableClearClosure, ResumableJob } from "./closure.ts";
import type { KitOutlines, MoveFrame } from "./kit-outlines.ts";
import type { ObstacleSkips, TrackClearance } from "./track-clearance.ts";
import { closuresWithinTurns, type TrackRun } from "./track-solver.ts";

export interface SupportSite {
  readonly studlessTops: TrackClearance;
  readonly offset?: KernelSeamOffset | undefined;
  supported(frame: MoveFrame, pose: Pose16): boolean;
  clears?: ClearsModel<MoveFrame, ObstacleSkips> | null;
}

export interface ClosureSite {
  readonly clearance: TrackClearance;
  readonly support: SupportSite;
  readonly outlines: KitOutlines;
  readonly startOwner: number;
  readonly goalOwner: number;
}

export type ClearClosureResult =
  | { readonly kind: "exact"; readonly run: TrackRun }
  | { readonly kind: "blocked"; readonly blocker: number }
  | { readonly kind: "limit" };

export interface AlgebraicClosure extends Pick<KernelClosureBegin, "fewestPieces" | "arcLeftLdu"> {
  readonly run: TrackRun | null;
  readonly withinTurns: ReadonlyArray<TrackRun>;
}

export function settled<Result>(job: ResumableJob<Result>): Result {
  try {
    for (;;) {
      const result = job.advance(Number.MAX_SAFE_INTEGER);
      if (result !== null) return result;
    }
  } finally {
    job.drop();
  }
}

export function shortClearClosure(
  start: Pose16,
  goal: Pose16,
  site: ClosureSite,
  maxPieces: number,
  clear: ResumableClearClosure,
): TrackRun | null {
  const result = settled(
    clear.begin(site.outlines.kit, start, goal, site, {
      run: null,
      fewestPieces: Number.POSITIVE_INFINITY,
      withinTurns: closuresWithinTurns(site.outlines.kit, start, goal, maxPieces),
    }),
  );
  return result.kind === "exact" ? result.run : null;
}
