import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { WASM_PARITY_INPUTS, wasmParityInputFiles, wasmParityKey } from "./parity-key.ts";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const E2E_PACKAGE = "tools/e2e";
const E2E_FILTER_COMMAND = "pnpm --filter @brr/e2e ";
const CARGO_BUILD_COMMAND = "cargo build ";
const ENGINE_BUILD_COMMAND = "pnpm --filter @brr/engine-wasm build";
const PASS_OUTPUTS = "steps.wasm-parity-pass.outputs.";
const PARITY_GATE =
  "${{ steps.inputs.outputs.changed == 'true' && (github.event_name != 'pull_request' || steps.wasm-parity-pass.outputs.cache-hit != 'true') }}";
const REUSE_CONDITION =
  "${{ github.event_name == 'pull_request' && steps.wasm-parity-pass.outputs.cache-hit == 'true' }}";
const RECORD_CONDITION =
  "${{ github.ref == 'refs/heads/main' && steps.wasm-parity-pass.outputs.cache-hit != 'true' }}";
const CHECK_COMMANDS = ["pnpm ", "cargo "];
const UNKNOWN_OPTION = "--only-load-modules";
const BUILT_OR_PINNED_OUTPUTS = [".cache/", "target/", "packages/engine-wasm/dist/"];
const UNLISTED_FILE = "README.md";
const CACHE_PATH_LINE = /^ +(?:path: )?\.cache\//mu;
const CARGO_MANIFEST = "Cargo.toml";
const CARGO_WORKSPACE_FILES = [
  CARGO_MANIFEST,
  "Cargo.lock",
  "rust-toolchain.toml",
  "rust-toolchain",
  ".cargo/config.toml",
  ".cargo/config",
];
const BUILD_DEPENDENCY_SECTION = /^\[(?:target\..+\.)?(?:build-)?dependencies\]$/u;

const RECORD_LOADED_FILES = `
import { registerHooks } from "node:module";
registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith("file:")) process.stdout.write(url + "\\n");
    return nextLoad(url, context);
  },
});
`;

function repoPath(path: string): string {
  return relative(repoRoot, path).split(sep).join("/");
}

function ciSteps(): ReadonlyArray<string> {
  const workflow = readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8");
  return workflow.split(/\n(?= {6}- )/u).slice(1);
}

function conditionOf(step: string): string | null {
  return /^ +(?:- )?if: (?<condition>.+)$/mu.exec(step)?.groups?.["condition"] ?? null;
}

function commandOf(step: string): string {
  return /^ +(?:- )?run: (?<command>.+)$/mu.exec(step)?.groups?.["command"] ?? step;
}

function gatedCommands(): ReadonlyArray<string> {
  return ciSteps()
    .filter((step) => conditionOf(step) === PARITY_GATE)
    .map(commandOf);
}

function readRepoFile(path: string): string {
  return readFileSync(join(repoRoot, path), "utf8");
}

function trackedFilesUnder(path: string): ReadonlyArray<string> {
  return wasmParityInputFiles(repoRoot, [path]);
}

function gatedJobSteps(): ReadonlyArray<string> {
  const jobs = readRepoFile(".github/workflows/ci.yml").split(/\n(?= {2}[a-z0-9-]+:\n)/u);
  const gated = jobs.find((job) => job.includes(`if: ${PARITY_GATE}`));
  if (gated === undefined) throw new Error("no ci.yml job holds the parity gate");
  const steps = gated.split(/\n(?= {6}- )/u).slice(1);
  const actionSteps = steps.flatMap((step) => {
    const action = /^ +(?:- )?uses: \.\/(?<path>\.github\/actions\/[^\s@]+)$/mu.exec(step)
      ?.groups?.["path"];
    if (action === undefined) return [];
    return readRepoFile(`${action}/action.yml`)
      .split(/\n(?= {4}- )/u)
      .slice(1);
  });
  return [...steps, ...actionSteps];
}

function cacheKeyInputs(steps: ReadonlyArray<string>): ReadonlyArray<string> {
  return steps
    .filter((step) => /^ +(?:- )?uses: actions\/cache/mu.test(step))
    .filter((step) => CACHE_PATH_LINE.test(step))
    .flatMap((step) => [...step.matchAll(/hashFiles\((?<args>[^)]*)\)/gu)])
    .flatMap((match) => (match.groups?.["args"] ?? "").split(","))
    .map((arg) => arg.trim().replace(/^'|'$/gu, ""));
}

