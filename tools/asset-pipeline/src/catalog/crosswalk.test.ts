import { describe, expect, it } from "vitest";
import { deriveCrosswalk, type CrosswalkInputs, type LdrawPartFacts } from "./crosswalk.ts";

const CA_LICENSE = "Licensed under CC BY 4.0 : see CAreadme.txt";

function facts(title: string, ...keywords: string[]): LdrawPartFacts {
  return { title, keywords, ldrawOrg: "Part", license: CA_LICENSE, components: [] };
}

function shortcut(title: string, ...components: Array<[string, number]>): LdrawPartFacts {
  return {
    title,
    keywords: [],
    ldrawOrg: "Shortcut",
    license: CA_LICENSE,
    components: components.map(([id, color]) => ({ id, color })),
  };
}

const inputs: CrosswalkInputs = {
  apiParts: [
    { r: "3001", b: ["3001"], l: ["3001"] },
    { r: "973pb0278", b: ["973pb0278"], l: [] },
    { r: "2495", b: ["2495"], l: ["2495"] },
    { r: "2496", b: ["2496"], l: ["2496"] },
    { r: "2557c02", b: ["2557c02"], l: ["2557c01"] },
    { r: "2557c03", b: ["2557c03"], l: ["2557c01"] },
    { r: "970c05pr0401", b: ["970c00pb0401"], l: ["3815bpc44"] },
    { r: "970c32pr0401", b: ["970c32pb0401"], l: ["3815bpc44"] },
    { r: "7065", b: ["7065"], l: ["n/a"] },
    { r: "37364c04pr0001", b: ["970cm00pb018"], l: ["37364p01"] },
    { r: "3815", b: ["970"], l: ["3815b"] },
    { r: "2454a", b: ["2454"], l: ["2454a"] },
    { r: "2454b", b: ["2454"], l: ["2454b"] },
    { r: "62333", b: ["10184stk01"], l: [] },
  ],
  apiColors: [
    {
      id: 9999,
      name: "[No Color/Any Color]",
      external_ids: { BrickLink: { ext_ids: [0] } },
    },
  ],
  rebrickableParts: new Set([
    "3001",
    "4032a",
    "4032b",
    "74746",
    "2889",
    "37364c04pr0001",
    "43822",
    "3816",
  ]),
  ldrawParts: new Map([
    ["3001", facts("Brick  2 x  4")],
    ["72841", facts("=Brick  2 x  4 with Bottom Tubes", "BrickLink 3001")],
    ["3556", facts("~Brick  2 x  4 without Bottom Tubes", "BrickLink 3001")],
    ["59900", facts("Cone  1 x  1 with Stop", "BrickLink 4589b", "BrickLink 4589")],
    [
      "64288",
      {
        title: "=Cone  1 x  1 with Stop",
        keywords: ["BrickLink 4589"],
        ldrawOrg: "Part Alias",
        license: CA_LICENSE,
        components: [{ id: "59900", color: 16 }],
      },
    ],
    ["74746", facts("Train Track  9V Straight", "BrickLink 2865c01")],
    ["2865", facts("~Moved to 74746", "BrickLink 2865c01")],
    ["4032a", facts("Plate  2 x  2 Round with Axlehole", "BrickLink 4032")],
    ["4032b", facts("Plate  2 x  2 Round with Reduced Axlehole", "BrickLink 4032")],
    ["973p8o", facts("Minifig Torso with Safety Vest Pattern", "Bricklink 973pb0278")],
    [
      "4174735a",
      facts("Sticker  2.8 x  2.8 Round Train Fan", "Bricklink 10020stk01", "Rebrickable 43822"),
    ],
    ["4125165i", facts("Sticker  1 x  4 Shell Logo", "Bricklink 2431pb044")],
    ["4188571a", facts("Sticker  1.9 x  1.9 with Santa Fe Super Chief Logo")],
    ["4188571z", facts("Plate  1 x  1 with Sticker Holder")],
    ["4521703u", facts('Sticker  3.5 x  3.9 with "Town" Map')],
    ["142", facts("~Moved to 3816")],
    ["2446", facts("~Minifig Helmet Standard (Obsolete)")],
    ["30124b", facts("Minifig Helmet Standard", "BrickLink 2446")],
    ["975", facts("~Minifig Arm Right (Obsolete)")],
    [
      "3818",
      {
        ...facts("Minifig Arm Right", "BrickLink 982"),
        history: ["2009-05-28 [Eldar] Moved from 982"],
      },
    ],
    ["11187", { ...facts("~Minifig Snowshoe (Obsolete)"), aliasOf: "30284" }],
    ["30284", facts("Minifig Snowshoe", "BrickLink 30284")],
    ["2446p50", facts("~Minifig Helmet Standard with Blue and Silver Spyrius Pattern (Obsolete)")],
    [
      "30124bp50",
      {
        ...facts(
          "Minifig Helmet Standard with Blue and Silver Spyrius Pattern",
          "Bricklink 2446pb07",
        ),
        history: ["2024-07-26 [MagFors] Original pattern made as 2446p50 by Damien Roux"],
      },
    ],
    ["2495", facts("Minifig Hand Truck")],
    ["2496", facts("Minifig Hand Truck Wheel")],
    ["2495c01", shortcut("Minifig Hand Truck (Complete)", ["2495", 16], ["2496", 0])],
    ["2889", facts("Animal Dog Alsatian Puppy")],
    ["2557c01", facts("Train Coupling Assembly", "Rebrickable 2557c02")],
    ["3815bpc44", facts("Minifig Hips with Pattern")],
    ["37365p01", facts("Minifig Leg Medium Right with Pattern", "Bricklink 970cm00pb018")],
    [
      "37364p01",
      {
        title: "Minifig Hips and Legs Medium with Pattern",
        keywords: ["Rebrickable 37364c04pr0001"],
        ldrawOrg: "Part",
        license: CA_LICENSE,
        components: [
          { id: "3815b", color: 16 },
          { id: "37366p01", color: 16 },
          { id: "37365p01", color: 16 },
        ],
      },
    ],
    ["3815", facts("~Minifig Hips (Obsolete)")],
    ["3815b", facts("Minifig  Hips")],
    ["3816", facts("~Minifig Leg Right (Obsolete)")],
    ["3816c", facts("Minifig Leg Right", "BrickLink 971", "Rebrickable 3816")],
    ["3816b", { ...facts("~Minifig Leg Right"), category: "Obsolete" }],
    ["38160", facts("Minifig Leg Right", "BrickLink 38160")],
    ["3741", facts("~Plant Flower Stem (Obsolete)")],
    ["3741a", facts("Plant Flower Stem", "BrickLink 3741")],
    ["3741b", facts("Plant Flower Stem", "BrickLink 3741b")],
    ["4343", facts("~Door  1 x  4 x  5 Frame")],
    ["4343a", facts("Door  1 x  4 x  5 Frame", "BrickLink 4343")],
    ["2454", facts("~Brick  1 x  2 x  5 (Obsolete)")],
    ["2454a", facts("Brick  1 x  2 x  5 with Hollow Studs", "BrickLink 2454")],
    ["2454b", facts("Brick  1 x  2 x  5 with Blocked Open Studs", "BrickLink 2454")],
    ["6190", facts("~Bar  1 x  3 (Obsolete)")],
    ["6190a", facts("Bar  1 x  3 Round", "BrickLink 6190")],
    ["6190b", facts("Bar  1 x  3 Square", "BrickLink 6190b")],
    ["25893", facts("~Tile Special (Obsolete)")],
    ["25893a", facts("Tile Special with Groove", "BrickLink 25893")],
  ]),
  stickers: new Set(["4174735a", "4125165i", "4188571a", "4521703u"]),
  stickerSheetElements: new Map([["4521703", "62333"]]),
  inventoryColors: new Map([
    [
      "43822",
      new Map([
        [9999, 3],
        [15, 1],
      ]),
    ],
    ["3001", new Map([[4, 9]])],
    ["62333", new Map([[9999, 2]])],
  ]),
  ldrawColors: [],
};

