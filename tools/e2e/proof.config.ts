import { defineConfig } from "@playwright/test";
import base from "./playwright.config.ts";

export default defineConfig({
  ...base,
  testDir: ".",
  testMatch: "proof-motor.spec.ts",
  outputDir: process.env["PROOF_OUT"] ?? "/tmp/proof/out",
  use: {
    ...base.use,
    deviceScaleFactor: 1,
    video: { mode: "on", size: { width: 1600, height: 900 } },
    trace: "off",
  },
});
