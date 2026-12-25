import { spawnSync } from "node:child_process";
import { git, output } from "./git.ts";

export interface PullRequest {
  readonly number: number;
  readonly state: string;
  readonly draft: boolean;
  readonly title: string;
  readonly body: string | null;
  readonly head: {
    readonly sha: string;
    readonly ref: string;
    readonly repo: { readonly full_name: string } | null;
  };
  readonly base: { readonly ref: string; readonly repo: { readonly full_name: string } };
}

interface CheckRun {
  readonly conclusion: string | null;
  readonly started_at: string;
}

const CHECK = "check";
const SLUG = /([^/:]+\/[^/]+?)(?:\.git)?$/;

function slug(): string {
  const found = SLUG.exec(git("remote", "get-url", "origin"))?.[1];
  if (found === undefined) throw new Error("origin isn't a GitHub repository");
  return found;
}

function read<T>(path: string): T {
  return JSON.parse(output("gh", ["api", `repos/${slug()}/${path}`])) as T;
}

function send(method: "PATCH" | "PUT", path: string, body: object): void {
  const sent = spawnSync("gh", ["api", "-X", method, `repos/${slug()}/${path}`, "--input", "-"], {
    encoding: "utf8",
    input: JSON.stringify(body),
  });
  if (sent.status !== 0) throw new Error(`${method} ${path} failed: ${sent.stdout}${sent.stderr}`);
}

export function openPullRequestOf(branch: string): PullRequest | undefined {
  const owner = slug().split("/")[0];
  return read<ReadonlyArray<PullRequest>>(`pulls?state=open&head=${owner}:${branch}`)[0];
}

export function pullRequest(number: number): PullRequest {
  return read<PullRequest>(`pulls/${number}`);
}

export function setBody(number: number, body: string): void {
  send("PATCH", `pulls/${number}`, { body });
}

export type MergeMethod = "squash" | "merge";

export function merge(
  number: number,
  sha: string,
  method: MergeMethod,
  title: string,
  message: string,
): void {
  send("PUT", `pulls/${number}/merge`, {
    sha,
    merge_method: method,
    commit_title: `${title} (#${number})`,
    commit_message: message,
  });
}

export function latestCheck(commit: string): string {
  const { check_runs: runs } = read<{ readonly check_runs: ReadonlyArray<CheckRun> }>(
    `commits/${commit}/check-runs?check_name=${CHECK}&filter=latest&per_page=100`,
  );
  const newest = runs.toSorted((a, b) => b.started_at.localeCompare(a.started_at))[0];
  return newest === undefined ? "missing" : (newest.conclusion ?? "running");
}

export function newestFinishedMainCheck(commits: ReadonlyArray<string>): string {
  for (const commit of commits) {
    const conclusion = latestCheck(commit);
    if (conclusion === "success" || conclusion === "failure") return conclusion;
  }
  return "missing";
}
