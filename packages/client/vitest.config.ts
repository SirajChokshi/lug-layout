import { nodePreset } from "@brr/config/vitest-preset";
import { configDefaults, defineConfig } from "vitest/config";

const ALLOCATION_TESTS = "src/**/*-allocation.test.ts";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          ...nodePreset.test,
          name: "client",
          exclude: [...configDefaults.exclude, ALLOCATION_TESTS],
        },
      },
      {
        test: {
          ...nodePreset.test,
          name: "client-allocation",
          include: [ALLOCATION_TESTS],
          fileParallelism: false,
          sequence: { groupOrder: 1 },
          execArgv: [
            "--expose-gc",
            "--no-turbo-inlining",
            "--no-maglev-inlining",
            "--no-concurrent-recompilation",
          ],
        },
      },
    ],
  },
});
