import { nodePreset } from "@brr/config/vitest-preset";
import { mergeConfig } from "vitest/config";

export default mergeConfig(nodePreset, { test: { globalSetup: ["./vitest.global-setup.ts"] } });
