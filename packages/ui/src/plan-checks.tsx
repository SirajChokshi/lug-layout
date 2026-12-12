import {
  issueTally,
  issueTallyText,
  type IPlanService,
  type IssueTally,
  type PlanIssue,
  type PlanRuleId,
} from "@brr/client";

export type CheckedRule = Exclude<PlanRuleId, "unchecked">;

export interface CheckWords {
  readonly passing: string;
  readonly failing: string;
}

const PLAN_CHECKS = {
  footprint: { passing: "Room and tables", failing: "Room and table problems" },
  crossesRegion: { passing: "Inside the plan", failing: "Across the plan's edge" },
  fit: { passing: "On the tables", failing: "Not on the tables" },
  unsupported: { passing: "Supported", failing: "Unsupported" },
  clearance: { passing: "Bridge clearance", failing: "Too little bridge clearance" },
  trainClearance: {
    passing: "Trains clear the models",
    failing: "Trains that don't clear the models",
  },
  seam: { passing: "Clear of seams", failing: "Across table seams" },
  reach: { passing: "Within reach", failing: "Out of reach" },
  overlap: { passing: "No overlaps", failing: "Overlaps" },
  roadJoin: { passing: "Roads join", failing: "Roads that don't join" },
  bomMapping: { passing: "Parts have catalog ids", failing: "Parts without catalog ids" },
  realElements: { passing: "Real elements", failing: "Part and colour pairs never produced" },
  realElementsUnverifiable: {
    passing: "Real elements checked",
    failing: "Part and colour pairs that can't be checked",
  },
  unloaded: { passing: "Every placement loaded", failing: "Placements that couldn't be loaded" },
  leftOut: { passing: "Every layout piece placed", failing: "Layout pieces left out" },
  trackOpenEnd: { passing: "No open track ends", failing: "Open track ends" },
  trackJoin: { passing: "Track joins exactly", failing: "Track that doesn't join exactly" },
  trackUnverified: {
    passing: "Track joins can be checked",
    failing: "Track whose joins can't be checked",
  },
  trackUnidentified: {
    passing: "Model track on exact poses",
    failing: "Model track off exact poses",
  },
  trackReversing: { passing: "No reversing loops", failing: "Reversing loops" },
  trackMixedPower: { passing: "No mixed-power loops", failing: "Mixed-power loops" },
  trackOffTable: { passing: "Track on the tables", failing: "Track off the tables" },
  trackSeam: { passing: "Track clear of seams", failing: "Track across seams" },
} satisfies Record<CheckedRule, CheckWords>;

const FOLDED_INTO: Partial<Record<CheckedRule, CheckedRule>> = { trackSeam: "seam" };

function isCheckedRule(rule: string): rule is CheckedRule {
  return rule in PLAN_CHECKS;
}

export const CHECKED_RULES: ReadonlyArray<CheckedRule> = Object.keys(PLAN_CHECKS)
  .filter(isCheckedRule)
  .filter((rule) => FOLDED_INTO[rule] === undefined);

function rulesOfCheck(check: CheckedRule): ReadonlyArray<CheckedRule> {
  return [
    check,
    ...Object.keys(FOLDED_INTO)
      .filter(isCheckedRule)
      .filter((rule) => FOLDED_INTO[rule] === check),
  ];
}

export function checkIssues(byRule: IssuesByRule, check: CheckedRule): ReadonlyArray<PlanIssue> {
  return rulesOfCheck(check).flatMap((rule) => byRule.get(rule) ?? NO_ISSUES);
}

export const NO_ISSUES: ReadonlyArray<PlanIssue> = [];

export type IssuesByRule = ReadonlyMap<PlanRuleId, ReadonlyArray<PlanIssue>>;

export interface CheckRow {
  readonly rule: CheckedRule;
  readonly issues: ReadonlyArray<PlanIssue>;
  readonly tally: IssueTally;
  readonly words: string;
}

export function checkWords({ passing, failing }: CheckWords, issueCount: number): string {
  return issueCount === 0 ? passing : failing;
}

export function checkRow(rule: CheckedRule, issues: ReadonlyArray<PlanIssue>): CheckRow {
  return {
    rule,
    issues,
    tally: issueTally(issues),
    words: checkWords(PLAN_CHECKS[rule], issues.length),
  };
}

export function tallyClass({ errors, warnings }: IssueTally): string {
  if (errors > 0) return "plan-errors";
  return warnings > 0 ? "plan-warnings" : "plan-ok";
}

export function PlanCheckRows({
  plans,
  planId,
  rules,
}: {
  readonly plans: IPlanService;
  readonly planId: string;
  readonly rules: ReadonlyArray<CheckedRule>;
}) {
  const byRule: IssuesByRule = Map.groupBy(plans.issues(planId), (issue) => issue.rule);
  const flagged = rules.filter((rule) => byRule.has(rule));
  if (flagged.length === 0) return null;
  return (
    <ul className="plan-checks">
      {flagged.map((rule) => {
        const {
          issues: ruleIssues,
          tally: counts,
          words,
        } = checkRow(rule, byRule.get(rule) ?? NO_ISSUES);
        return (
          <li
            key={rule}
            data-check={rule}
            data-check-errors={counts.errors}
            data-check-warnings={counts.warnings}
          >
            <span className={tallyClass(counts)}>{issueTallyText(counts)}</span> {words}
            <ul className="plan-issues">
              {ruleIssues.map((issue, i) => (
                <li key={i} data-rule={issue.rule} data-severity={issue.severity}>
                  <span className="plan-issue">{issue.message}</span>
                </li>
              ))}
            </ul>
          </li>
        );
      })}
    </ul>
  );
}
