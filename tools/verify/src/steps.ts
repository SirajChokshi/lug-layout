import type { Scope } from "./scope.ts";

export interface Change {
  readonly base: string;
  readonly files: ReadonlyArray<string>;
  readonly scope: Scope;
  readonly specs: ReadonlyArray<string>;
}

export type Check = "verifyRust" | "verifyPipeline" | "verifyCode" | "libraryBake" | "e2e";

export interface Step {
  readonly id: string;
  readonly command: string;
  readonly beside?: boolean;
  readonly readBy?: Check;
}

interface PlannedStep extends Omit<Step, "command"> {
  readonly command: string | ((change: Change) => string);
  readonly when: (change: Change) => boolean;
}

export interface MainOnlyCheck {
  readonly name: string;
  readonly when: (scope: Scope) => boolean;
}

const E2E_SPEC = /^tools\/e2e\/tests\/([\w.-]+\.spec\.ts)$/;
const E2E_SUPPORT = /^tools\/e2e\/(?!held-out|library-bake-tests)/;
const APP_SOURCE =
  /^(?:packages\/(?:workers\/)?|apps\/web\/|crates\/brick-)([\w./-]+)\.(?:tsx?|css|rs)$/;
const TEST_FILE = /\.(?:test|bench|test-support)$/;
const COMMON_WORDS = new Set(
  "a an and app at brick client domain edit editor engine for in index layout lib mod model module of on panel render scene schema src the to ui use view wasm web worker".split(
    " ",
  ),
);
const E2E_WORKERS = 3;
const PROVEN =
  /^(?:crates\/brick-(?:math|connect|layout)\/.*|Cargo\.(?:lock|toml)|rust-toolchain\.toml|tools\/prove\.sh)$/;
const LAVAPIPE_SPECS = ["webgpu-plan-ghosts.spec.ts", "transparent-order-webgpu.spec.ts"];
const SMOKE_SPECS = [
  "engine-modules.spec.ts",
  "hotbar.spec.ts",
  "model-track-join.spec.ts",
  "new-world-reload.spec.ts",
  "place-while-loading.spec.ts",
  "plan-files.spec.ts",
  "play-cab.spec.ts",
  "startup-shell.spec.ts",
  "track-oval.spec.ts",
  "undo.spec.ts",
];

const verify = ({ scope }: Change): boolean => scope.verify;
const code = ({ scope }: Change): boolean => scope.code;
const rust = ({ scope }: Change): boolean => scope.rust;
const proven = ({ files }: Change): boolean => files.some((file) => PROVEN.test(file));
const pipeline = ({ scope }: Change): boolean => scope.pipeline;
const pipelineOrRust = ({ scope }: Change): boolean => scope.pipeline || scope.rust;
const pipelineOrCode = ({ scope }: Change): boolean => scope.pipeline || scope.code;
const any = ({ scope }: Change): boolean => scope.pipeline || scope.rust || scope.code;
const browser = ({ files, scope }: Change): boolean =>
  scope.e2e || files.some((file) => E2E_SUPPORT.test(file));

function wordsOf(path: string): ReadonlyArray<string> {
  return path
    .replace(/\.[\w.-]+$/, "")
    .split(/[/-]/)
    .map((word) => word.replace(/s$/, ""));
}

function areasOf(files: ReadonlyArray<string>): ReadonlySet<string> {
  return new Set(
    files
      .flatMap((file) => APP_SOURCE.exec(file)?.[1] ?? [])
      .filter((path) => !TEST_FILE.test(path))
      .flatMap(wordsOf)
      .filter((word) => !COMMON_WORDS.has(word)),
  );
}

export function e2eSpecs(
  files: ReadonlyArray<string>,
  specs: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const changed = files.flatMap((file) => E2E_SPEC.exec(file)?.[1] ?? []);
  const areas = areasOf(files);
  const touched = specs.filter((spec) => wordsOf(spec).some((word) => areas.has(word)));
  return [...new Set([...SMOKE_SPECS, ...changed, ...touched])]
    .filter((spec) => !LAVAPIPE_SPECS.includes(spec))
    .toSorted();
}

function clientTests({ base, scope }: Change): string {
  const suite = "pnpm --filter @brr/client exec vitest run --passWithNoTests";
  return scope.rust || scope.pipeline ? suite : `${suite} --changed ${base}`;
}

