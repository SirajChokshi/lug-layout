import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  compileParityBuildKey,
  compileParityInputFiles,
  compileParityKey,
  WASM_PARITY_INPUTS,
  wasmParityInputFiles,
  wasmParityKey,
} from "./parity-key.ts";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const E2E_PACKAGE = "tools/e2e";
const E2E_FILTER_COMMAND = "pnpm --filter @brr/e2e ";
const COMPILE_SWEEP_SHARD = " --shard ${{ matrix.shard }}/6";
const CARGO_BUILD_COMMAND = "cargo build ";
const CARGO_PROGRAM = "cargo";
const ENGINE_BUILD_COMMAND = "pnpm --filter @brr/engine-wasm build";
const PASS_OUTPUTS = "steps.wasm-parity-pass.outputs.";
const PARITY_GATE =
  "${{ steps.inputs.outputs.changed == 'true' && ((github.event_name != 'pull_request' && env.BRANCH_PUSH != 'true') || steps.wasm-parity-pass.outputs.cache-hit != 'true') }}";
const COMPILE_BUILD_CONDITION =
  "${{ steps.inputs.outputs.changed == 'true' && ((github.event_name != 'pull_request' && env.BRANCH_PUSH != 'true') || steps.wasm-parity-pass.outputs.cache-hit != 'true') && steps.compiler-build.outputs.cache-hit != 'true' }}";
