import { appendFileSync } from "node:fs";
import { argv, env, exit, stderr, stdout } from "node:process";
import { creditProblems } from "./attribution.ts";
import { changeBetween, commitsBetween, git, inputHashes, isAncestor, succeeds } from "./git.ts";
import {
  latestCheck,
  merge,
  newestFinishedMainCheck,
  openPullRequestOf,
  pullRequest,
  type MergeMethod,
} from "./github.ts";
import { runSteps } from "./run.ts";
import { laneJobs, leftToMain, stepsFor, type Change } from "./steps.ts";

interface JobResult {
  readonly result: string;
  readonly outputs?: Readonly<Record<string, string>>;
}

const MAIN = "main";
const MAIN_COMMITS_READ = 30;
const QUICK_CHECK = "pnpm install --frozen-lockfile && pnpm lint && pnpm turbo run typecheck";

function refuseUnless(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function refuseDirty(when: string): void {
  refuseUnless(
    git("status", "--porcelain") === "",
    `the working tree has uncommitted or untracked files ${when}, so a pass wouldn't be the commit's`,
  );
}

function refuseClaudeCredit(base: string, head: string): void {
  const found = creditProblems(commitsBetween(base, head));
  refuseUnless(
    found.length === 0,
    `${found.join("\n")}\nCommits here never credit Claude; see AGENTS.md, Verify and land`,
  );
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

function planLanes(outputFile: string): void {
  const jobs = laneJobs(mergeCommit());
  const early = jobs.filter((job) => job.early);
  const built = jobs.filter((job) => !job.early);
  appendFileSync(outputFile, `early=${JSON.stringify(early)}\nbuilt=${JSON.stringify(built)}\n`);
  stdout.write(`this change needs ${jobs.map(({ name }) => name).join(", ") || "no tests"}\n`);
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
  const jobs = laneJobs(change);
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
  stdout.write(`every job this change needs passed: ${names}\n`);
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

function tryWithMain(mainTip: string): void {
  stdout.write("main has moved since the check, so checking the merge result before landing\n");
  refuseDirty("before the trial merge");
  try {
    refuseUnless(
      succeeds("git", ["merge", "--no-commit", "--no-ff", mainTip]),
      "main conflicts with this branch; merge it, push and land again",
    );
    refuseUnless(
      succeeds("bash", ["-c", QUICK_CHECK]),
      "the merge with main fails lint or typecheck; merge main, fix it, push and land again",
    );
  } finally {
    git("reset", "--hard", "HEAD");
  }
}

function land(number: number, fixesMain: boolean, method: MergeMethod): void {
  const pull = pullRequest(number);
  refuseUnless(pull.state === "open" && !pull.draft, `#${number} isn't open and ready`);
  refuseUnless(pull.base.ref === MAIN, `#${number} targets ${pull.base.ref}, not ${MAIN}`);
  refuseUnless(
    git("rev-parse", "HEAD") === pull.head.sha,
    `check out #${number}'s head, ${pull.head.sha}, first`,
  );
  const conclusion = latestCheck(pull.head.sha);
  refuseUnless(conclusion === "success", `#${number}'s check is ${conclusion}`);
  const mainTip = fetched(MAIN);
  if (!fixesMain) refuseOnRedMain(mainTip);
  if (!isAncestor(mainTip, pull.head.sha)) tryWithMain(mainTip);
  const branchPoint = git("merge-base", mainTip, pull.head.sha);
  refuseClaudeCredit(branchPoint, pull.head.sha);
  const message = commitsBetween(branchPoint, pull.head.sha)
    .toReversed()
    .map((commit) => commit.message)
    .join("\n\n");
  merge(number, pull.head.sha, method, pull.title, message);
  stdout.write(`landed #${number}\n`);
}

async function main(): Promise<void> {
  const [command, ...args] = argv.slice(2);
  if (command === "run") return run();
  if (command === "plan") return planLanes(env["GITHUB_OUTPUT"] ?? "/dev/null");
  if (command === "lane") return runLane(args[0]);
  if (command === "check") return check(env["NEEDS"] ?? "{}");
  const number = Number(args.find((arg) => /^\d+$/.test(arg)));
  if (command === "land" && number > 0) {
    const method = args.includes("--keep-commits") ? "merge" : "squash";
    return land(number, args.includes("--fixes-main"), method);
  }
  throw new Error(
    "usage: cli.ts run | plan | lane <lane> | check | land <pull request> [--fixes-main] [--keep-commits]",
  );
}

try {
  await main();
} catch (error) {
  stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  exit(1);
}
