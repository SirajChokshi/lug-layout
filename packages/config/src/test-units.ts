export interface TestShard {
  readonly index: number;
  readonly count: number;
}

export interface TestUnit {
  readonly file: string;
  readonly part: TestShard | null;
}

export interface TestWeights {
  readonly parts: Readonly<Record<string, number>>;
  readonly seconds: Readonly<Record<string, number>>;
}

const UNMEASURED_SECONDS = 1;

export function testUnits(
  files: ReadonlyArray<string>,
  parts: TestWeights["parts"],
): ReadonlyArray<TestUnit> {
  return files.flatMap((file): ReadonlyArray<TestUnit> => {
    const count = parts[file] ?? 1;
    if (count === 1) return [{ file, part: null }];
    return Array.from({ length: count }, (_, at) => ({ file, part: { index: at + 1, count } }));
  });
}

export function unitSeconds({ file, part }: TestUnit, seconds: TestWeights["seconds"]): number {
  return (seconds[file] ?? UNMEASURED_SECONDS) / (part?.count ?? 1);
}

function unitName({ file, part }: TestUnit): string {
  return `${file} ${part?.index ?? 0}`;
}

export function unitsInShard(
  units: ReadonlyArray<TestUnit>,
  seconds: TestWeights["seconds"],
  { index, count }: TestShard,
): ReadonlyArray<TestUnit> {
  const shards = Array.from({ length: count }, () => ({ load: 0, units: [] as TestUnit[] }));
  const longestFirst = units.toSorted(
    (a, b) =>
      unitSeconds(b, seconds) - unitSeconds(a, seconds) || (unitName(a) < unitName(b) ? -1 : 1),
  );
  for (const unit of longestFirst) {
    const lightest = shards.reduce((least, shard) => (shard.load < least.load ? shard : least));
    lightest.load += unitSeconds(unit, seconds);
    lightest.units.push(unit);
  }
  return shards[index - 1]?.units ?? [];
}
