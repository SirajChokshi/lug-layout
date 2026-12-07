import type { ModelConnectors } from "./model-connectors.ts";

export const MODEL_CACHE_CONNECTORS = 2 ** 16;
export const MODEL_CACHE_MODELS = 64;

interface CachedModel<T> {
  entry: T;
  cost: number;
  lastUse: number;
}

export class ModelCache<T> {
  private readonly entries = new Map<ModelConnectors, CachedModel<T>>();
  private pinned: ReadonlySet<ModelConnectors> = new Set();
  private charged = 0;
  private uses = 0;

  constructor(
    private readonly maxCost: number,
    private readonly maxModels: number,
  ) {}

  get(model: ModelConnectors): T | undefined {
    const cached = this.entries.get(model);
    if (cached === undefined) return undefined;
    cached.lastUse = ++this.uses;
    return cached.entry;
  }

  pin(models: ReadonlySet<ModelConnectors>): void {
    this.pinned = models;
  }

  set(model: ModelConnectors, entry: T, cost: number = model.count): void {
    if (model.transient) return;
    const cached = this.entries.get(model);
    if (cached === undefined) {
      this.entries.set(model, { entry, cost, lastUse: ++this.uses });
      this.charged += cost;
    } else {
      cached.entry = entry;
      this.charged += cost - cached.cost;
      cached.cost = cost;
      cached.lastUse = ++this.uses;
    }
    this.evictBeyondBounds(model);
  }

  recharge(model: ModelConnectors, cost: number): void {
    const cached = this.entries.get(model);
    if (cached === undefined) return;
    this.charged += cost - cached.cost;
    cached.cost = cost;
    cached.lastUse = ++this.uses;
    this.evictBeyondBounds(model);
  }

  private evictBeyondBounds(kept: ModelConnectors): void {
    while (this.charged > this.maxCost || this.entries.size > this.maxModels) {
      const oldest = this.leastRecentlyUsed(kept);
      if (oldest === undefined) return;
      const evicted = this.entries.get(oldest);
      this.entries.delete(oldest);
      this.charged -= evicted?.cost ?? 0;
    }
  }

  private leastRecentlyUsed(kept: ModelConnectors): ModelConnectors | undefined {
    let oldest: ModelConnectors | undefined;
    let oldestUse = Number.POSITIVE_INFINITY;
    for (const [model, cached] of this.entries) {
      if (model === kept || this.pinned.has(model) || cached.lastUse >= oldestUse) continue;
      oldest = model;
      oldestUse = cached.lastUse;
    }
    return oldest;
  }
}
