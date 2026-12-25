import browserSeconds from "../../e2e/test-seconds.json" with { type: "json" };
import type { Scope } from "./scope.ts";

export interface Change {
  readonly base: string;
  readonly files: ReadonlyArray<string>;
  readonly scope: Scope;
  readonly specs: ReadonlyArray<string>;
}

export type Check = "verifyRust" | "verifyPipeline" | "verifyCode" | "libraryBake" | "e2e";

interface LaneSetup {
  readonly early?: boolean;
  readonly shards?: number | ((change: Change) => number);
  readonly rust?: boolean;
  readonly terraform?: boolean;
  readonly bake?: boolean;
  readonly vulkan?: boolean;
}

const BROWSER_SECONDS_A_SHARD = 80;
const MOST_BROWSER_SHARDS = 10;
const BROWSER_TEST_SPEC = /^[\w.-]+\.spec\.ts/;

function browserShards(change: Change): number {
  const chosen = new Set(webglSpecs(change));
  const seconds = Object.entries(browserSeconds)
    .filter(([test]) => chosen.has(BROWSER_TEST_SPEC.exec(test)?.[0] ?? ""))
    .reduce((total, [, spent]) => total + spent, 0);
  return Math.min(MOST_BROWSER_SHARDS, Math.max(1, Math.ceil(seconds / BROWSER_SECONDS_A_SHARD)));
}

const LANES = {
  lint: { early: true, terraform: true },
  build: {},
  packages: {},
  models: {},
  client: { shards: 8 },
  browser: { shards: browserShards, bake: true },
  webgpu: { bake: true, vulkan: true },
  "rust-lints": { early: true, rust: true },
  "rust-compiler": { early: true, rust: true },
  "rust-crates": { early: true, rust: true },
  "wasm-tests": { early: true, rust: true },
  "wire-corpus": { early: true, rust: true },
  "pins-parity": { rust: true },
  pipeline: {},
  "library-bake": { rust: true },
} satisfies Readonly<Record<string, LaneSetup>>;

export type Lane = keyof typeof LANES;

export interface LaneJob {
  readonly early: boolean;
  readonly name: string;
  readonly lane: Lane;
  readonly shard: string;
  readonly rust: boolean;
  readonly terraform: boolean;
  readonly bake: boolean;
  readonly vulkan: boolean;
}

export interface Step {
  readonly id: string;
  readonly lane: Lane | null;
  readonly command: string;
  readonly beside?: boolean;
  readonly readBy?: Check;
}

interface PlannedStep extends Omit<Step, "command" | "lane"> {
  readonly lane: Lane | null | ((change: Change) => Lane | null);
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
const WEBGPU_SPECS = [
  "plan-issue-outlines-webgpu.spec.ts",
  "transparent-order-webgpu.spec.ts",
  "webgpu-plan-ghosts.spec.ts",
];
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
  return [...new Set([...SMOKE_SPECS, ...changed, ...touched])].toSorted();
}

function webgpuSpecs({ files, specs }: Change): ReadonlyArray<string> {
  return e2eSpecs(files, specs).filter((spec) => WEBGPU_SPECS.includes(spec));
}

function webglSpecs({ files, specs }: Change): ReadonlyArray<string> {
  return e2eSpecs(files, specs).filter((spec) => !WEBGPU_SPECS.includes(spec));
}

function clientTests({ base, scope }: Change): string {
  const suite = "pnpm --filter @brr/client exec vitest run --passWithNoTests";
  return scope.rust || scope.pipeline ? suite : `${suite} --changed ${base}`;
}

