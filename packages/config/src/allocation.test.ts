import { GCProfiler } from "node:v8";
import { expect, it } from "vitest";
import {
  allocationSession,
  allocationWindows,
  measureSteady,
  MIN_WARM_CALLS,
  type AllocationSession,
  type HeapAllocation,
  type SessionWindow,
} from "./allocation.ts";

const WINDOW_CALLS = 100;
const WINDOWS = 5;
const MAX_WINDOWS = 1_000;
const WARM_WINDOWS = 64;
const BUDGET_MS = 4_000;
const FIXED_WINDOWS = { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS };
const STEADY_WINDOWS = {
  windowCalls: WINDOW_CALLS,
  warmWindows: WARM_WINDOWS,
  maxWindows: MAX_WINDOWS,
  budgetMs: BUDGET_MS,
};
const LIVE_KEYS_REHASHING_EVERY_SIX_WINDOWS = 400;
const LIVE_KEYS_REHASHING_EVERY_THIRTY_WINDOWS = 1_100;
const LIVE_KEYS_REHASHING_EVERY_TWO_HUNDRED_WINDOWS = 12_000;
const SHORT_CONFIRM_CALLS = 10_000;
const SLOW_CALL_MS = 1;
const SHORT_BUDGET_MS = 200;
const BRACKET_WARM_UP_BUDGET_MS = 20;
const OVERRUN_SLACK_MS = 250;
const NEVER_CONFIRMED_CALLS = 100_000_000;
const UNREACHED_WINDOWS = 1_000_000;
const SESSION_WARM_CALLS = 4_000;
const DEEP_CHAIN_TIER_UP_CALLS = 13_000;
const LATE_TIER_UP_CALLS = 50_000;
const SHRUNK_CONFIRM_CALLS = 1_000;
const SECOND_CHANGE_CALLS = 70_000;
const RARE_CHURN_PERIOD_CALLS = 3_000;
const WINDOWS_OF_DIFFERENT_SIZES = 7;
const SESSION_CONFIRM_CALLS = 300;
const MAX_SESSION_WINDOWS = 20;
const FIRST_CALLED_LATE_MODULUS = 1_000_003;
const LONG_MEASUREMENT_TIMEOUT_MS = 30_000;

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

const SLEEPER = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));

function allocatingFrom(onsetCall: number, moreFromCall = Number.POSITIVE_INFINITY): () => void {
  let calls = 0;
  return () => {
    calls++;
    if (calls > moreFromCall) kept = [calls, calls];
    else if (calls > onsetCall) kept = [calls];
  };
}

function keepingOneObjectEvery(period: number): () => void {
  let calls = 0;
  return () => {
    calls++;
    if (calls % period === 0) kept = [calls];
  };
}

function keepingOneObjectAt(call: number): () => void {
  let calls = 0;
  return () => {
    calls++;
    if (calls === call) kept = [calls];
  };
}

function neverTheSameTwice(): () => void {
  let calls = 0;
  return () => {
    calls++;
    kept = Array.from({ length: (calls % WINDOWS_OF_DIFFERENT_SIZES) + 1 }, () => calls);
  };
}

function firstCalledLate(sum: number, call: number): number {
  return (sum + call) % FIRST_CALLED_LATE_MODULUS;
}

function doublingAndCompilingAtEachGrowth(): () => void {
  let items: number[] = [];
  let length = 0;
  let compiles = 0;
  return () => {
    if (length === items.length) {
      const grown = Array.from({ length: items.length * 2 + 16 }, (_, index) => items[index] ?? 0);
      items = grown;
      const fresh = new Function("n", `return n + ${compiles++};`) as (n: number) => number;
      kept = [fresh(length)];
    }
    items[length++] = 1;
  };
}

function firstCalledLateInMeasureSteady(sum: number, call: number): number {
  return (sum + 2 * call) % FIRST_CALLED_LATE_MODULUS;
}

function callingAFunctionFirstFrom(onsetCall: number, late = firstCalledLate): () => void {
  let calls = 0;
  let sum = 0;
  return () => {
    calls++;
    if (calls > onsetCall) sum = late(sum, calls);
  };
}

function collectionsDuring(measure: () => unknown): ReadonlyArray<string> {
  globalThis.gc?.({ type: "minor" });
  const profiler = new GCProfiler();
  profiler.start();
  measure();
  return profiler.stop().statistics.map(({ gcType }) => gcType);
}

