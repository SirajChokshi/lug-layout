import { env } from "node:process";
import { setTimeout as wait } from "node:timers/promises";
import { names, type Landing, type Merging } from "./batch.ts";
import { commitOf, filesChanged, git, mergedTree, succeeds, treeOf } from "./git.ts";
import {
  groupRuns,
  jobLog,
  jobsOf,
  labelAgain,
  latestCheck,
  newestRun,
  openedPullRequest,
  pullRequest,
  pullRequests,
  stop,
  type Job,
  type RunEvent,
  type WorkflowRun,
} from "./github.ts";
import { failingTests } from "./flaky.ts";

export interface GroupRun {
  readonly passed: boolean;
  readonly failed: ReadonlyArray<string>;
  readonly failedJobs: ReadonlyArray<number>;
  readonly url: string;
}

export interface Flake {
  readonly jobs: ReadonlyArray<string>;
  readonly tests: ReadonlyArray<string>;
  readonly url: string;
}

const GROUP_PREFIX = "land-group/";
const LINE_VARIABLE = "LAND_LINE";
const LINE_FORMAT = /^[a-z0-9-]+$/u;
const GROUP_BRANCH = `${GROUP_PREFIX}${line()}`;
const LANDING_BRANCH = `siraj/project-thread-land-${line()}`;
const PREFACE_VARIABLE = "LAND_PREFACE";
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
const MARK_POLL_MS = 15_000;
const MARK_LIMIT_MS = 5 * 60_000;

class NoRunStarted extends Error {}

function broke({ conclusion }: Job): boolean {
  return conclusion === "failure" || conclusion === "timed_out";
}

function failure(jobs: ReadonlyArray<Job>, url: string): GroupRun | undefined {
  const broken = jobs.filter(broke);
  const lanes = broken.filter(({ name }) => !JOBS_AROUND_THE_LANES.includes(name));
  if (broken.length === 0) return undefined;
  const named = lanes.length > 0 ? lanes : broken;
  return {
    passed: false,
    failed: named.map(({ name }) => name),
    failedJobs: named.map(({ id }) => id),
    url,
  };
}

function testsThatFailed(jobs: ReadonlyArray<number>): ReadonlyArray<string> {
  try {
    return [...new Set(jobs.flatMap((job) => failingTests(jobLog(job))))];
  } catch {
    return [];
  }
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
        return { passed: true, failed: [], failedJobs: [], url };
      }
      const read = done || event === "push";
      const failed = read ? failure(jobsOf(run.id), url) : undefined;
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
  const awaited = (commit: string): Promise<GroupRun> => {
    pushed = commit;
    return finished(commit, "push", 0);
  };
  const tested = (landings: ReadonlyArray<Landing>, attempt: number): Promise<GroupRun> => {
    const last = landings.at(-1);
    if (last === undefined) throw new Error("a group needs a pull request");
    const subject = `Test ${names(landings)} together, try ${attempt}`;
    const commit = commitOf(last.tree, [base, last.commit], [subject]);
    git("push", "--quiet", "--force", "origin", `${commit}:refs/heads/${GROUP_BRANCH}`);
    return awaited(commit);
  };
  const firstTest = (landings: ReadonlyArray<Landing>, same: ReadonlyArray<WorkflowRun>) => {
    const going = same.find(({ status }) => status !== "completed");
    if (going === undefined) {
      said(`testing ${names(landings)} together on GitHub`);
      return tested(landings, 1);
    }
    said(`${names(landings)} together are already being tested: ${going.html_url}`);
    return awaited(going.head_sha);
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
    said(`${first.failed.join(", ")} failed (${first.url}); running the whole group again`);
    const second = await tested(landings, 2);
    if (second.passed) {
      flaky({ jobs: first.failed, tests: testsThatFailed(first.failedJobs), url: first.url });
    } else said(`${second.failed.join(", ")} failed again (${second.url})`);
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
  already: string,
  stopped: AbortSignal,
): Promise<string> {
  if (already === "success") return already;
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

export function openedForAll(landings: ReadonlyArray<Landing>, base: string): Merging {
  const head = landings.at(-1)?.commit;
  if (head === undefined) throw new Error("a group needs a pull request");
  const title = `Land ${landings.length} pull requests`;
  const message = landings.map((one) => `- #${one.number} ${one.title}`).join("\n");
  const about = [
    env[PREFACE_VARIABLE] ?? "",
    "Lands these together, after one run passed the whole suite on the files they give. Each is a merge commit named after it, so `git revert -m 1 <that commit>` takes one out.",
    message,
  ];
  const body = about.filter((part) => part !== "").join("\n\n");
  git("push", "--quiet", "--force", "origin", `${head}:refs/heads/${LANDING_BRANCH}`);
  const { number } = openedPullRequest(LANDING_BRANCH, base, title, body);
  return { number, head, title, message, method: "merge" };
}

export async function notMarkedMerged(
  landings: ReadonlyArray<Landing>,
): Promise<ReadonlyArray<number>> {
  let left = landings.map(({ number }) => number);
  for (let waited = 0; ; waited += MARK_POLL_MS) {
    left = (await pullRequests(left)).filter(({ merged }) => !merged).map(({ number }) => number);
    if (left.length === 0 || waited >= MARK_LIMIT_MS) return left;
    await wait(MARK_POLL_MS);
  }
}
