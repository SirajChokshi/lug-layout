import { beforeEach, inject, type RunnerTask, type RunnerTestFile } from "vitest";
import { partsOfUnits } from "./test-units.ts";

const { index, count } = inject("testShard");
const unitSeconds = inject("testUnitSeconds");
const partsByFile = new WeakMap<RunnerTestFile, ReadonlyMap<string, number>>();

function testIdsUnder(task: RunnerTask): ReadonlyArray<string> {
  return task.type === "suite" ? task.tasks.flatMap(testIdsUnder) : [task.id];
}

function partsOf(file: RunnerTestFile): ReadonlyMap<string, number> {
  const known = partsByFile.get(file);
  if (known !== undefined) return known;
  const dealt = partsOfUnits(
    file.tasks.map(({ name }) => name),
    unitSeconds,
    count,
  );
  const parts = new Map(
    file.tasks.flatMap((task, unit) =>
      testIdsUnder(task).map((id) => [id, dealt[unit] ?? 0] as const),
    ),
  );
  partsByFile.set(file, parts);
  return parts;
}

function partOf(test: RunnerTask): number {
  const part = partsOf(test.file).get(test.id);
  if (part === undefined)
    throw new Error(`${test.file.name} has no top-level task holding ${test.name}`);
  return part;
}

beforeEach(({ task, skip }) => {
  if (partOf(task) + 1 !== index) skip();
});
