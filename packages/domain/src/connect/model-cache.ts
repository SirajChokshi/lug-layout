import type { ModelConnectors } from "./model-connectors.ts";

export const MODEL_CACHE_CONNECTORS = 2 ** 16;
export const MODEL_CACHE_MODELS = 64;

interface CachedModel<T> {
  entry: T;
  lastUse: number;
}

export class ModelCache<T> {
  private readonly entries = new Map<ModelConnectors, CachedModel<T>>();
  private pinned: ReadonlySet<ModelConnectors> = new Set();
  private connectors = 0;
  private uses = 0;

  constructor(
    private readonly maxConnectors: number,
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

  set(model: ModelConnectors, entry: T): void {
    if (model.transient) return;
    const cached = this.entries.get(model);
    if (cached === undefined) {
      this.entries.set(model, { entry, lastUse: ++this.uses });
      this.connectors += model.count;
    } else {
      cached.entry = entry;
      cached.lastUse = ++this.uses;
    }
    this.evictBeyondBounds(model);
  }

  private evictBeyondBounds(kept: ModelConnectors): void {
    while (this.connectors > this.maxConnectors || this.entries.size > this.maxModels) {
      const oldest = this.leastRecentlyUsed(kept);
      if (oldest === undefined) return;
      this.entries.delete(oldest);
      this.connectors -= oldest.count;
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
