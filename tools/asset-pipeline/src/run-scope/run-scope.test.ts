import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ACTIONS_DIRECTORY,
  EVERY_JOB,
  RUST_INPUTS,
  WORKFLOW_FILE,
  runScope,
  type RunScope,
} from "./run-scope.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const workflow = readFileSync(join(repoRoot, WORKFLOW_FILE), "utf8");
const actions: ReadonlyMap<string, string> = new Map(
  readdirSync(join(repoRoot, ACTIONS_DIRECTORY), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => [
      entry.name,
      readFileSync(join(repoRoot, ACTIONS_DIRECTORY, entry.name, "action.yml"), "utf8"),
    ]),
);
const NOTHING: RunScope = {
  verify: false,
  verifyCode: false,
  verifyRust: false,
  verifyPipeline: false,
  e2e: false,
  libraryConnectors: false,
  libraryBake: false,
};
const REPO_PATH_LITERAL = /"(?:\.\.\/)*((?:docs|tools|packages|apps|infra|\.cache)\/[^"\s]*)"/g;
const CACHE_DIRECTORY = ".cache";
const PINS_THAT_FILL_THE_CACHE = "tools/asset-pipeline/ldraw.lock.json";

function scopeOf(files: ReadonlyArray<string>, workflowBefore: string = workflow): RunScope {
  return runScope({ files, workflowBefore, workflowAfter: workflow, actions });
}

function withJobEdited(job: string): string {
  const header = `\n  ${job}:\n`;
  const at = workflow.indexOf(header);
  if (at < 0) throw new Error(`ci.yml has no ${job} job`);
  return `${workflow.slice(0, at + header.length)}    timeout-minutes: 1\n${workflow.slice(at + header.length)}`;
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

describe("run scope", () => {
  it("checks nothing for a change to docs alone", () => {
    expect(scopeOf(["docs/architecture.md", ".cursor/rules/no-comments.mdc", "AGENTS.md"])).toEqual(
      NOTHING,
    );
  });

  it("runs verify's code checks and the e2e shards, without Rust or the library jobs, for client code", () => {
    expect(scopeOf(["packages/client/src/edit/editor.ts"])).toEqual({
      ...NOTHING,
      verify: true,
      verifyCode: true,
      e2e: true,
    });
  });

  it("leaves the e2e shards out for a change to unit tests and benches alone", () => {
    expect(
      scopeOf([
        "packages/client/src/edit/editor.test.ts",
        "packages/client/bench/pointer-moves.bench.ts",
      ]),
    ).toEqual({ ...NOTHING, verify: true, verifyCode: true });
  });

  it("runs everything for a change to the compiler crate", () => {
    expect(scopeOf(["crates/brick-compile/src/lib.rs"])).toEqual(EVERY_JOB);
  });

  it("runs the library jobs and verify's pipeline checks for a change to the import package, which the parity scripts read", () => {
    expect(scopeOf(["packages/import/src/index.ts"])).toEqual({
      ...EVERY_JOB,
      verifyRust: false,
    });
  });

  it("formats a change to another workflow, and runs none of ci.yml's other checks", () => {
    expect(scopeOf([".github/workflows/cache-cleanup.yml"])).toEqual({ ...NOTHING, verify: true });
  });

  it("runs only the job whose block of ci.yml changed, and formats the file", () => {
    expect(scopeOf([WORKFLOW_FILE], withJobEdited("library-bake"))).toEqual({
      ...NOTHING,
      verify: true,
      libraryBake: true,
    });
    expect(scopeOf([WORKFLOW_FILE], withJobEdited("e2e"))).toEqual({
      ...NOTHING,
      verify: true,
      e2e: true,
    });
  });

  it("runs every job when ci.yml changes outside its jobs, or in the bundle job they all read", () => {
    expect(scopeOf([WORKFLOW_FILE], workflow.replace("name: CI", "name: Checks"))).toEqual(
      EVERY_JOB,
    );
    expect(scopeOf([WORKFLOW_FILE], withJobEdited("bundle"))).toEqual(EVERY_JOB);
    expect(
      runScope({ files: [WORKFLOW_FILE], workflowBefore: null, workflowAfter: workflow, actions }),
    ).toEqual(EVERY_JOB);
  });

  it("runs the jobs that use a changed composite action, through the actions that use it", () => {
    expect(scopeOf([".github/actions/library-connector-records/action.yml"])).toEqual({
      ...NOTHING,
      verify: true,
      e2e: true,
    });
    expect(scopeOf([".github/actions/ldraw-inputs/action.yml"])).toEqual(EVERY_JOB);
  });

  it("counts as a Rust input every repository path a crate's sources name", () => {
    const named = repoPathsNamedByCrates();

    expect({
      namesSome: named.length > 0,
      notInputs: named.filter((path) => !readByRustTests(path)),
    }).toEqual({ namesSome: true, notInputs: [] });
  });
});
