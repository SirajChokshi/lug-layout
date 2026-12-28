import {
  CLEAR_QUERY_WORDS,
  SUPPORT_QUERY_WORK_LEFT,
  type ClosureAhead,
  type ClosureAheadAnswer,
  type ClosureKernel,
  type ClosureStepped,
  type KernelClosureBegin,
  type KernelClosureStatus,
  type KernelKit,
} from "@brr/domain";
import { inject, injectable } from "inversify";
import { LAYOUT_LINK } from "../tokens.ts";
import { LAYOUT_PENDING, type LayoutLink, type LayoutTrackEngine } from "./layout-link.ts";
import { sameOutline } from "./sent-outlines.ts";

interface Steps {
  worker: number;
  inFlight: boolean;
  status: KernelClosureStatus | null;
  readonly query: Int32Array;
  ahead: ReadonlyArray<ClosureAhead>;
  nextAhead: number;
  askedAhead: boolean;
  buffered: {
    readonly supported: boolean;
    readonly skips: Int32Array;
    readonly ahead: ClosureAheadAnswer[];
  } | null;
  run: ReadonlyArray<number>;
  blocker: number;
  finished: KernelClosureStatus | null;
  readonly begin: KernelClosureBegin;
  readonly key: string;
  readonly world: string;
  readonly clearance: number;
  readonly tops: number;
}

interface ClearanceState {
  readonly version: number;
  readonly outline: Float64Array | null;
  children: ClearanceState[];
}

const NO_RUN: ReadonlyArray<number> = [];
const PARKED_JOBS = 8;
const SOLVED_JOBS = 16;
const NOT_BEGUN = -1;
const CLEARANCE_HISTORY = 4096;
const FINISHED: ReadonlySet<KernelClosureStatus> = new Set(["exact", "blocked", "limit"]);

