import { GCProfiler, getHeapSpaceStatistics, type HeapSpaceStatistics } from "node:v8";

const YOUNG_SPACES: ReadonlySet<string> = new Set(["new_space", "new_large_object_space"]);
const OLD_SPACES: ReadonlySet<string> = new Set(["old_space", "large_object_space"]);
const COMPILED_CODE_SPACES: ReadonlySet<string> = new Set([
  "code_space",
  "code_large_object_space",
  "trusted_space",
  "trusted_large_object_space",
]);
const OVERHEAD_PROBE_WINDOWS = 64;
const MEASURING_WARM_BRACKETS = 4_000;
const WINDOW_WARM_CALLS = 4_000;
export const MIN_WARM_CALLS = 4_000;
const DEFAULT_CONFIRM_CALLS = 60_000;
const SETTLING_WINDOWS = 64;
const SETTLED_REPEATS = 4;
const CONFIRMATION_ROUNDS = 8;
const INLINING_OFF: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];
const COMPILES_ON_THE_MAIN_THREAD = "--no-concurrent-recompilation";
export const COLLECTS_ON_THE_MAIN_THREAD = "--single-threaded-gc";
export const TIERS_UP_WITHIN_THE_WARM_UP: ReadonlyArray<string> = [
  "--invocation-count-for-turbofan=300",
  "--invocation-count-for-maglev=40",
  "--minimum-invocations-after-ic-update=50",
];
export const INLINED_PROJECT_MARKER = "BRR_ALLOCATION_INLINING";
const NO_READINGS: ReadonlyArray<string> = [];
const REPORTED_READINGS = 64;
const NO_OVERHEAD = { young: 0, old: 0 };
const HEAP_BYTES_PER_COMPILED_BYTE = 4;
const MEASURED_SPACES: ReadonlyArray<string> = [
  ...YOUNG_SPACES,
  ...OLD_SPACES,
  ...COMPILED_CODE_SPACES,
];

type Inlining = "off" | "on";

export interface HeapAllocation {
  readonly young: number;
  readonly old: number;
  readonly collections: number;
}

export interface AllocationWindows {
  readonly windowCalls: number;
  readonly warmWindows: number;
  readonly windows: number;
  readonly confirmCalls?: number;
  readonly inlining?: Inlining;
}

export interface SteadyWindows {
  readonly windowCalls: number;
  readonly warmWindows: number;
  readonly maxWindows: number;
  readonly budgetMs: number;
  readonly confirmCalls?: number;
  readonly inlining?: Inlining;
}

export interface PerCallAllocation {
  readonly young: number;
  readonly old: number;
}

export interface SessionWindows {
  readonly windowCalls: number;
  readonly budgetMs: number;
  readonly confirmCalls?: number;
  readonly inlining?: Inlining;
}

export interface SessionWindow extends HeapAllocation {
  readonly heldCalls: number;
  readonly confirmed: boolean;
}

export interface AllocationSession {
  readonly calls: number;
  call(): void;
  startAllocationWindow(): () => SessionWindow;
}

interface Generations {
  readonly young: number;
  readonly old: number;
}

interface SpaceBytes extends Generations {
  readonly code: number;
}

interface WindowReading extends HeapAllocation {
  readonly compiled: boolean;
  readonly codeBytes: number;
}

interface Budget {
  readonly measurement: string;
  readonly budgetMs: number;
  readonly startedMs: number;
}

function liveSpaces(): SpaceBytes {
  let young = 0;
  let old = 0;
  let code = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (YOUNG_SPACES.has(space.space_name)) young += space.space_used_size;
    else if (OLD_SPACES.has(space.space_name)) old += space.space_used_size;
    else if (COMPILED_CODE_SPACES.has(space.space_name)) code += space.space_used_size;
  }
  return { young, old, code };
}

