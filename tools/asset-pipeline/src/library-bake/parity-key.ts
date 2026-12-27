import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WASM_PARITY_KEY_MODULE = "tools/asset-pipeline/src/library-bake/parity-key.ts";

export const WASM_PARITY_INPUTS: ReadonlyArray<string> = [
  ".github/actions/pnpm-install",
  ".github/workflows/ci.yml",
  "Cargo.lock",
  "Cargo.toml",
  "crates",
  "docs/verified-facts/geometry.json",
  "docs/verified-facts/track-catalog.json",
  "docs/verified-facts/track-gate.json",
  "package.json",
  "packages/catalog",
  "packages/domain",
  "packages/engine-wasm",
  "packages/import",
  "packages/math",
  "packages/schema",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "rust-toolchain.toml",
  "tools/asset-pipeline/inferred-connectors.json",
  "tools/asset-pipeline/ldraw.lock.json",
  "tools/asset-pipeline/library-bake.json",
  "tools/asset-pipeline/library-connectors.json",
  "tools/asset-pipeline/section-vocabulary.json",
  "tools/asset-pipeline/shadow-library.json",
  WASM_PARITY_KEY_MODULE,
  "tools/asset-pipeline/third-party-track.json",
  "tools/cargo-reproducible.sh",
  "tools/e2e/package.json",
  "tools/e2e/src/library-bake-parity.ts",
  "tools/e2e/src/library-bake-rolling.ts",
  "tools/e2e/src/sweep-shard.ts",
  "tools/e2e/src/track-geometry-parity.ts",
  "tools/e2e/src/wheelset-rides-parity.ts",
];

export function wasmParityInputFiles(
  repoRoot: string,
  inputs: ReadonlyArray<string> = WASM_PARITY_INPUTS,
): ReadonlyArray<string> {
  const listing = execFileSync(
    "git",
    ["ls-files", "-z", "--", ...inputs.map((input) => `:(top,literal)${input}`)],
    { cwd: repoRoot, encoding: "utf8" },
  );
  return listing
    .split("\0")
    .filter((path) => path !== "")
    .toSorted();
}

export function wasmParityKey(
  repoRoot: string,
  inputs: ReadonlyArray<string> = WASM_PARITY_INPUTS,
): string {
  const files = wasmParityInputFiles(repoRoot, inputs);
  if (files.length === 0) throw new Error("git lists no WASM parity inputs");
  const key = createHash("sha256");
  for (const file of files) {
    const digest = createHash("sha256")
      .update(readFileSync(join(repoRoot, file)))
      .digest("hex");
    key.update(`${file}\0${digest}\n`);
  }
  return key.digest("hex");
}

const WORKFLOW = ".github/workflows/ci.yml";
const COMPILE_ENTRY = "tools/e2e/src/library-bake-parity.ts";
const ENGINE = "packages/engine-wasm";
const TS_PACKAGES = [
  "packages/catalog",
  "packages/domain",
  "packages/import",
  "packages/math",
  "packages/schema",
];
const OTHER_SWEEP_INPUTS = new Set([
  "docs/verified-facts/geometry.json",
  "docs/verified-facts/track-catalog.json",
  "docs/verified-facts/track-gate.json",
  "tools/asset-pipeline/third-party-track.json",
  "tools/e2e/src/library-bake-rolling.ts",
  "tools/e2e/src/track-geometry-parity.ts",
  "tools/e2e/src/wheelset-rides-parity.ts",
]);

