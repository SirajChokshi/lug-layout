import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const FIXTURE = fileURLToPath(new URL("../test-shard-fixture/", import.meta.url));
const VITEST_BIN = join(
  dirname(createRequire(import.meta.url).resolve("vitest/package.json")),
  "vitest.mjs",
);
const SHARD_COUNT = 3;
const TOP_LEVEL_TEST = "top-level test ";
const SLOWEST_TEST = "top-level test 1";
const BLOCK = "a block whose tests share state ";
const FIXTURE_RUNS_TIMEOUT_MS = 60_000;

interface FixtureRun {
  readonly status: number | null;
  readonly stderr: string;
  readonly outcomes: ReadonlyArray<readonly [name: string, status: string]>;
}

interface JsonReport {
  readonly testResults: ReadonlyArray<{
    readonly assertionResults: ReadonlyArray<{
      readonly fullName: string;
      readonly status: string;
    }>;
  }>;
}

function parsedReport(file: string): JsonReport | null {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function runFixture(testShard: string | null): FixtureRun {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST")),
  );
  if (testShard !== null) env["TEST_SHARD"] = testShard;
  const reports = mkdtempSync(join(tmpdir(), "test-shard-"));
  const reportFile = join(reports, "report.json");
  try {
    const run = spawnSync(
      process.execPath,
      [VITEST_BIN, "run", "--reporter=json", `--outputFile=${reportFile}`],
      { cwd: FIXTURE, env, encoding: "utf8" },
    );
    const report: JsonReport | null =
      run.status === 0 || run.status === 1 ? parsedReport(reportFile) : null;
    return {
      status: run.status,
      stderr: run.stderr,
      outcomes: (report?.testResults ?? []).flatMap(({ assertionResults }) =>
        assertionResults.map(({ fullName, status }) => [fullName, status] as const),
      ),
    };
  } finally {
    rmSync(reports, { recursive: true, force: true });
  }
}

function passes(outcomes: FixtureRun["outcomes"], name: string): number {
  return outcomes.filter(([each, status]) => each === name && status === "passed").length;
}

describe("TEST_SHARD", () => {
  it(
    "runs each test of every project in exactly one shard, deals the top-level tests of a file split into parts by their measured seconds so the slowest has a part to itself, keeps a top-level block's tests together, and runs every test once without it",
    () => {
      const whole = runFixture(null);
      const shards = Array.from({ length: SHARD_COUNT }, (_, at) =>
        runFixture(`${at + 1}/${SHARD_COUNT}`),
      );
      const names = [...new Set(whole.outcomes.map(([name]) => name))];
      const sharded = shards.flatMap(({ outcomes }) => outcomes);

      expect({
        wholeNotOnce: names.filter((name) => passes(whole.outcomes, name) !== 1),
        exits: [whole, ...shards].map(({ status }) => status),
        tests: names.length,
        notOnce: names.filter((name) => passes(sharded, name) !== 1),
        notSkipped: sharded.filter(([, status]) => status !== "passed" && status !== "skipped"),
        shardsSplittingAFile: shards.filter(({ outcomes }) =>
          outcomes.some(([name, status]) => name.startsWith(TOP_LEVEL_TEST) && status === "passed"),
        ).length,
        besideTheSlowest: shards
          .filter(({ outcomes }) => passes(outcomes, SLOWEST_TEST) === 1)
          .flatMap(({ outcomes }) =>
            outcomes.flatMap(([name, status]) =>
              status === "passed" &&
              name !== SLOWEST_TEST &&
              (name.startsWith(TOP_LEVEL_TEST) || name.startsWith(BLOCK))
                ? [name]
                : [],
            ),
          ),
        blockSplit: shards.filter(
          ({ outcomes }) =>
            new Set(outcomes.flatMap(([name, status]) => (name.startsWith(BLOCK) ? [status] : [])))
              .size > 1,
        ).length,
      }).toEqual({
        wholeNotOnce: [],
        exits: [0, 0, 0, 0],
        tests: 10,
        notOnce: [],
        notSkipped: [],
        shardsSplittingAFile: SHARD_COUNT,
        besideTheSlowest: [],
        blockSplit: 0,
      });
    },
    FIXTURE_RUNS_TIMEOUT_MS,
  );

  it(
    "refuses a shard outside its count instead of running nothing",
    () => {
      const outside = runFixture(`${SHARD_COUNT + 1}/${SHARD_COUNT}`);

      expect({
        status: outside.status,
        says: outside.stderr.includes("TEST_SHARD is 4/3"),
      }).toEqual({ status: 1, says: true });
    },
    FIXTURE_RUNS_TIMEOUT_MS,
  );
});