@injectable()
export class LayoutClosureKernel implements ClosureKernel {
  private readonly clearanceChanges = new Map<number, ClearanceState[] | null>();
  private lastClearanceVersion = 0;
  private clearanceStates = 0;
  private clearanceHistoryLimit = CLEARANCE_HISTORY;
  private readonly jobs = new Map<number, Steps>();
  private readonly parked = new Map<string, number>();
  private readonly solved = new Map<string, number>();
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
    steps.ahead = step.ahead ?? [];
    steps.nextAhead = 0;
    steps.askedAhead = false;
    steps.buffered = null;
    steps.run = step.status === "exact" ? [...step.run] : NO_RUN;
    steps.blocker = step.blocker;
  };

  private get track(): LayoutTrackEngine {
    return this.link.trackEngine();
  }

  clearanceNew(): number {
    const handle = this.track.clearanceNew();
    this.clearanceChanges.set(handle, null);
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
    const states = this.clearanceChanges.get(handle);
    if (states && after !== before) states.length = after + 1;
    return after;
  }

  clearanceAdd(handle: number, outlines: ReadonlyArray<Float64Array>): number {
    const count = this.track.clearanceAdd(handle, outlines);
    this.followAppends(handle);
    return count;
  }

  trackClearanceAppend(handle: number, outline: Float64Array): void {
    this.track.trackClearanceAppend(handle, outline);
    this.followAppends(handle);
  }

  private followAppends(handle: number): void {
    const states = this.clearanceChanges.get(handle);
    if (!states) return;
    const sent = this.track.clearanceOutlines(handle);
    for (let k = states.length - 1; k < sent.length; k++) {
      const outline = sent[k];
      if (outline) this.followAppend(states, outline.points);
    }
  }

  private followAppend(states: ClearanceState[], outline: Float64Array): void {
    const parent = states[states.length - 1];
    if (parent === undefined) return;
    for (let k = 0; k < parent.children.length; k++) {
      const child = parent.children[k];
      if (child?.outline && sameOutline(child.outline, outline)) {
        states.push(child);
        return;
      }
    }
    if (this.clearanceStates >= this.clearanceHistoryLimit) this.forgetClearanceBranches();
    const next = this.newClearanceState(outline);
    parent.children.push(next);
    states.push(next);
  }

  private newClearanceState(outline: Float64Array | null): ClearanceState {
    this.clearanceStates++;
    return { version: ++this.lastClearanceVersion, outline, children: [] };
  }

  private forgetClearanceBranches(): void {
    this.clearanceStates = 0;
    for (const states of this.clearanceChanges.values()) {
      if (!states) continue;
      for (let k = 0; k < states.length; k++) {
        const state = states[k];
        const next = states[k + 1];
        if (state !== undefined) state.children = next === undefined ? [] : [next];
      }
      this.clearanceStates += states.length;
    }
    this.clearanceHistoryLimit = Math.max(CLEARANCE_HISTORY, this.clearanceStates * 2);
  }

  private version(handle: number): string {
    let states = this.clearanceChanges.get(handle);
    if (states === null) {
      states = [this.newClearanceState(null)];
      this.clearanceChanges.set(handle, states);
      this.followAppends(handle);
    }
    const state = states?.[states.length - 1];
    return state === undefined ? "" : `${this.track.clearanceCount(handle)}.${state.version}`;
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
    const world = this.world();
    const solved = this.solved.get(world + key);
    if (solved !== undefined) return solved;
    const job = this.track.claimId();
    this.jobs.set(job, {
      worker: NOT_BEGUN,
      inFlight: false,
      status: null,
      query: new Int32Array(CLEAR_QUERY_WORDS),
      ahead: [],
      nextAhead: 0,
      askedAhead: false,
      buffered: null,
      run: NO_RUN,
      blocker: 0,
      finished: null,
      begin,
      key,
      world,
      clearance: begin.clearance,
      tops: begin.studlessTops,
    });
    this.begun(job);
    return job;
  }

  private begun(job: number): Steps {
    const steps = this.jobs.get(job);
    if (!steps) throw new RangeError(`closure job ${job} isn't running`);
    if (steps.worker === this.link.restarts) return steps;
    this.track.sync();
    steps.worker = this.link.restarts;
    steps.inFlight = false;
    steps.status = null;
    steps.ahead = [];
    steps.nextAhead = 0;
    steps.buffered = null;
    steps.finished = null;
    this.link.closure({ op: "begin", job, begin: steps.begin });
    return steps;
  }

  closureAdvance(job: number, budget: number, query: Int32Array): KernelClosureStatus {
    const current = this.jobs.get(job);
    if (!current) throw new RangeError(`closure job ${job} isn't running`);
    if (current.finished !== null) {
      this.run = current.run;
      this.blocker = current.blocker;
      return current.finished;
    }
    const steps = this.begun(job);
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
    if (FINISHED.has(status)) steps.finished = status;
    query.set(steps.query);
    if (steps.buffered) query[SUPPORT_QUERY_WORK_LEFT] = budget;
    this.run = steps.run;
    this.blocker = steps.blocker;
    return status;
  }

  closureAskAhead(
    job: number,
    ask: (status: ClosureAhead["status"], query: Int32Array) => void,
  ): void {
    const steps = this.jobs.get(job);
    if (!steps || !this.link.deferred || steps.askedAhead || steps.ahead.length === 0) return;
    const { status, query, ahead } = steps;
    if (status !== "support" && status !== "clearing") return;
    this.link.askEach(ahead.length + 1, (index) => {
      const question = ahead[index - 1];
      if (question) ask(question.status, question.query);
      else ask(status, query);
    });
    steps.askedAhead = true;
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
    if (steps?.worker !== this.link.restarts) return;
    const ids = skips ? skips.ids.slice(0, skips.length) : new Int32Array(0);
    if (steps.buffered || steps.ahead.length > 0) {
      if (steps.buffered) {
        const current = steps.ahead[steps.nextAhead - 1];
        if (current) {
          steps.buffered.ahead.push({
            status: current.status,
            query: current.query,
            supported,
            skips: ids,
          });
        }
      } else {
        steps.buffered = { supported, skips: ids, ahead: [] };
      }
      const next = steps.ahead[steps.nextAhead];
      if (next) {
        steps.nextAhead++;
        steps.status = next.status;
        steps.query.set(next.query);
        return;
      }
      const buffered = steps.buffered;
      steps.buffered = null;
      steps.ahead = [];
      steps.status = null;
      this.link.closure({ op: "answer", job, ...buffered });
      return;
    }
    steps.status = null;
    this.link.closure({
      op: "answer",
      job,
      supported,
      skips: ids,
    });
  }

  closureDrop(job: number): void {
    if (this.track.ownsDrag(job)) {
      this.track.closureDrop(job);
      return;
    }
    const steps = this.jobs.get(job);
    if (steps && steps.finished !== null) {
      this.keepSolved(job, steps);
      return;
    }
    if (steps && (steps.inFlight || steps.status !== null)) {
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

  private keepSolved(job: number, steps: Steps): void {
    const key = steps.world + steps.key;
    if (this.solved.get(key) === job) return;
    if (steps.worker === this.link.restarts) this.link.closure({ op: "drop", job });
    if (steps.world !== this.world() || this.solved.has(key)) {
      this.jobs.delete(job);
      return;
    }
    this.solved.set(key, job);
    for (const [oldest, spent] of this.solved) {
      if (this.solved.size <= SOLVED_JOBS) break;
      this.solved.delete(oldest);
      this.jobs.delete(spent);
    }
  }

  private world(): string {
    return `${this.link.generation}.${this.link.generationB} `;
  }

  private dropJob(job: number): void {
    const steps = this.jobs.get(job);
    this.jobs.delete(job);
    if (steps?.worker === this.link.restarts) this.link.closure({ op: "drop", job });
  }
}