function spacesAt(spaces: ReadonlyArray<HeapSpaceStatistics>): SpaceBytes {
  let young = 0;
  let old = 0;
  let code = 0;
  for (const space of spaces) {
    if (YOUNG_SPACES.has(space.spaceName)) young += space.spaceUsedSize;
    else if (OLD_SPACES.has(space.spaceName)) old += space.spaceUsedSize;
    else if (COMPILED_CODE_SPACES.has(space.spaceName)) code += space.spaceUsedSize;
  }
  return { young, old, code };
}

function collectGarbage(type: "minor" | "major"): void {
  const collect = globalThis.gc;
  if (!collect) throw new Error("run the allocation tests with --expose-gc");
  collect({ type });
}

function bracketStart(): () => WindowReading {
  const profiler = new GCProfiler();
  profiler.start();
  const before = liveSpaces();
  return () => {
    const after = liveSpaces();
    const { statistics } = profiler.stop();
    let young = 0;
    let old = 0;
    let code = 0;
    let segmentStart = before;
    for (const collection of statistics) {
      const atCollection = spacesAt(collection.beforeGC.heapSpaceStatistics);
      young += atCollection.young - segmentStart.young;
      old += atCollection.old - segmentStart.old;
      code += atCollection.code - segmentStart.code;
      segmentStart = spacesAt(collection.afterGC.heapSpaceStatistics);
    }
    return {
      young: young + after.young - segmentStart.young,
      old: old + after.old - segmentStart.old,
      collections: statistics.length,
      compiled: code + after.code - segmentStart.code > 0,
      codeBytes: code + after.code - segmentStart.code,
    };
  };
}

type Window = (calls: number) => void;

function allocatedBy(window: Window, calls: number): WindowReading {
  const stop = bracketStart();
  window(calls);
  return stop();
}

function describe({ young, old, collections }: HeapAllocation): string {
  const bytes = `${young} young + ${old} old`;
  return collections === 0 ? bytes : `${bytes} (${collections} collections)`;
}

function windowBytes(readings: ReadonlyArray<string>): string {
  const reported =
    readings.length <= REPORTED_READINGS
      ? ""
      : `, the last ${REPORTED_READINGS} of ${readings.length}`;
  return `bytes per window beyond the probe's own${reported}: ${readings.slice(-REPORTED_READINGS).join(", ")}`;
}

function budgetFor(measurement: string, budgetMs: number): Budget {
  return { measurement, budgetMs, startedMs: performance.now() };
}

function withinBudget(
  budget: Budget | null,
  done: number,
  of: number | null,
  stage: string,
  readings: ReadonlyArray<string> = NO_READINGS,
): void {
  if (!budget) return;
  const elapsedMs = performance.now() - budget.startedMs;
  if (elapsedMs <= budget.budgetMs) return;
  const progress = of === null ? `${done} ${stage}` : `${done} of ${of} ${stage}`;
  const bytes = readings.length === 0 ? "" : `; ${windowBytes(readings)}`;
  throw new Error(
    `${budget.measurement} ran past its ${budget.budgetMs} ms budget in ${Math.round(elapsedMs)} ms, after ${progress}${bytes}`,
  );
}

function nothing(): void {}

function nothingElse(): void {}

type EmptyBracket = () => HeapAllocation;

const EMPTY_WINDOWS: readonly [EmptyBracket, EmptyBracket] = [
  () => allocatedBy(nothing, 0),
  () => allocatedBy(nothingElse, 0),
];

function probeOverhead(
  maxWindows: number,
  budget: Budget | null,
  [empty, otherEmpty]: readonly [EmptyBracket, EmptyBracket],
): Generations {
  for (let bracket = 0; bracket < MEASURING_WARM_BRACKETS; bracket += 2) {
    empty();
    otherEmpty();
    withinBudget(budget, bracket + 2, MEASURING_WARM_BRACKETS, "warm-up brackets of the probe");
  }
  const readings: string[] = [];
  let previous: HeapAllocation | null = null;
  for (let window = 0; window < maxWindows; window++) {
    collectGarbage("minor");
    const reading = empty();
    readings.push(describe(reading));
    withinBudget(budget, window + 1, maxWindows, "empty windows reading the probe's own bytes");
    const quiet = reading.collections === 0;
    if (quiet && previous && reading.young === previous.young && reading.old === previous.old) {
      return { young: reading.young, old: reading.old };
    }
    previous = quiet ? reading : null;
  }
  throw new Error(
    `the probe's own allocation never read the same twice within ${maxWindows} empty windows: ${readings.join(", ")}`,
  );
}

