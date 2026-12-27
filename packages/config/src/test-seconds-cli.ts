import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { measuredSeconds, type Report } from "./report-seconds.ts";

const FILE_SECONDS = "test-seconds.json";
const UNIT_SECONDS = "test-unit-seconds.json";
const UNITS_FROM_SECONDS = 30;

const reports = process.argv.slice(2);
if (reports.length === 0) {
  process.stderr.write(
    `usage: test-seconds <report.json>... (run in a package: the reports of vitest run --reporter=json for its whole suite, one per shard, from one run or more; a test takes the median over the runs)\n`,
  );
  process.exitCode = 1;
} else {
  const { files, units } = measuredSeconds(
    reports.map((path): Report => JSON.parse(readFileSync(path, "utf8"))),
    resolve(),
    UNITS_FROM_SECONDS,
  );
  writeFileSync(FILE_SECONDS, `${JSON.stringify(files, null, 2)}\n`);
  writeFileSync(UNIT_SECONDS, `${JSON.stringify(units, null, 2)}\n`);
  process.stdout.write(
    `${FILE_SECONDS}: ${Object.keys(files).length} files; ${UNIT_SECONDS}: the top-level tests of the ${Object.keys(units).length} files of ${UNITS_FROM_SECONDS} s or more, from ${reports.length} reports\n`,
  );
}
