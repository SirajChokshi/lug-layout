import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { reportTests, type Report } from "./report-tests.ts";
import type { TestSeconds } from "./test-shards.ts";

const COMMITTED = new URL("../test-seconds.json", import.meta.url);
const MILLISECONDS_PER_SECOND = 1000;
const MOST_OUTPUT_BYTES = 100_000;

function readSeconds(path: string | URL): TestSeconds {
  return JSON.parse(readFileSync(path, "utf8")) as TestSeconds;
}

export function shardSeconds(encoded: string | undefined): TestSeconds {
  const committed = readSeconds(COMMITTED);
  if (encoded === undefined || encoded === "") return committed;
  const cached = JSON.parse(
    gunzipSync(Buffer.from(encoded, "base64")).toString("utf8"),
  ) as TestSeconds;
  return { ...committed, ...cached };
}

function reportsIn(directory: string): ReadonlyArray<string> {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith("report.json"))
    .map((path) => join(directory, path))
    .toSorted();
}

function main(): void {
  const [command, first, second] = process.argv.slice(2);
  if (command === "select" && first !== undefined) {
    if (!existsSync(first)) return;
    const encoded = gzipSync(readFileSync(first)).toString("base64");
    if (encoded.length > MOST_OUTPUT_BYTES) {
      process.stderr.write(
        "The cached browser test times are too large to pass to the shards; using test-seconds.json\n",
      );
      return;
    }
    const output = process.env["GITHUB_OUTPUT"];
    if (output === undefined) throw new Error("GITHUB_OUTPUT is not set");
    appendFileSync(output, `seconds=${encoded}\n`);
    return;
  }
  if (command === "save" && first !== undefined && second !== undefined) {
    const reports = reportsIn(first);
    const measured = new Map<string, number>();
    const listed = new Set<string>();
    for (const path of reports) {
      const report = JSON.parse(readFileSync(path, "utf8")) as Report;
      for (const { id } of reportTests(report)) listed.add(id);
      for (const { id, milliseconds } of reportTests(report, true)) {
        measured.set(id, Math.round(milliseconds / MILLISECONDS_PER_SECOND));
      }
    }
    if (measured.size === 0) {
      process.stderr.write("No passed browser tests to record\n");
      return;
    }
    const previous = shardSeconds(process.env["E2E_TEST_SECONDS"]);
    const complete = process.env["E2E_RESULT"] === "success";
    const merged = new Map<string, number>();
    for (const [id, seconds] of Object.entries(previous)) {
      if (!complete || listed.has(id)) merged.set(id, seconds);
    }
    for (const [id, seconds] of measured) merged.set(id, seconds);
    mkdirSync(dirname(second), { recursive: true });
    writeFileSync(
      second,
      `${JSON.stringify(Object.fromEntries([...merged].toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))))}\n`,
    );
    process.stdout.write(
      `Recorded ${measured.size} browser test times from ${reports.length} reports; ${merged.size} in all\n`,
    );
    return;
  }
  throw new Error(
    "usage: test-seconds-cache.ts select <cached.json> | save <reports directory> <output.json>",
  );
}

if (process.argv[1] !== undefined && import.meta.filename === process.argv[1]) main();
