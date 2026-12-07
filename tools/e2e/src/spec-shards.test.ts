import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { specShardFrom, specsInShard, type SpecSeconds } from "./spec-shards.ts";

const SPEC_SECONDS: SpecSeconds = JSON.parse(
  readFileSync(new URL("../spec-seconds.json", import.meta.url), "utf8"),
);
const SPECS = readdirSync(fileURLToPath(new URL("../tests/", import.meta.url)))
  .filter((file) => file.endsWith(".spec.ts"))
  .toSorted();
const UNMEASURED_SPEC = "a-spec-added-after-the-timings.spec.ts";

function shards(specs: ReadonlyArray<string>, count: number): ReadonlyArray<ReadonlyArray<string>> {
  return Array.from({ length: count }, (_, at) =>
    specsInShard(specs, SPEC_SECONDS, { index: at + 1, count }),
  );
}

function estimated(specs: ReadonlyArray<string>): number {
  return specs.reduce((sum, spec) => sum + (SPEC_SECONDS[spec] ?? 0), 0);
}

describe("e2e spec shards", () => {
  it.each([1, 2, 3, 4, 5])(
    "deal every spec, an unmeasured one included, to exactly one of %i shards",
    (count) => {
      const specs = [...SPECS, UNMEASURED_SPEC];
      const dealt = shards(specs, count).flat();

      expect({ dealt: dealt.toSorted(), twice: dealt.length - new Set(dealt).size }).toEqual({
        dealt: specs.toSorted(),
        twice: 0,
      });
    },
  );

  it("keeps each of three shards' measured seconds within the longest spec of an even share", () => {
    const loads = shards(SPECS, 3).map(estimated);
    const longest = Math.max(...SPECS.map((spec) => SPEC_SECONDS[spec] ?? 0));
    const evenShare = estimated(SPECS) / 3;

    expect(loads.filter((load) => load > evenShare + longest)).toEqual([]);
  });

  it("refuses a shard outside its count instead of running nothing", () => {
    expect(() => specShardFrom("4/3")).toThrow("E2E_SHARD is 4/3");
  });
});
