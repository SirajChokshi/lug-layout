import { defineConfig } from "vitest/config";
import { nodePreset } from "./src/vitest.preset.ts";

export default defineConfig({
  test: {
    ...nodePreset.test,
    execArgv: ["--expose-gc", "--no-turbo-inlining", "--no-maglev-inlining"],
  },
});
