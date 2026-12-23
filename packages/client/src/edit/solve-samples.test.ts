import { expect, it } from "vitest";
import { SolveSamples, type TrackSolveStats } from "./solve-samples.ts";

const EIGHTHS = 8;
const STRIDE = 37;
const WRAP = 1024;
const SPREAD = 7;

const TIE_SOLVES = 6_000;
const LAST_SOLVES = 1024;
const PHASE_SOLVES = 700;
const TIE_MS = [2.25, 3.5, 5.75, 8.125];
const MEDIAN_CUTS = [0.4, 0.5, 0.53, 0.5];
const P95_CUTS = [0.93, 0.95, 0.97, 0.95];
const TIED_SHARE = 0.8;
const DISTINCT_STEPS = 1000;
const DISTINCT_SCALE = 4096;
const SEED = 20_261_204;
const LCG_MULTIPLIER = 1_664_525;
const LCG_INCREMENT = 1_013_904_223;
const UINT32_RANGE = 2 ** 32;
const MEDIAN = 0.5;
const P95 = 0.95;

function solveMs(i: number): number {
  return ((i * STRIDE) % WRAP) + WRAP * Math.floor(i / WRAP) + (i % SPREAD) / EIGHTHS;
}

function tieHeavyMs(count: number): number[] {
  let state = SEED;
  const solves: number[] = [];
  for (let i = 0; i < count; i++) {
    state = (Math.imul(state, LCG_MULTIPLIER) + LCG_INCREMENT) >>> 0;
    const draw = state / UINT32_RANGE;
    const phase = Math.floor(i / PHASE_SOLVES) % MEDIAN_CUTS.length;
    const medianCut = MEDIAN_CUTS[phase] ?? MEDIAN;
    const p95Cut = P95_CUTS[phase] ?? P95;
    const tier = draw < medianCut ? 0 : draw < (medianCut + p95Cut) / 2 ? 1 : draw < p95Cut ? 2 : 3;
    state = (Math.imul(state, LCG_MULTIPLIER) + LCG_INCREMENT) >>> 0;
    const tied = state / UINT32_RANGE < TIED_SHARE;
    const distinct = ((i % DISTINCT_STEPS) + 1) / DISTINCT_SCALE;
    solves.push((TIE_MS[tier] ?? 0) - (tied ? 0 : distinct));
  }
  return solves;
}

function statsOfLast(solves: ReadonlyArray<number>): TrackSolveStats {
  const last = Float64Array.from(solves.slice(-LAST_SOLVES)).toSorted();
  const count = last.length;
  const at = (quantile: number): number =>
    last[Math.min(count - 1, Math.floor(quantile * count))] ?? 0;
  return { samples: count, medianMs: at(MEDIAN), p95Ms: at(P95), maxMs: last[count - 1] ?? 0 };
}

function copied(live: TrackSolveStats | null): TrackSolveStats | null {
  if (live === null) return null;
  return {
    samples: live.samples,
    medianMs: live.medianMs,
    p95Ms: live.p95Ms,
    maxMs: live.maxMs,
  };
}

it("reports the median, p95 and max of every solve up to 1,024, then of the last 1,024", () => {
  const samples = new SolveSamples();
  expect(samples.live()).toBeNull();
  const after = new Map<number, unknown>();
  for (let i = 0; i < 1500; i++) {
    samples.push(solveMs(i));
    if (i === 4 || i === 1023 || i === 1499) after.set(i + 1, copied(samples.live()));
  }
  expect(after.get(5)).toEqual({ samples: 5, medianMs: 74.25, p95Ms: 148.5, maxMs: 148.5 });
  expect(after.get(1024)).toEqual({
    samples: 1024,
    medianMs: 512.125,
    p95Ms: 972.375,
    maxMs: 1023.75,
  });
  expect(after.get(1500)).toEqual({
    samples: 1024,
    medianMs: 954.5,
    p95Ms: 1936.625,
    maxMs: 2047.125,
  });
});

it("reports what sorting the last 1,024 solves afresh reports, after each of 6,000 solves, most tied on four values whose runs move across the median and the p95 and the rest each distinct", () => {
  const samples = new SolveSamples();
  const solves: number[] = [];
  const differing: Array<{ solve: number; kept: TrackSolveStats | null; sorted: TrackSolveStats }> =
    [];
  const medians = new Set<number>();
  const p95s = new Set<number>();
  for (const ms of tieHeavyMs(TIE_SOLVES)) {
    samples.push(ms);
    solves.push(ms);
    const kept = copied(samples.live());
    const sorted = statsOfLast(solves);
    if (JSON.stringify(kept) !== JSON.stringify(sorted)) {
      differing.push({ solve: solves.length, kept, sorted });
    }
    if (solves.length >= LAST_SOLVES) {
      medians.add(sorted.medianMs);
      p95s.add(sorted.p95Ms);
    }
  }

  expect({ differing: differing.length, first: differing.slice(0, 3) }).toEqual({
    differing: 0,
    first: [],
  });
  expect({
    tiedMedians: TIE_MS.filter((ms) => medians.has(ms)),
    tiedP95s: TIE_MS.filter((ms) => p95s.has(ms)),
  }).toEqual({ tiedMedians: [2.25, 3.5], tiedP95s: [5.75, 8.125] });
});
