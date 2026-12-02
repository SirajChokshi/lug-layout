import { expect, it } from "vitest";
import { bundleTrackBrushes, deriveTrackBrushes, type BrushPiece } from "./track-brushes.ts";

const THEMES_CSV = [
  "id,name,parent_id",
  "1,Train,",
  "2,9V,1",
  "3,My Own Train,2",
  "5,City,",
  "4,Trains,5",
  "6,12V,1",
].join("\n");

const SETS_CSV = [
  "set_num,name,year,theme_id,num_parts,img_url",
  "s1-1,Sub-theme Train,1994,3,500,",
  "s2-1,Straight Track,1991,2,8,",
  "s3-1,City Train,2010,4,700,",
  "s4-1,Old Train,1980,6,400,",
].join("\n");

const INVENTORIES_CSV = ["id,version,set_num", "1,1,s1-1", "2,1,s2-1", "3,1,s3-1", "4,2,s2-1"].join(
  "\n",
);

const INVENTORY_PARTS_CSV = [
  "inventory_id,part_num,color_id,quantity,is_spare,img_url",
  "1,9001,8,8,False,https://example.invalid/a.jpg",
  "2,9001,8,8,False,",
  "4,9001,72,8,False,",
  "2,9002,8,4,False,",
  "2,9003,72,1,False,",
  "3,8001,72,8,False,",
].join("\n");

const ELEMENTS_CSV = [
  "element_id,part_num,color_id,design_id",
  "11,9001,8,",
  "12,9001,72,",
  "21,9002,8,",
  "22,9002,72,",
  "32,9003,72,",
  "41,8001,72,",
].join("\n");

const COLORS_CSV = [
  "id,name,rgb,is_trans,num_parts,num_sets,y1,y2",
  "8,Dark Gray,6D6E5C,False,1,1,1960,2006",
  "72,Dark Bluish Gray,6C6E68,False,1,1,2004,2026",
].join("\n");

const LDCONFIG = [
  "0 !COLOUR Dark_Grey CODE 8 VALUE #6D6E5C EDGE #333333",
  "0 !COLOUR Dark_Bluish_Grey CODE 72 VALUE #646464 EDGE #333333",
].join("\n");

function piece(id: string, kind: BrushPiece["kind"], system: string): BrushPiece {
  return { id: `ldraw:${id}`, ldraw: id, kind, system, datText: `0 Train Track ${id}\n` };
}

const PIECES: ReadonlyArray<BrushPiece> = [
  piece("9001", "straight", "ldraw:9001"),
  piece("9002", "curve", "ldraw:9001"),
  piece("9003", "crossing", "ldraw:9003"),
  piece("8001", "straight", "ldraw:8001"),
];

function inputs(pieces: ReadonlyArray<BrushPiece> = PIECES) {
  return {
    themesCsv: THEMES_CSV,
    setsCsv: SETS_CSV,
    inventoriesCsv: INVENTORIES_CSV,
    inventoryPartsCsv: INVENTORY_PARTS_CSV,
    elementsCsv: ELEMENTS_CSV,
    colorsCsv: COLORS_CSV,
    ldconfig: LDCONFIG,
    pieces,
    displayColors: new Map([["9001", 72]]),
  };
}

const AUTHORED = [
  { name: "9V", theme: 2 },
  { name: "City trains", theme: 4, aliases: ["plastic"] },
  { name: "12V", theme: 6 },
];

