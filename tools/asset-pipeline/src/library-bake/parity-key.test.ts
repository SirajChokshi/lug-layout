import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { BUNDLE_DATA_DIRECTORIES, BUNDLE_DATA_FILES } from "../bundle-data.ts";
import {
  COMPILER_CRATES,
  PASS_INPUTS,
  type PassName,
  UNLINKED_CRATE_MANIFESTS,
  WASM_PARITY_INPUTS,
  wasmParityInputFiles,
  wasmParityKey,
} from "./parity-key.ts";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const E2E_PACKAGE = "tools/e2e";
const E2E_FILTER_COMMAND = "pnpm --filter @brr/e2e ";
const CARGO_BUILD_COMMAND = "cargo build ";
const CARGO_PROGRAM = "cargo";
const ENGINE_BUILD_COMMAND = "pnpm --filter @brr/engine-wasm build";
const PASS_OUTPUTS = "steps.wasm-parity-pass.outputs.";
const PARITY_GATE =
  "${{ steps.inputs.outputs.changed == 'true' && ((github.event_name != 'pull_request' && env.BRANCH_PUSH != 'true') || steps.wasm-parity-pass.outputs.cache-hit != 'true') }}";
const REUSE_CONDITION =
  "${{ (github.event_name == 'pull_request' || env.BRANCH_PUSH == 'true') && steps.wasm-parity-pass.outputs.cache-hit == 'true' }}";
const RECORD_CONDITION =
  "${{ github.ref == 'refs/heads/main' && steps.wasm-parity-pass.outputs.cache-hit != 'true' }}";
const CHECK_COMMANDS = ["pnpm ", "cargo "];
const UNKNOWN_OPTION = "--only-load-modules";
const OPTIONS_REACHED = "options reached ";
const ENTRIES_VARIABLE = "WASM_PARITY_ENTRIES";
const LOADING_TIMEOUT_MS = 30_000;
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

