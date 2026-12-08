import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import {
  allocationWindows,
  COLLECTS_ON_THE_MAIN_THREAD,
  INLINED_PROJECT_MARKER,
  measureSteady,
  TIERS_UP_WITHIN_THE_WARM_UP,
} from "./allocation.ts";

const LONG_MEASUREMENT_WINDOWS = 4_000;
const WINDOW_CALLS = 100;
const WARM_WINDOWS = 40;
const MAX_WINDOWS = 64;
const BUDGET_MS = 4_000;
const BENCH_WINDOWS = 5;
const SHORT = { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS };

afterEach(() => {
  vi.unstubAllEnvs();
});

it("refuses to measure in a project that doesn't turn V8 inlining off, unless the test asks for inlining", () => {
  const missing = "run the allocation tests with --no-turbo-inlining and --no-maglev-inlining";

  expect(() => allocationWindows(() => {}, { ...SHORT, windows: 1 })).toThrow(missing);
  expect(() =>
    measureSteady(() => {}, { ...SHORT, maxWindows: MAX_WINDOWS, budgetMs: BUDGET_MS }),
  ).toThrow(missing);
});

it("refuses a test's request for V8 inlining outside a project whose config marks it as measuring with inlining", () => {
  vi.stubEnv(INLINED_PROJECT_MARKER, "");
  const unmarked = `inlining: "on" is only for a bench run by node outside Vitest, or a Vitest project that sets ${INLINED_PROJECT_MARKER}=on, as @brr/config's config-inlined does`;

  expect(() => allocationWindows(() => {}, { ...SHORT, windows: 1, inlining: "on" })).toThrow(
    unmarked,
  );
  expect(() =>
    measureSteady(() => {}, {
      ...SHORT,
      maxWindows: MAX_WINDOWS,
      budgetMs: BUDGET_MS,
      inlining: "on",
    }),
  ).toThrow(unmarked);
});

it("reads 0 bytes in both generations in every one of 4,000 windows of one measurement with V8 inlining, because the probe reads its empty window's cost only after its bracket reaches its last tier", () => {
  let calls = 0;

  const windows = allocationWindows(
    () => {
      calls++;
    },
    { ...SHORT, windows: LONG_MEASUREMENT_WINDOWS, inlining: "on" },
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

function benchRun(env: NodeJS.ProcessEnv) {
  const probe = fileURLToPath(new URL("./allocation.ts", import.meta.url));
  const bench = `import { allocationWindows } from ${JSON.stringify(probe)};
process.stdout.write(JSON.stringify(allocationWindows(() => {}, ${JSON.stringify({ ...SHORT, windows: BENCH_WINDOWS, inlining: "on" })})));`;
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [
      "--expose-gc",
      "--no-concurrent-recompilation",
      ...TIERS_UP_WITHIN_THE_WARM_UP,
      COLLECTS_ON_THE_MAIN_THREAD,
      "--input-type=module",
      "--eval",
      bench,
    ],
    { env, encoding: "utf8" },
  );
  return {
    status,
    windows: stdout === "" ? null : JSON.parse(stdout),
    refused: stderr.includes("is only for a bench run by node outside Vitest"),
  };
}

it("measures with V8 inlining in a bench that node runs outside Vitest, and refuses it in an unmarked Vitest process", () => {
  const { VITEST: _vitest, [INLINED_PROJECT_MARKER]: _marker, ...outside } = process.env;
  const empty = { young: 0, old: 0, collections: 0 };

  expect({
    bench: benchRun(outside),
    underVitest: benchRun({ ...outside, VITEST: "true" }),
  }).toEqual({
    bench: {
      status: 0,
      windows: Array.from({ length: BENCH_WINDOWS }, () => empty),
      refused: false,
    },
    underVitest: { status: 1, windows: null, refused: true },
  });
});
