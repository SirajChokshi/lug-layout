import { nodeProjectsWithAllocation } from "../src/vitest.preset.ts";

export default nodeProjectsWithAllocation("fixture", [], [], [], {
  parts: { "src/units.test.ts": 3 },
  seconds: { "src/units.test.ts": 12 },
  unitSeconds: {
    "src/units.test.ts": {
      "top-level test 1": 6,
      "top-level test 2": 1,
      "top-level test 3": 1,
      "top-level test 4": 1,
      "top-level test 5": 1,
      "a block whose tests share state": 2,
    },
  },
});