const LOAD_EACH_ENTRY = `
for (const entry of JSON.parse(process.env.${ENTRIES_VARIABLE})) {
  try {
    await import(entry);
  } catch (error) {
    if (error?.code !== "ERR_PARSE_ARGS_UNKNOWN_OPTION") throw error;
    process.stdout.write("${OPTIONS_REACHED}" + entry + "\\n");
  }
}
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

type ExpressionValue = string | boolean;
type ExpressionContext = Readonly<Record<string, string>>;

function isTruthy(value: ExpressionValue): boolean {
  return value !== false && value !== "";
}

function evaluateExpression(expression: string, context: ExpressionContext): ExpressionValue {
  const body = /^\$\{\{(?<body>.*)\}\}$/su.exec(expression.trim())?.groups?.["body"] ?? expression;
  const tokens = [
    ...body.matchAll(/\s*(?<token>'[^']*'|==|!=|&&|\|\||!|\(|\)|,|[A-Za-z_][\w.-]*)/gu),
  ].map((match) => match.groups?.["token"] ?? "");
  let position = 0;
  const peek = (): string | undefined => tokens[position];
  const take = (expected?: string): string => {
    const token = tokens[position++];
    if (token === undefined || (expected !== undefined && token !== expected)) {
      throw new Error(`unexpected ${token ?? "end"} in ${expression}`);
    }
    return token;
  };
  const primary = (): ExpressionValue => {
    const token = take();
    if (token.startsWith("'")) return token.slice(1, -1);
    if (token === "(") {
      const value = or();
      take(")");
      return value;
    }
    if (peek() === "(") {
      take("(");
      const args: ExpressionValue[] = [or()];
      while (peek() === ",") {
        take(",");
        args.push(or());
      }
      take(")");
      if (token !== "startsWith") throw new Error(`unknown function ${token}`);
      return String(args[0]).toLowerCase().startsWith(String(args[1]).toLowerCase());
    }
    return context[token] ?? "";
  };
  const unary = (): ExpressionValue => {
    if (peek() !== "!") return primary();
    take("!");
    return !isTruthy(unary());
  };
  const comparison = (): ExpressionValue => {
    const left = unary();
    const operator = peek();
    if (operator !== "==" && operator !== "!=") return left;
    take();
    const equal = String(left).toLowerCase() === String(unary()).toLowerCase();
    return operator === "==" ? equal : !equal;
  };
  const and = (): ExpressionValue => {
    let value = comparison();
    while (peek() === "&&") {
      take();
      const right = comparison();
      value = isTruthy(value) ? right : value;
    }
    return value;
  };
  const or = (): ExpressionValue => {
    let value = and();
    while (peek() === "||") {
      take();
      const right = and();
      value = isTruthy(value) ? value : right;
    }
    return value;
  };
  const value = or();
  if (position !== tokens.length) throw new Error(`trailing ${peek()} in ${expression}`);
  return value;
}

function workflowEnvExpression(name: string): string {
  const expression = new RegExp(`^ {2}${name}: (?<expression>.+)$`, "mu").exec(
    readRepoFile(".github/workflows/ci.yml"),
  )?.groups?.["expression"];
  if (expression === undefined) throw new Error(`ci.yml sets no workflow env ${name}`);
  return expression;
}

function stepConditionWhere(matches: (step: string) => boolean, label: string): string {
  const condition = ciSteps().filter(matches).map(conditionOf)[0];
  if (condition === undefined || condition === null) throw new Error(`no ${label} step with an if`);
  return condition;
}

function readRepoFile(path: string): string {
  return readFileSync(join(repoRoot, path), "utf8");
}

function trackedFilesUnder(path: string): ReadonlyArray<string> {
  return wasmParityInputFiles(repoRoot, [path]);
}

function gatedJobSteps(): ReadonlyArray<string> {
  const jobs = readRepoFile(".github/workflows/ci.yml").split(/\n(?= {2}[a-z0-9-]+:\n)/u);
  const gated = jobs.filter((job) => job.includes(`if: ${PARITY_GATE}`));
  if (gated.length === 0) throw new Error("no ci.yml job holds the parity gate");
  const steps = gated.flatMap((job) => job.split(/\n(?= {6}- )/u).slice(1));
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
  const builds = String(manifest.scripts.build)
    .split("&&")
    .map((command) => command.trim())
    .flatMap((command) => {
      const program = /^(?<program>\S+) build /u.exec(command)?.groups?.["program"];
      return program === undefined ? [] : [{ program, command }];
    });
  const crates = builds.flatMap(({ command }) =>
    [...command.matchAll(/ -p (?<crate>\S+)/gu)].map((match) => match.groups?.["crate"] ?? command),
  );
  if (crates.length === 0) throw new Error(`${ENGINE_PACKAGE}'s build script runs no cargo build`);
  const wrappers = builds
    .filter(({ program }) => program !== CARGO_PROGRAM)
    .map(({ program }) => repoPath(resolve(repoRoot, ENGINE_PACKAGE, program)));
  return [
    ENGINE_PACKAGE,
    ...wrappers,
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

function repoPathsOutsideNodeModules(urls: ReadonlyArray<string>): ReadonlyArray<string> {
  return urls
    .map((url) => repoPath(fileURLToPath(url)))
    .filter((path) => !path.split("/").includes("node_modules"));
}

interface LoadedFiles {
  readonly files: ReadonlySet<string>;
  readonly optionsReached: ReadonlySet<string>;
  readonly stderr: string;
}

function filesLoadedBySameFlags(nodeFlags: ReadonlyArray<string>, entries: ReadonlyArray<string>) {
  const run = spawnSync(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(RECORD_LOADED_FILES)}`,
      ...nodeFlags,
      "--input-type=module",
      "--eval",
      LOAD_EACH_ENTRY,
      "--",
      UNKNOWN_OPTION,
    ],
    {
      cwd: join(repoRoot, E2E_PACKAGE),
      encoding: "utf8",
      env: {
        ...process.env,
        [ENTRIES_VARIABLE]: JSON.stringify(entries.map((entry) => pathToFileURL(entry).href)),
      },
    },
  );
  const lines = run.stdout.split("\n").filter((line) => line !== "");
  return {
    files: repoPathsOutsideNodeModules(lines.filter((line) => !line.startsWith(OPTIONS_REACHED))),
    optionsReached: repoPathsOutsideNodeModules(
      lines
        .filter((line) => line.startsWith(OPTIONS_REACHED))
        .map((line) => line.slice(OPTIONS_REACHED.length)),
    ),
    stderr: run.stderr,
  };
}

function filesLoadedBy(runs: ReadonlyArray<ScriptRun>): LoadedFiles {
  const byFlags = Map.groupBy(runs, ({ nodeFlags }) => nodeFlags.join(" "));
  const loaded = [...byFlags.values()].map((sameFlags) =>
    filesLoadedBySameFlags(
      sameFlags[0]?.nodeFlags ?? [],
      sameFlags.map(({ entry }) => entry),
    ),
  );
  return {
    files: new Set(loaded.flatMap(({ files }) => files)),
    optionsReached: new Set(loaded.flatMap(({ optionsReached }) => optionsReached)),
    stderr: loaded.map(({ stderr }) => stderr).join(""),
  };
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

  it(
    "hashes every repository module and data file each gated CI step loads or reads",
    () => {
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
      const runs = scripts.map(e2eScript);
      const entries = runs.map(({ entry }) => repoPath(entry));
      const { files, optionsReached, stderr } = filesLoadedBy(runs);
      expect(
        entries.filter((entry) => !optionsReached.has(entry)),
        `every gated script loaded all its modules and reached its options\n${stderr}`,
      ).toEqual([]);
      expect(entries.filter((entry) => !files.has(entry))).toEqual([]);
      expect([...files].filter((file) => !inputs.has(file))).toEqual([]);
      for (const [index, run] of runs.entries()) {
        const read = defaultPathsOf(run.entry);
        expect(read.length, `${scripts[index]} reads repository data`).toBeGreaterThan(0);
        expect(read.filter((file) => !inputs.has(file))).toEqual([]);
      }
    },
    LOADING_TIMEOUT_MS,
  );

  it("hashes every file the gated cargo builds depend on and every file each gated job's .cache restores are keyed on", () => {
    const cargo = [...cargoBuildInputs(gatedCommands()), ...engineBuildInputs(gatedCommands())];
    const caches = cacheKeyInputs(gatedJobSteps());
    expect(cargo.length, "ci.yml gates cargo builds on the key").toBeGreaterThan(0);
    expect(
      caches.length,
      "the gated job restores .cache data keyed on pinned files",
    ).toBeGreaterThan(0);
    expect(notHashed([...cargo, ...caches])).toEqual([]);
  });

  it("reuses main's pass only on a pull request or branch push that finds the marker, runs the sweeps on every other run, and records only on main", () => {
    const sweeps = stepConditionWhere(
      (step) => commandOf(step) === `${E2E_FILTER_COMMAND}library-bake-parity`,
      "parity sweep",
    );
    const reuse = stepConditionWhere(
      (step) => commandOf(step).startsWith("cat .cache/wasm-parity-pass/"),
      "reuse",
    );
    const record = stepConditionWhere(
      (step) => step.includes("name: Record main's pass of the WASM parity steps"),
      "record",
    );
    const branchPush = workflowEnvExpression("BRANCH_PUSH");
    const runs = {
      pullRequest: { event: "pull_request", ref: "refs/pull/1/merge" },
      branchPush: { event: "push", ref: "refs/heads/topic" },
      mainPush: { event: "push", ref: "refs/heads/main" },
      queueTail: { event: "push", ref: "refs/heads/siraj/queue-tail-1" },
      nightly: { event: "schedule", ref: "refs/heads/main" },
      dispatch: { event: "workflow_dispatch", ref: "refs/heads/topic" },
    } as const;
    const lookups = { hit: "true", miss: "false", skipped: "" } as const;
    const outcome = (run: keyof typeof runs, lookup: keyof typeof lookups): string => {
      const { event, ref } = runs[run];
      const github = { "github.event_name": event, "github.ref": ref };
      const context = {
        ...github,
        "env.BRANCH_PUSH": String(evaluateExpression(branchPush, github)),
        "steps.inputs.outputs.changed": lookup === "skipped" ? "false" : "true",
        "steps.wasm-parity-pass.outputs.cache-hit": lookups[lookup],
      };
      return [sweeps, reuse, record]
        .map((condition, index) =>
          isTruthy(evaluateExpression(condition, context))
            ? ["sweeps", "reuse", "record"][index]
            : "",
        )
        .filter((step) => step !== "")
        .join("+");
    };

    expect({
      pullRequestHit: outcome("pullRequest", "hit"),
      pullRequestMiss: outcome("pullRequest", "miss"),
      pullRequestUnchanged: outcome("pullRequest", "skipped"),
      branchPushHit: outcome("branchPush", "hit"),
      branchPushMiss: outcome("branchPush", "miss"),
      branchPushUnchanged: outcome("branchPush", "skipped"),
      mainPushHit: outcome("mainPush", "hit"),
      mainPushMiss: outcome("mainPush", "miss"),
      queueTailHit: outcome("queueTail", "hit"),
      queueTailMiss: outcome("queueTail", "miss"),
      nightlyHit: outcome("nightly", "hit"),
      nightlyMiss: outcome("nightly", "miss"),
      dispatchHit: outcome("dispatch", "hit"),
      dispatchMiss: outcome("dispatch", "miss"),
    }).toEqual({
      pullRequestHit: "reuse",
      pullRequestMiss: "sweeps",
      pullRequestUnchanged: "",
      branchPushHit: "reuse",
      branchPushMiss: "sweeps",
      branchPushUnchanged: "",
      mainPushHit: "sweeps",
      mainPushMiss: "sweeps+record",
      queueTailHit: "sweeps",
      queueTailMiss: "sweeps",
      nightlyHit: "sweeps",
      nightlyMiss: "sweeps+record",
      dispatchHit: "sweeps",
      dispatchMiss: "sweeps",
    });
  });
});

const LIBRARY_JOB = "library-connectors";
const LAYOUT_REFERENCES =
  /\b(brick_layout|brick_layout_wasm|brick_pins|brick_roads|brick_rolling|brick_track|lug_engine|layout_inputs)\b/u;
const LAYOUT_MODULE_DECLARATION = "pub mod layout_inputs;";
const CLI_LIBRARY = "crates/brick-compile-cli";
const LAYOUT_MODULE = "crates/brick-compile-cli/src/layout_inputs.rs";
const SETUP_OR_CACHE =
  /uses: (?:\.\/\.github\/actions\/(?:pnpm-install|ldraw-inputs)|actions\/cache\/|dtolnay\/rust-toolchain|Swatinem\/rust-cache)/u;
const SAFETY_BUILDS = [
  "cargo build --release --quiet -p brick-compile-cli --bin shadow-patches --bin library-connectors --bin track-geometry --bin model-glyphs",
  ENGINE_BUILD_COMMAND,
];
const ROOT_IDENTIFIERS: Readonly<Record<string, string>> = {
  REPO_ROOT: ".",
  repoRoot: ".",
  root: "tools/e2e/../..",
  toolRoot: "tools/asset-pipeline",
};
const JOINED_ROOT =
  /join\(\s*(?<root>REPO_ROOT|repoRoot|toolRoot)\s*,(?<parts>(?:\s*"[^"]+"\s*,?)+)\s*\)/gu;
const COMMAND_PATH = /(?:^|\s)(?<path>(?:docs|packages|infra|apps|tools|crates)\/[\w.@/-]+)/gu;
const BUNDLE_DATA_USE = /\b(?<table>BUNDLE_DATA_FILES|BUNDLE_DATA_DIRECTORIES)\.(?<key>\w+)/gu;

interface LibraryPass {
  readonly name: Exclude<PassName, "wasm-parity">;
  readonly cacheKey: string;
  readonly commands: ReadonlyArray<string>;
}

const LIBRARY_PASSES: ReadonlyArray<LibraryPass> = [
  {
    name: "library-connectors",
    cacheKey: "library-connectors-pass-v1-",
    commands: [
      "pnpm --filter @brr/asset-pipeline ldraw-library shadow-patches --check",
      "pnpm --filter @brr/asset-pipeline library-connectors --check",
    ],
  },
  {
    name: "glyph-parity",
    cacheKey: "glyph-parity-pass-v1-",
    commands: ["pnpm glyph-parity"],
  },
];

function passGate(pass: LibraryPass): string {
  return `\${{ steps.inputs.outputs.changed == 'true' && ((github.event_name != 'pull_request' && env.BRANCH_PUSH != 'true') || steps.${pass.name}-pass.outputs.cache-hit != 'true') }}`;
}

function libraryJobSteps(): ReadonlyArray<string> {
  const jobs = readRepoFile(".github/workflows/ci.yml").split(/\n(?= {2}[a-z0-9-]+:\n)/u);
  const job = jobs.find((block) => block.startsWith(`  ${LIBRARY_JOB}:\n`));
  if (job === undefined) throw new Error(`ci.yml has no ${LIBRARY_JOB} job`);
  return job.split(/\n(?= {6}- )/u).slice(1);
}

function packageScripts(directory: string): Readonly<Record<string, string>> {
  return JSON.parse(readRepoFile(directory === "." ? "package.json" : `${directory}/package.json`))
    .scripts;
}

function packageDirectory(name: string): string {
  const found = wasmParityInputFiles(repoRoot, ["apps", "packages", "tools"])
    .filter((file) => file.endsWith("/package.json"))
    .map((file) => dirname(file))
    .find((directory) => JSON.parse(readRepoFile(`${directory}/package.json`)).name === name);
  if (found === undefined) throw new Error(`no workspace package ${name}`);
  return found;
}

interface Expanded {
  readonly directory: string;
  readonly command: string;
}

function expand(command: string, directory = "."): ReadonlyArray<Expanded> {
  return command
    .split("&&")
    .map((part) => part.trim())
    .flatMap((part) => {
      const filtered = /^pnpm --filter (?<pkg>@brr\/[\w-]+) (?<script>[\w:-]+)(?<args>.*)$/u.exec(
        part,
      )?.groups;
      if (filtered !== undefined) {
        const inner = packageDirectory(filtered["pkg"] ?? "");
        const script = packageScripts(inner)[filtered["script"] ?? ""];
        if (script === undefined) throw new Error(`${part} names no script`);
        return expand(`${script}${filtered["args"] ?? ""}`, inner);
      }
      const root = /^pnpm (?:run )?(?<script>[\w:-]+)$/u.exec(part)?.groups;
      if (root !== undefined && directory === ".") {
        const script = packageScripts(".")[root["script"] ?? ""];
        if (script === undefined) throw new Error(`${part} names no script`);
        return expand(script);
      }
      return [{ directory, command: part }];
    });
}

function actionCommands(action: string): ReadonlyArray<string> {
  return [...readRepoFile(`${action}/action.yml`).matchAll(/^\s+run: (?<command>.+)$/gmu)].map(
    (match) => match.groups?.["command"] ?? "",
  );
}

function expandedCommands(pass: LibraryPass): ReadonlyArray<Expanded> {
  const gated = libraryJobSteps().filter((step) => conditionOf(step) === passGate(pass));
  const actions = gated.flatMap((step) => {
    const action = /uses: \.\/(?<path>\.github\/actions\/[^\s@]+)/u.exec(step)?.groups?.["path"];
    return action === undefined ? [] : actionCommands(action);
  });
  return [...pass.commands, ...actions].flatMap((command) => expand(command));
}

function nodeRun({ directory, command }: Expanded): ScriptRun | null {
  const words = command.split(" ");
  const entry = words.find((word) => word.endsWith(".ts"));
  if (words[0] !== "node" || entry === undefined) return null;
  return {
    nodeFlags: words.slice(1, words.indexOf(entry)),
    entry: join(repoRoot, directory, entry),
  };
}

const RECORD_OPENED_FILES = `
import fs from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { resolve as resolvePath } from "node:path";
import { pathToFileURL as toUrl } from "node:url";
const note = (path) => {
  try {
    process.stdout.write("opened " + (path instanceof URL ? path.href : toUrl(resolvePath(String(path))).href) + "\\n");
  } catch {}
};
for (const [owner, names] of [
  [fs, ["readFileSync", "openSync", "readdirSync", "existsSync", "statSync"]],
  [fsp, ["readFile", "open", "readdir", "stat", "access"]],
]) {
  for (const name of names) {
    const original = owner[name];
    owner[name] = function (path, ...rest) {
      note(path);
      return original.call(this, path, ...rest);
    };
  }
}
syncBuiltinESMExports();
`;

interface Touch {
  readonly loaded: ReadonlyArray<string>;
  readonly opened: ReadonlyArray<string>;
}

const touches = new Map<string, Touch>();

function touchedBy(run: ScriptRun): Touch {
  const cached = touches.get(run.entry);
  if (cached !== undefined) return cached;
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(RECORD_LOADED_FILES + RECORD_OPENED_FILES)}`,
      ...run.nodeFlags,
      run.entry,
      UNKNOWN_OPTION,
    ],
    { cwd: dirname(run.entry), encoding: "utf8", timeout: LOADING_TIMEOUT_MS },
  );
  const lines = result.stdout.split("\n");
  const touch = {
    loaded: repoPathsOutsideNodeModules(lines.filter((line) => line.startsWith("file:"))),
    opened: repoPathsOutsideNodeModules(
      lines.filter((line) => line.startsWith("opened file:")).map((line) => line.slice(7)),
    ),
  };
  touches.set(run.entry, touch);
  return touch;
}

