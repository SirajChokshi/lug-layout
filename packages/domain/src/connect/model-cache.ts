import type { ModelConnectors } from "./model-connectors.ts";

export const MODEL_CACHE_CONNECTORS = 2 ** 16;
export const MODEL_CACHE_MODELS = 64;

class CachedEntry<T> {
  constructor(
    public entry: T,
    public used: number,
  ) {}
}

export class ModelCache<T> {
  private readonly entries = new Map<ModelConnectors, CachedEntry<T>>();
  private connectors = 0;
  private uses = 0;

  constructor(
    private readonly maxConnectors: number,
    private readonly maxModels: number,
  ) {}

  get(model: ModelConnectors): T | undefined {
    const cached = this.entries.get(model);
    if (cached === undefined) return undefined;
    cached.used = ++this.uses;
    return cached.entry;
  }

  set(model: ModelConnectors, entry: T): void {
    const cached = this.entries.get(model);
    if (cached === undefined) {
      this.entries.set(model, new CachedEntry(entry, ++this.uses));
      this.connectors += model.count;
    } else {
      cached.entry = entry;
      cached.used = ++this.uses;
    }
    while (this.connectors > this.maxConnectors || this.entries.size > this.maxModels) {
      const oldest = this.leastRecentlyUsed(model);
      if (oldest === null) return;
      this.entries.delete(oldest);
      this.connectors -= oldest.count;
    }
  }

  private leastRecentlyUsed(kept: ModelConnectors): ModelConnectors | null {
    let oldest: ModelConnectors | null = null;
    let oldestUse = Number.POSITIVE_INFINITY;
    for (const [model, cached] of this.entries) {
      if (model === kept || cached.used >= oldestUse) continue;
      oldest = model;
      oldestUse = cached.used;
    }
    return oldest;
  }
}
