export interface TestShard {
  readonly index: number;
  readonly count: number;
}

export interface TestUnit {
  readonly file: string;
  readonly part: TestShard | null;
}

export type UnitSeconds = Readonly<Record<string, number>>;

export interface TestWeights {
  readonly parts: Readonly<Record<string, number>>;
  readonly seconds: Readonly<Record<string, number>>;
  readonly unitSeconds?: Readonly<Record<string, UnitSeconds>>;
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

const partSecondsOf = new WeakMap<UnitSeconds, Map<number, ReadonlyArray<number>>>();

function partSeconds(measured: UnitSeconds, count: number): ReadonlyArray<number> {
  const counts = partSecondsOf.get(measured) ?? new Map<number, ReadonlyArray<number>>();
  partSecondsOf.set(measured, counts);
  const known = counts.get(count);
  if (known !== undefined) return known;
  const units = Object.entries(measured);
  const parts = partsOfUnits(
    units.map(([name]) => name),
    measured,
    count,
  );
  const dealt = Array.from({ length: count }, () => 0);
  units.forEach(([, seconds], unit) => {
    const part = parts[unit] ?? 0;
    dealt[part] = (dealt[part] ?? 0) + seconds;
  });
  counts.set(count, dealt);
  return dealt;
}

export function unitSeconds({ file, part }: TestUnit, weights: TestWeights): number {
  const whole = weights.seconds[file] ?? UNMEASURED_SECONDS;
  if (part === null) return whole;
  const measured = weights.unitSeconds?.[file];
  if (measured === undefined || Object.keys(measured).length === 0) return whole / part.count;
  return partSeconds(measured, part.count)[part.index - 1] ?? 0;
}

function unitName({ file, part }: TestUnit): string {
  return `${file} ${part?.index ?? 0}`;
}

export function unitsInShard(
  units: ReadonlyArray<TestUnit>,
  weights: TestWeights,
  { index, count }: TestShard,
): ReadonlyArray<TestUnit> {
  const shards = Array.from({ length: count }, () => ({ load: 0, units: [] as TestUnit[] }));
  const longestFirst = units.toSorted(
    (a, b) =>
      unitSeconds(b, weights) - unitSeconds(a, weights) || (unitName(a) < unitName(b) ? -1 : 1),
  );
  for (const unit of longestFirst) {
    const lightest = shards.reduce((least, shard) => (shard.load < least.load ? shard : least));
    lightest.load += unitSeconds(unit, weights);
    lightest.units.push(unit);
  }
  return shards[index - 1]?.units ?? [];
}

export function partsOfUnits(
  names: ReadonlyArray<string>,
  seconds: UnitSeconds,
  count: number,
): ReadonlyArray<number> {
  const measured = new Map(Object.entries(seconds));
  const known = names.flatMap((name) => measured.get(name) ?? []);
  const unmeasured =
    known.length === 0
      ? UNMEASURED_SECONDS
      : known.reduce((total, each) => total + each, 0) / known.length;
  const weights = names.map((name) => measured.get(name) ?? unmeasured);
  const longestFirst = names
    .map((name, unit) => ({ name, unit, weight: weights[unit] ?? unmeasured }))
    .toSorted(
      (a, b) =>
        b.weight - a.weight || (a.name < b.name ? -1 : a.name > b.name ? 1 : a.unit - b.unit),
    );
  const loads = Array.from({ length: count }, () => 0);
  const parts = names.map(() => 0);
  for (const { unit, weight } of longestFirst) {
    const lightest = loads.indexOf(Math.min(...loads));
    loads[lightest] = (loads[lightest] ?? 0) + weight;
    parts[unit] = lightest;
  }
  return parts;
}
