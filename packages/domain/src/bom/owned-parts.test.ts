import { describe, expect, it } from "vitest";
import { catalogOf, resolveLines, type Crosswalk } from "./catalog-ids.ts";
import { rebrickableCsv } from "./export-formats.ts";
import {
  EXACT_PARTS_ONLY,
  ownVsBuy,
  partsLedger,
  readOwnedPartsCsv,
  type OwnedEquivalents,
  type OwnedParts,
} from "./owned-parts.ts";

const CUSTOM_BRICK = "custom:0f3a9c/my-brick.dat";

const crosswalk: Crosswalk = {
  parts: new Map([
    ["ldraw:3001", { rebrickable: "3001", bricklink: "3001" }],
    ["ldraw:3001old", { rebrickable: "3001", bricklink: "3001old" }],
    ["ldraw:3811", { rebrickable: "3811", bricklink: "3811" }],
    ["ldraw:973c01", { rebrickable: null, bricklink: "973c01" }],
    [
      "ldraw:hose",
      {
        rebrickable: null,
        bricklink: null,
        components: [
          { part: "ldraw:hose-end", color: 16 },
          { part: "ldraw:hose-end", color: 0 },
        ],
      },
    ],
    ["ldraw:hose-end", { rebrickable: "end", bricklink: "end" }],
    ["ldraw:hose-moulded", { rebrickable: "hose-assembly", bricklink: null }],
  ]),
  colors: new Map([
    [0, { rebrickable: 0, bricklink: 11 }],
    [2, { rebrickable: 2, bricklink: 6 }],
    [4, { rebrickable: 4, bricklink: 5 }],
    [14, { rebrickable: 14, bricklink: 3 }],
  ]),
};

const minifig: Crosswalk = {
  ...crosswalk,
  parts: new Map(
    ["hips", "leg", "tile-a", "hips-and-legs"].map((part) => [
      `ldraw:${part}`,
      { rebrickable: part, bricklink: part },
    ]),
  ),
};

const minifigParts: OwnedEquivalents = {
  mouldOf: (part) => (part === "tile-b" ? "tile-a" : part),
  compositionOf: (part) =>
    part === "hips-and-legs"
      ? [
          { part: "hips", color: null, quantity: 1 },
          { part: "leg", color: 0, quantity: 2 },
        ]
      : undefined,
};

function owning(csv: string): OwnedParts {
  const read = readOwnedPartsCsv("mine.csv", csv);
  if (!read.ok) throw new Error(read.problem);
  return read.owned;
}

describe("readOwnedPartsCsv", () => {
  it.each([
    ["semicolons", ";"],
    ["tabs", "\t"],
  ])("reads a list a spreadsheet saved again with %s", (_name, delimiter) => {
    const rows = [
      ["Part", "Color", "Quantity", "Note"],
      ["3001", "4", "6", "red, bright"],
    ];
    expect(owning(rows.map((row) => row.join(delimiter)).join("\n")).parts).toEqual([
      { part: "3001", color: 4, quantity: 6 },
    ]);
  });

  it("reads every row after a cell with an inch mark in it", () => {
    const owned = owning('Part,Color,Quantity,Note\n3001,4,6,Box 12" wide\n3811,2,3,Shelf\n');
    expect([owned.total, owned.rejected]).toEqual([9, []]);
  });

  it("refuses a file with a quote that never closes instead of losing the rows after it", () => {
    expect(
      readOwnedPartsCsv("mine.csv", 'Part,Color,Quantity,Note\n3001,4,6,"Box\n3811,2,3,Shelf\n'),
    ).toEqual({
      ok: false,
      problem:
        "mine.csv: line 2 opens a quote that is never closed, so the rows after it can't be read",
    });
  });

  it("reads Part, Color and Quantity in any column order and case, sums repeated rows and lists the rows it can't read by line", () => {
    const read = readOwnedPartsCsv(
      "mine.csv",
      [
        "\uFEFFquantity,Is Spare,COLOR,Part",
        '6,False,4,"3001"',
        "",
        "2,False,4,3001",
        "five,False,2,3811",
        '1,False,14,"a ""quoted"",\rid"',
        "0,False,2,3811",
        "3,False,2.5,3811",
        "3,False,-1,3811",
        "1,False",
        "9007199254740993,False,4,3001",
      ].join("\r\n"),
    );

    expect(read).toEqual({
      ok: true,
      owned: {
        name: "mine.csv",
        parts: [
          { part: "3001", color: 4, quantity: 8 },
          { part: 'a "quoted",\rid', color: 14, quantity: 1 },
          { part: "3811", color: -1, quantity: 3 },
        ],
        total: 12,
        rejected: [
          { line: 5, text: "five,False,2,3811" },
          { line: 8, text: "0,False,2,3811" },
          { line: 9, text: "3,False,2.5,3811" },
          { line: 11, text: "1,False" },
          { line: 12, text: "9007199254740993,False,4,3001" },
        ],
      },
    });
  });

  it("refuses a file whose first row doesn't name all three columns", () => {
    expect(readOwnedPartsCsv("parts.csv", "Part,Colour,Qty\n3001,4,1\n")).toEqual({
      ok: false,
      problem: "parts.csv: the first row must name the columns Part, Color and Quantity",
    });
    expect(readOwnedPartsCsv("empty.csv", "").ok).toBe(false);
  });

  it("refuses a large table of other columns from its first row", () => {
    const otherTable = "inventory_id,part_num,color_id,quantity\n".concat(
      "1,3001,4,10\n".repeat(3_000_000),
    );

    expect(readOwnedPartsCsv("inventory_parts.csv", otherTable)).toEqual({
      ok: false,
      problem: "inventory_parts.csv: the first row must name the columns Part, Color and Quantity",
    });
  }, 1_000);
});

