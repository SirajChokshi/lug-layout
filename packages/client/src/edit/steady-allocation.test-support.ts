import { youngAllocatedBy } from "./young-allocation.test-support.ts";

export interface SteadyWindows {
  readonly windowCalls: number;
  readonly maxWindows: number;
}

export function measureSteady(run: () => void, { windowCalls, maxWindows }: SteadyWindows): number {
  const readings: string[] = [];
  let previous = Number.NaN;
  let settledPerCall = Number.NaN;
  for (let window = 0; window < maxWindows; window++) {
    const { bytes, collections } = youngAllocatedBy(() => {
      for (let call = 0; call < windowCalls; call++) run();
    });
    readings.push(collections === 0 ? `${bytes}` : `${bytes} (${collections} collections)`);
    if (collections > 0 || bytes < 0 || bytes !== previous) {
      previous = collections > 0 || bytes < 0 ? Number.NaN : bytes;
      continue;
    }
    previous = Number.NaN;
    const perCall = bytes / windowCalls;
    if (Math.round(perCall) === Math.round(settledPerCall)) return perCall;
    settledPerCall = perCall;
  }
  throw new Error(
    `no two settled readings of ${windowCalls} calls agreed within ${maxWindows} windows; young-generation bytes per window: ${readings.join(", ")}`,
  );
}
