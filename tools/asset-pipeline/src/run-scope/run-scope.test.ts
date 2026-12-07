import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { repositoryInputs } from "./repository.ts";
import { EVERY_JOB, RUST_INPUTS, WORKFLOW_FILE, runScope, type RunScope } from "./run-scope.ts";
import type { WorkspacePackage } from "./workspace.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const { workflowAfter: workflow, actions, packages, rootScripts } = repositoryInputs(repoRoot);
const NOTHING: RunScope = {
  verify: false,
  verifyCode: false,
  verifyRust: false,
  verifyPipeline: false,
  e2e: false,
  libraryConnectors: false,
  libraryBake: false,
};
const CODE_ONLY: RunScope = { ...NOTHING, verify: true, verifyCode: true };
const REPO_PATH_LITERAL = /"(?:\.\.\/)*((?:docs|tools|packages|apps|infra|\.cache)\/[^"\s]*)"/g;
const CACHE_DIRECTORY = ".cache";
const PINS_THAT_FILL_THE_CACHE = "tools/asset-pipeline/ldraw.lock.json";
const IMPORT_PACKAGE = "@brr/import";
const NEW_PACKAGE = { name: "@brr/geometry", directory: "packages/geometry", dependencies: [] };
const NEW_RUST_CHECKER = {
  name: "@brr/rust-format-check",
  directory: "tools/rust-format-check",
  dependencies: [],
};
const NEW_RUST_SCRIPT = "lint:rust-format";
const RUST_LINT_STEP = "        run: pnpm lint:rust\n";
const PROBE_ACTION = "verify-probe";
const PROBE_ACTION_FILE = `.github/actions/${PROBE_ACTION}/action.yml`;
const PROBE_ACTION_TEXT = "runs:\n  using: composite\n  steps: []\n";

function scopeOf(
  files: ReadonlyArray<string>,
  workflowBefore: string = workflow,
  workspace: ReadonlyArray<WorkspacePackage> = packages,
): RunScope {
  return runScope({
    files,
    workflowBefore,
    workflowAfter: workflow,
    actions,
    packages: workspace,
    rootScripts,
  });
}

function withJobEdited(job: string): string {
  const header = `\n  ${job}:\n`;
  const at = workflow.indexOf(header);
  if (at < 0) throw new Error(`ci.yml has no ${job} job`);
  return `${workflow.slice(0, at + header.length)}    timeout-minutes: 1\n${workflow.slice(at + header.length)}`;
}

function withJobRenamed(job: string, to: string): string {
  return workflow.replace(`\n  ${job}:\n`, `\n  ${to}:\n`);
}

function probeScope(guardOutput: string | null): RunScope {
  return probeStepScope(
    guardOutput === null
      ? `      - uses: ./.github/actions/${PROBE_ACTION}\n`
      : `      - if: \${{ needs.bundle.outputs.${guardOutput} != 'false' }}\n        uses: ./.github/actions/${PROBE_ACTION}\n`,
  );
}

function probeStepScope(step: string): RunScope {
  if (!workflow.includes(RUST_LINT_STEP))
    throw new Error("ci.yml's verify job has no lint:rust step");
  return runScope({
    files: [PROBE_ACTION_FILE],
    workflowBefore: workflow,
    workflowAfter: workflow.replace(RUST_LINT_STEP, `${RUST_LINT_STEP}${step}`),
    actions: new Map([...actions, [PROBE_ACTION, PROBE_ACTION_TEXT]]),
    packages,
    rootScripts,
  });
}

function rustSources(directory: string): ReadonlyArray<string> {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "target" ? [] : rustSources(path);
    return entry.name.endsWith(".rs") ? [path] : [];
  });
}

function repoPathsNamedByCrates(): ReadonlyArray<string> {
  const named = rustSources(join(repoRoot, "crates")).flatMap((source) =>
    [...readFileSync(source, "utf8").matchAll(REPO_PATH_LITERAL)].flatMap((match) =>
      match[1] ? [match[1]] : [],
    ),
  );
  return [...new Set(named)].toSorted();
}

function readByRustTests(path: string): boolean {
  const file = path.startsWith(`${CACHE_DIRECTORY}/`) ? PINS_THAT_FILL_THE_CACHE : path;
  return scopeOf([file]).verifyRust || RUST_INPUTS.some((input) => input.startsWith(`${file}/`));
}

function runtimeDependencyDirectories(name: string): ReadonlyArray<string> {
  const found = packages.find((workspacePackage) => workspacePackage.name === name);
  if (!found) return [];
  return [found.directory, ...found.dependencies.flatMap(runtimeDependencyDirectories)];
}

