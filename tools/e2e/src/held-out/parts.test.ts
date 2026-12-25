import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { harnessFilesOf, harnessFilesOnDisk, HELD_OUT_PARTS, partProblems } from "./parts.ts";

const PACKAGE_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const WORKFLOW = fileURLToPath(new URL("../../../../.github/workflows/ci.yml", import.meta.url));
const ON_DISK = harnessFilesOnDisk(PACKAGE_ROOT);

function workflowParts(): ReadonlyArray<string> {
  const workflow = readFileSync(WORKFLOW, "utf8");
  const start = workflow.indexOf("\n  held-out:\n");
  if (start < 0) throw new Error("ci.yml has no held-out job");
  const rest = workflow.slice(start + 1);
  const next = /\n {2}[\w-]+:\n/u.exec(rest);
  const job = next ? rest.slice(0, next.index) : rest;
  const matrix = /\n {8}part: \[([^\]\n]*)\]\n/u.exec(job);
  if (!matrix) throw new Error("ci.yml's held-out job has no part matrix");
  return (matrix[1] ?? "").split(",").map((part) => part.trim());
}

describe("the held-out run's parts", () => {
  it("together run every harness file on disk exactly once", () => {
    expect(ON_DISK.length).toBeGreaterThan(0);
    expect(partProblems(HELD_OUT_PARTS, ON_DISK)).toEqual([]);
    const dealt = Object.keys(HELD_OUT_PARTS).flatMap((part) =>
      harnessFilesOf(part, HELD_OUT_PARTS, ON_DISK),
    );
    expect(dealt.toSorted()).toEqual([...ON_DISK]);
  });

  it("run every harness file when no part is named", () => {
    expect(harnessFilesOf(undefined, HELD_OUT_PARTS, ON_DISK)).toEqual(ON_DISK);
    expect(harnessFilesOf("", HELD_OUT_PARTS, ON_DISK)).toEqual(ON_DISK);
  });

  it("are the parts ci.yml's held-out job runs", () => {
    expect(workflowParts().toSorted()).toEqual(Object.keys(HELD_OUT_PARTS).toSorted());
  });

  it("refuse a part the run doesn't have", () => {
    expect(() => harnessFilesOf("train", HELD_OUT_PARTS, ON_DISK)).toThrow(
      "HELD_OUT_PART train is not a part of the held-out run",
    );
    expect(() => harnessFilesOf("toString", HELD_OUT_PARTS, ON_DISK)).toThrow(
      "HELD_OUT_PART toString is not a part of the held-out run",
    );
  });

  it("refuse to run any part while a harness file belongs to none", () => {
    const withNew = [...ON_DISK, "src/held-out/new.harness.ts"];
    expect(partProblems(HELD_OUT_PARTS, withNew)).toEqual([
      "src/held-out/new.harness.ts belongs to no part",
    ]);
    for (const part of [...Object.keys(HELD_OUT_PARTS), undefined]) {
      expect(() => harnessFilesOf(part, HELD_OUT_PARTS, withNew)).toThrow(
        "src/held-out/new.harness.ts belongs to no part",
      );
    }
  });

  it("refuse a file in two parts, a part with no file, a listed file that is gone and no parts at all", () => {
    expect(partProblems({ a: ["x.harness.ts"], b: ["x.harness.ts"] }, ["x.harness.ts"])).toEqual([
      "x.harness.ts is listed in a and b",
    ]);
    expect(partProblems({ a: ["x.harness.ts", "x.harness.ts"] }, ["x.harness.ts"])).toEqual([
      "x.harness.ts is listed in a and a",
    ]);
    expect(partProblems({ a: ["x.harness.ts"], b: [] }, ["x.harness.ts"])).toEqual([
      "part b runs no harness file",
    ]);
    expect(partProblems({ a: ["x.harness.ts", "y.harness.ts"] }, ["x.harness.ts"])).toEqual([
      "y.harness.ts is in a part but not on disk",
    ]);
    expect(partProblems({}, [])).toEqual(["the held-out run has no parts"]);
  });
});
