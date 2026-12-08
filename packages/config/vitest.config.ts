import { configDefaults, defineConfig } from "vitest/config";
import {
  COLLECTS_ON_THE_MAIN_THREAD,
  INLINED_PROJECT_MARKER,
  TIERS_UP_WITHIN_THE_WARM_UP,
} from "./src/allocation.ts";
import { nodePreset } from "./src/vitest.preset.ts";

const INLINED_TESTS = "src/**/*-inlined.test.ts";
const UNPINNED_TESTS = "src/**/*-unpinned.test.ts";
const COMPILES_ON_THE_MAIN_THREAD = "--no-concurrent-recompilation";
const INLINING_OFF = ["--no-turbo-inlining", "--no-maglev-inlining"];
const MEASURING_FLAGS = [
  "--expose-gc",
  ...INLINING_OFF,
  COMPILES_ON_THE_MAIN_THREAD,
  ...TIERS_UP_WITHIN_THE_WARM_UP,
  COLLECTS_ON_THE_MAIN_THREAD,
];

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          ...nodePreset.test,
          name: "config",
          exclude: [...configDefaults.exclude, INLINED_TESTS, UNPINNED_TESTS],
          execArgv: MEASURING_FLAGS,
        },
      },
      {
        test: {
          ...nodePreset.test,
          name: "config-inlined",
          include: [INLINED_TESTS],
          execArgv: [
            "--expose-gc",
            COMPILES_ON_THE_MAIN_THREAD,
            ...TIERS_UP_WITHIN_THE_WARM_UP,
            COLLECTS_ON_THE_MAIN_THREAD,
          ],
          env: { [INLINED_PROJECT_MARKER]: "on" },
        },
      },
      {
        test: {
          ...nodePreset.test,
          name: "config-unpinned",
          include: [UNPINNED_TESTS],
          execArgv: ["--expose-gc", ...INLINING_OFF],
          env: { [INLINED_PROJECT_MARKER]: "on" },
        },
      },
    ],
  },
});
