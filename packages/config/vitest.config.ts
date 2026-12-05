import { configDefaults, defineConfig } from "vitest/config";
import { INLINED_PROJECT_MARKER } from "./src/allocation.ts";
import { nodePreset } from "./src/vitest.preset.ts";

const INLINED_TESTS = "src/**/*-inlined.test.ts";
const LATE_COMPILE_TESTS = "src/**/*-late-compiles.test.ts";
const MEASURING_FLAGS = ["--expose-gc", "--no-turbo-inlining", "--no-maglev-inlining"];
const LATE_COMPILE_DELAY_MS = 50;

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          ...nodePreset.test,
          name: "config",
          exclude: [...configDefaults.exclude, INLINED_TESTS, LATE_COMPILE_TESTS],
          execArgv: MEASURING_FLAGS,
        },
      },
      {
        test: {
          ...nodePreset.test,
          name: "config-inlined",
          include: [INLINED_TESTS],
          execArgv: ["--expose-gc"],
          env: { [INLINED_PROJECT_MARKER]: "on" },
        },
      },
      {
        test: {
          ...nodePreset.test,
          name: "config-late-compiles",
          include: [LATE_COMPILE_TESTS],
          execArgv: [
            ...MEASURING_FLAGS,
            `--concurrent-recompilation-delay=${LATE_COMPILE_DELAY_MS}`,
          ],
        },
      },
    ],
  },
});
