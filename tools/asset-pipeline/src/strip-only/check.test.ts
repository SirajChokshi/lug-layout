import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stripOnlyEntries, stripOnlyReport } from "./check.ts";

const PARAMETER_PROPERTY = "export class Held {\n  constructor(private readonly x: number) {}\n}\n";
const DECLARED_FIELD =
  "export class Held {\n  private readonly x: number;\n  constructor(x: number) {\n    this.x = x;\n  }\n}\n";

const roots: string[] = [];

function workspace(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "strip-only-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function issuesIn(files: Record<string, string>) {
  const root = workspace(files);
  const report = await stripOnlyReport(root, stripOnlyEntries(root), () => false);
  return {
    entries: report.entries,
    files: report.files,
    issues: report.issues.map((issue) => issue.file),
  };
}

describe("the strip-only check", () => {
  it("reports a parameter property or an enum in any module a plain node entry reaches at runtime, through relative imports and workspace subpath exports, and nothing reached only by a type import or run with transformed types", async () => {
    const found = await issuesIn({
      "package.json": JSON.stringify({
        scripts: {
          tool: "node src/main.ts --flag",
          parity: "node --experimental-transform-types --no-warnings src/parity.ts",
        },
      }),
      "packages/shared/package.json": JSON.stringify({
        name: "@brr/shared",
        exports: { "./held": "./src/held.ts" },
      }),
      "packages/shared/src/held.ts": PARAMETER_PROPERTY,
      "src/main.ts": [
        'import { Held } from "@brr/shared/held";',
        'import type { Shape } from "./shape.ts";',
        'import { Kind } from "./kinds.ts";',
        "export const used: Shape | Held | Kind | null = null;",
        "",
      ].join("\n"),
      "src/kinds.ts": "export enum Kind {\n  Track,\n}\n",
      "src/shape.ts": PARAMETER_PROPERTY,
      "src/parity.ts": PARAMETER_PROPERTY,
    });

    expect(found).toEqual({
      entries: ["src/main.ts"],
      files: ["packages/shared/src/held.ts", "src/kinds.ts", "src/main.ts"],
      issues: ["packages/shared/src/held.ts", "src/kinds.ts"],
    });
  });

  it("passes a graph whose class declares its field and assigns it in the constructor", async () => {
    const found = await issuesIn({
      "package.json": JSON.stringify({ scripts: { tool: "node src/main.ts" } }),
      "src/main.ts": 'import { Held } from "./held.ts";\nexport const held = new Held(1);\n',
      "src/held.ts": DECLARED_FIELD,
    });

    expect(found.issues).toEqual([]);
    expect(found.files).toEqual(["src/held.ts", "src/main.ts"]);
  });
});
