import { nodeProjectsWithAllocation } from "@brr/config/vitest-preset";
import { defineConfig } from "vitest/config";

const GLOBAL_SETUP = ["./vitest.global-setup.ts"];
const SETUP_FILES = ["./src/import/outside-part-teardown.test-support.ts"];
const EXCUSE_PARITY = "src/layout/excuse-parity.test.ts";

const recordingExcuseCases = defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "client-record",
          environment: "node",
          include: [EXCUSE_PARITY],
          globalSetup: GLOBAL_SETUP,
          setupFiles: SETUP_FILES,
        },
      },
    ],
  },
});

export default process.env["RECORD_EXCUSE_CASES"] === "1"
  ? recordingExcuseCases
  : nodeProjectsWithAllocation("client", [], GLOBAL_SETUP, SETUP_FILES);
