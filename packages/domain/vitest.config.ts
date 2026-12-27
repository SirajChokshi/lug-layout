import { GENERATED_INPUTS_CHECK, nodeProjectsWithAllocation } from "@brr/config/vitest-preset";

export default nodeProjectsWithAllocation(
  "domain",
  [],
  [GENERATED_INPUTS_CHECK],
  ["./src/layout-kernel.test-setup.test-support.ts"],
);
