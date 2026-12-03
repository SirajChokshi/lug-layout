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
  ],
  apiColors: [],
  rebrickableParts: new Set(["3001", "4032a", "4032b", "74746", "2889", "37364c04pr0001", "3816"]),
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
