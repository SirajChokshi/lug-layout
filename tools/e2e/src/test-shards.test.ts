import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { testShardFrom, testsInShard, type TestSeconds } from "./test-shards.ts";

const TEST_SECONDS: TestSeconds = JSON.parse(
  readFileSync(new URL("../test-seconds.json", import.meta.url), "utf8"),
);
const TESTS = Object.keys(TEST_SECONDS).toSorted();
const UNMEASURED_TEST = "a-spec-added-after-the-timings.spec.ts › a test added after the timings";
const CI_SHARDS = 6;

function shards(tests: ReadonlyArray<string>, count: number): ReadonlyArray<ReadonlyArray<string>> {
  return Array.from({ length: count }, (_, at) =>
    testsInShard(tests, TEST_SECONDS, { index: at + 1, count }),
  );
}

function estimated(tests: ReadonlyArray<string>): number {
  return tests.reduce((sum, test) => sum + (TEST_SECONDS[test] ?? 0), 0);
}

describe("e2e test shards", () => {
  it.each([1, 2, 3, 4, 5, 6, 7])(
    "deal every test, an unmeasured one included, to exactly one of %i shards",
    (count) => {
      const tests = [...TESTS, UNMEASURED_TEST];
      const dealt = shards(tests, count).flat();

      expect({ dealt: dealt.toSorted(), twice: dealt.length - new Set(dealt).size }).toEqual({
        dealt: tests.toSorted(),
        twice: 0,
      });
    },
  );

  it("keeps each of CI's shards' measured seconds within the longest test of an even share", () => {
    const loads = shards(TESTS, CI_SHARDS).map(estimated);
    const longest = Math.max(...TESTS.map((test) => TEST_SECONDS[test] ?? 0));
    const evenShare = estimated(TESTS) / CI_SHARDS;

    expect(loads.filter((load) => load > evenShare + longest)).toEqual([]);
  });

  it("refuses a shard outside its count instead of running nothing", () => {
    expect(() => testShardFrom("4/3")).toThrow("E2E_SHARD is 4/3");
  });
});
