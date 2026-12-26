import { expect, it } from "vitest";
import { partsOfUnits, testUnits, unitsInShard, type TestWeights } from "./test-units.ts";

function loads(
  names: ReadonlyArray<string>,
  seconds: Readonly<Record<string, number>>,
  count: number,
): number[] {
  const parts = partsOfUnits(names, seconds, count);
  return Array.from({ length: count }, (_, part) =>
    names.reduce((load, name, unit) => load + (parts[unit] === part ? (seconds[name] ?? 0) : 0), 0),
  );
}

it("deals a file's top-level tests longest first to the lightest part, so parts of very different tests take the same seconds", () => {
  const seconds = { a: 9, b: 5, c: 4, d: 3, e: 3, f: 2, g: 1 };

  expect({
    parts: partsOfUnits(Object.keys(seconds), seconds, 3),
    loads: loads(Object.keys(seconds), seconds, 3),
  }).toEqual({ parts: [0, 1, 2, 2, 1, 2, 1], loads: [9, 9, 9] });
});

it("deals the same tests to the same parts whatever order the file lists them in", () => {
  const seconds = { a: 3, b: 3, c: 2, d: 2, e: 1 };
  const listed = ["a", "b", "c", "d", "e"];
  const moved = ["e", "d", "c", "b", "a"];
  const partOf = (names: ReadonlyArray<string>) => {
    const parts = partsOfUnits(names, seconds, 2);
    return Object.fromEntries(names.map((name, unit) => [name, parts[unit]]));
  };

  expect(partOf(moved)).toEqual(partOf(listed));
});

it("weighs a test with no measured seconds as the mean of the measured ones, and every test alike when none is measured", () => {
  expect({
    someMeasured: partsOfUnits(["slow", "new", "quick"], { slow: 5, quick: 1 }, 2),
    noneMeasured: partsOfUnits(["a", "b", "c", "d"], {}, 2),
    namedLikeAnObjectMember: partsOfUnits(["constructor", "toString"], {}, 2),
  }).toEqual({
    someMeasured: [0, 1, 1],
    noneMeasured: [0, 1, 0, 1],
    namedLikeAnObjectMember: [0, 1],
  });
});

it("deals a split file's parts to the shards by what each part's own tests take, not as equal shares of the file", () => {
  const weights: TestWeights = {
    parts: { "slow.test.ts": 2 },
    seconds: { "slow.test.ts": 12, "a.test.ts": 3, "b.test.ts": 3, "c.test.ts": 3 },
    unitSeconds: { "slow.test.ts": { "lays a loop": 9, opens: 1, closes: 1, saves: 1 } },
  };
  const units = testUnits(["a.test.ts", "b.test.ts", "c.test.ts", "slow.test.ts"], weights.parts);
  const shard = (index: number) =>
    unitsInShard(units, weights, { index, count: 2 }).map(({ file, part }) =>
      `${file} ${part?.index ?? ""}`.trim(),
    );

  expect([shard(1), shard(2)]).toEqual([
    ["slow.test.ts 1", "slow.test.ts 2"],
    ["a.test.ts", "b.test.ts", "c.test.ts"],
  ]);
});
