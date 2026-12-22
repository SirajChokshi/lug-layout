import { nodeProjectsWithAllocation } from "@brr/config/vitest-preset";

export default nodeProjectsWithAllocation(
  "client",
  [],
  ["./vitest.global-setup.ts"],
  ["./src/import/outside-part-teardown.test-support.ts", "./src/sim/sim-engine.test-support.ts"],
);
