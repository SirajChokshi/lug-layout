import { decode } from "@brr/schema/decode";
import { HOTBAR_VERSION, StoredHotbar } from "@brr/schema/palette";
import { inject, injectable } from "inversify";
import { catalogItemOf } from "../catalog/catalog-listing.ts";
import type { IEditor, ItemUse } from "../edit/editor.ts";
import { EDITOR, HOTBAR_STORE } from "../tokens.ts";
import type { KeyChord } from "./key-chord.ts";

export const HOTBAR_SLOTS = 9;
export const RECENT_SLOTS = 4;
export const PINNED_SLOTS = HOTBAR_SLOTS - RECENT_SLOTS;

export const KEY_FOR_SLOT: ReadonlyArray<KeyChord> = Array.from(
  { length: HOTBAR_SLOTS },
  (_, slot) => ({ key: String(slot + 1) }),
);

export interface HotbarUse {
  readonly item: string;
  readonly pick: string;
}

interface HotbarSlot extends HotbarUse {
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

function recentCount(slots: ReadonlyArray<HotbarSlot>): number {
  return slots.length - pinnedCount(slots);
}

function lastPinned(slots: ReadonlyArray<HotbarSlot>): number {
  for (let slot = slots.length - 1; slot >= 0; slot--) if (slots[slot]?.pinned) return slot;
  return -1;
}

function withoutLeastRecent(slots: ReadonlyArray<HotbarSlot>): ReadonlyArray<HotbarSlot> {
  const oldest = leastRecentUnpinned(slots);
  if (oldest < 0) return slots;
  const kept = [...slots];
  const tail = kept.length - 1;
  if (oldest <= lastPinned(kept) && tail > lastPinned(kept)) {
    const donor = kept[tail];
    if (donor) kept[oldest] = donor;
    kept.pop();
    return kept;
  }
  kept.splice(oldest, 1);
  return kept;
}

function withinLimits(hotbar: Hotbar): Hotbar {
  let slots = hotbar.slots;
  let pinned = 0;
  slots = slots.map((slot) => {
    if (!slot.pinned) return slot;
    pinned++;
    return pinned <= PINNED_SLOTS ? slot : { ...slot, pinned: false };
  });
  while (recentCount(slots) > RECENT_SLOTS) slots = withoutLeastRecent(slots);
  return { slots, clock: hotbar.clock };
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
  if (recentCount(slots) < RECENT_SLOTS) {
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
  const slots = hotbar.slots.map((kept, at) =>
    at === slot ? { ...kept, pinned: !kept.pinned, lastUsed: clock } : kept,
  );
  return withinLimits({ slots, clock });
}

export function readHotbar(raw: string | null): Hotbar {
  if (raw === null) return EMPTY_HOTBAR;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return EMPTY_HOTBAR;
  }
  const decoded = decode(StoredHotbar, parsed);
  if (!decoded.ok) return EMPTY_HOTBAR;
  const seen = new Set<string>();
  const slots = decoded.value.slots.filter((slot) => {
    if (seen.has(slot.item)) return false;
    seen.add(slot.item);
    return true;
  });
  const clock = Math.max(decoded.value.clock, ...slots.map((slot) => slot.lastUsed));
  return withinLimits({ slots, clock });
}

export function writeHotbar(hotbar: Hotbar): string {
  const stored: StoredHotbar = {
    version: HOTBAR_VERSION,
    clock: hotbar.clock,
    slots: hotbar.slots.map(({ item, pick, lastUsed, pinned }) => ({
      item,
      pick,
      lastUsed,
      pinned,
    })),
  };
  return JSON.stringify(stored);
}

export interface IHotbarStore {
  load(): Hotbar;
  save(hotbar: Hotbar): void;
}

const STORAGE_KEY = "brr.hotbar";

@injectable()
export class LocalStorageHotbarStore implements IHotbarStore {
  load(): Hotbar {
    try {
      return readHotbar(globalThis.localStorage?.getItem(STORAGE_KEY) ?? null);
    } catch {
      return EMPTY_HOTBAR;
    }
  }

  save(hotbar: Hotbar): void {
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, writeHotbar(hotbar));
    } catch {
      return;
    }
  }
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
  private hotbar: Hotbar;
  private lastUse: number;

  constructor(
    @inject(EDITOR) private readonly editor: IEditor,
    @inject(HOTBAR_STORE) private readonly store: IHotbarStore,
  ) {
    this.hotbar = store.load();
    this.lastUse = editor.snapshot().lastUse?.serial ?? 0;
    editor.subscribe(() => {
      const { lastUse } = editor.snapshot();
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

  private noticeUse(use: ItemUse): void {
    if (use.serial === this.lastUse) return;
    this.lastUse = use.serial;
    this.set(hotbarWith(this.hotbar, this.use(use.item)));
  }

  private set(hotbar: Hotbar): void {
    if (hotbar === this.hotbar) return;
    this.hotbar = hotbar;
    this.store.save(hotbar);
    for (const listener of this.listeners) listener();
  }
}
