import { GENERATED_INPUTS_CHECK, nodeProjectsWithAllocation } from "@brr/config/vitest-preset";

export default nodeProjectsWithAllocation(
  "client",
  [],
  [GENERATED_INPUTS_CHECK, "./vitest.global-setup.ts"],
  [
    "./src/import/outside-part-teardown.test-support.ts",
    "./src/layout/seam-engine.test-support.ts",
  ],
);