const PLAN: ReadonlyArray<PlannedStep> = [
  {
    id: "restore-ldraw",
    command: "pnpm --filter @brr/asset-pipeline restore-ldraw",
    when: any,
  },
  { id: "lint", command: "pnpm lint", when: verify, beside: true },
  {
    id: "lint-engine",
    command: ({ base }) => `pnpm lint:engine --base ${base}`,
    when: verify,
    beside: true,
  },
  { id: "lint-boundaries", command: "pnpm lint:boundaries", when: verify, beside: true },
  { id: "strip-only", command: "pnpm check:strip-only", when: verify, beside: true },
  { id: "format", command: "pnpm format:check", when: verify, beside: true },
  {
    id: "wire-protocol",
    command: ({ base }) => `pnpm wire-protocol:check --base ${base}`,
    when: verify,
    beside: true,
  },
  { id: "lint-rust", command: "pnpm lint:rust", when: rust, beside: true },
  {
    id: "lint-rust-ratchet",
    command: ({ base }) => `pnpm lint:rust-ratchet --base ${base}`,
    when: rust,
    beside: true,
  },
  {
    id: "infra",
    command: "pnpm check:infra",
    when: ({ files }) => files.some((file) => file.startsWith("infra/") && !file.endsWith(".md")),
  },
  { id: "typecheck-build", command: "pnpm turbo run typecheck build", when: any },
  { id: "wire-corpus", command: "pnpm wire-corpus:check", when: rust, readBy: "verifyRust" },
  { id: "vehicle-schema", command: "pnpm vehicle-schema:check", when: rust, readBy: "verifyRust" },
  { id: "rust", command: "pnpm check:rust", when: rust, readBy: "verifyRust" },
  { id: "prove", command: "pnpm prove", when: proven },
  { id: "wasm", command: "pnpm test:wasm", when: rust, readBy: "verifyRust" },
  { id: "pins-parity", command: "pnpm pins-parity", when: pipelineOrRust },
  {
    id: "verify-ldraw",
    command: "pnpm --filter @brr/asset-pipeline verify-ldraw",
    when: pipeline,
    readBy: "verifyPipeline",
  },
  {
    id: "facts",
    command: "pnpm --filter @brr/asset-pipeline facts --check",
    when: pipeline,
    readBy: "verifyPipeline",
  },
  {
    id: "section-vocabulary",
    command: "pnpm --filter @brr/asset-pipeline section-vocabulary --check",
    when: pipeline,
    readBy: "verifyPipeline",
  },
  {
    id: "inventory-errata",
    command: "pnpm --filter @brr/asset-pipeline inventory-errata --check",
    when: pipeline,
    readBy: "verifyPipeline",
  },
  {
    id: "assembly-compositions",
    command: "pnpm --filter @brr/asset-pipeline assembly-compositions --check",
    when: pipeline,
    readBy: "verifyPipeline",
  },
  {
    id: "shadow-library",
    command: "pnpm turbo run shadow-library:check --filter=@brr/asset-pipeline",
    when: pipelineOrCode,
  },
  {
    id: "part-faces-parity",
    command: "pnpm --filter @brr/asset-pipeline part-faces-parity",
    when: any,
  },
  {
    id: "connector-records",
    command:
      "pnpm turbo run library-connectors:records library-connectors:extractor --filter=@brr/asset-pipeline",
    when: code,
  },
  {
    id: "package-tests",
    command: "pnpm turbo run test --concurrency=1 --filter=!@brr/client",
    when: code,
  },
  { id: "client-tests", command: clientTests, when: code, readBy: "verifyCode" },
  { id: "bundle-models", command: "pnpm --filter @brr/import test:bundle-models", when: code },
  {
    id: "plan-sync",
    command: "pnpm --filter @brr/client bench:plan-sync probe",
    when: code,
  },
  {
    id: "library-bake",
    command: "pnpm --filter @brr/asset-pipeline library-bake --check",
    when: browser,
    readBy: "libraryBake",
  },
  {
    id: "e2e",
    command: ({ files, specs }) =>
      `pnpm --filter @brr/e2e exec playwright test --workers=${E2E_WORKERS} ${e2eSpecs(files, specs).join(" ")}`,
    when: browser,
    readBy: "e2e",
  },
];

const MAIN_ONLY: ReadonlyArray<MainOnlyCheck> = [
  { name: "the whole client suite", when: (scope) => scope.code && !scope.rust && !scope.pipeline },
  { name: "every browser test", when: (scope) => scope.e2e },
  { name: "the held-out models", when: (scope) => scope.e2e },
  { name: "the whole-library connector survey", when: (scope) => scope.libraryConnectors },
  { name: "the whole-library WASM parity sweeps", when: (scope) => scope.libraryBake },
];

export function stepsFor(change: Change): ReadonlyArray<Step> {
  return PLAN.filter((step) => step.when(change)).map(({ id, command, beside, readBy }) => ({
    id,
    command: typeof command === "string" ? command : command(change),
    ...(beside === undefined ? {} : { beside }),
    ...(readBy === undefined ? {} : { readBy }),
  }));
}

export function leftToMain(scope: Scope): ReadonlyArray<string> {
  return MAIN_ONLY.filter(({ when }) => when(scope)).map(({ name }) => name);
}
