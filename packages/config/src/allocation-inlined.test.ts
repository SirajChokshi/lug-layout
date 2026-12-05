import { expect, it } from "vitest";
import { allocationWindows, measureSteady } from "./allocation.ts";

const LONG_MEASUREMENT_WINDOWS = 4_000;
const WINDOW_CALLS = 100;
const WARM_WINDOWS = 40;
const MAX_WINDOWS = 64;
const INLINING_FLAGS_MISSING =
  'run the allocation tests with --no-turbo-inlining and --no-maglev-inlining, or pass inlining: "on" to measure with V8 inlining';

it("refuses to measure with V8 inlining unless the test asks for it, outside a project that turns inlining off", () => {
  const windows = { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS };

  expect(() => allocationWindows(() => {}, { ...windows, windows: 1 })).toThrow(
    INLINING_FLAGS_MISSING,
  );
  expect(() => measureSteady(() => {}, { ...windows, maxWindows: MAX_WINDOWS })).toThrow(
    INLINING_FLAGS_MISSING,
  );
});

it("reads 0 bytes in both generations in every one of 4,000 windows of one measurement that asks for V8 inlining, long after its own reading of the empty window's cost", () => {
  let calls = 0;

  const windows = allocationWindows(
    () => {
      calls++;
    },
    {
      windowCalls: WINDOW_CALLS,
      warmWindows: WARM_WINDOWS,
      windows: LONG_MEASUREMENT_WINDOWS,
      inlining: "on",
    },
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
