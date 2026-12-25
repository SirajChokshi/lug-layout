import type { PlanContents, PlanIssue } from "@brr/domain";
import type { IPlanService } from "./plan-service.ts";
import { shortTableTypes } from "./table-owned.ts";

export interface CoverageScope {
  readonly count: number;
  readonly text: string;
}

export interface UncheckedPlanRule {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly blocks: boolean;
  readonly scope: (contents: PlanContents) => CoverageScope;
}

export const SKIPPED_ROAD_PARTS =
  "A road part set at an angle its model doesn't keep square to the studs adds no road cells yet, so its road joins aren't checked.";

export const HOLD_UNKNOWN =
  "No studs, holes or clips were found in this model, so the check can't tell what holds it up.";

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function scopeOf(count: number, one: string, many: string): CoverageScope {
  return { count, text: counted(count, one, many) };
}

export const NOTHING_IN_SCOPE: CoverageScope = { count: 0, text: "nothing" };

export function modelScope(contents: PlanContents): CoverageScope {
  return scopeOf(contents.models, "model", "models");
}

export function trackScope({ trackPieces, trackCarriers }: PlanContents): CoverageScope {
  const parts: string[] = [];
  if (trackPieces > 0) parts.push(counted(trackPieces, "track piece", "track pieces"));
  if (trackCarriers > 0)
    parts.push(counted(trackCarriers, "model with track", "models with track"));
  if (parts.length === 0) return NOTHING_IN_SCOPE;
  return { count: trackPieces + trackCarriers, text: parts.join(" and ") };
}

export function raisedTrackScope({ raisedTrack }: PlanContents): CoverageScope {
  return scopeOf(raisedTrack, "raised track piece", "raised track pieces");
}

export function modelsTrainsPass(contents: PlanContents): CoverageScope {
  return contents.trains > 0 ? modelScope(contents) : NOTHING_IN_SCOPE;
}

function sideBySideTrackScope(contents: PlanContents): CoverageScope {
  const scope = trackScope(contents);
  return scope.count === 1 && contents.trackCarriers === 0 ? NOTHING_IN_SCOPE : scope;
}

function tableScope(contents: PlanContents): CoverageScope {
  return scopeOf(contents.tables, "table", "tables");
}

export const UNCHECKED_PLAN_RULES: ReadonlyArray<UncheckedPlanRule> = [
  {
    id: "runFrameTrack",
    label: "Track inside a model, off the track grid",
    detail:
      "Track a model carries off the track grid is judged like its other parts, by its footing and box, so a seam or overhang row can name it where its real outline would pass.",
    blocks: true,
    scope: (contents) => scopeOf(contents.offGridTrackModels, "model", "models"),
  },
  {
    id: "aisleWidth",
    label: "Aisle width",
    detail:
      'Open floor of any width beside a table counts as somewhere to stand: no minimum aisle width is set, so this doesn\'t hold back "Buildable as planned".',
    blocks: false,
    scope: tableScope,
  },
];

const UNCHECKED_WHERE_IT_APPLIES: ReadonlyArray<UncheckedPlanRule> = [
  {
    id: "skippedRoadParts",
    label: "Road on parts off the studs' angles",
    detail: SKIPPED_ROAD_PARTS,
    blocks: true,
    scope: (contents) => scopeOf(contents.roadPartSkippedModels, "model", "models"),
  },
  {
    id: "holdUnknown",
    label: "What holds a custom part nothing can snap to",
    detail: HOLD_UNKNOWN,
    blocks: true,
    scope: (contents) => scopeOf(contents.holdUnknownModels, "model", "models"),
  },
  {
    id: "headroom",
    label: "Headroom under raised track",
    detail: "No train has been measured yet, so nothing says how much headroom one needs.",
    blocks: true,
    scope: (contents) =>
      contents.clearanceMeasured ? NOTHING_IN_SCOPE : raisedTrackScope(contents),
  },
  {
    id: "trainsPastModels",
    label: "Trains past the models",
    detail: "The trains haven't all been checked against the models beside the track yet.",
    blocks: true,
    scope: (contents) => (contents.trainsChecked ? NOTHING_IN_SCOPE : modelsTrainsPass(contents)),
  },
  {
    id: "crossingParts",
    label: "Real crossing parts where track crosses road",
    detail:
      "Track over road is found and ramps are suggested, but nothing checks that the crossing is built from real crossing parts.",
    blocks: true,
    scope: (contents) => scopeOf(contents.trackOverRoad, "track placement", "track placements"),
  },
  {
    id: "parallelTrack",
    label: "Spacing between parallel tracks",
    detail:
      "Trains on tracks side by side aren't checked against each other, so nothing says when two tracks lie too close for trains to pass. This doesn't hold back \"Buildable as planned\".",
    blocks: false,
    scope: sideBySideTrackScope,
  },
];

export function uncheckedPlanRules(
  contents: PlanContents | null,
): ReadonlyArray<UncheckedPlanRule> {
  if (contents === null) return UNCHECKED_PLAN_RULES;
  return [
    ...UNCHECKED_PLAN_RULES,
    ...UNCHECKED_WHERE_IT_APPLIES.filter((rule) => rule.scope(contents).count > 0),
  ];
}

