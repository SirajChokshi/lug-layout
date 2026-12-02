import {
  HALF_TURN_16,
  addZeta16,
  normalizeHeading16,
  pose16,
  subtractZeta16,
  zeta16,
  type Pose16,
} from "@brr/math";
import type { LayoutKernel } from "../layout-kernel.ts";
import type { AlgebraicClosure, ClearClosureResult, ClosureSite } from "./clear-closure.ts";
import type { ClearClosureJob, ResumableClearClosure } from "./closure.ts";
import type { DrawingKit } from "./drawing-kit.ts";
import { BASIS_X, BASIS_Z, coefficientNumbers, type KitOutlines } from "./kit-outlines.ts";
import { poseLdu, type TrackClearance } from "./track-clearance.ts";
import type { TrackMove } from "./track-pose.ts";
import { runMoves, runOfMoves, type TrackRun } from "./track-solver.ts";

const KERNEL_WORK_LIMIT = 0xffffffff;

function framesOf(outlines: KitOutlines, moves: ReadonlyArray<TrackMove>): number[] {
  return moves.map((move) => outlines.frames.indexOf(outlines.frameFor(move)));
}

class KernelClosureJob implements ClearClosureJob {
  private dropped = false;

  constructor(
    private readonly kernel: LayoutKernel,
    private readonly handle: number,
    private readonly kit: DrawingKit,
    private readonly start: Pose16,
    private readonly site: ClosureSite,
  ) {}

  advance(work: number): ClearClosureResult | null {
    const { kernel, handle, kit, start, site } = this;
    const { outlines } = site;
    for (;;) {
      const step = kernel.closureAdvance(handle, Math.min(work, KERNEL_WORK_LIMIT));
      switch (step.kind) {
        case "support": {
          const frame = outlines.frames[step.frame];
          if (!frame) throw new RangeError(`the layout module asked about frame ${step.frame}`);
          const offset = zeta16(step.coefficients.map((c) => BigInt(c)));
          const pose = pose16(addZeta16(start.position, offset), step.heading);
          kernel.closureAnswer(handle, site.support.supported(frame, pose));
          break;
        }
        case "pending":
          return null;
        case "exact":
          return {
            kind: "exact",
            run: runOfMoves(
              kit,
              step.frames.map((index) => outlines.frames[index]?.move ?? kit.straight),
            ),
          };
        case "blocked":
          return { kind: "blocked", blocker: step.blocker };
        case "limit":
          return { kind: "limit" };
        default: {
          const unhandled: never = step;
          throw new Error(`unhandled closure step ${String(unhandled)}`);
        }
      }
    }
  }

  drop(): void {
    if (this.dropped) return;
    this.dropped = true;
    this.kernel.closureDrop(this.handle);
  }
}

export class KernelClearClosure implements ResumableClearClosure {
  private readonly kits = new WeakMap<KitOutlines, number>();
  private readonly clearances = new WeakMap<TrackClearance, number>();
  private readonly released: FinalizationRegistry<() => void>;

  constructor(private readonly kernel: LayoutKernel) {
    this.released = new FinalizationRegistry((drop) => drop());
  }

  begin(
    kit: DrawingKit,
    start: Pose16,
    goal: Pose16,
    site: ClosureSite,
    algebraic: AlgebraicClosure,
  ): ClearClosureJob {
    const { outlines } = site;
    const runFrames = (run: TrackRun): number[] => framesOf(outlines, runMoves(kit, run));
    const origin = poseLdu(start);
    const handle = this.kernel.closureBegin({
      kit: this.kitHandle(outlines),
      clearance: this.clearanceHandle(site.clearance),
      studlessTops: this.clearanceHandle(site.support.studlessTops),
      startHeading: start.heading,
      originX: origin.x,
      originZ: origin.z,
      finalCoefficients: coefficientNumbers(subtractZeta16(goal.position, start.position)),
      finalHeading: normalizeHeading16(goal.heading + HALF_TURN_16),
      startOwner: site.startOwner,
      goalOwner: site.goalOwner,
      run: algebraic.run ? runFrames(algebraic.run) : null,
      fewestPieces: algebraic.fewestPieces,
      withinTurns: algebraic.withinTurns.map(runFrames),
    });
    return new KernelClosureJob(this.kernel, handle, kit, start, site);
  }

  private kitHandle(outlines: KitOutlines): number {
    const known = this.kits.get(outlines);
    if (known !== undefined) return known;
    const handle = this.kernel.trackKitNew({
      frames: outlines.frames,
      maxStepLdu: outlines.maxStepLdu,
      minLengthLdu: outlines.minLengthLdu,
      basisX: BASIS_X,
      basisZ: BASIS_Z,
    });
    this.kits.set(outlines, handle);
    this.released.register(outlines, () => this.kernel.trackKitDrop(handle));
    return handle;
  }

  private clearanceHandle(clearance: TrackClearance): number {
    let handle = this.clearances.get(clearance);
    if (handle === undefined) {
      const created = this.kernel.clearanceNew();
      handle = created;
      this.clearances.set(clearance, created);
      this.released.register(clearance, () => this.kernel.clearanceDrop(created));
    }
    const kept = clearance.takeUnchangedPrefix();
    const mirrored = this.kernel.clearanceCount(handle);
    const from = Math.min(kept, mirrored);
    if (mirrored > from) this.kernel.clearanceTruncate(handle, from);
    if (from < clearance.count) {
      const added: Float64Array[] = [];
      for (let id = from; id < clearance.count; id++) added.push(clearance.outlineAt(id));
      this.kernel.clearanceAdd(handle, added);
    }
    return handle;
  }
}
