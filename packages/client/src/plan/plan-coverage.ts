import type { PlanContents, PlanIssue, PlanRuleId } from "@brr/domain";
import type { IPlanService } from "./plan-service.ts";
import {
  NOTHING_IN_SCOPE,
  SKIPPED_ROAD_PARTS,
  uncheckedPlanRules,
  issueTally,
  modelScope,
  modelsTrainsPass,
  planVerdict,
  raisedTrackScope,
  scopeOf,
  sideBySideTrackScope,
  trackScope,
  waitingChecks,
  type CoverageScope,
  type IssueTally,
  type PlanVerdict,
} from "./plan-verdict.ts";

export type CheckedPlanRuleId = Exclude<PlanRuleId, "unchecked">;

export type RuleCoverage =
  | { readonly kind: "failing"; readonly tally: IssueTally }
  | { readonly kind: "ok"; readonly checked: CoverageScope }
  | {
      readonly kind: "partly";
      readonly checked: CoverageScope;
      readonly notChecked: CoverageScope;
      readonly why: string;
    }
  | { readonly kind: "notChecked"; readonly notChecked: CoverageScope | null; readonly why: string }
  | { readonly kind: "nothingToCheck" };

export interface PlanRuleRow {
  readonly rule: ShownRuleId;
  readonly label: string;
  readonly failingLabel: string;
  readonly coverage: RuleCoverage;
  readonly issues: ReadonlyArray<PlanIssue>;
}

export interface NotMadeRow {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly blocks: boolean;
  readonly scope: CoverageScope | null;
}

export interface PlanCoverage {
  readonly verdict: PlanVerdict;
  readonly unchecked: ReadonlyArray<PlanIssue>;
  readonly rules: ReadonlyArray<PlanRuleRow>;
  readonly notMade: ReadonlyArray<NotMadeRow>;
}

interface Gap {
  readonly count: number;
  readonly why: string;
}

interface CheckedRule {
  readonly label: string;
  readonly failing: string;
  readonly scope: (contents: PlanContents) => CoverageScope;
  readonly gap?: (contents: PlanContents) => Gap;
}

const NO_GAP: Gap = { count: 0, why: "" };

function placementScope(contents: PlanContents): CoverageScope {
  return scopeOf(contents.placements, "placement", "placements");
}

function roomScope({ tables }: PlanContents): CoverageScope {
  if (tables === 0) return { count: 1, text: "the room" };
  return { count: tables + 1, text: `the room and ${scopeOf(tables, "table", "tables").text}` };
}

function insideRoomsScope(contents: PlanContents): CoverageScope {
  return contents.rooms > 0 ? placementScope(contents) : NOTHING_IN_SCOPE;
}

function acrossSeams(scope: (contents: PlanContents) => CoverageScope) {
  return (contents: PlanContents): CoverageScope =>
    contents.seams > 0 ? scope(contents) : NOTHING_IN_SCOPE;
}

function modelsAndTrackScope(contents: PlanContents): CoverageScope {
  const scopes = [
    modelScope(contents),
    scopeOf(contents.trackPieces, "track piece", "track pieces"),
  ].filter(({ count }) => count > 0);
  if (scopes.length === 0) return NOTHING_IN_SCOPE;
  return {
    count: scopes.reduce((sum, { count }) => sum + count, 0),
    text: scopes.map(({ text }) => text).join(" and "),
  };
}

function roadScope(contents: PlanContents): CoverageScope {
  if (contents.roadCells === 0 && contents.roadPartSkippedModels > 0)
    return scopeOf(contents.roadPartSkippedModels, "model", "models");
  return scopeOf(contents.roadCells, "road edge cell", "road edge cells");
}

function skippedRoadGap(contents: PlanContents): Gap {
  if (contents.roadPartSkippedModels === 0) return NO_GAP;
  return { count: roadScope(contents).count, why: SKIPPED_ROAD_PARTS };
}

function notMeasuredYet(contents: PlanContents): Gap {
  return contents.unmeasured === 0
    ? NO_GAP
    : { count: contents.unmeasured, why: "not measured yet" };
}

function supportGap(contents: PlanContents): Gap {
  const unknown = contents.holdUnknownModels;
  if (contents.unmeasured > 0 || unknown === 0) return notMeasuredYet(contents);
  return {
    count: unknown,
    why: "with no studs, holes or clips found, so nothing says what holds them",
  };
}

