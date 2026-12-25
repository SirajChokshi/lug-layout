import { defineConfig, mergeConfig } from "vitest/config";
import { nodePreset } from "@brr/config/vitest-preset";

export default mergeConfig(
  nodePreset,
  defineConfig({ test: { setupFiles: ["./src/sim-engine.test-support.ts"] } }),
);
