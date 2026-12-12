import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";

const run = promisify(execFile);
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const oxlint = fileURLToPath(new URL("../node_modules/.bin/oxlint", import.meta.url));
const plugin = fileURLToPath(new URL("./index.ts", import.meta.url));
const MILS_BRANCH = [
  "export function restOf(kind: string): number {",
  '  return kind === "mils-module" ? 1 : 0;',
  "}",
  "",
].join("\n");
const ENGINE_CODE = "export const studs = 1;\n";
const KERNEL_IMPORT =
  'import { LayoutKernel } from "@brr/client";\nexport const kernel = LayoutKernel;\n';
const PART_NUMBER = 'export const baseplate = "3811";\n';
const INSTANTIATION = "export const made = WebAssembly.instantiate(new Uint8Array(), {});\n";
const GLOBAL_HANDOFF = 'export const w = Reflect.get(globalThis, "WebAssembly");\n';
const RUNTIME_CODE = 'export const run = new Function("return 1");\n';
const FEATURE_PROBE =
  'export const probes = "scheduler" in globalThis && typeof window === "object";\n';
const SOURCES: Readonly<Record<string, string>> = {
  "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
  "tools/oxlint-plugin/engine-ratchet.json": JSON.stringify({
    engineDirectories: ["packages/client/src/connect", "tools/asset-pipeline/src/ldraw"],
    files: {},
    imports: {},
  }),
  "packages/workers/layout-worker/package.json": '{ "name": "@brr/layout-worker" }\n',
  "packages/client/src/edit/placement.ts": MILS_BRANCH,
  "packages/workers/import-worker/src/host.ts": MILS_BRANCH,
  "packages/client/src/edit/placement.test.ts": MILS_BRANCH,
  "packages/client/src/edit/placement.test-support.ts": MILS_BRANCH,
  "packages/ui/src/panel.ts": 'export const label = "MILS module";\n',
  "packages/client/src/connect/new-search.ts": ENGINE_CODE,
  "packages/client/src/connect/new-search.test.ts": ENGINE_CODE,
  "packages/client/src/connect/new-search.mjs": ENGINE_CODE,
  "packages/client/src/edit/global-handoff.ts": GLOBAL_HANDOFF,
  "packages/client/src/edit/runtime-code.ts": RUNTIME_CODE,
  "packages/client/src/edit/feature-probe.ts": FEATURE_PROBE,
  "packages/client/package.json": JSON.stringify({
    name: "@brr/client",
    exports: { ".": "./src/layout/kernel.ts" },
    imports: { "#launder": "./extra/launder.ts" },
  }),
  "packages/client/src/layout/kernel.ts": "export class LayoutKernel {}\n",
  "packages/client/src/edit/takes-alias.ts":
    'import { clash } from "#launder";\nexport const c = clash;\n',
  "packages/client/src/edit/unlocked-package.ts":
    'import * as v from "valibot";\nexport const schema = v.string();\n',
  "tools/asset-pipeline/src/run-vm.ts":
    'import { runInThisContext } from "node:vm";\nexport const run = runInThisContext;\n',
  "packages/client/extra/launder.ts": 'export const clash = "launder";\n',
  "packages/client/src/edit/takes-launder.ts":
    'import { clash } from "../../extra/launder.ts";\nexport const c = clash;\n',
  "tools/asset-pipeline/src/ldraw/parse-again.ts": ENGINE_CODE,
  "packages/ui/src/kernel-panel.tsx": KERNEL_IMPORT,
  "apps/web/src/kernel-main.ts": KERNEL_IMPORT,
  "packages/domain/src/kernel-user.ts": KERNEL_IMPORT,
  "packages/client/src/edit/kernel-user.test.ts": KERNEL_IMPORT,
  "packages/domain/src/kernel-host.ts": INSTANTIATION,
  "packages/import/src/compiler-host.ts": INSTANTIATION,
  "packages/workers/layout-worker/src/host.ts": INSTANTIATION,
  "packages/client/src/edit/baseplate.ts": PART_NUMBER,
  "packages/sim/src/baseplate.ts": PART_NUMBER,
  "packages/render/src/baseplate.ts": PART_NUMBER,
  "packages/client/src/edit/baseplate.test.ts": PART_NUMBER,
};

