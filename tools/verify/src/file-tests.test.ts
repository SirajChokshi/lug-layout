import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { fileTests } from "./file-tests.ts";
import { output } from "./git.ts";

const WORKSPACE = [
  { name: "@example/checks", directory: "tools/checks", uses: [] },
  { name: "@example/shared", directory: "packages/shared", uses: [] },
  { name: "@example/other", directory: "packages/other", uses: [] },
];

let root: string;

function write(path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "verify-file-tests-"));
  for (const { name, directory } of WORKSPACE) {
    write(
      `${directory}/package.json`,
      JSON.stringify({
        name,
        scripts: { test: "vitest run" },
        exports: { ".": "./src/index.ts" },
      }),
    );
  }
  const files = {
    ".github/workflows/release.yml": "name: Release\n",
    ".github/actions/prepare/action.yml": "name: Prepare\n",
    "docs/guide.md": "Guide\n",
    "packages/shared/src/index.ts": 'export const WORKFLOW = ".github/workflows/release.yml";\n',
    "tools/checks/src/indirect.test.ts":
      'import { WORKFLOW } from "@example/shared";\nreadFileSync(WORKFLOW);\n',
    "tools/checks/src/relative.test.ts":
      'const action = new URL("../../../.github/actions/prepare/action.yml", import.meta.url);\n',
    "tools/checks/src/joined.test.ts":
      'const actions = readdirSync(join(root, ".github", "actions"));\n',
    "packages/other/src/document.test.ts": 'readFileSync(join(root, "docs/guide.md"));\n',
    "packages/other/src/unrelated.test.ts":
      'import type { WORKFLOW } from "@example/shared";\nreadFileSync("packages/other/local.txt");\n',
    "packages/other/local.txt": "local\n",
    "packages/other/src/imports.test.ts":
      'import "../../shared/src/plain.ts";\nconst prefixes = ["./", "../"];\n',
    "packages/shared/src/plain.ts": "export const value = 1;\n",
    "packages/shared/data.json": "{}\n",
    "packages/other/src/data.test.ts":
      'import data from "../../shared/data.json" with { type: "json" };\n',
    "crates/example/lib.rs": "",
    "packages/other/src/crates.test.ts": 'readdirSync(join(root, "crates"));\n',
  };
  for (const [path, content] of Object.entries(files)) write(path, content);
  output("git", ["init", "--quiet"], root);
  output("git", ["add", "--all"], root);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function selected(changed: ReadonlyArray<string>): ReadonlyArray<string> {
  return fileTests(changed, root, WORKSPACE).flatMap(({ tests }) => tests);
}

it("finds the tests that read changed files outside their package, directly or through imported modules", () => {
  expect(selected([".github/workflows/release.yml"])).toEqual([
    "tools/checks/src/indirect.test.ts",
  ]);
  expect(selected([".github/actions/prepare/action.yml"])).toEqual([
    "tools/checks/src/joined.test.ts",
    "tools/checks/src/relative.test.ts",
  ]);
  expect(selected(["docs/guide.md"])).toEqual(["packages/other/src/document.test.ts"]);
  expect(selected(["packages/other/local.txt"])).toEqual([]);
  expect(selected(["packages/shared/src/plain.ts"])).toEqual([]);
  expect(selected(["packages/shared/data.json"])).toEqual(["packages/other/src/data.test.ts"]);
  expect(selected(["crates/example/lib.rs"])).toEqual(["packages/other/src/crates.test.ts"]);
});

it("finds the tests that list a directory when a file in it is deleted or added", () => {
  rmSync(join(root, ".github/actions/prepare/action.yml"));
  expect(selected([".github/actions/prepare/action.yml"])).toContain(
    "tools/checks/src/joined.test.ts",
  );
  expect(selected([".github/actions/new/action.yml"])).toEqual(["tools/checks/src/joined.test.ts"]);
});
