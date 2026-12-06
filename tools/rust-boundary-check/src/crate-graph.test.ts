import { describe, expect, it } from "vitest";
import { kernelViolations, treePackages, type PackageFacts } from "./crate-graph.ts";

const POLICY = { kernel: ["brick-math", "brick-geom"], allowed: ["libm", "brick-tablegen"] };
const WORKSPACE: PackageFacts = { workspace: true, procMacro: false };
const REGISTRY: PackageFacts = { workspace: false, procMacro: false };
const PROC_MACRO: PackageFacts = { workspace: false, procMacro: true };

const PACKAGES = new Map<string, PackageFacts>([
  ["brick-math", WORKSPACE],
  ["brick-geom", WORKSPACE],
  ["brick-tablegen", WORKSPACE],
  ["brick-outcome", WORKSPACE],
  ["libm", REGISTRY],
  ["serde", REGISTRY],
  ["serde_derive", PROC_MACRO],
]);

function violationsWith(geomDependencies: ReadonlyArray<string>, policy = POLICY) {
  const trees = new Map<string, ReadonlyArray<string>>([
    ["brick-math", ["brick-math", "libm", "brick-tablegen"]],
    ["brick-geom", ["brick-geom", "brick-math", "libm", ...geomDependencies]],
  ]);
  return kernelViolations(policy, PACKAGES, trees);
}

describe("treePackages", () => {
  it("reads each package once from cargo tree's flat output, path dependencies and repeats included", () => {
    const output = [
      "brick-geom v0.1.0 (/repo/crates/brick-geom)",
      "brick-math v0.1.0 (/repo/crates/brick-math)",
      "libm v0.2.16",
      "brick-tablegen v0.1.0 (/repo/crates/brick-tablegen)",
      "libm v0.2.16 (*)",
      "",
    ].join("\n");
    expect(treePackages(output)).toEqual(["brick-geom", "brick-math", "libm", "brick-tablegen"]);
  });
});

describe("kernelViolations", () => {
  it("accepts kernel crates that depend only on lower kernel crates and the allowlist", () => {
    expect(violationsWith([])).toEqual([]);
  });

  it("refuses an app crate, a crate off the allowlist and a proc-macro, naming each", () => {
    expect(violationsWith(["brick-outcome", "serde", "serde_derive"])).toEqual([
      { kind: "app-crate", crate: "brick-geom", dependency: "brick-outcome" },
      { kind: "unlisted", crate: "brick-geom", dependency: "serde" },
      { kind: "proc-macro", crate: "brick-geom", dependency: "serde_derive" },
    ]);
  });

  it("refuses a proc-macro even when the allowlist names it", () => {
    const policy = { ...POLICY, allowed: [...POLICY.allowed, "serde_derive"] };
    expect(violationsWith(["serde_derive"], policy)).toEqual([
      { kind: "proc-macro", crate: "brick-geom", dependency: "serde_derive" },
    ]);
  });

  it("refuses a listed kernel crate the workspace doesn't have, so a typo can't skip the check", () => {
    const policy = { ...POLICY, kernel: [...POLICY.kernel, "brick-sold"] };
    expect(violationsWith([], policy)).toEqual([{ kind: "missing-kernel", crate: "brick-sold" }]);
  });
});