function manifestSections(manifest: string): ReadonlyArray<{ header: string; body: string }> {
  return manifest.split(/\n(?=\[)/u).map((section) => {
    const [header = "", ...body] = section.split("\n");
    return { header: header.trim(), body: body.join("\n") };
  });
}

function workspaceCrates(): {
  readonly dirByName: ReadonlyMap<string, string>;
  readonly dirByDependency: ReadonlyMap<string, string>;
} {
  const root = readRepoFile(CARGO_MANIFEST);
  const members = /^members = \[(?<list>[^\]]*)\]/mu.exec(root)?.groups?.["list"] ?? "";
  const dirByName = new Map<string, string>();
  for (const member of members.matchAll(/"(?<dir>[^"]+)"/gu)) {
    const dir = member.groups?.["dir"] ?? "";
    const name = /^\[package\][^[]*?^name = "(?<name>[^"]+)"/mu.exec(
      readRepoFile(`${dir}/${CARGO_MANIFEST}`),
    )?.groups?.["name"];
    if (name !== undefined) dirByName.set(name, dir);
  }
  const dirByDependency = new Map<string, string>();
  for (const { header, body } of manifestSections(root)) {
    if (header !== "[workspace.dependencies]") continue;
    for (const line of body.matchAll(/^(?<dep>[\w-]+) = \{[^}]*path = "(?<dir>[^"]+)"/gmu)) {
      dirByDependency.set(line.groups?.["dep"] ?? "", line.groups?.["dir"] ?? "");
    }
  }
  return { dirByName, dirByDependency };
}

function crateDirsBuiltWith(crate: string): ReadonlyArray<string> {
  const { dirByName, dirByDependency } = workspaceCrates();
  const start = dirByName.get(crate);
  if (start === undefined) throw new Error(`no workspace member is named ${crate}`);
  const dirs = new Set<string>([start]);
  for (const dir of dirs) {
    for (const { header, body } of manifestSections(readRepoFile(`${dir}/${CARGO_MANIFEST}`))) {
      if (!BUILD_DEPENDENCY_SECTION.test(header)) continue;
      for (const line of body.matchAll(
        /^(?<dep>[\w-]+)(?:\.workspace = true| = \{[^}]*workspace = true)/gmu,
      )) {
        const path = dirByDependency.get(line.groups?.["dep"] ?? "");
        if (path !== undefined) dirs.add(path);
      }
      for (const line of body.matchAll(/^[\w-]+ = \{[^}]*path = "(?<dir>[^"]+)"/gmu)) {
        dirs.add(repoPath(resolve(repoRoot, dir, line.groups?.["dir"] ?? "")));
      }
    }
  }
  return [...dirs];
}

function cargoBuildInputs(commands: ReadonlyArray<string>): ReadonlyArray<string> {
  const crates = commands
    .filter((command) => command.startsWith(CARGO_BUILD_COMMAND))
    .map((command) => / -p (?<crate>\S+)/u.exec(command)?.groups?.["crate"] ?? command);
  const workspaceFiles = CARGO_WORKSPACE_FILES.filter((file) => trackedFilesUnder(file).length > 0);
  return [...new Set([...workspaceFiles, ...crates.flatMap(crateDirsBuiltWith)])];
}

const ENGINE_PACKAGE = "packages/engine-wasm";

function engineBuildInputs(commands: ReadonlyArray<string>): ReadonlyArray<string> {
  if (!commands.includes(ENGINE_BUILD_COMMAND)) return [];
  const manifest = JSON.parse(readRepoFile(`${ENGINE_PACKAGE}/package.json`));
  const crates = String(manifest.scripts.build)
    .split("&&")
    .map((command) => command.trim())
    .filter((command) => command.startsWith(CARGO_BUILD_COMMAND))
    .flatMap((command) =>
      [...command.matchAll(/ -p (?<crate>\S+)/gu)].map(
        (match) => match.groups?.["crate"] ?? command,
      ),
    );
  return [
    ENGINE_PACKAGE,
    ...cargoBuildInputs(crates.map((crate) => `${CARGO_BUILD_COMMAND}-p ${crate}`)),
  ];
}

function notHashed(required: ReadonlyArray<string>): ReadonlyArray<string> {
  const hashed = new Set(wasmParityInputFiles(repoRoot));
  return required.filter((path) => {
    const files = trackedFilesUnder(path);
    return files.length === 0 || files.some((file) => !hashed.has(file));
  });
}

interface ScriptRun {
  readonly nodeFlags: ReadonlyArray<string>;
  readonly entry: string;
}

function e2eScript(name: string): ScriptRun {
  const manifest = JSON.parse(readFileSync(join(repoRoot, E2E_PACKAGE, "package.json"), "utf8"));
  const words = String(manifest.scripts[name]).split(" ");
  const entry = words.at(-1) ?? "";
  if (words[0] !== "node" || !entry.endsWith(".ts")) {
    throw new Error(`${name} is not a node script: ${manifest.scripts[name]}`);
  }
  return { nodeFlags: words.slice(1, -1), entry: join(repoRoot, E2E_PACKAGE, entry) };
}

