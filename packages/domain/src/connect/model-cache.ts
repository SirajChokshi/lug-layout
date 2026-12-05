import type { ModelConnectors } from "./model-connectors.ts";

export const MODEL_CACHE_CONNECTORS = 2 ** 16;
export const MODEL_CACHE_MODELS = 64;
const TICK_LIMIT = 2 ** 30;
const NO_TICK = Number.POSITIVE_INFINITY;

export class ModelCache<T> {
  private readonly entries = new Map<ModelConnectors, T>();
  private readonly used = new Map<ModelConnectors, number>();
  private pinned: ReadonlySet<ModelConnectors> = new Set();
  private connectors = 0;
  private tick = 0;

  constructor(
    private readonly maxConnectors: number,
    private readonly maxModels: number,
  ) {}

  get(model: ModelConnectors): T | undefined {
    const entry = this.entries.get(model);
    if (entry === undefined) return undefined;
    this.used.set(model, this.nextTick());
    return entry;
  }

  pin(models: ReadonlySet<ModelConnectors>): void {
    this.pinned = models;
  }

  set(model: ModelConnectors, entry: T): void {
    if (model.transient) return;
    if (this.entries.has(model)) this.connectors -= model.count;
    this.entries.set(model, entry);
    this.used.set(model, this.nextTick());
    this.connectors += model.count;
    while (this.connectors > this.maxConnectors || this.entries.size > this.maxModels) {
      const oldest = this.leastRecent(model);
      if (oldest === null) return;
      this.entries.delete(oldest);
      this.used.delete(oldest);
      this.connectors -= oldest.count;
    }
  }

  private leastRecent(kept: ModelConnectors): ModelConnectors | null {
    let oldest: ModelConnectors | null = null;
    let oldestTick = NO_TICK;
    for (const [model, tick] of this.used) {
      if (model === kept || this.pinned.has(model) || tick >= oldestTick) continue;
      oldest = model;
      oldestTick = tick;
    }
    return oldest;
  }

  private nextTick(): number {
    if (this.tick === TICK_LIMIT) this.renumber();
    return this.tick++;
  }

  private renumber(): void {
    const order = [...this.used].toSorted(([, a], [, b]) => a - b);
    this.tick = 0;
    for (const [model] of order) this.used.set(model, this.tick++);
  }
}