describe("ownVsBuy", () => {
  it("takes owned parts only through the crosswalk's Rebrickable ids, line by line, buys the rest and leaves custom parts out", () => {
    const lines = resolveLines(
      [
        { part: "ldraw:3001", ldrawColor: 4, quantity: 5 },
        { part: "ldraw:3001old", ldrawColor: 4, quantity: 4 },
        { part: "ldraw:3811", ldrawColor: 2, quantity: 2 },
        { part: "ldraw:3811", ldrawColor: 72, quantity: 1 },
        { part: "ldraw:973c01", ldrawColor: 14, quantity: 1 },
        { part: "ldraw:hose", ldrawColor: 4, quantity: 2 },
        { part: CUSTOM_BRICK, ldrawColor: 4, quantity: 3 },
      ],
      crosswalk,
    );
    const owned = owning(
      [
        "Part,Color,Quantity",
        "3001,4,7",
        "ldraw:3811,2,2",
        "3811,72,1",
        "end,0,1",
        "end,4,5",
        "hose-assembly,4,2",
        "nope,4,3",
        "3811,999,1",
        "nope,999,1",
        `${CUSTOM_BRICK},4,3`,
      ].join("\n"),
    );

    const result = ownVsBuy(lines, crosswalk, owned, EXACT_PARTS_ONLY);

    expect(
      result.lines.map((line) => [line.part, line.ldrawColor, line.quantity, line.own, line.buy]),
    ).toEqual([
      ["ldraw:3001", 4, 5, 5, 0],
      ["ldraw:3001old", 4, 4, 2, 2],
      ["ldraw:3811", 2, 2, 0, 2],
      ["ldraw:3811", 72, 1, 0, 1],
      ["ldraw:973c01", 14, 1, 0, 1],
      ["ldraw:hose-end", 4, 2, 2, 0],
      ["ldraw:hose-end", 0, 2, 1, 1],
    ]);
    expect({
      own: result.own,
      buy: result.buy,
      unmatched: result.unmatched,
      custom: result.custom,
    }).toEqual({ own: 10, buy: 7, unmatched: 2, custom: 3 });
    expect(result.unknown).toEqual([
      { part: "ldraw:3811", color: 2, quantity: 2, missing: "part" },
      { part: "3811", color: 72, quantity: 1, missing: "color" },
      { part: "nope", color: 4, quantity: 3, missing: "part" },
      { part: "3811", color: 999, quantity: 1, missing: "color" },
      { part: "nope", color: 999, quantity: 1, missing: "part-and-color" },
      { part: CUSTOM_BRICK, color: 4, quantity: 3, missing: "part" },
    ]);
    expect(result.shortfall).toEqual([
      { part: "ldraw:3001old", ldrawColor: 4, quantity: 2, expandedFrom: null },
      { part: "ldraw:3811", ldrawColor: 2, quantity: 2, expandedFrom: null },
      { part: "ldraw:3811", ldrawColor: 72, quantity: 1, expandedFrom: null },
      { part: "ldraw:973c01", ldrawColor: 14, quantity: 1, expandedFrom: null },
      { part: "ldraw:hose-end", ldrawColor: 0, quantity: 1, expandedFrom: "ldraw:hose" },
    ]);
  });

  it("takes a sticker sheet as owned or bought whole at the sheet colour, once per distinct sheet across its stickers' colours, so the shortfall asks for the sheet only when it isn't owned", () => {
    const sheet = { rebrickable: "43822", bricklink: "10020stk01", stickerSheet: true };
    const stickers: Crosswalk = {
      ...crosswalk,
      colors: new Map([...crosswalk.colors, [32, { rebrickable: 32, bricklink: null }]]),
      stickerSheetColor: { rebrickable: 9999, bricklink: 0 },
      parts: new Map([...crosswalk.parts, ["ldraw:4174735a", sheet], ["ldraw:4174735b", sheet]]),
    };
    const lines = resolveLines(
      [
        { part: "ldraw:4174735a", ldrawColor: 0, quantity: 3 },
        { part: "ldraw:4174735a", ldrawColor: 32, quantity: 4 },
        { part: "ldraw:4174735b", ldrawColor: 0, quantity: 1 },
        { part: "ldraw:3001", ldrawColor: 4, quantity: 5 },
      ],
      stickers,
    );
    const compared = (csv: string) => {
      const result = ownVsBuy(lines, stickers, owning(csv), EXACT_PARTS_ONLY);
      return {
        lines: result.lines.map((line) => [line.part, line.own, line.buy]),
        unknown: result.unknown,
        shortfall: rebrickableCsv(catalogOf(result.shortfall, stickers, "rebrickable").lines),
      };
    };

    expect(compared("Part,Color,Quantity\n43822,9999,1\n3001,4,5")).toEqual({
      lines: [
        ["ldraw:4174735a", 3, 0],
        ["ldraw:4174735a", 4, 0],
        ["ldraw:4174735b", 1, 0],
        ["ldraw:3001", 5, 0],
      ],
      unknown: [],
      shortfall: "Part,Color,Quantity\r\n",
    });
    expect(compared("Part,Color,Quantity\n3001,4,5")).toEqual({
      lines: [
        ["ldraw:4174735a", 0, 3],
        ["ldraw:4174735a", 0, 4],
        ["ldraw:4174735b", 0, 1],
        ["ldraw:3001", 5, 0],
      ],
      unknown: [],
      shortfall: "Part,Color,Quantity\r\n43822,9999,1\r\n",
    });
  });

  it("owns a part in another mould of the same colour, and the parts of an owned assembly no line takes whole, each owned piece once", () => {
    const lines = resolveLines(
      [
        { part: "ldraw:hips-and-legs", ldrawColor: 4, quantity: 1 },
        { part: "ldraw:hips", ldrawColor: 4, quantity: 3 },
        { part: "ldraw:leg", ldrawColor: 0, quantity: 5 },
        { part: "ldraw:leg", ldrawColor: 4, quantity: 1 },
        { part: "ldraw:tile-a", ldrawColor: 2, quantity: 6 },
        { part: "ldraw:tile-a", ldrawColor: 14, quantity: 1 },
      ],
      minifig,
    );

    const result = ownVsBuy(
      lines,
      minifig,
      owning("Part,Color,Quantity\nhips-and-legs,4,3\ntile-a,2,1\ntile-b,2,3"),
      minifigParts,
    );

    expect(
      result.lines.map(({ part, ldrawColor, own, buy, inOtherMoulds }) => [
        part,
        ldrawColor,
        own,
        buy,
        inOtherMoulds,
      ]),
    ).toEqual([
      ["ldraw:hips-and-legs", 4, 1, 0, []],
      ["ldraw:hips", 4, 2, 1, []],
      ["ldraw:leg", 0, 4, 1, []],
      ["ldraw:leg", 4, 0, 1, []],
      ["ldraw:tile-a", 2, 4, 2, [{ part: "tile-b", quantity: 3 }]],
      ["ldraw:tile-a", 14, 0, 1, []],
    ]);
    expect(result.unknown).toEqual([]);
  });
});

describe("partsLedger", () => {
  it("credits a tile that is itself an owned, unsplit assembly until the layout uses it whole", () => {
    const ledger = partsLedger(
      minifig,
      owning("Part,Color,Quantity\nhips-and-legs,4,1"),
      minifigParts,
    );
    const assembly = resolveLines(
      [{ part: "ldraw:hips-and-legs", ldrawColor: 4, quantity: 1 }],
      minifig,
    );

    const owned = ledger.budget().costOf(assembly, 0, true);
    ledger.use(assembly, 1);
    const used = ledger.budget().costOf(assembly, 0, true);

    expect({ owned, used }).toEqual({
      owned: { parts: 1, toBuy: 0, unbuyable: 0, left: 1 },
      used: { parts: 1, toBuy: 1, unbuyable: 0, left: 0 },
    });
  });
});
