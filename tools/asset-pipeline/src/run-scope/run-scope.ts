import type { WorkspacePackage } from "./workspace.ts";

export interface RunScope {
  readonly verify: boolean;
  readonly verifyCode: boolean;
  readonly verifyRust: boolean;
  readonly verifyPipeline: boolean;
  readonly e2e: boolean;
  readonly libraryConnectors: boolean;
  readonly libraryBake: boolean;
}

export interface ChangedRun {
  readonly files: ReadonlyArray<string>;
  readonly workflowBefore: string | null;
  readonly workflowAfter: string;
  readonly actions: ReadonlyMap<string, string>;
  readonly packages: ReadonlyArray<WorkspacePackage>;
}

type ScopedJob = "verify" | "e2e" | "library-connectors" | "library-bake";

export const WORKFLOW_FILE = ".github/workflows/ci.yml";
export const ACTIONS_DIRECTORY = ".github/actions";
const GITHUB_DIRECTORY = ".github";
const SCOPED_JOBS: ReadonlyArray<ScopedJob> = [
  "verify",
  "e2e",
  "library-connectors",
  "library-bake",
];
const JOBS_KEY = "jobs:";
const JOB_HEADER = /^ {2}([A-Za-z0-9_-]+):\s*$/;
const LOCAL_ACTION = /uses:\s*\.\/\.github\/actions\/([A-Za-z0-9_-]+)/g;

const DOCS_DIRECTORIES = ["docs", ".cursor"];
const NOT_DOCS_DIRECTORIES = ["docs/verified-facts"];
const DOCS_FILES = ["AGENTS.md", "README.md"];

export const EVERYTHING_INPUTS = [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "turbo.json",
  ".gitignore",
  "packages/config",
];
const VERIFY_ONLY_INPUTS = ["infra"];
const LINT_AND_FORMAT_INPUTS = [".oxlintrc.json", ".oxfmtrc.json", ".dependency-cruiser.json"];

export const RUST_INPUTS = [
  "crates",
  "Cargo.toml",
  "Cargo.lock",
  "rust-toolchain.toml",
  "clippy.toml",
  "rustfmt.toml",
  ".cargo",
  "packages/schema/src/compiler-wire",
  "packages/test-fixtures",
  "packages/import/test-data",
  "docs/verified-facts",
  "tools/asset-pipeline/shadow-patches",
  "tools/rust-comment-check",
  "tools/wasi-test-runner",
];
const RUST_PIN_FILE = /^tools\/asset-pipeline\/[^/]+\.json$/;

export const PIPELINE_PACKAGES = ["@brr/asset-pipeline", "@brr/import"];
export const PIPELINE_OTHER_INPUTS = [
  "crates",
  "Cargo.toml",
  "Cargo.lock",
  "rust-toolchain.toml",
  "tools/e2e/src",
  "tools/e2e/package.json",
  "packages/engine-wasm",
  "docs/verified-facts",
];
const VERIFY_PIPELINE_EXTRA_INPUTS = ["packages/test-fixtures"];

const OUTSIDE_THE_APP = [
  "infra",
  "apps/catalog-api",
  "tools/oxlint-plugin",
  "tools/rust-comment-check",
  "tools/wasi-test-runner",
];
const MARKDOWN_READ_BY_CODE = ["crates", "packages/test-fixtures", "tools/asset-pipeline"];
const TESTS_AND_BENCHES = /(\.test\.tsx?|\.bench\.ts)$/;
const RUST_TESTS_AND_BENCHES = /^crates\/[^/]+\/(tests|benches)\//;

export const EVERY_JOB: RunScope = {
  verify: true,
  verifyCode: true,
  verifyRust: true,
  verifyPipeline: true,
  e2e: true,
  libraryConnectors: true,
  libraryBake: true,
};

const NO_JOB: RunScope = {
  verify: false,
  verifyCode: false,
  verifyRust: false,
  verifyPipeline: false,
  e2e: false,
  libraryConnectors: false,
  libraryBake: false,
};

