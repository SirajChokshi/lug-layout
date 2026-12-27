import { describe, expect, it } from "vitest";
import type { Crosswalk } from "@brr/domain/catalog-ids";
import { setMatch, type ModelLine } from "@brr/domain/set-match";
import { RealSetMatch } from "@brr/schema/bundle";
import { decode } from "@brr/schema/decode";
import type { AssemblyComponent } from "./assembly-compositions.ts";
import { SetInventories } from "./set-inventory.ts";

const RED = 4;
const WHITE = 15;
const BLACK = 0;
const ANY_COLOR = 9999;

const crosswalk: Crosswalk = {
  parts: new Map([
    ["ldraw:3001", { rebrickable: "3001", bricklink: null }],
    ["ldraw:3001p11", { rebrickable: "3001pr0011", bricklink: null }],
    ["ldraw:3023", { rebrickable: "3023", bricklink: null }],
    ["ldraw:3626c", { rebrickable: "3626c", bricklink: null }],
    ["ldraw:4092", { rebrickable: "4092", bricklink: null }],
    ["ldraw:3815", { rebrickable: null, bricklink: null }],
    ["ldraw:hose-section", { rebrickable: null, bricklink: null, pieceOfPart: true }],
    ["ldraw:sticker-a", { rebrickable: "sheet", bricklink: "sheet", stickerSheet: true }],
    ["ldraw:sticker-b", { rebrickable: "sheet", bricklink: "sheet", stickerSheet: true }],
  ]),
  colors: new Map([
    [RED, { rebrickable: RED, bricklink: null }],
    [WHITE, { rebrickable: WHITE, bricklink: null }],
    [BLACK, { rebrickable: BLACK, bricklink: null }],
  ]),
  stickerSheetColor: { rebrickable: ANY_COLOR, bricklink: 0 },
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
    { id: "5", version: "1", set_num: "9004-1" },
  ],
  inventoryParts: [
    row("1", "3001", RED, 2),
    row("1", "3001", RED, 1, true),
    row("1", "3023", RED, 2),
    row("2", "3626c", WHITE, 1),
    row("3", "4025", BLACK, 2),
    row("4", "3001", WHITE, 1),
    row("5", "sheet", ANY_COLOR, 1),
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
    compositionOf: () => undefined,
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

  it("leaves the sections a file draws a hose in out of the comparison, neither needed from the set nor unmapped", () => {
    const result = match("9002-1", [line("ldraw:hose-section", BLACK, 48)]);
    expect([result.verdict, result.missing, result.unmapped]).toEqual(["buildable", [], []]);
  });

  it("counts a sticker sheet once at the sheet's own colour, however many of its stickers the model places", () => {
    expect(
      match("9004-1", [line("ldraw:sticker-a", WHITE, 1), line("ldraw:sticker-b", RED, 2)]),
    ).toMatchObject({ verdict: "exact", missing: [], surplus: [] });
  });

  it("says when the set has no Rebrickable inventory", () => {
    expect(match("9999-1", [line("ldraw:3001", RED, 1)])).toMatchObject({
      verdict: "no-inventory",
      inventory: null,
    });
  });
});

describe("badge L2, a part the set lists only assembled", () => {
  const YELLOW = 14;
  const printedTorso = "973c27h01pr1271";
  const torsoCrosswalk: Crosswalk = {
    parts: new Map([
      [
        "ldraw:973p1j",
        {
          rebrickable: null,
          bricklink: null,
          assembledAs: [
            {
              assembly: "ldraw:76382p1j",
              with: [
                { part: "ldraw:3818", color: 16, quantity: 1 },
                { part: "ldraw:3819", color: 16, quantity: 1 },
                { part: "ldraw:3820", color: YELLOW, quantity: 2 },
              ],
            },
          ],
        },
      ],
      ["ldraw:76382p1j", { rebrickable: printedTorso, bricklink: null }],
      ["ldraw:3818", { rebrickable: "3818", bricklink: null }],
      ["ldraw:3819", { rebrickable: "3819", bricklink: null }],
      ["ldraw:3820", { rebrickable: "3820", bricklink: null }],
    ]),
    colors: new Map(
      [WHITE, RED, YELLOW].map((color) => [color, { rebrickable: color, bricklink: null }]),
    ),
  };
  const sets = new SetInventories({
    inventories: [
      { id: "20", version: "1", set_num: "9020-1" },
      { id: "21", version: "1", set_num: "9021-1" },
    ],
    inventoryParts: [
      row("20", printedTorso, WHITE, 1),
      row("21", printedTorso, WHITE, 1),
      row("21", "3818", WHITE, 1),
      row("21", "3819", WHITE, 1),
      row("21", "3820", YELLOW, 2),
    ],
    inventoryMinifigs: [],
    inventorySets: [],
  });

  function matchTorso(lines: ReadonlyArray<ModelLine>, set = "9020-1") {
    return setMatch({
      set,
      inventory: sets.setInventory(set),
      lines,
      crosswalk: torsoCrosswalk,
      familyOf: (part) => part,
      ldrawOf: () => null,
      categoryOf: () => null,
      compositionOf: () => undefined,
    });
  }

  it("matches a printed torso the file draws as a torso, two arms and two hands to the one assembled torso the set lists, and not when an arm is another colour than the assembly's", () => {
    const hands = line("ldraw:3820", YELLOW, 2);
    const drawnApart = [
      line("ldraw:973p1j", WHITE, 1),
      line("ldraw:3818", WHITE, 1),
      line("ldraw:3819", WHITE, 1),
      hands,
    ];
    expect(matchTorso(drawnApart)).toMatchObject({
      verdict: "exact",
      matched: 1,
      missing: [],
      surplus: [],
      unmapped: [],
    });
    const oneRedArm = [
      line("ldraw:973p1j", WHITE, 1),
      line("ldraw:3818", WHITE, 1),
      line("ldraw:3819", RED, 1),
      hands,
    ];
    expect(matchTorso(oneRedArm)).toMatchObject({
      verdict: "fails",
      matched: 0,
      surplus: [{ part: printedTorso, color: WHITE, quantity: 1 }],
      unmapped: [{ part: "ldraw:973p1j", ldrawColor: WHITE, quantity: 1, reason: "part" }],
    });
  });

  it("goes back to the pieces as drawn for an assembled part the set doesn't list, so a set that lists one assembled torso and another's arms and hands apart still matches two figures drawn apart", () => {
    const twoDrawnApart = [
      line("ldraw:973p1j", WHITE, 2),
      line("ldraw:3818", WHITE, 2),
      line("ldraw:3819", WHITE, 2),
      line("ldraw:3820", YELLOW, 4),
    ];
    expect(matchTorso(twoDrawnApart, "9021-1")).toMatchObject({
      verdict: "exact",
      matched: 5,
      missing: [],
      surplus: [],
      unmapped: [{ part: "ldraw:973p1j", ldrawColor: WHITE, quantity: 1, reason: "part" }],
    });
  });
});