function noTrainMeasured(contents: PlanContents): Gap {
  return contents.clearanceMeasured
    ? NO_GAP
    : {
        count: raisedTrackScope(contents).count,
        why: "until the catalog's trains and the space under raised track are measured",
      };
}

function reachGap(contents: PlanContents): Gap {
  return contents.reachMeasured
    ? NO_GAP
    : { count: contents.placements, why: "needs tables and a reach limit to measure from" };
}

const FOLDED_INTO = { trackSeam: "seam" } as const satisfies Partial<
  Record<CheckedPlanRuleId, CheckedPlanRuleId>
>;

type FoldedRuleId = keyof typeof FOLDED_INTO;

type ShownRuleId = Exclude<CheckedPlanRuleId, FoldedRuleId>;

const CHECKED_RULES = {
  footprint: { label: "Room and tables", failing: "Room and table problems", scope: roomScope },
  crossesRegion: {
    label: "Inside the plan",
    failing: "Across the plan's edge",
    scope: insideRoomsScope,
  },
  fit: { label: "On the tables", failing: "Not on the tables", scope: placementScope },
  unsupported: {
    label: "Supported",
    failing: "Unsupported",
    scope: placementScope,
    gap: supportGap,
  },
  clearance: {
    label: "Headroom under raised track",
    failing: "Too little headroom under raised track",
    scope: raisedTrackScope,
    gap: noTrainMeasured,
  },
  trainClearance: {
    label: "Trains clear the models",
    failing: "Trains that don't clear the models",
    scope: modelsTrainsPass,
  },
  parallelTrack: {
    label: "Spacing between parallel tracks",
    failing: "Parallel tracks too close for trains to pass",
    scope: sideBySideTrackScope,
    gap: (contents) => {
      const count = sideBySideTrackScope(contents).count;
      switch (contents.parallelTracks) {
        case "noTrains":
          return { count, why: "until a train is placed" };
        case "checking":
          return { count, why: "still being checked" };
        case "failed":
          return { count, why: contents.parallelTracksGap ?? "the trains couldn't be checked" };
        case "checked":
          return contents.parallelTracksGap === null
            ? NO_GAP
            : { count, why: contents.parallelTracksGap };
        default: {
          const unhandled: never = contents.parallelTracks;
          throw new Error(`unhandled parallel track check ${String(unhandled)}`);
        }
      }
    },
  },
  seam: {
    label: "Clear of seams",
    failing: "Across table seams",
    scope: acrossSeams(modelsAndTrackScope),
  },
  reach: { label: "Within reach", failing: "Out of reach", scope: placementScope, gap: reachGap },
  overlap: { label: "No overlaps", failing: "Overlaps", scope: modelScope, gap: notMeasuredYet },
  roadJoin: {
    label: "Roads join",
    failing: "Roads that don't join",
    scope: roadScope,
    gap: skippedRoadGap,
  },
  crossingParts: {
    label: "Level crossings have their crossing parts",
    failing: "Missing crossing parts",
    scope: (contents) => scopeOf(contents.trackOverRoad, "track placement", "track placements"),
    gap: (contents) =>
      contents.crossingsChecked
        ? NO_GAP
        : { count: contents.trackOverRoad, why: "the crossing parts haven't been checked yet" },
  },
  bomMapping: {
    label: "Parts have catalog ids",
    failing: "Parts without catalog ids",
    scope: placementScope,
    gap: notMeasuredYet,
  },
  realElements: {
    label: "Real elements",
    failing: "Part and colour pairs never produced",
    scope: placementScope,
    gap: notMeasuredYet,
  },
  realElementsUnverifiable: {
    label: "Real elements checked",
    failing: "Part and colour pairs that can't be checked",
    scope: placementScope,
    gap: notMeasuredYet,
  },
  unloaded: {
    label: "Every placement loaded",
    failing: "Placements that couldn't be loaded",
    scope: placementScope,
  },
  leftOut: {
    label: "Every layout piece placed",
    failing: "Layout pieces left out",
    scope: placementScope,
  },
  trackOpenEnd: { label: "No open track ends", failing: "Open track ends", scope: trackScope },
  trackJoin: {
    label: "Track joins exactly",
    failing: "Track that doesn't join exactly",
    scope: trackScope,
  },
  trackUnverified: {
    label: "Track joins can be checked",
    failing: "Track whose joins can't be checked",
    scope: trackScope,
  },
  trackUnidentified: {
    label: "Model track on exact poses",
    failing: "Model track off exact poses",
    scope: modelScope,
  },
  trackReversing: { label: "No reversing loops", failing: "Reversing loops", scope: trackScope },
  trackMixedPower: {
    label: "No mixed-power loops",
    failing: "Mixed-power loops",
    scope: trackScope,
  },
  trackOffTable: {
    label: "Track on the tables",
    failing: "Track off the tables",
    scope: trackScope,
  },
} satisfies Record<ShownRuleId, CheckedRule>;

