import { expect, it } from "vitest";
import { runSeed } from "./plan-sync.test-support.ts";

const SWEEP_TIMEOUT_MS = 120_000;

export function sweepSeeds(first: number): void {
  it(
    `matches today's full recompute after every edit for seeds ${first}–${first + 1}, with every mandatory case hit`,
    () => {
      const results = [runSeed(first), runSeed(first + 1)];
      expect(results.flatMap((r) => r.mismatches)).toEqual([]);
      expect(results.flatMap((r) => r.missed)).toEqual([]);
    },
    SWEEP_TIMEOUT_MS,
  );
}
