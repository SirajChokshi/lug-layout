import { expect, it } from "vitest";
import { allocationWindows, measureSteady, type HeapAllocation } from "./allocation.ts";

const WINDOW_CALLS = 100;
const WINDOWS = 5;
const MAX_WINDOWS = 64;
const WARM_WINDOWS = 64;
const FIXED_WINDOWS = { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS };

let kept: ReadonlyArray<number> = [];

function promotedTable(): Map<number, number> {
  const table = new Map<number, number>([[0, 0]]);
  globalThis.gc?.({ type: "minor" });
  globalThis.gc?.({ type: "minor" });
  return table;
}

function everyWindow<T>(reading: T): ReadonlyArray<T> {
  return Array.from({ length: WINDOWS }, () => reading);
}

function atLeastAByteACall({ young, old, collections }: HeapAllocation) {
  return { young: young >= WINDOW_CALLS, old: old >= WINDOW_CALLS, collections };
}

it("reads 0 bytes in both generations in every window of a run that allocates nothing", () => {
  let calls = 0;

  const windows = allocationWindows(() => {
    calls++;
  }, FIXED_WINDOWS);

  expect({ windows, calls: calls > 0 }).toEqual({
    windows: everyWindow({ young: 0, old: 0, collections: 0 }),
    calls: true,
  });
});

it("counts the old-generation bytes a long-lived Map allocates each time it's cleared, which a young-only reading misses", () => {
  const table = promotedTable();

  const windows = allocationWindows(() => {
    table.clear();
    table.set(0, 0);
  }, FIXED_WINDOWS);

  expect(windows.map(atLeastAByteACall)).toEqual(
    everyWindow({ young: false, old: true, collections: 0 }),
  );
});

it("settles on the old-generation bytes per clear of a long-lived Map, with none young", () => {
  const table = promotedTable();

  const steady = measureSteady(
    () => {
      table.clear();
      table.set(0, 0);
    },
    { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, maxWindows: MAX_WINDOWS },
  );

  expect({ young: steady.young, old: steady.old >= 1 }).toEqual({ young: 0, old: true });
});

it("counts the young-generation bytes of a fresh array each call, with none old", () => {
  const windows = allocationWindows(() => {
    kept = [kept.length];
  }, FIXED_WINDOWS);

  expect(windows.map(atLeastAByteACall)).toEqual(
    everyWindow({ young: true, old: false, collections: 0 }),
  );
});
