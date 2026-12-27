import { appendFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

const COMMIT = /^[0-9a-f]{40}$/u;
const CHECK = "check";
const GITHUB_ACTIONS = "github-actions";
const RUNS_READ = 100;
const ATTEMPTS = 6;
const FIRST_RETRY_MS = 1_000;

interface Run {
  readonly head_sha: string;
  readonly conclusion: string | null;
}

interface CheckRun {
  readonly id: number;
  readonly conclusion: string | null;
  readonly app: { readonly slug: string };
}

type Choice = { readonly commit: string } | { readonly nothing: string };

function setting(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} isn't set`);
  return value;
}

const repository = `${setting("GITHUB_API_URL")}/repos/${setting("GITHUB_REPOSITORY")}`;
const headers = {
  accept: "application/vnd.github+json",
  authorization: `Bearer ${setting("GH_TOKEN")}`,
};

async function answered(url: string, init: RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(url, init).catch((error: unknown) => String(error));
    const failed =
      typeof response === "string" || response.status === 429 || response.status >= 500;
    if (!failed) return response;
    if (attempt === ATTEMPTS) {
      const reason = typeof response === "string" ? response : `it answered ${response.status}`;
      throw new Error(`${url} can't be read: ${reason}`);
    }
    await wait(FIRST_RETRY_MS * 2 ** (attempt - 1));
  }
}

async function github<T>(path: string): Promise<T> {
  const response = await answered(`${repository}/${path}`, { headers });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${path}`);
  return (await response.json()) as T;
}

async function liveCommit(): Promise<string | undefined> {
  const url = `${setting("PRODUCTION_URL")}commit.txt?run=${setting("GITHUB_RUN_ID")}`;
  const response = await answered(url, {});
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const commit = (await response.text()).trim();
  if (!COMMIT.test(commit)) throw new Error(`${url} doesn't name a commit`);
  return commit;
}

async function commitsOnMain(): Promise<ReadonlyArray<string>> {
  const { workflow_runs: runs } = await github<{ readonly workflow_runs: ReadonlyArray<Run> }>(
    `actions/workflows/ci.yml/runs?branch=main&per_page=${RUNS_READ}`,
  );
  return [
    ...new Set(runs.filter((run) => run.conclusion !== "cancelled").map((run) => run.head_sha)),
  ];
}

async function isGreen(commit: string): Promise<boolean> {
  const { check_runs: runs } = await github<{ readonly check_runs: ReadonlyArray<CheckRun> }>(
    `commits/${commit}/check-runs?check_name=${CHECK}&per_page=100`,
  );
  const newest = runs
    .filter((run) => run.app.slug === GITHUB_ACTIONS)
    .toSorted((a, b) => b.id - a.id)[0];
  return newest?.conclusion === "success";
}

async function isOlder(commit: string, live: string): Promise<boolean> {
  const { status } = await github<{ readonly status: string }>(`compare/${live}...${commit}`);
  return status === "behind";
}

async function choose(): Promise<Choice> {
  const live = await liveCommit();
  const again = setting("GITHUB_EVENT_NAME") === "workflow_dispatch";
  for (const commit of await commitsOnMain()) {
    if (commit === live && !again) break;
    if (!(await isGreen(commit))) continue;
    if (live !== undefined && commit !== live && (await isOlder(commit, live))) break;
    return { commit };
  }
  return {
    nothing:
      live === undefined
        ? `None of main's last ${RUNS_READ} CI runs has a green check.`
        : `Production serves ${live}, and no newer commit on main has a green check.`,
  };
}

const choice = await choose();
const summary =
  "commit" in choice ? `Deploying ${choice.commit}.` : `Nothing to deploy. ${choice.nothing}`;
process.stdout.write(`::notice::${summary}\n`);
appendFileSync(setting("GITHUB_STEP_SUMMARY"), `${summary}\n`);
if ("commit" in choice) appendFileSync(setting("GITHUB_OUTPUT"), `commit=${choice.commit}\n`);
