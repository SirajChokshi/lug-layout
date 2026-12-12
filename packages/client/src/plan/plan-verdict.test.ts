import type { IssueSeverity, PlanIssue, PlanRuleId } from "@brr/domain";
import { expect, it } from "vitest";
import { blockingIssueCount } from "./plan-verdict.ts";

const PLAN = "plan-1";

const KINDS: ReadonlyArray<readonly [string, PlanRuleId, IssueSeverity]> = [
  ["a placement off the tables", "fit", "error"],
  ["an open end", "trackOpenEnd", "error"],
  ["track ends that meet without joining", "trackJoin", "error"],
  ["track crossing a seam off a module edge", "trackSeam", "error"],
  ["a plan that couldn't be checked", "unchecked", "error"],
  ["a dead-end siding", "trackOpenEnd", "warning"],
  ["track the plan can't certify", "trackUnverified", "error"],
  ["track whose ends the plan can't identify", "trackUnidentified", "error"],
  ["a reversing loop", "trackReversing", "error"],
  ["parts with no Rebrickable or BrickLink id", "bomMapping", "warning"],
];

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

it("counts only a plan's errors as keeping it from being buildable as planned: uncertified, unidentified and reversing track block as errors, while a dead-end siding and unmapped parts, as warnings, don't", () => {
  const blocking = KINDS.map(([kind, rule, severity]) => [
    kind,
    blockingIssueCount({ issues: () => [issueOf(rule, severity)] }, PLAN),
  ]);
  const all = blockingIssueCount(
    { issues: () => KINDS.map(([, rule, severity]) => issueOf(rule, severity)) },
    PLAN,
  );

  expect(blocking).toEqual([
    ["a placement off the tables", 1],
    ["an open end", 1],
    ["track ends that meet without joining", 1],
    ["track crossing a seam off a module edge", 1],
    ["a plan that couldn't be checked", 1],
    ["a dead-end siding", 0],
    ["track the plan can't certify", 1],
    ["track whose ends the plan can't identify", 1],
    ["a reversing loop", 1],
    ["parts with no Rebrickable or BrickLink id", 0],
  ]);
  expect(all).toBe(8);
});