function namedPaths(file: string): ReadonlyArray<string> {
  const source = readRepoFile(file);
  const joined = [...source.matchAll(JOINED_ROOT)].map((match) => {
    const base = ROOT_IDENTIFIERS[match.groups?.["root"] ?? ""] ?? ".";
    const parts = [...(match.groups?.["parts"] ?? "").matchAll(/"(?<part>[^"]+)"/gu)].map(
      (part) => part.groups?.["part"] ?? "",
    );
    return repoPath(resolve(repoRoot, base, ...parts));
  });
  const tables = [...source.matchAll(BUNDLE_DATA_USE)].map((match) => {
    const table =
      match.groups?.["table"] === "BUNDLE_DATA_FILES" ? BUNDLE_DATA_FILES : BUNDLE_DATA_DIRECTORIES;
    return (table as Readonly<Record<string, string>>)[match.groups?.["key"] ?? ""] ?? "";
  });
  return [...joined, ...tables];
}

function isWorkspaceManifest(file: string): boolean {
  return file.endsWith("/package.json");
}

function manifestOf(file: string): ReadonlyArray<string> {
  const owner = manifestDirectories().find((directory) => file.startsWith(`${directory}/`));
  return owner === undefined ? [] : [`${owner}/package.json`];
}

function manifestDirectories(): ReadonlyArray<string> {
  return wasmParityInputFiles(repoRoot, ["apps", "packages", "tools"])
    .filter(isWorkspaceManifest)
    .map((file) => dirname(file))
    .toSorted((a, b) => b.length - a.length);
}

