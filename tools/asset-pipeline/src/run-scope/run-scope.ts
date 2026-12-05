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
}

type ScopedJob = "verify" | "e2e" | "library-connectors" | "library-bake";

export const WORKFLOW_FILE = ".github/workflows/ci.yml";
export const ACTIONS_DIRECTORY = ".github/actions";
const GITHUB_DIRECTORY = ".github";
const ROOT_JOB = "bundle";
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
  "package.json",
  "pnpm-lock.yaml",
];
const RUST_PIN_FILE = /^tools\/asset-pipeline\/[^/]+\.json$/;

const VERIFY_PIPELINE_EXTRA_INPUTS = ["packages/test-fixtures"];
const PIPELINE_INPUTS_LINE = /^\s*INPUTS:\s*(.+)$/m;
const PIPELINE_INPUTS_ACTION = "pipeline-inputs";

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
const NOT_CODE = ["infra"];

export const EVERY_JOB: RunScope = {
  verify: true,
  verifyCode: true,
  verifyRust: true,
  verifyPipeline: true,
  e2e: true,
  libraryConnectors: true,
  libraryBake: true,
};

function under(file: string, path: string): boolean {
  return file === path || file.startsWith(`${path}/`);
}

function underAny(file: string, paths: ReadonlyArray<string>): boolean {
  return paths.some((path) => under(file, path));
}

function pipelineInputsOf(actions: ReadonlyMap<string, string>): ReadonlyArray<string> {
  const listed = PIPELINE_INPUTS_LINE.exec(actions.get(PIPELINE_INPUTS_ACTION) ?? "")?.[1];
  if (!listed) throw new Error(`the ${PIPELINE_INPUTS_ACTION} action lists no INPUTS`);
  return listed.split(/\s+/).filter((input) => input !== "" && !under(input, GITHUB_DIRECTORY));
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

function jobsTouchedByCi(change: ChangedRun): ReadonlySet<ScopedJob> {
  const every = new Set(SCOPED_JOBS);
  const after = workflowParts(change.workflowAfter);
  const touched = new Set<string>();
  if (change.files.includes(WORKFLOW_FILE)) {
    if (change.workflowBefore === null) return every;
    const before = workflowParts(change.workflowBefore);
    if (before.top !== after.top) return every;
    for (const [job, block] of after.jobs) {
      if (before.jobs.get(job) !== block) touched.add(job);
    }
  }
  const actions = changedActions(change.files);
  if (actions.size > 0) {
    for (const [job, block] of after.jobs) {
      const used = actionClosure(block, change.actions);
      if ([...actions].some((action) => used.has(action))) touched.add(job);
    }
  }
  if (touched.has(ROOT_JOB)) return every;
  return new Set(SCOPED_JOBS.filter((job) => touched.has(job)));
}

export function runScope(change: ChangedRun): RunScope {
  const ci = jobsTouchedByCi(change);
  const files = change.files.filter((file) => !isDocs(file) && !under(file, GITHUB_DIRECTORY));
  const code = files.filter((file) => !underAny(file, NOT_CODE));
  const verifyJob = ci.has("verify");
  const pipeline = pipelineInputsOf(change.actions);
  const verifyPipeline = [...pipeline, ...VERIFY_PIPELINE_EXTRA_INPUTS];
  return {
    verify: verifyJob || change.files.some((file) => !isDocs(file)),
    verifyCode: verifyJob || code.length > 0,
    verifyRust: verifyJob || files.some(isRustInput),
    verifyPipeline: verifyJob || files.some((file) => underAny(file, verifyPipeline)),
    e2e: ci.has("e2e") || files.some((file) => !isOutsideTheApp(file)),
    libraryConnectors:
      ci.has("library-connectors") || files.some((file) => underAny(file, pipeline)),
    libraryBake: ci.has("library-bake") || files.some((file) => underAny(file, pipeline)),
  };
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
