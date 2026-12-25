import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "./git.ts";
import { parseScope, type Scope } from "./scope.ts";
import { e2eSpecs, leftToMain, stepsFor } from "./steps.ts";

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
const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8");

function verifyJobCommands(): ReadonlyArray<string> {
  const job = /\n {2}verify:\n([\s\S]*?)\n {2}\S/.exec(workflow)?.[1] ?? "";
  return [...job.matchAll(/^\s*(?:- )?run: (.+)$/gm)].flatMap((match) => match[1] ?? []);
}

function clientCommand(scope: Scope): string | undefined {
  return stepsFor({ base: "base", files: [], specs: [], scope }).find(
    ({ id }) => id === "client-tests",
  )?.command;
}

function proves(file: string): boolean {
  return stepsFor({ base: "base", files: [file], specs: [], scope: EVERYTHING }).some(
    ({ id }) => id === "prove",
  );
}

describe("the steps a change needs", () => {
  it("hold every command CI's verify job runs on main", () => {
    const base = "HEAD^1";
    const local = stepsFor({ base, files: ["infra/main.tf"], specs: [], scope: EVERYTHING }).map(
      (step) => step.command.replace("--filter=!@brr/client", "--filter='!@brr/client'"),
    );
    const covered = new Map([
      ["pnpm --filter @brr/asset-pipeline starter-inputs verify", "verify-ldraw runs it"],
      [
        "cargo build --release -p brick-compile-cli --bin library-connectors",
        "library-connectors:extractor builds it",
      ],
    ]);
    const commands = verifyJobCommands();
    expect(commands.length).toBeGreaterThan(20);
    expect(commands.filter((command) => !local.includes(command) && !covered.has(command))).toEqual(
      [],
    );
  });

  it("are none for a change no check reads", () => {
    const nothing = parseScope(
      "verify=false\nverify-code=false\nverify-rust=false\nverify-pipeline=false\ne2e=false\nlibrary-connectors=false\nlibrary-bake=false\n",
    );
    expect(stepsFor({ base: "base", files: ["README.md"], specs: [], scope: nothing })).toEqual([]);
    expect(leftToMain(nothing)).toEqual([]);
  });

  it("run the whole client suite when WASM or pipeline inputs change, which --changed can't follow", () => {
    expect(clientCommand(EVERYTHING)).not.toContain("--changed");
    expect(clientCommand({ ...EVERYTHING, rust: false, pipeline: false })).toContain(
      "--changed base",
    );
  });

  it("prove the engine when a crate with proofs, or how they run, changes", () => {
    expect(proves("crates/brick-layout/src/pose.rs")).toBe(true);
    expect(proves("tools/prove.sh")).toBe(true);
    expect(proves("crates/brick-layout-wasm/src/lib.rs")).toBe(false);
    expect(proves("apps/client/package.json")).toBe(false);
  });

  it("run browser specs that exist, the ones the change edits and the ones for the areas it touches", () => {
    const none = e2eSpecs([], SPECS);
    expect(none.filter((spec) => !SPECS.includes(spec))).toEqual([]);
    const specs = e2eSpecs(
      ["tools/e2e/tests/touch-canvas.spec.ts", "packages/ui/src/minimap.tsx"],
      SPECS,
    );
    expect(specs.filter((spec) => !none.includes(spec))).toEqual([
      "minimap-view.spec.ts",
      "touch-canvas.spec.ts",
    ]);
  });

  it("refuses a scope it can't read", () => {
    expect(() => parseScope("verify=maybe")).toThrow(/not true or false/);
  });
});
