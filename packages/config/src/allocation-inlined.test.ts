import { setFlagsFromString } from "node:v8";
import { afterAll, beforeAll, expect, it } from "vitest";
import { allocationWindows } from "./allocation.ts";

const LONG_MEASUREMENT_WINDOWS = 4_000;
const WINDOW_CALLS = 100;
const WARM_WINDOWS = 40;

beforeAll(() => {
  setFlagsFromString("--turbo-inlining --maglev-inlining");
});

afterAll(() => {
  setFlagsFromString("--no-turbo-inlining --no-maglev-inlining");
});

it("reads 0 bytes in both generations in every one of 4,000 windows of one measurement with V8 inlining, long after its own reading of the empty window's cost", () => {
  let calls = 0;

  const windows = allocationWindows(
    () => {
      calls++;
    },
    { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: LONG_MEASUREMENT_WINDOWS },
  );
  const notEmpty = windows.flatMap((reading, window) =>
    reading.young === 0 && reading.old === 0 && reading.collections === 0
      ? []
      : [{ window, ...reading }],
  );

  expect({ notEmpty: notEmpty.length, first: notEmpty.slice(0, 3), calls: calls > 0 }).toEqual({
    notEmpty: 0,
    first: [],
    calls: true,
  });
});
