import { readFileSync, writeFileSync } from "node:fs";
import { reportTests, type Report } from "./report-tests.ts";
import { median } from "./test-shards.ts";

const TEST_SECONDS_FILE = new URL("../test-seconds.json", import.meta.url);
const MILLISECONDS_PER_SECOND = 1000;

const reports = process.argv.slice(2);
if (reports.length === 0) {
  process.stderr.write(
    "usage: test-seconds <report.json>... (every e2e shard's Playwright JSON report from one run or more; a test takes the median over the runs)\n",
  );
  process.exit(1);
}
const runsOfTest = new Map<string, number[]>();
for (const path of reports) {
  const report: Report = JSON.parse(readFileSync(path, "utf8"));
  for (const { id, milliseconds } of reportTests(report)) {
    runsOfTest.set(id, [...(runsOfTest.get(id) ?? []), milliseconds]);
  }
}
const seconds = Object.fromEntries(
  [...runsOfTest]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([test, runs]) => [test, Math.round((median(runs) ?? 0) / MILLISECONDS_PER_SECOND)]),
);
writeFileSync(TEST_SECONDS_FILE, `${JSON.stringify(seconds, null, 2)}\n`);
process.stdout.write(
  `test-seconds.json: ${runsOfTest.size} tests from ${reports.length} reports\n`,
);
