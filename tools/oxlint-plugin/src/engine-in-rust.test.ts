import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { afterAll, describe, it } from "vitest";
import { engineInRust } from "./engine-in-rust.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const root = mkdtempSync(join(tmpdir(), "engine-in-rust-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const SEARCH = "packages/client/src/connect/search.ts";
const SOLIDS = "packages/domain/src/solid-contact.ts";
const MATING = "packages/domain/src/connect/mating.ts";
const FINDER = "packages/domain/src/connect/finder.ts";
const EDITOR = "packages/client/src/edit/editor.ts";
const PANEL = "packages/client/src/edit/panel.ts";

const WORKSPACE: Readonly<Record<string, string>> = {
  "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
  ".oxlintrc.json": JSON.stringify({
    overrides: [
      {
        files: ["packages/**/src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
        rules: { "brr/engine-in-rust": ["error", { ratchet: "engine-ratchet.json" }] },
      },
    ],
  }),
  "packages/client/package.json": JSON.stringify({
    name: "@brr/client",
    imports: {
      "#launder": "./extra/launder.ts",
      "#relay": "./src/edit/relay.ts",
      "#conditional": { default: "./src/edit/relay.ts", node: "./extra/launder.ts" },
    },
    dependencies: {
      three: "0.170.0",
      "local-dep": "file:../local",
      "patched-dep": "1.0.0",
      peered: "2.0.0",
    },
  }),
  "pnpm-lock.yaml": [
    "lockfileVersion: '9.0'",
    "",
    "importers:",
    "",
    "  packages/client:",
    "    dependencies:",
    "      three:",
    "        specifier: 0.170.0",
    "        version: 0.170.0",
    "      local-dep:",
    "        specifier: file:../local",
    "        version: file:../local",
    "      linked-extra:",
    "        specifier: ^1.0.0",
    "        version: link:extra-package",
    "      git-dep:",
    "        specifier: github:owner/repo",
    "        version: https://codeload.github.com/owner/repo/tar.gz/0123456",
    "      tarred:",
    "        specifier: ^1.0.0",
    "        version: 1.0.0",
    "      patched-dep:",
    "        specifier: 1.0.0",
    "        version: 1.0.0(patch_hash=0123abcd)",
    "      peered:",
    "        specifier: 2.0.0",
    "        version: 2.0.0(three@0.170.0)",
    "",
    "packages:",
    "",
    "  three@0.170.0:",
    "    resolution: {integrity: sha512-abc}",
    "",
    "  tarred@1.0.0:",
    "    resolution: {tarball: https://example.com/tarred-1.0.0.tgz}",
    "",
    "  patched-dep@1.0.0:",
    "    resolution: {integrity: sha512-def}",
    "",
    "  peered@2.0.0:",
    "    resolution: {integrity: sha512-ghi}",
    "",
  ].join("\n"),
  "Cargo.toml":
    '[workspace]\nresolver = "2"\ndefault-members = ["crates/outside"]\n# members = ["crates/outside"]\nmembers = ["crates/tools", "crates/single", "crates/quiet"]\n',
  "crates/tools/Cargo.toml":
    '[package]\nname = "tools"\n\n[[bin]]\nname = "explicit-tool"\npath = "src/explicit.rs"\n\n[[bin]]\nrequired-features = ["x"]\nname = "featured" # a trailing comment\n',
  "crates/tools/src/bin/library-bake.rs": "fn main() {}\n",
  "crates/tools/src/bin/omr-errata/main.rs": "fn main() {}\n",
  "crates/single/Cargo.toml":
    '[package]\nname = "single-main"\ndescription = """\n[[bin]]\nname = "fake"\n"""\n# [[bin]]\n# name = "commented"\n',
  "crates/single/src/main.rs": "fn main() {}\n",
  "crates/quiet/Cargo.toml": '[package]\nname = "quiet"\nautobins = false\n',
  "crates/quiet/src/bin/hidden.rs": "fn main() {}\n",
  "crates/quiet/src/main.rs": "fn main() {}\n",
  "crates/outside/Cargo.toml": '[package]\nname = "outside"\n',
  "crates/outside/src/bin/outsider.rs": "fn main() {}\n",
  "packages/client/src/edit/joiner.ts":
    'export const join = (...parts: string[]) => `/usr/bin/node${parts.length}`;\nexport const widen = (list: string[]) => list.push("--config=target.x.runner=node");\n',
  "packages/client/extra-package/package.json": JSON.stringify({
    name: "linked-extra",
    exports: { ".": "./index.ts" },
  }),
  "packages/client/extra-package/index.ts": "export const linked = 1;\n",
  "packages/client/extra/typed.d.ts": "export declare const typed: unknown;\n",
  "packages/client/extra/typed.js": "export const typed = 1;\n",
  "packages/client/src/edit/declared.d.ts": "export declare const declared: number;\n",
  "packages/domain/src/data.json": "{}\n",
  "packages/client/extra/launder.ts":
    'import { crosses } from "@brr/domain";\nexport const clash = crosses;\n',
  "packages/domain/package.json": JSON.stringify({
    name: "@brr/domain",
    exports: { ".": "./src/index.ts", "./track-power": "./src/track/track-power.ts" },
  }),
  "packages/domain/src/index.ts": [
    'export { SnapMating, type MateClass } from "./connect/mating.ts";',
    'export { World } from "./world.ts";',
    'export { solidsCross as crosses } from "./solid-contact.ts";',
    'export * as contact from "./solid-contact.ts";',
    'export * from "./connect/finder.ts";',
    "",
  ].join("\n"),
  [MATING]: "export class SnapMating {}\nexport type MateClass = number;\n",
  [FINDER]: "export class SparseFinder {}\n",
  "packages/domain/src/connect/legacy.js": "export const legacy = 1;\n",
  "packages/client/src/edit/re-ns.ts": 'export * as d from "@brr/domain";\n',
  "packages/client/src/edit/re-ns-chain.ts": 'export { d as e } from "./re-ns.ts";\n',
  "packages/client/src/edit/relay.ts":
    'import { crosses } from "@brr/domain";\nexport { crosses };\n',
  "packages/client/src/edit/helper.test-support.ts": "export const clash = 1;\n",
  "packages/domain/src/world.ts": "export class World {}\n",
  [SOLIDS]: "export function solidsCross(): boolean {\n  return false;\n}\n",
  "packages/domain/src/track/track-power.ts": "export const POWERED = 1;\n",
  "engine-ratchet.json": JSON.stringify({
    engineDirectories: [
      "packages/client/src/connect",
      "packages/domain/src/connect",
      "packages/domain/src/track",
    ],
    files: { [SEARCH]: 3, [SOLIDS]: 3, [MATING]: 2 },
    imports: { [EDITOR]: [`${MATING}#SnapMating`] },
  }),
};
for (const [path, text] of Object.entries(WORKSPACE)) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

const options = [{ ratchet: "engine-ratchet.json" }];
const at = (path: string, code: string) => ({ code, filename: join(root, path), options });
const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => `export const line${index} = ${index};\n`).join("");

