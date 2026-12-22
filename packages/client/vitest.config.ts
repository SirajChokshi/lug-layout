import { nodeProjectsWithAllocation } from "@brr/config/vitest-preset";

export default nodeProjectsWithAllocation(
  "client",
  [],
  ["./vitest.global-setup.ts"],
  [
    "./src/import/outside-part-teardown.test-support.ts",
    "./src/layout/coverage-engine.setup.test-support.ts",
  ],
);
