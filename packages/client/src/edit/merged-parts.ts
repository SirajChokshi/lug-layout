import type { PartAsset, PartModel } from "@brr/catalog";

export class MergedParts {
  private readonly assets: PartAsset[] = [];
  private readonly byId = new Map<string, number>();

  constructor(
    initial: ReadonlyArray<PartAsset>,
    private readonly install: (added: ReadonlyArray<PartAsset>) => void,
  ) {
    for (const part of initial) this.add(part);
  }

  get parts(): ReadonlyArray<PartAsset> {
    return this.assets;
  }

  indexOf(id: string): number {
    return this.byId.get(id) ?? -1;
  }

  replace(index: number, part: PartAsset): void {
    if (this.assets[index]?.id !== part.id) {
      throw new Error(`palette slot ${index} does not hold ${part.id}`);
    }
    this.assets[index] = part;
  }

  private add(part: PartAsset): number {
    const existing = this.byId.get(part.id);
    if (existing !== undefined) return existing;
    this.assets.push(part);
    this.byId.set(part.id, this.assets.length - 1);
    return this.assets.length - 1;
  }

  remap<M extends Pick<PartModel, "instanceCount" | "partIndex">>(
    model: M,
    modelParts: ReadonlyArray<PartAsset>,
  ): M {
    const before = this.assets.length;
    try {
      const remapped = this.merge(model, modelParts);
      if (this.assets.length > before) this.install(this.assets.slice(before));
      return remapped;
    } catch (error) {
      for (const part of this.assets.splice(before)) this.byId.delete(part.id);
      throw error;
    }
  }

  private merge<M extends Pick<PartModel, "instanceCount" | "partIndex">>(
    model: M,
    modelParts: ReadonlyArray<PartAsset>,
  ): M {
    const global = modelParts.map((part) => this.add(part));
    const partIndex = new Uint16Array(model.instanceCount);
    for (let i = 0; i < model.instanceCount; i++) {
      const merged = global[model.partIndex[i] ?? 0];
      if (merged === undefined)
        throw new Error(`model instance ${i} names a part outside its bundle`);
      partIndex[i] = merged;
    }
    return { ...model, partIndex };
  }
}
