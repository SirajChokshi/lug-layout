import {
  CLEAR_QUERY_WORDS,
  type ClosureKernel,
  type ClosureStepped,
  type KernelClosureBegin,
  type KernelClosureStatus,
  type KernelKit,
} from "@brr/domain";
import { inject, injectable } from "inversify";
import { LAYOUT_LINK } from "../tokens.ts";
import { LAYOUT_PENDING, type LayoutLink, type LayoutTrackEngine } from "./layout-link.ts";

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

const NO_RUN: ReadonlyArray<number> = [];
const PARKED_JOBS = 8;
const FINISHED: ReadonlySet<KernelClosureStatus> = new Set(["exact", "blocked", "limit"]);

@injectable()
export class LayoutClosureKernel implements ClosureKernel {
  private readonly clearanceChanges = new Map<number, number>();
  private readonly jobs = new Map<number, Steps>();
  private readonly parked = new Map<string, number>();
  private run: ReadonlyArray<number> = NO_RUN;
  private blocker = 0;
  private readonly advanceCall = { op: "advance" as const, job: 0, budget: 0 };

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

  private get track(): LayoutTrackEngine {
    return this.link.trackEngine();
  }

  clearanceNew(): number {
    const handle = this.track.clearanceNew();
    this.clearanceChanges.set(handle, 0);
    return handle;
  }

  clearanceDrop(handle: number): void {
    this.clearanceChanges.delete(handle);
    this.track.clearanceDrop(handle);
  }

  clearanceCount(handle: number): number {
    return this.track.clearanceCount(handle);
  }

  clearanceTruncate(handle: number, count: number): number {
    const before = this.track.clearanceCount(handle);
    const after = this.track.clearanceTruncate(handle, count);
    if (after !== before) this.changed(handle);
    return after;
  }

  clearanceAdd(handle: number, outlines: ReadonlyArray<Float64Array>): number {
    const count = this.track.clearanceAdd(handle, outlines);
    if (outlines.length > 0) this.changed(handle);
    return count;
  }

  trackClearanceAppend(handle: number, outline: Float64Array): void {
    this.track.trackClearanceAppend(handle, outline);
    this.changed(handle);
  }

  private changed(handle: number): void {
    this.clearanceChanges.set(handle, (this.clearanceChanges.get(handle) ?? 0) + 1);
  }

  private version(handle: number): string {
    const changes = this.clearanceChanges.get(handle);
    return changes === undefined ? "" : `${this.track.clearanceCount(handle)}.${changes}`;
  }

  synced(handle: number): string {
    this.track.sync();
    return `${handle}.${this.version(handle)}`;
  }

  trackKitNew(kit: KernelKit): number {
    return this.track.trackKitNew(kit);
  }

  trackKitDrop(handle: number): void {
    this.track.trackKitDrop(handle);
  }

  trackDrag(
    op: number,
    kit: number,
    clearance: number,
    studlessTops: number,
    startHeading: number,
    finalHeading: number,
    startOwner: number,
    goalOwner: number,
    words: Uint32Array,
    wordCount: number,
    floats: Float64Array,
    floatCount: number,
  ): number {
    return this.track.trackDrag(
      op,
      kit,
      clearance,
      studlessTops,
      startHeading,
      finalHeading,
      startOwner,
      goalOwner,
      words,
      wordCount,
      floats,
      floatCount,
    );
  }

  trackDragStep(id: number): number {
    return this.track.trackDragStep(id);
  }

  trackDragBlocker(
    clearance: number,
    joinedIn: number,
    heading: number,
    words: Uint32Array,
    wordCount: number,
    floats: Float64Array,
    floatCount: number,
  ): number {
    return this.track.trackDragBlocker(
      clearance,
      joinedIn,
      heading,
      words,
      wordCount,
      floats,
      floatCount,
    );
  }

  trackDragQuery(
    op: number,
    clearance: number,
    studlessTops: number,
    floatA: number,
    floatB: number,
    floats: Float64Array,
    floatCount: number,
  ): number {
    return this.track.trackDragQuery(
      op,
      clearance,
      studlessTops,
      floatA,
      floatB,
      floats,
      floatCount,
    );
  }

  trackDragInts(): Int32Array {
    return this.track.trackDragInts();
  }

  trackDragStart(): number {
    return this.track.trackDragStart();
  }

  trackDescent(descent: Parameters<LayoutTrackEngine["trackDescent"]>[0]) {
    return this.track.trackDescent(descent);
  }

  closureBegin(begin: KernelClosureBegin): number {
    const key = `${this.version(begin.clearance)} ${this.version(begin.studlessTops)} ${JSON.stringify(begin)}`;
    const parked = this.parked.get(key);
    if (parked !== undefined) {
      this.parked.delete(key);
      return parked;
    }
    this.track.sync();
    const job = this.track.claimId();
    this.jobs.set(job, {
      inFlight: false,
      status: null,
      query: new Int32Array(CLEAR_QUERY_WORDS),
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
      this.track.sync();
      const call = this.advanceCall;
      call.job = job;
      call.budget = budget;
      this.link.closure(call);
    }
    const status = steps.status;
    if (status === null) throw LAYOUT_PENDING;
    if (status !== "support" && status !== "clearing") steps.status = null;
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

  closureAnswer(
    job: number,
    supported: boolean,
    skips?: { readonly ids: Int32Array; readonly length: number },
  ): void {
    if (this.track.ownsDrag(job)) {
      this.track.closureAnswer(job, supported, skips);
      return;
    }
    const steps = this.jobs.get(job);
    if (steps) steps.status = null;
    this.link.closure({
      op: "answer",
      job,
      supported,
      skips: skips ? skips.ids.slice(0, skips.length) : new Int32Array(0),
    });
  }

  closureDrop(job: number): void {
    if (this.track.ownsDrag(job)) {
      this.track.closureDrop(job);
      return;
    }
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
