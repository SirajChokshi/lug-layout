import { youngAllocatedBy } from "./young-allocation.test-support.ts";

export interface SteadyWindows {
  readonly windowCalls: number;
  readonly maxWindows: number;
}

export function measureSteady(run: () => void, { windowCalls, maxWindows }: SteadyWindows): number {
  const readings: string[] = [];
  let previous = Number.NaN;
  for (let window = 0; window < maxWindows; window++) {
    const { bytes, collections } = youngAllocatedBy(() => {
      for (let call = 0; call < windowCalls; call++) run();
    });
    readings.push(collections === 0 ? `${bytes}` : `${bytes} (${collections} collections)`);
    if (collections > 0 || bytes < 0) continue;
    const perCall = bytes / windowCalls;
    if (perCall === previous) return perCall;
    previous = perCall;
  }
  throw new Error(
    `no two quiet windows of ${windowCalls} calls read the same within ${maxWindows} windows; young-generation bytes per window: ${readings.join(", ")}`,
  );
}
