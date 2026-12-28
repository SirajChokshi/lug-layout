import clientSeconds from "../../../packages/client/test-seconds.json" with { type: "json" };
import browserSeconds from "../../e2e/test-seconds.json" with { type: "json" };
import { selectedFileTests } from "./file-tests.ts";
import { packageShards, workspacePackages } from "./packages.ts";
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
  readonly kani?: boolean;
  readonly terraform?: boolean;
  readonly bake?: boolean;
  readonly vulkan?: boolean;
}

const CLIENT_SECONDS_A_SHARD = 300;
const MOST_CLIENT_SHARDS = 12;
const BROWSER_SECONDS_A_SHARD = 120;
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
  packages: {
    shards: (change) => {
      const shards = packageShards(change.files, workspacePackages());
      return code(change)
        ? shards
        : Math.max(1, Math.min(shards, selectedFileTests(change.files, "packages").length));
    },
  },
  client: { shards: clientShards },
  browser: { shards: browserShards, bake: true },
  webgpu: { bake: true, vulkan: true },
  "rust-lints": { early: true, rust: true },
  "rust-compiler": { early: true, rust: true },
  "rust-crates": { early: true, rust: true },
  "wire-corpus": { early: true, rust: true },
  prove: { early: true, rust: true, kani: true },
  pipeline: {},
} satisfies Readonly<Record<string, LaneSetup>>;

export type Lane = keyof typeof LANES;

