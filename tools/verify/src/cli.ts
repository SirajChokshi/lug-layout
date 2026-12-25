import { appendFileSync } from "node:fs";
import { argv, env, stderr, stdout } from "node:process";
import { setTimeout as wait } from "node:timers/promises";
import { creditProblems, ownerProblems } from "./attribution.ts";
import {
  landBatch,
  names,
  passingBatch,
  type Candidate,
  type LeftOut,
  type MainBranch,
} from "./batch.ts";
import {
  changeBetween,
  commitsBetween,
  fetchCommit,
  filesChanged,
  git,
  inputHashes,
  isAncestor,
  mergedTree,
  REPO_ROOT,
  treeOf,
} from "./git.ts";
import {
  commitsBefore,
  mainRunsOf,
  mainsRunPassedOn,
  merge,
  newestFinishedMainCheck,
  jobsOf,
  latestCheck,
  newestPushRuns,
  openPullRequestOf,
  pullRequests,
  sideBySide,
  tipOf,
  type PullRequest,
} from "./github.ts";
import {
  groupTester,
  known,
  mergeGitHubWouldMake,
  notMarkedMerged,
  openedForAll,
  ownCheck,
  type Flake,
} from "./group.ts";
import { runSteps } from "./run.ts";
import {
  laneJobs,
  leftByAGroupRun,
  leftToMain,
  stepsFor,
  type Change,
  type LaneJob,
} from "./steps.ts";
import {
  GROUP_PREFIX,
  mainRunDecision,
  outputsOf,
  summaryOf,
  waitsForGreenMain,
  type MainRun,
  type Reads,
} from "./tested.ts";

interface JobResult {
  readonly result: string;
  readonly outputs?: Readonly<Record<string, string>>;
}

const MAIN = "main";
const KEEP_COMMITS = "--keep-commits";
const MAIN_COMMITS_READ = 30;
const REUSED_STEP = "Reuse the recorded pass";
const OWN_CHECK_LANES: ReadonlyArray<string> = ["lint"];
const MAIN_POLL_MS = 60_000;
const MAIN_WAIT_LIMIT_MS = 120 * 60_000;

