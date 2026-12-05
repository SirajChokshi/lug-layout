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
  maxWindows: 256,
  budgetMs: 30_000,
};
const STEADY_TIMEOUT_MS = 60_000;
const LIVE_KEYS_REHASHING_EVERY_SIX_WINDOWS = 400;
const LIVE_KEYS_REHASHING_EVERY_THIRTY_WINDOWS = 1_100;
const BUDGET_MS = 100_000;
const CLOCK_STEP_MS = 1_000;
const NEVER_CONFIRMED_CALLS = 10_000_000;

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

function deletingAndSettingAKey(liveKeys: number): () => void {
  const table = new Map<number, number>();
  for (let key = 0; key < liveKeys; key++) table.set(key, key);
  promoted(table);
  let call = 0;
  return () => {
    const key = call % liveKeys;
    table.delete(key);
    table.set(key, call);
    call++;
  };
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

it(
  "settles on the old-generation bytes per clear of a long-lived Map, with none young",
  () => {
    const table = promoted(new Map<number, number>([[0, 0]]));

    const steady = measureSteady(clearedAndRefilled(table), STEADY_WINDOWS);

    expect({ young: steady.young, old: steady.old >= 1 }).toEqual({ young: 0, old: true });
  },
  STEADY_TIMEOUT_MS,
);

it(
  "refuses to settle on a long-lived Map that deletes and sets a key each call, whose table it rebuilds only every six windows or so, though most windows read 0",
  () => {
    const churn = deletingAndSettingAKey(LIVE_KEYS_REHASHING_EVERY_SIX_WINDOWS);

    expect(() => measureSteady(churn, STEADY_WINDOWS)).toThrow(
      /no settled reading of 100 calls held for 10000 more calls \(100 windows\)/,
    );
  },
  STEADY_TIMEOUT_MS,
);

it(
  "refuses to settle on churn rarer than six windows but within the calls its confirmation spans: a long-lived Map rebuilding its table every 30 windows or so, against 4,000 calls",
  () => {
    const churn = deletingAndSettingAKey(LIVE_KEYS_REHASHING_EVERY_THIRTY_WINDOWS);

    expect(() =>
      measureSteady(churn, { ...STEADY_WINDOWS, maxWindows: 120, confirmCalls: 4_000 }),
    ).toThrow(
      /no settled reading of 100 calls held for 4000 more calls \(40 windows\) within 120 windows/,
    );
  },
  STEADY_TIMEOUT_MS,
);

it("throws once its time budget runs out, naming how many windows ran, rather than running every window it may", () => {
  let nowMs = 0;
  const clock = (): number => {
    nowMs += CLOCK_STEP_MS;
    return nowMs;
  };

  expect(() =>
    measureSteady(() => {}, {
      ...STEADY_WINDOWS,
      maxWindows: 1_000,
      budgetMs: BUDGET_MS,
      confirmCalls: NEVER_CONFIRMED_CALLS,
      clock,
    }),
  ).toThrow(
    "measureSteady ran past its 100000 ms budget in 101000 ms, after 64 of 64 pre-warm windows and 37 measured windows",
  );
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
  expect(() =>
    measureSteady(() => {}, { ...short, maxWindows: MAX_WINDOWS, budgetMs: 60_000 }),
  ).toThrow(
    "pre-warm at least 4000 calls through the window, past TurboFan's tier-up; 39 windows of 100 calls is 3900",
  );
});
