import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reportTests, type Report } from "./report-tests.ts";
import { testShardFrom, testsInShard, type TestSeconds } from "./test-shards.ts";

const PLAYWRIGHT = "playwright";
const LISTING_BUFFER_BYTES = 256 * 1024 * 1024;
const TEST_SECONDS: TestSeconds = JSON.parse(
  readFileSync(new URL("../test-seconds.json", import.meta.url), "utf8"),
);

function playwrightStatus(args: ReadonlyArray<string>): number {
  const { status, error } = spawnSync(PLAYWRIGHT, ["test", ...args], { stdio: "inherit" });
  if (error !== undefined) throw error;
  return status ?? 1;
}

function playwrightTest(args: ReadonlyArray<string>): never {
  if (!process.env["CI"]) process.exit(playwrightStatus(args));
  const status = playwrightStatus([...args, "--trace=off"]);
  if (status === 0) process.exit(0);
  process.stderr.write(
    "Running the failed tests once more, only to record their traces; this run has failed whatever they do\n",
  );
  playwrightStatus([...args, "--last-failed", "--trace=on"]);
  process.exit(status);
}

function listedTests(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const listing = spawnSync(PLAYWRIGHT, ["test", "--list", "--reporter=json", ...args], {
    encoding: "utf8",
    maxBuffer: LISTING_BUFFER_BYTES,
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (listing.error !== undefined) throw listing.error;
  if (listing.status !== 0) {
    throw new Error(`playwright test --list exited with ${listing.status ?? listing.signal}`);
  }
  const report: Report = JSON.parse(listing.stdout);
  return reportTests(report).map(({ id }) => id);
}

function refuseUnlike(dealt: ReadonlyArray<string>, selected: ReadonlyArray<string>): void {
  const wanted = new Set(dealt);
  const got = new Set(selected);
  const missing = dealt.filter((test) => !got.has(test));
  const extra = selected.filter((test) => !wanted.has(test));
  if (missing.length === 0 && extra.length === 0 && selected.length === dealt.length) return;
  throw new Error(
    [
      `--test-list selects ${selected.length} tests, not the ${dealt.length} this shard was dealt`,
      ...missing.map((test) => `  dealt but not selected: ${JSON.stringify(test)}`),
      ...extra.map((test) => `  selected but not dealt: ${JSON.stringify(test)}`),
    ].join("\n"),
  );
}

const args = process.argv.slice(2);
const options = args.filter((arg) => arg.startsWith("-"));
const specs = args.filter((arg) => !arg.startsWith("-"));
const shard = testShardFrom(process.env["E2E_SHARD"]);
if (shard === null) playwrightTest(args);
const tests = listedTests(specs);
const inShard = testsInShard(tests, TEST_SECONDS, shard);
const testList = join(mkdtempSync(join(tmpdir(), "e2e-shard-")), "tests.txt");
writeFileSync(testList, `${inShard.join("\n")}\n`);
refuseUnlike(inShard, listedTests(["--test-list", testList]));
const current = new Set(tests);
const unmeasured = tests.filter((test) => TEST_SECONDS[test] === undefined).length;
const stale =
  specs.length > 0 ? 0 : Object.keys(TEST_SECONDS).filter((test) => !current.has(test)).length;
process.stderr.write(
  `E2E_SHARD ${shard.index}/${shard.count}: ${inShard.length} of ${tests.length} tests, dealt by their seconds in test-seconds.json; ${unmeasured} of the ${tests.length} have no entry there and were dealt at the median, and ${stale} of its entries name no test\n`,
);
playwrightTest(["--test-list", testList, ...options]);
