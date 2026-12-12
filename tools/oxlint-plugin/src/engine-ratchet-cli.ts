import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  edgeCount,
  engineRuleScope,
  filesMoved,
  hasLintDirective,
  parseEngineRatchet,
  ratchetLoosening,
} from "./engine-ratchet.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const RATCHET = "tools/oxlint-plugin/engine-ratchet.json";
const MAIN = "origin/main";
const LINT_CONFIG = ".oxlintrc.json";

function git(args: ReadonlyArray<string>): string {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trim();
}

const { values } = parseArgs({ options: { base: { type: "string" } } });
const baseCommit =
  values.base === undefined
    ? git(["merge-base", "HEAD", MAIN])
    : git(["rev-parse", "--verify", `${values.base}^{commit}`]);
const baseLabel = values.base ?? `the merge base of HEAD and ${MAIN} (${baseCommit.slice(0, 9)})`;
const head = parseEngineRatchet(readFileSync(join(repoRoot, RATCHET), "utf8"), RATCHET);
const baseSpec = `${baseCommit}:${RATCHET}`;
if (spawnSync("git", ["cat-file", "-e", baseSpec], { cwd: repoRoot }).status !== 0) {
  process.stdout.write(`${baseLabel} has no ${RATCHET} to compare against\n`);
} else {
  const base = parseEngineRatchet(git(["show", baseSpec]), `${baseLabel}'s ${RATCHET}`);
  const renames = filesMoved(git(["diff", "--name-status", "-M", baseCommit]));
  const problems = ratchetLoosening(
    base,
    head,
    (path) => existsSync(join(repoRoot, path)),
    renames,
  );
  if (problems.length > 0) {
    process.stderr.write(
      `${RATCHET} only shrinks, but against ${baseLabel} it:\n${problems.map((problem) => `  - ${problem}\n`).join("")}Write new engine work in Rust (.cursor/rules/engine-in-rust.mdc).\n`,
    );
    process.exitCode = 1;
  } else {
    const lines = Object.values(head.files).reduce((sum, count) => sum + count, 0);
    process.stdout.write(
      `${RATCHET} holds ${Object.keys(head.files).length} TypeScript engine files (${lines} lines) and ${edgeCount(head)} engine imports, none past ${baseLabel}\n`,
    );
  }
}

const scope = engineRuleScope(JSON.parse(readFileSync(join(repoRoot, LINT_CONFIG), "utf8")));
const switchedOff = git(["ls-files", "--cached", "--others", "--exclude-standard"])
  .split("\n")
  .filter((path) => scope.some((glob) => glob.test(path)) && existsSync(join(repoRoot, path)))
  .filter((path) => hasLintDirective(readFileSync(join(repoRoot, path), "utf8")));
if (switchedOff.length > 0) {
  process.stderr.write(
    `A lint directive comment can switch the engine rules off, so none is allowed where they apply:\n${switchedOff.map((path) => `  - ${path}\n`).join("")}Remove it (.cursor/rules/engine-in-rust.mdc, .cursor/rules/no-comments.mdc).\n`,
  );
  process.exitCode = 1;
}
