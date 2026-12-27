import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const hash = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");

interface Step {
  readonly name?: string;
  readonly id?: string;
  readonly if?: string;
  readonly run?: string;
  readonly uses?: string;
}

interface Run {
  id: number;
  path: string;
  event: string;
  head_branch: string;
  head_sha: string;
  repository: { id: number; full_name: string };
  head_repository: { id: number };
}

interface Artifact {
  id: number;
  name: string;
  expired: boolean;
  size_in_bytes: number;
  digest: string;
  created_at: string;
  workflow_run: {
    id: number;
    repository_id: number;
    head_repository_id: number;
    head_branch: string;
    head_sha: string;
  };
}

interface State {
  artifacts: Artifact[];
  runs: Record<string, Run>;
  jobs: Record<string, Record<string, string | null>>;
  pending: number[];
  finish: "success" | "failure";
  apiFailure: boolean;
  downloads: number[];
  waits: number;
}

const fakeGh = `#!/usr/bin/env python3
import json, os, re, sys
from urllib.parse import urlparse, parse_qs

root = os.environ["TEST_ROOT"]
with open(os.path.join(root, "state.json")) as f:
    state = json.load(f)

def save():
    with open(os.path.join(root, "state.json"), "w") as f:
        json.dump(state, f)

def output(value):
    print(json.dumps(value))
    sys.exit(0)

if state["apiFailure"]:
    sys.exit(1)
url = urlparse(sys.argv[2])
path = url.path.split("/actions/", 1)[1]
query = parse_qs(url.query)
page = int(query.get("page", ["1"])[0])
if path == "artifacts":
    artifacts = [a for a in state["artifacts"] if a["id"] not in state["pending"] and a["name"] == query["name"][0]]
    output({"artifacts": artifacts if page == 1 else []})
match = re.fullmatch(r"artifacts/(\\d+)/zip", path)
if match:
    artifact_id = int(match.group(1))
    state["downloads"].append(artifact_id)
    save()
    with open(os.path.join(root, f"{artifact_id}.zip"), "rb") as f:
        sys.stdout.buffer.write(f.read())
    sys.exit(0)
match = re.fullmatch(r"runs/(\\d+)", path)
if match:
    output(state["runs"][match.group(1)])
match = re.fullmatch(r"runs/(\\d+)/jobs", path)
if match:
    output({"jobs": [state["jobs"][match.group(1)]] if page == 1 else []})
match = re.fullmatch(r"workflows/([^/]+)/runs", path)
if match:
    output({"workflow_runs": [r for r in state["runs"].values() if r["path"] == ".github/workflows/" + match.group(1) and state["jobs"][str(r["id"])]["status"] == "in_progress"]})
sys.exit("unexpected request: " + sys.argv[2])
`;

const fakePython = `import json, os, runpy, sys, time
root = os.environ["TEST_ROOT"]

original_sleep = time.sleep

def sleep(seconds):
    if seconds < 1:
        original_sleep(seconds)
        return
    path = os.path.join(root, "state.json")
    with open(path) as f:
        state = json.load(f)
    state["waits"] += 1
    state["pending"] = []
    for job in state["jobs"].values():
        if job["status"] == "in_progress":
            job["status"] = "completed"
            job["conclusion"] = state["finish"]
            job["completed_at"] = "2026-12-27T05:00:00Z"
    with open(path, "w") as f:
        json.dump(state, f)

time.sleep = sleep
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name="__main__")
`;

let root = "";
let workspace = "";
let inputKey = "";
let head = "";
let unrelated = "";
let different = "";
let state: State;
let steps: Step[] = [];

function git(...args: string[]): string {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Siraj Chokshi",
      "-c",
      "user.email=SirajChokshi@users.noreply.github.com",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: workspace, encoding: "utf8" },
  ).trim();
}

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function commit(file: string, content: string): string {
  write(join(workspace, file), content);
  git("add", ".");
  git("commit", "--quiet", "-m", "Change fixture");
  return git("rev-parse", "HEAD");
}

function bundleFiles(): Record<string, string> {
  const content = "complete part data";
  const object = `part.${hash(content).slice(0, 16)}.json`;
  const manifest = JSON.stringify({ partTable: { file: object } });
  const files: Record<string, string> = {
    "dist/bundle/build-key.json": `${JSON.stringify({
      inputKey,
      lockfileSha256: hash(readFileSync(join(workspace, "pnpm-lock.yaml"))),
    })}\n`,
    "fixture-bundle/standard/manifest.json": manifest,
  };
  for (const lod of ["standard", "low", "far"]) {
    files[`dist/bundle/${lod}/manifest.json`] = manifest;
    files[`dist/bundle/${lod}/manifest.${inputKey}.json`] = manifest;
    files[`dist/bundle/${lod}/${object}`] = content;
  }
  return files;
}

