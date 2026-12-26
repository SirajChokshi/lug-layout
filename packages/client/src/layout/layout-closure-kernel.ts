import {
  CLEAR_QUERY_WORDS,
  SUPPORT_QUERY_WORDS,
  type ClosureDrag,
  type ClosureKernel,
  type EditorAnswer,
  type KernelDescent,
  type KernelDescentPlan,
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
const DRAG_FOLLOW = 0;
const DRAG_STUDLESS = 1;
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
    frames: kit.frames.map(({ delta, turn, lengthLdu, boxes, outlines, move }) => ({
      delta,
      turn,
      lengthLdu,
      boxes,
      outlines,
      move: {
        from: move.from,
        piece: {
          connectors: move.piece.connectors.map(({ position, heading }) => ({
            position,
            heading,
          })),
        },
      },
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
  private readonly answerCall = {
    op: "answer" as const,
    job: 0,
    supported: false,
    skips: new Int32Array(0) as Int32Array,
  };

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
      query: new Int32Array(Math.max(SUPPORT_QUERY_WORDS, CLEAR_QUERY_WORDS)),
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
    if (status !== "support" && status !== "clearing") steps.status = null;
    steps.finished = FINISHED.has(status);
    query.set(steps.query.subarray(0, query.length));
    this.run = steps.run;
    this.blocker = steps.blocker;
    return status;
  }

  private dragSequence = 0;
  private dragOutput: Int32Array = new Int32Array(0);
  private readonly dragJobs = new Set<number>();

  private drag(request: ClosureDrag): Extract<EditorAnswer, { op: "closureDrag" }> {
    for (const handle of this.mirrors.keys()) this.post(handle);
    const answer = this.link.closureDrag(`${this.dragSequence}`, request);
    this.dragSequence++;
    this.dragOutput = answer.out;
    return answer;
  }

  trackClearanceAppend(handle: number, outline: Float64Array): void {
    this.clearanceAdd(handle, [outline]);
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
    const begins = op === DRAG_FOLLOW || op === DRAG_STUDLESS;
    const job = begins ? (this.pendingDragJob ?? this.nextHandle) : null;
    if (job !== null) this.pendingDragJob = job;
    const answer = this.drag({
      kind: "call",
      op,
      kit,
      clearance,
      tops: studlessTops,
      startHeading,
      finalHeading,
      startOwner,
      goalOwner,
      words: words.slice(0, wordCount),
      floats: floats.slice(0, floatCount),
      job,
    });
    if (job !== null) {
      this.pendingDragJob = null;
      if (this.nextHandle === job) this.nextHandle++;
      this.dragJobs.add(job);
    }
    return answer.status;
  }

  private pendingDragJob: number | null = null;

  trackDragStep(job: number): number {
    return this.drag({ kind: "step", job }).status;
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
    return this.drag({
      kind: "blocker",
      clearance,
      joinedIn,
      heading,
      words: words.slice(0, wordCount),
      floats: floats.slice(0, floatCount),
    }).status;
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
    return this.drag({
      kind: "query",
      op,
      clearance,
      tops: studlessTops,
      floatA,
      floatB,
      floats: floats.slice(0, floatCount),
    }).status;
  }

  trackDragInts(): Int32Array {
    return this.dragOutput;
  }

  trackDragStart(): number {
    return 0;
  }

  trackDescent(descent: KernelDescent): KernelDescentPlan | null {
    return this.drag({ kind: "descent", descent }).descent;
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
    const steps = this.jobs.get(job);
    if (steps) steps.status = null;
    const call = this.answerCall;
    call.job = job;
    call.supported = supported;
    call.skips = skips && supported ? skips.ids.slice(0, skips.length) : new Int32Array(0);
    this.link.closure(call);
  }

  closureDrop(job: number): void {
    if (this.dragJobs.delete(job)) {
      this.dropJob(job);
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