function refuseUnless(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function refuseDirty(when: string): void {
  refuseUnless(
    git("status", "--porcelain") === "",
    `the working tree has uncommitted or untracked files ${when}, so a pass wouldn't be the commit's`,
  );
}

function claudeCredit(base: string, head: string): string | undefined {
  const found = creditProblems(commitsBetween(base, head));
  if (found.length === 0) return undefined;
  return `${found.join("\n")}\nCommits here never credit Claude; see AGENTS.md, Verify and land`;
}

function refuseClaudeCredit(base: string, head: string): void {
  const found = claudeCredit(base, head);
  refuseUnless(found === undefined, found ?? "");
}

function fetched(branch: string): string {
  git("fetch", "--quiet", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`);
  return git("rev-parse", `origin/${branch}`);
}

async function run(): Promise<void> {
  refuseDirty("before the run");
  const head = git("rev-parse", "HEAD");
  const base = fetched(openPullRequestOf(git("branch", "--show-current"))?.base.ref ?? MAIN);
  refuseUnless(isAncestor(base, head), "merge the base branch into this one first");
  refuseClaudeCredit(base, head);
  const change = changeBetween(base, head);
  const results = await runSteps(stepsFor(change), head, inputHashes(head));
  refuseDirty("after the run");
  refuseUnless(git("rev-parse", "HEAD") === head, "HEAD moved during the run");
  stdout.write(`${head} passed ${results.length} steps\n`);
}

function groupRun(): boolean {
  return (
    env["GITHUB_EVENT_NAME"] === "push" && (env["GITHUB_REF_NAME"] ?? "").startsWith(GROUP_PREFIX)
  );
}

function mergeCommit(): Change {
  return changeBetween(git("rev-parse", "HEAD^1"), git("rev-parse", "HEAD"), groupRun());
}

function inOwnCheck(job: LaneJob): boolean {
  return OWN_CHECK_LANES.includes(job.lane);
}

function lanesOf(change: Change): {
  readonly here: ReadonlyArray<LaneJob>;
  readonly inGroup: ReadonlyArray<LaneJob>;
} {
  const jobs = laneJobs(change);
  if (env["GITHUB_EVENT_NAME"] === "pull_request") {
    return { here: jobs.filter(inOwnCheck), inGroup: jobs.filter((job) => !inOwnCheck(job)) };
  }
  return { here: jobs, inGroup: [] };
}

function planLanes(outputFile: string): void {
  const { here } = lanesOf(mergeCommit());
  const early = here.filter((job) => job.early);
  const built = here.filter((job) => !job.early);
  appendFileSync(outputFile, `early=${JSON.stringify(early)}\nbuilt=${JSON.stringify(built)}\n`);
  stdout.write(`this run needs ${here.map(({ name }) => name).join(", ") || "no tests"}\n`);
}

async function runLane(lane: string | undefined): Promise<void> {
  const steps = stepsFor(mergeCommit()).filter((step) => step.lane === lane);
  refuseUnless(steps.length > 0, `this change needs no ${lane} steps, so the lane shouldn't run`);
  const head = git("rev-parse", "HEAD");
  await runSteps(steps, head, inputHashes(head), true);
}

function check(needsJson: string): void {
  const needs = JSON.parse(needsJson) as Readonly<Record<string, JobResult>>;
  refuseClaudeCredit(git("rev-parse", "HEAD^1"), git("rev-parse", "HEAD^2"));
  const change = mergeCommit();
  const { here: jobs, inGroup } = lanesOf(change);
  const early = jobs.some((job) => job.early);
  const built = jobs.some((job) => !job.early);
  const ready = needs["plan"]?.outputs?.["ready"] === "true";
  const wanted = Object.entries({
    plan: true,
    inputs: built && !ready,
    library: jobs.some((job) => !job.early && job.bake) && !ready,
    early,
    built,
  });
  const wrong = wanted
    .map(([job, runs]) => [job, needs[job]?.result, runs ? "success" : "skipped"] as const)
    .filter(([, result, expected]) => result !== expected)
    .map(([job, result, expected]) => `${job}'s result is ${result}, not ${expected}`);
  refuseUnless(wrong.length === 0, wrong.join("\n"));
  const passed = jobs.map(({ name }) => name).join(", ") || "none";
  stdout.write(`every job this run needs passed: ${passed}\n`);
  if (inGroup.length > 0) {
    const waiting = [...new Set(inGroup.map(({ lane }) => lane))].join(", ");
    stdout.write(`left to the run pnpm land starts before it merges: ${waiting}\n`);
  }
  const later = leftToMain(change.scope, change.whole);
  if (later.length > 0) stdout.write(`left to main's run: ${later.join(", ")}\n`);
}

const GITHUB: Omit<Reads, "treeOf"> = {
  leftToMain: leftByAGroupRun,
  pushRunsOfGroups: newestPushRuns,
  mainBefore: commitsBefore,
  passedOnMain: mainsRunPassedOn,
  changedSince: (base, commit) => {
    fetchCommit(base);
    return filesChanged(base, commit);
  },
  tip: () => tipOf(MAIN),
  mainRunsOf,
  reusedIn: ({ id }) =>
    jobsOf(id)
      .filter(({ steps = [] }) =>
        steps.some(({ name, conclusion }) => name === REUSED_STEP && conclusion === "success"),
      )
      .map(({ name }) => name),
  pause: (milliseconds) => wait(milliseconds),
};

async function tested(outputFile: string, summaryFile: string): Promise<void> {
  const thisRun: MainRun = {
    event: env["GITHUB_EVENT_NAME"] ?? "",
    ref: env["GITHUB_REF"] ?? "",
    commit: env["GITHUB_SHA"] ?? "",
  };
  const decision = await mainRunDecision(thisRun, {
    ...GITHUB,
    treeOf: (commit) => {
      refuseUnless(git("rev-parse", "HEAD") === commit, `the checkout isn't at ${commit}`);
      return treeOf(commit);
    },
  });
  const summary = summaryOf(thisRun, decision);
  stdout.write(summary);
  appendFileSync(summaryFile, summary);
  appendFileSync(outputFile, outputsOf(decision));
}

interface Asked extends Candidate {
  readonly ownCheck: Promise<string>;
}

const NO_CHECK = Promise.resolve("refused before its check was read");

function asked(
  pull: PullRequest,
  already: string,
  mainTip: string,
  stopped: AbortSignal,
  failedCheck: string | undefined,
): Asked | LeftOut {
  const { number } = pull;
  if (pull.merged) return { number, why: "is merged already" };
  const head = pull.head.sha;
  refuseUnless(known(head), `the repository doesn't hold ${head}, the head of #${number}`);
  const refusal = (why: string): Asked => {
    return { number, head, title: pull.title, message: "", refused: why, ownCheck: NO_CHECK };
  };
  if (pull.state !== "open" || pull.draft) return refusal("isn't open and ready");
  if (pull.base.ref !== MAIN) return refusal(`targets ${pull.base.ref}, not ${MAIN}`);
  if (failedCheck !== undefined) return refusal(failedCheck);
  if (mergedTree(mainTip, head) === null) {
    return refusal(`conflicts with ${MAIN}; merge ${MAIN} into it and push`);
  }
  const branchPoint = git("merge-base", mainTip, head);
  const credit = claudeCredit(branchPoint, head);
  if (credit !== undefined) return refusal(credit);
  const commits = commitsBetween(branchPoint, head);
  const strangers = ownerProblems(commits);
  if (strangers.length > 0) return refusal(strangers.join("; "));
  const message = commits
    .toReversed()
    .map((commit) => commit.message)
    .join("\n\n");
  return {
    number,
    head,
    title: pull.title,
    message,
    ownCheck: ownCheck(number, head, already, stopped),
  };
}

function say(line: string): void {
  stdout.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);
}

async function greenMain(mainTip: string, landing: string): Promise<void> {
  const why = waitsForGreenMain(landing, {
    ...GITHUB,
    treeOf,
    *mainBefore() {
      yield mainTip;
      yield* commitsBefore(mainTip);
    },
  });
  if (why === undefined) {
    say(
      "a group's run passed the whole suite on exactly these files, so main's check turns green as they land, and they don't wait for it",
    );
    return;
  }
  for (let waited = 0; ; waited += MAIN_POLL_MS) {
    const commits = git("rev-list", "--first-parent", "-n", String(MAIN_COMMITS_READ), mainTip);
    const health = await newestFinishedMainCheck(commits.split("\n"));
    if (health === "success") return;
    const refusal = `main's newest finished check is ${health}. Fix main first; a PR that fixes it lands with --fixes-main`;
    refuseUnless(waited < MAIN_WAIT_LIMIT_MS, refusal);
    if (waited === 0)
      say(
        `main's newest finished check is ${health}; the group lands once it is green, because ${why}`,
      );
    await wait(MAIN_POLL_MS);
    refuseUnless(fetched(MAIN) === mainTip, "main moved while the tested group waited for it");
  }
}

async function ownFailures(
  landings: ReadonlyArray<Candidate>,
  all: ReadonlyArray<Asked>,
): Promise<ReadonlyArray<LeftOut>> {
  const checks = await Promise.all(
    all
      .filter(({ number }) => landings.some((landing) => landing.number === number))
      .map(async ({ number, ownCheck: conclusion }) => ({ number, conclusion: await conclusion })),
  );
  return checks
    .filter(({ conclusion }) => conclusion !== "success")
    .map(({ number, conclusion }) => ({ number, why: `its own check: ${conclusion}` }));
}

async function land(
  numbers: ReadonlyArray<number>,
  fixesMain: boolean,
  keepCommits: boolean,
  testOnly: boolean,
): Promise<void> {
  const leftOut: LeftOut[] = [];
  const flaky: Flake[] = [];
  const failedChecks = new Map<number, string>();
  const stopped = new AbortController();
  let landed = 0;
  let waiting = numbers;
  try {
    while (waiting.length > 0) {
      const mainTip = fetched(MAIN);
      git("fetch", "--quiet", "origin", ...waiting.map((number) => `refs/pull/${number}/head`));
      const pulls = await pullRequests(waiting);
      const checks = await sideBySide(pulls, ({ head }) => latestCheck(head.sha));
      const answers = pulls.map((pull, at) =>
        asked(
          pull,
          checks[at] ?? "missing",
          mainTip,
          stopped.signal,
          failedChecks.get(pull.number),
        ),
      );
      const ready = answers.filter((one): one is Asked => "ownCheck" in one);
      leftOut.push(...answers.filter((one): one is LeftOut => "why" in one));
      const tester = groupTester(mainTip, (flake) => flaky.push(flake), say);
      try {
        const group = await passingBatch(REPO_ROOT, mainTip, ready, tester.passes, keepCommits);
        leftOut.push(...group.leftOut);
        waiting = group.later.map(({ number }) => number);
        if (testOnly) {
          say(`passed together on ${mainTip}: ${names(group.landings)}`);
          break;
        }
        const refused = await ownFailures(group.landings, ready);
        if (refused.length > 0) {
          for (const { number, why } of refused) failedChecks.set(number, why);
          waiting = [...group.landings.map(({ number }) => number), ...waiting];
          continue;
        }
        const last = group.landings.at(-1);
        if (!fixesMain && last !== undefined) await greenMain(mainTip, last.commit);
        const branch: MainBranch = {
          tip: () => fetched(MAIN),
          openedForAll: (landings) => openedForAll(landings, MAIN),
          mergedTree: ({ number, head }, tip) => mergeGitHubWouldMake(number, head, tip),
          merge: ({ number, head, title, message, method }) =>
            merge(number, head, method, title, message),
        };
        const commit = await landBatch(REPO_ROOT, mainTip, group.landings, branch);
        if (commit === undefined) continue;
        landed += group.landings.length;
        say(`landed ${names(group.landings)} as ${commit}`);
        const unmarked = await notMarkedMerged(group.landings);
        if (unmarked.length > 0) {
          say(
            `GitHub hasn't marked these as merged, though main holds them: ${unmarked.join(", ")}`,
          );
        }
      } finally {
        tester.done();
      }
    }
  } finally {
    stopped.abort();
  }
  for (const { jobs, tests, url } of flaky) {
    const named = tests.length === 0 ? "" : `; failing tests: ${tests.join("; ")}`;
    say(`flaky: ${jobs.join(", ")} failed once and passed on the same files: ${url}${named}`);
  }
  for (const { number, why } of leftOut) say(`left out #${number}: ${why}`);
  refuseUnless(leftOut.length === 0, `landed ${landed} of ${numbers.length}`);
}

async function main(): Promise<void> {
  const [command, ...args] = argv.slice(2);
  if (command === "run") return run();
  if (command === "plan") return planLanes(env["GITHUB_OUTPUT"] ?? "/dev/null");
  if (command === "lane") return runLane(args[0]);
  if (command === "check") return check(env["NEEDS"] ?? "{}");
  if (command === "tested") {
    return tested(env["GITHUB_OUTPUT"] ?? "/dev/null", env["GITHUB_STEP_SUMMARY"] ?? "/dev/null");
  }
  const numbers = args.filter((arg) => /^[1-9]\d*$/.test(arg)).map(Number);
  if (command === "land" && numbers.length > 0) {
    const testOnly = args.includes("--test-only");
    return land(
      [...new Set(numbers)],
      args.includes("--fixes-main"),
      args.includes(KEEP_COMMITS),
      testOnly,
    );
  }
  throw new Error(
    "usage: cli.ts run | plan | lane <lane> | check | tested | land <pull request>... [--fixes-main] [--keep-commits] [--test-only]",
  );
}

try {
  await main();
} catch (error) {
  stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
