import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";
import { COLLECTS_ON_THE_MAIN_THREAD, TIERS_UP_WITHIN_THE_WARM_UP } from "./allocation.ts";

interface TestShard {
  readonly index: number;
  readonly count: number;
}

declare module "vitest" {
  interface ProvidedContext {
    testShard: TestShard;
  }
}

const ALLOCATION_TESTS = "src/**/*-allocation.test.ts";
const ALLOCATION_EXEC_ARGV = [
  "--expose-gc",
  "--no-turbo-inlining",
  "--no-maglev-inlining",
  "--no-concurrent-recompilation",
  ...TIERS_UP_WITHIN_THE_WARM_UP,
  COLLECTS_ON_THE_MAIN_THREAD,
];
const TEST_SHARD_VARIABLE = "TEST_SHARD";
const TEST_SHARD_FORMAT = /^(?<index>[1-9]\d*)\/(?<count>[1-9]\d*)$/u;
const TEST_SHARD_SETUP = fileURLToPath(new URL("./test-shard.ts", import.meta.url));

function testShardFrom(value: string | undefined): TestShard | null {
  if (value === undefined || value === "") return null;
  const groups = TEST_SHARD_FORMAT.exec(value)?.groups;
  const index = Number(groups?.["index"]);
  const count = Number(groups?.["count"]);
  if (groups === undefined || index > count) {
    throw new Error(
      `${TEST_SHARD_VARIABLE} is ${value}, not <index>/<count> with an index from 1 to the count`,
    );
  }
  return { index, count };
}

const testShard = testShardFrom(process.env[TEST_SHARD_VARIABLE]);

function shardedBy(shard: TestShard | null) {
  return shard === null
    ? { setupFiles: [], provide: {} }
    : { setupFiles: [TEST_SHARD_SETUP], provide: { testShard: shard } };
}

function partsOf(shard: TestShard | null, parts: number): ReadonlyArray<TestShard> {
  const { index, count } = shard ?? { index: 1, count: 1 };
  return Array.from({ length: parts }, (_, part) => ({
    index: part * count + index,
    count: parts * count,
  }));
}

export const GENERATED_INPUTS_CHECK = fileURLToPath(
  new URL("../../../tools/asset-pipeline/src/generated-inputs.ts", import.meta.url),
);

export const nodePreset = defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    restoreMocks: true,
  },
});

export const checkedNodePreset = defineConfig({
  test: { ...nodePreset.test, globalSetup: [GENERATED_INPUTS_CHECK] },
});

export const domPreset = defineConfig({
  test: {
    environment: "happy-dom",
    include: ["src/**/*.test.ts"],
    restoreMocks: true,
  },
});

export function nodeProjectsWithAllocation(
  name: string,
  execArgv: ReadonlyArray<string> = [],
  globalSetup: ReadonlyArray<string> = [],
  setupFiles: ReadonlyArray<string> = [],
  partsByFile: Readonly<Record<string, number>> = {},
) {
  const node = (shard: TestShard | null) => {
    const sharded = shardedBy(shard);
    return {
      ...nodePreset.test,
      execArgv: [...execArgv],
      globalSetup: [...globalSetup],
      setupFiles: [...sharded.setupFiles, ...setupFiles],
      provide: sharded.provide,
    };
  };
  const sharded = shardedBy(testShard);
  return defineConfig({
    test: {
      projects: [
        ...Object.entries(partsByFile).flatMap(([file, parts]) =>
          partsOf(testShard, parts).map((part, at) => ({
            test: {
              ...node(part),
              name: `${name}-${basename(file, ".test.ts")}-${at + 1}`,
              include: [file],
            },
          })),
        ),
        {
          test: {
            ...node(testShard),
            name,
            exclude: [...configDefaults.exclude, ALLOCATION_TESTS, ...Object.keys(partsByFile)],
          },
        },
        {
          test: {
            ...nodePreset.test,
            name: `${name}-allocation`,
            include: [ALLOCATION_TESTS],
            sequence: { groupOrder: 1 },
            execArgv: ALLOCATION_EXEC_ARGV,
            globalSetup: globalSetup.filter((setup) => setup === GENERATED_INPUTS_CHECK),
            setupFiles: [...sharded.setupFiles, ...setupFiles],
            provide: sharded.provide,
          },
        },
      ],
    },
  });
}
