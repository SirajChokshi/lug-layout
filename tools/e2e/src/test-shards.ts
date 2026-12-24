export interface TestShard {
  readonly index: number;
  readonly count: number;
}

export type TestSeconds = Readonly<Record<string, number>>;

const SHARD_VARIABLE = "E2E_SHARD";
const SHARD_FORMAT = /^(?<index>[1-9]\d*)\/(?<count>[1-9]\d*)$/u;

export function testShardFrom(value: string | undefined): TestShard | null {
  if (value === undefined || value === "") return null;
  const groups = SHARD_FORMAT.exec(value)?.groups;
  const index = Number(groups?.["index"]);
  const count = Number(groups?.["count"]);
  if (groups === undefined || index > count) {
    throw new Error(
      `${SHARD_VARIABLE} is ${value}, not <index>/<count> with an index from 1 to the count`,
    );
  }
  return { index, count };
}

export function median(values: ReadonlyArray<number>): number | undefined {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return undefined;
  return sorted.length % 2 === 1
    ? sorted[middle]
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function byCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function shardOfEachTest(
  tests: ReadonlyArray<string>,
  seconds: TestSeconds,
  count: number,
): ReadonlyMap<string, number> {
  const measured = tests.flatMap((test) => {
    const spent = seconds[test];
    return spent === undefined ? [] : [spent];
  });
  const unmeasured = median(measured) ?? 1;
  const estimate = (test: string) => seconds[test] ?? unmeasured;
  const loads = Array.from({ length: count }, () => 0);
  const shards = new Map<string, number>();
  for (const test of tests.toSorted((a, b) => estimate(b) - estimate(a) || byCodeUnits(a, b))) {
    const lightest = loads.indexOf(Math.min(...loads));
    loads[lightest] = (loads[lightest] ?? 0) + estimate(test);
    shards.set(test, lightest + 1);
  }
  return shards;
}

export function testsInShard(
  tests: ReadonlyArray<string>,
  seconds: TestSeconds,
  { index, count }: TestShard,
): ReadonlyArray<string> {
  const shards = shardOfEachTest(tests, seconds, count);
  return tests.filter((test) => shards.get(test) === index);
}
