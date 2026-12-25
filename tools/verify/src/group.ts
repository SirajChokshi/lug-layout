import { env } from "node:process";
import { setTimeout as wait } from "node:timers/promises";
import { names, type Landing } from "./batch.ts";
import { commitOf, filesChanged, git, mergedTree, succeeds, treeOf } from "./git.ts";
import {
  groupRuns,
  jobsOf,
  labelAgain,
  latestCheck,
  newestRun,
  pullRequest,
  stop,
  type Job,
  type RunEvent,
  type WorkflowRun,
} from "./github.ts";
import { RETRY_BRANCH_PREFIX, retryNote } from "./retry.ts";

export interface GroupRun {
  readonly passed: boolean;
  readonly failed: ReadonlyArray<string>;
  readonly url: string;
  readonly restPassed: boolean;
}

export interface Flake {
  readonly jobs: ReadonlyArray<string>;
  readonly url: string;
}

const GROUP_PREFIX = "land-group/";
const LINE_VARIABLE = "LAND_LINE";
const LINE_FORMAT = /^[a-z0-9-]+$/u;
const GROUP_BRANCH = `${GROUP_PREFIX}${line()}`;
const RETRY_BRANCH = `${RETRY_BRANCH_PREFIX}${line()}`;
const WORKFLOW_FILE = ".github/workflows/pr.yml";
const JOBS_AROUND_THE_LANES = ["plan", "inputs", "check"];
const LANDING_LABEL = "landing";
const GROUP_POLL_MS = 15_000;
const OWN_CHECK_POLL_MS = 30_000;
const START_LIMIT_MS = 5 * 60_000;
const FIRST_LABEL_MS = 90_000;
const GROUP_LIMIT_MS = 180 * 60_000;
const OWN_CHECK_LIMIT_MS = 120 * 60_000;
const TEST_MERGE_POLL_MS = 1_000;
const OUTDATED_TEST_MERGE_MS = 5_000;
const TEST_MERGE_LIMIT_MS = 90_000;

class NoRunStarted extends Error {}

function broke({ conclusion }: Job): boolean {
  return conclusion === "failure" || conclusion === "timed_out";
}

function failure(jobs: ReadonlyArray<Job>, url: string, done: boolean): GroupRun | undefined {
  const broken = jobs.filter(broke).map(({ name }) => name);
  const lanes = broken.filter((name) => !JOBS_AROUND_THE_LANES.includes(name));
  if (broken.length === 0) return undefined;
  const aroundPassed = jobs.every(
    (job) => !JOBS_AROUND_THE_LANES.includes(job.name) || job.name === "check" || !broke(job),
  );
  const othersPassed = jobs.every(
    ({ name, conclusion }) =>
      broken.includes(name) || conclusion === "success" || conclusion === "skipped",
  );
  const restPassed = done && lanes.length > 0 && aroundPassed && othersPassed;
  return { passed: false, failed: lanes.length > 0 ? lanes : broken, url, restPassed };
}

function line(): string {
  const named = env[LINE_VARIABLE] ?? "queue";
  if (!LINE_FORMAT.test(named)) {
    throw new Error(`${LINE_VARIABLE} is ${named}, not lowercase letters, digits and dashes`);
  }
  return named;
}

async function finished(
  commit: string,
  event: RunEvent,
  after: number,
  stopped?: AbortSignal,
  startLimit = START_LIMIT_MS,
  untilDone = false,
): Promise<GroupRun> {
  const started = Date.now();
  const limit = event === "push" ? GROUP_LIMIT_MS : OWN_CHECK_LIMIT_MS;
  for (;;) {
    const run = newestRun(commit, event);
    const spent = Date.now() - started;
    if (run !== undefined && run.id > after) {
      const { status, conclusion, html_url: url } = run;
      const done = status === "completed";
      if (done && conclusion === "success") {
        return { passed: true, failed: [], url, restPassed: true };
      }
      const read = done || (event === "push" && !untilDone);
      const failed = read ? failure(jobsOf(run.id), url, done) : undefined;
      if (failed !== undefined) return failed;
      if (done) throw new Error(`${url} ended ${conclusion} with no failed job`);
      if (spent > limit) throw new Error(`${url} hasn't finished in ${limit / 60_000} min`);
    } else if (spent > startLimit) {
      throw new NoRunStarted(`GitHub started no ${event} run of pr.yml for ${commit}`);
    }
    await wait(event === "push" ? GROUP_POLL_MS : OWN_CHECK_POLL_MS, undefined, {
      signal: stopped,
    });
  }
}

function retriesJobs(tree: string): boolean {
  return git("show", `${tree}:${WORKFLOW_FILE}`).includes(RETRY_BRANCH_PREFIX);
}

export function known(commit: string): boolean {
  const here = (): boolean => succeeds("git", ["cat-file", "-e", `${commit}^{commit}`]);
  return here() || (succeeds("git", ["fetch", "--quiet", "origin", commit]) && here());
}

