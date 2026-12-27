import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { output, REPO_ROOT } from "./git.ts";

const CLI = "tools/verify/src/cli.ts";
const READ_BY_THE_CLI = [
  "tools/verify/src",
  "tools/verify/package-seconds.json",
  "tools/e2e/test-seconds.json",
  "packages/client/test-seconds.json",
];
const REFUSAL = "the working tree has uncommitted or untracked files before the lane";
const PARENT_COMMIT = "HEAD^1";

let checkout: string;

function git(...args: ReadonlyArray<string>): void {
  output("git", args, checkout);
}

beforeEach(() => {
  checkout = mkdtempSync(join(tmpdir(), "verify-lane-"));
  for (const path of READ_BY_THE_CLI) {
    cpSync(join(REPO_ROOT, path), join(checkout, path), { recursive: true });
  }
  writeFileSync(join(checkout, ".gitignore"), "built\n");
  writeFileSync(join(checkout, "notes.txt"), "first\n");
  git("init", "--quiet", "--initial-branch", "main");
  git("config", "user.name", "Builder");
  git("config", "user.email", "builder@example.com");
  git("config", "commit.gpgsign", "false");
  git("config", "core.hooksPath", "/dev/null");
  git("add", "--all");
  git("commit", "--quiet", "--message", "start");
});

afterEach(() => rmSync(checkout, { recursive: true }));

function laneOutcome(): string {
  const { stderr } = spawnSync("node", [CLI, "lane", "lint"], { cwd: checkout, encoding: "utf8" });
  if (stderr.includes(REFUSAL)) return "refused";
  return stderr.includes(PARENT_COMMIT) ? "went on to read the change" : stderr;
}

it("runs no lane, and so reports no earlier pass, while a file differs from the commit or isn't in it, but lets a file git ignores be", () => {
  const committed = laneOutcome();
  writeFileSync(join(checkout, "built"), "left by a build\n");
  const afterABuild = laneOutcome();
  writeFileSync(join(checkout, "new.test.ts"), "not committed\n");
  const withANewFile = laneOutcome();
  rmSync(join(checkout, "new.test.ts"));
  writeFileSync(join(checkout, "notes.txt"), "second\n");
  const withAnEdit = laneOutcome();

  expect({ committed, afterABuild, withANewFile, withAnEdit }).toEqual({
    committed: "went on to read the change",
    afterABuild: "went on to read the change",
    withANewFile: "refused",
    withAnEdit: "refused",
  });
}, 60_000);
