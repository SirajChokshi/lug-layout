import {
  issueTally,
  issueTallyText,
  messageSoFar,
  planCoverage,
  type IPlanService,
  type IssueTally,
  type PlanRuleId,
} from "@brr/client";
import { useIssueTextVersion } from "./use-plan-version.ts";

export type CheckedRule = Exclude<PlanRuleId, "unchecked">;

export interface CheckWords {
  readonly passing: string;
  readonly failing: string;
}

export function checkWords({ passing, failing }: CheckWords, issueCount: number): string {
  return issueCount === 0 ? passing : failing;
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
  useIssueTextVersion(plans);
  const flagged = planCoverage(plans, planId).rules.filter(
    (row) => row.issues.length > 0 && rules.includes(row.rule),
  );
  if (flagged.length === 0) return null;
  return (
    <ul className="plan-checks">
      {flagged.map(({ rule, failingLabel, issues }) => {
        const counts = issueTally(issues);
        return (
          <li
            key={rule}
            data-check={rule}
            data-check-errors={counts.errors}
            data-check-warnings={counts.warnings}
          >
            <span className={tallyClass(counts)}>{issueTallyText(counts)}</span> {failingLabel}
            <ul className="plan-issues">
              {issues.map((issue, i) => (
                <li key={i} data-rule={issue.rule} data-severity={issue.severity}>
                  <span className="plan-issue">{messageSoFar(issue)}</span>
                </li>
              ))}
            </ul>
          </li>
        );
      })}
    </ul>
  );
}
