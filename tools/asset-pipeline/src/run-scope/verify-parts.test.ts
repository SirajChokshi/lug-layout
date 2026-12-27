import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { WORKFLOW_FILE } from "./run-scope.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const workflow = readFileSync(join(repoRoot, WORKFLOW_FILE), "utf8");
const rootScripts = (
  JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
    scripts: Readonly<Record<string, string>>;
  }
).scripts;

const SETUP_ACTIONS = [
  "actions/checkout@v4",
  "dtolnay/rust-toolchain@master",
  "Swatinem/rust-cache@v2",
  "hashicorp/setup-terraform@v3",
  "./.github/actions/pnpm-install",
  "./.github/actions/part-bundle",
  "./.github/actions/ldraw-inputs",
];
const RUST_CACHE_ACTION = "Swatinem/rust-cache@v2";
const RUST_PARTS = ["rust", "wasm"];
const BUILDS_RUST = /\bcargo\b|wasi-test-runner/;
const JOB_HEADER = /^ {2}([A-Za-z0-9_-]+):\s*$/;
const STEP_START = /^ {6}- /;
const WORK = /^\s*(?:- )?(run|uses):\s*(.+)$/m;
const CONDITION = /^\s*(?:- )?if:\s*(.+)$/m;
const PART_LIST = /^ {8}part: \[([^\]]*)\]$/m;
const SHARD_LIST = /^ {8}shard: \[([^\]]*)\]$/m;
const NAMED_PART = /matrix\.part == '([\w-]+)'/g;
const ONE_PART_AND_ITS_GUARD = /^\$\{\{ matrix\.part == '[\w-]+'(?: && (.+))? \}\}$/;
const PNPM_SCRIPT = /^pnpm\s+([\w:-]+)\s*$/;
const QUOTED = /'[^']*'/g;
const PARENTHESIZED = /\([^()]*\)/g;
const ADMITTED_MAIN_RUN =
  "!cancelled() && github.ref == 'refs/heads/main' && (needs.main-turn.result == 'skipped' || (needs.main-turn.result == 'success' && needs.main-turn.outputs.run == 'true'))";
const MISSED = "steps.cache.outputs.cache-hit != 'true'";

interface Step {
  readonly text: string;
  readonly kind: string;
  readonly work: string;
  readonly condition: string | undefined;
}

function jobBlock(job: string): string {
  const lines = workflow.split("\n");
  const from = lines.indexOf(`  ${job}:`);
  if (from < 0) throw new Error(`ci.yml has no ${job} job`);
  const length = lines.slice(from + 1).findIndex((line) => JOB_HEADER.test(line));
  return lines.slice(from, length < 0 ? undefined : from + 1 + length).join("\n");
}

function stepsOf(job: string): ReadonlyArray<Step> {
  const steps: string[][] = [];
  for (const line of jobBlock(job).split("\n")) {
    if (STEP_START.test(line)) steps.push([]);
    steps.at(-1)?.push(line);
  }
  return steps.map((lines) => {
    const text = lines.join("\n");
    const work = WORK.exec(text);
    if (!work?.[1] || !work[2]) throw new Error(`a step of ${job} neither runs nor uses:\n${text}`);
    return { text, kind: work[1], work: work[2].trim(), condition: CONDITION.exec(text)?.[1] };
  });
}

function listed(job: string, list: RegExp): ReadonlyArray<string> {
  const found = list.exec(jobBlock(job))?.[1];
  if (found === undefined) throw new Error(`${job} has no such matrix list`);
  return found.split(",").map((entry) => entry.trim());
}

function partsNamedBy(step: Step): ReadonlyArray<string> {
  return [...step.text.matchAll(NAMED_PART)].flatMap((match) => (match[1] ? [match[1]] : []));
}

function isSetup(step: Step): boolean {
  if (step.work === "./.github/actions/rust-workspace-cache") return true;
  return (
    step.kind === "uses" && SETUP_ACTIONS.includes(step.work) && partsNamedBy(step).length === 0
  );
}

function topLevelOf(expression: string): string {
  const outer = expression.replace(PARENTHESIZED, "");
  return outer === expression ? outer : topLevelOf(outer);
}

