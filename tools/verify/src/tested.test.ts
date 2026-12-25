import { describe, expect, it } from "vitest";
import type { WorkflowRun } from "./github.ts";
import {
  mainRunDecision,
  outputsOf,
  summaryOf,
  TIP_PAUSE_MS,
  TIP_READS,
  waitsForGreenMain,
  type MainRun,
  type Reads,
} from "./tested.ts";

const COMMIT = "c".repeat(40);
const TREE = "a".repeat(40);
const OTHER_TREE = "b".repeat(40);
const NEWER_TIP = "d".repeat(40);
const PASSED_BEFORE = "f".repeat(40);
const UNSETTLED_BEFORE = "9".repeat(40);
const PUSH_OF_MAIN: MainRun = { event: "push", ref: "refs/heads/main", commit: COMMIT };

function groupRun(changes: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: 7,
    status: "completed",
    conclusion: "success",
    html_url: "https://github.example/runs/7",
    head_sha: "e".repeat(40),
    head_branch: "land-group/queue",
    event: "push",
    path: ".github/workflows/pr.yml",
    run_attempt: 1,
    head_commit: { tree_id: TREE },
    ...changes,
  };
}

function mainRun(changes: Partial<WorkflowRun> = {}): WorkflowRun {
  return groupRun({
    id: 9,
    status: "pending",
    conclusion: null,
    html_url: "https://github.example/runs/9",
    head_sha: NEWER_TIP,
    head_branch: "main",
    path: ".github/workflows/ci.yml",
    ...changes,
  });
}

function reads(changes: Partial<Reads> = {}, pauses: number[] = []): Reads {
  return {
    treeOf: () => TREE,
    leftToMain: () => [],
    pushRunsOfGroups: () => [groupRun()],
    mainBefore: () => [UNSETTLED_BEFORE, PASSED_BEFORE],
    reusedIn: () => [],
    passedOnMain: (commit) => commit === PASSED_BEFORE,
    changedSince: () => ["packages/client/src/edit/editor.ts", "docs/ci.md"],
    tip: () => COMMIT,
    mainRunsOf: () => [mainRun()],
    pause: async (milliseconds) => {
      pauses.push(milliseconds);
    },
    ...changes,
  };
}

function unreadable(what: string): () => never {
  return () => {
    throw new Error(`${what} can't be read`);
  };
}

async function decided(changes: Partial<Reads> = {}, run = PUSH_OF_MAIN) {
  const decision = await mainRunDecision(run, reads(changes));
  return { decision, outputs: outputsOf(decision), summary: summaryOf(run, decision) };
}

const TESTS_EVERYTHING = "run=true\nsuperseded=false\n";

