import browserSeconds from "../../e2e/test-seconds.json" with { type: "json" };
import { packageShards, workspacePackages } from "./packages.ts";
import type { Scope } from "./scope.ts";

export interface Change {
  readonly base: string;
  readonly files: ReadonlyArray<string>;
  readonly scope: Scope;
  readonly specs: ReadonlyArray<string>;
  readonly whole: boolean;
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
  readonly catalog?: string;
  readonly heldOut?: boolean;
  readonly records?: boolean;
}

const CONNECTOR_CATALOG = "library-connector-inputs";
const BAKE_CATALOG = "library-bake-inputs";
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
  packages: { shards: ({ files }) => packageShards(files, workspacePackages()) },
  client: { shards: 12 },
  browser: { shards: browserShards, bake: true },
  webgpu: { bake: true, vulkan: true },
  "rust-lints": { early: true, rust: true },
  "rust-compiler": { early: true, rust: true },
  "rust-crates": { early: true, rust: true },
  "wire-corpus": { early: true, rust: true },
  prove: { early: true, rust: true, kani: true },
  pipeline: {},
  "all-packages": { rust: true },
  "all-client": { shards: 12, rust: true },
  "all-browser": { shards: 24, rust: true, bake: true, vulkan: true },
  "bake-drive": { rust: true, bake: true, vulkan: true },
  parity: { rust: true },
  models: { rust: true },
  "held-out-builds": { rust: true, bake: true, heldOut: true },
  "held-out-trains": { rust: true, bake: true, heldOut: true },
  "connector-records": { early: true, rust: true, catalog: CONNECTOR_CATALOG },
  "connector-end-faces": { early: true, rust: true, catalog: CONNECTOR_CATALOG },
  "connector-seats": { early: true, rust: true, catalog: CONNECTOR_CATALOG, records: true },
  "library-bake": { early: true, rust: true, catalog: BAKE_CATALOG },
  "compile-parity": { shards: 6, rust: true, bake: true, catalog: BAKE_CATALOG },
  "track-parity": { shards: 6, rust: true, bake: true, catalog: BAKE_CATALOG },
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
  readonly catalog: string;
  readonly heldOut: boolean;
  readonly records: boolean;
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
  readonly inGroup: ReadonlyArray<string>;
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
const browser = ({ files, scope }: Change): boolean =>
  scope.e2e || files.some((file) => E2E_SUPPORT.test(file));
const narrow =
  (when: (change: Change) => boolean) =>
  (change: Change): boolean =>
    !change.whole && when(change);
const whole =
  (when: (scope: Scope) => boolean) =>
  (change: Change): boolean =>
    change.whole && when(change.scope);
const ENGINE_MODULES = "pnpm --filter @brr/engine-wasm build";
const LDRAW_LIBRARY = "pnpm --filter @brr/asset-pipeline ldraw-library check";
const CONNECTOR_SURVEY = "pnpm --filter @brr/asset-pipeline library-connectors --check --only";
const HELD_OUT = "HELD_OUT_SEED= HELD_OUT_SWEEP= pnpm --filter @brr/e2e held-out";
const LANE_SHARD = '--shard "$LANE_SHARD"';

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

function clientTests({ base, files }: Change): string {
  const suite = "pnpm --filter @brr/client exec vitest run --passWithNoTests";
  return files.some((file) => SAVED_LAYOUTS.test(file)) ? suite : `${suite} --changed ${base}`;
}