function isShownRule(rule: string): rule is ShownRuleId {
  return rule in CHECKED_RULES;
}

function isFoldedRule(rule: string): rule is FoldedRuleId {
  return rule in FOLDED_INTO;
}

const SHOWN_RULE_IDS: ReadonlyArray<ShownRuleId> = Object.keys(CHECKED_RULES).filter(isShownRule);

function rulesOfCheck(check: ShownRuleId): ReadonlyArray<CheckedPlanRuleId> {
  return [
    check,
    ...Object.keys(FOLDED_INTO)
      .filter(isFoldedRule)
      .filter((rule) => FOLDED_INTO[rule] === check),
  ];
}

const NO_ISSUES: ReadonlyArray<PlanIssue> = [];

const PLAN_NOT_CHECKED = "the plan rules couldn't run";

function coverageOf(
  rule: CheckedRule,
  issues: ReadonlyArray<PlanIssue>,
  contents: PlanContents | null,
): RuleCoverage {
  const tally = issueTally(issues);
  if (tally.errors + tally.warnings > 0) return { kind: "failing", tally };
  if (contents === null) return { kind: "notChecked", notChecked: null, why: PLAN_NOT_CHECKED };
  const scope = rule.scope(contents);
  if (scope.count === 0) return { kind: "nothingToCheck" };
  const gap = rule.gap?.(contents) ?? NO_GAP;
  const missed = Math.min(gap.count, scope.count);
  if (missed === 0) return { kind: "ok", checked: scope };
  if (missed === scope.count) return { kind: "notChecked", notChecked: scope, why: gap.why };
  const notChecked = { count: missed, text: `${missed} of ${scope.text}` };
  const checked = { count: scope.count - missed, text: `${scope.count - missed} of ${scope.text}` };
  return { kind: "partly", checked, notChecked, why: gap.why };
}

const COVERAGE_RANK: Record<RuleCoverage["kind"], number> = {
  failing: 0,
  partly: 2,
  notChecked: 2,
  ok: 3,
  nothingToCheck: 4,
};

function rankOf({ coverage }: PlanRuleRow): number {
  if (coverage.kind === "failing" && coverage.tally.errors === 0) return 1;
  return COVERAGE_RANK[coverage.kind];
}

export type NotMadeReach = "applies" | "nothingToCheck" | "notKnownYet";

export function notMadeReach({ scope }: NotMadeRow): NotMadeReach {
  if (scope === null) return "notKnownYet";
  return scope.count === 0 ? "nothingToCheck" : "applies";
}

function applies(row: NotMadeRow): boolean {
  return notMadeReach(row) === "applies";
}

function notMadeRank(row: NotMadeRow): number {
  if (!applies(row)) return 2;
  return row.blocks ? 0 : 1;
}

export function notMadeRows(contents: PlanContents | null): ReadonlyArray<NotMadeRow> {
  const rows = uncheckedPlanRules(contents).map(({ id, label, detail, blocks, scope }) => ({
    id,
    label,
    detail,
    blocks,
    scope: contents === null ? null : scope(contents),
  }));
  return rows.toSorted((a, b) => notMadeRank(a) - notMadeRank(b));
}

export function notMadeSummary(rows: ReadonlyArray<NotMadeRow>): string {
  const listed = `${scopeOf(rows.length, "check", "checks").text} not made yet`;
  const applying = rows.filter(applies).length;
  if (applying === 0) return listed;
  return `${listed} · ${applying} ${applying === 1 ? "applies" : "apply"} to this plan`;
}

