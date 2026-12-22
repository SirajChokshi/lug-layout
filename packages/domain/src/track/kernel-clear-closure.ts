import {
  HALF_TURN_16,
  addZeta16,
  normalizeHeading16,
  pose16,
  subtractZeta16,
  zeta16,
  type Pose16,
} from "@brr/math";
import {
  MAX_CLOSURE_WORK,
  SUPPORT_QUERY_COEFFICIENTS,
  SUPPORT_QUERY_FRAME,
  SUPPORT_QUERY_HEADING,
  SUPPORT_QUERY_WORDS,
  SUPPORT_QUERY_WORK_LEFT,
  type ClosureKernel,
  type KernelClosureBegin,
} from "../layout-kernel.ts";
import type { AlgebraicClosure, ClearClosureResult, ClosureSite } from "./clear-closure.ts";
import type { ClearClosureJob, ResumableClearClosure } from "./closure.ts";
import type { DrawingKit } from "./drawing-kit.ts";
import { BASIS_X, BASIS_Z, coefficientNumbers, type KitOutlines } from "./kit-outlines.ts";
import { poseLdu, type TrackClearance } from "./track-clearance.ts";
import type { TrackMove } from "./track-pose.ts";
import { runMoves, runOfMoves, type TrackRun } from "./track-solver.ts";

const MIRRORED_OUTLINES_PER_WORK = 8;

function framesOf(outlines: KitOutlines, moves: ReadonlyArray<TrackMove>): number[] {
  return moves.map((move) => outlines.frames.indexOf(outlines.frameFor(move)));
}

interface MirrorTarget {
  readonly clearance: TrackClearance;
  readonly handle: number;
  readonly count: number;
}

class ClearanceMirrors {
  private readonly handles = new WeakMap<TrackClearance, number>();
  private readonly released = new FinalizationRegistry<number>((handle) =>
    this.kernel.clearanceDrop(handle),
  );

  constructor(private readonly kernel: ClosureKernel) {}

  target(clearance: TrackClearance): MirrorTarget {
    let handle = this.handles.get(clearance);
    if (handle === undefined) {
      handle = this.kernel.clearanceNew();
      this.handles.set(clearance, handle);
      this.released.register(clearance, handle);
    }
    return { clearance, handle, count: clearance.count };
  }

  copy({ clearance, handle, count }: MirrorTarget, work: number): number {
    if (clearance.count < count) {
      throw new RangeError(`a clearance shrank below the ${count} outlines being mirrored`);
    }
    const kept = Math.min(clearance.takeUnchangedPrefix(), count);
    if (this.kernel.clearanceCount(handle) > kept) this.kernel.clearanceTruncate(handle, kept);
    const from = this.kernel.clearanceCount(handle);
    const to = Math.min(count, from + work * MIRRORED_OUTLINES_PER_WORK);
    if (to <= from) return work;
    const added: Float64Array[] = [];
    for (let id = from; id < to; id++) added.push(clearance.outlineAt(id));
    this.kernel.clearanceAdd(handle, added);
    return work - Math.ceil((to - from) / MIRRORED_OUTLINES_PER_WORK);
  }

  complete({ handle, count }: MirrorTarget): boolean {
    return this.kernel.clearanceCount(handle) === count;
  }
}

class KernelClosureJob implements ClearClosureJob {
  private handle: number | null = null;
  private dropped = false;

  constructor(
    private readonly kernel: ClosureKernel,
    private readonly mirrors: ClearanceMirrors,
    private readonly clearance: MirrorTarget,
    private readonly studlessTops: MirrorTarget,
    private readonly begin: KernelClosureBegin,
    private readonly kit: DrawingKit,
    private readonly start: Pose16,
    private readonly site: ClosureSite,
    private readonly query: Int32Array,
  ) {}

  advance(work: number): ClearClosureResult | null {
    const { mirrors, clearance, studlessTops } = this;
    const budget = mirrors.copy(studlessTops, mirrors.copy(clearance, work));
    if (!mirrors.complete(clearance) || !mirrors.complete(studlessTops)) return null;
    this.handle ??= this.kernel.closureBegin(this.begin);
    if (budget <= 0) return null;
    return this.search(this.handle, budget);
  }

  private search(handle: number, work: number): ClearClosureResult | null {
    const { kernel, query } = this;
    let left = work;
    for (;;) {
      const call = left < MAX_CLOSURE_WORK ? left : MAX_CLOSURE_WORK;
      const status = kernel.closureAdvance(handle, call, query);
      switch (status) {
        case "support":
          kernel.closureAnswer(handle, this.supported());
          left -= call - (query[SUPPORT_QUERY_WORK_LEFT] ?? 0);
          if (left <= 0) return null;
          break;
        case "pending":
          left -= call;
          if (left <= 0) return null;
          break;
        case "exact":
          return this.exact();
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

  private exact(): ClearClosureResult {
    const { kernel, kit } = this;
    const { frames } = this.site.outlines;
    return {
      kind: "exact",
      run: runOfMoves(
        kit,
        kernel.closureRun().map((index) => frames[index]?.move ?? kit.straight),
      ),
    };
  }

  private supported(): boolean {
    const { query, start, site } = this;
    const index = query[SUPPORT_QUERY_FRAME] ?? 0;
    const frame = site.outlines.frames[index];
    if (!frame) throw new RangeError(`the layout module asked about frame ${index}`);
    const coefficients = query.subarray(SUPPORT_QUERY_COEFFICIENTS, SUPPORT_QUERY_WORK_LEFT);
    const offset = zeta16(Array.from(coefficients, (c) => BigInt(c)));
    const pose = pose16(addZeta16(start.position, offset), query[SUPPORT_QUERY_HEADING] ?? 0);
    return site.support.supported(frame, pose);
  }

  drop(): void {
    if (this.dropped) return;
    this.dropped = true;
    if (this.handle !== null) this.kernel.closureDrop(this.handle);
  }
}

export class KernelClearClosure implements ResumableClearClosure {
  private readonly kits = new WeakMap<KitOutlines, number>();
  private readonly mirrors: ClearanceMirrors;
  private readonly releasedKits: FinalizationRegistry<number>;
  private readonly query = new Int32Array(SUPPORT_QUERY_WORDS);

  constructor(private readonly kernel: ClosureKernel) {
    this.mirrors = new ClearanceMirrors(kernel);
    this.releasedKits = new FinalizationRegistry((handle) => kernel.trackKitDrop(handle));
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
    const runFrames = (run: TrackRun): number[] => framesOf(outlines, runMoves(kit, run));
    const origin = poseLdu(start);
    const clearance = this.mirrors.target(site.clearance);
    const studlessTops = this.mirrors.target(site.support.studlessTops);
    const begin: KernelClosureBegin = {
      kit: this.kitHandle(outlines),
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
    };
    return new KernelClosureJob(
      this.kernel,
      this.mirrors,
      clearance,
      studlessTops,
      begin,
      kit,
      start,
      site,
      this.query,
    );
  }

  private kitHandle(outlines: KitOutlines): number {
    const known = this.kits.get(outlines);
    if (known !== undefined) return known;
    const handle = this.kernel.trackKitNew({ ...outlines, basisX: BASIS_X, basisZ: BASIS_Z });
    this.kits.set(outlines, handle);
    this.releasedKits.register(outlines, handle);
    return handle;
  }
}
