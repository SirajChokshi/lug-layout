import type { Step } from "./steps.ts";

export interface StepResult {
  readonly id: string;
  readonly command: string;
  readonly exitCode: number;
  readonly seconds: number;
}

export interface Report {
  readonly version: 1;
  readonly head: string;
  readonly tree: string;
  readonly base: string;
  readonly steps: ReadonlyArray<StepResult>;
}

export interface Expected {
  readonly head: string;
  readonly tree: string;
  readonly base: string;
  readonly steps: ReadonlyArray<Step>;
}

const START = "<!-- verify-report:start -->";
const END = "<!-- verify-report:end -->";
const DATA = /<!-- verify-report-data (.*) -->/g;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStepResult(value: unknown): value is StepResult {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["command"] === "string" &&
    Number.isInteger(value["exitCode"]) &&
    typeof value["seconds"] === "number"
  );
}

function isReport(value: unknown): value is Report {
  return (
    isRecord(value) &&
    value["version"] === 1 &&
    typeof value["head"] === "string" &&
    typeof value["tree"] === "string" &&
    typeof value["base"] === "string" &&
    Array.isArray(value["steps"]) &&
    value["steps"].every(isStepResult)
  );
}

export function withoutReport(body: string): string {
  let rest = body;
  for (let start = rest.indexOf(START); start >= 0; start = rest.indexOf(START)) {
    const end = rest.indexOf(END, start);
    rest = rest.slice(0, start) + (end < 0 ? "" : rest.slice(end + END.length));
  }
  return rest.trimEnd();
}

export function withReport(
  body: string,
  report: Report,
  leftToMain: ReadonlyArray<string>,
): string {
  const seconds = report.steps.reduce((sum, step) => sum + step.seconds, 0);
  const rows = report.steps.map(
    ({ id, command, seconds: took }) => `| ${id} | \`${command}\` | ${Math.round(took)} s |`,
  );
  const later =
    leftToMain.length === 0
      ? []
      : [`Not run here, left to main's run: ${leftToMain.join(", ")}.`, ""];
  return [
    withoutReport(body),
    "",
    START,
    `### Verified on the author's machine`,
    "",
    `Commit \`${report.head.slice(0, 12)}\` on base \`${report.base.slice(0, 12)}\`: ${report.steps.length} steps passed in ${Math.round(seconds / 60)} min of step time.`,
    "",
    ...later,
    "<details><summary>Steps</summary>",
    "",
    "| Step | Command | Time |",
    "| --- | --- | --- |",
    ...rows,
    "",
    "</details>",
    "",
    `<!-- verify-report-data ${Buffer.from(JSON.stringify(report)).toString("base64")} -->`,
    END,
    "",
  ].join("\n");
}

export function readReport(body: string): Report | string {
  const found = [...body.matchAll(DATA)];
  if (found.length === 0) return "the PR description has no verify report";
  if (found.length > 1) return "the PR description has more than one verify report";
  try {
    const value: unknown = JSON.parse(Buffer.from(found[0]?.[1] ?? "", "base64").toString("utf8"));
    return isReport(value) ? value : "the verify report is malformed";
  } catch {
    return "the verify report is malformed";
  }
}

export function problems(report: Report, expected: Expected): ReadonlyArray<string> {
  const found: string[] = [];
  if (report.head !== expected.head) {
    found.push(`the report is for commit ${report.head}, but the PR's head is ${expected.head}`);
  }
  if (report.tree !== expected.tree) found.push("the report is for a different tree");
  if (report.base !== expected.base) {
    found.push(`the report was made on base ${report.base}, but the PR's is ${expected.base}`);
  }
  const results = new Map<string, StepResult>();
  for (const step of report.steps) {
    if (results.has(step.id)) found.push(`${step.id} is reported twice`);
    results.set(step.id, step);
    if (step.exitCode !== 0) found.push(`${step.id} exited with ${step.exitCode}`);
  }
  const wanted = new Set(expected.steps.map(({ id }) => id));
  for (const { id, command } of expected.steps) {
    const result = results.get(id);
    if (result === undefined) found.push(`${id} was not run`);
    else if (result.command !== command) {
      found.push(`${id} ran \`${result.command}\`, not \`${command}\``);
    }
  }
  for (const id of results.keys()) {
    if (!wanted.has(id)) found.push(`${id} is not a step this change needs`);
  }
  return found;
}
