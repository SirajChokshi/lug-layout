import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { PASS_INPUTS, PASS_NAMES, passInputFiles, passKey, type PassName } from "./pass-key.ts";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const RECORD_ACTION = "./.github/actions/record-input-key-pass";
const GATEABLE_ACTIONS = new Set([
  "actions/cache/restore@v4",
  "actions/cache/save@v4",
  "actions/upload-artifact@v4",
  "dtolnay/rust-toolchain@master",
  "Swatinem/rust-cache@v2",
  "./.github/actions/ldraw-inputs",
]);
const CHECK_COMMANDS = ["pnpm ", "cargo ", "node ", "target/"];
const COMMAND_SEPARATOR = " && ";
const UNKNOWN_OPTION = "--only-load-modules";
const STOPPED_BEFORE_WORK = /ERR_PARSE_ARGS_UNKNOWN_OPTION|usage: /u;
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

function gate(name: PassName): string {
  return `\${{ github.event_name != 'pull_request' || steps.${name}-pass.outputs.hit != 'true' }}`;
}

function recordCondition(name: PassName): string {
  return `\${{ github.ref == 'refs/heads/main' && steps.${name}-pass.outputs.hit != 'true' }}`;
}

function repoPath(path: string): string {
  return relative(repoRoot, path).split(sep).join("/");
}

function ciSteps(): ReadonlyArray<string> {
  const workflow = readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8");
  return workflow.split(/\n(?= {6}- )/u).slice(1);
}

function field(step: string, name: string): string | null {
  return new RegExp(`^ +(?:- )?${name}: (?<value>.+)$`, "mu").exec(step)?.groups?.["value"] ?? null;
}

function trackedUnder(path: string): ReadonlyArray<string> {
  return passInputFiles(repoRoot, [path]);
}

function workspacePackages(): ReadonlyMap<string, string> {
  const manifests = execFileSync("git", ["ls-files", "--", "*package.json"], {
    cwd: repoRoot,
    encoding: "utf8",
  })
    .split("\n")
    .filter((path) => path !== "" && path !== "package.json");
  return new Map(
    manifests.map((path) => [
      String(JSON.parse(readFileSync(join(repoRoot, path), "utf8")).name),
      dirname(path),
    ]),
  );
}

interface NodeRun {
  readonly kind: "node";
  readonly packageDir: string;
  readonly nodeFlags: ReadonlyArray<string>;
  readonly entry: string;
}

type Check =
  | NodeRun
  | { readonly kind: "cargo" }
  | { readonly kind: "native"; readonly args: ReadonlyArray<string> };

function scriptOf(packageDir: string, script: string): string {
  const manifest = JSON.parse(readFileSync(join(repoRoot, packageDir, "package.json"), "utf8"));
  const text = manifest.scripts?.[script];
  if (typeof text !== "string") throw new Error(`${packageDir} has no script ${script}`);
  return text;
}

function nodeRun(packageDir: string, script: string): NodeRun {
  const words = scriptOf(packageDir, script).split(" ");
  const entry = words.find((word) => word.endsWith(".ts")) ?? "";
  if (words[0] !== "node" || entry === "") {
    throw new Error(`${packageDir}'s ${script} is not a node script`);
  }
  return {
    kind: "node",
    packageDir,
    nodeFlags: words.slice(1, words.indexOf(entry)),
    entry: join(repoRoot, packageDir, entry),
  };
}

function checksOf(command: string, packages: ReadonlyMap<string, string>): ReadonlyArray<Check> {
  const words = command.trim().split(/\s+/u);
  if (words[0] === "pnpm" && words[1] === "--filter") {
    const packageDir = packages.get(words[2] ?? "");
    if (packageDir === undefined) throw new Error(`no workspace package is named ${words[2]}`);
    return [nodeRun(packageDir, words[3] ?? "")];
  }
  if (words[0] === "pnpm") {
    return scriptOf(".", words[1] ?? "")
      .split(COMMAND_SEPARATOR)
      .flatMap((part) => checksOf(part, packages));
  }
  if (words[0] === "cargo" && words[1] === "build") return [{ kind: "cargo" }];
  if (words[0]?.startsWith("target/release/")) return [{ kind: "native", args: words.slice(1) }];
  throw new Error(`a gated step runs ${command}, which this guard can't check`);
}