function actionsLockfileHash(): string {
  const digest = createHash("sha256")
    .update(readFileSync(join(workspace, "pnpm-lock.yaml")))
    .digest();
  return hash(digest);
}

function artifactKey(): string {
  return `part-bundle-${inputKey}-${actionsLockfileHash()}`;
}

interface ArtifactOptions {
  readonly branch?: string;
  readonly event?: string;
  readonly fork?: boolean;
  readonly workflow?: string;
  readonly sha?: string;
  readonly change?: (files: Record<string, string>) => void;
  readonly corrupt?: boolean;
  readonly symlink?: boolean;
  readonly badDigest?: boolean;
  readonly expired?: boolean;
  readonly pending?: boolean;
  readonly failed?: boolean;
}

function addArtifact(options: ArtifactOptions = {}): number {
  const id = state.artifacts.length + 1;
  const branch = options.branch ?? "main";
  const sha = options.sha ?? head;
  const files = bundleFiles();
  options.change?.(files);
  const hashes = Object.entries(files)
    .map(([name, content]) => `${hash(content)}  ${name}\n`)
    .join("");
  files["dist/part-bundle.sha256"] = hashes;
  if (options.corrupt) files["fixture-bundle/standard/manifest.json"] = "corrupted";
  if (options.symlink) files["dist/bundle/link"] = "/etc/passwd";
  const archive = join(root, `${id}.zip`);
  execFileSync(
    "python3",
    [
      "-c",
      `import json,sys,zipfile,stat
files=json.load(sys.stdin)
with zipfile.ZipFile(sys.argv[1],"w") as z:
 for name,content in files.items():
  info=zipfile.ZipInfo(name)
  info.external_attr=((stat.S_IFLNK|0o777) if name=="dist/bundle/link" else (stat.S_IFREG|0o644))<<16
  z.writestr(info,content)
`,
      archive,
    ],
    { input: JSON.stringify(files) },
  );
  const bytes = readFileSync(archive);
  state.runs[String(id)] = {
    id,
    path: `.github/workflows/${options.workflow ?? "ci.yml"}`,
    event: options.event ?? "push",
    head_branch: branch,
    head_sha: sha,
    repository: { id: 1, full_name: "example/repository" },
    head_repository: { id: options.fork ? 2 : 1 },
  };
  state.jobs[String(id)] = {
    name: "bundle",
    status: options.pending ? "in_progress" : "completed",
    conclusion: options.pending ? null : options.failed ? "failure" : "success",
    started_at: "2026-12-27T04:00:00Z",
    completed_at: options.pending ? null : "2026-12-27T05:00:00Z",
  };
  state.artifacts.push({
    id,
    name: artifactKey(),
    expired: options.expired ?? false,
    size_in_bytes: bytes.length,
    digest: `sha256:${options.badDigest ? "0".repeat(64) : hash(bytes)}`,
    created_at: `2026-12-27T04:30:${String(id).padStart(2, "0")}Z`,
    workflow_run: {
      id,
      repository_id: 1,
      head_repository_id: options.fork ? 2 : 1,
      head_branch: branch,
      head_sha: sha,
    },
  });
  if (options.pending) state.pending.push(id);
  return id;
}

function readTree(directory: string, prefix = ""): Record<string, string> {
  const result: Record<string, string> = {};
  if (!existsSync(directory)) return result;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(result, readTree(join(directory, entry.name), name));
    else result[name] = readFileSync(join(directory, entry.name), "utf8");
  }
  return result;
}

