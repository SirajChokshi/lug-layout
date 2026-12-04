import {
  CLOSURE_BUDGET,
  SYNCHRONOUS_CLEAR_CLOSURE,
  beginClosure,
  type ClosureJob,
  type ClosureResult,
  type DrawingKit,
  type KitOutlines,
  type ResumableClearClosure,
} from "@brr/domain";
import type { Pose16 } from "@brr/math";
import type { DragField, WholeClosureOf } from "./track-drag.ts";

export const MOVE_CLOSURE_WORK = 1024;
export const FRAME_CLOSURE_WORK = 256;
const UNBOUNDED_CLOSURE_WORK = Number.MAX_SAFE_INTEGER;

function poseKey(pose: Pose16): string {
  return `${pose.heading}:${pose.position.join(",")}`;
}

interface PendingClosure {
  readonly field: DragField;
  readonly key: string;
  readonly job: ClosureJob;
}

export class FieldClosures {
  private readonly byField = new WeakMap<DragField, Map<string, ClosureResult>>();
  private readonly prepared = new WeakSet<DragField>();
  private pending: PendingClosure | null = null;

  constructor(
    private readonly kit: DrawingKit,
    private readonly outlines: KitOutlines,
    private readonly engine: () => ResumableClearClosure = () => SYNCHRONOUS_CLEAR_CLOSURE,
  ) {}

  readonly closeWhole: WholeClosureOf = (start, goal, field, startOwner, goalOwner) =>
    this.close(start, goal, field, startOwner, goalOwner, MOVE_CLOSURE_WORK);

  solveWhole(
    start: Pose16,
    goal: Pose16,
    field: DragField,
    startOwner: number,
    goalOwner: number,
  ): ClosureResult {
    const result = this.close(start, goal, field, startOwner, goalOwner, UNBOUNDED_CLOSURE_WORK);
    if (result === null) throw new Error("an unbounded closure search ended unsettled");
    return result;
  }

  get searching(): boolean {
    return this.pending !== null;
  }

  continueUntil(deadlineMs: number): boolean {
    while (this.pending !== null) {
      if (this.advance(FRAME_CLOSURE_WORK) !== null) return true;
      if (performance.now() >= deadlineMs) return false;
    }
    return false;
  }

  prepare(field: DragField, deadlineMs: number): void {
    if (this.pending !== null || this.prepared.has(field)) return;
    const engine = this.engine();
    const { clearance, support } = field;
    do {
      if (engine.prepare(clearance, support.studlessTops, FRAME_CLOSURE_WORK)) {
        this.prepared.add(field);
        return;
      }
    } while (performance.now() < deadlineMs);
  }

  finish(): void {
    while (this.pending !== null) this.advance(UNBOUNDED_CLOSURE_WORK);
  }

  cancel(): void {
    this.pending?.job.drop();
    this.pending = null;
  }

  private close(
    start: Pose16,
    goal: Pose16,
    field: DragField,
    startOwner: number,
    goalOwner: number,
    work: number,
  ): ClosureResult | null {
    const key = `${poseKey(start)}>${poseKey(goal)}>${startOwner}>${goalOwner}`;
    const known = this.byField.get(field)?.get(key);
    if (known) return known;
    const pending = this.pending;
    if (pending?.field !== field || pending.key !== key) {
      pending?.job.drop();
      this.pending = { field, key, job: this.begin(start, goal, field, startOwner, goalOwner) };
    }
    return this.advance(work);
  }

  private advance(work: number): ClosureResult | null {
    const pending = this.pending;
    if (!pending) return null;
    const result = pending.job.advance(work);
    if (result === null) return null;
    pending.job.drop();
    this.pending = null;
    const solved = this.byField.get(pending.field);
    if (solved) solved.set(pending.key, result);
    else this.byField.set(pending.field, new Map([[pending.key, result]]));
    return result;
  }

  private begin(
    start: Pose16,
    goal: Pose16,
    field: DragField,
    startOwner: number,
    goalOwner: number,
  ): ClosureJob {
    return beginClosure(
      this.kit,
      start,
      goal,
      CLOSURE_BUDGET,
      {
        clearance: field.clearance,
        support: field.support,
        outlines: this.outlines,
        startOwner,
        goalOwner,
      },
      this.engine(),
    );
  }
}
