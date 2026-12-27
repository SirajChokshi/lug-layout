import {
  refusedOutcome,
  unchangedOutcome,
  type Change,
  type Outcome,
  type Reason,
} from "@brr/schema/outcome";
import { injectable } from "inversify";
import { outcomeText, type OutcomeAction, type OutcomeText } from "./outcome-text.ts";

export type OutcomeSurface = "canvas" | "document";

export interface ReportedOutcome {
  readonly serial: number;
  readonly action: OutcomeAction;
  readonly outcome: Outcome;
  readonly surface: OutcomeSurface;
  readonly text: OutcomeText;
}

export interface IOutcomes {
  report(action: OutcomeAction, outcome: Outcome, surface?: OutcomeSurface): ReportedOutcome;
  addChange(reported: ReportedOutcome, change: Change): void;
  latest(): ReportedOutcome | null;
  latestOn(surface: OutcomeSurface): ReportedOutcome | null;
  recent(): ReadonlyArray<ReportedOutcome>;
  shown(): ReadonlyArray<ReportedOutcome>;
  dropShown(): void;
  subscribe(listener: () => void): () => void;
}

export const RECENT_OUTCOMES = 32;

const NO_OUTCOMES: ReadonlyArray<ReportedOutcome> = [];

@injectable()
export class OutcomeChannel implements IOutcomes {
  private readonly listeners = new Set<() => void>();
  private readonly ring: Array<ReportedOutcome | null> = Array.from(
    { length: RECENT_OUTCOMES },
    () => null,
  );
  private readonly latestBySurface = new Map<OutcomeSurface, ReportedOutcome>();
  private serial = 0;
  private shownAfter = 0;
  private keptView: ReadonlyArray<ReportedOutcome> | null = NO_OUTCOMES;
  private shownView: ReadonlyArray<ReportedOutcome> | null = NO_OUTCOMES;

  report(
    action: OutcomeAction,
    outcome: Outcome,
    surface: OutcomeSurface = "canvas",
  ): ReportedOutcome {
    this.serial += 1;
    const reported: ReportedOutcome = {
      serial: this.serial,
      action,
      outcome,
      surface,
      text: outcomeText(action, outcome),
    };
    this.ring[this.serial % RECENT_OUTCOMES] = reported;
    this.latestBySurface.set(surface, reported);
    this.keptView = null;
    this.shownView = null;
    this.notify();
    return reported;
  }

  addChange({ serial, action, outcome, surface }: ReportedOutcome, change: Change): void {
    const slot = serial % RECENT_OUTCOMES;
    if (this.ring[slot]?.serial !== serial) return;
    const told = { ...outcome, changes: [...outcome.changes, change] };
    const reported = { serial, action, outcome: told, surface, text: outcomeText(action, told) };
    this.ring[slot] = reported;
    if (this.latestBySurface.get(surface)?.serial === serial) {
      this.latestBySurface.set(surface, reported);
    }
    this.keptView = null;
    this.shownView = null;
    this.notify();
  }

  dropShown(): void {
    if (this.shownAfter === this.serial) return;
    this.shownAfter = this.serial;
    this.shownView = NO_OUTCOMES;
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  latest(): ReportedOutcome | null {
    return this.serial === 0 ? null : (this.ring[this.serial % RECENT_OUTCOMES] ?? null);
  }

  latestOn(surface: OutcomeSurface): ReportedOutcome | null {
    return this.latestBySurface.get(surface) ?? null;
  }

  recent(): ReadonlyArray<ReportedOutcome> {
    this.keptView ??= this.reportedAfter(0);
    return this.keptView;
  }

  shown(): ReadonlyArray<ReportedOutcome> {
    this.shownView ??= this.reportedAfter(this.shownAfter);
    return this.shownView;
  }

  private reportedAfter(after: number): ReadonlyArray<ReportedOutcome> {
    const reported: ReportedOutcome[] = [];
    for (
      let serial = Math.max(after, this.serial - RECENT_OUTCOMES) + 1;
      serial <= this.serial;
      serial++
    ) {
      const kept = this.ring[serial % RECENT_OUTCOMES];
      if (kept) reported.push(kept);
    }
    return reported;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export function reportRefused(
  outcomes: IOutcomes,
  action: OutcomeAction,
  reason: Reason,
  surface?: OutcomeSurface,
): ReportedOutcome {
  return outcomes.report(action, refusedOutcome(reason), surface);
}

export function reportUnchanged(
  outcomes: IOutcomes,
  action: OutcomeAction,
  reason: Reason,
  surface?: OutcomeSurface,
): ReportedOutcome {
  return outcomes.report(action, unchangedOutcome(reason), surface);
}
