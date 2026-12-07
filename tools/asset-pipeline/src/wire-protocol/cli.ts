import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { protocolAdvanceProblem, wirePin, type ReadWireFile } from "./protocol-advance.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const DEFAULT_BASE = "origin/main";
const SHOW_BUFFER_BYTES = 256 * 1024 * 1024;

function commitOf(revision: string): string {
  return execFileSync("git", ["rev-parse", "--verify", `${revision}^{commit}`], {
    cwd: repoRoot,
    encoding: "utf8",
  }).trim();
}

function atCommit(commit: string): ReadWireFile {
  return (path) => {
    const spec = `${commit}:${path}`;
    if (spawnSync("git", ["cat-file", "-e", spec], { cwd: repoRoot }).status !== 0) return null;
    return execFileSync("git", ["show", spec], {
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

const { values } = parseArgs({
  options: {
    base: { type: "string", default: DEFAULT_BASE },
    head: { type: "string" },
  },
});
const baseRevision = values.base ?? DEFAULT_BASE;
const base = wirePin(atCommit(commitOf(baseRevision)), baseRevision);
const headLabel = values.head ?? "the working tree";
const head = wirePin(
  values.head === undefined ? inWorkingTree : atCommit(commitOf(values.head)),
  headLabel,
);
if (head === null) throw new Error(`${headLabel} has no compiler protocol table and wire corpus`);
if (base === null) {
  process.stdout.write(
    `${baseRevision} has no compiler protocol table and wire corpus to compare; ${headLabel} speaks protocol ${head.version}\n`,
  );
} else {
  const problem = protocolAdvanceProblem(base, head);
  if (problem !== null) {
    process.stderr.write(`${headLabel} against ${baseRevision}: ${problem}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(
      head.version === base.version
        ? `${headLabel} keeps protocol ${head.version} with the wire ${baseRevision} pins at it\n`
        : `${headLabel} speaks protocol ${head.version}, past ${baseRevision}'s ${base.version}\n`,
    );
  }
}
