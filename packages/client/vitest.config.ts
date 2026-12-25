import { GENERATED_INPUTS_CHECK, nodeProjectsWithAllocation } from "@brr/config/vitest-preset";

export default nodeProjectsWithAllocation(
  "client",
  [],
  [GENERATED_INPUTS_CHECK, "./vitest.global-setup.ts"],
  ["./src/import/outside-part-teardown.test-support.ts", "./src/sim/sim-engine.test-support.ts"],
  { "src/edit/editor.test.ts": 12, "src/edit/smart-track.test.ts": 4 },
);
