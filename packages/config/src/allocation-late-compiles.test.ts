import { expect, it } from "vitest";
import { allocationWindows } from "./allocation.ts";

const SLOTS = 64;
const WINDOW_CALLS = 1_000;
const FEW_LARGE_WARM_WINDOWS = 16;
const WINDOWS = 400;

class RunningSum {
  private readonly slots = new Int32Array(SLOTS);
  private slot = 0;

  add(value: number): void {
    this.slots[this.slot] = (value * 3 + (this.slots[(this.slot + 7) % SLOTS] ?? 0)) | 0;
    this.slot = (this.slot + 1) % SLOTS;
  }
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
  const notEmpty = windows.flatMap((reading, window) =>
    reading.young === 0 && reading.old === 0 && reading.collections === 0
      ? []
      : [{ window, ...reading }],
  );

  expect({ notEmpty: notEmpty.length, first: notEmpty.slice(0, 3) }).toEqual({
    notEmpty: 0,
    first: [],
  });
});
