import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Commit } from "./attribution.ts";
import { parseScope, type Scope } from "./scope.ts";
import type { Change } from "./steps.ts";

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const OUTPUT_LIMIT_BYTES = 1 << 28;
const WORKFLOW_FILE = ".github/workflows/ci.yml";

export function output(command: string, args: ReadonlyArray<string>): string {
  return execFileSync(command, args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: OUTPUT_LIMIT_BYTES,
    stdio: ["ignore", "pipe", "inherit"],
  });
}

export function git(...args: ReadonlyArray<string>): string {
  return output("git", args).trim();
}

export function succeeds(command: string, args: ReadonlyArray<string>): boolean {
  return spawnSync(command, args, { cwd: REPO_ROOT, stdio: "ignore" }).status === 0;
}

export function isAncestor(ancestor: string, commit: string): boolean {
  return succeeds("git", ["merge-base", "--is-ancestor", ancestor, commit]);
}

export function treeOf(commit: string): string {
  return git("rev-parse", `${commit}^{tree}`);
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
      output("node", [
        "tools/asset-pipeline/src/run-scope/cli.ts",
        "--files",
        listed,
        "--workflow-before",
        before,
      ]),
    );
  } finally {
    rmSync(directory, { recursive: true });
  }
}

export function changeBetween(base: string, head: string): Change {
  const files = output("git", ["diff", "--name-only", "--no-renames", "-z", base, head])
    .split("\0")
    .filter((file) => file !== "");
  return { base, files, scope: runScope(files, base) };
}