const COMPILE_BUILD_KEY_COMMAND =
  'echo "key=compile-parity-wasm-v1-$(node tools/asset-pipeline/src/library-bake/parity-key.ts --build)" >> "$GITHUB_OUTPUT"';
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
    .filter(
      (step) => conditionOf(step) === PARITY_GATE || conditionOf(step) === COMPILE_BUILD_CONDITION,
    )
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
        .filter(
          (step) =>
            conditionOf(step) !== PARITY_GATE &&
            !(
              conditionOf(step) === COMPILE_BUILD_CONDITION &&
              commandOf(step) === ENGINE_BUILD_COMMAND
            ) &&
            conditionOf(step) !== REUSE_CONDITION &&
            conditionOf(step) !== RECORD_CONDITION,
        )
        .map(conditionOf),
    ).toEqual([]);
    expect(
      dependents
        .filter(
          (step) =>
            conditionOf(step) !== PARITY_GATE &&
            !(
              conditionOf(step) === COMPILE_BUILD_CONDITION &&
              commandOf(step) === ENGINE_BUILD_COMMAND
            ),
        )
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
        .map((command) => command.slice(E2E_FILTER_COMMAND.length).split(" ", 1).join(""));
      expect(scripts.length, "ci.yml gates its parity steps on the key").toBeGreaterThan(0);
      expect(
        commands.filter(
          (command) =>
            !command.startsWith(E2E_FILTER_COMMAND) &&
            !command.startsWith(CARGO_BUILD_COMMAND) &&
            command !== ENGINE_BUILD_COMMAND &&
            command !== COMPILE_BUILD_KEY_COMMAND &&
            !(
              /^ +uses: actions\/cache\/restore@v4$/mu.test(command) &&
              command.includes("id: compiler-build\n") &&
              command.includes("path: packages/engine-wasm/dist/brick-compile.wasm")
            ),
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
      (step) =>
        commandOf(step) === `${E2E_FILTER_COMMAND}library-bake-parity${COMPILE_SWEEP_SHARD}`,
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

describe("the compile parity key", () => {
  it(
    "covers every module the compile sweep loads and every crate of its compiler build",
    () => {
      const files = new Set(compileParityInputFiles(repoRoot));
      const { files: loaded, optionsReached } = filesLoadedBy([e2eScript("library-bake-parity")]);
      expect([...optionsReached]).toContain("tools/e2e/src/library-bake-parity.ts");
      expect([...loaded].filter((file) => !files.has(file))).toEqual([]);

      const build = new Set(compileParityInputFiles(repoRoot, true));
      const engine = engineBuildInputs([ENGINE_BUILD_COMMAND]);
      const compiler = crateDirsBuiltWith("brick-compile-wasm");
      for (const dir of compiler) {
        expect({
          dir,
          missing: trackedFilesUnder(dir).filter((file) => !files.has(file) || !build.has(file)),
        }).toEqual({ dir, missing: [] });
      }
      for (const input of engine) {
        const manifest = input.startsWith("crates/") ? `${input}/Cargo.toml` : input;
        expect({
          input,
          missing: trackedFilesUnder(manifest).filter((file) => !build.has(file)),
        }).toEqual({ input, missing: [] });
      }
      expect(files.has("crates/brick-layout-wasm/src/lib.rs")).toBe(false);
      expect(files.has("tools/e2e/src/track-geometry-parity.ts")).toBe(false);
    },
    LOADING_TIMEOUT_MS,
  );

  it(
    "changes for inputs of the compile sweep and stays the same for unrelated jobs and crates",
    async () => {
      scratch = await mkdtemp(join(tmpdir(), "compile-parity-key-"));
      const original = compileParityInputFiles(repoRoot);
      const copied = new Set([
        ...original,
        ...trackedFilesUnder("crates").filter((file) => file.endsWith("/Cargo.toml")),
        "crates/brick-layout-wasm/src/lib.rs",
        ...trackedFilesUnder("crates/brick-sim-wasm"),
      ]);
      for (const file of copied) {
        await mkdir(dirname(join(scratch, file)), { recursive: true });
        await copyFile(join(repoRoot, file), join(scratch, file));
      }
      execFileSync("git", ["init", "-q"], { cwd: scratch });
      execFileSync("git", ["add", "."], { cwd: scratch });

      const initial = compileParityKey(scratch);
      const initialBuild = compileParityBuildKey(scratch);
      expect(compileParityKey(scratch)).toBe(initial);

      const change = async (file: string, edit: (text: string) => string): Promise<void> => {
        const path = join(scratch, file);
        const before = readFileSync(path, "utf8");
        await writeFile(path, edit(before));
      };

      const workflowPath = ".github/workflows/ci.yml";
      const workflow = readFileSync(join(scratch, workflowPath), "utf8");

      await change(workflowPath, (text) =>
        text.replace(
          "\n  track-geometry-parity:\n",
          "\n  track-geometry-parity:\n    # unrelated\n",
        ),
      );
      expect(compileParityKey(scratch)).toBe(initial);
      await writeFile(join(scratch, workflowPath), workflow);

      await change("crates/brick-layout-wasm/src/lib.rs", (text) => `${text}\n// unrelated\n`);
      expect(compileParityKey(scratch)).toBe(initial);

      const relevant: Array<[string, (text: string) => string]> = [
        [
          workflowPath,
          (text) => text.replace("\n  compile-parity:\n", "\n  compile-parity:\n    # changed\n"),
        ],
        [workflowPath, (text) => text.replace("\nenv:\n", "\nenv:\n  # changed\n")],
        [
          workflowPath,
          (text) =>
            text.replace("\n  library-prebuild:\n", "\n  library-prebuild:\n    # changed\n"),
        ],
        ["crates/brick-compile/src/lib.rs", (text) => `${text}\n// changed\n`],
        ["crates/brick-layout-wasm/Cargo.toml", (text) => `${text}\n# changed\n`],
        ["tools/e2e/src/library-bake-parity.ts", (text) => `${text}\n// changed\n`],
        ["tools/asset-pipeline/library-bake.json", (text) => `${text}\n`],
        ["tools/asset-pipeline/ldraw.lock.json", (text) => `${text}\n`],
      ];
      for (const [file, edit] of relevant) {
        const path = join(scratch, file);
        const before = readFileSync(path, "utf8");
        await change(file, edit);
        expect({ file, unchanged: compileParityKey(scratch) === initial }).toEqual({
          file,
          unchanged: false,
        });
        await writeFile(path, before);
      }

      const compilerManifest = "crates/brick-compile-wasm/Cargo.toml";
      await change(compilerManifest, (text) =>
        text.replace(
          "\n[dependencies]\n",
          '\n[dependencies]\nbrick-sim-wasm = { path = "../brick-sim-wasm" }\n',
        ),
      );
      expect(compileParityInputFiles(scratch)).toContain("crates/brick-sim-wasm/src/lib.rs");
      expect(compileParityBuildKey(scratch)).not.toBe(initialBuild);
      await writeFile(
        join(scratch, compilerManifest),
        readFileSync(join(repoRoot, compilerManifest)),
      );

      await change("tools/asset-pipeline/library-bake.json", (text) => `${text}\n`);
      expect(compileParityBuildKey(scratch)).toBe(initialBuild);
    },
    LOADING_TIMEOUT_MS,
  );
});