describe("main's run on a commit a landing group already tested", () => {
  it("skips its tests, green, when a group's run passed first time on the same tree", async () => {
    const { decision, outputs, summary } = await decided({ tip: unreadable("main's tip") });
    expect(decision).toEqual({
      tests: "nothing",
      because: "tested",
      tree: TREE,
      url: "https://github.example/runs/7",
    });
    expect(outputs).toBe("run=false\nsuperseded=false\n");
    expect(summary).toContain(TREE);
    expect(summary).toContain("https://github.example/runs/7");
  });

  it("accepts a group branch of another line", async () => {
    const { outputs } = await decided({
      pushRunsOfGroups: () => [groupRun({ head_branch: "land-group/fix" })],
    });
    expect(outputs).toBe("run=false\nsuperseded=false\n");
  });

  it("links the newest of several runs that passed on the tree", async () => {
    const { decision } = await decided({
      pushRunsOfGroups: () => [
        groupRun({ id: 3, html_url: "https://github.example/runs/3" }),
        groupRun({ id: 8, html_url: "https://github.example/runs/8" }),
        groupRun({ id: 5, conclusion: "failure" }),
      ],
    });
    expect(decision).toMatchObject({ because: "tested", url: "https://github.example/runs/8" });
  });

  it.each<readonly [string, Partial<WorkflowRun>]>([
    ["tested another tree", { head_commit: { tree_id: OTHER_TREE } }],
    ["names no tree", { head_commit: null }],
    ["passed only on its second attempt", { run_attempt: 2 }],
    ["failed", { conclusion: "failure" }],
    ["was cancelled", { conclusion: "cancelled" }],
    ["was skipped", { conclusion: "skipped" }],
    ["is still going", { status: "in_progress", conclusion: null }],
    ["ran on a pull request", { event: "pull_request" }],
    ["was started by hand", { event: "workflow_dispatch" }],
    ["was pushed to another branch", { head_branch: "siraj/land-group/queue" }],
    ["was pushed to main", { head_branch: "main" }],
    ["has no branch", { head_branch: null }],
    ["is a run of another workflow", { path: ".github/workflows/ci.yml" }],
  ])("tests everything when the only run %s", async (_, changes) => {
    const { decision, outputs } = await decided({ pushRunsOfGroups: () => [groupRun(changes)] });
    expect(decision.tests).toBe("everything");
    expect(outputs).toBe(TESTS_EVERYTHING);
  });

  it.each([
    ".github/workflows/ci.yml",
    ".github/workflows/pr.yml",
    ".github/actions/test-lane/action.yml",
    "tools/verify/src/steps.ts",
    "tools/verify/src/tested.ts",
    "tools/asset-pipeline/src/run-scope/cli.ts",
  ])(
    "tests everything, though a group's run passed on the tree, when %s changed since main's own run last passed",
    async (file) => {
      const compared: string[] = [];
      const { decision, outputs } = await decided({
        changedSince: (base, commit) => {
          compared.push(base, commit);
          return ["packages/client/src/edit/editor.ts", file];
        },
      });
      expect(compared).toEqual([PASSED_BEFORE, COMMIT]);
      expect(decision).toMatchObject({ tests: "everything" });
      expect(decision).toHaveProperty("why", expect.stringContaining(file));
      expect(outputs).toBe(TESTS_EVERYTHING);
    },
  );

  it("measures the change from the newest earlier commit main's own run passed on, past the ones it didn't", async () => {
    const earlier = ["1", "2", "3", "4", "5"].map((digit) => digit.repeat(40));
    const asked: string[] = [];
    const bases: string[] = [];
    const { outputs } = await decided({
      mainBefore: () => earlier,
      passedOnMain: (commit) => {
        asked.push(commit);
        return commit === earlier[2] || commit === earlier[4];
      },
      changedSince: (base) => {
        bases.push(base);
        return [];
      },
    });
    expect(asked).toEqual(earlier.slice(0, 3));
    expect(bases).toEqual([earlier[2]]);
    expect(outputs).toBe("run=false\nsuperseded=false\n");
  });

  it.each<readonly [string, Partial<Reads>]>([
    ["main's own run passed on no earlier commit", { passedOnMain: () => false }],
    ["main has no earlier commit", { mainBefore: () => [] }],
    ["main's earlier commits can't be listed", { mainBefore: unreadable("main's commits") }],
    ["main's runs on an earlier commit can't be read", { passedOnMain: unreadable("main's runs") }],
    ["the changed files can't be listed", { changedSince: unreadable("the changed files") }],
  ])("tests everything, though a group's run passed on the tree, when %s", async (_, changes) => {
    expect((await decided(changes)).outputs).toBe(TESTS_EVERYTHING);
  });

  it("skips when only files that decide nothing about which tests run changed, whatever their names resemble", async () => {
    const { outputs } = await decided({
      changedSince: () => [
        "docs/.github/workflows/ci.yml",
        "tools/verify-notes.md",
        "tools/asset-pipeline/src/run-scope.md",
        "packages/tools/verify/src/steps.ts",
      ],
    });
    expect(outputs).toBe("run=false\nsuperseded=false\n");
  });

  it("tests everything when there is no run at all", async () => {
    expect((await decided({ pushRunsOfGroups: () => [] })).outputs).toBe(TESTS_EVERYTHING);
  });

  it.each<readonly [string, Partial<Reads>]>([
    ["the runs can't be listed", { pushRunsOfGroups: unreadable("the runs") }],
    ["the commit's tree can't be read", { treeOf: unreadable("the tree") }],
    ["the commit's tree isn't a hash", { treeOf: () => "" }],
    ["the planner can't say what it leaves to main", { leftToMain: unreadable("the plan") }],
  ])("tests everything, without asking for the tip, when %s", async (_, changes) => {
    const { decision, outputs } = await decided({ ...changes, tip: () => NEWER_TIP });
    expect(decision.tests).toBe("everything");
    expect(outputs).toBe(TESTS_EVERYTHING);
  });

  it("tests everything while a group's run leaves any test to main", async () => {
    const { decision, outputs } = await decided({ leftToMain: () => ["the held-out models"] });
    expect(decision).toEqual({
      tests: "everything",
      why: "a landing group's run leaves these to main's run: the held-out models",
    });
    expect(outputs).toBe(TESTS_EVERYTHING);
  });

  it.each<readonly [string, MainRun]>([
    ["the nightly run", { ...PUSH_OF_MAIN, event: "schedule" }],
    ["a run started by hand", { ...PUSH_OF_MAIN, event: "workflow_dispatch" }],
    ["a pull request's run", { ...PUSH_OF_MAIN, event: "pull_request" }],
    ["a push to another branch", { ...PUSH_OF_MAIN, ref: "refs/heads/main-2" }],
    ["a push of a tag named main", { ...PUSH_OF_MAIN, ref: "refs/tags/main" }],
    ["a run that names no commit", { ...PUSH_OF_MAIN, commit: "" }],
  ])("tests everything in %s, without one lookup", async (_, run) => {
    const none: Reads = {
      treeOf: unreadable("the tree"),
      leftToMain: unreadable("the plan"),
      pushRunsOfGroups: unreadable("the runs"),
      mainBefore: unreadable("main's commits"),
      reusedIn: unreadable("the run's jobs"),
      passedOnMain: unreadable("main's runs"),
      changedSince: unreadable("the changed files"),
      tip: unreadable("the tip"),
      mainRunsOf: unreadable("main's runs"),
      pause: unreadable("the clock"),
    };
    const decision = await mainRunDecision(run, none);
    expect(decision.tests).toBe("everything");
    expect(outputsOf(decision)).toBe(TESTS_EVERYTHING);
  });
});

