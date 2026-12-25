import { decode } from "@brr/schema/decode";
import { HOTBAR_VERSION, StoredHotbar } from "@brr/schema/palette";
import { inject, injectable } from "inversify";
import { catalogItemOf, catalogView } from "../catalog/catalog-listing.ts";
import type { CatalogItemView } from "../catalog/placeable-catalog.ts";
import type { IEditor, ItemSwap, ItemUse } from "../edit/editor.ts";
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

export type SlotPresence = (slot: HotbarUse) => boolean;

const ALL_PRESENT: SlotPresence = () => true;

function leastRecentUnpinnedWhere(
  slots: ReadonlyArray<HotbarSlot>,
  wanted: (slot: HotbarSlot) => boolean,
): number {
  let oldest = -1;
  for (let slot = 0; slot < slots.length; slot++) {
    const candidate = slots[slot];
    if (!candidate || candidate.pinned || !wanted(candidate)) continue;
    if (oldest < 0 || candidate.lastUsed < (slots[oldest]?.lastUsed ?? 0)) oldest = slot;
  }
  return oldest;
}

function withoutSlot(slots: ReadonlyArray<HotbarSlot>, at: number): ReadonlyArray<HotbarSlot> {
  const kept = [...slots];
  const tail = kept.length - 1;
  if (at <= lastPinned(kept) && tail > lastPinned(kept)) {
    const donor = kept[tail];
    if (donor) kept[at] = donor;
    kept.pop();
    return kept;
  }
  kept.splice(at, 1);
  return kept;
}

export function hotbarWith(hotbar: Hotbar, use: HotbarUse): Hotbar {
  return hotbarWithPresent(hotbar, use, ALL_PRESENT);
}

export function hotbarWithPresent(hotbar: Hotbar, use: HotbarUse, present: SlotPresence): Hotbar {
  const clock = hotbar.clock + 1;
  const slots = [...hotbar.slots];
  const existing = slots.findIndex((slot) => slot.item === use.item);
  const kept = slots[existing];
  if (kept) {
    slots[existing] = { ...kept, pick: use.pick, lastUsed: clock };
    return { slots, clock };
  }
  const used = { item: use.item, pick: use.pick, lastUsed: clock, pinned: false };
  const shownRecents = slots.filter((slot) => !slot.pinned && present(slot)).length;
  if (shownRecents >= RECENT_SLOTS) {
    const oldest = leastRecentUnpinnedWhere(slots, present);
    if (oldest < 0) return hotbar;
    slots[oldest] = used;
    return { slots, clock };
  }
  slots.push(used);
  if (slots.length <= HOTBAR_SLOTS) return { slots, clock };
  const hidden = leastRecentUnpinnedWhere(slots, (slot) => !present(slot));
  if (hidden < 0) return { slots, clock };
  return { slots: withoutSlot(slots, hidden), clock };
}

export function hotbarWithSwapped(hotbar: Hotbar, from: ReadonlySet<string>, to: string): Hotbar {
  const first = hotbar.slots.findIndex((slot) => from.has(slot.item));
  if (first < 0) return hotbar;
  const family = hotbar.slots.flatMap((slot, at) =>
    slot.item === to || from.has(slot.item) ? [{ slot, at }] : [],
  );
  const { at: kept } = family.find(({ slot }) => slot.pinned) ?? { at: first };
  const swapped: HotbarSlot = {
    item: to,
    pick: to,
    lastUsed: Math.max(...family.map(({ slot }) => slot.lastUsed)),
    pinned: family.some(({ slot }) => slot.pinned),
  };
  let slots: ReadonlyArray<HotbarSlot> = hotbar.slots.map((slot, at) =>
    at === kept ? swapped : slot,
  );
  for (const { at } of family.toReversed()) if (at !== kept) slots = withoutSlot(slots, at);
  return { slots, clock: hotbar.clock };
}

function sameHotbar(a: Hotbar, b: Hotbar): boolean {
  if (a === b) return true;
  return (
    a.clock === b.clock &&
    a.slots.length === b.slots.length &&
    a.slots.every((slot, at) => {
      const other = b.slots[at];
      return (
        other !== undefined &&
        other.item === slot.item &&
        other.pick === slot.pick &&
        other.lastUsed === slot.lastUsed &&
        other.pinned === slot.pinned
      );
    })
  );
}

export function hotbarInCatalog(hotbar: Hotbar, catalog: ReadonlyArray<CatalogItemView>): Hotbar {
  const slots: HotbarSlot[] = [];
  let changed = false;
  for (const slot of hotbar.slots) {
    const view = catalogView(catalog, slot.item, slot.pick);
    if (!view) {
      changed = true;
      continue;
    }
    if (view.id === slot.pick) slots.push(slot);
    else {
      changed = true;
      slots.push({ ...slot, pick: view.id });
    }
  }
  return changed ? { slots, clock: hotbar.clock } : hotbar;
}

