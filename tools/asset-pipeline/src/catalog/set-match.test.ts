import { describe, expect, it } from "vitest";
import type { Crosswalk } from "@brr/domain/catalog-ids";
import { RealSetMatch } from "@brr/schema/bundle";
import { decode } from "@brr/schema/decode";
import { SetInventories } from "./set-inventory.ts";
import { setMatch, type ModelLine } from "./set-match.ts";

const RED = 4;
const WHITE = 15;
const BLACK = 0;

const crosswalk: Crosswalk = {
  parts: new Map([
    ["ldraw:3001", { rebrickable: "3001", bricklink: null }],
    ["ldraw:3001p11", { rebrickable: "3001pr0011", bricklink: null }],
    ["ldraw:3023", { rebrickable: "3023", bricklink: null }],
    ["ldraw:3626c", { rebrickable: "3626c", bricklink: null }],
    ["ldraw:4092", { rebrickable: "4092", bricklink: null }],
    ["ldraw:3815", { rebrickable: null, bricklink: null }],
  ]),
  colors: new Map([
    [RED, { rebrickable: RED, bricklink: null }],
    [WHITE, { rebrickable: WHITE, bricklink: null }],
    [BLACK, { rebrickable: BLACK, bricklink: null }],
  ]),
};

const families = new Map([["3001pr0011", "3001"]]);
const ldrawParts = new Map([["3023", "ldraw:3023"]]);
const PLATES_SPECIAL = 9;
const categories = new Map([
  ["4092", PLATES_SPECIAL],
  ["4025", PLATES_SPECIAL],
]);

function row(inventory: string, part: string, color: number, quantity: number, spare = false) {
  return {
    inventory_id: inventory,
    part_num: part,
    color_id: String(color),
    quantity: String(quantity),
    is_spare: spare ? "True" : "False",
  };
}

const inventories = new SetInventories({
  inventories: [
    { id: "1", version: "1", set_num: "9001-1" },
    { id: "2", version: "1", set_num: "fig-000001" },
    { id: "3", version: "1", set_num: "9002-1" },
    { id: "4", version: "1", set_num: "9003-1" },
  ],
  inventoryParts: [
    row("1", "3001", RED, 2),
    row("1", "3001", RED, 1, true),
    row("1", "3023", RED, 2),
    row("2", "3626c", WHITE, 1),
    row("3", "4025", BLACK, 2),
    row("4", "3001", WHITE, 1),
  ],
  inventoryMinifigs: [{ inventory_id: "1", fig_num: "fig-000001", quantity: "2" }],
  inventorySets: [{ inventory_id: "4", set_num: "9001-1", quantity: "1" }],
});

function inventoryLines(set: string) {
  return [...(inventories.setInventory(set)?.parts ?? [])].flatMap(([part, colors]) =>
    [...colors].map(([color, count]) => [part, color, count.quantity]),
  );
}

function line(part: string, ldrawColor: number, quantity: number): ModelLine {
  return { part, ldrawColor, quantity };
}

function match(set: string, lines: ReadonlyArray<ModelLine>) {
  return setMatch({
    set,
    inventory: inventories.setInventory(set),
    lines,
    crosswalk,
    familyOf: (part) => families.get(part) ?? part,
    ldrawOf: (part) => ldrawParts.get(part) ?? null,
    categoryOf: (part) => categories.get(part) ?? null,
  });
}

describe("badge L2, matching a model to its set's Rebrickable inventory", () => {
  it("reads a set's inventory with its minifigs and the sets inside it, and without its spares", () => {
    expect(inventoryLines("9001-1")).toEqual([
      ["3001", RED, 2],
      ["3023", RED, 2],
      ["3626c", WHITE, 2],
    ]);
    expect(inventoryLines("9003-1")).toEqual([
      ["3001", WHITE, 1],
      ["3001", RED, 2],
      ["3023", RED, 2],
      ["3626c", WHITE, 2],
    ]);
  });

  it("is exact when the model's mapped parts are the set's, counting a print as its base part in the same colour", () => {
    expect(
      match("9001-1", [
        line("ldraw:3001", RED, 1),
        line("ldraw:3001p11", RED, 1),
        line("ldraw:3023", RED, 2),
        line("ldraw:3626c", WHITE, 2),
      ]),
    ).toMatchObject({ verdict: "exact", matched: 6, missing: [], surplus: [] });
  });

  it("is buildable from the set when the set holds everything the model needs, and lists what the set has left over, flagging a part LDraw has none of", () => {
    const result = match("9002-1", []);
    expect(result).toMatchObject({
      verdict: "buildable",
      matched: 0,
      missing: [],
      surplus: [{ part: "4025", color: BLACK, quantity: 2, ldraw: null }],
    });
  });

  it("fails on each piece the model needs that the set doesn't list, and keeps unmapped lines apart", () => {
    const result = match("9002-1", [line("ldraw:4092", BLACK, 2), line("ldraw:3815", RED, 1)]);
    expect(result).toMatchObject({
      verdict: "fails",
      missing: [{ part: "4092", color: BLACK, quantity: 2, category: PLATES_SPECIAL }],
      surplus: [{ part: "4025", color: BLACK, quantity: 2, category: PLATES_SPECIAL, ldraw: null }],
      unmapped: [{ part: "ldraw:3815", ldrawColor: RED, quantity: 1, reason: "part" }],
    });
    expect(decode(RealSetMatch, result).ok).toBe(true);
  });

  it("says when the set has no Rebrickable inventory", () => {
    expect(match("9999-1", [line("ldraw:3001", RED, 1)])).toMatchObject({
      verdict: "no-inventory",
      inventory: null,
    });
  });
});