function withImportDependingOn(added: WorkspacePackage): ReadonlyArray<WorkspacePackage> {
  return [
    ...packages.map((workspacePackage) =>
      workspacePackage.name === IMPORT_PACKAGE
        ? { ...workspacePackage, dependencies: [...workspacePackage.dependencies, added.name] }
        : workspacePackage,
    ),
    added,
  ];
}

describe("run scope", () => {
  it("checks nothing for a change to docs alone", () => {
    expect(scopeOf(["docs/architecture.md", ".cursor/rules/no-comments.mdc", "AGENTS.md"])).toEqual(
      NOTHING,
    );
  });

  it("runs verify's code checks and the e2e shards, without Rust or the library jobs, for client code", () => {
    expect(scopeOf(["packages/client/src/edit/editor.ts"])).toEqual({ ...CODE_ONLY, e2e: true });
  });

  it("leaves the e2e shards out for a change to unit tests and benches alone", () => {
    expect(
      scopeOf([
        "packages/client/src/edit/editor.test.ts",
        "packages/client/bench/pointer-moves.bench.ts",
      ]),
    ).toEqual(CODE_ONLY);
  });

  it("scopes a moved file by the path it left as well as the one it reached", () => {
    expect(scopeOf(["packages/client/src/edit/road-snap.ts", "docs/road-snap-notes.ts"])).toEqual({
      ...CODE_ONLY,
      e2e: true,
    });
  });

  it("runs everything for a change to the compiler crate", () => {
    expect(scopeOf(["crates/brick-compile/src/lib.rs"])).toEqual(EVERY_JOB);
  });

  it.each(["Cargo.lock", "Cargo.toml", "rust-toolchain.toml"])(
    "runs every job for a change to %s alone, which the compilers, the bundle and the app all build from",
    (file) => {
      expect(scopeOf([file])).toEqual(EVERY_JOB);
    },
  );

  it.each(["tools/rust-comment-check/src/scan.ts", "tools/wasi-test-runner/src/cli.ts"])(
    "runs the Rust checks for %s, a checker a Rust step of verify runs",
    (file) => {
      expect(scopeOf([file])).toMatchObject({ verifyRust: true });
    },
  );

  it("counts as a Rust input the package a new Rust step of verify runs a script from", () => {
    const at = workflow.indexOf(RUST_LINT_STEP);
    if (at < 0) throw new Error("verify has no lint:rust step");
    const withNewStep = `${workflow.slice(0, at + RUST_LINT_STEP.length)}      - if: \${{ needs.bundle.outputs.verify-rust != 'false' }}\n        run: pnpm ${NEW_RUST_SCRIPT}\n${workflow.slice(at + RUST_LINT_STEP.length)}`;
    const scripts = {
      ...rootScripts,
      [NEW_RUST_SCRIPT]: "node tools/rust-format-check/src/cli.ts crates",
    };
    const scope = (workflowAfter: string) =>
      runScope({
        files: ["tools/rust-format-check/src/cli.ts"],
        workflowBefore: workflowAfter,
        workflowAfter,
        actions,
        packages: [...packages, NEW_RUST_CHECKER],
        rootScripts: scripts,
      }).verifyRust;

    expect({ withNewStep: scope(withNewStep), without: scope(workflow) }).toEqual({
      withNewStep: true,
      without: false,
    });
  });

  it("runs the Rust checks for a change to clippy's settings alone", () => {
    expect(scopeOf(["clippy.toml"])).toMatchObject({ verifyRust: true });
  });

  it("runs verify's pipeline checks and the e2e shards, without the library jobs, for a change to the shipped starters alone", () => {
    expect(
      scopeOf(["apps/web/starters/starters.json", "apps/web/starters/train-loop/manifest.json"]),
    ).toEqual({ ...CODE_ONLY, verifyPipeline: true, e2e: true });
  });

  it.each([
    "tools/asset-pipeline/src/cli.ts",
    "packages/import/src/index.ts",
    "packages/schema/src/world/world.ts",
    "packages/math/src/index.ts",
    "packages/catalog/src/index.ts",
    "packages/domain/src/index.ts",
  ])("runs the library jobs and verify's pipeline checks for %s", (file) => {
    expect(scopeOf([file])).toMatchObject({
      verifyPipeline: true,
      libraryConnectors: true,
      libraryBake: true,
    });
  });

  it("counts every package the asset pipeline and the import package depend on at run time as a library input, as their manifests declare", () => {
    const declared = [
      ...new Set([
        ...runtimeDependencyDirectories("@brr/asset-pipeline"),
        ...runtimeDependencyDirectories(IMPORT_PACKAGE),
      ]),
    ];
    const skipped = declared.filter(
      (directory) => !scopeOf([`${directory}/src/index.ts`]).libraryBake,
    );

    expect({ declared: declared.length > 2, skipped }).toEqual({ declared: true, skipped: [] });
  });

  it("follows a dependency the import package gains, and leaves out a package nothing in the pipeline depends on", () => {
    const changed = ["packages/geometry/src/index.ts"];

    expect({
      gained: scopeOf(changed, workflow, withImportDependingOn(NEW_PACKAGE)).libraryBake,
      unused: scopeOf(changed, workflow, [...packages, NEW_PACKAGE]).libraryBake,
      client: scopeOf(["packages/client/src/index.ts"]).libraryBake,
    }).toEqual({ gained: true, unused: false, client: false });
  });

  it.each([
    "turbo.json",
    "pnpm-workspace.yaml",
    "pnpm-lock.yaml",
    "package.json",
    ".gitignore",
    "packages/config/tsconfig.base.json",
    "scripts/new-tool.ts",
    "packages/README.md",
  ])("runs everything for %s, which no narrower rule covers", (file) => {
    expect(scopeOf([file])).toEqual(EVERY_JOB);
  });

  it("runs verify's code checks, and no other job, for a change to another workflow, since tests read .github", () => {
    expect(scopeOf([".github/workflows/cache-cleanup.yml"])).toEqual(CODE_ONLY);
  });

  it("runs only the job whose block of ci.yml changed, with verify's code checks", () => {
    expect({
      libraryBake: scopeOf([WORKFLOW_FILE], withJobEdited("library-bake")),
      e2e: scopeOf([WORKFLOW_FILE], withJobEdited("e2e")),
      heldOut: scopeOf([WORKFLOW_FILE], withJobEdited("held-out")),
      clientTests: scopeOf([WORKFLOW_FILE], withJobEdited("client-tests")),
    }).toEqual({
      libraryBake: { ...CODE_ONLY, libraryBake: true },
      e2e: { ...CODE_ONLY, e2e: true },
      heldOut: { ...CODE_ONLY, e2e: true },
      clientTests: CODE_ONLY,
    });
  });

  it("runs every job when ci.yml changes outside its jobs, in a job it doesn't scope, or in a job's name", () => {
    expect({
      top: scopeOf([WORKFLOW_FILE], workflow.replace("name: CI", "name: Checks")),
      bundle: scopeOf([WORKFLOW_FILE], withJobEdited("bundle")),
      check: scopeOf([WORKFLOW_FILE], withJobEdited("check")),
      renamed: scopeOf([WORKFLOW_FILE], withJobRenamed("e2e", "scenarios")),
      unknownBefore: runScope({
        files: [WORKFLOW_FILE],
        workflowBefore: null,
        workflowAfter: workflow,
        actions,
        packages,
        rootScripts,
      }),
    }).toEqual({
      top: EVERY_JOB,
      bundle: EVERY_JOB,
      check: EVERY_JOB,
      renamed: EVERY_JOB,
      unknownBefore: EVERY_JOB,
    });
  });

  it("runs the jobs that use a changed composite action, through the actions that use it", () => {
    expect({
      records: scopeOf([".github/actions/library-connector-records/action.yml"]),
      ldrawInputs: scopeOf([".github/actions/ldraw-inputs/action.yml"]),
    }).toEqual({ records: { ...CODE_ONLY, e2e: true }, ldrawInputs: EVERY_JOB });
  });

  it("sets only the verify flags a guarded verify step names for a local action it alone uses, and every verify flag for an unguarded use", () => {
    expect({
      rust: probeScope("verify-rust"),
      pipeline: probeScope("verify-pipeline"),
      unguarded: probeScope(null),
    }).toEqual({
      rust: { ...CODE_ONLY, verifyRust: true },
      pipeline: { ...CODE_ONLY, verifyPipeline: true },
      unguarded: { ...CODE_ONLY, verifyRust: true, verifyPipeline: true },
    });
  });

  it("reads a verify step's guard across the lines it continues onto", () => {
    expect(
      probeStepScope(
        [
          "      - if: ${{ needs.bundle.outputs.verify-code != 'false' &&",
          "          needs.bundle.outputs.verify-rust != 'false' }}",
          `        uses: ./.github/actions/${PROBE_ACTION}`,
          "",
        ].join("\n"),
      ),
    ).toEqual({ ...CODE_ONLY, verifyRust: true });
  });

  it("counts as a Rust input every repository path a crate's sources name", () => {
    const named = repoPathsNamedByCrates();

    expect({
      namesSome: named.length > 0,
      notInputs: named.filter((path) => !readByRustTests(path)),
    }).toEqual({ namesSome: true, notInputs: [] });
  });
});
