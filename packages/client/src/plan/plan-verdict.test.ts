import type { IssueSeverity, PlanIssue, PlanRuleId } from "@brr/domain";
import { expect, it } from "vitest";
import { blockingIssueCount } from "./plan-verdict.ts";

const PLAN = "plan-1";

function issueOf(rule: PlanRuleId, severity: IssueSeverity): PlanIssue {
  return {
    rule,
    severity,
    placements: [],
    message: "",
    overhangMm: 0,
    overhangShownMm: 0,
    nearestTableMm: 0,
    entirelyOffTables: false,
    offTableMm2: 0,
  };
}

it("counts only a plan's errors, not its warnings, as keeping it from being buildable as planned", () => {
  const issues = [issueOf("trackReversing", "error"), issueOf("trackOpenEnd", "warning")];

  expect(blockingIssueCount({ issues: () => issues }, PLAN)).toBe(1);
});
