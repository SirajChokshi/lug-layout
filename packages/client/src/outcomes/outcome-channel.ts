import { refusedOutcome, unchangedOutcome, type Outcome, type Reason } from "@brr/schema/outcome";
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
  latest(): ReportedOutcome | null;
  recent(): ReadonlyArray<ReportedOutcome>;
  shown(): ReadonlyArray<ReportedOutcome>;
  dropShown(): void;
  subscribe(listener: () => void): () => void;
}

export const RECENT_OUTCOMES = 32;

@injectable()
export class OutcomeChannel implements IOutcomes {
  private readonly listeners = new Set<() => void>();
  private kept: ReadonlyArray<ReportedOutcome> = [];
  private showing: ReadonlyArray<ReportedOutcome> = [];
  private serial = 0;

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
    this.kept = [...this.kept.slice(1 - RECENT_OUTCOMES), reported];
    this.showing = [...this.showing.slice(1 - RECENT_OUTCOMES), reported];
    this.notify();
    return reported;
  }

  dropShown(): void {
    if (this.showing.length === 0) return;
    this.showing = [];
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  latest(): ReportedOutcome | null {
    return this.kept.at(-1) ?? null;
  }

  recent(): ReadonlyArray<ReportedOutcome> {
    return this.kept;
  }

  shown(): ReadonlyArray<ReportedOutcome> {
    return this.showing;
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
