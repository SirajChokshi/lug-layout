import {
  refusedOutcome,
  unchangedOutcome,
  type Change,
  type Outcome,
  type Reason,
} from "@brr/schema/outcome";
import { injectable } from "inversify";
import { outcomeText, type OutcomeAction, type OutcomeText } from "./outcome-text.ts";
import type { LocationFormatter } from "./reason-text.ts";

export type OutcomeSurface = "canvas" | "document";

export interface ReportedOutcome {
  readonly serial: number;
  readonly action: OutcomeAction;
  readonly outcome: Outcome;
  readonly surface: OutcomeSurface;
  readonly text: OutcomeText;
}

export interface IOutcomes {
  describeLocationsWith(location: LocationFormatter, version?: () => number): void;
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

function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!sameData(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const left = a as Readonly<Record<string, unknown>>;
  const right = b as Readonly<Record<string, unknown>>;
  for (const key in left) {
    if (!sameData(left[key], right[key])) return false;
  }
  for (const key in right) {
    if (left[key] === undefined && right[key] !== undefined) return false;
  }
  return true;
}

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
  private location: LocationFormatter | undefined;
  private shownView: ReadonlyArray<ReportedOutcome> | null = NO_OUTCOMES;

  private locationVersion: (() => number) | undefined;
  private lastRefusal: {
    readonly action: OutcomeAction;
    readonly outcome: Outcome;
    readonly version: number;
    readonly text: OutcomeText;
  } | null = null;

  describeLocationsWith(location: LocationFormatter, version?: () => number): void {
    this.location = location;
    this.locationVersion = version;
    this.lastRefusal = null;
  }

  private textOf(action: OutcomeAction, outcome: Outcome): OutcomeText {
    const version = this.locationVersion;
    if (version === undefined || outcome.status !== "refused" || outcome.changes.length > 0) {
      return outcomeText(action, outcome, this.location);
    }
    const now = version();
    const last = this.lastRefusal;
    if (
      last !== null &&
      last.version === now &&
      sameData(last.action, action) &&
      sameData(last.outcome, outcome)
    ) {
      return last.text;
    }
    const text = outcomeText(action, outcome, this.location);
    this.lastRefusal = { action, outcome, version: now, text };
    return text;
  }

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
      text: this.textOf(action, outcome),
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