function testsOfTheSameFiles(base: string, tree: string): ReadonlyArray<WorkflowRun> {
  const needed = filesChanged(base, tree);
  return groupRuns(GROUP_PREFIX)
    .filter(({ head_sha: tested }) => {
      if (!known(tested) || treeOf(tested) !== tree) return false;
      const covered = new Set(filesChanged(`${tested}^1`, tree));
      return needed.every((file) => covered.has(file));
    })
    .toSorted((a, b) => a.id - b.id);
}

export function groupTester(
  base: string,
  flaky: (flake: Flake) => void,
  said: (line: string) => void,
): { passes(landings: ReadonlyArray<Landing>): Promise<boolean>; done(): void } {
  const verdicts = new Map<string, boolean>();
  let pushed: string | undefined;
  const awaited = (commit: string, tree: string): Promise<GroupRun> => {
    pushed = commit;
    return finished(commit, "push", 0, undefined, START_LIMIT_MS, retriesJobs(tree));
  };
  const tested = (
    landings: ReadonlyArray<Landing>,
    attempt: number,
    only?: ReadonlyArray<string>,
  ): Promise<GroupRun> => {
    const last = landings.at(-1);
    if (last === undefined) throw new Error("a group needs a pull request");
    const subject = `Test ${names(landings)} together, try ${attempt}`;
    const paragraphs = only === undefined ? [subject] : [subject, retryNote(only)];
    const branch = only === undefined ? GROUP_BRANCH : RETRY_BRANCH;
    const commit = commitOf(last.tree, [base, last.commit], paragraphs);
    git("push", "--quiet", "--force", "origin", `${commit}:refs/heads/${branch}`);
    return awaited(commit, last.tree);
  };
  const firstTest = (landings: ReadonlyArray<Landing>, same: ReadonlyArray<WorkflowRun>) => {
    const going = same.find(({ status }) => status !== "completed");
    if (going === undefined) {
      said(`testing ${names(landings)} together on GitHub`);
      return tested(landings, 1);
    }
    said(`${names(landings)} together are already being tested: ${going.html_url}`);
    return awaited(going.head_sha, landings.at(-1)?.tree ?? "");
  };
  const tried = async (landings: ReadonlyArray<Landing>): Promise<boolean> => {
    const tree = landings.at(-1)?.tree ?? "";
    const same = testsOfTheSameFiles(base, tree);
    const before = same.find(({ conclusion }) => conclusion === "success");
    if (before !== undefined) {
      said(`${names(landings)} together are files that already passed: ${before.html_url}`);
      return true;
    }
    const first = await firstTest(landings, same);
    if (first.passed) return true;
    const only = first.restPassed && retriesJobs(tree) ? first.failed : undefined;
    const again = only === undefined ? "the same files" : "those jobs";
    said(`${first.failed.join(", ")} failed (${first.url}); running ${again} again`);
    const second = await tested(landings, 2, only);
    if (second.passed) flaky({ jobs: first.failed, url: first.url });
    else said(`${second.failed.join(", ")} failed again (${second.url})`);
    return second.passed;
  };
  return {
    passes: async (landings) => {
      const tree = landings.at(-1)?.tree ?? "";
      const verdict = verdicts.get(tree) ?? (await tried(landings));
      verdicts.set(tree, verdict);
      return verdict;
    },
    done: () => {
      if (pushed === undefined) return;
      const run = newestRun(pushed, "push");
      if (run !== undefined && run.status !== "completed") stop(run.id);
    },
  };
}

export async function ownCheck(
  number: number,
  head: string,
  stopped: AbortSignal,
): Promise<string> {
  if (latestCheck(head) === "success") return "success";
  const before = newestRun(head, "pull_request");
  const running = before !== undefined && before.status !== "completed";
  const after = running ? 0 : (before?.id ?? 0);
  for (const patience of [FIRST_LABEL_MS, START_LIMIT_MS]) {
    if (!running) labelAgain(number, LANDING_LABEL);
    try {
      const run = await finished(head, "pull_request", after, stopped, patience);
      return run.passed ? latestCheck(head) : `failure in ${run.failed.join(", ")}: ${run.url}`;
    } catch (error) {
      if (error instanceof NoRunStarted && patience === FIRST_LABEL_MS) continue;
      return error instanceof Error ? error.message : String(error);
    }
  }
  return "no run";
}

export async function mergeGitHubWouldMake(
  number: number,
  head: string,
  tip: string,
): Promise<string> {
  let answer = "hasn't said";
  for (let waited = 0; waited < TEST_MERGE_LIMIT_MS; waited += TEST_MERGE_POLL_MS) {
    const { mergeable, merge_commit_sha: made } = pullRequest(number);
    if (mergeable === true && made !== null && known(made)) {
      const [first, second] = git("rev-list", "--parents", "-n", "1", made).split(" ").slice(1);
      if (first === tip && second === head) return treeOf(made);
      const ours = mergedTree(tip, head);
      const outdated = waited >= OUTDATED_TEST_MERGE_MS && first !== undefined && second === head;
      if (outdated && ours !== null && treeOf(made) === mergedTree(first, head)) return ours;
    }
    answer = mergeable === false ? "says it can't tell" : "hasn't said";
    await wait(TEST_MERGE_POLL_MS);
  }
  throw new Error(`GitHub ${answer} what merging #${number} onto ${tip} gives`);
}
