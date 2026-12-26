import seconds from "./test-seconds.json" with { type: "json" };
import unitSeconds from "./test-unit-seconds.json" with { type: "json" };
import { GENERATED_INPUTS_CHECK, nodeProjectsWithAllocation } from "@brr/config/vitest-preset";

export default nodeProjectsWithAllocation(
  "client",
  [],
  [GENERATED_INPUTS_CHECK, "./vitest.global-setup.ts"],
  [
    "./src/import/outside-part-teardown.test-support.ts",
    "./src/sim/sim-engine.test-support.ts",
    "./src/layout/seam-engine.test-support.ts",
    "./src/catalog/bundle-file-reads-once.test-support.ts",
  ],
  {
    parts: {
      "src/edit/editor.test.ts": 60,
      "src/edit/smart-track.test.ts": 10,
      "src/catalog/palette-services.test.ts": 4,
      "src/layout/placement-walk-allocation.test.ts": 3,
      "src/edit/held-model-track-join-allocation.test.ts": 4,
      "src/edit/held-track-blocking-allocation.test.ts": 3,
      "src/edit/held-plan-check-allocation.test.ts": 2,
      "src/edit/group-drag-allocation.test.ts": 2,
    },
    seconds,
    unitSeconds,
  },
);