function slowCall(): void {
  Atomics.wait(SLEEPER, 0, 0, SLOW_CALL_MS);
}

function settledOrRefused(measure: () => unknown): unknown {
  try {
    return measure();
  } catch {
    return "refused";
  }
}

function thrownWithin(measure: () => void): { readonly message: string; readonly ms: number } {
  const started = performance.now();
  try {
    measure();
  } catch (error) {
    return { message: String(error), ms: performance.now() - started };
  }
  throw new Error("expected the measurement to throw");
}

function callsThrough(session: AllocationSession, calls: number): void {
  for (let call = 0; call < calls; call++) session.call();
}

function sessionWindow(session: AllocationSession, calls: number): SessionWindow {
  const stop = session.startAllocationWindow();
  callsThrough(session, calls);
  return stop();
}

function warmedSession(run: () => void): AllocationSession {
  const session = allocationSession(run, {
    windowCalls: WINDOW_CALLS,
    budgetMs: BUDGET_MS,
    confirmCalls: SESSION_CONFIRM_CALLS,
  });
  for (let call = 0; call < SESSION_WARM_CALLS; call++) callsThrough(session, 1);
  return session;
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
  const churn = deletingAndSettingAKey(LIVE_KEYS_REHASHING_EVERY_SIX_WINDOWS);

  expect(() => measureSteady(churn, STEADY_WINDOWS)).toThrow(
    /^a window of 100 calls with no collection, and no compile that accounts for its bytes, broke a settled reading of 0 bytes that then came back/,
  );
});

it("refuses to settle on churn rarer than six windows but within the calls its confirmation spans: a long-lived Map rebuilding its table every 30 windows or so, against 4,000 calls", () => {
  const churn = deletingAndSettingAKey(LIVE_KEYS_REHASHING_EVERY_THIRTY_WINDOWS);

  expect(() =>
    measureSteady(churn, { ...STEADY_WINDOWS, maxWindows: 120, confirmCalls: 4_000 }),
  ).toThrow(
    /^a window of 100 calls with no collection, and no compile that accounts for its bytes, broke a settled reading of 0 bytes that then came back/,
  );
});

it("refuses, at its default confirmation, to settle on a long-lived Map that rebuilds its table every 200 windows or so, which 10,000 calls of confirmation settle on as 0", () => {
  const confirmedOverShortSpan = measureSteady(
    deletingAndSettingAKey(LIVE_KEYS_REHASHING_EVERY_TWO_HUNDRED_WINDOWS),
    { ...STEADY_WINDOWS, confirmCalls: SHORT_CONFIRM_CALLS },
  );
  const confirmedAtDefault = settledOrRefused(() =>
    measureSteady(
      deletingAndSettingAKey(LIVE_KEYS_REHASHING_EVERY_TWO_HUNDRED_WINDOWS),
      STEADY_WINDOWS,
    ),
  );

  expect({ confirmedOverShortSpan, confirmedAtDefault }).toEqual({
    confirmedOverShortSpan: { young: 0, old: 0 },
    confirmedAtDefault: "refused",
  });
});

it("throws within its time budget when every call is slow, during the window's single warm-up calls, naming how far it got", () => {
  const overrun = thrownWithin(() =>
    measureSteady(slowCall, { ...STEADY_WINDOWS, budgetMs: SHORT_BUDGET_MS }),
  );

  expect({
    message: overrun.message,
    withinBudget: overrun.ms < SHORT_BUDGET_MS + OVERRUN_SLACK_MS,
  }).toEqual({
    message: expect.stringMatching(
      /^Error: measureSteady ran past its 200 ms budget in \d+ ms, after \d+ of \d+ single warm-up calls through the window$/,
    ),
    withinBudget: true,
  });
});

it("throws within its time budget while the probe warms its own bracket, when the budget is shorter than that warm-up", () => {
  const overrun = thrownWithin(() =>
    measureSteady(() => {}, { ...STEADY_WINDOWS, budgetMs: BRACKET_WARM_UP_BUDGET_MS }),
  );

  expect({
    message: overrun.message,
    withinBudget: overrun.ms < BRACKET_WARM_UP_BUDGET_MS + OVERRUN_SLACK_MS,
  }).toEqual({
    message: expect.stringMatching(
      /^Error: measureSteady ran past its 20 ms budget in \d+ ms, after \d+ of \d+ warm-up brackets of the probe$/,
    ),
    withinBudget: true,
  });
});