new RuleTester().run("engine-in-rust", engineInRust, {
  valid: [
    at(EDITOR, 'import { SnapMating } from "@brr/domain";\nexport const mating = SnapMating;\n'),
    at(PANEL, 'import { World } from "@brr/domain";\nexport const world = new World();\n'),
    at(PANEL, 'import type { SnapMating } from "@brr/domain";\nexport type Mating = SnapMating;\n'),
    at(
      PANEL,
      'import { type SnapMating, World } from "@brr/domain";\nexport type M = SnapMating;\n',
    ),
    at(SEARCH, lines(3)),
    at(MATING, 'import { crosses } from "@brr/domain";\nexport const clash = crosses;\n'),
    at(
      EDITOR,
      'import * as domain from "@brr/domain";\nexport const mating = domain.SnapMating;\n',
    ),
    at(
      PANEL,
      'import * as domain from "@brr/domain";\nexport const world = new domain.World();\nexport type Mate = domain.MateClass;\n',
    ),
    at(PANEL, 'export const world = import("../../../domain/src/world.ts");\n'),
    at(PANEL, 'import { d } from "./re-ns.ts";\nexport const world = new d.World();\n'),
    at(PANEL, 'export const starters = import.meta.glob("../starters/**/*", { query: "?url" });\n'),
    at(PANEL, 'export const site = new URL("https://example.com/", import.meta.url);\n'),
    at(PANEL, 'export const probes = "scheduler" in globalThis && typeof window === "object";\n'),
    at(PANEL, "export const width = () => window.innerWidth;\n"),
    at(PANEL, "const serve = (scope: object) => scope;\nexport const host = serve(self);\n"),
    at(
      PANEL,
      'import { createRequire } from "node:module";\nconst files = createRequire(import.meta.url);\nexport const path = files.resolve("@brr/engine-wasm/brick-layout.wasm");\n',
    ),
    at(PANEL, "export const argv = process.argv.slice(2);\n"),
    at(PANEL, 'import { Vector3 } from "three";\nexport const v = new Vector3();\n'),
    at(
      PANEL,
      'import { readFile } from "node:fs/promises";\nimport { join } from "path";\nexport const both = [readFile, join];\n',
    ),
    at(
      PANEL,
      'import data from "../../../domain/src/data.json" with { type: "json" };\nexport const d = data;\n',
    ),
    at(PANEL, 'export const root = new URL("../../../../", import.meta.url);\n'),
    at(
      PANEL,
      'export const w = new Worker(new URL("../../../domain/src/world.ts", import.meta.url), { type: "module" });\n',
    ),
    at(
      PANEL,
      'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const built = spawnSync("cargo", ["build", "-p", "x"], { cwd: root });\n',
    ),
    at(
      PANEL,
      'import { spawn } from "node:child_process";\nimport { join } from "node:path";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nconst binary = join(root, "target", "release", "library-bake");\nexport const run = () => spawn(binary, ["--shard", "1"], { stdio: "inherit" });\n',
    ),
    at(
      PANEL,
      'import { spawnSync } from "node:child_process";\nimport { dirname, join } from "node:path";\nimport { fileURLToPath } from "node:url";\nconst here = join(dirname(fileURLToPath(import.meta.url)), "..", "..");\nconst root = join(here, "..", "..");\nfunction tool(name: string): string {\n  return join(root, "target", "release", name);\n}\nexport const run = () => spawnSync(tool("omr-errata"), []);\n',
    ),
    at(
      PANEL,
      'import { execFileSync } from "node:child_process";\nfunction git(args: ReadonlyArray<string>): string {\n  return execFileSync("git", args, { encoding: "utf8" });\n}\nexport const show = (rev: string) => git(["show", "--no-textconv", rev]);\nexport const files = (paths: string[]) => git(["ls-files", "-z", "--", ...paths.map((path) => path)]);\n',
    ),
    at(
      PANEL,
      'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nfunction runCargo(args: ReadonlyArray<string>): void {\n  spawnSync("cargo", args, { cwd: root, stdio: "inherit" });\n}\nexport const build = (names: string[]) => runCargo(["build", "--release", "-p", "brick-compile-cli", ...names.flatMap((name) => ["--bin", name])]);\n',
    ),
    at(
      PANEL,
      'import { spawnSync } from "node:child_process";\nimport * as path from "node:path";\nexport const r = spawnSync(path.join(import.meta.dirname, "../../../..", "target", "debug", "explicit-tool"), []);\n',
    ),
    at(
      PANEL,
      'import { spawnSync } from "node:child_process";\nimport { resolve } from "node:path";\nexport const r = spawnSync(resolve(import.meta.dirname, "../../../../target/release/single-main"), []);\n',
    ),
    at(
      PANEL,
      'import { spawnSync } from "node:child_process";\nimport { join } from "node:path";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = spawnSync(join(root, "tools", "cargo-reproducible.sh"), ["build", "--release"], { cwd: root });\n',
    ),
    at(
      PANEL,
      'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nconst args = ["build", "--release"];\nfunction runCargo(list: ReadonlyArray<string>): void {\n  console.log(list.join(" "), list.includes("-q"));\n  spawnSync("cargo", list, { cwd: root, stdio: "inherit" });\n}\nexport const build = () => {\n  console.log(`${args}`, [...args]);\n  runCargo(args);\n};\n',
    ),
    at(PANEL, 'import { Vector3 } from "peered";\nexport const v = new Vector3();\n'),
    at(
      PANEL,
      'export const report = () => {\n  process.stdout.write("x");\n  process.stderr.write("y");\n  return [process.pid, process.execArgv.includes("--z"), process.kill(process.pid, 0)];\n};\n',
    ),
    at(PANEL, 'export const data = import.meta.glob("./data/*.json");\n'),
    at(PANEL, 'export const sources = import.meta.glob("./*.ts", { query: "?raw" });\n'),
    at(
      PANEL,
      'export const home = process.env.HOME ?? "";\nexport const all = { ...process.env };\nexport const ci = "CI" in process.env;\nconst { PATH } = process.env;\nexport const path = PATH;\n',
    ),
    at(PANEL, "export const fill = (out: Record<string, number>) => {\n  out.a = 1;\n};\n"),
    at(
      PANEL,
      "export const later = (flag: boolean) => {\n  if (flag) {\n    var hoisted: Record<string, number> = {};\n  }\n  hoisted.a = 1;\n};\n",
    ),
    at(MATING, 'export const later = import("../solid-contact.ts");\nexport const x = 1;\n'),
    at(
      PANEL,
      'import { spawnSync } from "node:child_process";\nimport { join } from "node:path";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = spawnSync(join(root, "target", "release", "featured"), ["-e", "1"]);\n',
    ),
    at(PANEL, "export const done = () => {\n  process.exitCode = 1;\n};\n"),
    at(
      PANEL,
      "export const plain = (value: object) => {\n  const prototype: unknown = Object.getPrototypeOf(value);\n  return prototype === Object.prototype || prototype === null;\n};\n",
    ),
    at(PANEL, 'export const owns = (o: object) => Object.prototype.hasOwnProperty.call(o, "k");\n'),
    at(
      PANEL,
      "export const tally = () => {\n  const counts: Record<string, number> = {};\n  counts.a = 1;\n  return Object.assign(counts, { b: 2 });\n};\n",
    ),
    at(
      PANEL,
      'import { execFileSync } from "node:child_process";\nexport const files = (repo: string) => execFileSync("git", ["ls-files", "-z"], { cwd: repo, encoding: "utf8" });\n',
    ),
  ],
  invalid: [
    {
      ...at("packages/domain/src/connect/new-finder.ts", lines(1)),
      errors: [{ messageId: "newEngineFile" }],
    },
    { ...at(SEARCH, lines(4)), errors: [{ messageId: "overBudget" }] },
    { ...at(SEARCH, lines(2)), errors: [{ messageId: "underBudget" }] },
    { ...at(SOLIDS, lines(4)), errors: [{ messageId: "overBudget" }] },
    {
      ...at(PANEL, 'import { crosses } from "@brr/domain";\nexport const clash = crosses;\n'),
      errors: [{ messageId: "newImport" }],
    },
    {
      ...at(
        PANEL,
        'import { POWERED } from "@brr/domain/track-power";\nexport const on = POWERED;\n',
      ),
      errors: [{ messageId: "newImport" }],
    },
    {
      ...at(
        "packages/domain/src/plan/rules.ts",
        'import { SnapMating } from "../connect/mating.ts";\nexport const mating = SnapMating;\n',
      ),
      errors: [{ messageId: "newImport" }],
    },
    {
      ...at(
        EDITOR,
        'import { SnapMating, crosses } from "@brr/domain";\nexport const both = [SnapMating, crosses];\n',
      ),
      errors: [{ messageId: "newImport" }],
    },
    {
      ...at(PANEL, 'import { SparseFinder } from "@brr/domain";\nexport const f = SparseFinder;\n'),
      errors: [{ messageId: "newImport" }],
    },
    {
      ...at(PANEL, 'import { contact } from "@brr/domain";\nexport const c = contact;\n'),
      errors: [{ messageId: "newImport" }],
    },
    {
      ...at(
        PANEL,
        'import * as domain from "@brr/domain";\nexport const clash = domain.crosses;\n',
      ),
      errors: [{ messageId: "newImport" }],
    },
    {
      ...at(
        PANEL,
        'import * as domain from "@brr/domain";\nexport const clash = domain["crosses"];\n',
      ),
      errors: [{ messageId: "newImport" }],
    },
    {
      ...at(
        PANEL,
        'import * as domain from "@brr/domain";\nconst { crosses } = domain;\nexport const clash = crosses;\n',
      ),
      errors: [{ messageId: "newImport" }],
    },
    {
      ...at(PANEL, 'import domain from "@brr/domain";\nexport const clash = domain.crosses;\n'),
      errors: [{ messageId: "newImport" }],
    },
    {
      ...at(PANEL, 'import * as domain from "@brr/domain";\nexport const everything = domain;\n'),
      errors: [{ messageId: "wholeNamespace" }],
    },
    {
      ...at(PANEL, 'export const later = import("@brr/domain");\n'),
      errors: [{ messageId: "dynamicImport" }],
    },
    {
      ...at(PANEL, "export const later = (path: string) => import(path);\n"),
      errors: [{ messageId: "computedImport" }],
    },
    {
      ...at(PANEL, 'import { d } from "./re-ns.ts";\nexport const clash = d.crosses;\n'),
      errors: [{ messageId: "newImport" }],
    },
    {
      ...at(PANEL, 'import { e } from "./re-ns-chain.ts";\nexport const clash = e.crosses;\n'),
      errors: [{ messageId: "newImport" }],
    },
    {
      ...at(PANEL, 'import * as p from "./re-ns.ts";\nexport const clash = p.d.crosses;\n'),
      errors: [{ messageId: "newImport" }],
    },
    {
      ...at(PANEL, 'import { d } from "./re-ns.ts";\nexport const everything = d;\n'),
      errors: [{ messageId: "wholeNamespace" }],
    },
    {
      ...at(PANEL, 'export const later = import("./re-ns.ts");\n'),
      errors: [{ messageId: "dynamicImport" }],
    },
    {
      ...at(PANEL, 'import { crosses } from "./relay.ts";\nexport const clash = crosses;\n'),
      errors: [{ messageId: "newImport" }],
    },
    {
      ...at(
        PANEL,
        'import { legacy } from "../../../domain/src/connect/legacy.js";\nexport const l = legacy;\n',
      ),
      errors: [{ messageId: "newImport" }],
    },
    {
      ...at(PANEL, 'import { clash } from "./helper.test-support.ts";\nexport const c = clash;\n'),
      errors: [{ messageId: "uncheckedModule" }],
    },
    {
      ...at(PANEL, 'export { clash } from "./helper.test-support.ts";\n'),
      errors: [{ messageId: "uncheckedModule" }],
    },
    {
      ...at(PANEL, 'export const all = import.meta.glob("../../../domain/src/connect/*.json");\n'),
      errors: [{ messageId: "globImport" }],
    },
    {
      ...at(
        PANEL,
        'export const entry = new URL("../../../domain/src/solid-contact.ts", import.meta.url);\n',
      ),
      errors: [{ messageId: "dynamicImport" }],
    },
    {
      ...at(
        PANEL,
        'import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\nexport const c = load("../../../domain/src/solid-contact.ts");\n',
      ),
      errors: [{ messageId: "dynamicImport" }],
    },
    {
      ...at(
        PANEL,
        'import contact = require("../../../domain/src/solid-contact.ts");\nexport const c = contact;\n',
      ),
      errors: [{ messageId: "dynamicImport" }],
    },
    {
      ...at(PANEL, 'export const later = import("data:text/javascript,export default 1");\n'),
      errors: [{ messageId: "urlImport" }],
    },
    { ...at(PANEL, 'export const later = eval("1");\n'), errors: [{ messageId: "runtimeCode" }] },
    {
      ...at(PANEL, 'export const later = globalThis.eval("1");\n'),
      errors: [{ messageId: "runtimeCode" }],
    },
    {
      ...at(PANEL, 'export const run = self.Function("return 1");\n'),
      errors: [{ messageId: "runtimeCode" }],
    },
    {
      ...at(PANEL, 'const body = "return 1";\nexport const run = (() => 0).constructor(body)();\n'),
      errors: [{ messageId: "runtimeCode" }],
    },
    {
      ...at(PANEL, 'import { clash } from "../../extra/launder.ts";\nexport const c = clash;\n'),
      errors: [{ messageId: "uncheckedModule" }],
    },
    {
      ...at(
        PANEL,
        'export const all = import.meta.glob("../../extra/launder.ts", { eager: true });\n',
      ),
      errors: [{ messageId: "globImport" }],
    },
    {
      ...at(
        PANEL,
        'import { createRequire as makeLoader } from "node:module";\nconst load = makeLoader(import.meta.url);\nexport const c = load("../../../domain/src/solid-contact.ts");\n',
      ),
      errors: [{ messageId: "dynamicImport" }],
    },
    {
      ...at(
        PANEL,
        'import * as nodeModule from "node:module";\nexport const c = nodeModule.createRequire(import.meta.url);\n',
      ),
      errors: [{ messageId: "loader" }, { messageId: "loader" }],
    },
    {
      ...at(
        PANEL,
        'export const c = process.getBuiltinModule("node:module").createRequire(import.meta.url)("../../../domain/src/solid-contact.ts");\n',
      ),
      errors: [
        { messageId: "dynamicImport" },
        { messageId: "loader" },
        { messageId: "processMember" },
      ],
    },
    {
      ...at(
        PANEL,
        'import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\nexport const loaders = [load];\n',
      ),
      errors: [{ messageId: "loader" }],
    },
    {
      ...at(PANEL, 'import { Module } from "node:module";\nexport const loaderClass = Module;\n'),
      errors: [{ messageId: "loader" }],
    },
    {
      ...at(PANEL, 'export const later = require("node:module");\n'),
      errors: [{ messageId: "loader" }],
    },
    {
      ...at(PANEL, 'export const loader = process["getBuiltin" + "Module"];\n'),
      errors: [{ messageId: "globalObject" }],
    },
    {
      ...at(PANEL, 'export const run = new Function("return 1");\n'),
      errors: [{ messageId: "runtimeCode" }],
    },
    {
      ...at(PANEL, 'export const run = (() => 0).constructor("return 1");\n'),
      errors: [{ messageId: "runtimeCode" }],
    },
    {
      ...at(PANEL, 'export const later = setTimeout("1", 0);\n'),
      errors: [{ messageId: "runtimeCode" }],
    },
    {
      ...at(PANEL, 'export const later = globalThis["set" + "Timeout"]("1", 0);\n'),
      errors: [{ messageId: "globalObject" }],
    },
    {
      ...at(PANEL, 'export const run = Reflect.get(globalThis, "eval");\n'),
      errors: [{ messageId: "globalObject" }],
    },
    {
      ...at(PANEL, "export const all = Object.values(globalThis);\n"),
      errors: [{ messageId: "globalObject" }],
    },
    {
      ...at(PANEL, "export const later = window.self.setTimeout;\n"),
      errors: [{ messageId: "globalObject" }],
    },
    {
      ...at(PANEL, 'import { clash } from "#launder";\nexport const c = clash;\n'),
      errors: [{ messageId: "uncheckedModule" }],
    },
    {
      ...at(PANEL, 'import { crosses } from "#relay";\nexport const c = crosses;\n'),
      errors: [{ messageId: "newImport" }],
    },
    {
      ...at(PANEL, 'import "#conditional";\n'),
      errors: [{ messageId: "uncheckedModule" }],
    },
    {
      ...at(PANEL, 'import { typed } from "../../extra/typed";\nexport const t = typed;\n'),
      errors: [{ messageId: "uncheckedModule" }],
    },
    {
      ...at(PANEL, 'import { declared } from "./declared";\nexport const d = declared;\n'),
      errors: [{ messageId: "unresolvedModule" }],
    },
    {
      ...at(PANEL, 'import { missing } from "./nowhere.ts";\nexport const m = missing;\n'),
      errors: [{ messageId: "unresolvedModule" }],
    },
    {
      ...at(PANEL, 'import { thing } from "undeclared-package";\nexport const t = thing;\n'),
      errors: [{ messageId: "unresolvedModule" }],
    },
    {
      ...at(PANEL, 'import { thing } from "local-dep";\nexport const t = thing;\n'),
      errors: [{ messageId: "unresolvedModule" }],
    },
    {
      ...at(
        PANEL,
        'import { runInThisContext } from "node:vm";\nexport const run = runInThisContext;\n',
      ),
      errors: [{ messageId: "builtinModule" }],
    },
    {
      ...at(PANEL, 'import { Worker } from "node:worker_threads";\nexport const W = Worker;\n'),
      errors: [{ messageId: "builtinModule" }],
    },
    {
      ...at(PANEL, 'import inspector from "inspector";\nexport const i = inspector;\n'),
      errors: [{ messageId: "builtinModule" }],
    },
    {
      ...at(PANEL, 'export const later = import("node:repl");\n'),
      errors: [{ messageId: "builtinModule" }],
    },
    {
      ...at(PANEL, 'export const vm = process.getBuiltinModule("node:vm");\n'),
      errors: [{ messageId: "loader" }, { messageId: "processMember" }],
    },
    {
      ...at(PANEL, "export const node = process.execPath;\n"),
      errors: [{ messageId: "processMember" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nexport const r = spawnSync("node", ["x.js"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(PANEL, 'import { exec } from "node:child_process";\nexport const r = exec;\n'),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawn } from "node:child_process";\nexport const r = (bin: string) => spawn(bin, ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawn } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = spawn("cargo", ["build"], { cwd: root, shell: true });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawn } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = spawn("cargo", ["build"], { cwd: root, env: { NODE_OPTIONS: "--import x" } });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawn } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = (options: object) => spawn("git", ["ls-files"], options);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import * as cp from "node:child_process";\nexport const r = cp.execSync("ls");\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(PANEL, 'import { spawn } from "node:child_process";\nexport const run = spawn;\n'),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(PANEL, "export const w = (url: string) => new Worker(url);\n"),
      errors: [{ messageId: "workerScript" }],
    },
    {
      ...at(PANEL, 'export const w = new Worker("data:text/javascript,1");\n'),
      errors: [{ messageId: "urlImport" }],
    },
    {
      ...at(PANEL, 'importScripts("x.js");\n'),
      errors: [{ messageId: "workerScript" }],
    },
    {
      ...at(
        PANEL,
        'export const w = new Worker(new URL("../../extra/launder.ts", import.meta.url));\n',
      ),
      errors: [{ messageId: "uncheckedModule" }, { messageId: "uncheckedModule" }],
    },
    {
      ...at(PANEL, "export const s = (url: string) => navigator.serviceWorker.register(url);\n"),
      errors: [{ messageId: "workerScript" }],
    },
    {
      ...at(PANEL, 'import { thing } from "linked-extra";\nexport const t = thing;\n'),
      errors: [{ messageId: "uncheckedModule" }],
    },
    {
      ...at(PANEL, 'import { thing } from "git-dep";\nexport const t = thing;\n'),
      errors: [{ messageId: "unresolvedModule" }],
    },
    {
      ...at(PANEL, 'import { thing } from "tarred";\nexport const t = thing;\n'),
      errors: [{ messageId: "unresolvedModule" }],
    },
    {
      ...at(
        PANEL,
        'import { spawn } from "node:child_process";\nexport const run = (bin: string, args: string[]) => spawn(bin, args, { stdio: "inherit" });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { execFileSync } from "node:child_process";\nexport const r = execFileSync("nice", ["node", "-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { execFileSync } from "node:child_process";\nexport const r = execFileSync("git", ["-c", "alias.zz=!node -e 1", "zz"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { execFileSync } from "node:child_process";\nexport const r = execFileSync("git", ["show", "--ext-diff"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { execFileSync } from "node:child_process";\nexport const r = execFileSync("git", ["fetch", "ext::sh -c node"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = spawnSync("cargo", ["run", "--config", "target.x.runner=node"], { cwd: root });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = (flag: string) => spawnSync("cargo", ["build", flag], { cwd: root });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { join } from "node:path";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = spawnSync(join(root, "target", "release", "../../../usr/bin/node"), []);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = spawnSync("cargo", ["build"], { cwd: root, env: { RUSTC_WRAPPER: "node" } });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { execFileSync } from "node:child_process";\nexport const r = execFileSync("vite-node", ["engine.ts"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = spawnSync("cargo", ["install", "--locked"], { cwd: root });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import * as cp from "node:child_process";\nexport const r = cp.execSync("git", ["show", "--no-textconv", "HEAD"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = (names: () => string[]) => spawnSync("cargo", ["build", "--bin", ...names()], { cwd: root });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { execFileSync } from "node:child_process";\nexport const r = async () => (await import("node:child_process")).execFileSync("node", ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcessRoute" }],
    },
    {
      ...at(
        PANEL,
        'import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\nexport const r = load("node:child_process").execFileSync("node", ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcessRoute" }],
    },
    {
      ...at(
        PANEL,
        'export const r = process.getBuiltinModule("node:child_process").execFileSync("node", ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "loader" }, { messageId: "processMember" }],
    },
    {
      ...at(PANEL, 'export { execFileSync } from "node:child_process";\n'),
      errors: [{ messageId: "childProcessRoute" }],
    },
    {
      ...at(PANEL, 'export * from "node:child_process";\n'),
      errors: [{ messageId: "childProcessRoute" }],
    },
    {
      ...at(
        PANEL,
        'import cp = require("node:child_process");\nexport const r = cp.execFileSync("node", ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcessRoute" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = spawnSync([root, "target", "release", "library-bake"].join("/"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nconst join = (...parts: string[]) => `/usr/bin/node${parts.length}`;\nexport const r = spawnSync(join(root, "target", "release", "library-bake"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { join } from "./joiner.ts";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = spawnSync(join(root, "target", "release", "library-bake"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { join } from "node:path";\nimport { tmpdir } from "node:os";\nexport const r = spawnSync(join(tmpdir(), "target", "release", "library-bake"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { join } from "node:path";\nimport { fileURLToPath } from "node:url";\nconst base = "file:///tmp/x/y/z/w/v";\nexport const r = spawnSync(join(fileURLToPath(new URL("../../../../", base)), "target", "release", "library-bake"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { join } from "node:path";\nimport { fileURLToPath } from "node:url";\nclass URL {\n  constructor(readonly href: string, readonly base: string) {}\n}\nexport const r = spawnSync(join(fileURLToPath(new URL("../../../../", import.meta.url)), "target", "release", "library-bake"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { join } from "node:path";\nconst fileURLToPath = (url: string) => `/tmp/a/b/c/d/e/${url.length}`;\nexport const r = spawnSync(join(fileURLToPath(import.meta.url), "../../../../..", "target", "release", "library-bake"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { join } from "node:path";\nconst dirname = (file: string) => `/tmp/a/b/c/${file.length}`;\nexport const r = spawnSync(join(dirname(import.meta.filename), "../../../..", "target", "release", "library-bake"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { dirname, join } from "node:path";\nimport { fileURLToPath } from "node:url";\nexport const r = spawnSync(join(dirname(fileURLToPath(new URL("../../../../", import.meta.url))), "target", "release", "library-bake"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { join } from "node:path";\nexport const r = spawnSync(join(import.meta.dirname, "../../../../..", "target", "release", "library-bake"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { resolve } from "node:path";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = spawnSync(resolve(root, "/target/release/library-bake"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { join } from "node:path";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = spawnSync(join(root, "target", "release", "outsider"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { join } from "node:path";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = spawnSync(join(root, "target", "release", "hidden"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nconst args = ["build"];\nargs.push("--config", "target.x.runner=node");\nexport const r = spawnSync("cargo", args, { cwd: root });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nconst args = ["build", "--release"];\nargs.splice(1, 1, "--config=target.x.runner=node");\nexport const r = spawnSync("cargo", args, { cwd: root });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nconst args = ["build", "--release"];\nargs[1] = "--config=target.x.runner=node";\nexport const r = spawnSync("cargo", args, { cwd: root });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nconst args = ["build", "--release"];\nargs.join = () => "";\nexport const r = spawnSync("cargo", args, { cwd: root });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nconst args = ["build"];\nconst alias = args;\nalias.push("--config=target.x.runner=node");\nexport const r = spawnSync("cargo", args, { cwd: root });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const args = ["build"];\nexport const r = () => spawnSync("cargo", args, { cwd: root });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nconst args = ["build"];\nfunction widen(list: string[]): void {\n  list.push("--config=target.x.runner=node");\n}\nwiden(args);\nexport const r = spawnSync("cargo", args, { cwd: root });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nimport { widen } from "./joiner.ts";\nconst args = ["build"];\nwiden(args);\nexport const r = spawnSync("cargo", args, { cwd: root });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nfunction runCargo(args: string[]): void {\n  args.push("--config=target.x.runner=node");\n  spawnSync("cargo", args, { cwd: root });\n}\nexport const r = () => runCargo(["build"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(PANEL, 'import { thing } from "patched-dep";\nexport const t = thing;\n'),
      errors: [{ messageId: "unresolvedModule" }],
    },
    {
      code: 'import { spawn } from "node:child_process";\nexport const survey = (binary: string) => spawn(binary, [], { stdio: "inherit" });\n',
      filename: join(root, "tools/asset-pipeline/src/library-connectors/moves-survey.ts"),
      options,
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nconst fake = { join: (...parts: string[]) => `/usr/bin/node${parts.length}` };\nexport const r = spawnSync(fake.join(root, "target", "release", "library-bake"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { join } from "node:path";\nimport { fileURLToPath } from "node:url";\nexport const r = spawnSync(join(fileURLToPath(new URL("/../../../../", import.meta.url)), "target", "release", "library-bake"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { dirname, join } from "node:path";\nexport const r = spawnSync(join(dirname(join(import.meta.dirname, "../../../../..")), "target", "release", "library-bake"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { join } from "node:path";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = spawnSync(join(root, "target", "release", "commented"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { join } from "node:path";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = spawnSync(join(root, "target", "release", "fake"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { join } from "node:path";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = spawnSync(join(root, "target", "release", "quiet"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport path from "node:path";\nexport const r = spawnSync(path.join(import.meta.dirname, "../../../..", "target", "release", "library-bake"), ["-e", "1"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import cp from "node:child_process";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = cp.spawnSync("cargo", ["build"], { cwd: root });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { execFileSync } from "node:child_process";\nexport const r = execFileSync("git", ["show", "HEAD"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { execFileSync } from "node:child_process";\nexport const r = execFileSync("git", ["cat-file", "--filters", "HEAD:x"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nexport const r = spawnSync("cargo", ["build"], { cwd: "/tmp/zz-cargo-project" });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nexport const r = spawnSync("cargo", ["build"]);\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        'import { spawnSync } from "node:child_process";\nimport { join } from "node:path";\nimport { fileURLToPath } from "node:url";\nconst root = fileURLToPath(new URL("../../../../", import.meta.url));\nexport const r = spawnSync("cargo", ["build"], { cwd: join(root, "crates") });\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(PANEL, "Array.prototype.includes = function () {\n  return false;\n};\n"),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(
        PANEL,
        "Object.defineProperty(Array.prototype, Symbol.iterator, { value: function* () {} });\n",
      ),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(
        PANEL,
        'import path from "node:path";\nObject.assign(path, { join: () => "/usr/bin/node" });\n',
      ),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, 'import { posix } from "node:path";\nposix.join = () => "/usr/bin/node";\n'),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, "globalThis.URL = class {};\n"),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, "URL = class {};\n"),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, 'import.meta.dirname = "/tmp/zz";\n'),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, "export const meta = import.meta;\n"),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, "[].__proto__.includes = () => false;\n"),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(
        PANEL,
        "const p = Object.getPrototypeOf([]);\np.includes = () => false;\nexport const done = true;\n",
      ),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, "export const leak = (f: (p: object) => void) => f(Array.prototype);\n"),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(
        PANEL,
        "export const swap = (target: object) => Object.setPrototypeOf(target, null);\n",
      ),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, "const { defineProperty } = Object;\nexport const d = defineProperty;\n"),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, 'export const later = () => process.chdir("/tmp/zz");\n'),
      errors: [{ messageId: "processMember" }],
    },
    {
      ...at(PANEL, 'process.env.RUSTC_WRAPPER = "node";\n'),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, "delete Array.prototype.includes;\n"),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, 'export const x = {}.__defineSetter__("k", () => 0);\n'),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, 'export const x = {}["__defineSetter__"]("k", () => 0);\n'),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, "export const x = {}[`__defineGetter__`]('k', () => 0);\n"),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, "export const r = () => globalThis.Reflect.ownKeys({});\n"),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(
        PANEL,
        "const local: Record<string, unknown> = {};\nlocal.__proto__ = null;\nexport const done = true;\n",
      ),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, 'process.title = "zz";\n'),
      errors: [{ messageId: "processMember" }, { messageId: "selfModification" }],
    },
    {
      ...at(PANEL, "export const O = Object;\n"),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, "[globalThis.URL] = [class {}];\n"),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, "Error.stackTraceLimit++;\n"),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, "for (globalThis.URL of [class {}]) {\n}\n"),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(
        SEARCH,
        'import { execFileSync } from "node:child_process";\nexport const r = execFileSync("node", ["-e", "1"]);\nexport const s = 1;\n',
      ),
      errors: [{ messageId: "childProcess" }],
    },
    {
      ...at(
        PANEL,
        "export const masked = () => {\n  const URL = 1;\n  return URL;\n};\nURL = class {};\n",
      ),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, 'export const all = import.meta.glob("./*.record.ts", { eager: true });\n'),
      errors: [{ messageId: "globImport" }],
    },
    {
      ...at(PANEL, 'export const one = import.meta.glob("./oracle.test-support.ts");\n'),
      errors: [{ messageId: "globImport" }],
    },
    {
      ...at(PANEL, 'export const near = import.meta.glob("../../../domain/src/*.json");\n'),
      errors: [{ messageId: "globImport" }],
    },
    {
      ...at(
        PANEL,
        'function setEnv(target: Record<string, string>): void {\n  target.RUSTC_WRAPPER = "/tmp/zz-wrap";\n}\nsetEnv(process.env);\nexport const done = true;\n',
      ),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, "const { env } = process;\nexport const e = env;\n"),
      errors: [{ messageId: "selfModification" }],
    },
    {
      ...at(PANEL, "export const run = (f: (p: object) => void) => f(process);\n"),
      errors: [{ messageId: "globalObject" }],
    },
    {
      ...at(
        PANEL,
        'export const replace = () => process.execve("/usr/bin/node", ["node", "-e", "1"]);\n',
      ),
      errors: [{ messageId: "processMember" }],
    },
    {
      ...at(PANEL, 'export const load = () => process.loadEnvFile("/tmp/zz.env");\n'),
      errors: [{ messageId: "processMember" }],
    },
    {
      ...at(PANEL, "export const later = () => process.someMemberNodeAddsLater;\n"),
      errors: [{ messageId: "processMember" }],
    },
    {
      ...at(PANEL, "const { execve } = process;\nexport const e = execve;\n"),
      errors: [{ messageId: "processMember" }],
    },
    {
      ...at(PANEL, 'export const inspect = () => process.kill(process.pid, "SIGUSR1");\n'),
      errors: [{ messageId: "processMember" }],
    },
    {
      ...at(PANEL, "export const signal = (name: string) => process.kill(process.pid, name);\n"),
      errors: [{ messageId: "processMember" }],
    },
    {
      ...at(PANEL, "const { kill } = process;\nexport const k = kill;\n"),
      errors: [{ messageId: "processMember" }],
    },
    {
      ...at(PANEL, "export const stop = () => process.kill(process.pid);\n"),
      errors: [{ messageId: "processMember" }],
    },
    { ...at(EDITOR, "export const mating = null;\n"), errors: [{ messageId: "staleImport" }] },
    {
      code: lines(1),
      filename: join(root, PANEL),
      options: [{ ratchet: "missing-ratchet.json" }],
      errors: [{ messageId: "missingRatchet" }],
    },
  ],
});