it("gives each catalog system to the brush whose theme's sets hold its pieces, with the straight's colours, display colour first", () => {
  const [nineVolt, city, twelveVolt] = deriveTrackBrushes(AUTHORED, inputs());

  expect(nineVolt).toEqual({
    name: "9V",
    theme: 2,
    themePath: ["Train", "9V"],
    sets: 2,
    systems: [
      {
        system: "ldraw:9001",
        evidence: [
          { piece: "ldraw:9001", rebrickable: "9001", sets: 2 },
          { piece: "ldraw:9002", rebrickable: "9002", sets: 1 },
        ],
      },
      { system: "ldraw:9003", evidence: [{ piece: "ldraw:9003", rebrickable: "9003", sets: 1 }] },
    ],
    colors: [
      {
        ldraw: 72,
        pieces: [
          { piece: "ldraw:9001", elements: ["12"] },
          { piece: "ldraw:9002", elements: ["22"] },
          { piece: "ldraw:9003", elements: ["32"] },
        ],
      },
      {
        ldraw: 8,
        pieces: [
          { piece: "ldraw:9001", elements: ["11"] },
          { piece: "ldraw:9002", elements: ["21"] },
        ],
      },
    ],
  });
  expect(city?.systems?.map(({ system }) => system)).toEqual(["ldraw:8001"]);
  expect(city?.aliases).toEqual(["plastic"]);
  expect(twelveVolt).toMatchObject({ sets: 1, systems: [], colors: [] });
});

it("refuses a system that no brush's sets hold, or that two brushes' sets both hold", () => {
  const orphan = [...PIECES, piece("7001", "straight", "ldraw:7001")];
  expect(() => deriveTrackBrushes(AUTHORED, inputs(orphan))).toThrow(
    "track system ldraw:7001: no brush theme's sets hold any of its pieces",
  );
  const overlapping = [...AUTHORED, { name: "Everything", theme: 1 }];
  expect(() => deriveTrackBrushes(overlapping, inputs())).toThrow(
    "track system ldraw:9001: the sets of 9V and Everything all hold its pieces; give it one brush",
  );
});

const CATALOG = [
  { id: "ldraw:9001", part: "ldraw:9001", system: "ldraw:9001" },
  { id: "ldraw:9002", part: "ldraw:9002", system: "ldraw:9001" },
  { id: "ldraw:9003", part: "ldraw:9003", system: "ldraw:9003" },
  { id: "ldraw:8001", part: "ldraw:8001", system: "ldraw:8001" },
  {
    id: "acme:R60",
    part: "acme:R60",
    system: "thirdparty-acme",
    thirdParty: { source: "thirdparty-acme", vendor: "Acme Track" },
  },
] as const;

function palette() {
  return {
    trackBrushSource: "the S13 export",
    trackBrushes: [...deriveTrackBrushes(AUTHORED, inputs())],
  };
}

it("bundles the derived brushes and one per third-party source, in its parts' display colour", () => {
  const brushes = bundleTrackBrushes(palette(), CATALOG, (part) => (part === "acme:R60" ? 7 : 72));

  expect(brushes.map(({ id, name, systems, colors }) => ({ id, name, systems, colors }))).toEqual([
    {
      id: "rebrickable-theme:2",
      name: "9V",
      systems: ["ldraw:9001", "ldraw:9003"],
      colors: [
        { ldraw: 72, pieces: ["ldraw:9001", "ldraw:9002", "ldraw:9003"] },
        { ldraw: 8, pieces: ["ldraw:9001", "ldraw:9002"] },
      ],
    },
    {
      id: "rebrickable-theme:4",
      name: "City trains",
      systems: ["ldraw:8001"],
      colors: [{ ldraw: 72, pieces: ["ldraw:8001"] }],
    },
    { id: "rebrickable-theme:6", name: "12V", systems: [], colors: [] },
    {
      id: "thirdparty-acme",
      name: "Acme Track",
      systems: ["thirdparty-acme"],
      colors: [{ ldraw: 7, pieces: ["acme:R60"] }],
    },
  ]);
  expect(brushes[0]?.source).toBe("Rebrickable theme 2 (Train > 9V, 2 sets); the S13 export");
});

it("refuses a bundle whose catalog has a system no brush claims", () => {
  const grown = [
    ...CATALOG,
    { id: "ldraw:6001", part: "ldraw:6001", system: "ldraw:6001" } as const,
  ];
  expect(() => bundleTrackBrushes(palette(), grown, () => 72)).toThrow(
    "track catalog systems in no brush: ldraw:6001",
  );
});
