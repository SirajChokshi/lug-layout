import { youngAllocatedBy } from "./young-allocation.test-support.ts";

export interface SteadyWindows {
  readonly windowCalls: number;
  readonly maxWindows: number;
}

function nothing(): void {}

function probeOverhead(maxWindows: number): number {
  const readings: number[] = [];
  let previous = Number.NaN;
  for (let window = 0; window < maxWindows; window++) {
    const { bytes, collections } = youngAllocatedBy(nothing);
    readings.push(bytes);
    if (collections === 0 && bytes === previous) return bytes;
    previous = collections === 0 ? bytes : Number.NaN;
  }
  throw new Error(
    `the probe's own allocation never read the same twice within ${maxWindows} empty windows: ${readings.join(", ")}`,
  );
}

interface SteadyReading {
  readonly perCall: number | null;
  readonly overhead: number;
  readonly readings: ReadonlyArray<string>;
}

function steadyReading(run: () => void, { windowCalls, maxWindows }: SteadyWindows): SteadyReading {
  const overhead = probeOverhead(maxWindows);
  const readings: string[] = [];
  let previous = Number.NaN;
  let settledPerCall = Number.NaN;
  for (let window = 0; window < maxWindows; window++) {
    const { bytes, collections } = youngAllocatedBy(() => {
      for (let call = 0; call < windowCalls; call++) run();
    });
    const allocated = bytes - overhead;
    readings.push(collections === 0 ? `${allocated}` : `${allocated} (${collections} collections)`);
    const quiet = collections === 0 && allocated >= 0;
    if (!quiet || allocated !== previous) {
      previous = quiet ? allocated : Number.NaN;
      continue;
    }
    previous = Number.NaN;
    const perCall = allocated / windowCalls;
    if (Math.round(perCall) === Math.round(settledPerCall)) return { perCall, overhead, readings };
    settledPerCall = perCall;
  }
  return { perCall: null, overhead, readings };
}

export function measureSteady(run: () => void, windows: SteadyWindows): number {
  const { perCall, overhead, readings } = steadyReading(run, windows);
  if (perCall !== null) return perCall;
  throw new Error(
    `no two settled readings of ${windows.windowCalls} calls agreed within ${windows.maxWindows} windows; bytes per window beyond the probe's own ${overhead}: ${readings.join(", ")}`,
  );
}

export interface AgreedReadings extends SteadyWindows {
  readonly agreeing: number;
  readonly maxReadings: number;
}

export function measureAgreed(
  run: () => void,
  { agreeing, maxReadings, ...windows }: AgreedReadings,
): number {
  const readings: string[] = [];
  let streak = 0;
  let previous: number | null = null;
  for (let reading = 0; reading < maxReadings; reading++) {
    const { perCall, overhead } = steadyReading(run, windows);
    readings.push(perCall === null ? `unsettled beyond a probe of ${overhead}` : `${perCall}`);
    streak = perCall !== null && perCall === previous ? streak + 1 : 1;
    previous = perCall;
    if (perCall !== null && streak === agreeing) return perCall;
  }
  throw new Error(
    `no ${agreeing} settled readings in a row agreed within ${maxReadings}: ${readings.join(", ")}`,
  );
}
