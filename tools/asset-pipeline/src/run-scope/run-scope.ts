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
  readonly rootScripts: Readonly<Record<string, string>>;
}

type ScopedJob =
  | "verify"
  | "client-tests"
  | "e2e"
  | "held-out"
  | "library-connectors"
  | "library-bake";

export const WORKFLOW_FILE = ".github/workflows/ci.yml";
export const ACTIONS_DIRECTORY = ".github/actions";
const GITHUB_DIRECTORY = ".github";
const SCOPED_JOBS: ReadonlyArray<ScopedJob> = [
  "verify",
  "client-tests",
  "e2e",
  "held-out",
  "library-connectors",
  "library-bake",
];
const JOBS_KEY = "jobs:";
const JOB_HEADER = /^ {2}([A-Za-z0-9_-]+):\s*$/;
const LOCAL_ACTION = /uses:\s*\.\/\.github\/actions\/([A-Za-z0-9_-]+)/g;

const DOCS_DIRECTORIES = ["docs", ".cursor"];
const NOT_DOCS_DIRECTORIES = ["docs/verified-facts"];
const DOCS_FILES = ["AGENTS.md", "README.md"];

const EVERYTHING_INPUTS = [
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
  "packages/domain/src/solid-contact.ts",
  "packages/test-fixtures",
  "packages/import/test-data",
  "docs/verified-facts",
  "tools/asset-pipeline/shadow-patches",
];
const RUST_PIN_FILE = /^tools\/asset-pipeline\/[^/]+\.json$/;
const RUST_STEP_GUARD = "outputs.verify-rust";
const CODE_STEP_GUARD = "outputs.verify-code";
const PIPELINE_STEP_GUARD = "outputs.verify-pipeline";
const VERIFY_JOB = "verify";
const STEP_START = /^ {6}- /;
const STEP_CONDITION = /^(\s*(?:- )?)if:(.*)$/;
const RUN_COMMAND = /^\s*(?:- )?run:\s*(.+)$/;
const PNPM_SCRIPT = /^pnpm\s+(?:run\s+)?([\w:-]+)\s*$/;
const WORKSPACE_PATH = /(?:^|\s)((?:apps|packages|tools)\/[\w.@/-]+)/g;

const PIPELINE_PACKAGES = ["@brr/asset-pipeline", "@brr/import"];
const PIPELINE_OTHER_INPUTS = [
  "crates",
  "Cargo.toml",
  "Cargo.lock",
  "rust-toolchain.toml",
  "tools/e2e/src",
  "tools/e2e/package.json",
  "packages/engine-wasm",
  "docs/verified-facts",
];
const VERIFY_PIPELINE_EXTRA_INPUTS = ["packages/test-fixtures", "apps/web/starters"];

const OUTSIDE_THE_APP = [
  "infra",
  "apps/catalog-api",
  "tools/oxlint-plugin",
  "tools/rust-comment-check",
  "tools/verify",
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

type VerifyFlags = Pick<RunScope, "verifyCode" | "verifyRust" | "verifyPipeline">;

const EVERY_VERIFY_FLAG: VerifyFlags = { verifyCode: true, verifyRust: true, verifyPipeline: true };
const NO_VERIFY_FLAG: VerifyFlags = { verifyCode: false, verifyRust: false, verifyPipeline: false };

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

function isRustInput(file: string, rustTools: ReadonlyArray<string>): boolean {
  return underAny(file, RUST_INPUTS) || underAny(file, rustTools) || RUST_PIN_FILE.test(file);
}

function isOutsideTheApp(file: string): boolean {
  if (underAny(file, OUTSIDE_THE_APP)) return true;
  if (file.endsWith(".md") && !underAny(file, MARKDOWN_READ_BY_CODE)) return true;
  return TESTS_AND_BENCHES.test(file) || RUST_TESTS_AND_BENCHES.test(file);
}

function dependencyClosure(
  names: ReadonlyArray<string>,
  packages: ReadonlyArray<WorkspacePackage>,
): ReadonlyArray<string> {
  const byName = new Map(
    packages.map((workspacePackage) => [workspacePackage.name, workspacePackage]),
  );
  const reached = new Set<string>();
  const pending = [...names];
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    const found = byName.get(name);
    if (!found || reached.has(found.directory)) continue;
    reached.add(found.directory);
    pending.push(...found.dependencies);
  }
  return [...reached].toSorted();
}

