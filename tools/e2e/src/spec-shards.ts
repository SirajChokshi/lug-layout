export interface SpecShard {
  readonly index: number;
  readonly count: number;
}

export type SpecSeconds = Readonly<Record<string, number>>;

const SHARD_VARIABLE = "E2E_SHARD";
const SHARD_FORMAT = /^(?<index>[1-9]\d*)\/(?<count>[1-9]\d*)$/u;

export function specShardFrom(value: string | undefined): SpecShard | null {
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

function median(values: ReadonlyArray<number>): number | undefined {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return undefined;
  return sorted.length % 2 === 1
    ? sorted[middle]
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function shardOfEachSpec(
  specs: ReadonlyArray<string>,
  seconds: SpecSeconds,
  count: number,
): ReadonlyMap<string, number> {
  const measured = specs.flatMap((spec) => {
    const spent = seconds[spec];
    return spent === undefined ? [] : [spent];
  });
  const unmeasured = median(measured) ?? 1;
  const estimate = (spec: string) => seconds[spec] ?? unmeasured;
  const loads = Array.from({ length: count }, () => 0);
  const shards = new Map<string, number>();
  for (const spec of specs.toSorted((a, b) => estimate(b) - estimate(a) || a.localeCompare(b))) {
    const lightest = loads.indexOf(Math.min(...loads));
    loads[lightest] = (loads[lightest] ?? 0) + estimate(spec);
    shards.set(spec, lightest + 1);
  }
  return shards;
}

export function specsInShard(
  specs: ReadonlyArray<string>,
  seconds: SpecSeconds,
  { index, count }: SpecShard,
): ReadonlyArray<string> {
  const shards = shardOfEachSpec(specs, seconds, count);
  return specs.filter((spec) => shards.get(spec) === index);
}