function deploy(published = false): { built: boolean; files: Record<string, string>; log: string } {
  writeFileSync(join(root, "state.json"), JSON.stringify(state));
  const output = join(root, "output");
  writeFileSync(output, "");
  rmSync(join(root, "built"), { force: true });
  const env = {
    ...process.env,
    PATH: `${join(root, "bin")}:${process.env["PATH"] ?? ""}`,
    TEST_ROOT: root,
    GITHUB_WORKSPACE: workspace,
    RUNNER_TEMP: join(root, "runner"),
    GITHUB_OUTPUT: output,
    GITHUB_STEP_SUMMARY: join(root, "summary"),
    GITHUB_REPOSITORY: "example/repository",
    GITHUB_REPOSITORY_ID: "1",
    GITHUB_REF: "refs/heads/main",
    GH_TOKEN: "test",
    LOCKFILE_HASH: actionsLockfileHash(),
  };
  let log = "";
  for (const step of steps) {
    const values: Record<string, string> = {
      "steps.status.outputs.published": String(published),
      "steps.reuse.outputs.reused": readFileSync(output, "utf8").includes("reused=true")
        ? "true"
        : "",
    };
    const enabled =
      step.if === undefined ||
      step.if.split("&&").every((condition) => {
        const match = /^\s*(\S+)\s*(==|!=)\s*'([^']*)'\s*$/.exec(condition);
        if (!match?.[1] || !match[2]) throw new Error(`Unknown condition: ${condition}`);
        const equal = values[match[1]] === match[3];
        return match[2] === "==" ? equal : !equal;
      });
    if (!enabled) continue;
    if (step.id === "reuse" || step.name === "Generate the bundle") {
      const action = join(repoRoot, ".github/actions/deployment-bundle-reuse");
      const command =
        step.uses === "./.github/actions/deployment-bundle-reuse"
          ? execFileSync(
              "python3",
              [
                "-c",
                "import sys,yaml; print(yaml.safe_load(open(sys.argv[1]))['runs']['steps'][0]['run'])",
                join(action, "action.yml"),
              ],
              { encoding: "utf8" },
            )
          : (step.run ?? "");
      const result = spawnSync("bash", ["-e", "-c", command], {
        cwd: workspace,
        env: { ...env, GITHUB_ACTION_PATH: action },
        encoding: "utf8",
      });
      log += result.stdout + result.stderr;
      if (result.status !== 0) throw new Error(log);
    }
  }
  state = JSON.parse(readFileSync(join(root, "state.json"), "utf8")) as State;
  const tool = join(workspace, "tools/asset-pipeline");
  const files = {
    ...Object.fromEntries(
      Object.entries(readTree(join(tool, "dist/bundle"))).map(([name, value]) => [
        `dist/bundle/${name}`,
        value,
      ]),
    ),
    ...Object.fromEntries(
      Object.entries(readTree(join(tool, "fixture-bundle"))).map(([name, value]) => [
        `fixture-bundle/${name}`,
        value,
      ]),
    ),
  };
  return { built: existsSync(join(root, "built")), files, log };
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "deployment-bundle-test-"));
  workspace = join(root, "workspace");
  mkdirSync(join(root, "runner"));
  for (const file of [
    "tools/asset-pipeline/src/input-key-cli.ts",
    "tools/asset-pipeline/src/bundle-key.ts",
    "tools/asset-pipeline/src/content-hash.ts",
    ".github/actions/deployment-bundle-reuse/reuse.py",
  ]) {
    mkdirSync(dirname(join(workspace, file)), { recursive: true });
    copyFileSync(join(repoRoot, file), join(workspace, file));
  }
  write(join(workspace, "package.json"), '{"type":"module"}');
  write(join(workspace, ".gitignore"), "dist/\nfixture-bundle/\n");
  write(join(workspace, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  write(
    join(workspace, "turbo.json"),
    JSON.stringify({ tasks: { "@brr/asset-pipeline#build": { inputs: ["src/**"] } } }),
  );
  git("init", "--quiet");
  different = commit("tools/asset-pipeline/src/input.ts", "export const input = 1;\n");
  unrelated = commit("tools/asset-pipeline/src/input.ts", "export const input = 2;\n");
  head = commit("README.md", "Unrelated change\n");
  inputKey = execFileSync("node", ["tools/asset-pipeline/src/input-key-cli.ts"], {
    cwd: workspace,
    encoding: "utf8",
  }).trim();

  const python = execFileSync("which", ["python3"], { encoding: "utf8" }).trim();
  write(join(root, "bin/gh"), fakeGh.replace("#!/usr/bin/env python3", `#!${python}`));
  write(join(root, "python-wrapper.py"), fakePython);
  write(
    join(root, "bin/python3"),
    `#!/bin/sh\nexec '${python}' '${join(root, "python-wrapper.py")}' "$@"\n`,
  );
  write(
    join(root, "bin/pnpm"),
    `#!/bin/sh\nif [ "$*" != "--filter @brr/asset-pipeline build" ]; then exit 1; fi\ntouch '${join(root, "built")}'\n`,
  );
  for (const name of ["gh", "python3", "pnpm"]) chmodSync(join(root, "bin", name), 0o755);

  steps = JSON.parse(
    execFileSync(
      python,
      [
        "-c",
        "import json,sys,yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1]))['jobs']['publish']['steps']))",
        join(repoRoot, ".github/workflows/deploy.yml"),
      ],
      { encoding: "utf8" },
    ),
  ) as Step[];
});