function runsOutsideVitest(): boolean {
  return process.env["VITEST"] === undefined;
}

function requireHeapSpaces(): void {
  const present = new Set(getHeapSpaceStatistics().map((space) => space.space_name));
  const missing = MEASURED_SPACES.filter((name) => !present.has(name));
  if (missing.length > 0) {
    throw new Error(
      `this V8 has no heap space named ${missing.join(" or ")}, so its bytes would read as 0`,
    );
  }
}

function requireMeasuringFlags(inlining: Inlining): void {
  if (!globalThis.gc) throw new Error("run the allocation tests with --expose-gc");
  const present = INLINING_OFF.filter((flag) => process.execArgv.includes(flag));
  const missing = [
    ...(inlining === "off" ? INLINING_OFF.filter((flag) => !present.includes(flag)) : []),
    ...(process.execArgv.includes(COMPILES_ON_THE_MAIN_THREAD)
      ? []
      : [COMPILES_ON_THE_MAIN_THREAD]),
    ...TIERS_UP_WITHIN_THE_WARM_UP.filter((flag) => !process.execArgv.includes(flag)),
    ...(process.execArgv.includes(COLLECTS_ON_THE_MAIN_THREAD)
      ? []
      : [COLLECTS_ON_THE_MAIN_THREAD]),
  ];
  if (missing.length > 0) throw new Error(`run the allocation tests with ${missing.join(" and ")}`);
  if (inlining === "off") return;
  if (present.length > 0) {
    throw new Error(
      `inlining: "on" asks for V8 inlining, but this project turns it off with ${present.join(" and ")}`,
    );
  }
  if (runsOutsideVitest() || process.env[INLINED_PROJECT_MARKER] === "on") return;
  throw new Error(
    `inlining: "on" is only for a bench run by node outside Vitest, or a Vitest project that sets ${INLINED_PROJECT_MARKER}=on, as @brr/config's config-inlined does`,
  );
}

function requireWarmCalls(windowCalls: number, warmWindows: number): void {
  if (warmWindows * windowCalls >= MIN_WARM_CALLS) return;
  throw new Error(
    `pre-warm at least ${MIN_WARM_CALLS} calls through the window, past TurboFan's tier-up; ${warmWindows} windows of ${windowCalls} calls is ${warmWindows * windowCalls}`,
  );
}

function windowOf(run: () => void): Window {
  return (calls) => {
    for (let call = 0; call < calls; call++) run();
  };
}

function warmedWindow(
  run: () => void,
  windowCalls: number,
  warmWindows: number,
  budget: Budget | null,
): Window {
  const window = windowOf(run);
  for (let call = 0; call < WINDOW_WARM_CALLS; call++) {
    window(1);
    withinBudget(budget, call + 1, WINDOW_WARM_CALLS, "single warm-up calls through the window");
  }
  for (let warm = 0; warm < warmWindows; warm++) {
    window(windowCalls);
    withinBudget(budget, warm + 1, warmWindows, "pre-warm windows");
  }
  return window;
}

function beyondOverhead(
  { young, old, collections }: HeapAllocation,
  overhead: Generations,
): HeapAllocation {
  return { young: young - overhead.young, old: old - overhead.old, collections };
}

function measuredWindow(window: Window, calls: number, overhead: Generations): HeapAllocation {
  collectGarbage("minor");
  return beyondOverhead(allocatedBy(window, calls), overhead);
}

function measuredReading(window: Window, calls: number, overhead: Generations): WindowReading {
  collectGarbage("minor");
  const reading = allocatedBy(window, calls);
  return {
    ...beyondOverhead(reading, overhead),
    compiled: reading.compiled,
    codeBytes: reading.codeBytes,
  };
}

