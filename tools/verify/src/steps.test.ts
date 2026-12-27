import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "./git.ts";
import { parseScope, type Scope } from "./scope.ts";
import { e2eSpecs, laneJobs, leftToMain, stepsFor } from "./steps.ts";

const EVERYTHING: Scope = {
  verify: true,
  code: true,
  rust: true,
  pipeline: true,
  e2e: true,
  libraryConnectors: true,
  libraryBake: true,
};
const SPECS = readdirSync(join(REPO_ROOT, "tools/e2e/tests")).filter((file) =>
  file.endsWith(".spec.ts"),
);

function clientCommand(file: string): string | undefined {
  return stepsFor({ base: "base", files: [file], specs: SPECS, scope: EVERYTHING }).find(
    ({ id }) => id === "client-tests",
  )?.command;
}

function proves(file: string): boolean {
  return stepsFor({ base: "base", files: [file], specs: [], scope: EVERYTHING }).some(
    ({ id }) => id === "prove",
  );
}

describe("the steps a change needs", () => {
  it("are none for a change no check reads", () => {
    const nothing = parseScope(
      "verify=false\nverify-code=false\nverify-rust=false\nverify-pipeline=false\ne2e=false\nlibrary-connectors=false\nlibrary-bake=false\n",
    );
    expect(stepsFor({ base: "base", files: [], specs: [], scope: nothing })).toEqual([]);
    expect(leftToMain(nothing)).toEqual([]);
  });

  it("run the tests that read CI workflows in the pull request's early lane, and the tests that read other files before landing", () => {
    const nothing = parseScope(
      "verify=false\nverify-code=false\nverify-rust=false\nverify-pipeline=false\ne2e=false\nlibrary-connectors=false\nlibrary-bake=false\n",
    );
    const workflow = {
      base: "base",
      files: [".github/workflows/ci.yml"],
      specs: [],
      scope: nothing,
    };
    expect(stepsFor(workflow).map(({ id, lane, command }) => ({ id, lane, command }))).toEqual([
      {
        id: "ci-file-tests",
        lane: "lint",
        command: "node tools/verify/src/file-tests.ts ci base",
      },
    ]);
    expect(laneJobs(workflow).map(({ lane, early }) => ({ lane, early }))).toEqual([
      { lane: "lint", early: true },
    ]);
    const document = { ...workflow, files: ["docs/ci.md"] };
    expect(stepsFor(document).map(({ id }) => id)).toContain("file-tests");
  });

  it("run only the client tests a change reaches, and all of them for code that saves layouts", () => {
    expect(clientCommand("packages/ui/src/minimap.tsx")).toContain("--changed base");
    expect(clientCommand("packages/storage/src/world-saves.ts")).not.toContain("--changed");
  });

  it("run the core browser specs, the ones a change edits and the saving ones for code that saves layouts, all of which exist", () => {
    const core = e2eSpecs([], SPECS);
    const added = (file: string) => e2eSpecs([file], SPECS).filter((spec) => !core.includes(spec));
    expect(core.length).toBeGreaterThan(0);
    expect(added("packages/ui/src/minimap.tsx")).toEqual([]);
    expect(added("tools/e2e/tests/touch-canvas.spec.ts")).toEqual(["touch-canvas.spec.ts"]);
    expect(added("packages/storage/src/world-saves.ts")).toHaveLength(11);
    expect(added("infra/cloudflare/main.tf")).toHaveLength(3);
  });

  it("deal every step but the setup to a job, and more browser jobs to a change that touches more", () => {
    const small = { base: "base", files: ["infra/main.tf"], specs: SPECS, scope: EVERYTHING };
    const large = { ...small, files: ["packages/storage/src/world-saves.ts"] };
    const lanes = new Set(laneJobs(small).map(({ lane }) => lane));
    const undealt = stepsFor(small).filter(({ lane }) => lane === null || !lanes.has(lane));
    const browsers = (change: typeof small) =>
      laneJobs(change)
        .filter(({ lane }) => lane === "browser")
        .map(({ shard }) => shard);
    expect(undealt.map(({ id }) => id)).toEqual(["restore-ldraw", "generated-inputs"]);
    expect(browsers(small).length).toBeLessThan(browsers(large).length);
  });

  it("prove the engine when a crate with proofs, or how they run, changes", () => {
    expect(proves("crates/brick-layout/src/pose.rs")).toBe(true);
    expect(proves("tools/prove.sh")).toBe(true);
    expect(proves("crates/brick-layout-wasm/src/lib.rs")).toBe(false);
    expect(proves("apps/client/package.json")).toBe(false);
  });

  it("refuses a scope it can't read", () => {
    expect(() => parseScope("verify=maybe")).toThrow(/not true or false/);
  });
});
