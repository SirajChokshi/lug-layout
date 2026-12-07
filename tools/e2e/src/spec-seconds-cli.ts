import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

interface ReportResult {
  readonly duration: number;
}

interface ReportSpec {
  readonly tests: ReadonlyArray<{ readonly results: ReadonlyArray<ReportResult> }>;
}

interface ReportSuite {
  readonly file: string;
  readonly specs?: ReadonlyArray<ReportSpec>;
  readonly suites?: ReadonlyArray<ReportSuite>;
}

interface Report {
  readonly suites: ReadonlyArray<ReportSuite>;
}

const SPEC_SECONDS_FILE = new URL("../spec-seconds.json", import.meta.url);
const MILLISECONDS_PER_SECOND = 1000;

function median(values: ReadonlyArray<number>): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function suiteMilliseconds(suite: ReportSuite): number {
  const own = (suite.specs ?? []).flatMap(({ tests }) =>
    tests.flatMap(({ results }) => results.map(({ duration }) => duration)),
  );
  return (
    own.reduce((sum, duration) => sum + duration, 0) +
    (suite.suites ?? []).reduce((sum, child) => sum + suiteMilliseconds(child), 0)
  );
}

const reports = process.argv.slice(2);
if (reports.length === 0) {
  process.stderr.write(
    "usage: spec-seconds <report.json>... (every e2e shard's Playwright JSON report from one run or more; a spec takes the median over the runs)\n",
  );
  process.exit(1);
}
const runsOfSpec = new Map<string, number[]>();
for (const path of reports) {
  const report: Report = JSON.parse(readFileSync(path, "utf8"));
  const inThisReport = new Map<string, number>();
  for (const suite of report.suites) {
    const spec = basename(suite.file);
    inThisReport.set(spec, (inThisReport.get(spec) ?? 0) + suiteMilliseconds(suite));
  }
  for (const [spec, spent] of inThisReport) {
    runsOfSpec.set(spec, [...(runsOfSpec.get(spec) ?? []), spent]);
  }
}
const seconds = Object.fromEntries(
  [...runsOfSpec]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([spec, runs]) => [spec, Math.round(median(runs) / MILLISECONDS_PER_SECOND)]),
);
writeFileSync(SPEC_SECONDS_FILE, `${JSON.stringify(seconds, null, 2)}\n`);
process.stdout.write(
  `spec-seconds.json: ${runsOfSpec.size} spec files from ${reports.length} reports\n`,
);
