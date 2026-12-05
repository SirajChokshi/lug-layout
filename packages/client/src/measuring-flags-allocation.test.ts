import { expect, it } from "vitest";

const MEASURING_FLAGS = [
  "--no-turbo-inlining",
  "--no-maglev-inlining",
  "--no-concurrent-recompilation",
];

it("runs this project's files with inlining off, compiles on the main thread and gc exposed, as their measurements need", () => {
  expect({
    flags: MEASURING_FLAGS.filter((flag) => process.execArgv.includes(flag)),
    exposesCollection: "gc" in globalThis,
  }).toEqual({ flags: MEASURING_FLAGS, exposesCollection: true });
});
