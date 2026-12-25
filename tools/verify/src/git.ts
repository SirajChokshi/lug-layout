import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Commit } from "./attribution.ts";
import { parseScope, type Scope } from "./scope.ts";
import type { Change, Step } from "./steps.ts";

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const OUTPUT_LIMIT_BYTES = 1 << 28;
const RUN_SCOPE_CLI = "tools/asset-pipeline/src/run-scope/cli.ts";
const SPEC_DIRECTORY = "tools/e2e/tests";
const WORKFLOW_FILE = ".github/workflows/ci.yml";

export function output(command: string, args: ReadonlyArray<string>, cwd = REPO_ROOT): string {
  return execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: OUTPUT_LIMIT_BYTES,
    stdio: ["ignore", "pipe", "inherit"],
  });
}

export function git(...args: ReadonlyArray<string>): string {
  return output("git", args).trim();
}

export function succeeds(command: string, args: ReadonlyArray<string>, cwd = REPO_ROOT): boolean {
  return spawnSync(command, args, { cwd, stdio: "ignore" }).status === 0;
}

export function fetchCommit(commit: string, repository = REPO_ROOT): void {
  if (succeeds("git", ["cat-file", "-e", `${commit}^{tree}`], repository)) return;
  output("git", ["fetch", "--quiet", "--no-tags", "--depth=1", "origin", commit], repository);
}

export function isAncestor(ancestor: string, commit: string, repository = REPO_ROOT): boolean {
  return succeeds("git", ["merge-base", "--is-ancestor", ancestor, commit], repository);
}

export function commitsOutside(
  head: string,
  base: string,
  repository = REPO_ROOT,
): ReadonlyArray<string> {
  return output("git", ["rev-list", head, "--not", base], repository)
    .split("\n")
    .filter((commit) => commit !== "");
}

export function treeOf(commit: string, repository = REPO_ROOT): string {
  return output("git", ["rev-parse", `${commit}^{tree}`], repository).trim();
}

export function mergedTree(ours: string, theirs: string, repository = REPO_ROOT): string | null {
  const merge = spawnSync("git", ["merge-tree", "--write-tree", "--no-messages", ours, theirs], {
    cwd: repository,
    encoding: "utf8",
  });
  if (merge.status === 0) return merge.stdout.trim();
  if (merge.status === 1) return null;
  throw new Error(`git merge-tree ${ours} ${theirs} failed: ${merge.stderr}`);
}

export function filesChanged(from: string, to: string): ReadonlyArray<string> {
  return output("git", ["diff", "--name-only", "--no-renames", "-z", from, to])
    .split("\0")
    .filter((file) => file !== "");
}

export function commitOf(
  tree: string,
  parents: ReadonlyArray<string>,
  paragraphs: ReadonlyArray<string>,
  repository = REPO_ROOT,
): string {
  const args = [
    "commit-tree",
    tree,
    ...parents.flatMap((parent) => ["-p", parent]),
    ...paragraphs.flatMap((paragraph) => ["-m", paragraph]),
  ];
  return output("git", args, repository).trim();
}

export function commitsBetween(base: string, head: string): ReadonlyArray<Commit> {
  const format = "%H%x1f%an <%ae>%x1f%cn <%ce>%x1f%B%x1e";
  return output("git", ["log", `--format=${format}`, `${base}..${head}`])
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map((entry) => {
      const [sha = "", author = "", committer = "", message = ""] = entry.split("\x1f");
      return { sha, people: [author, committer], message };
    });
}

function runScope(files: ReadonlyArray<string>, base: string): Scope {
  const directory = mkdtempSync(join(tmpdir(), "verify-scope-"));
  try {
    const listed = join(directory, "files");
    const before = join(directory, "ci.yml");
    writeFileSync(listed, `${files.join("\n")}\n`);
    writeFileSync(before, output("git", ["show", `${base}:${WORKFLOW_FILE}`]));
    return parseScope(
      output("node", [RUN_SCOPE_CLI, "--files", listed, "--workflow-before", before]),
    );
  } finally {
    rmSync(directory, { recursive: true });
  }
}

function specsAt(commit: string): ReadonlyArray<string> {
  return output("git", ["ls-tree", "--name-only", commit, `${SPEC_DIRECTORY}/`])
    .split("\n")
    .filter((file) => file.endsWith(".spec.ts"))
    .map((file) => file.slice(SPEC_DIRECTORY.length + 1));
}

export function inputHashes(commit: string): (step: Step) => string {
  const entries = new Map(
    output("git", ["ls-tree", "-r", "-z", commit])
      .split("\0")
      .filter((entry) => entry !== "")
      .map((entry) => [entry.slice(entry.indexOf("\t") + 1), entry] as const),
  );
  const directory = mkdtempSync(join(tmpdir(), "verify-inputs-"));
  let byCheck: Readonly<Record<string, ReadonlyArray<string>>>;
  try {
    const listed = join(directory, "files");
    writeFileSync(listed, `${[...entries.keys()].join("\n")}\n`);
    byCheck = JSON.parse(output("node", [RUN_SCOPE_CLI, "--by-check", listed])) as typeof byCheck;
  } finally {
    rmSync(directory, { recursive: true });
  }
  const whole = `tree ${treeOf(commit)}`;
  return ({ readBy }) => {
    if (readBy === undefined) return whole;
    const files = byCheck[readBy];
    if (files === undefined) throw new Error(`run-scope lists no files for ${readBy}`);
    const hash = createHash("sha256");
    for (const file of files) hash.update(`${entries.get(file)}\0`);
    return `${readBy} ${hash.digest("hex")}`;
  };
}

function scopeOfMainsRun(): Scope {
  return parseScope(output("node", [RUN_SCOPE_CLI]));
}

export function changeBetween(base: string, head: string, whole = false): Change {
  const files = filesChanged(base, head);
  const scope = whole ? scopeOfMainsRun() : runScope(files, base);
  return { base, files, scope, specs: specsAt(head), whole };
}
