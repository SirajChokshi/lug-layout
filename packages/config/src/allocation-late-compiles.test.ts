import { expect, it } from "vitest";
import { allocationWindows, type HeapAllocation } from "./allocation.ts";

const SLOTS = 64;
const WINDOW_CALLS = 1_000;
const FEW_LARGE_WARM_WINDOWS = 16;
const WINDOWS = 400;
const HEAVY_STEPS = 96;
const HEAVY_WINDOW_CALLS = 20_000;
const ONE_WARM_WINDOW = 1;
const WINDOWS_PAST_THE_WINDOWS_OWN_TIER_UPS = 600;

class RunningSum {
  private readonly slots = new Int32Array(SLOTS);
  private slot = 0;

  add(value: number): void {
    this.slots[this.slot] = (value * 3 + (this.slots[(this.slot + 7) % SLOTS] ?? 0)) | 0;
    this.slot = (this.slot + 1) % SLOTS;
  }
}

function heavyCalls(): () => void {
  const slots = new Int32Array(SLOTS);
  let call = 0;
  return () => {
    for (let step = 0; step < HEAVY_STEPS; step++) {
      const slot = (call + step) % SLOTS;
      slots[slot] = ((slots[slot] ?? 0) * 3 + step) | 0;
    }
    call = (call + 1) | 0;
  };
}

function notEmpty(windows: ReadonlyArray<HeapAllocation>) {
  return windows.flatMap((reading, window) =>
    reading.young === 0 && reading.old === 0 && reading.collections === 0
      ? []
      : [{ window, ...reading }],
  );
}

it("reads 0 bytes in both generations in every one of 400 windows after a pre-warm of a few large windows, while V8's optimizing compiles finish late", () => {
  const sum = new RunningSum();
  let call = 0;

  const windows = allocationWindows(
    () => {
      call = (call + 1) % WINDOW_CALLS;
      sum.add(call);
    },
    { windowCalls: WINDOW_CALLS, warmWindows: FEW_LARGE_WARM_WINDOWS, windows: WINDOWS },
  );
  const readings = notEmpty(windows);

  expect({ notEmpty: readings.length, first: readings.slice(0, 3) }).toEqual({
    notEmpty: 0,
    first: [],
  });
});

it("reads 0 bytes in both generations in every one of 600 windows of heavy calls after one warm window, long after the window and the probe would tier up had they not been warmed past it, while V8's optimizing compiles finish late", () => {
  const windows = allocationWindows(heavyCalls(), {
    windowCalls: HEAVY_WINDOW_CALLS,
    warmWindows: ONE_WARM_WINDOW,
    windows: WINDOWS_PAST_THE_WINDOWS_OWN_TIER_UPS,
  });
  const readings = notEmpty(windows);

  expect({ notEmpty: readings.length, first: readings.slice(0, 3) }).toEqual({
    notEmpty: 0,
    first: [],
  });
});