function describeReading(reading: WindowReading): string {
  return reading.compiled
    ? `${describe(reading)} (code compiled ${reading.codeBytes})`
    : describe(reading);
}

function sameQuietWindow(a: HeapAllocation, b: HeapAllocation): boolean {
  return a.collections === 0 && b.collections === 0 && a.young === b.young && a.old === b.old;
}

function perCall({ young, old }: HeapAllocation, windowCalls: number): PerCallAllocation {
  return { young: young / windowCalls, old: old / windowCalls };
}

function agreesPerCall(a: HeapAllocation, b: HeapAllocation, windowCalls: number): boolean {
  const first = perCall(a, windowCalls);
  const second = perCall(b, windowCalls);
  return (
    Math.round(first.young) === Math.round(second.young) &&
    Math.round(first.old) === Math.round(second.old)
  );
}

function readWindow(
  window: Window,
  calls: number,
  overhead: Generations,
  readings: string[],
): WindowReading {
  const reading = measuredReading(window, calls, overhead);
  readings.push(describeReading(reading));
  return reading;
}

const READING_PATTERN =
  /^(-?\d+) young \+ (-?\d+) old(?: \((\d+) collections\))?(?: \(code compiled (-?\d+)\))?$/u;

function refuseSettlingSpikes(calls: number, readings: ReadonlyArray<string>): void {
  let steadyYoung = Number.NaN;
  let steadyOld = Number.NaN;
  let lastYoung = Number.NaN;
  let lastOld = Number.NaN;
  let lastQuiet = false;
  let spiked = false;
  for (const text of readings) {
    const match = READING_PATTERN.exec(text);
    if (!match) continue;
    const young = Number(match[1]);
    const old = Number(match[2]);
    const quiet = match[3] === undefined;
    const compiled = match[4] !== undefined;
    const codeBytes = compiled ? Number(match[4]) : 0;
    const onSteady = quiet && young === steadyYoung && old === steadyOld;
    if (onSteady) {
      if (spiked) throw allocationBetweenNothingError(calls, readings);
    } else if (steadyYoung === 0 && steadyOld === 0) {
      if (
        quiet &&
        young >= 0 &&
        old >= 0 &&
        !(compiled && young + old <= HEAP_BYTES_PER_COMPILED_BYTE * codeBytes)
      ) {
        spiked = true;
      }
      if (quiet && lastQuiet && young === lastYoung && old === lastOld) {
        steadyYoung = young;
        steadyOld = old;
        spiked = false;
      }
    } else if (quiet && lastQuiet && young === lastYoung && old === lastOld) {
      steadyYoung = young;
      steadyOld = old;
      spiked = false;
    }
    lastYoung = young;
    lastOld = old;
    lastQuiet = quiet;
  }
}

function settledReading(
  window: Window,
  calls: number,
  overhead: Generations,
  readings: string[],
): HeapAllocation {
  let previous: HeapAllocation | null = null;
  let repeats = 0;
  for (let attempt = 0; attempt < SETTLING_WINDOWS; attempt++) {
    const reading = readWindow(window, calls, overhead, readings);
    repeats = previous && sameQuietWindow(previous, reading) ? repeats + 1 : 0;
    if (repeats >= SETTLED_REPEATS) return reading;
    previous = reading;
  }
  refuseSettlingSpikes(calls, readings);
  throw new Error(
    `no ${SETTLED_REPEATS + 1} windows of ${calls} calls in a row read the same within ${SETTLING_WINDOWS} windows; ${windowBytes(readings)}`,
  );
}

function firstDiffering(
  window: Window,
  calls: number,
  overhead: Generations,
  settled: HeapAllocation,
  windows: number,
  readings: string[],
): WindowReading | null {
  for (let held = 0; held < windows; held++) {
    const reading = readWindow(window, calls, overhead, readings);
    if (!sameQuietWindow(reading, settled)) return reading;
  }
  return null;
}

