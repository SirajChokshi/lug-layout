import type { PlanContents, PlanIssue } from "@brr/domain";
import type { IPlanService } from "./plan-service.ts";

export interface CoverageScope {
  readonly count: number;
  readonly text: string;
}

export interface UncheckedPlanRule {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly scope: (contents: PlanContents) => CoverageScope;
}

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

function modelsBesideLaidTrack(contents: PlanContents): CoverageScope {
  return contents.trackPieces > 0 ? modelScope(contents) : NOTHING_IN_SCOPE;
}

function laidTrackScope(contents: PlanContents): CoverageScope {
  return scopeOf(contents.trackPieces, "track piece", "track pieces");
}

function tableScope(contents: PlanContents): CoverageScope {
  return scopeOf(contents.tables, "table", "tables");
}

export const UNCHECKED_PLAN_RULES: ReadonlyArray<UncheckedPlanRule> = [
  {
    id: "clearance",
    label: "Room for trains beside and above the track",
    detail:
      "Nothing checks that a train passes models, platforms, signals or other track beside or above the line.",
    scope: trackScope,
  },
  {
    id: "mixedTrack",
    label: "9V and plastic track mixed in one powered loop",
    detail:
      "Plastic track joins 9V track exactly, but it carries no power, and nothing warns when a powered loop mixes them.",
    scope: trackScope,
  },
  {
    id: "supportChains",
    label: "Models held up only by their neighbours",
    detail:
      "A model off the table held only by side connections to other models counts as held up.",
    scope: modelScope,
  },
  {
    id: "modelTrackOverlap",
    label: "Models over laid track in an opened world",
    detail:
      "Placing a model over laid track is refused while you edit, but an opened world isn't checked for it, and support there counts as if that track weren't there.",
    scope: modelsBesideLaidTrack,
  },
  {
    id: "runFrameTrack",
    label: "Track inside a model, off the track grid",
    detail:
      "Track a model carries off the track grid is judged like its other parts, by its footing and box, so a seam or overhang row can name it where its real outline would pass.",
    scope: modelScope,
  },
  {
    id: "trackSupportLoading",
    label: "Laid track's support while its parts load",
    detail: "Until the parts under laid track have loaded, that track counts as held up.",
    scope: laidTrackScope,
  },
  {
    id: "roadSurfaces",
    label: "Road that continues across models other than road plates",
    detail:
      "Lanes and curbs are checked between road plates only, not on road inside other models.",
    scope: modelScope,
  },
  {
    id: "realElements",
    label: "Every part made in its colour",
    detail: "Whether each part was ever produced in its colour (badges L1 and L2) isn't checked.",
    scope: modelScope,
  },
  {
    id: "aisleWidth",
    label: "Aisle width",
    detail:
      "Open floor of any width beside a table counts as somewhere to stand: no minimum aisle width is set.",
    scope: tableScope,
  },
];

export interface IssueTally {
  readonly errors: number;
  readonly warnings: number;
}

export function issueTally(issues: ReadonlyArray<PlanIssue>): IssueTally {
  let warnings = 0;
  for (const issue of issues) if (issue.severity === "warning") warnings++;
  return { errors: issues.length - warnings, warnings };
}

export function issueTallyText({ errors, warnings }: IssueTally): string {
  if (warnings === 0) return errors === 0 ? "ok" : counted(errors, "error", "errors");
  const warned = counted(warnings, "warning", "warnings");
  return errors === 0 ? warned : `${counted(errors, "error", "errors")}, ${warned}`;
}

function blocksBuilding(issue: PlanIssue): boolean {
  return issue.severity === "error";
}

export function blockingIssueCount(plans: Pick<IPlanService, "issues">, planId: string): number {
  return plans.issues(planId).filter(blocksBuilding).length;
}

export function buildableAsPlanned(plans: IPlanService, planId: string): boolean {
  return (
    UNCHECKED_PLAN_RULES.length === 0 &&
    blockingIssueCount(plans, planId) === 0 &&
    plans.unmeasuredCount(planId) === 0
  );
}

export type PlanVerdict =
  | { readonly kind: "buildable" }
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
  if (buildableAsPlanned(plans, planId)) return { kind: "buildable" };
  const tally = issueTally(issues);
  const unmeasured = plans.unmeasuredCount(planId);
  const notMade = UNCHECKED_PLAN_RULES.length;
  if (blockingIssueCount(plans, planId) > 0 || unmeasured > 0) {
    return { kind: "toFix", tally, unmeasured, notMade };
  }
  return { kind: "waiting", tally, notMade };
}

function notMadeText(notMade: number): string {
  return `${counted(notMade, "check", "checks")} not made yet`;
}

export function planVerdictText(verdict: PlanVerdict): string {
  switch (verdict.kind) {
    case "buildable":
      return "Buildable as planned";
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
      return `Nothing here is left to fix. "Buildable as planned" needs every check, and ${counted(verdict.notMade, "check isn't", "checks aren't")} made yet, so the plan waits for these:`;
    default: {
      const exhaustive: never = verdict;
      throw new Error(`unhandled verdict ${String(exhaustive)}`);
    }
  }
}
