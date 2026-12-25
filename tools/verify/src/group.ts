import { setTimeout as wait } from "node:timers/promises";
import { names, type Landing } from "./batch.ts";
import { commitOf, filesChanged, git, succeeds, treeOf } from "./git.ts";
import {
  failedJobs,
  groupRuns,
  labelAgain,
  latestCheck,
  newestRun,
  pullRequest,
  stop,
  type RunEvent,
  type WorkflowRun,
} from "./github.ts";

export interface GroupRun {
  readonly passed: boolean;
  readonly failed: ReadonlyArray<string>;
  readonly url: string;
}

export interface Flake {
  readonly jobs: ReadonlyArray<string>;
  readonly url: string;
}

const GROUP_PREFIX = "land-group/";
const GROUP_BRANCH = `${GROUP_PREFIX}queue`;
const LANDING_LABEL = "landing";
const GROUP_POLL_MS = 15_000;
const OWN_CHECK_POLL_MS = 30_000;
const START_LIMIT_MS = 5 * 60_000;
const FIRST_LABEL_MS = 90_000;
const GROUP_LIMIT_MS = 180 * 60_000;
const OWN_CHECK_LIMIT_MS = 120 * 60_000;
const TEST_MERGE_POLL_MS = 1_000;
const TEST_MERGE_LIMIT_MS = 90_000;

class NoRunStarted extends Error {}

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
      if (status === "completed" && conclusion === "success")
        return { passed: true, failed: [], url };
      const failed = event === "push" || status === "completed" ? failedJobs(run.id) : [];
      if (failed.length > 0) return { passed: false, failed, url };
      if (status === "completed") throw new Error(`${url} ended ${conclusion} with no failed job`);
      if (spent > limit) throw new Error(`${url} hasn't finished in ${limit / 60_000} min`);
    } else if (spent > startLimit) {
      throw new NoRunStarted(`GitHub started no ${event} run of pr.yml for ${commit}`);
    }
    await wait(event === "push" ? GROUP_POLL_MS : OWN_CHECK_POLL_MS, undefined, {
      signal: stopped,
    });
  }
}

function known(commit: string): boolean {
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
  const testedOnce = (landings: ReadonlyArray<Landing>, attempt: number): Promise<GroupRun> => {
    const last = landings.at(-1);
    if (last === undefined) throw new Error("a group needs a pull request");
    const subject = `Test ${names(landings)} together, try ${attempt}`;
    pushed = commitOf(last.tree, [base, last.commit], [subject]);
    git("push", "--quiet", "--force", "origin", `${pushed}:refs/heads/${GROUP_BRANCH}`);
    return finished(pushed, "push", 0);
  };
  const firstTest = (landings: ReadonlyArray<Landing>, same: ReadonlyArray<WorkflowRun>) => {
    const going = same.find(({ status }) => status !== "completed");
    if (going === undefined) {
      said(`testing ${names(landings)} together on GitHub`);
      return testedOnce(landings, 1);
    }
    said(`${names(landings)} together are already being tested: ${going.html_url}`);
    pushed = going.head_sha;
    return finished(going.head_sha, "push", 0);
  };
  const tried = async (landings: ReadonlyArray<Landing>): Promise<boolean> => {
    const same = testsOfTheSameFiles(base, landings.at(-1)?.tree ?? "");
    const before = same.find(({ conclusion }) => conclusion === "success");
    if (before !== undefined) {
      said(`${names(landings)} together are files that already passed: ${before.html_url}`);
      return true;
    }
    const first = await firstTest(landings, same);
    if (first.passed) return true;
    said(`${first.failed.join(", ")} failed (${first.url}); running the same files again`);
    const second = await testedOnce(landings, 2);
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
    }
    answer = mergeable === false ? "says it can't tell" : "hasn't said";
    await wait(TEST_MERGE_POLL_MS);
  }
  throw new Error(`GitHub ${answer} what merging #${number} onto ${tip} gives`);
}