export function hotbarWithPinToggled(hotbar: Hotbar, slot: number): Hotbar {
  return hotbarWithPinToggledPresent(hotbar, slot, ALL_PRESENT);
}

function hotbarWithPinToggledPresent(hotbar: Hotbar, slot: number, present: SlotPresence): Hotbar {
  const target = hotbar.slots[slot];
  if (!target || (!target.pinned && !canPin(hotbar))) return hotbar;
  const clock = hotbar.clock + 1;
  let slots: ReadonlyArray<HotbarSlot> = hotbar.slots.map((kept, at) =>
    at === slot ? { ...kept, pinned: !kept.pinned, lastUsed: clock } : kept,
  );
  while (slots.filter((kept) => !kept.pinned && present(kept)).length > RECENT_SLOTS) {
    slots = withoutSlot(slots, leastRecentUnpinnedWhere(slots, present));
  }
  return { slots, clock };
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
export const HOTBAR_SAVE_DELAY_MS = 250;

@injectable()
export class LocalStorageHotbarStore implements IHotbarStore {
  private pending: Hotbar | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    globalThis.addEventListener?.("pagehide", () => this.flush());
  }

  load(): Hotbar {
    this.flush();
    try {
      return readHotbar(globalThis.localStorage?.getItem(STORAGE_KEY) ?? null);
    } catch {
      return EMPTY_HOTBAR;
    }
  }

  save(hotbar: Hotbar): void {
    this.pending = hotbar;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), HOTBAR_SAVE_DELAY_MS);
  }

  private flush(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const hotbar = this.pending;
    this.pending = null;
    if (hotbar === null) return;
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
  private shown: Hotbar;
  private readyCatalog: ReadonlyArray<CatalogItemView> | null = null;
  private seenCatalog: ReadonlyArray<CatalogItemView>;
  private lastUse: number;
  private lastSwap: ItemSwap | null;

  constructor(
    @inject(EDITOR) private readonly editor: IEditor,
    @inject(HOTBAR_STORE) private readonly store: IHotbarStore,
  ) {
    this.hotbar = store.load();
    this.seenCatalog = editor.snapshot().catalog;
    this.shown = hotbarInCatalog(this.hotbar, this.seenCatalog);
    this.lastUse = editor.snapshot().lastUse?.serial ?? 0;
    this.lastSwap = editor.snapshot().lastSwap;
    this.followCatalog();
    editor.subscribe(() => {
      const { lastUse, lastSwap } = editor.snapshot();
      if (lastSwap !== this.lastSwap) {
        this.lastSwap = lastSwap;
        if (lastSwap) this.set(hotbarWithSwapped(this.hotbar, new Set(lastSwap.from), lastSwap.to));
      }
      if (lastUse) this.noticeUse(lastUse);
      this.followCatalog();
    });
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): Hotbar {
    return this.shown;
  }

  pick(slot: number): void {
    const pick = this.shown.slots[slot]?.pick;
    if (pick !== undefined) this.editor.chooseItem(pick);
  }

  togglePin(slot: number): void {
    const target = this.shown.slots[slot];
    if (target === undefined) return;
    const stored = this.hotbar.slots.findIndex((kept) => kept.item === target.item);
    this.set(hotbarWithPinToggledPresent(this.hotbar, stored, this.present));
  }

  private readonly present: SlotPresence = (slot) =>
    this.readyCatalog === null ||
    catalogView(this.readyCatalog, slot.item, slot.pick) !== undefined;

  private followCatalog(): void {
    const { status, catalog } = this.editor.snapshot();
    if (status === "ready") this.readyCatalog = catalog;
    if (catalog === this.seenCatalog) return;
    this.seenCatalog = catalog;
    this.show();
  }

  private show(): void {
    const shown = hotbarInCatalog(this.hotbar, this.seenCatalog);
    if (sameHotbar(shown, this.shown)) return;
    this.shown = shown;
    for (const listener of this.listeners) listener();
  }

  private use(pick: string): HotbarUse {
    const view = this.editor.snapshot().catalog.find((item) => item.id === pick);
    return { item: view === undefined ? pick : catalogItemOf(view), pick };
  }

  private noticeUse(use: ItemUse): void {
    if (use.serial === this.lastUse) return;
    this.lastUse = use.serial;
    this.set(hotbarWithPresent(this.hotbar, this.use(use.item), this.present));
  }

  private set(hotbar: Hotbar): void {
    if (hotbar === this.hotbar) return;
    this.hotbar = hotbar;
    this.store.save(hotbar);
    this.show();
  }
}
