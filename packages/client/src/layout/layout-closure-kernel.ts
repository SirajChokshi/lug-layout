import {
  SUPPORT_QUERY_WORDS,
  type ClosureKernel,
  type ClosureStepped,
  type KernelClosureBegin,
  type KernelClosureStatus,
  type KernelKit,
} from "@brr/domain";
import { inject, injectable } from "inversify";
import { LAYOUT_LINK } from "../tokens.ts";
import { LAYOUT_PENDING, type LayoutLink } from "./layout-link.ts";

interface Steps {
  inFlight: boolean;
  status: KernelClosureStatus | null;
  readonly query: Int32Array;
  run: ReadonlyArray<number>;
  blocker: number;
}

const NO_RUN: ReadonlyArray<number> = [];

function plainKit(kit: KernelKit): KernelKit {
  return {
    frames: kit.frames.map(({ delta, turn, lengthLdu, boxes, outlines }) => ({
      delta,
      turn,
      lengthLdu,
      boxes,
      outlines,
    })),
    maxStepLdu: kit.maxStepLdu,
    minLengthLdu: kit.minLengthLdu,
    basisX: kit.basisX,
    basisZ: kit.basisZ,
  };
}

@injectable()
export class LayoutClosureKernel implements ClosureKernel {
  private nextHandle = 1;
  private readonly counts = new Map<number, number>();
  private readonly jobs = new Map<number, Steps>();
  private run: ReadonlyArray<number> = NO_RUN;
  private blocker = 0;
  private readonly advanceCall = { op: "advance" as const, job: 0, budget: 0 };
  private readonly answerCall = { op: "answer" as const, job: 0, supported: false };

  constructor(@inject(LAYOUT_LINK) private readonly link: LayoutLink) {
    link.onClosureStep(this.stepped);
  }

  private readonly stepped = (step: ClosureStepped): void => {
    const steps = this.jobs.get(step.job);
    if (!steps) return;
    steps.inFlight = false;
    steps.status = step.status;
    const { query } = steps;
    for (let k = 0; k < query.length; k++) query[k] = step.query[k] ?? 0;
    steps.run = step.status === "exact" ? [...step.run] : NO_RUN;
    steps.blocker = step.blocker;
  };

  clearanceNew(): number {
    const handle = this.nextHandle++;
    this.counts.set(handle, 0);
    this.link.closure({ op: "clearanceNew", handle });
    return handle;
  }

  clearanceDrop(handle: number): void {
    this.counts.delete(handle);
    this.link.closure({ op: "clearanceDrop", handle });
  }

  clearanceCount(handle: number): number {
    return this.counts.get(handle) ?? 0;
  }

  clearanceTruncate(handle: number, count: number): number {
    const kept = Math.min(this.counts.get(handle) ?? 0, count);
    this.counts.set(handle, kept);
    this.link.closure({ op: "clearanceTruncate", handle, count });
    return kept;
  }

  clearanceAdd(handle: number, outlines: ReadonlyArray<Float64Array>): number {
    const count = (this.counts.get(handle) ?? 0) + outlines.length;
    this.counts.set(handle, count);
    this.link.closure({ op: "clearanceAdd", handle, outlines });
    return count;
  }

  trackKitNew(kit: KernelKit): number {
    const handle = this.nextHandle++;
    this.link.closure({ op: "kitNew", handle, kit: plainKit(kit) });
    return handle;
  }

  trackKitDrop(handle: number): void {
    this.link.closure({ op: "kitDrop", handle });
  }

  closureBegin(begin: KernelClosureBegin): number {
    const job = this.nextHandle++;
    this.jobs.set(job, {
      inFlight: false,
      status: null,
      query: new Int32Array(SUPPORT_QUERY_WORDS),
      run: NO_RUN,
      blocker: 0,
    });
    this.link.closure({ op: "begin", job, begin });
    return job;
  }

  closureAdvance(job: number, budget: number, query: Int32Array): KernelClosureStatus {
    const steps = this.jobs.get(job);
    if (!steps) throw new RangeError(`closure job ${job} isn't running`);
    if (steps.status === null && !steps.inFlight) {
      steps.inFlight = true;
      const call = this.advanceCall;
      call.job = job;
      call.budget = budget;
      this.link.closure(call);
    }
    const status = steps.status;
    if (status === null) throw LAYOUT_PENDING;
    steps.status = null;
    query.set(steps.query);
    this.run = steps.run;
    this.blocker = steps.blocker;
    return status;
  }

  closureRun(): number[] {
    return [...this.run];
  }

  closureBlocker(): number {
    return this.blocker;
  }

  closureAnswer(job: number, supported: boolean): void {
    const call = this.answerCall;
    call.job = job;
    call.supported = supported;
    this.link.closure(call);
  }

  closureDrop(job: number): void {
    this.jobs.delete(job);
    this.link.closure({ op: "drop", job });
  }
}
