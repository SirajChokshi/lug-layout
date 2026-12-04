import { describe, expect, it } from "vitest";
import { compileAcrossWorkers, workerCount, type PartCompileJob } from "./compiler-parity-shard.ts";

const JOB: PartCompileJob = {
  lod: "standard",
  wasm: "brick-compile.wasm",
  ldraw: "ldraw",
  thirdParty: "third-party-track.json",
  thirdPartyRoot: "third-party",
  request: {
    studPrimitives: [],
    unofficialAllowlist: [],
    connectors: {
      primitives: null,
      sectionVocabulary: { sizes: [], lengths: [] },
      cavityProbe: "",
      infer: [],
      shadowPatchManifest: null,
    },
    model: "",
    inlineChecks: [],
  },
};

describe("compiler-parity's compile workers", () => {
  it.each([0, -1, Number.NaN])(
    "refuses to compile queued parts across %s workers rather than report 0 of 0 identical",
    async (workers) => {
      await expect(compileAcrossWorkers(["3001.dat", "3003.dat"], JOB, workers)).rejects.toThrow(
        `compiling across ${workers} workers compares nothing; it takes at least 1`,
      );
    },
  );

  it("takes --workers only as a whole number of at least 1", () => {
    expect(workerCount("1")).toBe(1);
    expect(workerCount("16")).toBe(16);
    for (const argument of ["0", "abc", "", "-2", "1.5", "1e1", " 4"]) {
      expect(() => workerCount(argument)).toThrow(
        `--workers takes a whole number of at least 1, not "${argument}"`,
      );
    }
  });
});