export interface LaneJob {
  readonly early: boolean;
  readonly name: string;
  readonly lane: Lane;
  readonly shard: string;
  readonly rust: boolean;
  readonly kani: boolean;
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
const E2E_WORKERS = 3;
const WEBGPU_SPECS = [
  "plan-issue-outlines-webgpu.spec.ts",
  "transparent-order-webgpu.spec.ts",
  "webgpu-plan-ghosts.spec.ts",
];
const PROVEN =
  /^(?:crates\/brick-(?:math|connect|layout)\/.*|Cargo\.(?:lock|toml)|rust-toolchain\.toml|tools\/prove\.sh)$/;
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

const CLIENT_INPUT = /^packages\//;
const SAVED_LAYOUTS =
  /^packages\/(?:storage\/src|schema\/src\/(?:world|plan|owned-parts|decode)|client\/src\/[\w/-]*(?:world-session|sheet-document|persist|save|autosave|undo))/;
const SAVED_LAYOUT_SPECS = [
  "cleared-site-data.spec.ts",
  "club-worlds.spec.ts",
  "file-menu.spec.ts",
  "module-update.spec.ts",
  "plan-persist.spec.ts",
  "read-only-tab.spec.ts",
  "sheet-sets-persist.spec.ts",
  "unsaved-starter-discard.spec.ts",
  "world-files.spec.ts",
  "world-moved-parts.spec.ts",
  "world-switch-held.spec.ts",
];
const DEPLOY =
  /^(?:infra\/|apps\/web\/(?:package\.json|vite|vercel|public\/|index\.html)|\.github\/workflows\/(?:deploy|main-bundle)\.yml)/;
const DEPLOY_SPECS = [
  "cleared-site-data.spec.ts",
  "module-update.spec.ts",
  "startup-network.spec.ts",
];

const verify = ({ scope }: Change): boolean => scope.verify;
const code = ({ scope }: Change): boolean => scope.code;
const rust = ({ scope }: Change): boolean => scope.rust;
const proven = ({ files }: Change): boolean => files.some((file) => PROVEN.test(file));
const pipeline = ({ scope }: Change): boolean => scope.pipeline;
const any = ({ scope }: Change): boolean => scope.pipeline || scope.rust || scope.code;
const additionalFileTests = ({ files }: Change): boolean =>
  selectedFileTests(files, "packages").length > 0 || selectedFileTests(files, "client").length > 0;
const browser = ({ files, scope }: Change): boolean =>
  scope.e2e || files.some((file) => E2E_SUPPORT.test(file));

export function e2eSpecs(
  files: ReadonlyArray<string>,
  specs: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const edited = files.flatMap((file) => E2E_SPEC.exec(file)?.[1] ?? []);
  const saving = files.some((file) => SAVED_LAYOUTS.test(file)) ? SAVED_LAYOUT_SPECS : [];
  const deploy = files.some((file) => DEPLOY.test(file)) ? DEPLOY_SPECS : [];
  return [...new Set([...SMOKE_SPECS, ...edited, ...saving, ...deploy])]
    .filter((spec) => specs.includes(spec))
    .toSorted();
}

function webgpuSpecs({ files, specs }: Change): ReadonlyArray<string> {
  return e2eSpecs(files, specs).filter((spec) => WEBGPU_SPECS.includes(spec));
}

function webglSpecs({ files, specs }: Change): ReadonlyArray<string> {
  return e2eSpecs(files, specs).filter((spec) => !WEBGPU_SPECS.includes(spec));
}

function runsClientTests({ files, scope }: Change): boolean {
  return scope.code && files.some((file) => CLIENT_INPUT.test(file));
}

function clientTests({ base, files }: Change): string {
  const suite = "pnpm --filter @brr/client exec vitest run --passWithNoTests";
  return files.some((file) => SAVED_LAYOUTS.test(file)) ? suite : `${suite} --changed ${base}`;
}

function clientFileTests(change: Change): string {
  const command = `node tools/verify/src/file-tests.ts client ${change.base}`;
  return runsClientTests(change) ? `${command} --skip-changed-client-tests` : command;
}

function clientShards(change: Change): number {
  if (runsClientTests(change)) return MOST_CLIENT_SHARDS;
  const measured: Readonly<Record<string, number>> = clientSeconds;
  const seconds = selectedFileTests(change.files, "client")
    .flatMap(({ directory, tests }) =>
      tests.map((test) => measured[test.slice(directory.length + 1)] ?? 1),
    )
    .reduce((total, spent) => total + spent, 0);
  return Math.min(MOST_CLIENT_SHARDS, Math.max(1, Math.ceil(seconds / CLIENT_SECONDS_A_SHARD)));
}

const PLAN: ReadonlyArray<PlannedStep> = [
  {
    id: "restore-ldraw",
    lane: null,
    command: "pnpm --filter @brr/asset-pipeline restore-ldraw",
    when: (change) => any(change) || additionalFileTests(change),
  },
  {
    id: "generated-inputs",
    lane: null,
    command:
      "pnpm turbo run build shadow-library:check library-connectors:records library-connectors:extractor --filter=@brr/asset-pipeline",
    when: (change) => code(change) || additionalFileTests(change),
  },
  { id: "lint", lane: "lint", command: "pnpm turbo run '//#lint'", when: verify, beside: true },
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
    command: "pnpm turbo run '//#lint:boundaries'",
    when: verify,
    beside: true,
  },
  {
    id: "strip-only",
    lane: "lint",
    command: "pnpm turbo run '//#check:strip-only'",
    when: verify,
    beside: true,
  },
  {
    id: "format",
    lane: "lint",
    command: "pnpm turbo run '//#format:check'",
    when: verify,
    beside: true,
  },
  {
    id: "wire-protocol",
    lane: "lint",
    command: ({ base }) => `pnpm wire-protocol:check --base ${base}`,
    when: verify,
    beside: true,
  },
  {
    id: "ci-file-tests",
    lane: "lint",
    command: ({ base }) => `node tools/verify/src/file-tests.ts ci ${base}`,
    when: ({ files }) => selectedFileTests(files, "ci").length > 0,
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
  { id: "prove", lane: "prove", command: "pnpm prove", when: proven },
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
    id: "package-tests",
    lane: "packages",
    command: ({ base }) => `node tools/verify/src/package-tests.ts ${base}`,
    when: code,
  },
  {
    id: "file-tests",
    lane: "packages",
    command: ({ base, scope }) =>
      `node tools/verify/src/file-tests.ts packages ${base}${scope.code ? " --skip-tested-packages" : ""}`,
    when: ({ files }) => selectedFileTests(files, "packages").length > 0,
  },
  {
    id: "client-file-tests",
    lane: "client",
    command: clientFileTests,
    when: (change) =>
      selectedFileTests(change.files, "client").length > 0 &&
      !(runsClientTests(change) && change.files.some((file) => SAVED_LAYOUTS.test(file))),
  },
  {
    id: "client-tests",
    lane: "client",
    command: clientTests,
    when: runsClientTests,
    readBy: "verifyCode",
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
  { name: "client tests the changed files don't reach", when: (scope) => scope.code },
  { name: "tests of packages the change doesn't reach", when: (scope) => scope.code },
  { name: "the other browser tests", when: (scope) => scope.e2e },
  { name: "the held-out models and bundle models", when: (scope) => scope.e2e || scope.code },
  { name: "the plan path's allocation gate", when: (scope) => scope.code },
  { name: "the Rust tests again in WASM", when: (scope) => scope.rust },
  { name: "part face, pin and glyph parity", when: (scope) => scope.rust || scope.pipeline },
  { name: "the whole-library connector survey", when: (scope) => scope.libraryConnectors },
  { name: "the library bake and its parity sweeps", when: (scope) => scope.libraryBake },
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
      kani: setup.kani ?? false,
      terraform: setup.terraform ?? false,
      bake: setup.bake ?? false,
      vulkan: setup.vulkan ?? false,
    }));
  });
}
