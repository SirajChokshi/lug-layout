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
  finished: boolean;
  readonly key: string;
  readonly clearance: number;
  readonly tops: number;
}

interface Mirror {
  readonly outlines: Float64Array[];
  count: number;
  posted: number;
  synced: number;
  changes: number;
}

const NO_RUN: ReadonlyArray<number> = [];
const PARKED_JOBS = 8;
const FINISHED: ReadonlySet<KernelClosureStatus> = new Set(["exact", "blocked", "limit"]);

function sameOutline(a: Float64Array, b: Float64Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false;
  return true;
}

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
  private readonly mirrors = new Map<number, Mirror>();
  private readonly jobs = new Map<number, Steps>();
  private readonly parked = new Map<string, number>();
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
    this.mirrors.set(handle, { outlines: [], count: 0, posted: 0, synced: 0, changes: 0 });
    this.link.closure({ op: "clearanceNew", handle });
    return handle;
  }

  clearanceDrop(handle: number): void {
    this.mirrors.delete(handle);
    this.link.closure({ op: "clearanceDrop", handle });
  }

  clearanceCount(handle: number): number {
    return this.mirrors.get(handle)?.count ?? 0;
  }

  clearanceTruncate(handle: number, count: number): number {
    const mirror = this.mirrorOf(handle);
    mirror.count = Math.min(mirror.count, count);
    return mirror.count;
  }

  clearanceAdd(handle: number, outlines: ReadonlyArray<Float64Array>): number {
    const mirror = this.mirrorOf(handle);
    for (const outline of outlines) {
      const at = mirror.count++;
      const had = mirror.outlines[at];
      if (had !== undefined && sameOutline(had, outline)) continue;
      mirror.outlines[at] = outline;
      mirror.changes++;
      if (mirror.synced > at) mirror.synced = at;
    }
    return mirror.count;
  }

  private mirrorOf(handle: number): Mirror {
    const mirror = this.mirrors.get(handle);
    if (!mirror) throw new RangeError(`clearance ${handle} isn't open`);
    return mirror;
  }

  private post(handle: number): void {
    const mirror = this.mirrors.get(handle);
    if (!mirror) return;
    const kept = Math.min(mirror.synced, mirror.count);
    if (mirror.posted > kept) this.link.closure({ op: "clearanceTruncate", handle, count: kept });
    if (mirror.count > kept) {
      const outlines = mirror.outlines.slice(kept, mirror.count);
      this.link.closure({ op: "clearanceAdd", handle, outlines });
    }
    mirror.posted = mirror.count;
    mirror.synced = mirror.count;
  }

  private version(handle: number): string {
    const mirror = this.mirrors.get(handle);
    return mirror ? `${mirror.count}.${mirror.changes}` : "";
  }

  synced(handle: number): string {
    this.post(handle);
    return `${handle}.${this.version(handle)}`;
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
    const key = `${this.version(begin.clearance)} ${this.version(begin.studlessTops)} ${JSON.stringify(begin)}`;
    const parked = this.parked.get(key);
    if (parked !== undefined) {
      this.parked.delete(key);
      return parked;
    }
    const job = this.nextHandle++;
    this.post(begin.clearance);
    this.post(begin.studlessTops);
    this.jobs.set(job, {
      inFlight: false,
      status: null,
      query: new Int32Array(SUPPORT_QUERY_WORDS),
      run: NO_RUN,
      blocker: 0,
      finished: false,
      key,
      clearance: begin.clearance,
      tops: begin.studlessTops,
    });
    this.link.closure({ op: "begin", job, begin });
    return job;
  }

  closureAdvance(job: number, budget: number, query: Int32Array): KernelClosureStatus {
    const steps = this.jobs.get(job);
    if (!steps) throw new RangeError(`closure job ${job} isn't running`);
    if (steps.status === null && !steps.inFlight) {
      steps.inFlight = true;
      this.post(steps.clearance);
      this.post(steps.tops);
      const call = this.advanceCall;
      call.job = job;
      call.budget = budget;
      this.link.closure(call);
    }
    const status = steps.status;
    if (status === null) throw LAYOUT_PENDING;
    if (status !== "support") steps.status = null;
    steps.finished = FINISHED.has(status);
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
    const steps = this.jobs.get(job);
    if (steps) steps.status = null;
    const call = this.answerCall;
    call.job = job;
    call.supported = supported;
    this.link.closure(call);
  }

  closureDrop(job: number): void {
    const steps = this.jobs.get(job);
    if (steps && !steps.finished && (steps.inFlight || steps.status !== null)) {
      this.parked.set(steps.key, job);
      for (const [key, oldest] of this.parked) {
        if (this.parked.size <= PARKED_JOBS) break;
        this.parked.delete(key);
        this.dropJob(oldest);
      }
      return;
    }
    this.dropJob(job);
  }

  private dropJob(job: number): void {
    this.jobs.delete(job);
    this.link.closure({ op: "drop", job });
  }
}
