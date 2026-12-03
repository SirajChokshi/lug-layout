import { nodePreset } from "@brr/config/vitest-preset";
import { configDefaults, defineConfig } from "vitest/config";

const ALLOCATION_TESTS = "src/**/*-allocation.test.ts";
const SHARED = nodePreset.test ?? {};

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          ...SHARED,
          name: "client",
          exclude: [...configDefaults.exclude, ALLOCATION_TESTS],
        },
      },
      {
        test: {
          ...SHARED,
          name: "allocation",
          include: [ALLOCATION_TESTS],
          fileParallelism: false,
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});
