import { appendFileSync } from "node:fs";
import { argv, env, exit, stderr, stdout } from "node:process";
import { creditProblems } from "./attribution.ts";
import { landBatch, passingBatch, type Candidate, type LeftOut } from "./batch.ts";
import {
  changeBetween,
  commitsBetween,
  git,
  inputHashes,
  isAncestor,
  mergedTree,
  REPO_ROOT,
} from "./git.ts";
import { newestFinishedMainCheck, openPullRequestOf, pullRequest, squash } from "./github.ts";
import { groupTester, ownCheck, type Flake } from "./group.ts";
import { runSteps } from "./run.ts";
import { laneJobs, leftToMain, stepsFor, type Change, type LaneJob } from "./steps.ts";

interface JobResult {
  readonly result: string;
  readonly outputs?: Readonly<Record<string, string>>;
}

const MAIN = "main";
const MAIN_COMMITS_READ = 30;
const OWN_CHECK_LANES: ReadonlyArray<string> = ["lint"];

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

function mergeCommit(): Change {
  return changeBetween(git("rev-parse", "HEAD^1"), git("rev-parse", "HEAD"));
}

function inOwnCheck(job: LaneJob): boolean {
  return OWN_CHECK_LANES.includes(job.lane);
}

function lanesOf(change: Change): {
  readonly here: ReadonlyArray<LaneJob>;
  readonly inGroup: ReadonlyArray<LaneJob>;
} {
  const jobs = laneJobs(change);
  if (env["GITHUB_EVENT_NAME"] !== "pull_request") return { here: jobs, inGroup: [] };
  return { here: jobs.filter(inOwnCheck), inGroup: jobs.filter((job) => !inOwnCheck(job)) };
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
  const wanted = Object.entries({
    plan: true,
    inputs: built && needs["plan"]?.outputs?.["ready"] !== "true",
    early,
    built,
  });
  const wrong = wanted
    .map(([job, runs]) => [job, needs[job]?.result, runs ? "success" : "skipped"] as const)
    .filter(([, result, expected]) => result !== expected)
    .map(([job, result, expected]) => `${job}'s result is ${result}, not ${expected}`);
  refuseUnless(wrong.length === 0, wrong.join("\n"));
  const names = jobs.map(({ name }) => name).join(", ") || "none";
  stdout.write(`every job this run needs passed: ${names}\n`);
  if (inGroup.length > 0) {
    const waiting = [...new Set(inGroup.map(({ lane }) => lane))].join(", ");
    stdout.write(`left to the run pnpm land starts before it merges: ${waiting}\n`);
  }
  const later = leftToMain(change.scope);
  if (later.length > 0) stdout.write(`left to main's run: ${later.join(", ")}\n`);
}

function refuseOnRedMain(mainTip: string): void {
  const commits = git("rev-list", "--first-parent", "-n", String(MAIN_COMMITS_READ), mainTip);
  const health = newestFinishedMainCheck(commits.split("\n"));
  refuseUnless(
    health === "success",
    `main's newest finished check is ${health}. Fix main first; a PR that fixes it lands with --fixes-main`,
  );
}

async function candidate(number: number, mainTip: string): Promise<Candidate | LeftOut> {
  const pull = pullRequest(number);
  if (pull.state !== "open" || pull.draft) return { number, why: "isn't open and ready" };
  if (pull.base.ref !== MAIN) return { number, why: `targets ${pull.base.ref}, not ${MAIN}` };
  const head = pull.head.sha;
  git("fetch", "--quiet", "origin", `refs/pull/${number}/head`);
  if (git("rev-parse", "FETCH_HEAD") !== head) return { number, why: "was pushed to just now" };
  if (mergedTree(mainTip, head) === null) {
    return { number, why: `conflicts with ${MAIN}; merge ${MAIN} into it and push` };
  }
  const branchPoint = git("merge-base", mainTip, head);
  const credit = claudeCredit(branchPoint, head);
  if (credit !== undefined) return { number, why: credit };
  const conclusion = await ownCheck(number, head);
  if (conclusion !== "success") return { number, why: `its own check: ${conclusion}` };
  const message = commitsBetween(branchPoint, head)
    .toReversed()
    .map((commit) => commit.message)
    .join("\n\n");
  return { number, head, title: pull.title, message };
}

function say(line: string): void {
  stdout.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);
}

async function land(numbers: ReadonlyArray<number>, fixesMain: boolean): Promise<void> {
  const leftOut: LeftOut[] = [];
  const flaky: Flake[] = [];
  let landed = 0;
  let waiting = numbers;
  while (waiting.length > 0) {
    const mainTip = fetched(MAIN);
    if (!fixesMain) refuseOnRedMain(mainTip);
    const asked = await Promise.all(waiting.map((number) => candidate(number, mainTip)));
    const ready = asked.filter((one): one is Candidate => "head" in one);
    leftOut.push(...asked.filter((one): one is LeftOut => "why" in one));
    const tester = groupTester(mainTip, (flake) => flaky.push(flake), say);
    try {
      const group = await passingBatch(REPO_ROOT, mainTip, ready, tester.passes);
      const branch = {
        tip: () => fetched(MAIN),
        squash: ({ number, head, title, message }: Candidate) =>
          squash(number, head, title, message),
      };
      await landBatch(REPO_ROOT, mainTip, group.landings, branch, ({ number }, commit) => {
        landed += 1;
        say(`landed #${number} as ${commit}`);
      });
      leftOut.push(...group.leftOut);
      waiting = group.later.map(({ number }) => number);
    } finally {
      tester.done();
    }
  }
  for (const { jobs, url } of flaky) {
    say(`flaky: ${jobs.join(", ")} failed once and passed on the same files: ${url}`);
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
  const numbers = args.filter((arg) => /^[1-9]\d*$/.test(arg)).map(Number);
  if (command === "land" && numbers.length > 0) {
    return land([...new Set(numbers)], args.includes("--fixes-main"));
  }
  throw new Error(
    "usage: cli.ts run | plan | lane <lane> | check | land <pull request>... [--fixes-main]",
  );
}

try {
  await main();
} catch (error) {
  stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  exit(1);
}