function nativeBins(
  commands: ReadonlyArray<Expanded>,
  loaded: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const text = [
    ...commands.map(({ command }) => command),
    ...loaded.filter((file) => file.endsWith(".ts")).map(readRepoFile),
  ].join("\n");
  const patterns = [
    /--bin(?:"|')?(?:,\s*|\s+)(?:"|')?(?<bin>[a-z][a-z0-9-]*)/gu,
    /target\/release\/(?<bin>[a-z][a-z0-9-]*)/gu,
    /"target", "release", "(?<bin>[a-z][a-z0-9-]*)"/gu,
    /BINARY_NAME = "(?<bin>[^"]+)"/gu,
  ];
  const names = [
    ...patterns.flatMap((pattern) => [...text.matchAll(pattern)]),
    ...[...text.matchAll(/buildReleaseBinaries\((?<args>[^)]*)\)/gu)].flatMap((match) => [
      ...(match.groups?.["args"] ?? "").matchAll(/"(?<bin>[^"]+)"/gu),
    ]),
  ].map((match) => match.groups?.["bin"] ?? "");
  return [...new Set(names)]
    .filter((bin) => trackedFilesUnder(`${CLI_LIBRARY}/src/bin/${bin}.rs`).length > 0)
    .toSorted();
}

function cliModulesReached(bins: ReadonlyArray<string>): ReadonlyArray<string> {
  const library = readRepoFile(`${CLI_LIBRARY}/src/lib.rs`);
  const declared = [...library.matchAll(/^(?:pub )?mod (?<module>\w+);/gmu)].map(
    (match) => match.groups?.["module"] ?? "",
  );
  const sources = bins.map((bin) => readRepoFile(`${CLI_LIBRARY}/src/bin/${bin}.rs`));
  const reached = new Set<string>([`${CLI_LIBRARY}/src/lib.rs`]);
  const pending = [...sources];
  for (let source = pending.pop(); source !== undefined; source = pending.pop()) {
    for (const module of declared) {
      const file = `${CLI_LIBRARY}/src/${module}.rs`;
      const used = new RegExp(
        `\\b(?:brick_compile_cli|crate)::(?:${module}\\b|\\{[^}]*\\b${module}\\b)`,
        "u",
      );
      if (!reached.has(file) && used.test(source)) {
        reached.add(file);
        pending.push(readRepoFile(file));
      }
    }
  }
  return [...reached];
}

