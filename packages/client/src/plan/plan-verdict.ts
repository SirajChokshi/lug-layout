import type { PlanIssue } from "@brr/domain";
import type { IPlanService } from "./plan-service.ts";
import { shortTableTypes } from "./table-owned.ts";

export interface UncheckedPlanRule {
  readonly id: string;
  readonly text: string;
  readonly owner: string;
}

export const NOT_YET_ASSIGNED = "not yet assigned";

export const UNCHECKED_PLAN_RULES: ReadonlyArray<UncheckedPlanRule> = [
  {
    id: "runFrameTrack",
    text: "A model's own track off the track lattice (in a run frame) counts as ordinary parts: its footing cells and box can report it across a seam or off the table where its exact outline wouldn't",
    owner: `${NOT_YET_ASSIGNED} (needs exact poses for run-frame track)`,
  },
  {
    id: "modelTrackOverlap",
    text: "Models overlapping laid track: refused while editing, not checked in a loaded world, where support is judged as if that track weren't there",
    owner: NOT_YET_ASSIGNED,
  },
  {
    id: "supportChains",
    text: "Support through chains: models held only by each other's side connections, off the table, count as held",
    owner: NOT_YET_ASSIGNED,
  },
  {
    id: "trackSupportLoading",
    text: "Laid track's support while its support parts or stud seats are still loading: counted as held until they load",
    owner: NOT_YET_ASSIGNED,
  },
  {
    id: "roadSurfaces",
    text: "Road joins for models that aren't palette road plates",
    owner: "#150",
  },
  { id: "clearance", text: "Clearance envelopes along the track", owner: "M6" },
  { id: "realElements", text: "Real-element badges L1 and L2", owner: NOT_YET_ASSIGNED },
  {
    id: "mixedTrack",
    text: "Mixed 9V and plastic track in one powered loop",
    owner: NOT_YET_ASSIGNED,
  },
  {
    id: "aisleWidth",
    text: "Aisle width: open floor of any width beside a table counts as somewhere to stand (no documented minimum aisle width)",
    owner: "§12 decision",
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

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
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
