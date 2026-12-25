import { execFile, spawnSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import type { MergeMethod } from "./batch.ts";
import { git, output } from "./git.ts";

export interface PullRequest {
  readonly number: number;
  readonly state: string;
  readonly draft: boolean;
  readonly title: string;
  readonly head: { readonly sha: string };
  readonly base: { readonly ref: string };
  readonly merged: boolean;
  readonly mergeable: boolean | null;
  readonly merge_commit_sha: string | null;
}

interface CheckRun {
  readonly conclusion: string | null;
  readonly started_at: string;
}

export interface WorkflowRun {
  readonly id: number;
  readonly status: string;
  readonly conclusion: string | null;
  readonly html_url: string;
  readonly head_sha: string;
  readonly head_branch: string | null;
  readonly event: string;
  readonly path: string;
  readonly run_attempt: number;
  readonly head_commit: { readonly tree_id: string } | null;
}

export interface Job {
  readonly id: number;
  readonly name: string;
  readonly conclusion: string | null;
  readonly steps?: ReadonlyArray<{ readonly name: string; readonly conclusion: string | null }>;
}

interface Label {
  readonly name: string;
}

export type RunEvent = "push" | "pull_request";

const CHECK = "check";
const WORKFLOW = "pr.yml";
const MAIN_WORKFLOW = "ci.yml";
const GROUP_RUNS_READ = 50;
const TESTED_RUNS_READ = 100;
const MAIN_COMMITS_READ = 100;
const MAIN_STILL_SETTLING = /(?:Base|Head) branch was modified|not mergeable/i;
const MERGE_ATTEMPTS = 8;
const MERGE_RETRY_MS = 4_000;
const READS_AT_ONCE = 12;
const READ_LIMIT_BYTES = 1 << 28;
const SLUG = /([^/:]+\/[^/]+?)(?:\.git)?$/;

function slug(): string {
  const found = SLUG.exec(git("remote", "get-url", "origin"))?.[1];
  if (found === undefined) throw new Error("origin isn't a GitHub repository");
  return found;
}

function read<T>(path: string): T {
  return JSON.parse(output("gh", ["api", `repos/${slug()}/${path}`])) as T;
}

const execute = promisify(execFile);

async function readOf<T>(path: string): Promise<T> {
  const { stdout } = await execute("gh", ["api", `repos/${slug()}/${path}`], {
    maxBuffer: READ_LIMIT_BYTES,
  });
  return JSON.parse(stdout) as T;
}

export async function sideBySide<In, Out>(
  items: ReadonlyArray<In>,
  work: (item: In) => Promise<Out>,
): Promise<ReadonlyArray<Out>> {
  const results: Out[] = [];
  const waiting = [...items.entries()];
  const worker = async (): Promise<void> => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
      const [at, item] = next;
      results[at] = await work(item);
    }
  };
  await Promise.all(Array.from({ length: READS_AT_ONCE }, worker));
  return results;
}

function send(method: "PUT" | "POST" | "PATCH" | "DELETE", path: string, body: object): string {
  const sent = spawnSync("gh", ["api", "-X", method, `repos/${slug()}/${path}`, "--input", "-"], {
    encoding: "utf8",
    input: JSON.stringify(body),
  });
  if (sent.status !== 0) throw new Error(`${method} ${path} failed: ${sent.stdout}${sent.stderr}`);
  return sent.stdout;
}

export function openPullRequestOf(branch: string): PullRequest | undefined {
  const owner = slug().split("/")[0];
  return read<ReadonlyArray<PullRequest>>(`pulls?state=open&head=${owner}:${branch}`)[0];
}

export function pullRequest(number: number): PullRequest {
  return read<PullRequest>(`pulls/${number}`);
}

export function pullRequests(numbers: ReadonlyArray<number>): Promise<ReadonlyArray<PullRequest>> {
  return sideBySide(numbers, (number) => readOf<PullRequest>(`pulls/${number}`));
}

export function openedPullRequest(
  branch: string,
  base: string,
  title: string,
  body: string,
): PullRequest {
  const open = openPullRequestOf(branch);
  const answer =
    open === undefined
      ? send("POST", "pulls", { head: branch, base, title, body })
      : send("PATCH", `pulls/${open.number}`, { title, body });
  return JSON.parse(answer) as PullRequest;
}

export async function merge(
  number: number,
  sha: string,
  method: MergeMethod,
  title: string,
  message: string,
): Promise<string> {
  const body = {
    sha,
    merge_method: method,
    commit_title: `${title} (#${number})`,
    commit_message: message,
  };
  for (let attempt = 1; ; attempt += 1) {
    try {
      const answer = send("PUT", `pulls/${number}/merge`, body);
      return (JSON.parse(answer) as { readonly sha: string }).sha;
    } catch (error) {
      const settling = error instanceof Error && MAIN_STILL_SETTLING.test(error.message);
      if (!settling || attempt === MERGE_ATTEMPTS) throw error;
      await wait(MERGE_RETRY_MS);
    }
  }
}

