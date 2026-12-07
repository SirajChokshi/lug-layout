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
    "usage: spec-seconds <report.json>... (each e2e shard's Playwright JSON report from one run)\n",
  );
  process.exit(1);
}
const milliseconds = new Map<string, number>();
for (const path of reports) {
  const report: Report = JSON.parse(readFileSync(path, "utf8"));
  for (const suite of report.suites) {
    const spec = basename(suite.file);
    milliseconds.set(spec, (milliseconds.get(spec) ?? 0) + suiteMilliseconds(suite));
  }
}
const seconds = Object.fromEntries(
  [...milliseconds]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([spec, spent]) => [spec, Math.round(spent / MILLISECONDS_PER_SECOND)]),
);
writeFileSync(SPEC_SECONDS_FILE, `${JSON.stringify(seconds, null, 2)}\n`);
process.stdout.write(
  `spec-seconds.json: ${milliseconds.size} spec files from ${reports.length} reports\n`,
);
