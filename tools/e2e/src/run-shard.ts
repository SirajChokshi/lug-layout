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

function playwrightTest(args: ReadonlyArray<string>): never {
  const { status, error } = spawnSync(PLAYWRIGHT, ["test", ...args], { stdio: "inherit" });
  if (error !== undefined) throw error;
  process.exit(status ?? 1);
}

function everyTest(): ReadonlyArray<string> {
  const listing = spawnSync(PLAYWRIGHT, ["test", "--list", "--reporter=json"], {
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

const args = process.argv.slice(2);
const shard = testShardFrom(process.env["E2E_SHARD"]);
if (shard === null) playwrightTest(args);
const tests = everyTest();
const inShard = testsInShard(tests, TEST_SECONDS, shard);
const testList = join(mkdtempSync(join(tmpdir(), "e2e-shard-")), "tests.txt");
writeFileSync(testList, `${inShard.join("\n")}\n`);
process.stderr.write(
  `E2E_SHARD ${shard.index}/${shard.count}: ${inShard.length} of ${tests.length} tests, dealt by their seconds in test-seconds.json\n`,
);
playwrightTest(["--test-list", testList, ...args]);
