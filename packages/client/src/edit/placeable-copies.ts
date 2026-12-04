import type { Placeable } from "./placeable.ts";

const INITIAL_SLOTS = 64;
const NO_SLOT = -1;

export class PlaceableCopies {
  private readonly slots = new Map<Placeable, number>();
  private readonly freeSlots: number[] = [];
  private counts = new Int32Array(INITIAL_SLOTS);

  count(placeable: Placeable): number {
    const slot = this.slots.get(placeable) ?? NO_SLOT;
    return slot === NO_SLOT ? 0 : (this.counts[slot] ?? 0);
  }

  add(placeable: Placeable): void {
    const slot = this.slotOf(placeable);
    this.counts[slot] = (this.counts[slot] ?? 0) + 1;
  }

  remove(placeable: Placeable): void {
    const slot = this.slots.get(placeable) ?? NO_SLOT;
    if (slot === NO_SLOT) throw new Error("no copy of this placeable is counted");
    const left = (this.counts[slot] ?? 0) - 1;
    this.counts[slot] = left;
    if (left > 0) return;
    this.slots.delete(placeable);
    this.freeSlots.push(slot);
  }

  clear(): void {
    this.slots.clear();
    this.freeSlots.length = 0;
    this.counts.fill(0);
  }

  private slotOf(placeable: Placeable): number {
    const known = this.slots.get(placeable) ?? NO_SLOT;
    if (known !== NO_SLOT) return known;
    const slot = this.freeSlots.pop() ?? this.slots.size;
    if (slot >= this.counts.length) {
      const grown = new Int32Array(this.counts.length * 2);
      grown.set(this.counts);
      this.counts = grown;
    }
    this.slots.set(placeable, slot);
    return slot;
  }
}
