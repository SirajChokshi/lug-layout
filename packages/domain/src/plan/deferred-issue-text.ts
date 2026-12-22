import type { PlanIssue } from "./plan-rules.ts";

class DeferredText {
  worked: string | null = null;
  private work: (() => string) | null;

  constructor(
    readonly soFar: string,
    work: () => string,
  ) {
    this.work = work;
  }

  text(): string {
    if (this.worked === null) {
      this.worked = this.work === null ? this.soFar : this.work();
      this.work = null;
    }
    return this.worked;
  }
}

const deferred = new WeakMap<PlanIssue, DeferredText>();
let waiting: DeferredText[] = [];

export function deferMessage(row: PlanIssue, work: () => string): PlanIssue {
  const pending = new DeferredText(row.message, work);
  const held: PlanIssue = {
    ...row,
    get message(): string {
      return pending.text();
    },
  };
  deferred.set(held, pending);
  waiting.push(pending);
  return held;
}

export function messagesPending(): boolean {
  for (let k = waiting.length - 1; k >= 0; k--) {
    if (waiting[k]?.worked === null) return true;
  }
  waiting.length = 0;
  return false;
}

export function settleMessages(hasTime: () => boolean): void {
  const batch = waiting;
  waiting = [];
  for (let k = 0; k < batch.length; k++) {
    const pending = batch[k];
    if (pending === undefined || pending.worked !== null) continue;
    if (!hasTime()) {
      waiting = batch.slice(k).concat(waiting);
      return;
    }
    pending.text();
  }
}

export function messageSoFar(row: PlanIssue): string {
  const pending = deferred.get(row);
  return pending === undefined || pending.worked !== null ? row.message : pending.soFar;
}
