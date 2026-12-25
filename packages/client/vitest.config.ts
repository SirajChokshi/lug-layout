import seconds from "./test-seconds.json" with { type: "json" };
import { GENERATED_INPUTS_CHECK, nodeProjectsWithAllocation } from "@brr/config/vitest-preset";

export default nodeProjectsWithAllocation(
  "client",
  [],
  [GENERATED_INPUTS_CHECK, "./vitest.global-setup.ts"],
  ["./src/import/outside-part-teardown.test-support.ts", "./src/sim/sim-engine.test-support.ts"],
  {
    parts: {
      "src/edit/editor.test.ts": 24,
      "src/edit/smart-track.test.ts": 6,
      "src/catalog/palette-services.test.ts": 2,
      "src/layout/placement-walk-allocation.test.ts": 3,
      "src/edit/held-model-track-join-allocation.test.ts": 2,
    },
    seconds,
  },
);