describe("main's run on a commit that is no longer main's tip", () => {
  const untested: Partial<Reads> = { pushRunsOfGroups: () => [] };

  it("tests nothing and gives no verdict, leaving it to the tip's own run", async () => {
    const { decision, outputs, summary } = await decided({ ...untested, tip: () => NEWER_TIP });
    expect(decision).toEqual({
      tests: "nothing",
      because: "superseded",
      tip: NEWER_TIP,
      url: "https://github.example/runs/9",
    });
    expect(outputs).toBe("run=false\nsuperseded=true\n");
    expect(summary).toContain(NEWER_TIP);
    expect(summary).toContain("https://github.example/runs/9");
  });

  it("prefers the tested tree's green verdict to being superseded", async () => {
    const { outputs } = await decided({ tip: () => NEWER_TIP });
    expect(outputs).toBe("run=false\nsuperseded=false\n");
  });

  it("is superseded while a group's run still leaves tests to main", async () => {
    const { outputs } = await decided({ leftToMain: () => ["x"], tip: () => NEWER_TIP });
    expect(outputs).toBe("run=false\nsuperseded=true\n");
  });

  it("waits a short moment for main to move before testing the tip", async () => {
    const pauses: number[] = [];
    const tips = [COMMIT, COMMIT, NEWER_TIP];
    const moving = reads({ ...untested, tip: () => tips.shift() ?? NEWER_TIP }, pauses);
    const decision = await mainRunDecision(PUSH_OF_MAIN, moving);
    expect(decision).toMatchObject({ because: "superseded" });
    expect(pauses).toEqual([TIP_PAUSE_MS, TIP_PAUSE_MS]);
  });

  it("tests everything when main is still at the commit after the moment", async () => {
    const pauses: number[] = [];
    const decision = await mainRunDecision(PUSH_OF_MAIN, reads(untested, pauses));
    expect(decision.tests).toBe("everything");
    expect(pauses).toEqual(Array.from({ length: TIP_READS - 1 }, () => TIP_PAUSE_MS));
    expect(pauses.reduce((total, pause) => total + pause, 0)).toBeLessThanOrEqual(30_000);
  });

  it.each<readonly [string, Partial<Reads>]>([
    ["the tip can't be read", { tip: unreadable("main's tip") }],
    ["the tip isn't a commit hash", { tip: () => "main" }],
    ["the tip's runs can't be listed", { tip: () => NEWER_TIP, mainRunsOf: unreadable("runs") }],
    ["the tip has no run", { tip: () => NEWER_TIP, mainRunsOf: () => [] }],
    [
      "the tip's only run was cancelled",
      {
        tip: () => NEWER_TIP,
        mainRunsOf: () => [mainRun({ status: "completed", conclusion: "cancelled" })],
      },
    ],
  ])("tests everything when %s", async (_, changes) => {
    const { decision, outputs } = await decided({ ...untested, ...changes });
    expect(decision.tests).toBe("everything");
    expect(outputs).toBe(TESTS_EVERYTHING);
  });

  it("tests everything when a later read of the tip fails", async () => {
    const tips = [COMMIT];
    const { outputs } = await decided({
      ...untested,
      tip: () => tips.shift() ?? unreadable("main's tip")(),
    });
    expect(outputs).toBe(TESTS_EVERYTHING);
  });
});

