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
    { r: "3660", b: ["3660"], l: ["3660b", "3660c"] },
    { r: "3660a", b: ["3660old"], l: ["3660e"] },
    { r: "80394", b: ["80394"], l: ["80394a"] },
    { r: "2446", b: ["2446"], l: ["30124b"] },
    { r: "30284", b: ["30284"], l: ["30284"] },
    { r: "973c27h01pr1271", b: ["973pb0192c01"], l: ["76382p1j"] },
    { r: "973c01h01pr1271", b: [], l: ["76382p1jr"] },
    { r: "3818", b: ["982"], l: ["3818"] },
    { r: "3819", b: ["981"], l: ["3819"] },
    { r: "170c01", b: ["x186"], l: ["170c01"] },
    { r: "64022", b: ["88492c00"], l: ["64022"] },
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
    [
      "3001d01",
      {
        ...shortcut("Brick  2 x  4 with Train Fan Sticker", ["3001", 16], ["4174735a", 16]),
        keywords: ["Bricklink 10020stk01", "Rebrickable 43822"],
      },
    ],
    [
      "3001d02",
      {
        ...shortcut("Brick  2 x  4 with Shell Sticker", ["3001", 16], ["4174735a", 16]),
        keywords: ["Bricklink 3001pb044", "Rebrickable 43822"],
      },
    ],
    [
      "3001d03",
      {
        ...shortcut("Brick  2 x  4 with Logo Sticker", ["3001", 16], ["4188571a", 16]),
        ldrawOrg: "Part",
        category: "Sticker Shortcut",
      },
    ],
    [
      "3001d04",
      {
        ...shortcut("Brick  2 x  4 with Curved Sticker", ["3001", 16], ["6148328vc01", 16]),
        keywords: ["Bricklink 10020stk01", "Rebrickable 43822"],
      },
    ],
    ["6148328vc01", facts("Sticker  1 x  4 Curved")],
    ["4125165i", facts("Sticker  1 x  4 Shell Logo", "Bricklink 2431pb044")],
    ["4188571a", facts("Sticker  1.9 x  1.9 with Santa Fe Super Chief Logo")],
    ["4188571z", facts("Plate  1 x  1 with Sticker Holder")],
    ["4521703u", facts('Sticker  3.5 x  3.9 with "Town" Map')],
    ["975", facts("~Minifig Arm Right (Obsolete)")],
    [
      "3818",
      {
        ...facts("Minifig Arm Right", "BrickLink 982"),
        history: ["2009-05-28 [Eldar] Moved from 982"],
      },
    ],
    ["2599", { ...facts("~Minifig Ski Pole (Obsolete)"), aliasOf: "90540" }],
    ["90540", facts("Minifig Ski Pole", "BrickLink 90540")],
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
    ["2495c00", facts("~Moved to 2495c01")],
    ["2495old", facts("~Moved to 2495", "Rebrickable 2495")],
    ["2454old", facts("~Moved to 2454")],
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
    ["4344", facts("~Door  1 x  4 x  5 Glass")],
    ["73436", shortcut("Door  1 x  4 x  5 Left with Smoke Glass", ["4343", 16], ["4344", 39])],
    ["4343c00", shortcut("~Door  1 x  4 x  5 Frame with Glass", ["4343", 16], ["4344", 39])],
    ["2495sub", shortcut("~Minifig Hand Truck Assembly", ["2495", 16], ["2496", 0])],
    ["750", facts("Hose Flexible End  1 x  1 x  0.667 with Tabs")],
    ["756", facts("~Hose Flexible Segment Center Section")],
    ["756old", facts("~Moved to 756")],
    ["30104k02", { ...facts("Minifig Chain Link"), ldrawOrg: "Part Flexible_Section" }],
    ["73590z", shortcut("Hose Flexible  8.5L with Tabs", ["750", 16], ["756", 16], ["750", 16])],
    ["4343a", facts("Door  1 x  4 x  5 Frame", "BrickLink 4343")],
    ["2454", facts("~Brick  1 x  2 x  5 (Obsolete)")],
    ["2454a", facts("Brick  1 x  2 x  5 with Hollow Studs", "BrickLink 2454")],
    ["2454b", facts("Brick  1 x  2 x  5 with Blocked Open Studs", "BrickLink 2454")],
    [
      "3001d99",
      {
        ...shortcut("Brick  2 x  4 with Shop Sticker", ["3001", 16], ["190190a", 16]),
        keywords: ["BrickLink 3001pb01"],
      },
    ],
    ["3660", facts("~Moved to 3660a")],
    ["3660a", facts("~Slope Brick 45  2 x  2 Inverted without Inner Stopper Ring (Obsolete)")],
    ["3660b", facts("Slope Brick 45  2 x  2 Inverted with Flat Bottom Pin")],
    ["80394", facts("~_Container Box  2 x  2 x  2 Door with Fire Logo Pattern White (Obsolete)")],
    ["80394a", facts("Cockpit  6 x  4 x  4.667")],
    ["2446", facts("~Minifig Helmet Standard (Obsolete)")],
    ["30124b", facts("Minifig Helmet Standard", "BrickLink 2446", "Rebrickable 2446")],
    ["11187", facts("~Minifig Snowshoe (Obsolete)")],
    ["30284", facts("Minifig Snowshoe")],
    ["6190", facts("~Bar  1 x  3 (Obsolete)")],
    ["6190a", facts("Bar  1 x  3 Round", "BrickLink 6190")],
    ["6190b", facts("Bar  1 x  3 Square", "BrickLink 6190b")],
    ["25893", facts("~Tile Special (Obsolete)")],
    ["25893a", facts("Tile Special with Groove", "BrickLink 25893")],
    ["973p1j", facts("Minifig Torso with Green Dungarees Pattern")],
    ["973p2x", facts("Minifig Torso with Zip Pattern")],
    ["3818", facts("Minifig Arm Right")],
    ["3819", facts("Minifig Arm Left")],
    ["3819old", facts("~Moved to 3819")],
    ["3820", facts("Minifig Hand")],
    [
      "76382p1j",
      shortcut(
        "Minifig Torso with Arms and Hands with Green Dungarees Pattern",
        ["973p1j", 16],
        ["3818", 16],
        ["3819old", 16],
        ["3820", 14],
        ["3820", 14],
      ),
    ],
    [
      "76382p1jr",
      shortcut(
        "Minifig Torso with Red Arms and Hands with Green Dungarees Pattern",
        ["973p1j", 16],
        ["3818", 4],
        ["3819", 4],
        ["3820", 4],
        ["3820", 4],
      ),
    ],
    [
      "76382p2x",
      shortcut(
        "Minifig Torso with Arms and Hands with Zip Pattern",
        ["973p2x", 16],
        ["3818", 16],
        ["3819", 16],
        ["3820", 14],
        ["3820", 14],
      ),
    ],
    ["170", facts("~Technic Gearbox Casing")],
    ["171", facts("Technic Gearbox Cover")],
    ["170c01", shortcut("Technic Gearbox (Complete)", ["170", 16], ["171", 16])],
    ["88492", facts("Train Track Flexible Segment Female Half")],
    ["88493", facts("Train Track Flexible Segment Male Half")],
    ["64022", shortcut("Train Track Flexible Segment", ["88493", 16], ["88492", 16])],
    ["64022c01", facts("~Moved to 64022")],
    ["4070", facts("Brick  1 x  1 with Headlight")],
    [
      "4070d01",
      {
        ...shortcut("Brick  1 x  1 with Headlight with Sticker", ["4070", 16], ["4174735a", 16]),
        keywords: ["BrickLink 4070pb01"],
      },
    ],
  ]),
  stickers: new Set(["4174735a", "4125165i", "4188571a", "6148328vc01", "4521703u"]),
  inventoryColors: new Map([
    [
      "43822",
      new Map([
        [9999, 3],
        [15, 1],
      ]),
    ],
    ["3001", new Map([[4, 9]])],
  ]),
  ldrawColors: [],
};

