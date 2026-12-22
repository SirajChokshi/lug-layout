import { describe, expect, it } from "vitest";
import { parseBasePolicy } from "./policy.ts";

describe("parseBasePolicy", () => {
  it("reads a list the base doesn't have as absent, not empty, so additions to it aren't compared", () => {
    const older = JSON.stringify({ kernel: ["brick-math"], other: ["brick-compile"], allowed: [] });
    expect(parseBasePolicy(older)).toEqual({
      kernel: ["brick-math"],
      other: ["brick-compile"],
      app: null,
      importer: null,
      partNumbers: null,
    });
    const current = JSON.stringify({
      kernel: ["brick-math"],
      other: ["brick-compile", "brick-compile-cli"],
      app: ["brick-compile-cli"],
      importer: ["brick-compile"],
      partNumbers: [],
    });
    expect(parseBasePolicy(current)).toMatchObject({
      app: ["brick-compile-cli"],
      importer: ["brick-compile"],
      partNumbers: [],
    });
  });
});
