import { configDefaults, defineConfig } from "vitest/config";

const ALLOCATION_TESTS = "src/**/*-allocation.test.ts";
const ALLOCATION_EXEC_ARGV = [
  "--expose-gc",
  "--no-turbo-inlining",
  "--no-maglev-inlining",
  "--no-concurrent-recompilation",
];

export const nodePreset = defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    restoreMocks: true,
  },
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
) {
  return defineConfig({
    test: {
      projects: [
        {
          test: {
            ...nodePreset.test,
            name,
            exclude: [...configDefaults.exclude, ALLOCATION_TESTS],
            execArgv: [...execArgv],
            globalSetup: [...globalSetup],
            setupFiles: [...setupFiles],
          },
        },
        {
          test: {
            ...nodePreset.test,
            name: `${name}-allocation`,
            include: [ALLOCATION_TESTS],
            fileParallelism: false,
            sequence: { groupOrder: 1 },
            execArgv: ALLOCATION_EXEC_ARGV,
            setupFiles: [...setupFiles],
          },
        },
      ],
    },
  });
}
