import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const script = join(repoRoot, ".github", "main-ci.py");

const TURN = "Choose main CI run";
const RUN_STEP = "Run full CI for this main commit";
const DEFER_STEP = "Defer this main commit to the next CI run";

interface Step {
  readonly name: string;
  readonly conclusion: string;
}

interface Job {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly steps: readonly Step[];
}

interface Run {
  readonly id: number;
  readonly event: "push" | "workflow_dispatch";
  readonly head_branch: "main";
  readonly head_sha: string;
  readonly status: "queued" | "in_progress" | "completed";
  readonly jobs: readonly (readonly Job[])[];
  readonly hiddenFromStatusLists?: boolean;
  readonly hiddenFromFirstScan?: boolean;
}

interface World {
  readonly tip: string;
  readonly runs: readonly Run[];
  readonly dispatched?: readonly unknown[];
}

const fakeGh = `#!/usr/bin/env python3
import json, os, sys, urllib.parse
path = os.environ["FAKE_GITHUB"]
world = json.load(open(path))
method, target = sys.argv[3], sys.argv[4]
url = urllib.parse.urlparse(target)
route = url.path.split("/", 3)[3]
query = {key: values[0] for key, values in urllib.parse.parse_qs(url.query).items()}
runs = world["runs"]
reads = world.setdefault("reads", {})

def public(run):
    return {key: value for key, value in run.items() if key not in ("jobs", "hiddenFromStatusLists", "hiddenFromFirstScan")}

def by_id(run_id):
    return next(run for run in runs if run["id"] == int(run_id))

if method == "POST":
    world.setdefault("dispatched", []).append(json.load(sys.stdin))
    reply = None
elif route == "git/ref/heads/main":
    reply = {"object": {"sha": world["tip"]}}
elif route == "actions/workflows/ci.yml/runs":
    listed = list(reversed(runs))
    if "head_sha" in query:
        listed = [run for run in listed if run["head_sha"] == query["head_sha"]]
    elif "status" in query:
        listed = [run for run in listed if run["status"] == query["status"] and not run.get("hiddenFromStatusLists")]
    else:
        reads["scans"] = reads.get("scans", 0) + 1
    if "head_sha" not in query and reads.get("scans", 0) <= 1:
        listed = [run for run in listed if not run.get("hiddenFromFirstScan")]
    reply = {"workflow_runs": [public(run) for run in listed]}
elif route.endswith("/jobs"):
    run = by_id(route.split("/")[2])
    key = str(run["id"])
    seen = reads.get(key, 0)
    reads[key] = seen + 1
    reply = {"jobs": run["jobs"][min(seen, len(run["jobs"]) - 1)]}
elif route.startswith("actions/runs/"):
    reply = public(by_id(route.split("/")[2]))
elif route == "contents/.github/main-ci.py":
    reply = {"path": ".github/main-ci.py"}
else:
    sys.exit("unexpected " + target)
json.dump(world, open(path, "w"))
if reply is not None:
    print(json.dumps(reply))
`;

const driver = `import runpy, sys, time
time.sleep = lambda seconds: None
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name="__main__")
`;

const decided = (step: string): Job => ({
  name: TURN,
  status: "completed",
  conclusion: "success",
  steps: [{ name: step, conclusion: "success" }],
});
const undecided = (status: string): Job => ({ name: TURN, status, conclusion: null, steps: [] });

const run = (id: number, jobs: readonly (readonly Job[])[], extra: Partial<Run> = {}): Run => ({
  id,
  event: "push",
  head_branch: "main",
  head_sha: `commit-${id}`,
  status: "queued",
  jobs,
  ...extra,
});

const older = (extra: Partial<Run> = {}): Run =>
  run(1, [[decided(RUN_STEP)]], { event: "workflow_dispatch", ...extra });
const newer = run(2, [[undecided("in_progress")]]);

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "main-ci-"));
  writeFileSync(join(root, "gh"), fakeGh);
  chmodSync(join(root, "gh"), 0o755);
  writeFileSync(join(root, "output"), "");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const schedule = (command: "admit" | "follow", world: World, current = newer.id): World => {
  const state = join(root, "github.json");
  writeFileSync(state, JSON.stringify(world));
  execFileSync("python3", ["-c", driver, script, command], {
    env: {
      ...process.env,
      PATH: `${root}:${process.env["PATH"] ?? ""}`,
      FAKE_GITHUB: state,
      GITHUB_REPOSITORY: "example/repository",
      GITHUB_RUN_ID: String(current),
      GITHUB_JOB: command === "admit" ? "main-turn" : "follow-up",
      GITHUB_OUTPUT: join(root, "output"),
    },
    encoding: "utf8",
  });
  return JSON.parse(readFileSync(state, "utf8")) as World;
};

const admits = (runs: readonly Run[]): boolean => {
  schedule("admit", { tip: newer.head_sha, runs });
  return readFileSync(join(root, "output"), "utf8") === "run=true\n";
};

describe("main CI admission", () => {
  it("defers to an admitted run that the status-filtered run lists leave out", () => {
    expect(admits([older({ hiddenFromStatusLists: true }), newer])).toBe(false);
  });

  it("defers to an admitted run that GitHub lists only on a second look", () => {
    expect(admits([older({ hiddenFromFirstScan: true }), newer])).toBe(false);
  });

  it("waits for the decision of an admission that GitHub still shows unfinished", () => {
    const lagging = older({ jobs: [[undecided("in_progress")], [decided(RUN_STEP)]] });
    expect(admits([lagging, newer])).toBe(false);
  });

  it("defers to an admission whose decision never shows", () => {
    expect(admits([older({ jobs: [[undecided("in_progress")]] }), newer])).toBe(false);
  });

  it("runs when the other main runs are waiting, deferred or finished", () => {
    expect(
      admits([
        run(3, [[undecided("queued")]]),
        run(4, [[decided(DEFER_STEP)]]),
        run(5, [[decided(RUN_STEP)]], { status: "completed" }),
        newer,
      ]),
    ).toBe(true);
  });
});

describe("main CI follow-up", () => {
  it("starts CI for the latest deferred main commit once the admitted run finishes", () => {
    const world = schedule("follow", {
      tip: newer.head_sha,
      runs: [
        older({ status: "completed" }),
        { ...newer, status: "completed", jobs: [[decided(DEFER_STEP)]] },
      ],
    });
    expect(world.dispatched).toEqual([{ ref: "main", inputs: { follow_up: true } }]);
  });

  it("leaves the latest commit to an admitted run that the status-filtered run lists leave out", () => {
    const world = schedule("follow", {
      tip: newer.head_sha,
      runs: [
        older({ hiddenFromStatusLists: true }),
        { ...newer, status: "completed", jobs: [[decided(DEFER_STEP)]] },
      ],
    });
    expect(world.dispatched).toBeUndefined();
  });
});