function allocationBetweenNothing(
  before: HeapAllocation,
  spike: WindowReading,
  after: HeapAllocation,
): boolean {
  const settledAtZero = before.young === 0 && before.old === 0;
  const compileExplainsIt =
    spike.compiled && spike.young + spike.old <= HEAP_BYTES_PER_COMPILED_BYTE * spike.codeBytes;
  const unexplained = spike.collections === 0 && !compileExplainsIt;
  return settledAtZero && unexplained && sameQuietWindow(before, after);
}

function allocationBetweenNothingError(calls: number, readings: ReadonlyArray<string>): Error {
  return new Error(
    `a window of ${calls} calls with no collection, and no compile that accounts for its bytes, broke a settled reading of 0 bytes that then came back, which is an allocation, not a change or a tier-up; ${windowBytes(readings)}`,
  );
}

function settleAndConfirm(
  window: Window,
  calls: number,
  overhead: Generations,
  confirmCalls: number,
): void {
  const confirmWindows = Math.ceil(confirmCalls / calls);
  const readings: string[] = [];
  let broken: HeapAllocation | null = null;
  let spike: WindowReading | null = null;
  for (let round = 0; round < CONFIRMATION_ROUNDS; round++) {
    const settled = settledReading(window, calls, overhead, readings);
    if (broken && spike && allocationBetweenNothing(broken, spike, settled)) {
      throw allocationBetweenNothingError(calls, readings);
    }
    const differing = firstDiffering(window, calls, overhead, settled, confirmWindows, readings);
    if (!differing) {
      refuseSettlingSpikes(calls, readings);
      return;
    }
    broken = settled;
    spike = differing;
  }
  refuseSettlingSpikes(calls, readings);
  throw new Error(
    `no settled reading of ${calls} calls held for ${confirmCalls} more calls (${confirmWindows} windows) in ${CONFIRMATION_ROUNDS} rounds; ${windowBytes(readings)}`,
  );
}

export function allocationWindows(
  run: () => void,
  {
    windowCalls,
    warmWindows,
    windows,
    confirmCalls = DEFAULT_CONFIRM_CALLS,
    inlining = "off",
  }: AllocationWindows,
): ReadonlyArray<HeapAllocation> {
  requireMeasuringFlags(inlining);
  requireHeapSpaces();
  requireWarmCalls(windowCalls, warmWindows);
  collectGarbage("major");
  const window = warmedWindow(run, windowCalls, warmWindows, null);
  const overhead = probeOverhead(OVERHEAD_PROBE_WINDOWS, null, EMPTY_WINDOWS);
  settleAndConfirm(window, windowCalls, overhead, confirmCalls);
  return Array.from({ length: windows }, () => measuredWindow(window, windowCalls, overhead));
}

export function measureSteady(
  run: () => void,
  {
    windowCalls,
    warmWindows,
    maxWindows,
    budgetMs,
    confirmCalls = DEFAULT_CONFIRM_CALLS,
    inlining = "off",
  }: SteadyWindows,
): PerCallAllocation {
  requireMeasuringFlags(inlining);
  requireHeapSpaces();
  requireWarmCalls(windowCalls, warmWindows);
  collectGarbage("major");
  const budget = budgetFor("measureSteady", budgetMs);
  const window = warmedWindow(run, windowCalls, warmWindows, budget);
  const overhead = probeOverhead(maxWindows, budget, EMPTY_WINDOWS);
  const confirmWindows = Math.ceil(confirmCalls / windowCalls);
  const readings: string[] = [];
  let previous: HeapAllocation | null = null;
  let settled: HeapAllocation | null = null;
  let steady: HeapAllocation | null = null;
  let broken: HeapAllocation | null = null;
  let spike: WindowReading | null = null;
  let confirmed = 0;
  for (let attempt = 0; attempt < maxWindows; attempt++) {
    const reading = readWindow(window, windowCalls, overhead, readings);
    withinBudget(budget, attempt + 1, maxWindows, "measured windows", readings);
    if (steady) {
      if (sameQuietWindow(reading, steady)) {
        confirmed++;
        if (confirmed >= confirmWindows) {
          refuseSettlingSpikes(windowCalls, readings);
          return perCall(steady, windowCalls);
        }
        continue;
      }
      broken = steady;
      spike = reading;
      steady = null;
      settled = null;
      confirmed = 0;
    }
    const quiet = reading.collections === 0 && reading.young >= 0 && reading.old >= 0;
    if (!quiet || !previous || !sameQuietWindow(previous, reading)) {
      previous = quiet ? reading : null;
      continue;
    }
    previous = null;
    if (!settled || !agreesPerCall(settled, reading, windowCalls)) {
      settled = reading;
      continue;
    }
    if (confirmWindows === 0) {
      refuseSettlingSpikes(windowCalls, readings);
      return perCall(reading, windowCalls);
    }
    if (broken && spike && allocationBetweenNothing(broken, spike, reading)) {
      throw allocationBetweenNothingError(windowCalls, readings);
    }
    steady = reading;
  }
  refuseSettlingSpikes(windowCalls, readings);
  throw new Error(
    `no settled reading of ${windowCalls} calls held for ${confirmCalls} more calls (${confirmWindows} windows) within ${maxWindows} windows; ${windowBytes(readings)}`,
  );
}

