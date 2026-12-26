import { afterEach, describe, expect, it, vi } from "vitest";
import type { CatalogItemView } from "../catalog/placeable-catalog.ts";
import type { EditorSnapshot, IEditor } from "../edit/editor.ts";
import { hotbarView } from "./hotbar-view.ts";
import {
  EMPTY_HOTBAR,
  HotbarService,
  PINNED_SLOTS,
  RECENT_SLOTS,
  canPin,
  HOTBAR_SAVE_DELAY_MS,
  HOTBAR_SLOTS,
  LocalStorageHotbarStore,
  hotbarWith,
  hotbarWithPinToggled,
  hotbarWithPresent,
  hotbarWithSwapped,
  readHotbar,
  writeHotbar,
  type Hotbar,
} from "./hotbar.ts";

function picks(ids: ReadonlyArray<string>, from: Hotbar = EMPTY_HOTBAR): Hotbar {
  return ids.reduce((hotbar, item) => hotbarWith(hotbar, { item, pick: item }), from);
}

function items(hotbar: Hotbar): ReadonlyArray<string> {
  return hotbar.slots.map((slot) => (slot.pinned ? `${slot.item} (pinned)` : slot.item));
}

const FOUR = ["a", "b", "c", "d"];

describe("hotbar", () => {
  it("keeps a part in its slot when it is placed again", () => {
    expect(items(picks(["a", "b", "c", "a"]))).toEqual(["a", "b", "c"]);
  });

  it("keeps the last four parts placed, a new part taking the slot of the least recently placed in place, so no other digit moves", () => {
    expect(RECENT_SLOTS).toBe(FOUR.length);
    const full = picks(FOUR);
    const reused = picks(["a", "e", "f"], full);

    expect({ full: items(full), reused: items(reused) }).toEqual({
      full: FOUR,
      reused: ["a", "e", "f", "d"],
    });
  });

  it("keeps one slot for a catalog item however many files stand for it, picking the one used last", () => {
    const tree = "ldraw:3470@2";
    const used = [
      { item: tree, pick: "import:tree" },
      { item: "ldraw:3811@2", pick: "ldraw:3811@2" },
      { item: tree, pick: "import:tree-moved-a-half-stud" },
    ].reduce(hotbarWith, EMPTY_HOTBAR);

    expect(used.slots.map(({ item, pick }) => ({ item, pick }))).toEqual([
      { item: tree, pick: "import:tree-moved-a-half-stud" },
      { item: "ldraw:3811@2", pick: "ldraw:3811@2" },
    ]);
  });

  it("keeps pinned parts in their slots however many parts are placed after them, beside the last four placed", () => {
    const pinned = hotbarWithPinToggled(picks(["track", "plate", "tree"]), 1);
    const tried = picks(["a", "b", "c", "d", "e"], pinned);

    expect(items(tried)).toEqual(["c", "plate (pinned)", "d", "e", "b"]);
  });

  it("puts an updated model in its old version's slot, keeping the pin and the other digits, and lists it once when both were there", () => {
    const pinned = hotbarWithPinToggled(picks(["plate", "old", "tree"]), 1);
    const both = picks(["new"], pinned);
    const swapped = hotbarWithSwapped(both, new Set(["old"]), "new");

    expect(items(swapped)).toEqual(["plate", "new (pinned)", "tree"]);
    expect(hotbarWithSwapped(both, new Set(["elsewhere"]), "new")).toBe(both);
  });

  it("pins at most five parts, so the last four placed always fit in the nine digit slots", () => {
    const five = Array.from({ length: PINNED_SLOTS }, (_, slot) => slot).reduce(
      (hotbar, slot) => hotbarWithPinToggled(picks([`pin-${slot}`], hotbar), slot),
      EMPTY_HOTBAR,
    );
    const full = picks(["a", "b", "c", "d", "e"], five);
    const refused = hotbarWithPinToggled(full, PINNED_SLOTS);

    expect({ canPin: canPin(full), refused: refused === full, slots: full.slots.length }).toEqual({
      canPin: false,
      refused: true,
      slots: PINNED_SLOTS + RECENT_SLOTS,
    });
  });

  it("keeps an unpinned part as the most recently placed, and drops the least recent of the others without moving a pinned slot", () => {
    const pinned = picks(FOUR, hotbarWithPinToggled(picks(["staple"]), 0));
    const unpinned = hotbarWithPinToggled(pinned, 0);
    const middle = picks(["e"], hotbarWithPinToggled(picks(["a", "b", "c"]), 1));
    const laterPinned = hotbarWithPinToggled(picks(["f"], middle), 2);
    const dropped = hotbarWithPinToggled(picks(["g"], laterPinned), 1);

    expect({
      pinned: items(pinned),
      unpinned: items(unpinned),
      laterPinned: items(laterPinned),
      dropped: items(dropped),
    }).toEqual({
      pinned: ["staple (pinned)", "a", "b", "c", "d"],
      unpinned: ["staple", "b", "c", "d"],
      laterPinned: ["a", "b (pinned)", "c (pinned)", "e", "f"],
      dropped: ["g", "b", "c (pinned)", "e", "f"],
    });
  });

  it("never drops a pinned part when a new part overflows a hotbar full of parts missing from this world", () => {
    const pins = Array.from({ length: PINNED_SLOTS + 1 }, (_, at) => `pin-${at}`);
    const storedOf = (recents: ReadonlyArray<string>): Hotbar => ({
      clock: pins.length + recents.length,
      slots: [
        ...pins.map((item, at) => ({ item, pick: item, lastUsed: at + 1, pinned: true })),
        ...recents.map((item, at) => ({
          item,
          pick: item,
          lastUsed: pins.length + at + 1,
          pinned: false,
        })),
      ],
    });
    const stored = storedOf(["gone-a", "gone-b", "a"]);
    const absent = new Set([...pins, "gone-a", "gone-b"]);
    const present = (slot: { readonly item: string }) => !absent.has(slot.item);
    const placed = hotbarWithPresent(stored, { item: "b", pick: "b" }, present);
    const onlyPinsMissing = hotbarWithPresent(
      storedOf(["a", "b", "c"]),
      { item: "d", pick: "d" },
      (slot) => !pins.includes(slot.item),
    );

    expect({
      stored: stored.slots.length,
      placed: items(placed),
      onlyPinsMissing: items(onlyPinsMissing).filter((item) => item.endsWith("(pinned)")),
    }).toEqual({
      stored: HOTBAR_SLOTS,
      placed: [...pins.map((pin) => `${pin} (pinned)`), "gone-b", "a", "b"],
      onlyPinsMissing: pins.map((pin) => `${pin} (pinned)`),
    });
  });

  it("reads back the hotbar it wrote, and an unreadable or oversized stored hotbar reads as empty or trimmed", () => {
    const kept = hotbarWithPinToggled(picks(["a", "b", "c"]), 2);
    const oversized = JSON.stringify({
      version: 1,
      clock: 7,
      slots: ["a", "b", "c", "d", "e", "f"].map((item, at) => ({
        item,
        pick: item,
        lastUsed: at + 1,
        pinned: item === "a",
      })),
    });

    expect({
      same: readHotbar(writeHotbar(kept)),
      garbled: readHotbar("{"),
      wrong: readHotbar(JSON.stringify({ version: 2, clock: 0, slots: [] })),
      trimmed: items(readHotbar(oversized)),
    }).toEqual({
      same: kept,
      garbled: EMPTY_HOTBAR,
      wrong: EMPTY_HOTBAR,
      trimmed: ["a (pinned)", "c", "d", "e", "f"],
    });
  });
});

