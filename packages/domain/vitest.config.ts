import { nodePreset } from "@brr/config/vitest-preset";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    ...nodePreset.test,
    execArgv: ["--expose-gc"],
  },
});