function filesLoadedBy({ nodeFlags, entry }: ScriptRun): { files: string[]; stderr: string } {
  const run = spawnSync(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(RECORD_LOADED_FILES)}`,
      ...nodeFlags,
      entry,
      UNKNOWN_OPTION,
    ],
    { cwd: join(repoRoot, E2E_PACKAGE), encoding: "utf8" },
  );
  const files = run.stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((url) => repoPath(fileURLToPath(url)))
    .filter((path) => !path.split("/").includes("node_modules"));
  return { files, stderr: run.stderr };
}

function defaultPathsOf(entry: string): ReadonlyArray<string> {
  const source = readFileSync(entry, "utf8");
  return [...source.matchAll(/default: "(?<path>\.\.?\/[^"]+)"/gu)]
    .map((match) => repoPath(resolve(join(repoRoot, E2E_PACKAGE), match.groups?.["path"] ?? "")))
    .filter((path) => !BUILT_OR_PINNED_OUTPUTS.some((output) => path.startsWith(output)));
}

let scratch = "";

async function write(path: string, contents: string): Promise<void> {
  await mkdir(dirname(join(scratch, path)), { recursive: true });
  await writeFile(join(scratch, path), contents);
}

function probeFor(input: string): string {
  return statSync(join(repoRoot, input)).isDirectory() ? `${input}/probe` : input;
}

afterEach(async () => {
  if (scratch !== "") await rm(scratch, { recursive: true, force: true });
  scratch = "";
});

describe("the WASM parity key", () => {
  it("lists only inputs git tracks files under, so a renamed input can't drop out of the key", () => {
    const files = wasmParityInputFiles(repoRoot);
    const empty = WASM_PARITY_INPUTS.filter(
      (input) => !files.some((file) => file === input || file.startsWith(`${input}/`)),
    );
    expect(empty).toEqual([]);
  });

  it("changes when any file under any input changes or is added, and not for a file outside them", async () => {
    scratch = await mkdtemp(join(tmpdir(), "wasm-parity-key-"));
    for (const input of WASM_PARITY_INPUTS) await write(probeFor(input), "original");
    await write(UNLISTED_FILE, "original");
    execFileSync("git", ["init", "-q"], { cwd: scratch });
    execFileSync("git", ["add", "."], { cwd: scratch });
    let previous = wasmParityKey(scratch);

    await write(UNLISTED_FILE, "edited");
    expect(wasmParityKey(scratch)).toBe(previous);

    const unchanged: string[] = [];
    for (const input of WASM_PARITY_INPUTS) {
      await write(probeFor(input), "edited");
      const next = wasmParityKey(scratch);
      if (next === previous) unchanged.push(input);
      previous = next;
    }
    expect(unchanged).toEqual([]);

    await write("crates/added.rs", "added");
    execFileSync("git", ["add", "crates/added.rs"], { cwd: scratch });
    expect(wasmParityKey(scratch)).not.toBe(previous);
  });

  it("lets main's pass skip a CI step only through the parity gate, and runs no check under the reuse or record conditions", () => {
    const dependents = ciSteps().filter((step) => step.includes(PASS_OUTPUTS));
    expect(
      dependents.map(conditionOf).filter((condition) => condition === PARITY_GATE).length,
    ).toBeGreaterThan(0);
    expect(
      dependents
        .map(conditionOf)
        .filter(
          (condition) =>
            condition !== PARITY_GATE &&
            condition !== REUSE_CONDITION &&
            condition !== RECORD_CONDITION,
        ),
    ).toEqual([]);
    expect(
      dependents
        .filter((step) => conditionOf(step) !== PARITY_GATE)
        .map(commandOf)
        .filter((command) => CHECK_COMMANDS.some((check) => command.startsWith(check))),
    ).toEqual([]);
  });

  it("hashes every repository module and data file each gated CI step loads or reads", () => {
    const commands = gatedCommands();
    const scripts = commands
      .filter((command) => command.startsWith(E2E_FILTER_COMMAND))
      .map((command) => command.slice(E2E_FILTER_COMMAND.length));
    expect(scripts.length, "ci.yml gates its parity steps on the key").toBeGreaterThan(0);
    expect(
      commands.filter(
        (command) =>
          !command.startsWith(E2E_FILTER_COMMAND) &&
          !command.startsWith(CARGO_BUILD_COMMAND) &&
          command !== ENGINE_BUILD_COMMAND,
      ),
    ).toEqual([]);

    const inputs = new Set(wasmParityInputFiles(repoRoot));
    for (const script of scripts) {
      const run = e2eScript(script);
      const { files, stderr } = filesLoadedBy(run);
      expect(stderr, `${script} loaded all its modules and reached its options`).toContain(
        "ERR_PARSE_ARGS_UNKNOWN_OPTION",
      );
      expect(files).toContain(repoPath(run.entry));
      expect(files.filter((file) => !inputs.has(file))).toEqual([]);
      const read = defaultPathsOf(run.entry);
      expect(read.length, `${script} reads repository data`).toBeGreaterThan(0);
      expect(read.filter((file) => !inputs.has(file))).toEqual([]);
    }
  });

  it("hashes every file the gated cargo builds depend on and every file the gated job's .cache restores are keyed on", () => {
    const cargo = [...cargoBuildInputs(gatedCommands()), ...engineBuildInputs(gatedCommands())];
    const caches = cacheKeyInputs(gatedJobSteps());
    expect(cargo.length, "ci.yml gates cargo builds on the key").toBeGreaterThan(0);
    expect(
      caches.length,
      "the gated job restores .cache data keyed on pinned files",
    ).toBeGreaterThan(0);
    expect(notHashed([...cargo, ...caches])).toEqual([]);
  });
});