function filesLoadedBy({ packageDir, nodeFlags, entry }: NodeRun): {
  files: string[];
  stderr: string;
} {
  const run = spawnSync(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(RECORD_LOADED_FILES)}`,
      ...nodeFlags,
      entry,
      UNKNOWN_OPTION,
    ],
    { cwd: join(repoRoot, packageDir), encoding: "utf8" },
  );
  const files = run.stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((url) => repoPath(fileURLToPath(url)))
    .filter((path) => !path.split("/").includes("node_modules"));
  return { files, stderr: run.stderr };
}

function outsideBuiltOrPinned(path: string): boolean {
  return path !== "" && !BUILT_OR_PINNED_OUTPUTS.some((output) => path.startsWith(output));
}

function defaultPathsOf({ packageDir, entry }: NodeRun): ReadonlyArray<string> {
  const source = readFileSync(entry, "utf8");
  return [...source.matchAll(/default: "(?<path>\.\.?\/[^"]+)"/gu)]
    .map((match) => repoPath(resolve(join(repoRoot, packageDir), match.groups?.["path"] ?? "")))
    .filter(outsideBuiltOrPinned);
}

function problemsWith(check: Check, inputs: ReadonlySet<string>): ReadonlyArray<string> {
  switch (check.kind) {
    case "cargo":
      return trackedUnder("crates").filter((file) => !inputs.has(file));
    case "native":
      return check.args
        .filter(outsideBuiltOrPinned)
        .flatMap((arg) => trackedUnder(arg))
        .filter((file) => !inputs.has(file));
    case "node": {
      const entry = repoPath(check.entry);
      const { files, stderr } = filesLoadedBy(check);
      const loaded = files.includes(entry) ? [] : [`${entry} loaded no modules`];
      const stopped = STOPPED_BEFORE_WORK.test(stderr) ? [] : [`${entry} ran past its options`];
      const unhashed = [
        ...files,
        ...defaultPathsOf(check).flatMap((path) => trackedUnder(path)),
      ].filter((file) => !inputs.has(file));
      return [...loaded, ...stopped, ...unhashed];
    }
    default: {
      const unchecked: never = check;
      throw new Error(`unknown check ${JSON.stringify(unchecked)}`);
    }
  }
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

describe("the CI pass keys", () => {
  it.each(PASS_NAMES)(
    "list only inputs git tracks files under for %s, so a renamed input can't drop out of the key",
    (name) => {
      const files = passInputFiles(repoRoot, PASS_INPUTS[name]);
      const empty = PASS_INPUTS[name].filter(
        (input) => !files.some((file) => file === input || file.startsWith(`${input}/`)),
      );
      expect(empty).toEqual([]);
    },
  );

  it.each(PASS_NAMES)(
    "change the %s key when any file under any of its inputs changes or is added, and not for a file outside them",
    async (name) => {
      const inputs = PASS_INPUTS[name];
      scratch = await mkdtemp(join(tmpdir(), `pass-key-${name}-`));
      for (const input of inputs) await write(probeFor(input), "original");
      await write(UNLISTED_FILE, "original");
      execFileSync("git", ["init", "-q"], { cwd: scratch });
      execFileSync("git", ["add", "."], { cwd: scratch });
      let previous = passKey(scratch, inputs);

      await write(UNLISTED_FILE, "edited");
      expect(passKey(scratch, inputs)).toBe(previous);

      const unchanged: string[] = [];
      for (const input of inputs) {
        await write(probeFor(input), "edited");
        const next = passKey(scratch, inputs);
        if (next === previous) unchanged.push(input);
        previous = next;
      }
      expect(unchanged).toEqual([]);

      await write("crates/added.rs", "added");
      execFileSync("git", ["add", "crates/added.rs"], { cwd: scratch });
      expect(passKey(scratch, inputs)).not.toBe(previous);
    },
  );

  it.each(PASS_NAMES)(
    "let main's %s pass skip a CI step only through its gate, and record it only after every gated step, running no check",
    (name) => {
      const steps = ciSteps();
      const outputs = `steps.${name}-pass.outputs.`;
      const gated = steps.flatMap((step, index) =>
        field(step, "if") === gate(name) ? [index] : [],
      );
      const records = steps.flatMap((step, index) =>
        field(step, "if") === recordCondition(name) ? [index] : [],
      );
      expect(gated.length, `ci.yml gates steps on the ${name} pass`).toBeGreaterThan(0);
      expect(records.length).toBe(1);
      expect(Math.min(...records)).toBeGreaterThan(Math.max(...gated));
      expect(
        steps
          .filter((step) => step.includes(outputs))
          .map((step) => field(step, "if"))
          .filter((condition) => condition !== gate(name) && condition !== recordCondition(name)),
      ).toEqual([]);
      const record = steps[records[0] ?? -1] ?? "";
      expect(field(record, "uses")).toBe(RECORD_ACTION);
      expect(field(record, "run")).toBeNull();
    },
  );

  it.each(PASS_NAMES)(
    "hash every repository module and data file each step gated on the %s pass loads or reads",
    (name) => {
      const inputs = new Set(passInputFiles(repoRoot, PASS_INPUTS[name]));
      const packages = workspacePackages();
      const gated = ciSteps().filter((step) => field(step, "if") === gate(name));
      const actions = gated.flatMap((step) => field(step, "uses") ?? []);
      expect(actions.filter((action) => !GATEABLE_ACTIONS.has(action))).toEqual([]);
      expect(
        actions
          .filter((action) => action.startsWith("./"))
          .flatMap((action) => trackedUnder(action.slice(2)))
          .filter((file) => !inputs.has(file)),
      ).toEqual([]);
      const commands = gated.flatMap((step) => field(step, "run") ?? []);
      expect(
        commands.filter((command) => !CHECK_COMMANDS.some((check) => command.startsWith(check))),
      ).toEqual([]);
      const checks = commands.flatMap((command) => checksOf(command, packages));
      expect(checks.some((check) => check.kind === "node")).toBe(true);
      expect(checks.flatMap((check) => problemsWith(check, inputs))).toEqual([]);
    },
  );
});
