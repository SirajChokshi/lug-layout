import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  isRecord,
  parseRatchet,
  POLICY_NAME,
  RATCHET_NAME,
  readPolicy,
  readRatchet,
} from "./policy.ts";
import { policyLoosening, ratchetLoosening } from "./ratchet.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const MAIN = "origin/main";

function git(args: ReadonlyArray<string>): string {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trim();
}

function atBase(base: string, path: string): string | null {
  const spec = `${base}:${path}`;
  return spawnSync("git", ["cat-file", "-e", spec], { cwd: repoRoot }).status === 0
    ? git(["show", spec])
    : null;
}

function crateList(text: string, key: string): ReadonlyArray<string> {
  const value: unknown = JSON.parse(text);
  const list: unknown = isRecord(value) ? value[key] : undefined;
  return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
}

function renamesSince(base: string): ReadonlyMap<string, string> {
  const renames = new Map<string, string>();
  for (const line of git(["diff", "--name-status", "-M", base]).split("\n")) {
    const [status = "", from, to] = line.split("\t");
    if (status.startsWith("R") && from !== undefined && to !== undefined) renames.set(from, to);
  }
  return renames;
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
  const base = {
    kernel: crateList(basePolicy, "kernel"),
    importer: crateList(basePolicy, "importer"),
  };
  problems.push(
    ...policyLoosening(base, readPolicy()).map((problem) => `${POLICY_NAME} ${problem}`),
  );
}
const baseRatchet = atBase(baseCommit, RATCHET_NAME);
if (baseRatchet === null) {
  process.stdout.write(`${baseLabel} has no ${RATCHET_NAME} to compare against\n`);
} else {
  const loosened = ratchetLoosening(
    parseRatchet(baseRatchet, `${baseLabel}'s ${RATCHET_NAME}`),
    readRatchet(),
    (path) => existsSync(join(repoRoot, path)),
    renamesSince(baseCommit),
  );
  problems.push(...loosened.map((problem) => `${RATCHET_NAME} ${problem}`));
}
if (problems.length > 0) {
  process.stderr.write(
    `The core crate lists and the compiler's frozen app code only tighten, but against ${baseLabel}:\n${problems.map((problem) => `  - ${problem}\n`).join("")}Write new app code in a plugin crate (.cursor/rules/engine-in-rust.mdc).\n`,
  );
  process.exitCode = 1;
} else if (baseRatchet !== null) {
  const head = readRatchet();
  const lines = Object.values(head.files).reduce((sum, count) => sum + count, 0);
  process.stdout.write(
    `${RATCHET_NAME} freezes ${Object.keys(head.files).length} files of the compiler's app code (${lines} lines), none past ${baseLabel}\n`,
  );
}
