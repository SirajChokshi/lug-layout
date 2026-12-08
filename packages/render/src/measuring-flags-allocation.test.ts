import { expect, it } from "vitest";

const MEASURING_FLAGS = [
  "--no-turbo-inlining",
  "--no-maglev-inlining",
  "--no-concurrent-recompilation",
  "--invocation-count-for-turbofan=300",
  "--invocation-count-for-maglev=40",
  "--minimum-invocations-after-ic-update=50",
  "--single-threaded-gc",
];

it("runs this project's files with inlining off, compiles and collects garbage on the main thread, tiers up within the warm-up and gc exposed, as their measurements need", () => {
  expect({
    flags: MEASURING_FLAGS.filter((flag) => process.execArgv.includes(flag)),
    exposesCollection: "gc" in globalThis,
  }).toEqual({ flags: MEASURING_FLAGS, exposesCollection: true });
});
