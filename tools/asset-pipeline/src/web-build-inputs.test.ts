import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LIBRARY_CONNECTORS_OUT } from "./library-connectors/assemble.ts";
import { SHADOW_LIBRARY_OUT } from "./shadow-library/assemble.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const turbo = join(repoRoot, "node_modules", ".bin", "turbo");
const WEB_BUILD = "@brr/web#build";
const WORKSPACE_FILES = [
  ":(glob)**/package.json",
  ":(glob)**/turbo.json",
  "pnpm-workspace.yaml",
  "pnpm-lock.yaml",
  ".gitignore",
];
const RECORD = "record.json";

interface DryRun {
  readonly tasks: ReadonlyArray<{ readonly taskId: string; readonly hash: string }>;
}

function workspaceCopy(): string {
  const root = mkdtempSync(join(tmpdir(), "brr-web-build-inputs-"));
  const files = execFileSync("git", ["ls-files", "-z", "--", ...WORKSPACE_FILES], {
    cwd: repoRoot,
    encoding: "utf8",
  })
    .split("\0")
    .filter((path) => path !== "");
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(repoRoot, file), join(root, file));
  }
  execFileSync("git", ["init"], { cwd: root, stdio: "ignore" });
  return root;
}

function webBuildHash(root: string): string {
  const dryRun = JSON.parse(
    execFileSync(turbo, ["run", "build", "--filter=@brr/web", "--dry=json", "--cache=local:r"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1" },
    }),
  ) as DryRun;
  const task = dryRun.tasks.find((candidate) => candidate.taskId === WEB_BUILD);
  if (task === undefined) throw new Error(`turbo planned no ${WEB_BUILD}`);
  return task.hash;
}

describe("web build inputs", () => {
  let workspace = "";
  beforeAll(() => {
    workspace = workspaceCopy();
  });
  afterAll(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  it.each([
    ["library-connectors", LIBRARY_CONNECTORS_OUT],
    ["shadow-library", SHADOW_LIBRARY_OUT],
  ])("hash what the %s command writes into the local build's public directory", (_, out) => {
    const directory = join(workspace, out);
    const without = webBuildHash(workspace);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, RECORD), "{}");
    const written = webBuildHash(workspace);
    writeFileSync(join(directory, RECORD), "[]");
    const rewritten = webBuildHash(workspace);
    rmSync(directory, { recursive: true });
    expect(written, "a new file changes the hash").not.toBe(without);
    expect(rewritten, "a rewritten file changes the hash").not.toBe(written);
    expect(webBuildHash(workspace), "removing the files restores the hash").toBe(without);
  });
});