export function allocationSession(
  run: () => void,
  { windowCalls, budgetMs, confirmCalls = DEFAULT_CONFIRM_CALLS, inlining = "off" }: SessionWindows,
): AllocationSession {
  requireMeasuringFlags(inlining);
  requireHeapSpaces();
  collectGarbage("major");
  const budget = budgetFor("allocationSession", budgetMs);
  let calls = 0;
  let windows = 0;
  let openBracket: (() => HeapAllocation) | null = null;
  let openedAtCall = 0;
  let overhead: Generations | null = null;
  let held: HeapAllocation | null = null;
  let heldCalls = 0;
  const recorded = (reading: HeapAllocation, measuredCalls: number): SessionWindow => {
    windows++;
    if (measuredCalls !== windowCalls) {
      throw new Error(
        `an allocation window of this session holds exactly ${windowCalls} calls through it; this one held ${measuredCalls}`,
      );
    }
    withinBudget(budget, windows, null, "allocation windows");
    const quiet = reading.collections === 0;
    if (quiet && held && sameQuietWindow(held, reading)) {
      heldCalls += windowCalls;
    } else {
      held = quiet ? reading : null;
      heldCalls = quiet ? windowCalls : 0;
    }
    return { ...reading, heldCalls, confirmed: heldCalls >= windowCalls + confirmCalls };
  };
  const openWindow = (): void => {
    openedAtCall = calls;
    openBracket = bracketStart();
  };
  const stopWindow = (): SessionWindow => {
    const stop = openBracket;
    if (!stop) throw new Error("this session has no open allocation window to stop");
    const bytes = stop();
    openBracket = null;
    if (!overhead) return { ...beyondOverhead(bytes, NO_OVERHEAD), heldCalls: 0, confirmed: false };
    return recorded(beyondOverhead(bytes, overhead), calls - openedAtCall);
  };
  const emptyWindow = (): HeapAllocation => {
    openWindow();
    return stopWindow();
  };
  overhead = probeOverhead(OVERHEAD_PROBE_WINDOWS, budget, [emptyWindow, emptyWindow]);
  return {
    get calls() {
      return calls;
    },
    call() {
      run();
      calls++;
      if (!openBracket) withinBudget(budget, calls, null, "calls through the session");
    },
    startAllocationWindow() {
      if (openBracket) throw new Error("stop this session's open allocation window first");
      if (calls < MIN_WARM_CALLS) {
        throw new Error(
          `run at least ${MIN_WARM_CALLS} calls through the session before its first allocation window, past TurboFan's tier-up; it has run ${calls}`,
        );
      }
      withinBudget(budget, windows, null, "allocation windows");
      collectGarbage("minor");
      openWindow();
      return stopWindow;
    },
  };
}