interface Diagnostic {
  readonly code: string;
  readonly filename: string;
}

async function lintOutput(root: string): Promise<string> {
  try {
    return (await run(oxlint, ["-c", ".oxlintrc.json", "-f", "json", "."], { cwd: root })).stdout;
  } catch (error) {
    const stdout = (error as { readonly stdout?: unknown }).stdout;
    if (typeof stdout === "string" && stdout !== "") return stdout;
    throw error;
  }
}

let root = "";
let diagnostics: ReadonlyArray<Diagnostic> = [];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "rule-scope-"));
  const { $schema: _schema, ...config } = JSON.parse(
    await readFile(join(repoRoot, ".oxlintrc.json"), "utf8"),
  ) as Record<string, unknown>;
  await writeFile(join(root, ".oxlintrc.json"), JSON.stringify({ ...config, jsPlugins: [plugin] }));
  for (const [path, text] of Object.entries(SOURCES)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  ({ diagnostics } = JSON.parse(await lintOutput(root)) as {
    readonly diagnostics: ReadonlyArray<Diagnostic>;
  });
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const flaggedBy = (code: string): ReadonlySet<string> =>
  new Set(
    diagnostics
      .filter((diagnostic) => diagnostic.code === code)
      .map((diagnostic) => diagnostic.filename),
  );

it("fails a MILS branch in placement and worker sources under the repo's lint config, and leaves the same branch in a test or test support file and a MILS label in the UI alone", () => {
  expect(flaggedBy("brr(no-mils)")).toEqual(
    new Set([
      "packages/client/src/edit/placement.ts",
      "packages/workers/import-worker/src/host.ts",
    ]),
  );
});

it("fails a new source file in an engine directory whatever its script extension, in the app and the pipeline alike, code built from a string, the global object handed on, a script taken from outside the rule's files directly or through a package.json import alias, a Node built-in off the allowlist and a package no lockfile proves, and leaves feature probes and tests alone", () => {
  expect(flaggedBy("brr(engine-in-rust)")).toEqual(
    new Set([
      "packages/client/src/connect/new-search.ts",
      "packages/client/src/connect/new-search.mjs",
      "tools/asset-pipeline/src/ldraw/parse-again.ts",
      "packages/client/src/edit/runtime-code.ts",
      "packages/client/src/edit/global-handoff.ts",
      "packages/client/src/edit/takes-launder.ts",
      "packages/client/src/edit/takes-alias.ts",
      "tools/asset-pipeline/src/run-vm.ts",
      "packages/client/src/edit/unlocked-package.ts",
    ]),
  );
});

it("fails a layout kernel import in UI and app sources, an instantiation in any package the main thread imports, the global object handed on and code built from a string once the layout worker exists, and leaves feature probes, kernel drivers in the domain, the worker, the import package and tests alone", () => {
  expect(flaggedBy("brr(layout-kernel-off-main-thread)")).toEqual(
    new Set([
      "packages/ui/src/kernel-panel.tsx",
      "apps/web/src/kernel-main.ts",
      "packages/domain/src/kernel-host.ts",
      "packages/client/src/edit/global-handoff.ts",
      "packages/client/src/edit/runtime-code.ts",
    ]),
  );
});

it("fails a part number in placement and simulation sources, and leaves the renderer and tests alone", () => {
  expect(flaggedBy("brr(no-part-numbers)")).toEqual(
    new Set(["packages/client/src/edit/baseplate.ts", "packages/sim/src/baseplate.ts"]),
  );
});
