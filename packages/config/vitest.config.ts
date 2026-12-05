import { configDefaults, defineConfig } from "vitest/config";
import { INLINED_PROJECT_MARKER } from "./src/allocation.ts";
import { nodePreset } from "./src/vitest.preset.ts";

const INLINED_TESTS = "src/**/*-inlined.test.ts";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          ...nodePreset.test,
          name: "config",
          exclude: [...configDefaults.exclude, INLINED_TESTS],
          execArgv: ["--expose-gc", "--no-turbo-inlining", "--no-maglev-inlining"],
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
    ],
  },
});
