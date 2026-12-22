import { describe, expect, it } from "vitest";
import {
  EMPTY_HOTBAR,
  PINNED_SLOTS,
  RECENT_SLOTS,
  canPin,
  hotbarWith,
  hotbarWithPinToggled,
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
