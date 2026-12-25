import { decode } from "@brr/schema/decode";
import {
  PALETTE_MEMORY_VERSION,
  StoredPaletteMemory,
  type PaletteMemory,
  type PaletteMemoryV1,
} from "@brr/schema/palette";
import { inject, injectable } from "inversify";
import type { IEditor, ItemSwap, LatencySample } from "../edit/editor.ts";
import { EDITOR, PALETTE_MEMORY_STORE } from "../tokens.ts";
import { catalogItemOf } from "./catalog-listing.ts";
import type { CatalogItemView } from "./placeable-catalog.ts";

export const RECENT_LIMIT = 10;

export const EMPTY_PALETTE_MEMORY: PaletteMemory = {
  version: PALETTE_MEMORY_VERSION,
  favorites: [],
  recents: [],
};

export function withRecent(memory: PaletteMemory, itemId: string): PaletteMemory {
  return {
    ...memory,
    recents: [itemId, ...memory.recents.filter((id) => id !== itemId)].slice(0, RECENT_LIMIT),
  };
}

export function withFavoriteToggled(memory: PaletteMemory, entryKey: string): PaletteMemory {
  const favorites = memory.favorites.includes(entryKey)
    ? memory.favorites.filter((key) => key !== entryKey)
    : [...memory.favorites, entryKey];
  return { ...memory, favorites };
}

export function withItemsSwapped(
  memory: PaletteMemory,
  from: ReadonlySet<string>,
  to: string,
): PaletteMemory {
  const swapped = (ids: ReadonlyArray<string>): ReadonlyArray<string> =>
    ids.some((id) => from.has(id)) ? [...new Set(ids.map((id) => (from.has(id) ? to : id)))] : ids;
  const favorites = swapped(memory.favorites);
  const recents = swapped(memory.recents);
  if (favorites === memory.favorites && recents === memory.recents) return memory;
  return { ...memory, favorites: [...favorites], recents: [...recents] };
}

const TRACK_ENTRY_PREFIXES = ["track:", "track-blueprint:"];

export function readPaletteMemory(raw: string | null): StoredPaletteMemory {
  if (raw === null) return EMPTY_PALETTE_MEMORY;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return EMPTY_PALETTE_MEMORY;
  }
  const decoded = decode(StoredPaletteMemory, parsed);
  return decoded.ok ? decoded.value : EMPTY_PALETTE_MEMORY;
}

function withoutStaleTrackEntries(
  memory: StoredPaletteMemory,
  offered: ReadonlySet<string>,
): PaletteMemory {
  const kept = (id: string): boolean =>
    offered.has(id) || !TRACK_ENTRY_PREFIXES.some((prefix) => id.startsWith(prefix));
  return {
    version: PALETTE_MEMORY_VERSION,
    favorites: memory.favorites.filter(kept),
    recents: memory.recents.filter(kept),
  };
}

export interface IPaletteMemoryStore {
  load(): StoredPaletteMemory;
  save(memory: StoredPaletteMemory): void;
}

const STORAGE_KEY = "brr.palette-memory";

function storedPaletteMemory(): string | null {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

@injectable()
export class LocalStoragePaletteMemoryStore implements IPaletteMemoryStore {
  load(): StoredPaletteMemory {
    return readPaletteMemory(storedPaletteMemory());
  }

  save(memory: StoredPaletteMemory): void {
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(memory));
    } catch {
      return;
    }
  }
}

export interface IPaletteMemory {
  subscribe(listener: () => void): () => void;
  snapshot(): PaletteMemory;
  toggleFavorite(entryKey: string): void;
  forgetRecents(): void;
}

@injectable()
export class PaletteMemoryService implements IPaletteMemory {
  private readonly listeners = new Set<() => void>();
  private memory: PaletteMemory;
  private legacyVersion: PaletteMemoryV1["version"] | null;
  private lastSeen: LatencySample | null = null;
  private lastSwap: ItemSwap | null;

  constructor(
    @inject(EDITOR) editor: IEditor,
    @inject(PALETTE_MEMORY_STORE) private readonly store: IPaletteMemoryStore,
  ) {
    const stored = store.load();
    this.legacyVersion = stored.version === PALETTE_MEMORY_VERSION ? null : stored.version;
    this.memory =
      stored.version === PALETTE_MEMORY_VERSION
        ? stored
        : { ...stored, version: PALETTE_MEMORY_VERSION };
    const opened = editor.snapshot();
    this.lastSwap = opened.lastSwap;
    this.upgrade(opened.catalog, opened.trackTools.length > 0);
    editor.subscribe(() => {
      const snapshot = editor.snapshot();
      this.upgrade(snapshot.catalog, snapshot.trackTools.length > 0);
      this.notice(snapshot.lastLatency, snapshot.catalog);
      this.followSwap(snapshot.lastSwap);
    });
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): PaletteMemory {
    return this.memory;
  }

  toggleFavorite(entryKey: string): void {
    this.set(withFavoriteToggled(this.memory, entryKey));
  }

  forgetRecents(): void {
    this.set({ ...this.memory, recents: [] });
  }

  private upgrade(catalog: ReadonlyArray<{ readonly id: string }>, trackOffered: boolean): void {
    if (this.legacyVersion === null || !trackOffered) return;
    const offered = new Set(catalog.map((item) => item.id));
    this.legacyVersion = null;
    this.set(withoutStaleTrackEntries(this.memory, offered));
  }

  private followSwap(swap: ItemSwap | null): void {
    if (swap === this.lastSwap) return;
    this.lastSwap = swap;
    if (swap === null) return;
    const swapped = withItemsSwapped(this.memory, new Set(swap.from), swap.to);
    if (swapped !== this.memory) this.set(swapped);
  }

  private notice(sample: LatencySample | null, catalog: ReadonlyArray<CatalogItemView>): void {
    if (sample === null || sample === this.lastSeen) return;
    this.lastSeen = sample;
    if (sample.step !== "do" || (sample.action !== "place" && sample.action !== "lay-track"))
      return;
    const placed = catalog.find((item) => item.id === sample.item);
    this.set(withRecent(this.memory, placed === undefined ? sample.item : catalogItemOf(placed)));
  }

  private set(memory: PaletteMemory): void {
    this.memory = memory;
    this.store.save(
      this.legacyVersion === null ? memory : { ...memory, version: this.legacyVersion },
    );
    for (const listener of this.listeners) listener();
  }
}
