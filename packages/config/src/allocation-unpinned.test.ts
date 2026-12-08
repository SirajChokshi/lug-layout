import { expect, it } from "vitest";
import { allocationSession, allocationWindows, measureSteady } from "./allocation.ts";

const WINDOW_CALLS = 100;
const WARM_WINDOWS = 40;
const MAX_WINDOWS = 64;
const BUDGET_MS = 4_000;
const UNPINNED =
  "run the allocation tests with --no-concurrent-recompilation and --invocation-count-for-turbofan=300 and --invocation-count-for-maglev=40 and --minimum-invocations-after-ic-update=50 and --single-threaded-gc";

it("refuses to measure while V8's optimizing compiles or garbage collection run on background threads, or code tiers up later than the warm-up, with inlining off or on", () => {
  const short = { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS };
  const refusals = (["off", "on"] as const).flatMap((inlining) => [
    () => allocationWindows(() => {}, { ...short, windows: 1, inlining }),
    () =>
      measureSteady(() => {}, { ...short, maxWindows: MAX_WINDOWS, budgetMs: BUDGET_MS, inlining }),
    () => allocationSession(() => {}, { windowCalls: WINDOW_CALLS, budgetMs: BUDGET_MS, inlining }),
  ]);

  for (const measure of refusals) expect(measure).toThrow(UNPINNED);
});
