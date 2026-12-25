import { describe, expect, it } from "vitest";
import { problems, readReport, withReport, withoutReport, type Report } from "./report.ts";
import type { Step } from "./steps.ts";

const STEPS: ReadonlyArray<Step> = [
  { lane: "checks", id: "lint", command: "pnpm lint" },
  { lane: "rust-crates", id: "rust", command: "pnpm check:rust:crates" },
];
const REPORT: Report = {
  version: 2,
  head: "head",
  tree: "tree",
  base: "base",
  steps: STEPS.map(({ id, command }) => ({
    id,
    command,
    exitCode: 0,
    seconds: 1,
    inputs: "inputs",
    ranOn: "head",
  })),
};
const EXPECTED = {
  head: "head",
  tree: "tree",
  base: "base",
  steps: STEPS,
  inputsOf: () => "inputs",
};
const [LINT, RUST] = REPORT.steps;
if (LINT === undefined || RUST === undefined) throw new Error("the report has two steps");

describe("a verify report", () => {
  it("reads back from the PR description it was added to, once, however often it's posted", () => {
    const once = withReport("Why this change.", REPORT, ["every browser test"]);
    const twice = withReport(once, REPORT, []);
    expect(readReport(twice)).toEqual(REPORT);
    expect(withoutReport(twice)).toBe("Why this change.");
  });

  it("passes only the exact commit, tree and base it was made for", () => {
    expect(problems(REPORT, EXPECTED)).toEqual([]);
    for (const part of ["head", "tree", "base"] as const) {
      expect(problems(REPORT, { ...EXPECTED, [part]: "other" })).toHaveLength(1);
    }
  });

  it.each([
    ["skipped", [LINT]],
    ["failed", [LINT, { ...RUST, exitCode: 1 }]],
    ["replaced by another command", [LINT, { ...RUST, command: "true" }]],
    ["reported twice, whatever the second says", [LINT, RUST, RUST]],
    ["unknown", [LINT, RUST, { ...RUST, id: "extra" }]],
  ])("is refused when a step was %s", (_, steps) => {
    expect(problems({ ...REPORT, steps }, EXPECTED)).toHaveLength(1);
  });

  it("counts a result from an earlier commit only while the step's inputs are the same", () => {
    const steps = [LINT, { ...RUST, ranOn: "earlier" }];
    expect(problems({ ...REPORT, steps }, EXPECTED)).toEqual([]);
    expect(problems({ ...REPORT, steps }, { ...EXPECTED, inputsOf: () => "changed" })).toHaveLength(
      2,
    );
  });

  it("is refused when missing, duplicated or malformed", () => {
    const body = withReport("", REPORT, []);
    expect(readReport("no report")).toMatch(/no verify report/);
    expect(readReport(`${body}${body}`)).toMatch(/more than one/);
    expect(readReport("<!-- verify-report-data e30= -->")).toMatch(/malformed/);
    expect(readReport("<!-- verify-report-data ?? -->")).toMatch(/malformed/);
  });
});
