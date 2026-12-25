import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "./git.ts";
import { parseScope, type Scope } from "./scope.ts";
import {
  BUILT_BY_INPUTS,
  e2eSpecs,
  everyScope,
  laneJobs,
  leftBy,
  leftByAGroupRun,
  leftToMain,
  stepsFor,
  type Change,
} from "./steps.ts";

const EVERYTHING: Scope = {
  verify: true,
  code: true,
  rust: true,
  pipeline: true,
  e2e: true,
  libraryConnectors: true,
  libraryBake: true,
};
const SPECS = readdirSync(join(REPO_ROOT, "tools/e2e/tests")).filter((file) =>
  file.endsWith(".spec.ts"),
);

const MAIN_JOBS = [
  "verify",
  "client-tests",
  "e2e",
  "held-out",
  "library-connectors",
  "library-bake",
  "compile-parity",
  "track-geometry-parity",
];
const WORKFLOW = readFileSync(join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8");
const TEST_LANE = readFileSync(join(REPO_ROOT, ".github/actions/test-lane/action.yml"), "utf8");
const LANE_INPUTS = readFileSync(join(REPO_ROOT, ".github/actions/lane-inputs/action.yml"), "utf8");
const RUST_RELEASE = readFileSync(
  join(REPO_ROOT, ".github/actions/rust-release/action.yml"),
  "utf8",
);
const CACHE_BOOKKEEPING = /^(?:echo "key=|cat \.cache\/wasm-parity-pass\/)/;

function group(scope: Scope, files: ReadonlyArray<string> = []): Change {
  return { base: "base", files, specs: SPECS, scope, whole: true };
}

function jobBlock(job: string): string {
  const from = WORKFLOW.indexOf(`\n  ${job}:\n`);
  const next = /\n {2}[\w-]+:\n/g;
  next.lastIndex = from + 1;
  const end = next.exec(WORKFLOW)?.index ?? WORKFLOW.length;
  if (from < 0) throw new Error(`ci.yml has no ${job} job`);
  return WORKFLOW.slice(from, end);
}

function listed(block: string, key: string): ReadonlyArray<string> {
  return [...block.matchAll(new RegExp(`^ +(?:- )?${key}: (?![|>])(.+)$`, "gm"))].map(
    ([, value = ""]) => value,
  );
}

function mainCommands(job: string): ReadonlyArray<string> {
  const block = jobBlock(job);
  const phases = listed(block, "phases");
  return listed(block, "run")
    .filter((command) => !CACHE_BOOKKEEPING.test(command))
    .flatMap((command) =>
      command.includes("${{ matrix.phases }}")
        ? phases.map((phase) => command.replace("${{ matrix.phases }}", phase))
        : [command],
    )
    .map((command) =>
      command
        .replace("HEAD^1", "base")
        .replace("--filter='!@brr/client'", "--filter=!@brr/client")
        .replace("--shard ${{ matrix.shard }}/6", '--shard "$LANE_SHARD"'),
    );
}

function groupCommands(scope: Scope): ReadonlyArray<string> {
  return stepsFor(group(scope))
    .flatMap(({ command }) => command.split(" && "))
    .map((command) => command.replace(/^(?:[A-Z_]+=\S* )+/, ""));
}

function shardsOf(lane: string, scope: Scope = EVERYTHING): ReadonlyArray<string> {
  return laneJobs(group(scope))
    .filter((job) => job.lane === lane)
    .map(({ shard }) => shard);
}

function counted(count: number): ReadonlyArray<string> {
  return Array.from({ length: count }, (_, at) => `${at + 1}/${count}`);
}

function clientCommand(file: string): string | undefined {
  return stepsFor({
    base: "base",
    files: [file],
    specs: SPECS,
    scope: EVERYTHING,
    whole: false,
  }).find(({ id }) => id === "client-tests")?.command;
}

function proves(file: string): boolean {
  return stepsFor({ base: "base", files: [file], specs: [], scope: EVERYTHING, whole: false }).some(
    ({ id }) => id === "prove",
  );
}

describe("the steps a change needs", () => {
  it("are none for a change no check reads", () => {
    const nothing = parseScope(
      "verify=false\nverify-code=false\nverify-rust=false\nverify-pipeline=false\ne2e=false\nlibrary-connectors=false\nlibrary-bake=false\n",
    );
    expect(
      stepsFor({ base: "base", files: ["README.md"], specs: [], scope: nothing, whole: false }),
    ).toEqual([]);
    expect(leftToMain(nothing)).toEqual([]);
  });

  it("run only the client tests a change reaches, and all of them for code that saves layouts", () => {
    expect(clientCommand("packages/ui/src/minimap.tsx")).toContain("--changed base");
    expect(clientCommand("packages/storage/src/world-saves.ts")).not.toContain("--changed");
  });

  it("run the core browser specs, the ones a change edits and the saving ones for code that saves layouts, all of which exist", () => {
    const core = e2eSpecs([], SPECS);
    const added = (file: string) => e2eSpecs([file], SPECS).filter((spec) => !core.includes(spec));
    expect(core.length).toBeGreaterThan(0);
    expect(added("packages/ui/src/minimap.tsx")).toEqual([]);
    expect(added("tools/e2e/tests/touch-canvas.spec.ts")).toEqual(["touch-canvas.spec.ts"]);
    expect(added("packages/storage/src/world-saves.ts")).toHaveLength(11);
    expect(added("infra/cloudflare/main.tf")).toHaveLength(3);
  });

  it("deal every step but the setup to a job, and more browser jobs to a change that touches more", () => {
    const small = {
      base: "base",
      files: ["infra/main.tf"],
      specs: SPECS,
      scope: EVERYTHING,
      whole: false,
    };
    const large = { ...small, files: ["packages/storage/src/world-saves.ts"] };
    const lanes = new Set(laneJobs(small).map(({ lane }) => lane));
    const undealt = stepsFor(small).filter(({ lane }) => lane === null || !lanes.has(lane));
    const browsers = (change: typeof small) =>
      laneJobs(change)
        .filter(({ lane }) => lane === "browser")
        .map(({ shard }) => shard);
    expect(undealt.map(({ id }) => id)).toEqual(["restore-ldraw", "generated-inputs"]);
    expect(browsers(small).length).toBeLessThan(browsers(large).length);
  });

  it("prove the engine when a crate with proofs, or how they run, changes", () => {
    expect(proves("crates/brick-layout/src/pose.rs")).toBe(true);
    expect(proves("tools/prove.sh")).toBe(true);
    expect(proves("crates/brick-layout-wasm/src/lib.rs")).toBe(false);
    expect(proves("apps/client/package.json")).toBe(false);
  });

  it("refuses a scope it can't read", () => {
    expect(() => parseScope("verify=maybe")).toThrow(/not true or false/);
  });

  it("leave to main what a pull request's own plan doesn't run, and nothing for a landing group's run, whatever the change", () => {
    expect(leftToMain(EVERYTHING)).toHaveLength(12);
    expect(leftToMain(EVERYTHING, true)).toEqual([]);
    expect(everyScope()).toHaveLength(128);
    for (const scope of everyScope()) expect(leftToMain(scope, true)).toEqual([]);
    expect(leftByAGroupRun()).toEqual([]);
  });

  it("still leave a check to main when a group's plan lacks one of the steps that cover it, or names none", () => {
    const covered = { name: "covered", when: () => true, inGroup: ["one", "two"] };
    const uncovered = { name: "uncovered", when: () => true, inGroup: [] };
    const elsewhere = { name: "elsewhere", when: () => false, inGroup: [] };
    const checks = [covered, uncovered, elsewhere];
    expect(leftBy(checks, EVERYTHING, new Set(["one", "two"]))).toEqual(["uncovered"]);
    expect(leftBy(checks, EVERYTHING, new Set(["one"]))).toEqual(["covered", "uncovered"]);
  });

  it("run, in a landing group's run, every command each of main's jobs runs, but the builds its inputs job already made", () => {
    const planned = [...groupCommands(EVERYTHING), ...BUILT_BY_INPUTS];
    for (const job of MAIN_JOBS) {
      const commands = mainCommands(job);
      expect(commands.length).toBeGreaterThan(0);
      expect(commands.filter((command) => !planned.includes(command))).toEqual([]);
    }
    expect(mainCommands("verify")).toHaveLength(29);
    expect(mainCommands("library-connectors")).toHaveLength(5);
  });

  it("rebuild nothing the inputs job made, and restore it in every lane that waits for that job", () => {
    const built = new Set(
      laneJobs(group(EVERYTHING)).flatMap(({ early, lane }) => (early ? [] : [lane])),
    );
    const commands = stepsFor(group(EVERYTHING))
      .filter(({ lane }) => lane !== null && built.has(lane))
      .flatMap(({ command }) => command.split(" && "));
    expect(commands.filter((command) => BUILT_BY_INPUTS.includes(command))).toEqual([]);
    expect(TEST_LANE).toContain(
      "run: pnpm turbo run build shadow-library:check library-connectors:records library-connectors:extractor --filter=@brr/asset-pipeline",
    );
    expect(LANE_INPUTS).toContain(
      "tasks=(build shadow-library:check library-connectors:records library-connectors:extractor)",
    );
  });

  it("deal every step of a landing group's run to a job, and the narrow tests to none", () => {
    for (const scope of everyScope()) {
      const lanes = new Set(laneJobs(group(scope)).map(({ lane }) => lane));
      const steps = stepsFor(group(scope));
      expect(steps.filter(({ lane }) => lane !== null && !lanes.has(lane))).toEqual([]);
      expect(steps.map(({ id }) => id)).not.toContain("client-tests");
      expect(steps.map(({ id }) => id)).not.toContain("package-tests");
      expect(steps.map(({ id }) => id)).not.toContain("e2e");
    }
    const ids = stepsFor(group(EVERYTHING)).map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("deal a landing group's sharded commands to shards 1 to n of n, each once, and the held-out and connector parts to a job each", () => {
    expect(shardsOf("all-client")).toEqual(counted(12));
    expect(shardsOf("all-browser")).toEqual(counted(24));
    expect(shardsOf("compile-parity")).toEqual(counted(6));
    expect(shardsOf("track-parity")).toEqual(counted(6));
    const commands = stepsFor(group(EVERYTHING)).map(({ command }) => command);
    const parts = commands.flatMap((command) => /HELD_OUT_PART=(\w+)/.exec(command)?.[1] ?? []);
    const phases = commands.flatMap((command) => / --only ([\w,-]+)$/.exec(command)?.[1] ?? []);
    expect(parts).toEqual(
      listed(jobBlock("held-out"), "part").flatMap((list) => list.slice(1, -1).split(", ")),
    );
    expect(phases.flatMap((phase) => phase.split(",")).toSorted()).toEqual([
      "end-faces",
      "moves",
      "records",
      "seats",
    ]);
    for (const lane of ["held-out-builds", "held-out-trains", "connector-seats", "bake-drive"]) {
      expect(shardsOf(lane)).toEqual([""]);
    }
  });

  it("give a landing group's lanes what main's jobs set up for the same commands", () => {
    const jobs = laneJobs(group(EVERYTHING));
    const setup = (lane: string) => jobs.find((job) => job.lane === lane);
    for (const lane of ["all-browser", "bake-drive"]) {
      expect(setup(lane)).toMatchObject({
        early: false,
        rust: false,
        bake: true,
        vulkan: true,
      });
    }
    for (const lane of ["held-out-builds", "held-out-trains"]) {
      expect(setup(lane)).toMatchObject({
        early: false,
        rust: false,
        bake: true,
        heldOut: true,
      });
    }
    for (const lane of ["compile-parity", "track-parity"]) {
      expect(setup(lane)).toMatchObject({ bake: true, catalog: "library-bake-inputs" });
    }
    expect(setup("track-parity")).toMatchObject({ rust: true, release: true });
    expect(setup("parity")).toMatchObject({ rust: true, release: true, bake: true });
    expect(setup("pipeline")).toMatchObject({ rust: true, release: true });
    expect(setup("library-bake")).toMatchObject({
      rust: true,
      release: true,
      catalog: "library-bake-inputs",
    });
    expect(setup("connector-seats")).toMatchObject({
      rust: true,
      release: true,
      records: true,
      catalog: "library-connector-inputs",
    });
    expect(setup("lint")).toMatchObject({ early: true, terraform: true });
    expect(WORKFLOW).toContain("key: library-bake-inputs-${{ hashFiles(");
    expect(WORKFLOW).toContain("key: library-connector-inputs-${{ hashFiles(");
  });

  it("restore the Rust release build under the key the inputs job looks up, and date back only the files in it", () => {
    const key = /key: (rust-release-\$\{\{ hashFiles\((?<files>[^)]*)\) \}\})/u;
    const [, restored, files = ""] = key.exec(RUST_RELEASE) ?? [];
    expect(key.exec(LANE_INPUTS)?.[1]).toBe(restored);
    const hashed = [...files.matchAll(/'([^']*)'/gu)].map(([, file = ""]) =>
      file.replace("/**", ""),
    );
    expect(RUST_RELEASE).toContain(`git ls-files -z -- ${hashed.join(" ")} | xargs -0 touch`);
  });

  it("keep a pull request's plan, which is the same change planned narrowly", () => {
    const narrow = { ...group(EVERYTHING, ["packages/ui/src/minimap.tsx"]), whole: false };
    const lanes = [...new Set(laneJobs(narrow).map(({ lane }) => lane))];
    expect(lanes).toEqual([
      "lint",
      "rust-lints",
      "build",
      "wire-corpus",
      "rust-compiler",
      "rust-crates",
      "pipeline",
      "packages",
      "client",
      "browser",
    ]);
    expect(stepsFor(narrow).map(({ id }) => id)).not.toContain("test-wasm");
  });
});
