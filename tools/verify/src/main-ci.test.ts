import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const script = join(repoRoot, ".github", "main-ci.py");

const NEWEST = "Check that main has not moved on";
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
  readonly status: "pending" | "queued" | "in_progress" | "completed";
  readonly jobs: readonly (readonly Job[])[];
  readonly hiddenFromStatusLists?: boolean;
  readonly hiddenFromFirstScan?: boolean;
  readonly finishedSinceListed?: boolean;
}

interface World {
  readonly tip: string;
  readonly runs: readonly Run[];
  readonly failures?: number;
  readonly reads?: Readonly<Record<string, number>>;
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
    return {key: value for key, value in run.items() if key not in ("jobs", "hiddenFromStatusLists", "hiddenFromFirstScan", "finishedSinceListed")}

def by_id(run_id):
    return next(run for run in runs if run["id"] == int(run_id))

if world.get("failures", 0) > 0:
    world["failures"] -= 1
    json.dump(world, open(path, "w"))
    sys.exit("HTTP 502")
elif method == "POST":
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
    run = by_id(route.split("/")[2])
    reply = public(run)
    if run.get("finishedSinceListed"):
        reply["status"] = "completed"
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
const cancelled = (step?: string): Job => ({
  name: TURN,
  status: "completed",
  conclusion: "cancelled",
  steps: step === undefined ? [] : [{ name: step, conclusion: "success" }],
});
const undecided = (status: string): Job => ({ name: TURN, status, conclusion: null, steps: [] });
const unrecorded: Job = { ...undecided("completed"), conclusion: "success" };
const bundle = (conclusion: string | null): Job => ({
  name: "bundle",
  status: conclusion === null ? "queued" : "completed",
  conclusion,
  steps: [],
});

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

const schedule = (command: "newest" | "admit" | "follow" | "hand-over", world: World): World => {
  const state = join(root, "github.json");
  writeFileSync(state, JSON.stringify(world));
  execFileSync("python3", ["-c", driver, script, command], {
    env: {
      ...process.env,
      PATH: `${root}:${process.env["PATH"] ?? ""}`,
      FAKE_GITHUB: state,
      GITHUB_REPOSITORY: "example/repository",
      GITHUB_RUN_ID: command === "follow" ? "99" : String(newer.id),
      GITHUB_SHA: newer.head_sha,
      GITHUB_OUTPUT: join(root, "output"),
    },
    encoding: "utf8",
  });
  return JSON.parse(readFileSync(state, "utf8")) as World;
};

const answer = (command: "newest" | "admit", world: World): string => {
  schedule(command, world);
  return readFileSync(join(root, "output"), "utf8").trim();
};
const admission = (runs: readonly Run[], failures = 0): string =>
  answer("admit", { tip: newer.head_sha, runs, failures });

describe("main CI before admission", () => {
  it("lets only main's newest commit wait for its turn", () => {
    expect(answer("newest", { tip: newer.head_sha, runs: [newer] })).toBe("run=true");
    writeFileSync(join(root, "output"), "");
    expect(answer("newest", { tip: "commit-3", runs: [newer] })).toBe("run=false");
  });

  it("lets a commit wait for its turn when main can't be read", () => {
    expect(answer("newest", { tip: "commit-3", runs: [newer], failures: 3 })).toBe("run=true");
  });
});

describe("main CI admission", () => {
  it("defers to an admitted run that the status-filtered run lists leave out", () => {
    expect(admission([older({ hiddenFromStatusLists: true }), newer])).toBe("run=false");
  });

  it("defers to an admitted run that GitHub lists only on a second look", () => {
    expect(admission([older({ hiddenFromFirstScan: true }), newer])).toBe("run=false");
  });

  it("defers to a run whose tests have started while its admission still shows queued", () => {
    expect(admission([older({ jobs: [[undecided("queued"), bundle(null)]] }), newer])).toBe(
      "run=false",
    );
  });

  it("waits for the decision of an admission that GitHub still shows unfinished", () => {
    const lagging = older({ jobs: [[undecided("in_progress")], [decided(DEFER_STEP)]] });
    expect(admission([lagging, newer])).toBe("run=true");
  });

  it("waits for the decision of an admission that GitHub shows without its steps", () => {
    expect(admission([older({ jobs: [[unrecorded], [decided(DEFER_STEP)]] }), newer])).toBe(
      "run=true",
    );
  });

  it("finds the admitted run during a burst of pushes without reading each waiting run", () => {
    const waiting = [3, 4, 5].map((id) => run(id, [[undecided("pending")]], { status: "pending" }));
    const world = schedule("admit", { tip: newer.head_sha, runs: [older(), newer, ...waiting] });
    expect(readFileSync(join(root, "output"), "utf8").trim()).toBe("run=false");
    expect(waiting.map(({ id }) => world.reads?.[String(id)])).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("defers to an admission whose decision never shows", () => {
    expect(admission([older({ jobs: [[undecided("in_progress")]] }), newer])).toBe("run=false");
  });

  it("defers a commit that main has moved on from while it waited for its turn", () => {
    expect(answer("admit", { tip: "commit-3", runs: [newer] })).toBe("run=false");
  });

  it("defers to an admitted run whose first look at main ran out of time", () => {
    const slow = older({ jobs: [[{ ...cancelled(), name: NEWEST }, decided(RUN_STEP)]] });
    expect(admission([slow, newer])).toBe("run=false");
  });

  it("reads the other runs again after a failed read", () => {
    expect(admission([older(), newer], 1)).toBe("run=false");
  });

  it("runs when the other main runs are waiting, deferred or finished", () => {
    expect(
      admission([
        run(3, [[undecided("queued")]]),
        run(4, [[decided(DEFER_STEP)]]),
        run(5, [[unrecorded, bundle("skipped")]]),
        run(6, [[decided(RUN_STEP)]], { status: "completed" }),
        run(7, [[decided(RUN_STEP)]], { finishedSinceListed: true }),
        newer,
      ]),
    ).toBe("run=true");
  });
});

describe("main CI follow-up", () => {
  const deferred: Run = { ...newer, status: "completed", jobs: [[decided(DEFER_STEP)]] };

  it("starts CI for the latest deferred main commit once the admitted run finishes", () => {
    const world = schedule("follow", {
      tip: newer.head_sha,
      runs: [older({ status: "completed" }), deferred],
    });
    expect(world.dispatched).toEqual([{ ref: "main", inputs: { follow_up: true } }]);
  });

  it.each<readonly [string, readonly Job[]]>([
    ["before its turn", [{ ...cancelled(DEFER_STEP), name: NEWEST }, cancelled()]],
    ["before its turn, shown without its steps", [{ ...cancelled(), name: NEWEST }]],
    ["at its turn", [{ ...unrecorded, name: NEWEST }, cancelled(DEFER_STEP), bundle("cancelled")]],
    ["at its turn, shown without its steps", [cancelled(), bundle("cancelled")]],
  ])("starts CI for the latest main commit whose run cancelled itself %s", (_, jobs) => {
    const itself: Run = { ...newer, status: "completed", jobs: [jobs] };
    const world = schedule("follow", { tip: newer.head_sha, runs: [itself] });
    expect(world.dispatched).toEqual([{ ref: "main", inputs: { follow_up: true } }]);
  });

  it("leaves the latest commit to its own run that has yet to wait for its turn", () => {
    const starting: Run = { ...newer, jobs: [[{ ...undecided("in_progress"), name: NEWEST }]] };
    const world = schedule("follow", { tip: newer.head_sha, runs: [starting] });
    expect(world.dispatched).toBeUndefined();
  });

  it("leaves the latest commit to an admitted run that the status-filtered run lists leave out", () => {
    const world = schedule("follow", {
      tip: newer.head_sha,
      runs: [older({ hiddenFromStatusLists: true }), deferred],
    });
    expect(world.dispatched).toBeUndefined();
  });

  it("leaves the latest commit to a run whose admission shows no decision yet", () => {
    const world = schedule("follow", {
      tip: newer.head_sha,
      runs: [older({ jobs: [[unrecorded]] }), deferred],
    });
    expect(world.dispatched).toBeUndefined();
  });
});

describe("a main CI run that is about to cancel itself", () => {
  const started = [{ ref: "main", inputs: { follow_up: true } }];

  it("starts CI for its own commit when the run it deferred to has just finished", () => {
    const world = schedule("hand-over", {
      tip: newer.head_sha,
      runs: [older({ status: "completed" }), newer],
    });
    expect(world.dispatched).toEqual(started);
  });

  it("starts CI for a newer commit whose own run already deferred", () => {
    const latest = run(3, [[cancelled(DEFER_STEP)]], { status: "completed" });
    const world = schedule("hand-over", {
      tip: latest.head_sha,
      runs: [older({ status: "completed" }), newer, latest],
    });
    expect(world.dispatched).toEqual(started);
  });

  it("leaves main's latest commit to the full run that is still active", () => {
    const world = schedule("hand-over", { tip: newer.head_sha, runs: [older(), newer] });
    expect(world.dispatched).toBeUndefined();
  });

  it("starts CI for its own commit though an older run has yet to find that main moved on", () => {
    const behind = run(1, [[{ ...undecided("in_progress"), name: NEWEST }]]);
    const world = schedule("hand-over", { tip: newer.head_sha, runs: [behind, newer] });
    expect(world.dispatched).toEqual(started);
  });

  it("starts CI for its own commit after a failed read of the other runs", () => {
    const world = schedule("hand-over", { tip: newer.head_sha, runs: [newer], failures: 1 });
    expect(world.dispatched).toEqual(started);
  });

  it("leaves a newer commit to its own run that hasn't decided yet", () => {
    const latest = run(3, [[{ ...undecided("in_progress"), name: NEWEST }]]);
    const world = schedule("hand-over", { tip: latest.head_sha, runs: [newer, latest] });
    expect(world.dispatched).toBeUndefined();
  });
});