describe("badge L2, a set's assembly line counted as its component parts", () => {
  const BLUE = 1;
  const DARK_BLUISH_GRAY = 72;
  const hipsAndBlueLegs = "970c28";
  const myOldMinifig = [
    line("ldraw:3815", RED, 1),
    line("ldraw:3816", BLUE, 1),
    line("ldraw:3817", BLUE, 1),
    line("ldraw:3022", DARK_BLUISH_GRAY, 1),
  ];
  const assemblyCrosswalk: Crosswalk = {
    parts: new Map([
      ["ldraw:3815", { rebrickable: "3815", bricklink: null }],
      ["ldraw:3816", { rebrickable: "3816", bricklink: null }],
      ["ldraw:3817", { rebrickable: "3817", bricklink: null }],
      ["ldraw:3022", { rebrickable: "3022", bricklink: null }],
      ["ldraw:970c28", { rebrickable: hipsAndBlueLegs, bricklink: null }],
    ]),
    colors: new Map(
      [RED, BLUE, DARK_BLUISH_GRAY].map((color) => [
        color,
        { rebrickable: color, bricklink: null },
      ]),
    ),
  };
  const sets = new SetInventories({
    inventories: [{ id: "10", version: "1", set_num: "9010-1" }],
    inventoryParts: [row("10", hipsAndBlueLegs, RED, 1), row("10", "3022", DARK_BLUISH_GRAY, 1)],
    inventoryMinifigs: [],
    inventorySets: [],
  });
  const hipsAndLegs: ReadonlyArray<AssemblyComponent> = [
    { part: "3815", color: null, quantity: 1 },
    { part: "3816", color: BLUE, quantity: 1 },
    { part: "3817", color: BLUE, quantity: 1 },
  ];
  const composed = (part: string) => (part === hipsAndBlueLegs ? hipsAndLegs : undefined);

  function matchAssembly(
    lines: ReadonlyArray<ModelLine>,
    compositionOf: (part: string) => ReadonlyArray<AssemblyComponent> | undefined,
  ) {
    return setMatch({
      set: "9010-1",
      inventory: sets.setInventory("9010-1"),
      lines,
      crosswalk: assemblyCrosswalk,
      familyOf: (part) => part,
      ldrawOf: () => null,
      categoryOf: () => null,
      compositionOf,
    });
  }

  it("matches a user's own file that places the hips and legs apart (my-old-minifig.ldr) to a set listing them as one assembly, once the assembly's composition is pinned", () => {
    expect(matchAssembly(myOldMinifig, composed)).toMatchObject({
      verdict: "exact",
      matched: 4,
      missing: [],
      surplus: [],
    });
    expect(matchAssembly(myOldMinifig, () => undefined)).toMatchObject({
      verdict: "fails",
      matched: 1,
      missing: [
        { part: "3815", color: RED, quantity: 1 },
        { part: "3816", color: BLUE, quantity: 1 },
        { part: "3817", color: BLUE, quantity: 1 },
      ],
      surplus: [{ part: hipsAndBlueLegs, color: RED, quantity: 1 }],
    });
    expect(matchAssembly([line("ldraw:3022", DARK_BLUISH_GRAY, 1)], composed)).toMatchObject({
      verdict: "buildable",
      surplus: [
        { part: "3815", color: RED, quantity: 1 },
        { part: "3816", color: BLUE, quantity: 1 },
        { part: "3817", color: BLUE, quantity: 1 },
      ],
    });
  });

  it("matches a model that places the assembly whole before breaking any line into parts", () => {
    expect(
      matchAssembly(
        [line("ldraw:970c28", RED, 1), line("ldraw:3022", DARK_BLUISH_GRAY, 1)],
        composed,
      ),
    ).toMatchObject({ verdict: "exact", matched: 2, missing: [], surplus: [] });
  });
});
