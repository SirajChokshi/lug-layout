export interface SweepShard {
  readonly index: number;
  readonly count: number;
}

const SHARD_FORMAT = /^(?<index>[1-9]\d*)\/(?<count>[1-9]\d*)$/u;
const WHOLE_LIBRARY_SHARD_INDEX = 1;

export function sweepShard(value: string | undefined): SweepShard | null {
  if (value === undefined) return null;
  const groups = SHARD_FORMAT.exec(value)?.groups;
  const index = Number(groups?.["index"]);
  const count = Number(groups?.["count"]);
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(count) || index > count)
    throw new Error(`--shard takes <index>/<count> with 1 <= index <= count, not "${value}"`);
  return { index, count };
}

export function shardName(shard: SweepShard): string {
  return `${shard.index}/${shard.count}`;
}

export function dealtTo<T>(
  shard: SweepShard | null,
  items: ReadonlyArray<T>,
  key: (item: T) => string,
  what: string,
): ReadonlyArray<T> {
  if (shard === null) return items;
  const keyed = items.map((item) => ({ item, key: key(item) }));
  const sorted = keyed.toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const repeated = sorted.find((entry, i) => entry.key === sorted[i + 1]?.key);
  if (repeated !== undefined) throw new Error(`${repeated.key} is listed twice among the ${what}`);
  const share = sorted
    .filter((_, i) => i % shard.count === shard.index - 1)
    .map(({ item }) => item);
  if (share.length === 0)
    throw new Error(`shard ${shardName(shard)} holds none of the ${items.length} ${what}`);
  return share;
}

export function comparesWholeLibrary(shard: SweepShard | null): boolean {
  return shard === null || shard.index === WHOLE_LIBRARY_SHARD_INDEX;
}

export function wholeLibraryShard(count: number): SweepShard {
  return { index: WHOLE_LIBRARY_SHARD_INDEX, count };
}