describe("hotbar store", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps a pin made just before the page reloads, while its save is still waiting", () => {
    vi.useFakeTimers();
    const memory = new Map<string, string>();
    const page = new EventTarget();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => memory.set(key, value),
    });
    vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
    const store = new LocalStorageHotbarStore();
    const placed = picks(["a", "b"]);
    store.save(placed);
    vi.advanceTimersByTime(HOTBAR_SAVE_DELAY_MS);
    store.save(hotbarWithPinToggled(placed, 1));
    vi.advanceTimersByTime(HOTBAR_SAVE_DELAY_MS - 1);
    const waiting = items(readHotbar(memory.get("brr.hotbar") ?? null));

    page.dispatchEvent(new Event("pagehide"));
    const reloaded = new LocalStorageHotbarStore().load();

    expect({ waiting, reloaded: items(reloaded) }).toEqual({
      waiting: ["a", "b"],
      reloaded: ["a", "b (pinned)"],
    });
  });
});

function catalogOf(ids: ReadonlyArray<string>): ReadonlyArray<CatalogItemView> {
  return ids.map((id) => ({
    id,
    label: id,
    shortLabel: id,
    group: id,
    groupLabel: id,
    color: null,
    kind: "model",
    parts: 1,
    studsWide: 1,
    studsDeep: 1,
    size: { kind: "field", studs: [1, 1], reachLdu: [20, 20] },
    thumbnail: null,
    aliases: [],
    elements: [],
    displayColor: false,
    draggable: true,
    toggleable: false,
    listedUnder: null,
    customParts: 0,
    shelf: null,
  }));
}

function openTab(memory: Map<string, string>) {
  const page = new EventTarget();
  vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
  });
  const listeners = new Set<() => void>();
  let shown: Pick<EditorSnapshot, "status" | "catalog" | "lastUse"> = {
    status: "ready",
    catalog: [],
    lastUse: null,
  };
  const change = (patch: Partial<typeof shown>): void => {
    shown = { ...shown, ...patch };
    for (const listener of listeners) listener();
  };
  const editor: Pick<IEditor, "snapshot" | "subscribe" | "chooseItem"> = {
    snapshot: () => shown as EditorSnapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    chooseItem: () => undefined,
  };
  const hotbar = new HotbarService(editor as IEditor, new LocalStorageHotbarStore());
  return {
    hotbar,
    heedOtherTabs: () =>
      page.dispatchEvent(Object.assign(new Event("storage"), { key: [...memory.keys()][0] })),
    openWorld: (ids: ReadonlyArray<string>) => change({ catalog: catalogOf(ids) }),
    place: (item: string) =>
      change({ lastUse: { item, serial: (shown.lastUse?.serial ?? 0) + 1 } }),
    slots: () => hotbarView(hotbar.snapshot(), shown.catalog),
  };
}

describe("hotbar service", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps a pin made in one tab when another tab, open since before it, places a part", () => {
    vi.useFakeTimers();
    const memory = new Map<string, string>();
    const tab = () => {
      const opened = openTab(memory);
      opened.openWorld(["plate", "tree"]);
      return opened;
    };
    const first = tab();
    const second = tab();
    first.place("plate");
    first.hotbar.togglePin(0);
    vi.advanceTimersByTime(HOTBAR_SAVE_DELAY_MS);
    second.heedOtherTabs();
    second.place("tree");
    vi.advanceTimersByTime(HOTBAR_SAVE_DELAY_MS);

    expect(
      tab()
        .slots()
        .map(({ item, pinned }) => ({ item, pinned })),
    ).toEqual([
      { item: "plate", pinned: true },
      { item: "tree", pinned: false },
    ]);
  });
});
