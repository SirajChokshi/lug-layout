import { describe, expect, it } from "vitest";
import {
  EMPTY_HOTBAR,
  HOTBAR_SLOTS,
  PINNED_SLOTS,
  canPin,
  hotbarWith,
  hotbarWithPinToggled,
  type Hotbar,
} from "./hotbar.ts";

function picks(ids: ReadonlyArray<string>, from: Hotbar = EMPTY_HOTBAR): Hotbar {
  return ids.reduce((hotbar, item) => hotbarWith(hotbar, { item, pick: item }), from);
}

function items(hotbar: Hotbar): ReadonlyArray<string> {
  return hotbar.slots.map((slot) => (slot.pinned ? `${slot.item} (pinned)` : slot.item));
}

const NINE = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];

describe("hotbar", () => {
  it("keeps a part in its slot when it is picked again", () => {
    expect(items(picks(["a", "b", "c", "a"]))).toEqual(["a", "b", "c"]);
  });

  it("fills all nine digit slots before reusing one, then a new part takes the least recently used slot in place, so no other digit moves", () => {
    expect(HOTBAR_SLOTS).toBe(NINE.length);
    const full = picks(NINE);
    const reused = picks(["a", "j", "k"], full);

    expect({ full: items(full), reused: items(reused) }).toEqual({
      full: NINE,
      reused: ["a", "j", "k", "d", "e", "f", "g", "h", "i"],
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

  it("keeps pinned parts in their slots however many parts are tried after them", () => {
    const pinned = hotbarWithPinToggled(picks(NINE), 1);
    const tried = picks(["j", "k", "l", "m", "n", "o", "p", "q", "r", "s"], pinned);

    expect(items(tried)).toEqual(["r", "b (pinned)", "s", "l", "m", "n", "o", "p", "q"]);
  });

  it("pins at most eight parts, so a part tried after them still has a slot", () => {
    const eight = Array.from({ length: PINNED_SLOTS }, (_, slot) => slot).reduce(
      (hotbar, slot) => hotbarWithPinToggled(picks([`pin-${slot}`], hotbar), slot),
      EMPTY_HOTBAR,
    );
    const full = picks(["a", "b"], eight);
    const refused = hotbarWithPinToggled(full, PINNED_SLOTS);

    expect({
      canPin: canPin(full),
      refused: refused === full,
      last: full.slots.at(-1)?.item,
      slots: full.slots.length,
    }).toEqual({ canPin: false, refused: true, last: "b", slots: HOTBAR_SLOTS });
  });

  it("leaves an unpinned part in its slot as the most recently used one", () => {
    const pinned = hotbarWithPinToggled(picks(NINE), 0);
    const unpinned = picks(["j"], hotbarWithPinToggled(picks(["b", "c"], pinned), 0));

    expect(items(unpinned)).toEqual(["a", "b", "c", "j", "e", "f", "g", "h", "i"]);
  });
});
