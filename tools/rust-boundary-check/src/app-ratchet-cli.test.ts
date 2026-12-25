import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const TOOL = "tools/rust-boundary-check";
const FROZEN = "crates/brick-compile/src/vehicle.rs";
const LARGE_FIXTURE_BYTES = 2 ** 21;
const roots: string[] = [];

function repository(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "app-ratchet-"));
  roots.push(root);
  cpSync(fileURLToPath(new URL(".", import.meta.url)), join(root, TOOL, "src"), {
    recursive: true,
  });
  write(root, files);
  git(root, ["init", "-q"]);
  git(root, ["add", "."]);
  git(root, ["-c", "user.name=test", "-c", "user.email=test@test", "commit", "-q", "-m", "base"]);
  return root;
}

function write(root: string, files: Record<string, string>): void {
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
}

function git(root: string, args: ReadonlyArray<string>): void {
  execFileSync("git", args, { cwd: root });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("app-ratchet-cli", () => {
  it("gives a verdict on a branch that adds a fixture larger than a megabyte", () => {
    const root = repository({
      [`${TOOL}/kernel-crates.json`]: JSON.stringify({
        kernel: [],
        other: ["brick-compile"],
        allowed: [],
        app: [],
        importer: ["brick-compile"],
        partNumbers: [],
      }),
      [`${TOOL}/app-ratchet.json`]: JSON.stringify({
        appLines: { "brick-compile": 1 },
        frozen: [FROZEN],
      }),
      [FROZEN]: "pub struct Vehicle;\n",
    });
    write(root, {
      "crates/brick-compile/tests/large.txt": "fixture line 01\n".repeat(LARGE_FIXTURE_BYTES / 16),
    });
    git(root, ["add", "."]);
    const verdict = execFileSync(
      process.execPath,
      [join(root, TOOL, "src/app-ratchet-cli.ts"), "--base", "HEAD"],
      { cwd: root, encoding: "utf8" },
    );
    expect(verdict).toContain("holds 1 frozen files and 1 lines of app code, none past HEAD");
  });
});