function pipelineInputs(packages: ReadonlyArray<WorkspacePackage>): ReadonlyArray<string> {
  const missing = PIPELINE_PACKAGES.filter(
    (name) => !packages.some((workspacePackage) => workspacePackage.name === name),
  );
  if (missing.length > 0) throw new Error(`the workspace has no ${missing.join(" or ")}`);
  return [...PIPELINE_OTHER_INPUTS, ...dependencyClosure(PIPELINE_PACKAGES, packages)];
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

function stepsOf(job: string): ReadonlyArray<string> {
  const steps: string[][] = [];
  for (const line of job.split("\n")) {
    if (STEP_START.test(line)) steps.push([]);
    steps.at(-1)?.push(line);
  }
  return steps.map((step) => step.join("\n"));
}

function commandOf(step: string): string | undefined {
  for (const line of step.split("\n")) {
    const command = RUN_COMMAND.exec(line)?.[1];
    if (command) return command;
  }
  return undefined;
}

function rustToolInputs(
  workflow: string,
  rootScripts: Readonly<Record<string, string>>,
  packages: ReadonlyArray<WorkspacePackage>,
): ReadonlyArray<string> {
  const commands = stepsOf(workflowParts(workflow).jobs.get(VERIFY_JOB) ?? "")
    .filter((step) => step.includes(RUST_STEP_GUARD))
    .flatMap((step) => {
      const command = commandOf(step);
      return command ? [command] : [];
    });
  const scripts = commands.map((command) => {
    const script = PNPM_SCRIPT.exec(command)?.[1];
    return script ? (rootScripts[script] ?? command) : command;
  });
  const owners = scripts.flatMap((script) =>
    [...script.matchAll(WORKSPACE_PATH)].flatMap((match) => {
      const path = match[1] ?? "";
      const owner = packages.find((workspacePackage) => under(path, workspacePackage.directory));
      return owner ? [owner.name] : [];
    }),
  );
  return dependencyClosure(owners, packages);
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

function eitherFlags(a: VerifyFlags, b: VerifyFlags): VerifyFlags {
  return {
    verifyCode: a.verifyCode || b.verifyCode,
    verifyRust: a.verifyRust || b.verifyRust,
    verifyPipeline: a.verifyPipeline || b.verifyPipeline,
  };
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function conditionOf(step: string): string | undefined {
  const lines = step.split("\n");
  for (const [at, line] of lines.entries()) {
    const key = STEP_CONDITION.exec(line);
    if (!key) continue;
    const keyColumn = key[1]?.length ?? 0;
    const value = [key[2] ?? ""];
    for (const next of lines.slice(at + 1)) {
      if (next.trim() === "") continue;
      if (indentOf(next) <= keyColumn) break;
      value.push(next);
    }
    const condition = value
      .map((part) => part.trim())
      .join(" ")
      .trim();
    return condition === "" ? undefined : condition;
  }
  return undefined;
}

function flagsGuarding(step: string): VerifyFlags {
  const condition = conditionOf(step);
  if (condition === undefined) return EVERY_VERIFY_FLAG;
  const flags: VerifyFlags = {
    verifyCode: condition.includes(CODE_STEP_GUARD),
    verifyRust: condition.includes(RUST_STEP_GUARD),
    verifyPipeline: condition.includes(PIPELINE_STEP_GUARD),
  };
  return flags.verifyCode || flags.verifyRust || flags.verifyPipeline ? flags : EVERY_VERIFY_FLAG;
}

function usesAny(
  text: string,
  wanted: ReadonlySet<string>,
  actions: ReadonlyMap<string, string>,
): boolean {
  const used = actionClosure(text, actions);
  return [...wanted].some((action) => used.has(action));
}

function verifyFlagsUsing(
  block: string,
  changed: ReadonlySet<string>,
  actions: ReadonlyMap<string, string>,
): VerifyFlags {
  const using = stepsOf(block).filter((step) => usesAny(step, changed, actions));
  if (using.length === 0) return EVERY_VERIFY_FLAG;
  return using.reduce((flags, step) => eitherFlags(flags, flagsGuarding(step)), NO_VERIFY_FLAG);
}

interface CiTouch {
  readonly jobs: ReadonlySet<ScopedJob>;
  readonly verifyFlags: VerifyFlags;
}

function jobsTouchedByCi(change: ChangedRun): CiTouch | "every job" {
  const after = workflowParts(change.workflowAfter);
  const touched = new Set<string>();
  let verifyFlags = NO_VERIFY_FLAG;
  if (change.files.includes(WORKFLOW_FILE)) {
    if (change.workflowBefore === null) return "every job";
    const before = workflowParts(change.workflowBefore);
    if (before.top !== after.top) return "every job";
    for (const job of new Set([...before.jobs.keys(), ...after.jobs.keys()])) {
      if (before.jobs.get(job) !== after.jobs.get(job)) touched.add(job);
    }
    if (touched.has(VERIFY_JOB)) verifyFlags = EVERY_VERIFY_FLAG;
  }
  const actions = changedActions(change.files);
  for (const [job, block] of after.jobs) {
    if (!usesAny(block, actions, change.actions)) continue;
    touched.add(job);
    if (job === VERIFY_JOB) {
      verifyFlags = eitherFlags(verifyFlags, verifyFlagsUsing(block, actions, change.actions));
    }
  }
  const scoped = [...touched].filter(isScopedJob);
  return scoped.length === touched.size ? { jobs: new Set(scoped), verifyFlags } : "every job";
}

function workspaceDirectoryOf(
  file: string,
  packages: ReadonlyArray<WorkspacePackage>,
): string | undefined {
  return packages.find((workspacePackage) => under(file, workspacePackage.directory))?.directory;
}

function isKnownCode(
  file: string,
  packages: ReadonlyArray<WorkspacePackage>,
  rustTools: ReadonlyArray<string>,
): boolean {
  return (
    workspaceDirectoryOf(file, packages) !== undefined ||
    isRustInput(file, rustTools) ||
    under(file, "docs/verified-facts")
  );
}

interface Inputs {
  readonly packages: ReadonlyArray<WorkspacePackage>;
  readonly pipeline: ReadonlyArray<string>;
  readonly rustTools: ReadonlyArray<string>;
}

function fileScope(file: string, { packages, pipeline, rustTools }: Inputs): RunScope {
  if (isDocs(file)) return NO_JOB;
  if (under(file, GITHUB_DIRECTORY)) return { ...NO_JOB, verify: true, verifyCode: true };
  if (underAny(file, EVERYTHING_INPUTS)) return EVERY_JOB;
  if (underAny(file, VERIFY_ONLY_INPUTS)) return { ...NO_JOB, verify: true };
  if (LINT_AND_FORMAT_INPUTS.includes(file)) return { ...NO_JOB, verify: true, verifyCode: true };
  if (!isKnownCode(file, packages, rustTools)) return EVERY_JOB;
  const library = underAny(file, pipeline);
  return {
    verify: true,
    verifyCode: true,
    verifyRust: isRustInput(file, rustTools),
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

function ciScope({ jobs, verifyFlags }: CiTouch): RunScope {
  const clientTests = jobs.has("client-tests");
  return {
    verify: jobs.has("verify") || clientTests,
    ...verifyFlags,
    verifyCode: verifyFlags.verifyCode || clientTests,
    e2e: jobs.has("e2e") || jobs.has("held-out"),
    libraryConnectors: jobs.has("library-connectors"),
    libraryBake: jobs.has("library-bake"),
  };
}

export function runScope(change: ChangedRun): RunScope {
  const ci = jobsTouchedByCi(change);
  if (ci === "every job") return EVERY_JOB;
  const inputs: Inputs = {
    packages: change.packages,
    pipeline: pipelineInputs(change.packages),
    rustTools: rustToolInputs(change.workflowAfter, change.rootScripts, change.packages),
  };
  return change.files.reduce((scope, file) => either(scope, fileScope(file, inputs)), ciScope(ci));
}

export function filesByCheck(
  files: ReadonlyArray<string>,
  repository: Omit<ChangedRun, "files" | "workflowBefore">,
): ReadonlyMap<keyof RunScope, ReadonlyArray<string>> {
  const inputs: Inputs = {
    packages: repository.packages,
    pipeline: pipelineInputs(repository.packages),
    rustTools: rustToolInputs(
      repository.workflowAfter,
      repository.rootScripts,
      repository.packages,
    ),
  };
  const scoped = files.map((file) => ({ file, scope: fileScope(file, inputs) }));
  const checks = Object.keys(EVERY_JOB) as ReadonlyArray<keyof RunScope>;
  return new Map(
    checks.map((check) => [
      check,
      scoped.filter(({ scope }) => scope[check]).map(({ file }) => file),
    ]),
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
