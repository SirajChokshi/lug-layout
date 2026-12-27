import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SCRIPT = join(repoRoot, "tools/verify/src/deploy-target.ts");
const oldest = "1".repeat(40);
const older = "2".repeat(40);
const newer = "3".repeat(40);
const newest = "4".repeat(40);
const MAIN = [oldest, older, newer, newest];

type Check = "success" | "failure" | "running" | "cancelled";

interface State {
  live: string | undefined;
  checks: Record<string, Check>;
  failures: number;
}

interface Outcome {
  readonly commit: string | undefined;
  readonly status: number | null;
  readonly summary: string;
}

let server: Server;
let directory: string;
let state: State;

function answer(path: string): unknown {
  if (path === "/production/commit.txt") return state.live;
  if (path === "/repos/o/r/actions/workflows/ci.yml/runs") {
    return {
      workflow_runs: MAIN.toReversed().map((commit) => ({
        head_sha: commit,
        conclusion:
          state.checks[commit] === "running" ? null : (state.checks[commit] ?? "cancelled"),
      })),
    };
  }
  const checks = /^\/repos\/o\/r\/commits\/(\w+)\/check-runs$/u.exec(path)?.[1];
  if (checks !== undefined) {
    const conclusion = state.checks[checks];
    return {
      check_runs: [
        { id: 1, conclusion: "success", app: { slug: "another-app" } },
        {
          id: 3,
          conclusion: conclusion === "running" ? null : conclusion,
          app: { slug: "github-actions" },
        },
        { id: 2, conclusion: "failure", app: { slug: "github-actions" } },
      ],
    };
  }
  const compared = /^\/repos\/o\/r\/compare\/(\w+\.\.\.\w+)$/u.exec(path)?.[1];
  if (compared !== undefined) {
    const [base = -1, head = -1] = compared.split("...").map((commit) => MAIN.indexOf(commit));
    return { status: head < base ? "behind" : head === base ? "identical" : "ahead" };
  }
  throw new Error(`nothing answers ${path}`);
}

async function target(event = "workflow_run"): Promise<Outcome> {
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const files = { output: join(directory, "output"), summary: join(directory, "summary") };
  for (const file of Object.values(files)) writeFileSync(file, "");
  const child = spawn(process.execPath, [SCRIPT], {
    env: {
      PATH: process.env["PATH"],
      GH_TOKEN: "token",
      GITHUB_API_URL: origin,
      GITHUB_EVENT_NAME: event,
      GITHUB_OUTPUT: files.output,
      GITHUB_REPOSITORY: "o/r",
      GITHUB_RUN_ID: "7",
      GITHUB_SHA: newest,
      GITHUB_STEP_SUMMARY: files.summary,
      PRODUCTION_URL: `${origin}/production/`,
    },
    stdio: "ignore",
  });
  const status = await new Promise<number | null>((resolve) => child.once("close", resolve));
  return {
    commit: /^commit=(\w+)$/mu.exec(readFileSync(files.output, "utf8"))?.[1],
    status,
    summary: readFileSync(files.summary, "utf8"),
  };
}

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "deploy-target-"));
  server = createServer((request, response) => {
    if (state.failures > 0) {
      state.failures -= 1;
      response.writeHead(502).end();
      return;
    }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const body = answer(url.pathname);
    response.writeHead(body === undefined ? 404 : 200);
    response.end(typeof body === "string" ? `${body}\n` : JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

beforeEach(() => {
  state = {
    live: oldest,
    checks: { [oldest]: "success", [older]: "success", [newer]: "success", [newest]: "running" },
    failures: 0,
  };
});

afterAll(() => {
  server.close();
  rmSync(directory, { recursive: true, force: true });
});

describe("the commit a Deploy run puts live", () => {
  it("is main's newest green commit, though main has moved on", async () => {
    expect(await target()).toMatchObject({ commit: newer, status: 0 });
  });

  it.each<Check>(["failure", "cancelled", "running"])(
    "is an older green commit while newer checks end in %s",
    async (check) => {
      state.checks[newer] = check;
      expect((await target()).commit).toBe(older);
    },
  );

  it("is none while the live commit is the newest green one", async () => {
    state.live = newer;
    expect(await target()).toMatchObject({ commit: undefined, status: 0 });
  });

  it("is never older than the live commit, even if the live one is red now", async () => {
    state.live = newest;
    state.checks[newest] = "failure";
    for (const event of ["workflow_run", "workflow_dispatch"]) {
      expect((await target(event)).commit).toBeUndefined();
    }
  });

  it("is the live commit again when someone runs the workflow", async () => {
    state.live = newer;
    expect((await target("workflow_dispatch")).commit).toBe(newer);
  });

  it("is the newest green commit when Production doesn't name its own yet", async () => {
    state.live = undefined;
    expect((await target()).commit).toBe(newer);
  });

  it("is chosen after a request that failed", async () => {
    state.failures = 1;
    expect((await target()).commit).toBe(newer);
  });

  it("isn't chosen from a page that doesn't name a commit", async () => {
    state.live = "<!doctype html>";
    expect(await target()).toMatchObject({ commit: undefined, status: 1 });
  });
});

describe("the Deploy workflow", () => {
  interface Job {
    readonly needs?: string | ReadonlyArray<string>;
    readonly steps: ReadonlyArray<{
      readonly uses?: string;
      readonly with?: { readonly ref?: string };
    }>;
  }

  interface Workflow {
    readonly name: string;
    readonly true: {
      readonly workflow_run?: { readonly workflows: ReadonlyArray<string> };
    };
    readonly jobs: Readonly<Record<string, Job>>;
  }

  const workflow = (file: string): Workflow =>
    JSON.parse(
      execFileSync(
        "python3",
        [
          "-c",
          "import json,sys,yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1]))))",
          join(repoRoot, ".github/workflows", file),
        ],
        { encoding: "utf8" },
      ),
    ) as Workflow;

  it("starts when CI finishes", () => {
    expect(workflow("deploy.yml").true.workflow_run?.workflows).toEqual([workflow("ci.yml").name]);
  });

  it("runs every job after the first on the chosen commit", () => {
    const { target: first, ...others } = workflow("deploy.yml").jobs;
    expect(first?.needs).toBeUndefined();
    const jobs = Object.entries(others).map(([name, job]) => ({
      name,
      afterTarget: [job.needs].flat().includes("target"),
      checkouts: job.steps
        .filter((step) => step.uses?.startsWith("actions/checkout@"))
        .map((step) => step.with?.ref),
    }));
    expect(jobs).toEqual(
      Object.keys(others).map((name) => ({
        name,
        afterTarget: true,
        checkouts: ["${{ needs.target.outputs.commit }}"],
      })),
    );
  });
});
