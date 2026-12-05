import { afterEach, expect, it, vi } from "vitest";
import {
  allocationWindows,
  INLINED_PROJECT_MARKER,
  measureSteady,
  type HeapAllocation,
} from "./allocation.ts";

const LONG_MEASUREMENT_WINDOWS = 4_000;
const WINDOW_CALLS = 100;
const WARM_WINDOWS = 40;
const MAX_WINDOWS = 64;
const HELD_FOR_WINDOWS = 5;
const SHORT = { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS };

afterEach(() => {
  vi.unstubAllEnvs();
});

function readingsHeldFor(windows: ReadonlyArray<HeapAllocation>, run: number) {
  const held = new Map<string, HeapAllocation>();
  let repeats = 0;
  windows.forEach((reading, window) => {
    const previous = windows[window - 1];
    const same =
      previous !== undefined &&
      previous.young === reading.young &&
      previous.old === reading.old &&
      previous.collections === reading.collections;
    repeats = same ? repeats + 1 : 1;
    if (repeats >= run) held.set(`${reading.young}/${reading.old}/${reading.collections}`, reading);
  });
  return [...held.values()];
}

it("refuses to measure in a project that doesn't turn V8 inlining off, unless the test asks for inlining", () => {
  const missing = "run the allocation tests with --no-turbo-inlining and --no-maglev-inlining";

  expect(() => allocationWindows(() => {}, { ...SHORT, windows: 1 })).toThrow(missing);
  expect(() =>
    measureSteady(() => {}, { ...SHORT, maxWindows: MAX_WINDOWS, budgetMs: 60_000 }),
  ).toThrow(missing);
});

it("refuses a test's request for V8 inlining outside a project whose config marks it as measuring with inlining", () => {
  vi.stubEnv(INLINED_PROJECT_MARKER, "");
  const unmarked = `inlining: "on" is only for a Vitest project that sets ${INLINED_PROJECT_MARKER}=on, as @brr/config's config-inlined does`;

  expect(() => allocationWindows(() => {}, { ...SHORT, windows: 1, inlining: "on" })).toThrow(
    unmarked,
  );
  expect(() =>
    measureSteady(() => {}, {
      ...SHORT,
      maxWindows: MAX_WINDOWS,
      budgetMs: 60_000,
      inlining: "on",
    }),
  ).toThrow(unmarked);
});

it("holds no reading but 0 in both generations for five windows running, across 4,000 windows of one measurement with V8 inlining, long after its own reading of the empty window's cost", () => {
  let calls = 0;

  const windows = allocationWindows(
    () => {
      calls++;
    },
    { ...SHORT, windows: LONG_MEASUREMENT_WINDOWS, inlining: "on" },
  );

  expect({ held: readingsHeldFor(windows, HELD_FOR_WINDOWS), calls: calls > 0 }).toEqual({
    held: [{ young: 0, old: 0, collections: 0 }],
    calls: true,
  });
});