const crosswalk = deriveCrosswalk(inputs, {});

function arms(color: number, hands: number) {
  return [
    { part: "ldraw:3818", color, quantity: 1 },
    { part: "ldraw:3819", color, quantity: 1 },
    { part: "ldraw:3820", color: hands, quantity: 2 },
  ];
}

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

  it("marks a sticker as naming its whole sheet when its own keywords, or those of the only file that places it, give both catalogs' ids, and nothing else", () => {
    const sheets = Object.entries(crosswalk.parts)
      .filter(([, part]) => part.stickerSheet === true)
      .map(([id, part]) => [id, part.rebrickable, part.bricklink]);
    expect(sheets).toEqual([
      ["ldraw:4174735a", "43822", "10020stk01"],
      ["ldraw:6148328vc01", "43822", "10020stk01"],
    ]);
  });

  it("lists a stickered part as the part and its sticker, never as the sheet its file's keywords name", () => {
    expect(crosswalk.parts["ldraw:3001d01"]).toMatchObject({
      rebrickable: null,
      bricklink: null,
      components: [
        { part: "ldraw:3001", color: 16 },
        { part: "ldraw:4174735a", color: 16 },
      ],
    });
    expect(crosswalk.parts["ldraw:3001d02"]).toMatchObject({
      rebrickable: null,
      bricklink: "3001pb044",
    });
  });

  it("marks a sticker that neither catalog has an id for as not sold alone, and no other part", () => {
    const unsold = Object.entries(crosswalk.parts)
      .filter(([, part]) => part.notSoldAlone === true)
      .map(([id, part]) => [id, part.rebrickable, part.bricklink]);
    expect(unsold).toEqual([
      ["ldraw:4188571a", null, null],
      ["ldraw:4521703u", null, null],
    ]);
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

  it("names the parts of an assembly only BrickLink sells whole, so Rebrickable's list can hold them", () => {
    const part = crosswalk.parts["ldraw:3001d99"];
    expect([part?.bricklink, part?.components?.map((component) => component.part)]).toEqual([
      "3001pb01",
      ["ldraw:3001", "ldraw:190190a"],
    ]);
  });

  it("gives a file that moved whatever ids or component parts the file it moved to has", () => {
    expect(
      ["2495c00", "2495old", "2454old"].map((id) => {
        const part = crosswalk.parts[`ldraw:${id}`];
        return [part?.rebrickable, part?.bricklink, part?.components?.length];
      }),
    ).toEqual([
      [null, null, 2],
      ["2495", "2495", undefined],
      [null, "2454", undefined],
    ]);
  });

  it("expands a stickered part whose file LDraw files as a part, not a shortcut", () => {
    expect(crosswalk.parts["ldraw:3001d03"]?.components).toHaveLength(2);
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

  it("leaves an obsolete file unmapped when the one current file with its title is of another number and nothing links them", () => {
    expect(crosswalk.parts["ldraw:3818"]?.bricklink).toBe("982");
    expect(crosswalk.parts["ldraw:975"]).toBeUndefined();
  });

  it("gives an obsolete file the ids of the current file with its title when it is an alias of that file or that file's history names it", () => {
    expect([crosswalk.parts["ldraw:2599"], crosswalk.parts["ldraw:2446p50"]]).toEqual([
      {
        rebrickable: null,
        bricklink: "90540",
        via: { rebrickable: null, bricklink: "obsolete:90540" },
      },
      {
        rebrickable: null,
        bricklink: "2446pb07",
        via: { rebrickable: null, bricklink: "obsolete:30124bp50" },
      },
    ]);
  });

  it("leaves a sticker with no id of its own not sold alone, whatever sheet its element number names", () => {
    expect(crosswalk.parts["ldraw:4521703u"]).toMatchObject({
      rebrickable: null,
      bricklink: null,
      notSoldAlone: true,
    });
  });

  it("leaves an obsolete file unmapped when two current files share its number and title, or when its file isn't obsolete", () => {
    expect(crosswalk.parts["ldraw:3741"]).toBeUndefined();
    const frame = crosswalk.parts["ldraw:4343"];
    expect([frame?.rebrickable, frame?.bricklink]).toEqual([null, null]);
  });

  it("marks as a piece of a part a file LDraw files as a section of a flexible part, or titles with ~, when no shop lists it, it isn't moved or obsolete and it doesn't expand into parts: a hose's sections, a chain's links and a door's frame, but not the hose's end, a ~ file BrickLink sells, an obsolete brick or a ~ assembly of two parts", () => {
    expect(
      [
        "756",
        "30104k02",
        "4343",
        "750",
        "3556",
        "2454",
        "3741",
        "2495sub",
        "2865",
        "756old",
        "3001",
      ].map((id) => crosswalk.parts[`ldraw:${id}`]?.pieceOfPart ?? false),
    ).toEqual([true, true, true, false, false, false, false, false, false, true, false]);
  });

  it("leaves a shortcut whole when its file draws a piece of a part, so a door isn't listed as a frame and a glass no shop sells, and marks a ~ assembly of pieces as a piece itself", () => {
    expect(
      ["73436", "73590z", "4343c00", "2495sub"].map((id) => {
        const part = crosswalk.parts[`ldraw:${id}`];
        return [part?.components?.length, part?.pieceOfPart];
      }),
    ).toEqual([
      [undefined, undefined],
      [undefined, undefined],
      [undefined, true],
      [2, undefined],
    ]);
  });

  it("records, on a piece a shop lists only assembled, each assembly LDraw draws it once in, in the assembly's own colour, with the other pieces by their current file, colour and count: a printed torso with its arms and hands, each half of a flexible track segment", () => {
    expect([
      crosswalk.parts["ldraw:973p1j"],
      crosswalk.parts["ldraw:88493"]?.assembledAs,
      crosswalk.parts["ldraw:88492"]?.assembledAs,
    ]).toEqual([
      {
        rebrickable: null,
        bricklink: null,
        via: { rebrickable: null, bricklink: null },
        assembledAs: [
          { assembly: "ldraw:76382p1j", with: arms(16, 14) },
          { assembly: "ldraw:76382p1jr", with: arms(4, 4) },
        ],
      },
      [{ assembly: "ldraw:64022", with: [{ part: "ldraw:88492", color: 16, quantity: 1 }] }],
      [{ assembly: "ldraw:64022", with: [{ part: "ldraw:88493", color: 16, quantity: 1 }] }],
    ]);
  });

  it("records an assembly only on such pieces: not on one both shops list alone, one the assembly draws twice or in a fixed colour, one whose assembly no shop lists, or one drawn with a sticker or with a piece that is never counted", () => {
    expect(
      Object.entries(crosswalk.parts).flatMap(([id, part]) => (part.assembledAs ? [id] : [])),
    ).toEqual([
      "ldraw:190190a",
      "ldraw:37365p01",
      "ldraw:37366p01",
      "ldraw:88492",
      "ldraw:88493",
      "ldraw:973p1j",
    ]);
  });

  it("gives an obsolete file, and a file moved to it, the Rebrickable part of their number when a current variant of the same shape is that part, and never when the number now names another shape", () => {
    expect(
      ["3660", "3660a", "80394"].map((id) => {
        const part = crosswalk.parts[`ldraw:${id}`];
        return [part?.rebrickable, part?.bricklink];
      }),
    ).toEqual([
      ["3660", "3660"],
      ["3660", "3660"],
      [undefined, undefined],
    ]);
  });

  it("gives an obsolete file the ids of the only current file with its title when that file is sold under the obsolete file's number, and none when it is sold under its own", () => {
    expect([crosswalk.parts["ldraw:2446"], crosswalk.parts["ldraw:11187"]]).toEqual([
      {
        rebrickable: "2446",
        bricklink: "2446",
        via: { rebrickable: "obsolete:30124b", bricklink: "obsolete:30124b" },
      },
      undefined,
    ]);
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
