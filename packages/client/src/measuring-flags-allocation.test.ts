import { expect, it } from "vitest";

const INLINING_OFF = ["--no-turbo-inlining", "--no-maglev-inlining"];

it("runs this project's files with inlining off and gc exposed, as their measurements need", () => {
  expect({
    flags: INLINING_OFF.filter((flag) => process.execArgv.includes(flag)),
    exposesCollection: "gc" in globalThis,
  }).toEqual({ flags: INLINING_OFF, exposesCollection: true });
});
