import { spawnSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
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
const MAIN_STILL_SETTLING = /Base branch was modified|not mergeable/i;
const MERGE_ATTEMPTS = 8;
const MERGE_RETRY_MS = 4_000;
const SLUG = /([^/:]+\/[^/]+?)(?:\.git)?$/;

function slug(): string {
  const found = SLUG.exec(git("remote", "get-url", "origin"))?.[1];
  if (found === undefined) throw new Error("origin isn't a GitHub repository");
  return found;
}

function read<T>(path: string): T {
  return JSON.parse(output("gh", ["api", `repos/${slug()}/${path}`])) as T;
}

function send(method: "PUT" | "POST" | "DELETE", path: string, body: object): string {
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

export function commitsBefore(commit: string): ReadonlyArray<string> {
  const listed = read<ReadonlyArray<{ readonly sha: string }>>(
    `commits?sha=${commit}&per_page=${MAIN_COMMITS_READ}`,
  );
  if (!Array.isArray(listed)) throw new Error(`GitHub listed no commits before ${commit}`);
  return listed.map(({ sha }) => sha).filter((sha) => sha !== commit);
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

function checksOf(commit: string, filter: "latest" | "all"): ReadonlyArray<CheckRun> {
  const { check_runs: runs } = read<{ readonly check_runs: ReadonlyArray<CheckRun> }>(
    `commits/${commit}/check-runs?check_name=${CHECK}&filter=${filter}&per_page=100`,
  );
  return runs.toSorted((a, b) => b.started_at.localeCompare(a.started_at));
}

export function latestCheck(commit: string): string {
  const newest = checksOf(commit, "latest")[0];
  return newest === undefined ? "missing" : (newest.conclusion ?? "running");
}

export function newestFinishedMainCheck(commits: ReadonlyArray<string>): string {
  for (const commit of commits) {
    const verdict = checksOf(commit, "all").find(
      ({ conclusion }) => conclusion === "success" || conclusion === "failure",
    );
    if (verdict?.conclusion !== undefined && verdict.conclusion !== null) return verdict.conclusion;
  }
  return "missing";
}