it("throws within its time budget when a run that allocates nothing never confirms, naming how many windows it measured and what they read", () => {
  const overrun = thrownWithin(() =>
    measureSteady(() => {}, {
      ...STEADY_WINDOWS,
      maxWindows: UNREACHED_WINDOWS,
      budgetMs: BUDGET_MS / 4,
      confirmCalls: NEVER_CONFIRMED_CALLS,
    }),
  );

  expect({
    message: overrun.message,
    withinBudget: overrun.ms < BUDGET_MS / 4 + OVERRUN_SLACK_MS,
  }).toEqual({
    message: expect.stringMatching(
      /^Error: measureSteady ran past its 1000 ms budget in \d+ ms, after \d+ of 1000000 measured windows; bytes per window beyond the probe's own, the last 64 of \d+: (0 young \+ 0 old, ){63}0 young \+ 0 old$/,
    ),
    withinBudget: true,
  });
});

it(
  "re-measures a run that starts allocating after its warm-up, 13,000 calls in at the warm-up floor and 50,000 calls in with large or many warm windows, reading what it allocates from the start",
  () => {
    const shapes = [
      { onset: DEEP_CHAIN_TIER_UP_CALLS, windowCalls: 100, warmWindows: 40, windows: WINDOWS },
      { onset: LATE_TIER_UP_CALLS, windowCalls: 1_000, warmWindows: 32, windows: WINDOWS },
      { onset: LATE_TIER_UP_CALLS, windowCalls: 100, warmWindows: 400, windows: WINDOWS },
    ];

    const readings = shapes.map(({ onset, ...shape }) => ({
      late: allocationWindows(allocatingFrom(onset), shape),
      fromTheStart: allocationWindows(allocatingFrom(0), shape),
    }));

    expect(readings.map(({ late }) => late)).toEqual(
      readings.map(({ fromTheStart }) => fromTheStart),
    );
    expect(readings.every(({ late }) => late.every(({ young }) => young > 0))).toBe(true);
  },
  LONG_MEASUREMENT_TIMEOUT_MS,
);

it(
  "confirms again after each change, so a run that allocates more from 70,000 calls in, after starting at 13,000, reads its last state",
  () => {
    const shape = { ...FIXED_WINDOWS, warmWindows: 40 };

    const twice = allocationWindows(
      allocatingFrom(DEEP_CHAIN_TIER_UP_CALLS, SECOND_CHANGE_CALLS),
      shape,
    );
    const lastState = allocationWindows(allocatingFrom(0, 0), shape);

    expect(twice).toEqual(lastState);
  },
  LONG_MEASUREMENT_TIMEOUT_MS,
);

it("misses a run that starts allocating only after its warm-up, settling and confirmation, which a shrunk confirmCalls shortens", () => {
  const windows = allocationWindows(allocatingFrom(DEEP_CHAIN_TIER_UP_CALLS), {
    ...FIXED_WINDOWS,
    warmWindows: 40,
    confirmCalls: SHRUNK_CONFIRM_CALLS,
  });

  expect(windows).toEqual(everyWindow({ young: 0, old: 0, collections: 0 }));
});

it("refuses to measure churn rarer than its measured windows but inside its confirmation, a fresh object every 3,000 calls, at the warm-up floor and with many warm windows", () => {
  const unconfirmed =
    /^a window of 100 calls with no collection, and no compile that accounts for its bytes, broke a settled reading of 0 bytes that then came back, which is an allocation, not a change or a tier-up;/;

  expect(() =>
    allocationWindows(keepingOneObjectEvery(RARE_CHURN_PERIOD_CALLS), {
      ...FIXED_WINDOWS,
      warmWindows: 40,
    }),
  ).toThrow(unconfirmed);
  expect(() =>
    allocationWindows(keepingOneObjectEvery(RARE_CHURN_PERIOD_CALLS), {
      ...FIXED_WINDOWS,
      warmWindows: 400,
      windows: 20,
    }),
  ).toThrow(unconfirmed);
});

