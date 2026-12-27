import { expect, it } from "vitest";
import { BomCounter } from "./bom-counter.ts";
import {
  resolveLines,
  soldAssembled,
  toCatalog,
  type Crosswalk,
  type PartCrosswalkEntry,
} from "./catalog-ids.ts";
import {
  brickLinkWantedListXml,
  plainBomCsv,
  rebrickableCsv,
  type UncountedItem,
} from "./export-formats.ts";

const DISCLAIMER = "LEGO® is a trademark of the LEGO Group, which does not endorse this project.";

const crosswalk: Crosswalk = {
  parts: new Map([["ldraw:3001", { rebrickable: "3001", bricklink: "3001" }]]),
  colors: new Map([[4, { rebrickable: 4, bricklink: 5 }]]),
};

function quantity(held: ReadonlyArray<{ readonly quantity: number }>): number {
  return held.reduce((sum, line) => sum + line.quantity, 0);
}

function lines() {
  const counter = new BomCounter(["ldraw:3001"], [4]);
  counter.add(0, 4, 2);
  return counter.lines();
}

it("carries the trademark disclaimer in the exports that can hold free text", () => {
  const xml = brickLinkWantedListXml(toCatalog(lines(), crosswalk, "bricklink").lines, DISCLAIMER);
  expect(xml.split("\n").slice(0, 3)).toEqual([
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<!-- ${DISCLAIMER} -->`,
    "<INVENTORY>",
  ]);
  const rows = plainBomCsv(resolveLines(lines(), crosswalk), crosswalk, [], DISCLAIMER)
    .trimEnd()
    .split("\r\n");
  expect(rows.at(-1)).toBe(`,,,,,,,,"${DISCLAIMER}"`);
});

it("lists a stickered brick only BrickLink sells whole there, and as the brick and its sticker for Rebrickable", () => {
  const stickered: Crosswalk = {
    ...crosswalk,
    parts: new Map<string, PartCrosswalkEntry>([
      ...crosswalk.parts,
      [
        "ldraw:my-sign",
        {
          rebrickable: null,
          bricklink: "3001pb01",
          components: [
            { part: "ldraw:3001", color: 16 },
            { part: "ldraw:my-sticker", color: 16 },
          ],
        },
      ],
    ]),
  };
  const counter = new BomCounter(["ldraw:my-sign"], [4]);
  counter.add(0, 4, 3);
  const [rebrickable, bricklink] = (["rebrickable", "bricklink"] as const).map((system) => {
    const { lines: sold, unmapped } = toCatalog(counter.lines(), stickered, system);
    return {
      sold: sold.map((line) => [line.part, line.quantity]),
      unmapped: unmapped.map((line) => [line.part, line.quantity]),
    };
  });

  expect(rebrickable).toEqual({ sold: [["3001", 3]], unmapped: [["ldraw:my-sticker", 3]] });
  expect(bricklink).toEqual({ sold: [["3001pb01", 3]], unmapped: [] });
});

it("refuses text that would end the XML comment early", () => {
  expect(() => brickLinkWantedListXml([], "not -- allowed")).toThrow("XML comment");
});

it("keeps a custom part from an imported file out of the buyable and unmapped lines, and notes it in the plain CSV", () => {
  const custom = "custom:0123456789ab/mybrick.dat";
  const counter = new BomCounter(["ldraw:3001", custom], [4]);
  counter.add(0, 4, 2);
  counter.add(1, 4, 3);

  const rebrickable = toCatalog(counter.lines(), crosswalk, "rebrickable");

  expect(rebrickable.lines).toEqual([
    { part: "3001", color: 4, quantity: 2, fromKeywordOnly: false, stickerSheet: false },
  ]);
  expect(rebrickable.unmapped).toEqual([]);
  expect(rebrickable.custom).toEqual([
    { part: custom, ldrawColor: 4, quantity: 3, expandedFrom: null },
  ]);
  const rows = plainBomCsv(
    resolveLines(counter.lines(), crosswalk),
    crosswalk,
    [],
    DISCLAIMER,
  ).split("\r\n");
  expect(rows).toContain(`${custom},4,3,,4,,5,,"custom part from an imported file, not buyable"`);
});

it("writes a colour my model's own file defines by the code and name the file gives it, in a part's row and in a not-counted row, and leaves LDraw's own colours as they are", () => {
  const madeUpHere = 0x9000000;
  const counter = new BomCounter(
    ["ldraw:3001", "custom:0123456789ab/my-sign.dat"],
    [4, madeUpHere],
  );
  counter.add(0, 4, 2);
  counter.add(0, madeUpHere, 1);
  counter.add(1, madeUpHere, 3);
  const notCounted: UncountedItem = {
    source: "world file",
    item: "ldraw:3002",
    ldrawColor: madeUpHere,
    quantity: 1,
    why: "notLoaded",
    reason: "missing",
  };
  const rows = plainBomCsv(
    resolveLines(counter.lines(), crosswalk),
    crosswalk,
    [notCounted],
    DISCLAIMER,
    (ldrawColor) => (ldrawColor === madeUpHere ? { code: 9000, name: "My_Pearl" } : null),
  )
    .trimEnd()
    .split("\r\n")
    .slice(1, -1);
  expect(rows).toEqual([
    'custom:0123456789ab/my-sign.dat,9000,3,,,,,,"custom part from an imported file, not buyable; colour My_Pearl is defined by the model\'s own file"',
    "ldraw:3001,4,2,3001,4,3001,5,,",
    "ldraw:3001,9000,1,3001,,3001,,,colour My_Pearl is defined by the model's own file",
    "ldraw:3002,9000,1,,,,,,not counted (world file): missing",
  ]);
});

it("writes a name from an imported file that starts like a formula as text in the spreadsheet", () => {
  const uncounted: UncountedItem = {
    source: "model.mpd",
    item: '=HYPERLINK("https://example.com")',
    ldrawColor: null,
    quantity: 1,
    why: "partNotFound",
    reason: "missing",
  };
  const [, row] = plainBomCsv([], crosswalk, [uncounted], DISCLAIMER).split("\r\n");
  expect(row).toBe(
    `"'=HYPERLINK(""https://example.com"")",,1,,,,,,not counted (model.mpd): missing`,
  );
});

it("lists a sticker neither catalog sells alone as not sold alone, in both catalogs' unmapped lines and in the plain CSV's note", () => {
  const sticker = "ldraw:4188571a";
  const stickers: Crosswalk = {
    ...crosswalk,
    parts: new Map([[sticker, { rebrickable: null, bricklink: null, notSoldAlone: true }]]),
  };
  const counter = new BomCounter([sticker], [4]);
  counter.add(0, 4, 2);

  const unmapped = (["rebrickable", "bricklink"] as const).map(
    (system) => toCatalog(counter.lines(), stickers, system).unmapped,
  );
  const rows = plainBomCsv(resolveLines(counter.lines(), stickers), stickers, [], DISCLAIMER).split(
    "\r\n",
  );

  const line = { part: sticker, ldrawColor: 4, quantity: 2, expandedFrom: null };
  expect(unmapped).toEqual([
    [{ ...line, missing: "part", notSoldAlone: true }],
    [{ ...line, missing: "part", notSoldAlone: true }],
  ]);
  expect(rows).toContain(`${sticker},4,2,,4,,5,,not sold alone`);
});

it("asks BrickLink and Rebrickable for one sticker sheet, at each catalog's sheet colour, however many of its stickers the parts use in whatever colours, and remarks every BrickLink lot whose id came from an LDraw keyword only", () => {
  const sheet = { rebrickable: "43822", bricklink: "10020stk01", bricklinkFromKeywordOnly: true };
  const stickers: Crosswalk = {
    parts: new Map<string, PartCrosswalkEntry>([
      ["ldraw:4174735a", { ...sheet, stickerSheet: true }],
      ["ldraw:4174735b", { ...sheet, stickerSheet: true }],
      [
        "ldraw:973p8o",
        { rebrickable: "973pb0278", bricklink: "973pb0278", bricklinkFromKeywordOnly: true },
      ],
      ["ldraw:3001", { rebrickable: "3001", bricklink: "3001" }],
    ]),
    colors: new Map([
      [0, { rebrickable: 0, bricklink: 11 }],
      [4, { rebrickable: 4, bricklink: 5 }],
      [32, { rebrickable: 32, bricklink: null }],
    ]),
    stickerSheetColor: { rebrickable: 9999, bricklink: 0 },
  };
  const counter = new BomCounter(
    ["ldraw:4174735a", "ldraw:4174735b", "ldraw:973p8o", "ldraw:3001"],
    [0, 4, 32],
  );
  counter.add(0, 0, 3);
  counter.add(0, 32, 4);
  counter.add(1, 0, 1);
  counter.add(2, 4, 2);
  counter.add(3, 4, 5);

  const xml = brickLinkWantedListXml(
    toCatalog(counter.lines(), stickers, "bricklink").lines,
    DISCLAIMER,
  );
  const csv = rebrickableCsv(toCatalog(counter.lines(), stickers, "rebrickable").lines);

  expect(xml.split("\n").slice(3, -2)).toEqual([
    "  <ITEM>",
    "    <ITEMTYPE>P</ITEMTYPE>",
    "    <ITEMID>10020stk01</ITEMID>",
    "    <COLOR>0</COLOR>",
    "    <MINQTY>1</MINQTY>",
    "    <REMARKS>BrickLink id from an LDraw keyword only</REMARKS>",
    "  </ITEM>",
    "  <ITEM>",
    "    <ITEMTYPE>P</ITEMTYPE>",
    "    <ITEMID>3001</ITEMID>",
    "    <COLOR>5</COLOR>",
    "    <MINQTY>5</MINQTY>",
    "  </ITEM>",
    "  <ITEM>",
    "    <ITEMTYPE>P</ITEMTYPE>",
    "    <ITEMID>973pb0278</ITEMID>",
    "    <COLOR>5</COLOR>",
    "    <MINQTY>2</MINQTY>",
    "    <REMARKS>BrickLink id from an LDraw keyword only</REMARKS>",
    "  </ITEM>",
  ]);
  expect(csv).toBe("Part,Color,Quantity\r\n3001,4,5\r\n43822,9999,1\r\n973pb0278,4,2\r\n");
});

it("tells each catalog how many stickers its sheet lines take in and how many sheets they make, so its lines and what it leaves unmapped come to the parts less that fold, when BrickLink folds a sticker into its sheet that Rebrickable has no id for and lists one by one", () => {
  const stickers: Crosswalk = {
    parts: new Map<string, PartCrosswalkEntry>([
      ["ldraw:004283a", { rebrickable: "004283", bricklink: "361stk01", stickerSheet: true }],
      ["ldraw:004283b", { rebrickable: "004283", bricklink: "361stk01", stickerSheet: true }],
      ["ldraw:004283c", { rebrickable: null, bricklink: "361stk01", stickerSheet: true }],
      ["ldraw:3001", { rebrickable: "3001", bricklink: "3001" }],
    ]),
    colors: new Map([
      [4, { rebrickable: 4, bricklink: 5 }],
      [15, { rebrickable: 15, bricklink: 1 }],
    ]),
    stickerSheetColor: { rebrickable: 9999, bricklink: 0 },
  };
  const counter = new BomCounter(
    ["ldraw:004283a", "ldraw:004283b", "ldraw:004283c", "ldraw:3001"],
    [4, 15],
  );
  counter.add(0, 15, 2);
  counter.add(1, 15, 1);
  counter.add(2, 15, 3);
  counter.add(3, 4, 5);
  const parts = counter.total();
  const foldOf = (system: "rebrickable" | "bricklink") => {
    const catalog = toCatalog(counter.lines(), stickers, system);
    const { folded } = catalog;
    return {
      folded,
      linesAndUnmapped: quantity(catalog.lines) + quantity(catalog.unmapped),
      partsLessFold: parts - (folded.stickers - folded.sheets),
    };
  };

  expect({ parts, rebrickable: foldOf("rebrickable"), bricklink: foldOf("bricklink") }).toEqual({
    parts: 11,
    rebrickable: { folded: { stickers: 3, sheets: 1 }, linesAndUnmapped: 9, partsLessFold: 9 },
    bricklink: { folded: { stickers: 6, sheets: 1 }, linesAndUnmapped: 6, partsLessFold: 6 },
  });
});

it("reports a sticker sheet unmapped in the plain CSV, the Rebrickable CSV and the BrickLink XML alike when the crosswalk gives no sheet colour, never at a sticker's own colour", () => {
  const sheet = { rebrickable: "43822", bricklink: "10020stk01", bricklinkFromKeywordOnly: true };
  const noSheetColour: Crosswalk = {
    parts: new Map<string, PartCrosswalkEntry>([
      ["ldraw:4174735a", { ...sheet, stickerSheet: true }],
      ["ldraw:3001", { rebrickable: "3001", bricklink: "3001" }],
    ]),
    colors: new Map([
      [0, { rebrickable: 0, bricklink: 11 }],
      [4, { rebrickable: 4, bricklink: 5 }],
    ]),
  };
  const counter = new BomCounter(["ldraw:4174735a", "ldraw:3001"], [0, 4]);
  counter.add(0, 0, 3);
  counter.add(1, 4, 5);
  const rebrickable = toCatalog(counter.lines(), noSheetColour, "rebrickable");
  const brickLink = toCatalog(counter.lines(), noSheetColour, "bricklink");
  const unmappedSticker = {
    part: "ldraw:4174735a",
    ldrawColor: 0,
    quantity: 3,
    expandedFrom: null,
    missing: "color",
  };

  expect(rebrickable.unmapped).toEqual([unmappedSticker]);
  expect(brickLink.unmapped).toEqual([unmappedSticker]);
  expect(rebrickableCsv(rebrickable.lines)).toBe("Part,Color,Quantity\r\n3001,4,5\r\n");
  expect(brickLinkWantedListXml(brickLink.lines, DISCLAIMER)).not.toContain("10020stk01");
  expect(
    plainBomCsv(resolveLines(counter.lines(), noSheetColour), noSheetColour, [], DISCLAIMER).split(
      "\r\n",
    ),
  ).toContain("ldraw:4174735a,0,3,43822,,10020stk01,,,BrickLink id from an LDraw keyword only");
});

it("keeps a piece of a part out of both catalogs' lots and out of what they leave unmapped, and still reports a part with no id as unmapped", () => {
  const withHose: Crosswalk = {
    ...crosswalk,
    parts: new Map<string, PartCrosswalkEntry>([
      ...crosswalk.parts,
      ["ldraw:my-section", { rebrickable: null, bricklink: null, pieceOfPart: true }],
    ]),
  };
  const counter = new BomCounter(["ldraw:3001", "ldraw:my-section", "ldraw:my-unknown"], [4]);
  counter.add(0, 4, 2);
  counter.add(1, 4, 24);
  counter.add(2, 4, 1);

  expect(
    (["rebrickable", "bricklink"] as const).map((system) => {
      const catalog = toCatalog(counter.lines(), withHose, system);
      return {
        lots: catalog.lines.map((line) => [line.part, line.quantity]),
        unmapped: catalog.unmapped.map((line) => [line.part, line.quantity]),
        pieces: catalog.pieces.map((line) => [line.part, line.quantity]),
      };
    }),
  ).toEqual(
    [1, 2].map(() => ({
      lots: [["3001", 2]],
      unmapped: [["ldraw:my-unknown", 1]],
      pieces: [["ldraw:my-section", 24]],
    })),
  );
});

const YELLOW = 14;
const BLUE = 1;

const withFigures: Crosswalk = {
  parts: new Map<string, PartCrosswalkEntry>([
    [
      "ldraw:my-torso",
      {
        rebrickable: null,
        bricklink: null,
        assembledAs: [
          {
            assembly: "ldraw:my-red-armed-figure",
            with: [
              { part: "ldraw:my-arm", color: 4, quantity: 2 },
              { part: "ldraw:my-hand", color: YELLOW, quantity: 2 },
            ],
          },
          {
            assembly: "ldraw:my-figure",
            with: [
              { part: "ldraw:my-arm", color: 16, quantity: 2 },
              { part: "ldraw:my-hand", color: YELLOW, quantity: 2 },
            ],
          },
        ],
      },
    ],
    ["ldraw:my-figure", { rebrickable: "figure", bricklink: null }],
    ["ldraw:my-red-armed-figure", { rebrickable: "red-armed", bricklink: "red-armed-b" }],
    ["ldraw:my-arm", { rebrickable: "arm", bricklink: "arm-b" }],
    ["ldraw:my-hand", { rebrickable: "hand", bricklink: "hand-b" }],
  ]),
  colors: new Map([
    [4, { rebrickable: 4, bricklink: 5 }],
    [BLUE, { rebrickable: BLUE, bricklink: 7 }],
    [YELLOW, { rebrickable: YELLOW, bricklink: 3 }],
  ]),
};

function figuresDrawnApart() {
  const counter = new BomCounter(
    ["ldraw:my-torso", "ldraw:my-arm", "ldraw:my-hand"],
    [4, BLUE, YELLOW],
  );
  counter.add(0, BLUE, 3);
  counter.add(1, BLUE, 4);
  counter.add(1, 4, 2);
  counter.add(0, 4, 1);
  counter.add(2, YELLOW, 7);
  return counter.lines();
}

it("lists a part a shop sells only assembled as the first assembly the plan draws every piece of, in the assembly's own colours and as many as are complete, and leaves the rest as drawn", () => {
  expect(
    (["rebrickable", "bricklink"] as const).map((system) => {
      const catalog = toCatalog(figuresDrawnApart(), withFigures, system);
      return {
        lots: catalog.lines.map((line) => [line.part, line.color, line.quantity]),
        unmapped: catalog.unmapped.map((line) => [line.part, line.ldrawColor, line.quantity]),
      };
    }),
  ).toEqual([
    {
      lots: [
        ["figure", BLUE, 2],
        ["hand", YELLOW, 1],
        ["red-armed", BLUE, 1],
      ],
      unmapped: [["ldraw:my-torso", 4, 1]],
    },
    {
      lots: [
        ["arm-b", 7, 4],
        ["hand-b", 3, 5],
        ["red-armed-b", 7, 1],
      ],
      unmapped: [
        ["ldraw:my-torso", BLUE, 2],
        ["ldraw:my-torso", 4, 1],
      ],
    },
  ]);
});

it("says in the spreadsheet how many pieces the plan draws each assembled part as, and counts them", () => {
  const resolved = resolveLines(figuresDrawnApart(), withFigures);
  const rows = plainBomCsv(resolved, withFigures, [], DISCLAIMER).trimEnd().split("\r\n");
  expect([soldAssembled(resolved), rows.slice(1, -1)]).toEqual([
    { pieces: 15, parts: 3 },
    [
      "ldraw:my-hand,14,1,hand,14,hand-b,3,,",
      "ldraw:my-torso,4,1,,4,,5,,",
      "ldraw:my-red-armed-figure,1,1,red-armed,1,red-armed-b,7,,sold assembled: the plan draws it as 5 separate pieces",
      "ldraw:my-figure,1,2,figure,1,,7,,sold assembled: the plan draws it as 10 separate pieces",
    ],
  ]);
});
