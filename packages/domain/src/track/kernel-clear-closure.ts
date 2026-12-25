import { HALF_TURN_16, normalizeHeading16, subtractZeta16, type Pose16 } from "@brr/math";
import {
  CLEAR_QUERY_WORDS,
  MAX_CLOSURE_WORK,
  SUPPORT_QUERY_FRAME,
  SUPPORT_QUERY_WORK_LEFT,
  type KernelClosureBegin,
  type LayoutKernel,
} from "../layout-kernel.ts";
import { trackDragOf, type TrackDrag } from "../kernel-track-drag.ts";
import type { AlgebraicClosure, ClearClosureResult, ClosureSite } from "./clear-closure.ts";
import type { ClearClosureJob, ResumableClearClosure } from "./closure.ts";
import type { DrawingKit } from "./drawing-kit.ts";
import { BASIS_X, BASIS_Z, coefficientNumbers } from "./kit-outlines.ts";
import { ObstacleSkips, poseLdu, type TrackClearance } from "./track-clearance.ts";
import { runMoves, runOfMoves, type TrackRun } from "./track-solver.ts";

const MIRRORED_OUTLINES_PER_WORK = 8;

interface MirrorTarget {
  readonly clearance: TrackClearance;
  handle: number;
  count: number;
  paced: number;
}

class ClearanceMirrors {
  private readonly paced = new WeakMap<TrackClearance, number>();
  private readonly targets = new WeakMap<TrackClearance, MirrorTarget>();

  constructor(private readonly engine: TrackDrag) {}

  target(clearance: TrackClearance, fresh = false): MirrorTarget {
    clearance.bind(this.engine);
    const paced = Math.min(this.paced.get(clearance) ?? 0, clearance.count);
    let target = fresh ? undefined : this.targets.get(clearance);
    if (target === undefined) {
      target = { clearance, handle: 0, count: 0, paced: 0 };
      if (!fresh) this.targets.set(clearance, target);
    }
    target.handle = clearance.mirror.handle(paced);
    target.count = clearance.count;
    target.paced = paced;
    return target;
  }

  copy(target: MirrorTarget, work: number): number {
    const { clearance, count } = target;
    if (clearance.count < count) {
      throw new RangeError(`a clearance shrank below the ${count} outlines being mirrored`);
    }
    const to = Math.min(count, target.paced + work * MIRRORED_OUTLINES_PER_WORK);
    clearance.mirror.handle(to);
    if (to <= target.paced) return work;
    const spent = Math.ceil((to - target.paced) / MIRRORED_OUTLINES_PER_WORK);
    target.paced = to;
    this.paced.set(clearance, to);
    return work - spent;
  }

  complete({ paced, count }: MirrorTarget): boolean {
    return paced >= count;
  }
}

class KernelClosureJob implements ClearClosureJob {
  private handle: number | null = null;
  private dropped = false;

  constructor(
    private readonly owner: KernelClearClosure,
    private readonly targets: readonly [MirrorTarget, MirrorTarget],
    private readonly begin: KernelClosureBegin,
    private readonly kit: DrawingKit,
    private readonly start: Pose16,
    private readonly site: ClosureSite,
  ) {}

  advance(work: number): ClearClosureResult | null {
    const { mirrors } = this.owner;
    const [clearance, studlessTops] = this.targets;
    const budget = mirrors.copy(studlessTops, mirrors.copy(clearance, work));
    if (!mirrors.complete(clearance) || !mirrors.complete(studlessTops)) return null;
    this.handle ??= this.owner.kernel.closureBegin(this.begin);
    return budget <= 0 ? null : this.search(this.handle, budget);
  }

  private search(handle: number, work: number): ClearClosureResult | null {
    const { kernel, query } = this.owner;
    let left = work;
    for (;;) {
      const call = left < MAX_CLOSURE_WORK ? left : MAX_CLOSURE_WORK;
      const status = kernel.closureAdvance(handle, call, query);
      switch (status) {
        case "support":
        case "clearing":
          kernel.closureAnswer(handle, this.answered(status === "clearing"), this.owner.skips);
          left -= call - (query[SUPPORT_QUERY_WORK_LEFT] ?? 0);
          if (left <= 0) return null;
          break;
        case "pending":
          left -= call;
          if (left <= 0) return null;
          break;
        case "exact": {
          const kit = this.kit;
          const { frames } = this.site.outlines;
          const moves = kernel.closureRun().map((i) => frames[i]?.move ?? kit.straight);
          return { kind: "exact", run: runOfMoves(kit, moves) };
        }
        case "blocked":
          return { kind: "blocked", blocker: kernel.closureBlocker() };
        case "limit":
          return { kind: "limit" };
        default: {
          const unhandled: never = status;
          throw new Error(`unhandled closure step ${String(unhandled)}`);
        }
      }
    }
  }

  private answered(clearingAsked: boolean): boolean {
    const { query, skips } = this.owner;
    const frame = this.site.outlines.frames[query[SUPPORT_QUERY_FRAME] ?? 0];
    if (!frame) throw new RangeError(`asked frame ${query[SUPPORT_QUERY_FRAME]}`);
    skips.clear();
    if (!clearingAsked)
      return this.site.support.supported(frame, this.owner.kernel.closureEnd(this.start, query));
    const clearing = this.owner.kernel.closureClearing(query);
    const clears = this.site.support.clears;
    return (
      clears?.(
        clearing[0] ?? -1,
        frame,
        clearing[1] ?? 0,
        clearing[2] ?? 0,
        clearing[3] ?? 0,
        skips,
      ) ?? false
    );
  }

  drop(): void {
    if (!this.dropped && this.handle !== null) this.owner.kernel.closureDrop(this.handle);
    this.dropped = true;
  }
}

export class KernelClearClosure implements ResumableClearClosure {
  readonly engine: TrackDrag;
  readonly mirrors: ClearanceMirrors;
  readonly query = new Int32Array(CLEAR_QUERY_WORDS);
  readonly skips = new ObstacleSkips();

  constructor(readonly kernel: LayoutKernel) {
    this.engine = trackDragOf(kernel);
    this.mirrors = new ClearanceMirrors(this.engine);
  }

  prepare(clearance: TrackClearance, studlessTops: TrackClearance, work: number): boolean {
    const solid = this.mirrors.target(clearance);
    const tops = this.mirrors.target(studlessTops);
    this.mirrors.copy(tops, this.mirrors.copy(solid, work));
    return this.mirrors.complete(solid) && this.mirrors.complete(tops);
  }

  mirrored(clearance: TrackClearance): number {
    const target = this.mirrors.target(clearance);
    this.mirrors.copy(target, Number.POSITIVE_INFINITY);
    return target.handle;
  }

  begin(
    kit: DrawingKit,
    start: Pose16,
    goal: Pose16,
    site: ClosureSite,
    algebraic: AlgebraicClosure,
  ): ClearClosureJob {
    const { outlines } = site;
    const runFrames = (run: TrackRun) =>
      runMoves(kit, run).map((move) => outlines.frames.indexOf(outlines.frameFor(move)));
    const origin = poseLdu(start);
    const clearance = this.mirrors.target(site.clearance, true);
    const studlessTops = this.mirrors.target(site.support.studlessTops, true);
    const begin: KernelClosureBegin = {
      kit: this.engine.kit(outlines, () => ({ ...outlines, basisX: BASIS_X, basisZ: BASIS_Z })),
      clearance: clearance.handle,
      studlessTops: studlessTops.handle,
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
      asksClearing: Boolean(site.support.clears),
    };
    return new KernelClosureJob(this, [clearance, studlessTops], begin, kit, start, site);
  }
}