export function notMadeText(row: NotMadeRow): string {
  const reach = notMadeReach(row);
  switch (reach) {
    case "notKnownYet":
      return `${row.label} (not checked)`;
    case "nothingToCheck":
      return `${row.label} (nothing in this plan to check)`;
    case "applies":
      return `${row.label} (not checked for ${row.scope?.text ?? ""})`;
    default: {
      const unhandled: never = reach;
      throw new Error(`unhandled reach ${String(unhandled)}`);
    }
  }
}

export function planCoverage(plans: IPlanService, planId: string): PlanCoverage {
  return coverageFrom(plans, planId, plans.issues(planId), planVerdict(plans, planId));
}

function coverageCheckKey(issue: PlanIssue): string | null {
  let obstacle = false;
  if (issue.rule === "fit") {
    const overhang =
      issue.overhangMm !== 0 ||
      issue.overhangShownMm !== 0 ||
      issue.nearestTableMm !== 0 ||
      issue.entirelyOffTables ||
      issue.offTableMm2 !== 0;
    if (!overhang) {
      if (!issue.message.includes(' stands over obstacle "')) return null;
      obstacle = true;
    }
  } else if (issue.rule === "footprint") {
    if (
      (issue.item?.list !== "tables" && issue.item?.list !== "aisles") ||
      !issue.message.endsWith('" is not inside the room.')
    ) {
      return null;
    }
  } else if (
    issue.rule !== "crossesRegion" &&
    issue.rule !== "reach" &&
    issue.rule !== "trackOffTable" &&
    issue.rule !== "trackSeam"
  ) {
    return null;
  }
  return JSON.stringify([
    issue.rule,
    issue.item?.list,
    issue.item?.id,
    issue.placements.map((key) => [key.chunkKey, key.slot]),
    obstacle ? issue.message : null,
  ]);
}

export function pendingPlanCoverage(
  plans: IPlanService,
  planId: string,
  current: PlanCoverage,
  previous: PlanCoverage,
  exists: (issue: PlanIssue) => boolean,
): PlanCoverage {
  const issues = plans.issues(planId);
  const checked = new Set(issues.map(coverageCheckKey));
  const retained = previous.rules
    .flatMap((row) => row.issues)
    .filter((issue) => {
      const key = coverageCheckKey(issue);
      return key !== null && !checked.has(key) && exists(issue);
    });
  if (retained.length === 0) return current;
  const added = issueTally(retained);
  const verdict = current.verdict;
  const tally = (before: IssueTally): IssueTally => ({
    errors: before.errors + added.errors,
    warnings: before.warnings + added.warnings,
  });
  let next: PlanVerdict;
  switch (verdict.kind) {
    case "unchecked":
      return current;
    case "buildable":
      next = {
        kind: "toFix",
        tally: tally(verdict.tally),
        unmeasured: plans.unmeasuredCount(planId),
        notMade: waitingChecks(plans.contents(planId)),
      };
      break;
    case "toFix":
    case "waiting":
      next = { ...verdict, tally: tally(verdict.tally) };
      break;
    default: {
      const unhandled: never = verdict;
      throw new Error(`unhandled verdict ${String(unhandled)}`);
    }
  }

  return coverageFrom(plans, planId, [...issues, ...retained], next);
}

function coverageFrom(
  plans: IPlanService,
  planId: string,
  issues: ReadonlyArray<PlanIssue>,
  verdict: PlanVerdict,
): PlanCoverage {
  const contents = plans.contents(planId);
  const byRule = Map.groupBy(issues, (issue) => issue.rule);
  const rules = SHOWN_RULE_IDS.map((rule): PlanRuleRow => {
    const ruleIssues = rulesOfCheck(rule).flatMap((folded) => byRule.get(folded) ?? NO_ISSUES);
    const definition: CheckedRule = CHECKED_RULES[rule];
    return {
      rule,
      label: definition.label,
      failingLabel: definition.failing,
      coverage: coverageOf(definition, ruleIssues, contents),
      issues: ruleIssues,
    };
  });
  return {
    verdict,
    unchecked: byRule.get("unchecked") ?? NO_ISSUES,
    rules: rules.toSorted((a, b) => rankOf(a) - rankOf(b)),
    notMade: notMadeRows(contents),
  };
}
