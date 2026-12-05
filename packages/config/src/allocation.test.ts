import { expect, it } from "vitest";
import { allocationWindows, measureSteady, type HeapAllocation } from "./allocation.ts";

const WINDOW_CALLS = 100;
const WINDOWS = 5;
const MAX_WINDOWS = 64;
const WARM_WINDOWS = 64;
const FIXED_WINDOWS = { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS };
const STEADY_WINDOWS = {
  windowCalls: WINDOW_CALLS,
  warmWindows: WARM_WINDOWS,
  maxWindows: MAX_WINDOWS,
};
const LIVE_KEYS_REHASHING_EVERY_SIX_WINDOWS = 400;

let kept: ReadonlyArray<number> = [];

function promoted<T extends object>(value: T): T {
  globalThis.gc?.({ type: "minor" });
  globalThis.gc?.({ type: "minor" });
  return value;
}

function everyWindow<T>(reading: T): ReadonlyArray<T> {
  return Array.from({ length: WINDOWS }, () => reading);
}

function atLeastAByteACall({ young, old, collections }: HeapAllocation) {
  return { young: young >= WINDOW_CALLS, old: old >= WINDOW_CALLS, collections };
}

function clearedAndRefilled(table: Map<number, number>): () => void {
  return () => {
    table.clear();
    table.set(0, 0);
  };
}

it("reads 0 bytes in both generations in every window of a run that allocates nothing, measured twice in one file", () => {
  let calls = 0;
  const countCall = (): void => {
    calls++;
  };

  const first = allocationWindows(countCall, FIXED_WINDOWS);
  const second = allocationWindows(countCall, FIXED_WINDOWS);

  expect({ first, second, calls: calls > 0 }).toEqual({
    first: everyWindow({ young: 0, old: 0, collections: 0 }),
    second: everyWindow({ young: 0, old: 0, collections: 0 }),
    calls: true,
  });
});

it("counts the old-generation bytes a long-lived Map allocates each time it's cleared, which a young-only reading misses", () => {
  const table = promoted(new Map<number, number>([[0, 0]]));

  const windows = allocationWindows(clearedAndRefilled(table), FIXED_WINDOWS);

  expect(windows.map(atLeastAByteACall)).toEqual(
    everyWindow({ young: false, old: true, collections: 0 }),
  );
});

it("settles on the old-generation bytes per clear of a long-lived Map, with none young", () => {
  const table = promoted(new Map<number, number>([[0, 0]]));

  const steady = measureSteady(clearedAndRefilled(table), STEADY_WINDOWS);

  expect({ young: steady.young, old: steady.old >= 1 }).toEqual({ young: 0, old: true });
});

it("refuses to settle on a long-lived Map that deletes and sets a key each call, whose table it rebuilds only every six windows or so, though most windows read 0", () => {
  const table = new Map<number, number>();
  for (let key = 0; key < LIVE_KEYS_REHASHING_EVERY_SIX_WINDOWS; key++) table.set(key, key);
  promoted(table);
  let call = 0;

  const settle = () =>
    measureSteady(() => {
      const key = call % LIVE_KEYS_REHASHING_EVERY_SIX_WINDOWS;
      table.delete(key);
      table.set(key, call);
      call++;
    }, STEADY_WINDOWS);

  expect(settle).toThrow(/no settled reading of 100 calls held for 4 more windows/);
});

it("counts the young-generation bytes of a fresh array each call, with none old", () => {
  const windows = allocationWindows(() => {
    kept = [kept.length];
  }, FIXED_WINDOWS);

  expect(windows.map(atLeastAByteACall)).toEqual(
    everyWindow({ young: true, old: false, collections: 0 }),
  );
});

it("refuses a test's request for V8 inlining in a project that turns inlining off", () => {
  const turnedOff =
    'inlining: "on" asks for V8 inlining, but this project turns it off with --no-turbo-inlining and --no-maglev-inlining';

  expect(() =>
    allocationWindows(() => {}, { ...FIXED_WINDOWS, windows: 1, inlining: "on" }),
  ).toThrow(turnedOff);
  expect(() => measureSteady(() => {}, { ...STEADY_WINDOWS, inlining: "on" })).toThrow(turnedOff);
});

it("refuses a pre-warm of fewer than 4,000 calls through the window", () => {
  const short = { windowCalls: WINDOW_CALLS, warmWindows: 39 };

  expect(() => allocationWindows(() => {}, { ...short, windows: 1 })).toThrow(
    "pre-warm at least 4000 calls through the window, past TurboFan's tier-up; 39 windows of 100 calls is 3900",
  );
  expect(() => measureSteady(() => {}, { ...short, maxWindows: MAX_WINDOWS })).toThrow(
    "pre-warm at least 4000 calls through the window, past TurboFan's tier-up; 39 windows of 100 calls is 3900",
  );
});
