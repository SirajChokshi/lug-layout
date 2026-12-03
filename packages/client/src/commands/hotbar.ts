import { inject, injectable } from "inversify";
import { catalogItemOf } from "../catalog/catalog-listing.ts";
import type { IEditor, ItemUse } from "../edit/editor.ts";
import { EDITOR } from "../tokens.ts";
import type { KeyChord } from "./key-chord.ts";

export const HOTBAR_SLOTS = 9;
export const PINNED_SLOTS = HOTBAR_SLOTS - 1;

export const KEY_FOR_SLOT: ReadonlyArray<KeyChord> = Array.from(
  { length: HOTBAR_SLOTS },
  (_, slot) => ({ key: String(slot + 1) }),
);

export interface HotbarUse {
  readonly item: string;
  readonly pick: string;
}

export interface HotbarSlot extends HotbarUse {
  readonly lastUsed: number;
  readonly pinned: boolean;
}

export interface Hotbar {
  readonly slots: ReadonlyArray<HotbarSlot>;
  readonly clock: number;
}

export const EMPTY_HOTBAR: Hotbar = { slots: [], clock: 0 };

function pinnedCount(slots: ReadonlyArray<HotbarSlot>): number {
  return slots.filter((slot) => slot.pinned).length;
}

function leastRecentUnpinned(slots: ReadonlyArray<HotbarSlot>): number {
  let oldest = -1;
  for (let slot = 0; slot < slots.length; slot++) {
    const candidate = slots[slot];
    if (!candidate || candidate.pinned) continue;
    if (oldest < 0 || candidate.lastUsed < (slots[oldest]?.lastUsed ?? 0)) oldest = slot;
  }
  return oldest;
}

export function canPin(hotbar: Hotbar): boolean {
  return pinnedCount(hotbar.slots) < PINNED_SLOTS;
}

export function hotbarWith(hotbar: Hotbar, use: HotbarUse): Hotbar {
  const clock = hotbar.clock + 1;
  const slots = [...hotbar.slots];
  const existing = slots.findIndex((slot) => slot.item === use.item);
  const kept = slots[existing];
  if (kept) {
    slots[existing] = { ...kept, pick: use.pick, lastUsed: clock };
    return { slots, clock };
  }
  const used = { item: use.item, pick: use.pick, lastUsed: clock, pinned: false };
  if (slots.length < HOTBAR_SLOTS) {
    slots.push(used);
    return { slots, clock };
  }
  const oldest = leastRecentUnpinned(slots);
  if (oldest < 0) return hotbar;
  slots[oldest] = used;
  return { slots, clock };
}

export function hotbarWithPinToggled(hotbar: Hotbar, slot: number): Hotbar {
  const target = hotbar.slots[slot];
  if (!target || (!target.pinned && !canPin(hotbar))) return hotbar;
  const clock = hotbar.clock + 1;
  return {
    slots: hotbar.slots.map((kept, at) =>
      at === slot ? { ...kept, pinned: !kept.pinned, lastUsed: clock } : kept,
    ),
    clock,
  };
}

export interface IHotbar {
  subscribe(listener: () => void): () => void;
  snapshot(): Hotbar;
  pick(slot: number): void;
  togglePin(slot: number): void;
}

@injectable()
export class HotbarService implements IHotbar {
  private readonly listeners = new Set<() => void>();
  private hotbar = EMPTY_HOTBAR;
  private lastActive: string | null = null;
  private lastUse = 0;

  constructor(@inject(EDITOR) private readonly editor: IEditor) {
    editor.subscribe(() => {
      const { activeItem, lastUse } = editor.snapshot();
      this.notice(activeItem);
      if (lastUse) this.noticeUse(lastUse);
    });
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): Hotbar {
    return this.hotbar;
  }

  pick(slot: number): void {
    const pick = this.hotbar.slots[slot]?.pick;
    if (pick !== undefined) this.editor.chooseItem(pick);
  }

  togglePin(slot: number): void {
    this.set(hotbarWithPinToggled(this.hotbar, slot));
  }

  private use(pick: string): HotbarUse {
    const view = this.editor.snapshot().catalog.find((item) => item.id === pick);
    return { item: view === undefined ? pick : catalogItemOf(view), pick };
  }

  private notice(active: string | null): void {
    if (active === this.lastActive) return;
    this.lastActive = active;
    if (active === null) return;
    this.set(hotbarWith(this.hotbar, this.use(active)));
  }

  private noticeUse(use: ItemUse): void {
    if (use.serial === this.lastUse) return;
    this.lastUse = use.serial;
    this.set(hotbarWith(this.hotbar, this.use(use.item)));
  }

  private set(hotbar: Hotbar): void {
    if (hotbar === this.hotbar) return;
    this.hotbar = hotbar;
    for (const listener of this.listeners) listener();
  }
}