const EXPECTED_BINS: Readonly<Record<LibraryPass["name"], ReadonlyArray<string>>> = {
  "library-connectors": [
    "ldconfig-colors",
    "library-connectors",
    "shadow-patches",
    "track-gate",
    "track-geometry",
  ],
  "glyph-parity": [
    "ldconfig-colors",
    "model-glyphs",
    "road-cells",
    "section-vocabulary",
    "shadow-patches",
    "table-plane",
    "track-gate",
    "track-geometry",
  ],
};

describe.each(LIBRARY_PASSES)("the $name pass", (pass) => {
  const hashed = (): ReadonlySet<string> =>
    new Set(wasmParityInputFiles(repoRoot, PASS_INPUTS[pass.name]));
  const unhashed = (paths: ReadonlyArray<string>): ReadonlyArray<string> => {
    const files = hashed();
    return [...new Set(paths)].filter((path) => {
      if (path === "" || path.startsWith("..")) return false;
      const tracked = trackedFilesUnder(path);
      return tracked.some((file) => !files.has(file));
    });
  };

  it("lists only inputs git tracks files under", () => {
    const files = hashed();
    expect(
      PASS_INPUTS[pass.name].filter(
        (input) => ![...files].some((file) => file === input || file.startsWith(`${input}/`)),
      ),
    ).toEqual([]);
  });

  it("keys main's marker on its own inputs and gates exactly its checks", () => {
    const steps = libraryJobSteps();
    const key = steps.find((step) => step.includes(`id: ${pass.name}-key\n`)) ?? "";
    expect(key).toContain(
      `key=${pass.cacheKey}$(node tools/asset-pipeline/src/library-bake/parity-key-cli.ts ${pass.name})`,
    );
    const lookup = steps.find((step) => step.includes(`id: ${pass.name}-pass\n`)) ?? "";
    expect(lookup).toContain(`key: \${{ steps.${pass.name}-key.outputs.key }}`);
    expect(lookup).not.toContain("restore-keys");
    const gated = steps.filter((step) => conditionOf(step) === passGate(pass));
    expect(gated.filter((step) => !SETUP_OR_CACHE.test(step)).map(commandOf)).toEqual(
      pass.commands,
    );
    const unexplained = steps
      .filter((step) => step.includes(`steps.${pass.name}-pass.outputs.`))
      .filter(
        (step) =>
          conditionOf(step) !== passGate(pass) &&
          !SETUP_OR_CACHE.test(step) &&
          commandOf(step) !== `cat .cache/${pass.name}-pass/pass.txt` &&
          !SAFETY_BUILDS.includes(commandOf(step)) &&
          !step.includes("name: Record main's pass"),
      );
    expect(unexplained).toEqual([]);
  });

  it("still builds what it compiles from the layout crates when it reuses main's pass", () => {
    const steps = libraryJobSteps();
    const branchPush = workflowEnvExpression("BRANCH_PUSH");
    const github = { "github.event_name": "pull_request", "github.ref": "refs/pull/1/merge" };
    const context = {
      ...github,
      "env.BRANCH_PUSH": String(evaluateExpression(branchPush, github)),
      "steps.inputs.outputs.changed": "true",
      [`steps.${pass.name}-pass.outputs.cache-hit`]: "true",
    };
    const built = steps.filter((step) => {
      const condition = conditionOf(step);
      return condition !== null && isTruthy(evaluateExpression(condition, context));
    });
    const commands = built.map(commandOf);
    expect(commands.filter((command) => command.includes("--bin model-glyphs"))).toHaveLength(1);
    expect(commands.includes(ENGINE_BUILD_COMMAND)).toBe(pass.name === "glyph-parity");
    expect(commands.filter((command) => pass.commands.includes(command))).toEqual([]);
  });

  it("records main's pass only on main, after every check it gates", () => {
    const steps = libraryJobSteps();
    const lastGated = steps.findLastIndex((step) => conditionOf(step) === passGate(pass));
    const save = steps.findIndex(
      (step) =>
        step.includes("actions/cache/save") && step.includes(`path: .cache/${pass.name}-pass`),
    );
    expect(save).toBeGreaterThan(lastGated);
    const writes = steps.filter(
      (step) =>
        step.includes(`.cache/${pass.name}-pass`) &&
        !step.includes("actions/cache/restore") &&
        !commandOf(step).startsWith("cat "),
    );
    const record = `\${{ github.ref == 'refs/heads/main' && steps.${pass.name}-pass.outputs.cache-hit != 'true' }}`;
    expect(writes.map(conditionOf)).toEqual([record, record]);
  });

  it("reuses main's pass only on a pull request or branch push that finds the marker", () => {
    const steps = libraryJobSteps();
    const check = steps.find((step) => commandOf(step) === pass.commands[0]) ?? "";
    const reuse =
      steps.find((step) => commandOf(step) === `cat .cache/${pass.name}-pass/pass.txt`) ?? "";
    const branchPush = workflowEnvExpression("BRANCH_PUSH");
    const outcome = (event: string, ref: string, hit: string): string => {
      const github = { "github.event_name": event, "github.ref": ref };
      const context = {
        ...github,
        "env.BRANCH_PUSH": String(evaluateExpression(branchPush, github)),
        "steps.inputs.outputs.changed": "true",
        [`steps.${pass.name}-pass.outputs.cache-hit`]: hit,
      };
      return [
        isTruthy(evaluateExpression(conditionOf(check) ?? "", context)) ? "check" : "",
        isTruthy(evaluateExpression(conditionOf(reuse) ?? "", context)) ? "reuse" : "",
      ]
        .filter((step) => step !== "")
        .join("+");
    };
    expect({
      pullRequestHit: outcome("pull_request", "refs/pull/1/merge", "true"),
      pullRequestMiss: outcome("pull_request", "refs/pull/1/merge", "false"),
      branchPushHit: outcome("push", "refs/heads/topic", "true"),
      mainHit: outcome("push", "refs/heads/main", "true"),
      queueTailHit: outcome("push", "refs/heads/siraj/queue-tail-1", "true"),
      nightlyHit: outcome("schedule", "refs/heads/main", "true"),
      dispatchHit: outcome("workflow_dispatch", "refs/heads/topic", "true"),
    }).toEqual({
      pullRequestHit: "reuse",
      pullRequestMiss: "check",
      branchPushHit: "reuse",
      mainHit: "check",
      queueTailHit: "check",
      nightlyHit: "check",
      dispatchHit: "check",
    });
  });

  it(
    "hashes every repository module its checks load and every repository file they name",
    () => {
      const commands = expandedCommands(pass);
      const runs = commands.flatMap((command) => nodeRun(command) ?? []);
      expect(runs.length).toBeGreaterThan(0);
      const touched = runs.map(touchedBy);
      const loaded = [...new Set(touched.flatMap(({ loaded: files }) => files))];
      expect(
        runs.map(({ entry }) => repoPath(entry)).filter((entry) => !loaded.includes(entry)),
      ).toEqual([]);
      const commandsPaths = commands.flatMap(({ command }) =>
        [...command.matchAll(COMMAND_PATH)].map((match) => match.groups?.["path"] ?? ""),
      );
      const opened = touched
        .flatMap(({ opened: files }) => files)
        .filter((file) => !isWorkspaceManifest(file));
      expect(
        unhashed([
          ...loaded,
          ...opened,
          ...loaded.flatMap(manifestOf),
          ...commandsPaths,
          ...runs.map(({ entry }) => repoPath(entry)).flatMap(namedPaths),
        ]),
      ).toEqual([]);
    },
    LOADING_TIMEOUT_MS,
  );

  it(
    "hashes every compiler crate and every crate's manifest, and its native commands reach no layout crate",
    () => {
      const members = [...workspaceCrates().dirByName.values()];
      expect(unhashed(members.map((dir) => `${dir}/${CARGO_MANIFEST}`))).toEqual([]);
      expect(unhashed(COMPILER_CRATES)).toEqual([]);
      expect(
        members
          .filter((dir) => !COMPILER_CRATES.includes(dir))
          .map((dir) => `${dir}/${CARGO_MANIFEST}`)
          .toSorted(),
      ).toEqual(UNLINKED_CRATE_MANIFESTS.toSorted());
      const commands = expandedCommands(pass);
      const loaded = commands.flatMap((command) => {
        const run = nodeRun(command);
        return run === null ? [] : touchedBy(run).loaded;
      });
      const bins = nativeBins(commands, loaded);
      expect(bins).toEqual(EXPECTED_BINS[pass.name]);
      const binFiles = bins.map((bin) => `${CLI_LIBRARY}/src/bin/${bin}.rs`);
      const reached = [...binFiles, ...cliModulesReached(bins)];
      expect(
        reached.filter(
          (file) =>
            file === LAYOUT_MODULE ||
            LAYOUT_REFERENCES.test(readRepoFile(file).replace(LAYOUT_MODULE_DECLARATION, "")),
        ),
      ).toEqual([]);
      const compilerSources = COMPILER_CRATES.filter((dir) => dir !== CLI_LIBRARY)
        .flatMap((dir) => wasmParityInputFiles(repoRoot, [dir]))
        .filter((file) => file.endsWith(".rs"));
      expect(compilerSources.filter((file) => LAYOUT_REFERENCES.test(readRepoFile(file)))).toEqual(
        [],
      );
    },
    LOADING_TIMEOUT_MS,
  );
});