it(
  "measures 0 bytes for a run that first calls a function 13,000 calls in, re-settling past the windows that compile it, where keeping one object at that call is refused",
  () => {
    const shape = { ...FIXED_WINDOWS, warmWindows: 40 };

    const compiledLate = allocationWindows(
      callingAFunctionFirstFrom(DEEP_CHAIN_TIER_UP_CALLS),
      shape,
    );

    expect(compiledLate).toEqual(everyWindow({ young: 0, old: 0, collections: 0 }));
    expect(() => allocationWindows(keepingOneObjectAt(DEEP_CHAIN_TIER_UP_CALLS), shape)).toThrow(
      /^a window of 100 calls with no collection, and no compile that accounts for its bytes, broke/,
    );
  },
  LONG_MEASUREMENT_TIMEOUT_MS,
);

it(
  "refuses one object kept while its windows are still settling, before five matching windows in a row, in allocationWindows and measureSteady",
  () => {
    const refused =
      /^a window of 100 calls with no collection, and no compile that accounts for its bytes, broke a settled reading of 0 bytes that then came back/;
    const afterWarmUp = 2 * MIN_WARM_CALLS + 3 * WINDOW_CALLS + WINDOW_CALLS / 2;

    expect(() =>
      allocationWindows(keepingOneObjectAt(afterWarmUp), { ...FIXED_WINDOWS, warmWindows: 40 }),
    ).toThrow(refused);
    expect(() =>
      measureSteady(keepingOneObjectAt(afterWarmUp), { ...STEADY_WINDOWS, warmWindows: 40 }),
    ).toThrow(refused);
  },
  LONG_MEASUREMENT_TIMEOUT_MS,
);

it(
  "refuses in measureSteady too one object kept 13,000 calls in, inside its confirmation, rather than re-settling past it, while a run that first calls a function there reads 0 bytes",
  () => {
    const shape = { ...STEADY_WINDOWS, warmWindows: 40 };

    expect(() => measureSteady(keepingOneObjectAt(DEEP_CHAIN_TIER_UP_CALLS), shape)).toThrow(
      /^a window of 100 calls with no collection, and no compile that accounts for its bytes, broke/,
    );
    expect(
      measureSteady(
        callingAFunctionFirstFrom(DEEP_CHAIN_TIER_UP_CALLS, firstCalledLateInMeasureSteady),
        shape,
      ),
    ).toEqual({
      young: 0,
      old: 0,
    });
  },
  LONG_MEASUREMENT_TIMEOUT_MS,
);

it("refuses a store that doubles whenever it fills and is never cleared, though each call that grows it also compiles a fresh function, whose code is far smaller than the bytes the growth allocates", () => {
  expect(() => allocationWindows(doublingAndCompilingAtEachGrowth(), FIXED_WINDOWS)).toThrow(
    /^a window of 100 calls with no collection, and no compile that accounts for its bytes, broke/,
  );
});

it(
  "collects the whole heap first in every measurement, before its pre-warm, so a major collection that setup left in progress can't finish inside a measured window",
  () => {
    const firstCollections = [
      collectionsDuring(() => allocationWindows(() => {}, FIXED_WINDOWS)),
      collectionsDuring(() => measureSteady(() => {}, STEADY_WINDOWS)),
      collectionsDuring(() =>
        allocationSession(() => {}, {
          windowCalls: WINDOW_CALLS,
          budgetMs: BUDGET_MS,
          confirmCalls: SESSION_CONFIRM_CALLS,
        }),
      ),
    ].map((collections) => collections[0]);

    expect(firstCollections).toEqual(["MarkSweepCompact", "MarkSweepCompact", "MarkSweepCompact"]);
  },
  LONG_MEASUREMENT_TIMEOUT_MS,
);

it("refuses to measure a run whose windows never read the same five times in a row", () => {
  expect(() => allocationWindows(neverTheSameTwice(), FIXED_WINDOWS)).toThrow(
    /^no 5 windows of 100 calls in a row read the same within \d+ windows;/,
  );
});

it(
  "counts the young-generation bytes of a fresh array each call, with none old",
  () => {
    const windows = allocationWindows(() => {
      kept = [kept.length];
    }, FIXED_WINDOWS);

    expect(windows.map(atLeastAByteACall)).toEqual(
      everyWindow({ young: true, old: false, collections: 0 }),
    );
  },
  LONG_MEASUREMENT_TIMEOUT_MS,
);

