import type { FetchPriority } from "./part-bundle.ts";

export type FetchLane = "structural" | FetchPriority;

interface WaitingFetch {
  readonly path: string;
  readonly start: () => void;
}

export interface FetchPoolPolicy {
  readonly slots: number;
  readonly reservedStructuralSlots: number;
}

export const DEFAULT_FETCH_POOL_POLICY: FetchPoolPolicy = { slots: 16, reservedStructuralSlots: 1 };

const LANE_ORDER: ReadonlyArray<FetchLane> = ["structural", "high", "low"];

function otherPriority(priority: FetchPriority): FetchPriority {
  return priority === "high" ? "low" : "high";
}

function untilAborted<T>(task: () => Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    task().then(resolve, reject);
  });
}

interface StructuralDownload {
  readonly path: string;
  readonly restart: () => void;
}

export class FetchPool {
  private readonly structuralDownloads = new Set<StructuralDownload>();
  private readonly stalled = new Set<StructuralDownload>();
  private readonly stalledPaths = new Set<string>();
  private active = 0;
  private activeMeshes = 0;
  private startsSoon = false;
  private readonly waiting: Record<FetchLane, WaitingFetch[]> = {
    structural: [],
    high: [],
    low: [],
  };

  private readonly limit: number;
  private readonly meshLimit: number;

  constructor({ slots, reservedStructuralSlots }: FetchPoolPolicy) {
    if (!Number.isInteger(reservedStructuralSlots) || reservedStructuralSlots < 0) {
      throw new Error(`reservedStructuralSlots ${reservedStructuralSlots} is not a whole count`);
    }
    if (!Number.isInteger(slots) || slots <= reservedStructuralSlots) {
      throw new Error(
        `${slots} fetch slots leave none for meshes beside ${reservedStructuralSlots} reserved`,
      );
    }
    this.limit = slots;
    this.meshLimit = slots - reservedStructuralSlots;
  }

  run<T>(path: string, task: () => Promise<T>, lane: FetchLane): Promise<T> {
    return lane === "structural" ? this.structural(path, task) : this.once(path, task, lane);
  }

  noteStalled(): void {
    for (const download of this.structuralDownloads) {
      this.stalled.add(download);
      this.stalledPaths.add(download.path);
    }
  }

  restartStalled(): void {
    for (const download of this.stalled) download.restart();
    this.stalled.clear();
  }

  cacheFor(path: string): RequestCache {
    return this.stalledPaths.has(path) ? "reload" : "default";
  }

  private structural<T>(path: string, task: () => Promise<T>): Promise<T> {
    const result = Promise.withResolvers<T>();
    let attempt = new AbortController();
    const start = (): void => {
      const { signal } = attempt;
      const settle = (outcome: () => void): void => {
        if (signal.aborted) return;
        this.structuralDownloads.delete(download);
        this.stalled.delete(download);
        outcome();
      };
      this.once(path, () => untilAborted(task, signal), "structural").then(
        (value) =>
          settle(() => {
            this.stalledPaths.delete(path);
            result.resolve(value);
          }),
        (error: unknown) => settle(() => result.reject(error)),
      );
    };
    const download: StructuralDownload = {
      path,
      restart: () => {
        attempt.abort();
        attempt = new AbortController();
        start();
      },
    };
    this.structuralDownloads.add(download);
    start();
    return result.promise;
  }

  private async once<T>(path: string, task: () => Promise<T>, lane: FetchLane): Promise<T> {
    if (lane !== "low" && this.admits(lane)) this.claim(lane);
    else await new Promise<void>((start) => this.wait(lane, { path, start }));
    try {
      return await task();
    } finally {
      this.release(lane);
      this.startWaiting();
    }
  }

  setPriority(path: string, priority: FetchPriority): void {
    const from = this.waiting[otherPriority(priority)];
    for (let i = 0; i < from.length; i++) {
      const fetch = from[i];
      if (fetch?.path !== path) continue;
      from.copyWithin(i, i + 1);
      from.length -= 1;
      this.waiting[priority].push(fetch);
      return;
    }
  }

  private wait(lane: FetchLane, fetch: WaitingFetch): void {
    this.waiting[lane].push(fetch);
    if (lane !== "low" || this.startsSoon) return;
    this.startsSoon = true;
    setTimeout(() => {
      this.startsSoon = false;
      this.startWaiting();
    }, 0);
  }

  private admits(lane: FetchLane): boolean {
    return (
      this.active < this.limit && (lane === "structural" || this.activeMeshes < this.meshLimit)
    );
  }

  private claim(lane: FetchLane): void {
    this.active++;
    if (lane !== "structural") this.activeMeshes++;
  }

  private release(lane: FetchLane): void {
    this.active--;
    if (lane !== "structural") this.activeMeshes--;
  }

  private startWaiting(): void {
    for (const lane of LANE_ORDER) {
      const queue = this.waiting[lane];
      while (queue.length > 0 && this.admits(lane)) {
        const next = queue.shift();
        if (next === undefined) break;
        this.claim(lane);
        next.start();
      }
    }
  }
}
