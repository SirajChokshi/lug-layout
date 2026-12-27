import type { Placeable } from "./placeable.ts";

export class PlaceableCopies {
  private readonly counts = new Map<Placeable, number>();

  count(placeable: Placeable): number {
    return this.counts.get(placeable) ?? 0;
  }

  add(placeable: Placeable): void {
    this.counts.set(placeable, this.count(placeable) + 1);
  }

  remove(placeable: Placeable): void {
    const left = this.count(placeable) - 1;
    if (left < 0) throw new Error("no copy of this placeable is counted");
    if (left === 0) this.counts.delete(placeable);
    else this.counts.set(placeable, left);
  }

  clear(): void {
    this.counts.clear();
  }
}
