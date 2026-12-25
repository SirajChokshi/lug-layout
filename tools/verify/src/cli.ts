import { appendFileSync, readFileSync } from "node:fs";
import { argv, env, exit, stderr, stdout } from "node:process";
import { creditProblems } from "./attribution.ts";
import {
  changeBetween,
  commitsBetween,
  git,
  inputHashes,
  isAncestor,
  succeeds,
  treeOf,
} from "./git.ts";
import {
  latestCheck,
  newestFinishedMainCheck,
  openPullRequestOf,
  pullRequest,
  setBody,
  squash,
  type PullRequest,
} from "./github.ts";
import { problems, readReport, withReport, type Report } from "./report.ts";
import { runSteps } from "./run.ts";
import { lanesOf, leftToMain, stepsFor } from "./steps.ts";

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

async function run(post: boolean): Promise<void> {
  refuseDirty("before the run");
  const head = git("rev-parse", "HEAD");
  const pull = openPullRequestOf(git("branch", "--show-current"));
  if (post && pull === undefined) {
    throw new Error("this branch has no open pull request; open it first, or pass --no-post");
  }
  const target = pull?.base.ref ?? MAIN;
  const base = fetched(target);
  refuseUnless(isAncestor(base, head), `merge origin/${target} into this branch first`);
  refuseClaudeCredit(base, head);
  const change = changeBetween(base, head);
  const steps = stepsFor(change);
  const tree = treeOf(head);
  const inputsOf = inputHashes(head);
  const results = await runSteps(steps, head, inputsOf);
  refuseDirty("after the run");
  refuseUnless(git("rev-parse", "HEAD") === head, "HEAD moved during the run");
  const report: Report = { version: 2, head, tree, base, steps: results };
  const found = problems(report, { head, tree, base, steps, inputsOf });
  refuseUnless(found.length === 0, found.join("\n"));
  stdout.write(`${head} passed ${results.length} steps\n`);
  if (!post || pull === undefined) return;
  const current = pullRequest(pull.number);
  refuseUnless(current.head.sha === head, `push first: #${pull.number} is at ${current.head.sha}`);
  setBody(pull.number, withReport(current.body ?? "", report, leftToMain(change.scope)));
  stdout.write(`posted the report on #${pull.number}\n`);
}

function check(eventFile: string): void {
  const { pull_request: pull } = JSON.parse(readFileSync(eventFile, "utf8")) as {
    readonly pull_request: PullRequest;
  };
  refuseUnless(
    pull.head.repo?.full_name === pull.base.repo.full_name,
    "a fork can't vouch for its own change; a maintainer has to push it to a branch here and verify it",
  );
  const report = readReport(pull.body ?? "");
  if (typeof report === "string") {
    throw new Error(`${report}. Run \`pnpm verify\` on the pushed head.`);
  }
  const head = pull.head.sha;
  const base = git("merge-base", `origin/${pull.base.ref}`, head);
  refuseClaudeCredit(base, head);
  const change = changeBetween(base, head);
  const expected = {
    head,
    base,
    tree: treeOf(head),
    steps: stepsFor(change),
    inputsOf: inputHashes(head),
  };
  const found = problems(report, expected);
  refuseUnless(found.length === 0, `${found.join("\n")}\nRun \`pnpm verify\` again.`);
  stdout.write(`${head} passed all ${expected.steps.length} steps its change needs\n`);
}

function mergeCommitSteps() {
  return stepsFor(changeBetween(git("rev-parse", "HEAD^1"), git("rev-parse", "HEAD")));
}

function planLanes(outputFile: string): void {
  const lanes = lanesOf(mergeCommitSteps());
  appendFileSync(outputFile, `lanes=${JSON.stringify(lanes)}\n`);
  stdout.write(`this change needs ${lanes.join(", ") || "no tests"}\n`);
}

async function runLane(lane: string | undefined): Promise<void> {
  const steps = mergeCommitSteps().filter((step) => step.lane === lane);
  refuseUnless(steps.length > 0, `this change needs no ${lane} steps, so the lane shouldn't run`);
  const head = git("rev-parse", "HEAD");
  await runSteps(steps, head, inputHashes(head));
}

function checkLanes(needsJson: string): void {
  const needs = JSON.parse(needsJson) as Readonly<Record<string, { readonly result: string }>>;
  const wanted: ReadonlyArray<string> = lanesOf(mergeCommitSteps());
  const { plan, ...lanes } = needs;
  refuseUnless(plan?.result === "success", `the plan job's result is ${plan?.result}`);
  const missing = wanted.filter((lane) => lanes[lane] === undefined);
  refuseUnless(missing.length === 0, `no job runs ${missing.join(", ")}`);
  const wrong = Object.entries(lanes)
    .filter(([lane, { result }]) => result !== (wanted.includes(lane) ? "success" : "skipped"))
    .map(([lane, { result }]) => `${lane}: ${result}`);
  refuseUnless(wrong.length === 0, wrong.join("\n"));
  stdout.write(`every lane this change needs passed: ${wanted.join(", ") || "none"}\n`);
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
  stdout.write("main has moved since the report, so checking the merge result before landing\n");
  refuseDirty("before the trial merge");
  try {
    refuseUnless(
      succeeds("git", ["merge", "--no-commit", "--no-ff", mainTip]),
      "main conflicts with this branch; merge it, verify and land again",
    );
    refuseUnless(
      succeeds("bash", ["-c", QUICK_CHECK]),
      "the merge with main fails lint or typecheck; merge main, fix it, verify and land again",
    );
  } finally {
    git("reset", "--hard", "HEAD");
  }
}

function land(number: number, fixesMain: boolean): void {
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
  squash(number, pull.head.sha, pull.title, message);
  stdout.write(`landed #${number}\n`);
}

async function main(): Promise<void> {
  const [command, ...args] = argv.slice(2);
  if (command === "run") return run(!args.includes("--no-post"));
  if (command === "check") return check(env["GITHUB_EVENT_PATH"] ?? "");
  if (command === "plan") return planLanes(env["GITHUB_OUTPUT"] ?? "/dev/null");
  if (command === "lane") return runLane(args[0]);
  if (command === "lanes") return checkLanes(env["NEEDS"] ?? "{}");
  const number = Number(args.find((arg) => /^\d+$/.test(arg)));
  if (command === "land" && number > 0) return land(number, args.includes("--fixes-main"));
  throw new Error(
    "usage: cli.ts run [--no-post] | check | plan | lane <lane> | lanes | land <pull request> [--fixes-main]",
  );
}

try {
  await main();
} catch (error) {
  stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  exit(1);
}
