import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { argv, stderr, stdout } from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const OUTPUT_LIMIT_BYTES = 1 << 28;
const ROOT_DIRECTORY = ".";
const SWEEP_ENTRIES = [
  ":(top,glob)tools/e2e/src/*-parity.ts",
  ":(top)tools/asset-pipeline/src/library-bake/cli.ts",
  ":(top)tools/asset-pipeline/src/library/cli.ts",
];
const SWEPT_INPUTS = [
  ":(top,glob)crates/**",
  ":(top)Cargo.toml",
  ":(top)Cargo.lock",
  ":(top)rust-toolchain.toml",
  ":(top)clippy.toml",
  ":(top,glob).cargo/**",
  ":(top)package.json",
  ":(top)pnpm-lock.yaml",
  ":(top)pnpm-workspace.yaml",
  ":(top).github/workflows/ci.yml",
  ":(top,glob).github/actions/**",
  ":(top,glob)tools/asset-pipeline/*.json",
  ":(top,glob)tools/asset-pipeline/shadow-patches/**",
  ":(top,glob)docs/verified-facts/**",
];
const GLYPH_PARITY_SCRIPT = "glyph-parity";
const MODEL_ARGUMENT = /--model\s+(\S+)/g;

interface RootManifest {
  readonly scripts?: Readonly<Record<string, string>>;
}

interface CruisedModule {
  readonly source: string;
  readonly coreModule?: boolean;
  readonly couldNotResolve?: boolean;
}

interface Cruise {
  readonly modules: ReadonlyArray<CruisedModule>;
}

function run(command: string, args: ReadonlyArray<string>): string {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: OUTPUT_LIMIT_BYTES,
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with ${String(result.status)}`);
  }
  return result.stdout;
}

function lines(text: string): ReadonlyArray<string> {
  return text.split("\n").filter((line) => line !== "");
}

function trackedFiles(pathspecs: ReadonlyArray<string>): ReadonlyArray<string> {
  return lines(run("git", ["ls-files", "--", ...pathspecs]));
}

function sweepEntries(): ReadonlyArray<string> {
  for (const pathspec of SWEEP_ENTRIES) {
    if (trackedFiles([pathspec]).length === 0) {
      throw new Error(`no tracked file matches the sweep entry ${pathspec}`);
    }
  }
  return trackedFiles(SWEEP_ENTRIES);
}

function importedFiles(entries: ReadonlyArray<string>): ReadonlyArray<string> {
  const cruise = JSON.parse(
    run("pnpm", [
      "exec",
      "depcruise",
      "--config",
      ".dependency-cruiser.json",
      "--output-type",
      "json",
      ...entries,
    ]),
  ) as Cruise;
  const unresolved = cruise.modules.filter((module) => module.couldNotResolve === true);
  if (unresolved.length > 0) {
    throw new Error(
      `dependency-cruiser could not resolve ${unresolved.map((m) => m.source).join(", ")}`,
    );
  }
  const files = cruise.modules
    .filter((module) => module.coreModule !== true && !module.source.includes("node_modules/"))
    .map((module) => module.source);
  const missing = entries.filter((entry) => !files.includes(entry));
  if (missing.length > 0) {
    throw new Error(`dependency-cruiser did not report the entries ${missing.join(", ")}`);
  }
  return files;
}

function packageManifests(files: ReadonlyArray<string>): ReadonlyArray<string> {
  const packages = trackedFiles([":(top,glob)**/package.json"]).map((manifest) => ({
    manifest,
    prefix: dirname(manifest) === ROOT_DIRECTORY ? "" : `${dirname(manifest)}/`,
  }));
  return packages
    .filter(({ prefix }) => files.some((file) => file.startsWith(prefix)))
    .map(({ manifest }) => manifest);
}

function sweptCode(): ReadonlySet<string> {
  const files = importedFiles(sweepEntries());
  return new Set([...files, ...packageManifests(files)]);
}

function glyphParityModels(): ReadonlyArray<string> {
  const manifest = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as RootManifest;
  const script = manifest.scripts?.[GLYPH_PARITY_SCRIPT];
  if (script === undefined) {
    throw new Error(`the root package.json has no ${GLYPH_PARITY_SCRIPT} script`);
  }
  const models = [...script.matchAll(MODEL_ARGUMENT)].flatMap((match) =>
    match[1] === undefined ? [] : [`:(top)${match[1]}`],
  );
  if (models.length === 0) {
    throw new Error(`the ${GLYPH_PARITY_SCRIPT} script names no --model`);
  }
  return models;
}

function changedFiles(base: string, head: string, pathspecs: ReadonlyArray<string>) {
  return lines(run("git", ["diff", "--name-only", "--no-renames", base, head, "--", ...pathspecs]));
}

const [base, head = "HEAD"] = argv.slice(2);
if (base === undefined) throw new Error("usage: parity-inputs.ts <base> [<head>]");
const code = sweptCode();
const inputs = new Set(changedFiles(base, head, [...SWEPT_INPUTS, ...glyphParityModels()]));
const touched = changedFiles(base, head, []).filter((file) => inputs.has(file) || code.has(file));
stderr.write(
  touched.length === 0
    ? `parity sweeps: this change touches none of the ${code.size} modules and manifests the sweeps import, nor their inputs\n`
    : `parity sweeps: this change touches ${touched.length} file(s) the sweeps read:\n${touched.map((file) => `  ${file}\n`).join("")}`,
);
stdout.write(`sweep=${String(touched.length > 0)}\n`);
