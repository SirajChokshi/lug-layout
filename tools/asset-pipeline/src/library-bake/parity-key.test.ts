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
const PASS_OUTPUTS = "steps.wasm-parity-pass.outputs.";
const PARITY_GATE =
  "${{ steps.inputs.outputs.changed == 'true' && (github.event_name != 'pull_request' || steps.wasm-parity-pass.outputs.cache-hit != 'true') }}";
const REUSE_CONDITION =
  "${{ github.event_name == 'pull_request' && steps.wasm-parity-pass.outputs.cache-hit == 'true' }}";
const RECORD_CONDITION =
  "${{ github.ref == 'refs/heads/main' && steps.wasm-parity-pass.outputs.cache-hit != 'true' }}";
const CHECK_COMMANDS = ["pnpm ", "cargo "];
const UNKNOWN_OPTION = "--only-load-modules";
const BUILT_OR_PINNED_OUTPUTS = [".cache/", "target/"];
const UNLISTED_FILE = "README.md";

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
          !command.startsWith(E2E_FILTER_COMMAND) && !command.startsWith(CARGO_BUILD_COMMAND),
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
});