export function labelAgain(number: number, label: string): void {
  const labels = read<ReadonlyArray<Label>>(`issues/${number}/labels?per_page=100`);
  if (labels.some(({ name }) => name === label)) {
    send("DELETE", `issues/${number}/labels/${encodeURIComponent(label)}`, {});
  }
  send("POST", `issues/${number}/labels`, { labels: [label] });
}

export function newestRun(commit: string, event: RunEvent): WorkflowRun | undefined {
  const { workflow_runs: runs } = read<{ readonly workflow_runs: ReadonlyArray<WorkflowRun> }>(
    `actions/workflows/${WORKFLOW}/runs?head_sha=${commit}&event=${event}&per_page=100`,
  );
  return runs.toSorted((a, b) => b.id - a.id)[0];
}

function runsOf(workflow: string, query: string): ReadonlyArray<WorkflowRun> {
  const { workflow_runs: runs } = read<{ readonly workflow_runs: ReadonlyArray<WorkflowRun> }>(
    `actions/workflows/${workflow}/runs?event=push&${query}`,
  );
  if (!Array.isArray(runs)) throw new Error(`GitHub listed no runs of ${workflow}`);
  return runs;
}

export function groupRuns(prefix: string): ReadonlyArray<WorkflowRun> {
  return runsOf(WORKFLOW, `per_page=${GROUP_RUNS_READ}`).filter(
    (run) => run.head_branch?.startsWith(prefix) === true,
  );
}

export function newestPushRuns(): ReadonlyArray<WorkflowRun> {
  return runsOf(WORKFLOW, `per_page=${TESTED_RUNS_READ}`);
}

export function mainRunsOf(commit: string): ReadonlyArray<WorkflowRun> {
  return runsOf(MAIN_WORKFLOW, `head_sha=${commit}&branch=main&per_page=100`);
}

export function* commitsBefore(commit: string): Generator<string> {
  let at = commit;
  for (let step = 0; step < MAIN_COMMITS_READ; step += 1) {
    const { parents } = read<{ readonly parents: ReadonlyArray<{ readonly sha: string }> }>(
      `git/commits/${at}`,
    );
    const first = parents[0]?.sha;
    if (first === undefined) return;
    yield first;
    at = first;
  }
}

export function mainsRunPassedOn(commit: string): boolean {
  return mainRunsOf(commit).some(
    (run) =>
      run.status === "completed" &&
      run.conclusion === "success" &&
      jobsOf(run.id).some(({ name, conclusion }) => name === CHECK && conclusion === "success"),
  );
}

export function tipOf(branch: string): string {
  const { object } = read<{ readonly object: { readonly sha: string } }>(`git/ref/heads/${branch}`);
  return object.sha;
}

export function jobsOf(run: number): ReadonlyArray<Job> {
  const { jobs } = read<{ readonly jobs: ReadonlyArray<Job> }>(
    `actions/runs/${run}/jobs?filter=latest&per_page=100`,
  );
  return jobs;
}

export function jobLog(job: number): string {
  return output("gh", ["api", `repos/${slug()}/actions/jobs/${job}/logs`]);
}

export function stop(run: number): void {
  spawnSync("gh", ["api", "-X", "POST", `repos/${slug()}/actions/runs/${run}/cancel`], {
    stdio: "ignore",
  });
}

async function checksOf(
  commit: string,
  filter: "latest" | "all",
): Promise<ReadonlyArray<CheckRun>> {
  const { check_runs: runs } = await readOf<{ readonly check_runs: ReadonlyArray<CheckRun> }>(
    `commits/${commit}/check-runs?check_name=${CHECK}&filter=${filter}&per_page=100`,
  );
  return runs.toSorted((a, b) => b.started_at.localeCompare(a.started_at));
}

export async function latestCheck(commit: string): Promise<string> {
  const [newest] = await checksOf(commit, "latest");
  return newest === undefined ? "missing" : (newest.conclusion ?? "running");
}

export async function newestFinishedMainCheck(commits: ReadonlyArray<string>): Promise<string> {
  for (const commit of commits) {
    const checks = await checksOf(commit, "all");
    const verdict = checks.find(
      ({ conclusion }) => conclusion === "success" || conclusion === "failure",
    );
    if (verdict?.conclusion !== undefined && verdict.conclusion !== null) return verdict.conclusion;
  }
  return "missing";
}