const crosswalk = deriveCrosswalk(inputs, {});

describe("crosswalk derivation", () => {
  it.each([
    ["3001", ["ldraw:3001"], ["ldraw:3556", "ldraw:72841"]],
    ["4589b", ["ldraw:59900"], undefined],
    ["2865c01", ["ldraw:74746"], undefined],
    ["4032", ["ldraw:4032a", "ldraw:4032b"], undefined],
  ])("BrickLink %s lists canonical LDraw candidates only", (bricklink, candidates, variants) => {
    expect(crosswalk.bricklinkParts[bricklink]).toEqual(candidates);
    expect(crosswalk.bricklinkPartVariants[bricklink]).toEqual(variants);
  });

  it("reads keyword system names in any case and reaches Rebrickable through its BrickLink ids", () => {
    expect(crosswalk.parts["ldraw:973p8o"]).toMatchObject({
      rebrickable: "973pb0278",
      bricklink: "973pb0278",
      via: { rebrickable: "bricklink-keyword" },
    });
  });

  it("marks a sticker whose own keywords give both catalogs' ids as naming its whole sheet, and nothing else", () => {
    const sheets = Object.entries(crosswalk.parts)
      .filter(([, part]) => part.stickerSheet === true)
      .map(([id, part]) => [id, part.rebrickable, part.bricklink]);
    expect(sheets).toEqual([
      ["ldraw:4174735a", "43822", "10020stk01"],
      ["ldraw:4521703u", "62333", "10184stk01"],
    ]);
  });

  it("marks a sticker that neither catalog has an id for as not sold alone, and no other part", () => {
    const unsold = Object.entries(crosswalk.parts)
      .filter(([, part]) => part.notSoldAlone === true)
      .map(([id, part]) => [id, part.rebrickable, part.bricklink]);
    expect(unsold).toEqual([["ldraw:4188571a", null, null]]);
    expect(crosswalk.parts["ldraw:4188571z"]).toBeUndefined();
  });

  it("records the colour Rebrickable's inventories list the marked sheets in, and BrickLink's id for that colour, as the sheets' own colour", () => {
    expect(crosswalk.stickerSheetColor).toEqual({ rebrickable: 9999, bricklink: 0 });
  });

  it("refuses to derive a crosswalk that marks sticker sheets the pinned inventories give no colour for", () => {
    expect(() => deriveCrosswalk({ ...inputs, inventoryColors: new Map() }, {})).toThrow(
      "2 parts are marked as sticker sheets, but the pinned inventories give no sheet colour for either catalog",
    );
  });

  it("expands an unmapped shortcut into the parts its own file names", () => {
    expect(crosswalk.parts["ldraw:2495c01"]?.components).toEqual([
      { part: "ldraw:2495", color: 16 },
      { part: "ldraw:2496", color: 0 },
    ]);
  });

  it("leaves a part unmapped when only a Rebrickable part of the same number exists", () => {
    expect(crosswalk.parts["ldraw:2889"]).toBeUndefined();
  });

  it("prefers the file's own Rebrickable keyword among several API candidates", () => {
    expect(crosswalk.parts["ldraw:2557c01"]?.rebrickable).toBe("2557c02");
  });

  it("leaves a part unmapped, listing the candidates, when nothing names one of them", () => {
    expect(crosswalk.parts["ldraw:3815bpc44"]).toMatchObject({
      rebrickable: null,
      rebrickableAlternatives: ["970c05pr0401", "970c32pr0401"],
    });
  });

  it("never treats a Rebrickable placeholder such as n/a as an LDraw id", () => {
    expect(crosswalk.parts["ldraw:n/a"]).toBeUndefined();
    expect(crosswalk.bricklinkParts["7065"]).toBeUndefined();
  });

  it("does not map a piece to an id that LDraw gives an assembly made of it", () => {
    expect(crosswalk.parts["ldraw:37365p01"]).toMatchObject({
      rebrickable: null,
      bricklink: null,
      rejectedAssemblyIds: {
        assemblies: ["ldraw:37364p01"],
        rebrickable: [],
        bricklink: ["970cm00pb018"],
      },
    });
    expect(crosswalk.bricklinkParts["970cm00pb018"]).toEqual(["ldraw:37364p01"]);
    expect(crosswalk.parts["ldraw:37364p01"]?.rebrickable).toBe("37364c04pr0001");
    expect(crosswalk.parts["ldraw:59900"]?.rejectedAssemblyIds).toBeUndefined();
  });

  it("gives an obsolete file the ids of the one mapped current file with its number and title, recorded as obsolete", () => {
    expect([crosswalk.parts["ldraw:3815"], crosswalk.parts["ldraw:3816"]]).toEqual([
      {
        rebrickable: "3815",
        bricklink: "970",
        via: { rebrickable: "obsolete:3815b", bricklink: "obsolete:3815b" },
      },
      {
        rebrickable: "3816",
        bricklink: "971",
        via: { rebrickable: "obsolete:3816c", bricklink: "obsolete:3816c" },
      },
    ]);
    expect(crosswalk.parts["ldraw:3816b"]?.rebrickable).toBe("3816");
  });

  it("gives a moved file whatever its target resolves to, an obsolete replacement included", () => {
    expect(crosswalk.parts["ldraw:142"]).toEqual({
      rebrickable: "3816",
      bricklink: "971",
      via: { rebrickable: "moved:3816", bricklink: "moved:3816" },
    });
  });

  it("gives an obsolete file the ids of the one current file of another number with its title", () => {
    expect(crosswalk.parts["ldraw:2446"]).toEqual({
      rebrickable: null,
      bricklink: "2446",
      via: { rebrickable: null, bricklink: "obsolete:30124b" },
    });
  });

  it("leaves an obsolete file unmapped when the one current file with its title is of another number and nothing links them", () => {
    expect(crosswalk.parts["ldraw:3818"]?.bricklink).toBe("982");
    expect(crosswalk.parts["ldraw:975"]).toBeUndefined();
  });

  it("gives an obsolete file the ids of the current file with its title when it is an alias of that file or that file's history names it", () => {
    expect([crosswalk.parts["ldraw:11187"], crosswalk.parts["ldraw:2446p50"]]).toEqual([
      {
        rebrickable: null,
        bricklink: "30284",
        via: { rebrickable: null, bricklink: "obsolete:30284" },
      },
      {
        rebrickable: null,
        bricklink: "2446pb07",
        via: { rebrickable: null, bricklink: "obsolete:30124bp50" },
      },
    ]);
  });

  it("gives a sticker with no id of its own the sticker sheet its element number names in Rebrickable's elements", () => {
    expect(crosswalk.parts["ldraw:4521703u"]).toEqual({
      rebrickable: "62333",
      bricklink: "10184stk01",
      via: { rebrickable: "element:4521703", bricklink: "element:4521703" },
      stickerSheet: true,
    });
  });

  it("leaves an obsolete file unmapped when two current files share its number and title, or when its file isn't obsolete", () => {
    expect(crosswalk.parts["ldraw:3741"]).toBeUndefined();
    expect(crosswalk.parts["ldraw:4343"]).toBeUndefined();
  });

  it("gives an obsolete file only the BrickLink id its variants' own keywords all name, with their Rebrickable ids as alternatives", () => {
    expect(crosswalk.parts["ldraw:2454"]).toEqual({
      rebrickable: null,
      bricklink: "2454",
      via: { rebrickable: null, bricklink: "variants:2454a+2454b" },
      rebrickableAlternatives: ["2454a", "2454b"],
    });
  });

  it("leaves an obsolete file unmapped when its variants name different BrickLink ids, or when it has only one variant", () => {
    expect(crosswalk.parts["ldraw:6190"]).toBeUndefined();
    expect(crosswalk.parts["ldraw:25893"]).toBeUndefined();
  });

  it("never takes another file's keyword for a canonical part", () => {
    expect(crosswalk.parts["ldraw:3001"]?.bricklink).toBe("3001");
    expect(crosswalk.parts["ldraw:59900"]?.bricklink).toBe("4589b");
    expect(crosswalk.parts["ldraw:64288"]?.bricklink).toBe("4589");
  });
});
