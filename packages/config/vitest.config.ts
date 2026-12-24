import { configDefaults, defineConfig } from "vitest/config";
import { INLINED_PROJECT_MARKER, INLINING_OFF, MEASURING_FLAGS } from "./src/allocation.ts";
import { nodePreset } from "./src/vitest.preset.ts";

const INLINED_TESTS = "src/**/*-inlined.test.ts";
const UNPINNED_TESTS = "src/**/*-unpinned.test.ts";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          ...nodePreset.test,
          name: "config",
          exclude: [...configDefaults.exclude, INLINED_TESTS, UNPINNED_TESTS],
          execArgv: [...MEASURING_FLAGS],
        },
      },
      {
        test: {
          ...nodePreset.test,
          name: "config-inlined",
          include: [INLINED_TESTS],
          execArgv: MEASURING_FLAGS.filter((flag) => !INLINING_OFF.includes(flag)),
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
