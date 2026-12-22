import { nodeProjectsWithAllocation } from "@brr/config/vitest-preset";

export default nodeProjectsWithAllocation(
  "domain",
  [],
  [],
  ["./src/layout-kernel.setup.test-support.ts"],
);
