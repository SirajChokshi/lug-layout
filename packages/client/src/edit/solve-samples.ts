export interface TrackSolveStats {
  readonly samples: number;
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly maxMs: number;
}

const SOLVE_SAMPLE_CAP = 1024;
const MEDIAN = 0.5;
const P95 = 0.95;

function firstAtLeast(sorted: Float64Array, value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if ((sorted[mid] ?? Number.POSITIVE_INFINITY) < value) low = mid + 1;
    else high = mid;
  }
  return low;
}

export class SolveSamples {
  private readonly ring = new Float64Array(SOLVE_SAMPLE_CAP).fill(Number.POSITIVE_INFINITY);
  private readonly sorted = new Float64Array(SOLVE_SAMPLE_CAP).fill(Number.POSITIVE_INFINITY);
  private next = 0;
  private count = 0;
  private current: TrackSolveStats | null = null;

  push(ms: number): void {
    const evicted = this.ring[this.next] ?? Number.POSITIVE_INFINITY;
    this.ring[this.next] = ms;
    this.next = (this.next + 1) % SOLVE_SAMPLE_CAP;
    if (this.count < SOLVE_SAMPLE_CAP) this.count++;
    this.replaceSorted(evicted, ms);
    this.current = {
      samples: this.count,
      medianMs: this.at(MEDIAN),
      p95Ms: this.at(P95),
      maxMs: this.sorted[this.count - 1] ?? 0,
    };
  }

  stats(): TrackSolveStats | null {
    return this.current;
  }

  private replaceSorted(evicted: number, ms: number): void {
    const sorted = this.sorted;
    const out = firstAtLeast(sorted, evicted);
    const into = firstAtLeast(sorted, ms);
    if (into <= out) {
      sorted.copyWithin(into + 1, into, out);
      sorted[into] = ms;
    } else {
      sorted.copyWithin(out, out + 1, into);
      sorted[into - 1] = ms;
    }
  }

  private at(quantile: number): number {
    return this.sorted[Math.min(this.count - 1, Math.floor(quantile * this.count))] ?? 0;
  }
}