export function waitingChecks(contents: PlanContents | null): number {
  return uncheckedPlanRules(contents).filter(
    (rule) => rule.blocks && (contents === null || rule.scope(contents).count > 0),
  ).length;
}

export interface IssueTally {
  readonly errors: number;
  readonly warnings: number;
}

export function issueTally(issues: ReadonlyArray<PlanIssue>): IssueTally {
  let warnings = 0;
  for (const issue of issues) if (issue.severity === "warning") warnings++;
  return { errors: issues.length - warnings, warnings };
}

export function tableShortfallCount(
  plans: Pick<IPlanService, "plans" | "tableTypes">,
  planId: string,
): number {
  const region = plans.plans().find((plan) => plan.id === planId);
  if (!region) return 0;
  return shortTableTypes(region, plans.tableTypes()).length;
}

export function planTally(plans: IPlanService, planId: string): IssueTally {
  const tally = issueTally(plans.issues(planId));
  return { ...tally, warnings: tally.warnings + tableShortfallCount(plans, planId) };
}

export function issueTallyText({ errors, warnings }: IssueTally): string {
  if (warnings === 0) return errors === 0 ? "ok" : counted(errors, "error", "errors");
  const warned = counted(warnings, "warning", "warnings");
  return errors === 0 ? warned : `${counted(errors, "error", "errors")}, ${warned}`;
}

export function blocksBuilding(issue: PlanIssue): boolean {
  return issue.severity === "error";
}

export function blockingIssueCount(plans: Pick<IPlanService, "issues">, planId: string): number {
  return plans.issues(planId).filter(blocksBuilding).length;
}

export function buildableAsPlanned(plans: IPlanService, planId: string): boolean {
  return (
    waitingChecks(plans.contents(planId)) === 0 &&
    blockingIssueCount(plans, planId) === 0 &&
    plans.unmeasuredCount(planId) === 0
  );
}

export type PlanVerdict =
  | { readonly kind: "buildable"; readonly tally: IssueTally }
  | { readonly kind: "unchecked" }
  | {
      readonly kind: "toFix";
      readonly tally: IssueTally;
      readonly unmeasured: number;
      readonly notMade: number;
    }
  | { readonly kind: "waiting"; readonly tally: IssueTally; readonly notMade: number };

export function planVerdict(plans: IPlanService, planId: string): PlanVerdict {
  const issues = plans.issues(planId);
  if (issues.some((issue) => issue.rule === "unchecked")) return { kind: "unchecked" };
  const tally = planTally(plans, planId);
  if (buildableAsPlanned(plans, planId)) return { kind: "buildable", tally };
  const unmeasured = plans.unmeasuredCount(planId);
  const notMade = waitingChecks(plans.contents(planId));
  if (blockingIssueCount(plans, planId) > 0 || unmeasured > 0) {
    return { kind: "toFix", tally, unmeasured, notMade };
  }
  return { kind: "waiting", tally, notMade };
}

function notMadeText(notMade: number): string {
  return `${counted(notMade, "check", "checks")} not made yet`;
}

export function buildableText(tally: IssueTally): string {
  const buildable = "Buildable as planned";
  return tally.warnings === 0 ? buildable : `${buildable} · ${issueTallyText(tally)}`;
}

export function planVerdictText(verdict: PlanVerdict): string {
  switch (verdict.kind) {
    case "buildable":
      return buildableText(verdict.tally);
    case "unchecked":
      return "Couldn't be checked";
    case "toFix": {
      const reasons: string[] = [];
      if (verdict.tally.errors + verdict.tally.warnings > 0) {
        reasons.push(issueTallyText(verdict.tally));
      }
      if (verdict.unmeasured > 0) {
        reasons.push(`${counted(verdict.unmeasured, "placement", "placements")} not measured yet`);
      }
      if (verdict.notMade > 0) reasons.push(notMadeText(verdict.notMade));
      return reasons.join(" · ");
    }
    case "waiting": {
      const tally = verdict.tally;
      const fixed = tally.errors + tally.warnings > 0 ? issueTallyText(tally) : "Nothing to fix";
      return `${fixed} · ${notMadeText(verdict.notMade)}`;
    }
    default: {
      const exhaustive: never = verdict;
      throw new Error(`unhandled verdict ${String(exhaustive)}`);
    }
  }
}

export function planVerdictReason(verdict: PlanVerdict): string | null {
  switch (verdict.kind) {
    case "buildable":
      return null;
    case "unchecked":
      return "The plan rules couldn't run, so nothing below has been checked.";
    case "toFix":
      return verdict.notMade > 0
        ? `Fix the rows below. "Buildable as planned" also waits for the ${notMadeText(verdict.notMade)}, listed last.`
        : `Fix the rows below to reach "Buildable as planned".`;
    case "waiting":
      return `Nothing here is left to fix. "Buildable as planned" waits for the ${notMadeText(verdict.notMade)}, first in this list:`;
    default: {
      const exhaustive: never = verdict;
      throw new Error(`unhandled verdict ${String(exhaustive)}`);
    }
  }
}