const PLAN: ReadonlyArray<PlannedStep> = [
  {
    id: "restore-ldraw",
    lane: null,
    command: "pnpm --filter @brr/asset-pipeline restore-ldraw",
    when: any,
  },
  { id: "lint", lane: "lint", command: "pnpm lint", when: verify, beside: true },
  {
    id: "lint-engine",
    lane: "lint",
    command: ({ base }) => `pnpm lint:engine --base ${base}`,
    when: verify,
    beside: true,
  },
  {
    id: "lint-boundaries",
    lane: "lint",
    command: "pnpm lint:boundaries",
    when: verify,
    beside: true,
  },
  {
    id: "strip-only",
    lane: "lint",
    command: "pnpm check:strip-only",
    when: verify,
    beside: true,
  },
  { id: "format", lane: "lint", command: "pnpm format:check", when: verify, beside: true },
  {
    id: "wire-protocol",
    lane: "lint",
    command: ({ base }) => `pnpm wire-protocol:check --base ${base}`,
    when: verify,
    beside: true,
  },
  { id: "lint-rust", lane: "rust-lints", command: "pnpm lint:rust", when: rust, beside: true },
  {
    id: "lint-rust-ratchet",
    lane: "rust-lints",
    command: ({ base }) => `pnpm lint:rust-ratchet --base ${base}`,
    when: rust,
    beside: true,
  },
  {
    id: "infra",
    lane: "lint",
    command: "pnpm check:infra",
    when: ({ files }) => files.some((file) => file.startsWith("infra/") && !file.endsWith(".md")),
  },
  { id: "typecheck-build", lane: "build", command: "pnpm turbo run typecheck build", when: any },
  {
    id: "wire-corpus",
    lane: "wire-corpus",
    command: "pnpm wire-corpus:check",
    when: rust,
    readBy: "verifyRust",
  },
  {
    id: "vehicle-schema",
    lane: "rust-lints",
    command: "pnpm vehicle-schema:check",
    when: rust,
    readBy: "verifyRust",
  },
  {
    id: "rust-lints",
    lane: "rust-lints",
    command: "pnpm check:rust:lints",
    when: rust,
    readBy: "verifyRust",
  },
  {
    id: "rust-compiler",
    lane: "rust-compiler",
    command: "pnpm check:rust:compiler",
    when: rust,
    readBy: "verifyRust",
  },
  {
    id: "rust-crates",
    lane: "rust-crates",
    command: "pnpm check:rust:crates",
    when: rust,
    readBy: "verifyRust",
  },
  { id: "wasm", lane: "wasm-tests", command: "pnpm test:wasm", when: rust, readBy: "verifyRust" },
  { id: "pins-parity", lane: "pins-parity", command: "pnpm pins-parity", when: pipelineOrRust },
  {
    id: "verify-ldraw",
    lane: "pipeline",
    command: "pnpm --filter @brr/asset-pipeline verify-ldraw",
    when: pipeline,
    readBy: "verifyPipeline",
  },
  {
    id: "facts",
    lane: "pipeline",
    command: "pnpm --filter @brr/asset-pipeline facts --check",
    when: pipeline,
    readBy: "verifyPipeline",
  },
  {
    id: "section-vocabulary",
    lane: "pipeline",
    command: "pnpm --filter @brr/asset-pipeline section-vocabulary --check",
    when: pipeline,
    readBy: "verifyPipeline",
  },
  {
    id: "inventory-errata",
    lane: "pipeline",
    command: "pnpm --filter @brr/asset-pipeline inventory-errata --check",
    when: pipeline,
    readBy: "verifyPipeline",
  },
  {
    id: "assembly-compositions",
    lane: "pipeline",
    command: "pnpm --filter @brr/asset-pipeline assembly-compositions --check",
    when: pipeline,
    readBy: "verifyPipeline",
  },
  {
    id: "shadow-library",
    lane: "packages",
    command: "pnpm turbo run shadow-library:check --filter=@brr/asset-pipeline",
    when: pipelineOrCode,
  },
  {
    id: "part-faces-parity",
    lane: "models",
    command: "pnpm --filter @brr/asset-pipeline part-faces-parity",
    when: any,
  },
  {
    id: "connector-records",
    lane: "packages",
    command:
      "pnpm turbo run library-connectors:records library-connectors:extractor --filter=@brr/asset-pipeline",
    when: code,
  },
  {
    id: "package-tests",
    lane: "packages",
    command: "pnpm turbo run test --concurrency=1 --filter=!@brr/client",
    when: code,
  },
  { id: "client-tests", lane: "client", command: clientTests, when: code, readBy: "verifyCode" },
  {
    id: "bundle-models",
    lane: "models",
    command: "pnpm --filter @brr/import test:bundle-models",
    when: code,
  },
  {
    id: "plan-sync",
    lane: "models",
    command: "pnpm --filter @brr/client bench:plan-sync probe",
    when: code,
  },
  {
    id: "library-bake",
    lane: ({ scope }) => (scope.libraryBake ? "library-bake" : null),
    command: "pnpm --filter @brr/asset-pipeline library-bake --check",
    when: browser,
    readBy: "libraryBake",
  },
  {
    id: "web-build",
    lane: "browser",
    command: "pnpm turbo run build --filter=@brr/web",
    when: browser,
  },
  {
    id: "e2e",
    lane: "browser",
    command: (change) =>
      `pnpm --filter @brr/e2e e2e --workers=${E2E_WORKERS} ${webglSpecs(change).join(" ")}`,
    when: browser,
    readBy: "e2e",
  },
  {
    id: "e2e-webgpu",
    lane: "webgpu",
    command: (change) =>
      `pnpm turbo run build --filter=@brr/web && pnpm --filter @brr/e2e e2e ${webgpuSpecs(change).join(" ")}`,
    when: (change) => browser(change) && webgpuSpecs(change).length > 0,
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
  return PLAN.filter((step) => step.when(change)).map(({ id, lane, command, beside, readBy }) => ({
    id,
    lane: typeof lane === "function" ? lane(change) : lane,
    command: typeof command === "string" ? command : command(change),
    ...(beside === undefined ? {} : { beside }),
    ...(readBy === undefined ? {} : { readBy }),
  }));
}

export function leftToMain(scope: Scope): ReadonlyArray<string> {
  return MAIN_ONLY.filter(({ when }) => when(scope)).map(({ name }) => name);
}

export function laneJobs(change: Change): ReadonlyArray<LaneJob> {
  const lanes = new Set(stepsFor(change).flatMap(({ lane }) => lane ?? []));
  return [...lanes].flatMap((lane) => {
    const setup: LaneSetup = LANES[lane];
    const { shards: dealt = 1 } = setup;
    const shards = typeof dealt === "number" ? dealt : dealt(change);
    return Array.from({ length: shards }, (_, at) => ({
      name: shards === 1 ? lane : `${lane} ${at + 1}/${shards}`,
      lane,
      shard: shards === 1 ? "" : `${at + 1}/${shards}`,
      early: setup.early ?? false,
      rust: setup.rust ?? false,
      terraform: setup.terraform ?? false,
      bake: setup.bake ?? false,
      vulkan: setup.vulkan ?? false,
    }));
  });
}
