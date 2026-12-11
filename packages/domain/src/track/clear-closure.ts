import type { Pose16 } from "@brr/math";
import type { ResumableClearClosure } from "./closure.ts";
import type { KitOutlines, MoveFrame } from "./kit-outlines.ts";
import type { TrackClearance } from "./track-clearance.ts";
import { closuresWithinTurns, type TrackRun } from "./track-solver.ts";

export interface SupportSite {
  readonly studlessTops: TrackClearance;
  supported(frame: MoveFrame, pose: Pose16): boolean;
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

export interface AlgebraicClosure {
  readonly run: TrackRun | null;
  readonly fewestPieces: number;
  readonly withinTurns: ReadonlyArray<TrackRun>;
}

const SETTLING_WORK = Number.MAX_SAFE_INTEGER;
const ONLY_THE_CANDIDATES = Number.POSITIVE_INFINITY;

export function settled<Result>(job: {
  advance(work: number): Result | null;
  drop(): void;
}): Result {
  try {
    for (;;) {
      const result = job.advance(SETTLING_WORK);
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
  const { kit } = site.outlines;
  const result = settled(
    clear.begin(kit, start, goal, site, {
      run: null,
      fewestPieces: ONLY_THE_CANDIDATES,
      withinTurns: closuresWithinTurns(kit, start, goal, maxPieces),
    }),
  );
  return result.kind === "exact" ? result.run : null;
}
