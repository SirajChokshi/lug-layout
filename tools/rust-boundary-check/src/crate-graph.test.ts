import { describe, expect, it } from "vitest";
import {
  kernelViolations,
  treePackages,
  type KernelPolicy,
  type PackageFacts,
} from "./crate-graph.ts";

const POLICY: KernelPolicy = {
  kernel: ["brick-math", "brick-geom"],
  other: ["brick-tablegen", "brick-outcome"],
  allowed: ["libm", "brick-tablegen"],
  app: ["brick-outcome"],
  importer: ["brick-tablegen"],
  partNumbers: [],
};
const WORKSPACE: PackageFacts = { workspace: true, procMacro: false };
const REGISTRY: PackageFacts = { workspace: false, procMacro: false };
const PROC_MACRO: PackageFacts = { workspace: false, procMacro: true };

const MEMBERS = ["brick-math", "brick-geom", "brick-tablegen", "brick-outcome"];
const PACKAGES = new Map<string, PackageFacts>([
  ["brick-math", WORKSPACE],
  ["brick-geom", WORKSPACE],
  ["brick-tablegen", WORKSPACE],
  ["brick-outcome", WORKSPACE],
  ["libm", REGISTRY],
  ["serde", REGISTRY],
  ["serde_derive", PROC_MACRO],
]);

function violationsWith(
  geomDependencies: ReadonlyArray<string>,
  policy = POLICY,
  members = MEMBERS,
  importerDependencies: ReadonlyArray<string> = [],
) {
  const trees = new Map<string, ReadonlyArray<string>>([
    ["brick-math", ["brick-math", "libm", "brick-tablegen"]],
    ["brick-geom", ["brick-geom", "brick-math", "libm", ...geomDependencies]],
  ]);
  const importerTrees = new Map([["brick-tablegen", ["brick-tablegen", ...importerDependencies]]]);
  return kernelViolations(policy, { members, packages: PACKAGES, trees, importerTrees });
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
  it("accepts kernel crates that depend only on kernel crates and the allowlist", () => {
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

  it("fails closed on a workspace crate the policy doesn't classify, so a new kernel crate can't go unchecked", () => {
    expect(violationsWith([], POLICY, [...MEMBERS, "brick-facts"])).toEqual([
      { kind: "unclassified", crate: "brick-facts" },
    ]);
  });

  it("refuses a crate classified twice, and a listed crate the workspace doesn't have", () => {
    const policy = {
      ...POLICY,
      kernel: [...POLICY.kernel, "brick-sold"],
      other: [...POLICY.other, "brick-geom", "brick-trak"],
    };
    expect(violationsWith([], policy)).toEqual([
      { kind: "classified-twice", crate: "brick-geom" },
      { kind: "missing", crate: "brick-sold", list: "kernel" },
      { kind: "missing", crate: "brick-trak", list: "other" },
    ]);
  });

  it("refuses an importer whose build without default features reaches an app crate", () => {
    expect(violationsWith([], POLICY, MEMBERS, ["brick-math", "brick-outcome"])).toEqual([
      { kind: "importer-app", crate: "brick-tablegen", dependency: "brick-outcome" },
    ]);
  });

  it("refuses exempting a kernel crate from the app-concept or part-number bans", () => {
    const policy = { ...POLICY, app: ["brick-outcome", "brick-geom"], partNumbers: ["brick-math"] };
    expect(violationsWith([], policy)).toEqual([
      { kind: "kernel-exempt", crate: "brick-geom", list: "app" },
      { kind: "kernel-exempt", crate: "brick-math", list: "partNumbers" },
    ]);
  });
});