function under(file: string, path: string): boolean {
  return file === path || file.startsWith(`${path}/`);
}

function underAny(file: string, paths: ReadonlyArray<string>): boolean {
  return paths.some((path) => under(file, path));
}

function isDocs(file: string): boolean {
  if (DOCS_FILES.includes(file)) return true;
  return underAny(file, DOCS_DIRECTORIES) && !underAny(file, NOT_DOCS_DIRECTORIES);
}

function isRustInput(file: string): boolean {
  return underAny(file, RUST_INPUTS) || RUST_PIN_FILE.test(file);
}

function isOutsideTheApp(file: string): boolean {
  if (underAny(file, OUTSIDE_THE_APP)) return true;
  if (file.endsWith(".md") && !underAny(file, MARKDOWN_READ_BY_CODE)) return true;
  return TESTS_AND_BENCHES.test(file) || RUST_TESTS_AND_BENCHES.test(file);
}

export function pipelineInputs(packages: ReadonlyArray<WorkspacePackage>): ReadonlyArray<string> {
  const byName = new Map(
    packages.map((workspacePackage) => [workspacePackage.name, workspacePackage]),
  );
  const reached = new Set<string>();
  const pending = [...PIPELINE_PACKAGES];
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    const found = byName.get(name);
    if (!found || reached.has(found.directory)) continue;
    reached.add(found.directory);
    pending.push(...found.dependencies);
  }
  const missing = PIPELINE_PACKAGES.filter((name) => !byName.has(name));
  if (missing.length > 0) throw new Error(`the workspace has no ${missing.join(" or ")}`);
  return [...PIPELINE_OTHER_INPUTS, ...[...reached].toSorted()];
}

interface WorkflowParts {
  readonly top: string;
  readonly jobs: ReadonlyMap<string, string>;
}

function workflowParts(workflow: string): WorkflowParts {
  const lines = workflow.split("\n");
  const jobsAt = lines.indexOf(JOBS_KEY);
  if (jobsAt < 0) return { top: workflow, jobs: new Map() };
  const jobs = new Map<string, string[]>();
  let current: string[] | null = null;
  for (const line of lines.slice(jobsAt + 1)) {
    const header = JOB_HEADER.exec(line);
    if (header?.[1]) {
      current = [];
      jobs.set(header[1], current);
    }
    current?.push(line);
  }
  return {
    top: lines.slice(0, jobsAt).join("\n"),
    jobs: new Map([...jobs].map(([job, block]) => [job, block.join("\n").trimEnd()])),
  };
}

function actionsUsedBy(text: string): ReadonlyArray<string> {
  return [...text.matchAll(LOCAL_ACTION)].flatMap((match) => (match[1] ? [match[1]] : []));
}

function actionClosure(text: string, actions: ReadonlyMap<string, string>): ReadonlySet<string> {
  const reached = new Set<string>();
  const pending = [...actionsUsedBy(text)];
  for (let action = pending.pop(); action !== undefined; action = pending.pop()) {
    if (reached.has(action)) continue;
    reached.add(action);
    pending.push(...actionsUsedBy(actions.get(action) ?? ""));
  }
  return reached;
}

function changedActions(files: ReadonlyArray<string>): ReadonlySet<string> {
  return new Set(
    files.flatMap((file) => {
      if (!under(file, ACTIONS_DIRECTORY)) return [];
      const action = file.slice(ACTIONS_DIRECTORY.length + 1).split("/")[0];
      return action ? [action] : [];
    }),
  );
}

function isScopedJob(job: string): job is ScopedJob {
  return SCOPED_JOBS.some((scoped) => scoped === job);
}

