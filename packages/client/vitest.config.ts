import { generatedInputsCheck, nodePreset } from "@brr/config/vitest-preset";
import { configDefaults, defineConfig } from "vitest/config";

const ALLOCATION_TESTS = "src/**/*-allocation.test.ts";

export default defineConfig({
  test: {
    ...generatedInputsCheck(["bundle", "ldraw", "ldraw-audit"]),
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
          execArgv: ["--expose-gc", "--no-turbo-inlining", "--no-maglev-inlining"],
        },
      },
    ],
  },
});
