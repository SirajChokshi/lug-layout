import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { protocolAdvanceProblem, wirePin, type ReadWireFile } from "./protocol-advance.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const MAIN = "origin/main";
const SHOW_BUFFER_BYTES = 256 * 1024 * 1024;

function git(args: ReadonlyArray<string>): string {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trim();
}

function commitOf(revision: string): string {
  return git(["rev-parse", "--verify", `${revision}^{commit}`]);
}

function atCommit(commit: string): ReadWireFile {
  return (path) => {
    const spec = `${commit}:${path}`;
    if (spawnSync("git", ["cat-file", "-e", spec], { cwd: repoRoot }).status !== 0) return null;
    return execFileSync("git", ["show", "--no-textconv", spec], {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: SHOW_BUFFER_BYTES,
    });
  };
}

function inWorkingTree(path: string): string | null {
  const file = join(repoRoot, path);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

function contains(commit: string, ancestor: string): boolean {
  return (
    spawnSync("git", ["merge-base", "--is-ancestor", ancestor, commit], { cwd: repoRoot })
      .status === 0
  );
}

const { values } = parseArgs({
  options: {
    base: { type: "string" },
    head: { type: "string" },
  },
});
const headCommit = commitOf(values.head ?? "HEAD");
const headLabel = values.head ?? "the working tree";
const baseCommit =
  values.base === undefined ? git(["merge-base", headCommit, MAIN]) : commitOf(values.base);
const baseLabel =
  values.base ??
  `the merge base of ${values.head ?? "HEAD"} and ${MAIN} (${baseCommit.slice(0, 9)})`;
const base = wirePin(atCommit(baseCommit), baseLabel);
const head = wirePin(values.head === undefined ? inWorkingTree : atCommit(headCommit), headLabel);
if (head === null) throw new Error(`${headLabel} has no compiler protocol table and wire corpus`);
if (base === null) {
  process.stdout.write(
    `${baseLabel} has no compiler protocol table and wire corpus to compare; ${headLabel} speaks protocol ${head.version}\n`,
  );
} else {
  const problem = protocolAdvanceProblem(base, head, {
    headHasBase: contains(headCommit, baseCommit),
  });
  if (problem !== null) {
    process.stderr.write(`${headLabel} against ${baseLabel}: ${problem}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(
      head.version === base.version
        ? `${headLabel} keeps protocol ${head.version} with the wire ${baseLabel} pins at it\n`
        : `${headLabel} speaks protocol ${head.version}, past ${baseLabel}'s ${base.version}\n`,
    );
  }
}
