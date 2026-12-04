import { expect, it } from "vitest";

const MEASURING_FLAGS = ["--expose-gc", "--no-turbo-inlining"];

it("runs this project's files with the flags their measurements need", () => {
  expect({
    flags: MEASURING_FLAGS.filter((flag) => process.execArgv.includes(flag)),
    exposesCollection: "gc" in globalThis,
  }).toEqual({ flags: MEASURING_FLAGS, exposesCollection: true });
});
