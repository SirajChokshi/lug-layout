import { nodeProjectsWithAllocation } from "../src/vitest.preset.ts";

export default nodeProjectsWithAllocation("fixture", [], [], [], {
  parts: { "src/units.test.ts": 3 },
  seconds: { "src/units.test.ts": 9 },
});