function compileWorkflow(text: string): string {
  const lines = text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
  const global: string[] = [];
  const jobs = new Map<string, string>();
  let inJobs = false;
  let current: string | null = null;
  for (const line of lines) {
    const content = line.replace(/\r?\n$/u, "");
    if (/^[^\s#]/u.test(content)) {
      inJobs = content === "jobs:";
      current = null;
      global.push(line);
      continue;
    }
    if (!inJobs) {
      global.push(line);
      continue;
    }
    if (/^ {2}\S/u.test(content) && !/^ {2}#/u.test(content)) {
      const job = /^ {2}([A-Za-z0-9_-]+):\s*(?:#.*)?$/u.exec(content)?.[1];
      if (job === undefined || jobs.has(job)) return text;
      current = job;
      jobs.set(job, line);
      continue;
    }
    if (current === null) global.push(line);
    else jobs.set(current, (jobs.get(current) ?? "") + line);
  }
  if (!jobs.has("compile-parity")) return text;

  const selected = new Set<string>(["compile-parity"]);
  for (const job of selected) {
    const body = jobs.get(job);
    if (body === undefined) return text;
    const needs = /^ {4}needs:[ \t]*(.*)$/mu.exec(body);
    if (needs === null) continue;
    let names: string[];
    const value = (needs[1] ?? "").trim();
    if (value === "") {
      const rest = body
        .slice(needs.index + needs[0].length)
        .split("\n")
        .slice(1);
      names = [];
      for (const line of rest) {
        const item = /^ {6}- ([A-Za-z0-9_-]+)\s*$/u.exec(line)?.[1];
        if (item === undefined) break;
        names.push(item);
      }
      if (names.length === 0) return text;
    } else {
      const inner = value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
      names = inner.split(",").map((name) => name.trim());
    }
    for (const name of names) {
      if (!jobs.has(name)) return text;
      selected.add(name);
    }
  }
  const relevant = [...jobs].filter(([name]) => selected.has(name)).map(([, body]) => body);
  if (/(?:^|[\s[{,])(?:&|\*)[A-Za-z_][\w-]*/mu.test(text)) return text;
  return [...global, ...relevant].join("");
}

interface CargoSection {
  readonly header: string;
  readonly body: string;
}

function cargoSections(text: string): ReadonlyArray<CargoSection> {
  return text.split(/\n(?=\[)/u).map((section) => {
    const end = section.indexOf("\n");
    return end < 0
      ? { header: section.trim(), body: "" }
      : { header: section.slice(0, end).trim(), body: section.slice(end + 1) };
  });
}

export function compileParityInputFiles(
  repoRoot: string,
  buildOnly = false,
): ReadonlyArray<string> {
  const tracked = new Set(
    execFileSync("git", ["ls-files", "-z"], {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    })
      .split("\0")
      .filter((path) => path !== ""),
  );
  const read = (file: string): string => readFileSync(join(repoRoot, file), "utf8");
  const files = new Set<string>();
  const add = (input: string): void => {
    if (tracked.has(input)) {
      files.add(input);
      return;
    }
    for (const file of tracked) if (file.startsWith(`${input}/`)) files.add(file);
  };

  for (const input of WASM_PARITY_INPUTS) {
    if (
      input === WORKFLOW ||
      input === "crates" ||
      TS_PACKAGES.includes(input) ||
      OTHER_SWEEP_INPUTS.has(input)
    )
      continue;
    add(input);
  }
  add(WORKFLOW);

  const workflow = compileWorkflow(read(WORKFLOW));
  const actions = new Set<string>();
  const collectActions = (text: string): void => {
    for (const match of text.matchAll(/uses:\s*\.\/(\.github\/actions\/[^\s@]+)/gu)) {
      const action = match[1];
      if (action === undefined || actions.has(action)) continue;
      actions.add(action);
      add(action);
      for (const file of tracked) {
        if (file === `${action}/action.yml` || file === `${action}/action.yaml`)
          collectActions(read(file));
      }
    }
  };
  collectActions(workflow);

  for (const file of [".cargo", "rust-toolchain", ".npmrc", ".node-version", ".nvmrc"]) add(file);

  const rootCargo = read("Cargo.toml");
  const crateNames = new Map<string, string>();
  for (const file of tracked) {
    const dir = /^(crates\/[^/]+)\/Cargo\.toml$/u.exec(file)?.[1];
    if (dir === undefined) continue;
    const name = /^\[package\][^[]*?^name\s*=\s*"([^"]+)"/mu.exec(read(file))?.[1];
    if (name !== undefined) crateNames.set(name, dir);
  }

  const workspaceDependencies = new Map<string, string>();
  for (const section of cargoSections(rootCargo)) {
    if (section.header !== "[workspace.dependencies]") continue;
    for (const line of section.body.split("\n")) {
      const dep = /^([\w-]+)\s*=.*\bpath\s*=\s*"([^"]+)"/u.exec(line);
      if (dep?.[1] !== undefined && dep[2] !== undefined)
        workspaceDependencies.set(dep[1], posix.normalize(dep[2]));
    }
  }

  const closure = (roots: ReadonlyArray<string>): Set<string> => {
    const dirs = new Set<string>();
    for (const root of roots) {
      const dir = crateNames.get(root);
      if (dir === undefined) throw new Error(`no crate is named ${root}`);
      dirs.add(dir);
    }
    for (const dir of dirs) {
      for (const section of cargoSections(read(`${dir}/Cargo.toml`))) {
        const header = section.header;
        if (!/dependencies/u.test(header) || /dev-dependencies/u.test(header)) continue;
        const names = new Set<string>();
        const table = /dependencies\.([\w-]+)\]$/u.exec(header)?.[1];
        if (table !== undefined) names.add(table);
        for (const line of section.body.split("\n")) {
          const dep = /^\s*([\w-]+)\s*(?:\.|=)/u.exec(line)?.[1];
          if (dep !== undefined) names.add(dep);
        }
        for (const name of names) {
          const workspace = workspaceDependencies.get(name);
          if (workspace !== undefined) dirs.add(workspace);
        }
        for (const path of section.body.matchAll(/\bpath\s*=\s*"([^"]+)"/gu)) {
          if (path[1] !== undefined) dirs.add(posix.normalize(posix.join(dir, path[1])));
        }
      }
      if (!tracked.has(`${dir}/Cargo.toml`))
        throw new Error(`crate ${dir} has no tracked Cargo.toml`);
    }
    return dirs;
  };

  const beforeCrates = new Set(files);
  files.clear();
  let compilerCrates: Set<string>;
  try {
    const manifest = JSON.parse(read(`${ENGINE}/package.json`)) as {
      scripts?: { build?: string };
    };
    const build = manifest.scripts?.build ?? "";
    const built = [...build.matchAll(/\s-p\s+(\S+)/gu)].map((match) => match[1] ?? "");
    if (!built.includes("brick-compile-wasm")) throw new Error("unknown engine build");
    compilerCrates = closure(["brick-compile-wasm"]);
    for (const dir of compilerCrates) add(dir);
    for (const dir of closure(built)) {
      if (!compilerCrates.has(dir)) add(`${dir}/Cargo.toml`);
    }
    for (const file of tracked) {
      if (file.startsWith("crates/") && !/^crates\/[^/]+\//u.test(file)) files.add(file);
    }

    const scanned = new Set<string>();
    for (const file of files) {
      if (!file.endsWith(".rs") || scanned.has(file)) continue;
      scanned.add(file);
      const source = read(file);
      for (const match of source.matchAll(
        /(?:\binclude(?:_str|_bytes)?!\s*\(|#\s*\[\s*path\s*=)\s*/gu,
      )) {
        const argument = source.slice(match.index + match[0].length);
        const literal = /^"([^"]+)"\s*[),\]]/u.exec(argument)?.[1];
        if (literal !== undefined) {
          const target = posix.normalize(posix.join(posix.dirname(file), literal));
          if (tracked.has(target)) {
            const crate = /^(crates\/[^/]+)\//u.exec(target)?.[1];
            if (crate !== undefined && !compilerCrates.has(crate)) {
              const name = [...crateNames].find(([, dir]) => dir === crate)?.[0];
              if (name === undefined) throw new Error(`no crate contains ${target}`);
              for (const dir of closure([name])) {
                compilerCrates.add(dir);
                add(dir);
              }
            } else add(target);
          } else {
            add("crates");
          }
        } else if (!/^concat!\s*\(\s*env!\s*\(\s*"OUT_DIR"\s*\)/u.test(argument)) {
          add("crates");
        }
      }
    }
  } catch {
    add("crates");
  }

  if (buildOnly) {
    for (const input of [
      WORKFLOW,
      "Cargo.lock",
      "Cargo.toml",
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "rust-toolchain.toml",
      "rust-toolchain",
      ".cargo",
      ".npmrc",
      ".node-version",
      ".nvmrc",
      ENGINE,
      "tools/cargo-reproducible.sh",
      WASM_PARITY_KEY_MODULE,
      ".github/actions/pnpm-install",
    ])
      add(input);
    return [...files].toSorted();
  }
  for (const file of beforeCrates) files.add(file);

  const packages = new Map<string, { dir: string; exports: unknown }>();
  for (const file of tracked) {
    if (!/^(?:packages|tools)\/[^/]+\/package\.json$/u.test(file)) continue;
    const manifest = JSON.parse(read(file)) as { name?: string; exports?: unknown };
    if (manifest.name !== undefined)
      packages.set(manifest.name, { dir: posix.dirname(file), exports: manifest.exports });
  }

  const resolveModule = (from: string, specifier: string): string | undefined => {
    if (specifier.startsWith("./") || specifier.startsWith("../"))
      return posix.normalize(posix.join(posix.dirname(from), specifier));
    if (!specifier.startsWith("@brr/")) return undefined;
    const [scope, name, ...rest] = specifier.split("/");
    const pkg = packages.get(`${scope}/${name}`);
    if (pkg === undefined) return "";
    add(`${pkg.dir}/package.json`);
    const key = rest.length === 0 ? "." : `./${rest.join("/")}`;
    const exports = pkg.exports;
    const target =
      typeof exports === "object" && exports !== null
        ? (exports as Record<string, unknown>)[key]
        : undefined;
    return typeof target === "string" ? posix.normalize(posix.join(pkg.dir, target)) : "";
  };

  const modules = new Set<string>([COMPILE_ENTRY]);
  let complete = true;
  for (const file of modules) {
    if (!tracked.has(file)) {
      complete = false;
      break;
    }
    files.add(file);
    if (file.endsWith(".json")) continue;
    if (!/\.(?:[cm]?[jt]s)$/u.test(file)) {
      complete = false;
      break;
    }
    const source = read(file);
    for (const match of source.matchAll(
      /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/gu,
    )) {
      const target = resolveModule(file, match[1] ?? "");
      if (target !== undefined) modules.add(target);
    }
    for (const match of source.matchAll(/["']((?:\.{1,2}\/|@brr\/)[^"'\n]+)["']/gu)) {
      const target = resolveModule(file, match[1] ?? "");
      if (target !== undefined && tracked.has(target)) modules.add(target);
    }
    if (/\b(?:import|require)\s*\(\s*[^"'`\s)]/u.test(source)) complete = false;
    if (/\b(?:import|require)\s*\(\s*`/u.test(source)) complete = false;
    const dir = /^(packages\/[^/]+)\//u.exec(file)?.[1];
    if (dir !== undefined) add(`${dir}/package.json`);
  }
  if (!complete) {
    for (const input of WASM_PARITY_INPUTS) add(input);
  }
  return [...files].toSorted();
}

function hashFiles(
  repoRoot: string,
  files: ReadonlyArray<string>,
  workflow: (text: string) => string,
): string {
  if (files.length === 0) throw new Error("git lists no WASM parity inputs");
  const key = createHash("sha256");
  for (const file of files) {
    const bytes = readFileSync(join(repoRoot, file));
    const digest = createHash("sha256")
      .update(file === WORKFLOW ? workflow(bytes.toString("utf8")) : bytes)
      .digest("hex");
    key.update(`${file}\0${digest}\n`);
  }
  return key.digest("hex");
}

export function compileParityKey(repoRoot: string): string {
  return hashFiles(repoRoot, compileParityInputFiles(repoRoot), compileWorkflow);
}

export function compileParityBuildKey(repoRoot: string): string {
  return hashFiles(repoRoot, compileParityInputFiles(repoRoot, true), compileWorkflow);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
  const key =
    process.argv[2] === "--build" ? compileParityBuildKey(repoRoot) : compileParityKey(repoRoot);
  process.stdout.write(`${key}\n`);
}
