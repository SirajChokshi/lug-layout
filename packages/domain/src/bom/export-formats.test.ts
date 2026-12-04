import { expect, it } from "vitest";
import { BomCounter } from "./bom-counter.ts";
import { resolveLines, toCatalog, type Crosswalk, type PartCrosswalkEntry } from "./catalog-ids.ts";
import { brickLinkWantedListXml, plainBomCsv, rebrickableCsv } from "./export-formats.ts";

const DISCLAIMER = "LEGO® is a trademark of the LEGO Group, which does not endorse this project.";

const crosswalk: Crosswalk = {
  parts: new Map([["ldraw:3001", { rebrickable: "3001", bricklink: "3001" }]]),
  colors: new Map([[4, { rebrickable: 4, bricklink: 5 }]]),
};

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
