import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  comparesWholeLibrary,
  dealtTo,
  shardName,
  sweepShard,
  wholeLibraryShard,
  type SweepShard,
} from "./sweep-shard.ts";

const MOST_SHARDS = 12;
const ITEM_COUNTS = [1, 2, 5, 12, 13, 97, 357];

function items(count: number): ReadonlyArray<string> {
  return Array.from({ length: count }, (_, i) => `part-${String(i * 7919).padStart(8, "0")}`);
}

function shardsOf(count: number): ReadonlyArray<SweepShard> {
  return Array.from({ length: count }, (_, i) => ({ index: i + 1, count }));
}

function reversed<T>(list: ReadonlyArray<T>): ReadonlyArray<T> {
  return list.toReversed();
}

const same = (item: string): string => item;

function refusal(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const WORKFLOW = new URL("../../../.github/workflows/ci.yml", import.meta.url);
const SHARDED_SWEEPS = [
  { job: "compile-parity", script: "library-bake-parity" },
  { job: "track-geometry-parity", script: "track-geometry-parity" },
];

function workflowJob(name: string): string {
  const jobs = readFileSync(WORKFLOW, "utf8").split(/\n(?= {2}[a-z0-9-]+:\n)/u);
  const job = jobs.find((block) => block.startsWith(`  ${name}:\n`));
  if (job === undefined) throw new Error(`ci.yml has no ${name} job`);
  return job;
}

function captured(text: string, pattern: RegExp, what: string): string {
  const found = pattern.exec(text)?.[1];
  if (found === undefined) throw new Error(`no ${what}`);
  return found;
}

describe("a sweep's shard", () => {
  it("reads <index>/<count> counted from 1, and no option as the whole sweep", () => {
    expect(sweepShard("1/1")).toEqual({ index: 1, count: 1 });
    expect(sweepShard("3/6")).toEqual({ index: 3, count: 6 });
    expect(sweepShard("12/12")).toEqual({ index: 12, count: 12 });
    expect(sweepShard(undefined)).toBeNull();
    expect(shardName({ index: 3, count: 6 })).toBe("3/6");
  });

  it("throws on a malformed or out-of-range value", () => {
    const refused = [
      "",
      "3",
      "/6",
      "3/",
      "0/6",
      "7/6",
      "1/0",
      "-1/6",
      "1/-6",
      "1.5/6",
      "1/6.0",
      "a/b",
      "1/6/2",
      " 1/6",
      "1/6 ",
      "01/6",
      "1/06",
      "1e0/6",
      "${{ matrix.shard }}/6",
      "99999999999999999999/99999999999999999999",
    ];
    expect(
      refused.filter(
        (value) => refusal(() => sweepShard(value))?.startsWith("--shard takes") !== true,
      ),
    ).toEqual([]);
  });

  it("deals every item to exactly one shard, for every count that leaves no shard empty", () => {
    for (const total of ITEM_COUNTS) {
      const all = items(total);
      for (let count = 1; count <= Math.min(total, MOST_SHARDS); count++) {
        const shares = shardsOf(count).map((shard) => dealtTo(shard, all, same, "parts"));
        expect(shares.flat().toSorted()).toEqual(all.toSorted());
        expect(new Set(shares.flat()).size).toBe(total);
        const sizes = shares.map((share) => share.length);
        expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
      }
    }
  });

  it("deals by the items' sorted keys, whatever order they are listed in", () => {
    const all = items(97);
    for (const shard of shardsOf(6)) {
      expect(dealtTo(shard, reversed(all), same, "parts")).toEqual(
        dealtTo(shard, all, same, "parts"),
      );
    }
    expect(dealtTo({ index: 2, count: 3 }, ["d", "a", "c", "b", "e"], same, "parts")).toEqual([
      "b",
      "e",
    ]);
  });

  it("fails a shard that would hold no items instead of passing it empty", () => {
    expect(() => dealtTo({ index: 3, count: 3 }, items(2), same, "parts")).toThrow(
      "shard 3/3 holds none of the 2 parts",
    );
    expect(() => dealtTo({ index: 1, count: 1 }, [], same, "library parts")).toThrow(
      "shard 1/1 holds none of the 0 library parts",
    );
    expect(
      shardsOf(MOST_SHARDS).map((shard) => refusal(() => dealtTo(shard, items(5), same, "parts"))),
    ).toEqual([
      null,
      null,
      null,
      null,
      null,
      ...[6, 7, 8, 9, 10, 11, 12].map((index) => `shard ${index}/12 holds none of the 5 parts`),
    ]);
  });

  it("refuses items that share a key, which no shard could own alone", () => {
    expect(() => dealtTo({ index: 1, count: 2 }, ["a", "b", "a"], same, "parts")).toThrow(
      "a is listed twice among the parts",
    );
  });

  it("leaves the whole list, in its order, to a run without a shard", () => {
    const all = reversed(items(13));
    expect(dealtTo(null, all, same, "parts")).toBe(all);
    expect(dealtTo(null, [], same, "parts")).toEqual([]);
  });

  it("gives the whole-library comparisons to exactly one shard of every count, and to a run without a shard", () => {
    expect(comparesWholeLibrary(null)).toBe(true);
    for (let count = 1; count <= MOST_SHARDS; count++) {
      const owners = shardsOf(count).filter(comparesWholeLibrary);
      expect(owners).toEqual([wholeLibraryShard(count)]);
      expect(sweepShard(shardName(wholeLibraryShard(count)))).toEqual(wholeLibraryShard(count));
    }
  });

  it("runs every shard of each sweep on CI, and keeps main's pass under a key of that shard alone", () => {
    for (const { job, script } of SHARDED_SWEEPS) {
      const block = workflowJob(job);
      const listed = captured(block, /^ {8}shard: \[(.+)\]$/mu, `${job} shard matrix`)
        .split(", ")
        .map(Number);
      const asked = captured(
        block,
        new RegExp(`run: pnpm --filter @brr/e2e ${script} --shard (.+)$`, "mu"),
        `${job} sweep command`,
      );
      const [placeholder, count] = asked.split("/");
      const key = captured(block, /run: echo "key=(.+?)\$\(node /mu, `${job} pass key`);
      expect({
        job,
        placeholder,
        failFast: block.includes("      fail-fast: false\n"),
        shards: listed.map((index) => sweepShard(`${index}/${count}`)),
        keyNamesTheShard: key.includes(`-shard-\${{ matrix.shard }}-of-${count}-`),
        stepsOnTheShardKey: block.match(/key: \$\{\{ steps\.wasm-parity\.outputs\.key \}\}$/gmu)
          ?.length,
      }).toEqual({
        job,
        placeholder: "${{ matrix.shard }}",
        failFast: true,
        shards: shardsOf(Number(count)),
        keyNamesTheShard: true,
        stepsOnTheShardKey: 2,
      });
    }
  });
});
