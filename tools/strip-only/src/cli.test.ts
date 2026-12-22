import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const CHECK = fileURLToPath(new URL("./cli.ts", import.meta.url));
const PARAMETER_PROPERTY = "export class Held {\n  constructor(private readonly x: number) {}\n}\n";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function checked(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "strip-only-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const run = spawnSync(
    process.execPath,
    ["--no-warnings", "--experimental-vm-modules", CHECK, root],
    { encoding: "utf8" },
  );
  return {
    status: run.status,
    issues: run.stderr
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("strip-only:"))
      .map((line) => line.split(": ")[0]),
  };
}

const CLEAN_REPO: Record<string, string> = {
  "package.json": JSON.stringify({
    scripts: {
      tool: "node src/main.ts",
      parity: "node --experimental-transform-types src/parity.ts",
    },
  }),
  "tools/build/run.sh": "node ../../src/worker.ts\n",
  ".github/actions/scope/action.yml":
    'runs:\n  steps:\n    - run: node src/scope.ts "${listed[@]}"\n',
  "src/main.ts": [
    'import { Held } from "./held.ts";',
    'import { n as shared } from "./shared.ts";',
    'import type { Shape } from "./shape.ts";',
    'const lazy = await import("./lazy.ts");',
    "process.exit(new Held(1).x + lazy.n + shared);",
    "export type Used = Shape;",
    "",
  ].join("\n"),
  "src/held.ts":
    "export class Held {\n  readonly x: number;\n  constructor(x: number) {\n    this.x = x;\n  }\n}\n",
  "src/shape.ts": PARAMETER_PROPERTY,
  "src/lazy.ts": "export const n = 1;\n",
  "src/shared.ts": "export const n = 1;\n",
  "src/worker.ts": "process.exit(3);\n",
  "src/scope.ts": "process.exit(4);\n",
  "src/parity.ts": PARAMETER_PROPERTY,
};

describe("pnpm check:strip-only", () => {
  it("passes modules plain node can load, from package scripts, shell scripts and CI actions, without running them", () => {
    expect(checked(CLEAN_REPO)).toEqual({ status: 0, issues: [] });
  });

  it.each([
    ["a parameter property", "src/held.ts", PARAMETER_PROPERTY, "src/held.ts"],
    ["an enum", "src/lazy.ts", "export enum Kind {\n  A,\n}\nexport const n = 1;\n", "src/lazy.ts"],
    [
      "a namespace",
      "src/worker.ts",
      "export namespace Held {\n  export const x = 1;\n}\n",
      "src/worker.ts",
    ],
    [
      "a decorator",
      "src/scope.ts",
      "declare const mark: ClassDecorator;\n@mark\nexport class Held {}\n",
      "src/scope.ts",
    ],
    ["a missing export", "src/shared.ts", "export const other = 1;\n", "src/main.ts"],
    [
      "a missing module",
      "src/held.ts",
      'import "./gone.ts";\n' + CLEAN_REPO["src/held.ts"],
      "src/held.ts",
    ],
  ])("fails on %s in a module plain node loads", (_name, file, text, blamed) => {
    expect(checked({ ...CLEAN_REPO, [file]: text })).toEqual({ status: 1, issues: [blamed] });
  });

  it("fails when a command names a module that doesn't exist", () => {
    const rest = Object.fromEntries(
      Object.entries(CLEAN_REPO).filter(([path]) => path !== "src/worker.ts"),
    );
    expect(checked(rest)).toEqual({ status: 1, issues: ["src/worker.ts"] });
  });
});