it("confirms a session's reading of 0 bytes in both generations for calls that allocate nothing once it has held over its confirmation's calls", () => {
  let calls = 0;
  const session = warmedSession(() => {
    calls++;
  });
  const windows: SessionWindow[] = [];
  do windows.push(sessionWindow(session, WINDOW_CALLS));
  while (!windows.at(-1)?.confirmed && windows.length < MAX_SESSION_WINDOWS);

  expect({ confirmed: windows.at(-1), calls: session.calls === calls }).toEqual({
    confirmed: {
      young: 0,
      old: 0,
      collections: 0,
      heldCalls: WINDOW_CALLS + SESSION_CONFIRM_CALLS,
      confirmed: true,
    },
    calls: true,
  });
});

it("restarts a session's confirmation at a window that reads other bytes than the windows before it", () => {
  let allocating = false;
  const session = warmedSession(() => {
    if (allocating) kept = [kept.length];
  });

  const quiet = sessionWindow(session, WINDOW_CALLS);
  allocating = true;
  const churning = sessionWindow(session, WINDOW_CALLS);
  allocating = false;
  const quietAgain = sessionWindow(session, WINDOW_CALLS);

  expect(
    [quiet, churning, quietAgain].map(({ young, heldCalls }) => ({
      allocates: young >= WINDOW_CALLS,
      heldCalls,
    })),
  ).toEqual([
    { allocates: false, heldCalls: 100 },
    { allocates: true, heldCalls: 100 },
    { allocates: false, heldCalls: 100 },
  ]);
});

it("refuses a session's first allocation window before 4,000 calls have run through it, and a window that doesn't hold its stated calls", () => {
  const session = allocationSession(() => {}, {
    windowCalls: WINDOW_CALLS,
    budgetMs: BUDGET_MS,
  });
  callsThrough(session, SESSION_WARM_CALLS - 1);
  const cold = thrownWithin(() => session.startAllocationWindow());
  session.call();
  const short = thrownWithin(() => sessionWindow(session, WINDOW_CALLS - 1));

  expect([cold.message, short.message]).toEqual([
    "Error: run at least 4000 calls through the session before its first allocation window, past TurboFan's tier-up; it has run 3999",
    "Error: an allocation window of this session holds exactly 100 calls through it; this one held 99",
  ]);
});

it("throws within its time budget when a session's calls are slow, naming how many have run", () => {
  const session = allocationSession(slowCall, {
    windowCalls: WINDOW_CALLS,
    budgetMs: BUDGET_MS / 4,
  });
  const overrun = thrownWithin(() => callsThrough(session, SESSION_WARM_CALLS));

  expect({
    message: overrun.message,
    withinBudget: overrun.ms < BUDGET_MS / 4 + OVERRUN_SLACK_MS,
  }).toEqual({
    message: expect.stringMatching(
      /^Error: allocationSession ran past its 1000 ms budget in \d+ ms, after \d+ calls through the session$/,
    ),
    withinBudget: true,
  });
});

it("refuses a test's request for V8 inlining in a project that turns inlining off", () => {
  const turnedOff =
    'inlining: "on" asks for V8 inlining, but this project turns it off with --no-turbo-inlining and --no-maglev-inlining';

  expect(() =>
    allocationWindows(() => {}, { ...FIXED_WINDOWS, windows: 1, inlining: "on" }),
  ).toThrow(turnedOff);
  expect(() => measureSteady(() => {}, { ...STEADY_WINDOWS, inlining: "on" })).toThrow(turnedOff);
  expect(() =>
    allocationSession(() => {}, { windowCalls: WINDOW_CALLS, budgetMs: BUDGET_MS, inlining: "on" }),
  ).toThrow(turnedOff);
});

it("refuses a pre-warm of fewer than 4,000 calls through the window", () => {
  const short = { windowCalls: WINDOW_CALLS, warmWindows: 39 };

  expect(() => allocationWindows(() => {}, { ...short, windows: 1 })).toThrow(
    "pre-warm at least 4000 calls through the window, past TurboFan's tier-up; 39 windows of 100 calls is 3900",
  );
  expect(() =>
    measureSteady(() => {}, { ...short, maxWindows: MAX_WINDOWS, budgetMs: BUDGET_MS }),
  ).toThrow(
    "pre-warm at least 4000 calls through the window, past TurboFan's tier-up; 39 windows of 100 calls is 3900",
  );
});
