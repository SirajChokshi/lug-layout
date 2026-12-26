import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import measured from "../package-seconds.json" with { type: "json" };
import { REPO_ROOT } from "./git.ts";
import {
  CLIENT_PACKAGE,
  packageShards,
  packagesInShard,
  reachedPackages,
  workspacePackages,
} from "./packages.ts";

const WORKSPACE = workspacePackages();
const NAMES = WORKSPACE.map(({ name }) => name);

describe("the packages a change's tests are dealt from", () => {
  it("are read from every folder pnpm's workspace lists, and every measured package is one of them", () => {
    const listed = [
      ...readFileSync(join(REPO_ROOT, "pnpm-workspace.yaml"), "utf8").matchAll(
        /^ {2}- (.+)\/\*$/gm,
      ),
    ].map(([, parent]) => parent);
    const parents = new Set(
      WORKSPACE.map(({ directory }) => directory.slice(0, directory.lastIndexOf("/"))),
    );
    expect([...parents].toSorted()).toEqual(listed.toSorted());
    expect(Object.keys(measured).filter((name) => !NAMES.includes(name))).toEqual([]);
  });

  it("reach a changed package and what uses it, and every package for a root file", () => {
    const fromUi = reachedPackages(["packages/ui/src/minimap.tsx"], WORKSPACE);
    expect(fromUi.toSorted()).toEqual(["@brr/ui", "@brr/web"]);
    expect(reachedPackages(["packages/math/src/vec.ts"], WORKSPACE)).toContain(CLIENT_PACKAGE);
    expect(reachedPackages(["turbo.json"], WORKSPACE)).toHaveLength(NAMES.length);
    expect(reachedPackages(["docs/ci.md"], WORKSPACE)).toEqual([]);
  });

  it("get one job for a small change and more for one that reaches most packages", () => {
    expect(packageShards(["packages/ui/src/minimap.tsx"], WORKSPACE)).toBe(1);
    expect(packageShards(["docs/ci.md"], WORKSPACE)).toBe(1);
    expect(packageShards(["turbo.json"], WORKSPACE)).toBe(4);
  });

  it("land in exactly one job each, however many jobs there are", () => {
    for (const count of [1, 2, 3, 4, 7]) {
      const dealt = Array.from({ length: count }, (_, at) =>
        packagesInShard(NAMES, { index: at + 1, count }),
      );
      expect(dealt.flat().toSorted()).toEqual(NAMES.toSorted());
    }
  });
});