const PLAN: ReadonlyArray<PlannedStep> = [
  {
    id: "restore-ldraw",
    lane: null,
    command: "pnpm --filter @brr/asset-pipeline restore-ldraw",
    when: any,
  },
  {
    id: "generated-inputs",
    lane: null,
    command:
      "pnpm turbo run build shadow-library:check library-connectors:records library-connectors:extractor --filter=@brr/asset-pipeline",
    when: code,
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
    when: (change) =>
      (change.whole && change.scope.verify) ||
      change.files.some((file) => file.startsWith("infra/") && !file.endsWith(".md")),
  },
  {
    id: "shadow-library",
    lane: "build",
    command: "pnpm turbo run shadow-library:check --filter=@brr/asset-pipeline",
    when: whole((scope) => scope.pipeline || scope.code),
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
  {
    id: "test-wasm",
    lane: "wire-corpus",
    command: "pnpm test:wasm",
    when: whole((scope) => scope.rust),
  },
  { id: "prove", lane: "prove", command: "pnpm prove", when: proven },
  {
    id: "part-faces-parity",
    lane: "parity",
    command: "pnpm --filter @brr/asset-pipeline part-faces-parity",
    when: whole((scope) => scope.pipeline || scope.rust || scope.code),
  },
  {
    id: "pins-parity",
    lane: "parity",
    command: "pnpm pins-parity",
    when: whole((scope) => scope.pipeline || scope.rust),
  },
  {
    id: "verify-ldraw",
    lane: "pipeline",
    command: "pnpm --filter @brr/asset-pipeline verify-ldraw",
    when: pipeline,
    readBy: "verifyPipeline",
  },
  {
    id: "starter-inputs",
    lane: "pipeline",
    command: "pnpm --filter @brr/asset-pipeline starter-inputs verify",
    when: whole((scope) => scope.pipeline),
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
    when: narrow(code),
  },
  {
    id: "connector-extractor",
    lane: "all-packages",
    command: "cargo build --release -p brick-compile-cli --bin library-connectors",
    when: whole((scope) => scope.code),
  },
  {
    id: "every-package-test",
    lane: "all-packages",
    command: "pnpm turbo run test --concurrency=1 --filter=!@brr/client",
    when: whole((scope) => scope.code),
  },
  {
    id: "models-build",
    lane: "models",
    command: "pnpm turbo run build",
    when: whole((scope) => scope.code),
  },
  {
    id: "bundle-models",
    lane: "models",
    command: "pnpm --filter @brr/import test:bundle-models",
    when: whole((scope) => scope.code),
  },
  {
    id: "plan-sync-probe",
    lane: "models",
    command: "pnpm --filter @brr/client bench:plan-sync probe",
    when: whole((scope) => scope.code),
  },
  {
    id: "client-tests",
    lane: "client",
    command: clientTests,
    when: narrow(({ files, scope }) => scope.code && files.some((file) => CLIENT_INPUT.test(file))),
    readBy: "verifyCode",
  },
  {
    id: "every-client-test",
    lane: "all-client",
    command: "pnpm turbo run test --filter=@brr/client",
    when: whole((scope) => scope.code),
  },
  {
    id: "web-build",
    lane: "browser",
    command: "pnpm turbo run build --filter=@brr/web",
    when: narrow(browser),
  },
  {
    id: "e2e",
    lane: "browser",
    command: (change) =>
      `pnpm --filter @brr/e2e e2e --workers=${E2E_WORKERS} ${webglSpecs(change).join(" ")}`,
    when: narrow(browser),
    readBy: "e2e",
  },
  {
    id: "e2e-webgpu",
    lane: "webgpu",
    command: (change) =>
      `pnpm turbo run build --filter=@brr/web && pnpm --filter @brr/e2e e2e ${webgpuSpecs(change).join(" ")}`,
    when: narrow((change) => browser(change) && webgpuSpecs(change).length > 0),
    readBy: "e2e",
  },
  {
    id: "browser-shadow-library",
    lane: "all-browser",
    command: "pnpm --filter @brr/asset-pipeline shadow-library --check",
    when: whole((scope) => scope.e2e),
  },
  {
    id: "every-browser-test",
    lane: "all-browser",
    command: "pnpm turbo run e2e",
    when: whole((scope) => scope.e2e),
  },
  {
    id: "library-bake-drive",
    lane: "bake-drive",
    command: "pnpm turbo run e2e:library-bake",
    when: whole((scope) => scope.e2e),
  },
  {
    id: "held-out-builds",
    lane: "held-out-builds",
    command: `${ENGINE_MODULES} && HELD_OUT_PART=builds ${HELD_OUT}`,
    when: whole((scope) => scope.e2e),
  },
  {
    id: "held-out-trains",
    lane: "held-out-trains",
    command: `${ENGINE_MODULES} && HELD_OUT_PART=trains ${HELD_OUT}`,
    when: whole((scope) => scope.e2e),
  },
  {
    id: "shadow-patches",
    lane: "connector-records",
    command: "pnpm --filter @brr/asset-pipeline ldraw-library shadow-patches --check",
    when: whole((scope) => scope.libraryConnectors),
  },
  {
    id: "connector-records",
    lane: "connector-records",
    command: `${CONNECTOR_SURVEY} records`,
    when: whole((scope) => scope.libraryConnectors),
  },
  {
    id: "connector-end-faces",
    lane: "connector-end-faces",
    command: `${CONNECTOR_SURVEY} end-faces,moves`,
    when: whole((scope) => scope.libraryConnectors),
  },
  {
    id: "connector-seats",
    lane: "connector-seats",
    command: `${CONNECTOR_SURVEY} seats`,
    when: whole((scope) => scope.libraryConnectors),
  },
  {
    id: "glyph-parity",
    lane: "connector-seats",
    command: "pnpm glyph-parity",
    when: whole((scope) => scope.libraryConnectors),
  },
  {
    id: "library-bake-check",
    lane: "library-bake",
    command: "pnpm --filter @brr/asset-pipeline library-bake --check",
    when: whole((scope) => scope.libraryBake),
  },
  {
    id: "wheelset-rides-parity",
    lane: "library-bake",
    command: `${ENGINE_MODULES} && cargo build --release -p brick-compile-cli --bin wheelset-rides && pnpm --filter @brr/e2e wheelset-rides-parity`,
    when: whole((scope) => scope.libraryBake),
  },
  {
    id: "compile-parity",
    lane: "compile-parity",
    command: `${LDRAW_LIBRARY} && ${ENGINE_MODULES} && pnpm --filter @brr/e2e library-bake-parity ${LANE_SHARD}`,
    when: whole((scope) => scope.libraryBake),
  },
  {
    id: "track-geometry-parity",
    lane: "track-parity",
    command: `${LDRAW_LIBRARY} && pnpm --filter @brr/asset-pipeline third-party-track restore && ${ENGINE_MODULES} && cargo build --release -p brick-compile-cli --bin track-geometry && pnpm --filter @brr/e2e track-geometry-parity ${LANE_SHARD}`,
    when: whole((scope) => scope.libraryBake),
  },
];

const MAIN_ONLY: ReadonlyArray<MainOnlyCheck> = [
  {
    name: "client tests the changed files don't reach",
    when: (scope) => scope.code,
    inGroup: ["every-client-test"],
  },
  {
    name: "tests of packages the change doesn't reach",
    when: (scope) => scope.code,
    inGroup: ["connector-extractor", "every-package-test"],
  },
  {
    name: "the other browser tests and the drive against the whole library bake",
    when: (scope) => scope.e2e,
    inGroup: ["browser-shadow-library", "every-browser-test", "library-bake-drive"],
  },
  {
    name: "the held-out models",
    when: (scope) => scope.e2e,
    inGroup: ["held-out-builds", "held-out-trains"],
  },
  { name: "every bundle model's import", when: (scope) => scope.code, inGroup: ["bundle-models"] },
  {
    name: "the plan path's allocation gate",
    when: (scope) => scope.code,
    inGroup: ["plan-sync-probe"],
  },
  { name: "the Rust tests again in WASM", when: (scope) => scope.rust, inGroup: ["test-wasm"] },
  {
    name: "part face parity",
    when: (scope) => scope.rust || scope.pipeline || scope.code,
    inGroup: ["part-faces-parity"],
  },
  { name: "pin parity", when: (scope) => scope.rust || scope.pipeline, inGroup: ["pins-parity"] },
  {
    name: "the infrastructure check of a change outside infra",
    when: (scope) => scope.verify,
    inGroup: ["infra"],
  },
  {
    name: "the whole-library connector survey, the shadow patches and glyph parity",
    when: (scope) => scope.libraryConnectors,
    inGroup: [
      "shadow-patches",
      "connector-records",
      "connector-end-faces",
      "connector-seats",
      "glyph-parity",
    ],
  },
  {
    name: "the library bake and its parity sweeps",
    when: (scope) => scope.libraryBake,
    inGroup: [
      "library-bake-check",
      "wheelset-rides-parity",
      "compile-parity",
      "track-geometry-parity",
    ],
  },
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

export function leftBy(
  checks: ReadonlyArray<MainOnlyCheck>,
  scope: Scope,
  planned: ReadonlySet<string>,
): ReadonlyArray<string> {
  return checks
    .filter(({ when }) => when(scope))
    .filter(({ inGroup }) => inGroup.length === 0 || !inGroup.every((id) => planned.has(id)))
    .map(({ name }) => name);
}

export function leftToMain(scope: Scope, groupRun = false): ReadonlyArray<string> {
  const run: Change = { base: "", files: [], specs: [], scope, whole: groupRun };
  const dealt = new Set(laneJobs(run).map(({ lane }) => lane));
  const planned = stepsFor(run)
    .filter(({ lane }) => groupRun && lane !== null && dealt.has(lane))
    .map(({ id }) => id);
  return leftBy(MAIN_ONLY, scope, new Set(planned));
}

const SCOPE_FLAGS = [
  "verify",
  "code",
  "rust",
  "pipeline",
  "e2e",
  "libraryConnectors",
  "libraryBake",
] as const satisfies ReadonlyArray<keyof Scope>;

export function everyScope(): ReadonlyArray<Scope> {
  return Array.from({ length: 2 ** SCOPE_FLAGS.length }, (_, bits) => {
    const on = (flag: (typeof SCOPE_FLAGS)[number]): boolean =>
      ((bits >> SCOPE_FLAGS.indexOf(flag)) & 1) === 1;
    return {
      verify: on("verify"),
      code: on("code"),
      rust: on("rust"),
      pipeline: on("pipeline"),
      e2e: on("e2e"),
      libraryConnectors: on("libraryConnectors"),
      libraryBake: on("libraryBake"),
    };
  });
}

export function leftByAGroupRun(): ReadonlyArray<string> {
  return [...new Set(everyScope().flatMap((scope) => leftToMain(scope, true)))];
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
      catalog: setup.catalog ?? "",
      heldOut: setup.heldOut ?? false,
      records: setup.records ?? false,
    }));
  });
}
