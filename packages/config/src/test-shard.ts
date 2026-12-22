import { beforeEach, inject, type RunnerTask, type RunnerTestFile } from "vitest";

const FNV_OFFSET_BASIS = 0x81_1c_9d_c5;
const FNV_PRIME = 0x01_00_01_93;

const unitsByFile = new WeakMap<RunnerTestFile, ReadonlyMap<string, number>>();

function nameHash(name: string): number {
  let hash = FNV_OFFSET_BASIS;
  for (const character of name) {
    hash = Math.imul(hash ^ (character.codePointAt(0) ?? 0), FNV_PRIME) >>> 0;
  }
  return hash;
}

function testIdsUnder(task: RunnerTask): ReadonlyArray<string> {
  return task.type === "suite" ? task.tasks.flatMap(testIdsUnder) : [task.id];
}

function unitsOf(file: RunnerTestFile): ReadonlyMap<string, number> {
  const known = unitsByFile.get(file);
  if (known !== undefined) return known;
  const units = new Map(
    file.tasks.flatMap((task, unit) => testIdsUnder(task).map((id) => [id, unit] as const)),
  );
  unitsByFile.set(file, units);
  return units;
}

function unitOf(test: RunnerTask): number {
  const unit = unitsOf(test.file).get(test.id);
  if (unit === undefined)
    throw new Error(`${test.file.name} has no top-level task holding ${test.name}`);
  return unit;
}

const { index, count } = inject("testShard");

beforeEach(({ task, skip }) => {
  const shard = ((nameHash(task.file.name) + unitOf(task)) % count) + 1;
  if (shard !== index) skip();
});