describe("a tested group while main is red", () => {
  it("lands without a green main when its run passed the whole suite first time on the files main gets", () => {
    expect(waitsForGreenMain(COMMIT, reads())).toBeUndefined();
  });

  it.each<[string, Partial<Reads>, RegExp]>([
    ["no run passed on those files", { treeOf: () => OTHER_TREE }, /no landing group's run passed/],
    [
      "a run failed on those files before one passed",
      { pushRunsOfGroups: () => [groupRun({ id: 8 }), groupRun({ conclusion: "failure" })] },
      /didn't pass first time/,
    ],
    [
      "a run on those files was stopped before one passed",
      { pushRunsOfGroups: () => [groupRun({ id: 8 }), groupRun({ conclusion: "cancelled" })] },
      /didn't pass first time/,
    ],
    [
      "jobs of its run were started again",
      { pushRunsOfGroups: () => [groupRun({ run_attempt: 2 })] },
      /no landing group's run passed first time/,
    ],
    [
      "a second run on those files needed another attempt",
      { pushRunsOfGroups: () => [groupRun({ id: 8 }), groupRun({ run_attempt: 2 })] },
      /didn't pass first time/,
    ],
    [
      "a job of its run reused an earlier pass",
      { reusedIn: () => ["track-parity (2)"] },
      /reused an earlier pass in track-parity \(2\)/,
    ],
    ["its run left tests to main", { leftToMain: () => ["the sweeps"] }, /leaves these to main/],
    [
      "what decides which tests run changed since main last passed",
      { changedSince: () => ["tools/verify/src/steps.ts"] },
      /steps\.ts changed since/,
    ],
    ["main never passed before", { passedOnMain: () => false }, /passed on none of the commits/],
    [
      "GitHub can't be read",
      { pushRunsOfGroups: unreadable("the push runs") },
      /the push runs can't be read/,
    ],
  ])("waits for a green main when %s", (_, changes, why) => {
    expect(waitsForGreenMain(COMMIT, reads(changes))).toMatch(why);
  });
});