function jobsTouchedByCi(change: ChangedRun): ReadonlySet<ScopedJob> | "every job" {
  const after = workflowParts(change.workflowAfter);
  const touched = new Set<string>();
  if (change.files.includes(WORKFLOW_FILE)) {
    if (change.workflowBefore === null) return "every job";
    const before = workflowParts(change.workflowBefore);
    if (before.top !== after.top) return "every job";
    for (const job of new Set([...before.jobs.keys(), ...after.jobs.keys()])) {
      if (before.jobs.get(job) !== after.jobs.get(job)) touched.add(job);
    }
  }
  const actions = changedActions(change.files);
  for (const [job, block] of after.jobs) {
    const used = actionClosure(block, change.actions);
    if ([...actions].some((action) => used.has(action))) touched.add(job);
  }
  const scoped = [...touched].filter(isScopedJob);
  return scoped.length === touched.size ? new Set(scoped) : "every job";
}

function workspaceDirectoryOf(
  file: string,
  packages: ReadonlyArray<WorkspacePackage>,
): string | undefined {
  return packages.find((workspacePackage) => under(file, workspacePackage.directory))?.directory;
}

function isKnownCode(file: string, packages: ReadonlyArray<WorkspacePackage>): boolean {
  return (
    workspaceDirectoryOf(file, packages) !== undefined ||
    isRustInput(file) ||
    under(file, "docs/verified-facts")
  );
}

function fileScope(
  file: string,
  packages: ReadonlyArray<WorkspacePackage>,
  pipeline: ReadonlyArray<string>,
): RunScope {
  if (isDocs(file)) return NO_JOB;
  if (under(file, GITHUB_DIRECTORY)) return { ...NO_JOB, verify: true, verifyCode: true };
  if (underAny(file, EVERYTHING_INPUTS)) return EVERY_JOB;
  if (underAny(file, VERIFY_ONLY_INPUTS)) return { ...NO_JOB, verify: true };
  if (LINT_AND_FORMAT_INPUTS.includes(file)) return { ...NO_JOB, verify: true, verifyCode: true };
  if (!isKnownCode(file, packages)) return EVERY_JOB;
  const library = underAny(file, pipeline);
  return {
    verify: true,
    verifyCode: true,
    verifyRust: isRustInput(file),
    verifyPipeline: library || underAny(file, VERIFY_PIPELINE_EXTRA_INPUTS),
    e2e: !isOutsideTheApp(file),
    libraryConnectors: library,
    libraryBake: library,
  };
}

function either(a: RunScope, b: RunScope): RunScope {
  return {
    verify: a.verify || b.verify,
    verifyCode: a.verifyCode || b.verifyCode,
    verifyRust: a.verifyRust || b.verifyRust,
    verifyPipeline: a.verifyPipeline || b.verifyPipeline,
    e2e: a.e2e || b.e2e,
    libraryConnectors: a.libraryConnectors || b.libraryConnectors,
    libraryBake: a.libraryBake || b.libraryBake,
  };
}

function ciScope(jobs: ReadonlySet<ScopedJob>): RunScope {
  const verify = jobs.has("verify");
  return {
    verify,
    verifyCode: verify,
    verifyRust: verify,
    verifyPipeline: verify,
    e2e: jobs.has("e2e"),
    libraryConnectors: jobs.has("library-connectors"),
    libraryBake: jobs.has("library-bake"),
  };
}

export function runScope(change: ChangedRun): RunScope {
  const ci = jobsTouchedByCi(change);
  if (ci === "every job") return EVERY_JOB;
  const pipeline = pipelineInputs(change.packages);
  return change.files.reduce(
    (scope, file) => either(scope, fileScope(file, change.packages, pipeline)),
    ciScope(ci),
  );
}

export function scopeOutputs(scope: RunScope): string {
  return [
    `verify=${scope.verify}`,
    `verify-code=${scope.verifyCode}`,
    `verify-rust=${scope.verifyRust}`,
    `verify-pipeline=${scope.verifyPipeline}`,
    `e2e=${scope.e2e}`,
    `library-connectors=${scope.libraryConnectors}`,
    `library-bake=${scope.libraryBake}`,
  ].join("\n");
}
