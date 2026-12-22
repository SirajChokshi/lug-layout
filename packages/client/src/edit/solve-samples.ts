export interface TrackSolveStats {
  readonly samples: number;
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly maxMs: number;
}

const SOLVE_SAMPLE_CAP = 1024;
const MEDIAN = 0.5;
const P95 = 0.95;

function firstAtLeastSlot(sorted: Float64Array, ring: Float64Array, slot: number): number {
  const value = ring[slot] ?? Number.POSITIVE_INFINITY;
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
  private stale = false;
  private liveView: TrackSolveStats | null = null;

  push(ms: number): void {
    const slot = this.next;
    const evictedAt = firstAtLeastSlot(this.sorted, this.ring, slot);
    this.ring[slot] = ms;
    this.shiftInto(evictedAt, firstAtLeastSlot(this.sorted, this.ring, slot), ms);
    this.next = (slot + 1) % SOLVE_SAMPLE_CAP;
    if (this.count < SOLVE_SAMPLE_CAP) this.count++;
    this.stale = true;
  }

  stats(): TrackSolveStats | null {
    if (this.stale) {
      this.stale = false;
      this.current = {
        samples: this.count,
        medianMs: this.at(MEDIAN),
        p95Ms: this.at(P95),
        maxMs: this.sorted[this.count - 1] ?? 0,
      };
    }
    return this.current;
  }

  live(): TrackSolveStats | null {
    if (this.count === 0) return null;
    this.liveView ??= new LiveSolveStats(this);
    return this.liveView;
  }

  sampleCount(): number {
    return this.count;
  }

  quantileMs(quantile: number): number {
    return this.at(quantile);
  }

  longestMs(): number {
    return this.sorted[this.count - 1] ?? 0;
  }

  private shiftInto(evictedAt: number, into: number, ms: number): void {
    const sorted = this.sorted;
    if (into <= evictedAt) {
      sorted.copyWithin(into + 1, into, evictedAt);
      sorted[into] = ms;
    } else {
      sorted.copyWithin(evictedAt, evictedAt + 1, into);
      sorted[into - 1] = ms;
    }
  }

  private at(quantile: number): number {
    return this.sorted[Math.min(this.count - 1, Math.floor(quantile * this.count))] ?? 0;
  }
}

class LiveSolveStats implements TrackSolveStats {
  constructor(private readonly source: SolveSamples) {}

  get samples(): number {
    return this.source.sampleCount();
  }

  get medianMs(): number {
    return this.source.quantileMs(MEDIAN);
  }

  get p95Ms(): number {
    return this.source.quantileMs(P95);
  }

  get maxMs(): number {
    return this.source.longestMs();
  }
}