beforeEach(() => {
  state = {
    artifacts: [],
    runs: {},
    jobs: {},
    pending: [],
    finish: "success",
    apiFailure: false,
    downloads: [],
    waits: 0,
  };
  rmSync(join(workspace, "tools/asset-pipeline/dist"), { recursive: true, force: true });
  rmSync(join(workspace, "tools/asset-pipeline/fixture-bundle"), { recursive: true, force: true });
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("deployment part bundle reuse", () => {
  it.each(["ci.yml", "main-bundle.yml"])(
    "publishes the exact bundle built by %s on main",
    (workflow) => {
      addArtifact({ workflow, sha: unrelated });
      const result = deploy();
      expect(result.built).toBe(false);
      expect(result.files).toEqual(bundleFiles());
    },
  );

  it.each<[string, ArtifactOptions]>([
    ["another branch", { branch: "feature" }],
    ["a pull request", { event: "pull_request" }],
    ["a fork", { fork: true }],
    ["another workflow", { workflow: "other.yml" }],
    ["a failed producer", { failed: true }],
    ["an expired artifact", { expired: true }],
  ])("builds when the only artifact comes from %s", (_name, options) => {
    addArtifact(options);
    const result = deploy();
    expect(result.built).toBe(true);
    expect(result.files).toEqual({});
    expect(state.downloads).toEqual([]);
  });

  it.each<[string, ArtifactOptions]>([
    ["a changed archive", { badDigest: true }],
    ["a corrupted file", { corrupt: true }],
    ["a symbolic link", { symlink: true }],
    [
      "a path outside the bundle",
      {
        change: (files) => {
          files["../outside"] = "unexpected";
        },
      },
    ],
    [
      "different build inputs",
      {
        change: (files) => {
          files["dist/bundle/build-key.json"] = JSON.stringify({
            inputKey: "0000000000000000",
            lockfileSha256: "0".repeat(64),
          });
        },
      },
    ],
    [
      "a missing level of detail",
      {
        change: (files) => {
          delete files["dist/bundle/far/manifest.json"];
        },
      },
    ],
    [
      "an object that differs from its content address",
      {
        change: (files) => {
          const name = Object.keys(files).find((file) => file.includes("/part."));
          if (name) files[name] = "different content";
        },
      },
    ],
  ])("builds after rejecting %s", (_name, options) => {
    addArtifact(options);
    const result = deploy();
    expect(result.built).toBe(true);
    expect(result.files).toEqual({});
    expect(existsSync(join(root, "runner/outside"))).toBe(false);
    expect(readdirSync(join(root, "runner"))).toEqual([]);
  });

  it("uses an older valid artifact when a newer one is invalid or untrusted", () => {
    const valid = addArtifact();
    addArtifact({ corrupt: true });
    addArtifact({ branch: "feature" });
    const result = deploy();
    expect(result.built).toBe(false);
    expect(result.files).toEqual(bundleFiles());
    expect(state.downloads).toEqual([2, valid]);
  });

  it("builds when the inputs changed or GitHub is unavailable", () => {
    const id = addArtifact();
    const artifact = state.artifacts.find((entry) => entry.id === id);
    if (!artifact) throw new Error("Missing artifact");
    artifact.name = `part-bundle-0000000000000000-${actionsLockfileHash()}`;
    expect(deploy().built).toBe(true);
    state.apiFailure = true;
    expect(deploy().built).toBe(true);
  });

  it("waits for a running build with matching inputs", () => {
    addArtifact({ pending: true, sha: unrelated, workflow: "main-bundle.yml" });
    const result = deploy();
    expect(state.waits).toBe(1);
    expect(result.built).toBe(false);
    expect(result.files).toEqual(bundleFiles());
  });

  it("builds when the running build fails", () => {
    const id = addArtifact({ pending: true });
    state.finish = "failure";
    const artifact = state.artifacts.find((entry) => entry.id === id);
    if (!artifact) throw new Error("Missing artifact");
    artifact.expired = true;
    const result = deploy();
    expect(state.waits).toBe(1);
    expect(result.built).toBe(true);
  });

  it("does not wait for a build with different inputs", () => {
    addArtifact({ pending: true, sha: different });
    const result = deploy();
    expect(state.waits).toBe(0);
    expect(result.built).toBe(true);
  });

  it("does nothing when the bundle is already published", () => {
    addArtifact();
    const result = deploy(true);
    expect(result.built).toBe(false);
    expect(result.files).toEqual({});
    expect(state.downloads).toEqual([]);
  });
});
