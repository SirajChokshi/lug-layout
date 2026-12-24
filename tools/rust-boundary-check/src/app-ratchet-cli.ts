import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  parsePolicy,
  parseRatchet,
  POLICY_NAME,
  RATCHET_NAME,
  readPolicy,
  readRatchet,
} from "./policy.ts";
import { linesMovedOutOfFrozen, policyLoosening, ratchetLoosening } from "./ratchet.ts";
import { nonTestCode } from "./scan.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const MAIN = "origin/main";
const TEST_TARGET = /\/(?:tests|benches|examples)\//u;

function git(args: ReadonlyArray<string>): string {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trim();
}

function atBase(base: string, path: string): string | null {
  const spec = `${base}:${path}`;
  return spawnSync("git", ["cat-file", "-e", spec], { cwd: repoRoot }).status === 0
    ? git(["show", spec])
    : null;
}

function renamesSince(base: string): ReadonlyMap<string, string> {
  const renames = new Map<string, string>();
  for (const line of git(["diff", "--name-status", "-M", base]).split("\n")) {
    const [status = "", from, to] = line.split("\t");
    if (status.startsWith("R") && from !== undefined && to !== undefined) renames.set(from, to);
  }
  return renames;
}

const codeLines = new Map<string, ReadonlyArray<string>>();

function isCodeLine(path: string, line: number): boolean {
  const absolute = join(repoRoot, path);
  if (!path.endsWith(".rs") || TEST_TARGET.test(path) || !existsSync(absolute)) return false;
  const lines = codeLines.get(path) ?? nonTestCode(readFileSync(absolute, "utf8")).code.split("\n");
  codeLines.set(path, lines);
  return (lines[line - 1] ?? "").trim() !== "";
}

const { values } = parseArgs({ options: { base: { type: "string" } } });
const baseCommit =
  values.base === undefined
    ? git(["merge-base", "HEAD", MAIN])
    : git(["rev-parse", "--verify", `${values.base}^{commit}`]);
const baseLabel = values.base ?? `the merge base of HEAD and ${MAIN} (${baseCommit.slice(0, 9)})`;

const problems: string[] = [];
const basePolicy = atBase(baseCommit, POLICY_NAME);
if (basePolicy !== null) {
  const loosened = policyLoosening(
    parsePolicy(basePolicy, `${baseLabel}'s ${POLICY_NAME}`),
    readPolicy(),
  );
  problems.push(...loosened.map((problem) => `${POLICY_NAME} ${problem}`));
}
const baseRatchet = atBase(baseCommit, RATCHET_NAME);
const head = readRatchet();
if (baseRatchet === null) {
  process.stdout.write(`${baseLabel} has no ${RATCHET_NAME} to compare against\n`);
} else {
  const base = parseRatchet(baseRatchet, `${baseLabel}'s ${RATCHET_NAME}`);
  const loosened = ratchetLoosening(
    base,
    head,
    (path) => existsSync(join(repoRoot, path)),
    renamesSince(baseCommit),
  );
  problems.push(...loosened.map((problem) => `${RATCHET_NAME} ${problem}`));
  const frozen = new Set([...base.frozen, ...head.frozen]);
  const crates = [...new Set(base.frozen.map((path) => path.split("/").slice(0, 2).join("/")))];
  const untracked =
    crates.length === 0
      ? []
      : git(["ls-files", "--others", "--exclude-standard", "--", ...crates])
          .split("\n")
          .filter((path) => path !== "")
          .map((path) => {
            const lines = readFileSync(join(repoRoot, path), "utf8").split("\n");
            return [
              `+++ b/${path}`,
              `@@ -0,0 +1,${lines.length} @@`,
              ...lines.map((line) => `+${line}`),
            ];
          });
  const diff =
    crates.length === 0
      ? ""
      : [
          git([
            "diff",
            "--no-color",
            "--unified=0",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            "-M",
            baseCommit,
            "--",
            ...crates,
          ]),
          ...untracked.flat(),
        ].join("\n");
  for (const { path, lines } of linesMovedOutOfFrozen(diff, frozen, isCodeLine)) {
    problems.push(
      `moves ${lines} lines from frozen files into ${path}: frozen code leaves its crate only for a plugin crate, or goes`,
    );
  }
}
if (problems.length > 0) {
  process.stderr.write(
    `The core crate lists and the compiler's frozen app code only tighten, but against ${baseLabel}:\n${problems.map((problem) => `  - ${problem}\n`).join("")}Write new app code in a plugin crate (.cursor/rules/engine-in-rust.mdc).\n`,
  );
  process.exitCode = 1;
} else if (baseRatchet !== null) {
  const total = Object.values(head.appLines).reduce((sum, count) => sum + count, 0);
  process.stdout.write(
    `${RATCHET_NAME} holds ${head.frozen.length} frozen files and ${total} lines of app code, none past ${baseLabel}\n`,
  );
}