function runsInOnePartOnly({ condition }: Step): boolean {
  const guard = condition === undefined ? null : ONE_PART_AND_ITS_GUARD.exec(condition);
  if (!guard) return false;
  const outer = topLevelOf((guard[1] ?? "").replace(QUOTED, ""));
  return !outer.includes("||") && !/[()']/.test(outer);
}

function buildsRust(command: string): boolean {
  const script = PNPM_SCRIPT.exec(command)?.[1];
  return BUILDS_RUST.test(script ? (rootScripts[script] ?? command) : command);
}

describe("verify's parts", () => {
  const parts = listed("verify", PART_LIST);
  const work = stepsOf("verify").filter((step) => !isSetup(step));

  it("runs every step that isn't setup in exactly one part the matrix lists", () => {
    expect({
      some: work.length > 0,
      notInOnePart: work
        .filter((step) => partsNamedBy(step).length !== 1 || !runsInOnePartOnly(step))
        .map((step) => step.work),
      inNoListedPart: work
        .filter((step) => !partsNamedBy(step).every((part) => parts.includes(part)))
        .map((step) => step.work),
    }).toEqual({ some: true, notInOnePart: [], inNoListedPart: [] });
  });

  it("lists each part once and leaves none without a step", () => {
    expect({
      repeated: parts.filter((part, at) => parts.indexOf(part) !== at),
      empty: parts.filter((part) => !work.some((step) => partsNamedBy(step).includes(part))),
    }).toEqual({ repeated: [], empty: [] });
  });

  it("runs each command once", () => {
    const commands = work.map((step) => {
      const mode = /^\s+mode:\s*(\S+)\s*$/m.exec(step.text)?.[1];
      return mode === undefined ? step.work : `${step.work} ${mode}`;
    });

    expect(commands.filter((command, at) => commands.indexOf(command) !== at)).toEqual([]);
  });

  it("restores the Rust cache the pull request lanes read in every part, and saves it in none", () => {
    const caches = stepsOf("verify").filter((step) => step.work === RUST_CACHE_ACTION);

    expect(
      caches.map((step) => ({
        shared: step.text.includes("shared-key: verify\n"),
        neverSaves: step.text.includes('save-if: "false"'),
        everyPart: partsNamedBy(step).length === 0 && step.condition === undefined,
      })),
    ).toEqual([{ shared: true, neverSaves: true, everyPart: true }]);
  });
});

describe("the rust-cache job", () => {
  const steps = stepsOf("rust-cache");
  const cache = steps.filter((step) => step.work === RUST_CACHE_ACTION);
  const builds = steps.filter((step) => step.kind === "run");

  it("fills the key verify's parts read, on admitted main runs alone, and keeps what it built when a check fails", () => {
    expect({
      admittedMainOnly: jobBlock("rust-cache").startsWith(
        `  rust-cache:\n    needs: main-turn\n    if: \${{ ${ADMITTED_MAIN_RUN} }}\n`,
      ),
      caches: cache.map((step) => ({
        named: step.text.includes("- id: cache\n"),
        shared: step.text.includes("shared-key: verify\n"),
        onFailure: step.text.includes("cache-on-failure: true"),
        saves: !step.text.includes("save-if"),
      })),
    }).toEqual({
      admittedMainOnly: true,
      caches: [{ named: true, shared: true, onFailure: true, saves: true }],
    });
  });

  it("builds only when the key is missing, and goes on to the next build when one fails", () => {
    expect({
      some: builds.length > 0,
      unguarded: steps
        .filter((step) => steps.indexOf(step) > steps.indexOf(cache[0] ?? step))
        .filter((step) => step.work !== "./.github/actions/rust-workspace-cache")
        .filter((step) => !step.condition?.includes(MISSED))
        .map((step) => step.work),
      stopped: builds
        .filter((step) => !step.condition?.startsWith("${{ !cancelled() && "))
        .map((step) => step.work),
    }).toEqual({ some: true, unguarded: [], stopped: [] });
  });

  it("runs every Rust command of verify's Rust parts, and builds the engine modules and each release binary verify builds", () => {
    const ran = builds.map((step) => step.work);
    const rustCommands = stepsOf("verify")
      .filter((step) => step.kind === "run" && buildsRust(step.work))
      .filter((step) => partsNamedBy(step).some((part) => RUST_PARTS.includes(part)))
      .map((step) => step.work);
    const releaseBuilds = ran.filter((command) => command.startsWith("cargo build --release "));

    expect({
      some: rustCommands.length > 0,
      notRun: rustCommands.filter((command) => !ran.includes(command)),
      engineModules: ran.includes("pnpm --filter @brr/engine-wasm build"),
      binaries: ["pins-parity", "part-faces", "library-connectors"].filter(
        (binary) => !releaseBuilds.some((command) => command.includes(`--bin ${binary}`)),
      ),
    }).toEqual({ some: true, notRun: [], engineModules: true, binaries: [] });
  });

  it("saves compiled workspace crates only after every check succeeds", () => {
    const workspace = steps.filter(
      (step) => step.work === "./.github/actions/rust-workspace-cache",
    );
    expect(workspace.map((step) => step.condition)).toEqual([
      undefined,
      "${{ success() && steps.workspace-cache.outputs.cache-hit != 'true' }}",
    ]);
    expect(workspace[0]?.text).toContain("mode: restore-for-save");
    expect(workspace[1]?.text).toContain("mode: save");
  });

  it("never gates the required check", () => {
    expect(jobBlock("check")).not.toContain("rust-cache");
  });
});

describe("the shard matrices", () => {
  it.each([
    ["client-tests", 8],
    ["e2e", 20],
  ])("numbers %s's shards from 1 to %d with none repeated or missing", (job, count) => {
    expect(listed(job, SHARD_LIST)).toEqual(Array.from({ length: count }, (_, at) => `${at + 1}`));
  });

  it("drives the library bake on one e2e shard the matrix lists", () => {
    const drives = [...jobBlock("e2e").matchAll(/- shard: (\d+)\n\s+library-bake-e2e: true/g)].map(
      (match) => match[1] ?? "",
    );

    expect({
      drives: drives.length,
      listed: drives.every((shard) => listed("e2e", SHARD_LIST).includes(shard)),
    }).toEqual({ drives: 1, listed: true });
  });
});
