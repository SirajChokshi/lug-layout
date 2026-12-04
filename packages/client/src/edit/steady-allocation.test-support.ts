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

export function measureSteady(run: () => void, { windowCalls, maxWindows }: SteadyWindows): number {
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
    if (Math.round(perCall) === Math.round(settledPerCall)) return perCall;
    settledPerCall = perCall;
  }
  throw new Error(
    `no two settled readings of ${windowCalls} calls agreed within ${maxWindows} windows; bytes per window beyond the probe's own ${overhead}: ${readings.join(", ")}`,
  );
}
