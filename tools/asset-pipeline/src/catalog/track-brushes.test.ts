import { expect, it } from "vitest";
import {
  bundleTrackBrushes,
  deriveTrackBrushes,
  shortcutComponents,
  shortcutProducedColors,
  type BrushPiece,
} from "./track-brushes.ts";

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

const LDRAW_COLORS = [
  { code: 8, name: "Dark_Grey" },
  { code: 72, name: "Dark_Bluish_Grey" },
];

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
    ldrawColors: LDRAW_COLORS,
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

it("refuses a system that no brush's sets hold, or that two brushes' sets hold equally often", () => {
  const orphan = [...PIECES, piece("7001", "straight", "ldraw:7001")];
  expect(() => deriveTrackBrushes(AUTHORED, inputs(orphan))).toThrow(
    "track system ldraw:7001: no brush theme's sets hold any of its pieces",
  );
  const overlapping = [...AUTHORED, { name: "Everything", theme: 1 }];
  expect(() => deriveTrackBrushes(overlapping, inputs())).toThrow(
    "track system ldraw:9001: the sets of 9V and Everything hold its pieces most often, 2 sets each; give it one brush",
  );
});

it("never counts a set that lists a piece only as a spare, so spares don't decide which brush a system goes to", () => {
  const spareOnly = {
    ...inputs(),
    setsCsv: [SETS_CSV, "s5-1,City Station,2011,4,900,", "s6-1,City Depot,2012,4,800,"].join("\n"),
    inventoriesCsv: [INVENTORIES_CSV, "5,1,s5-1", "6,1,s6-1"].join("\n"),
    inventoryPartsCsv: [INVENTORY_PARTS_CSV, "5,9003,72,1,True,", "6,9003,72,1,True,"].join("\n"),
  };
  const systems = deriveTrackBrushes(AUTHORED, spareOnly).map(({ name, systems: held }) => ({
    name,
    systems: held?.map(({ system }) => system),
  }));

  expect(systems).toEqual([
    { name: "9V", systems: ["ldraw:9001", "ldraw:9003"] },
    { name: "City trains", systems: ["ldraw:8001"] },
    { name: "12V", systems: [] },
  ]);
});

const SHORTCUT_THEMES_CSV = [
  "id,name,parent_id",
  "1,Train,",
  "10,Insert Track,1",
  "11,Plain Track,1",
].join("\n");

const SHORTCUT_BRUSHES = [
  { name: "Insert track", theme: 10 },
  { name: "Plain track", theme: 11 },
];

const SHORTCUT_COLORS_CSV = [
  "id,name,rgb,is_trans,num_parts,num_sets,y1,y2",
  "7,Light Gray,9BA19D,False,1,1,1955,2026",
].join("\n");

const SHORTCUT_LDRAW_COLORS = [{ code: 7, name: "Light_Grey" }];

function component(ldraw: string, color: number) {
  return { ldraw, color, datText: `0 Track component ${ldraw}\n` };
}

function shortcut(id: string, components: ReadonlyArray<ReturnType<typeof component>>): BrushPiece {
  return {
    id: `ldraw:${id}`,
    ldraw: id,
    kind: "straight",
    system: `ldraw:${id}`,
    datText: `0 Train Track ${id}\n0 !LDRAW_ORG Shortcut\n`,
    components,
  };
}

const RAIL = component("r1", 16);
const SLEEPER = component("z1", 8);
const INSERT = component("i1", 16);
const WITH_INSERT = shortcut("s100", [RAIL, RAIL, SLEEPER, SLEEPER, INSERT]);
const PLAIN = shortcut("s200", [RAIL, RAIL, SLEEPER, SLEEPER]);

type HeldSet = { readonly theme: number; readonly parts: Readonly<Record<string, number>> };

function shortcutInputs(sets: Readonly<Record<string, HeldSet>>) {
  const numbers = Object.keys(sets);
  return {
    themesCsv: SHORTCUT_THEMES_CSV,
    setsCsv: [
      "set_num,name,year,theme_id,num_parts,img_url",
      ...numbers.map((number) => `${number},Set ${number},1980,${sets[number]?.theme},10,`),
    ].join("\n"),
    inventoriesCsv: [
      "id,version,set_num",
      ...numbers.map((number, index) => `${index + 1},1,${number}`),
    ].join("\n"),
    inventoryPartsCsv: [
      "inventory_id,part_num,color_id,quantity,is_spare,img_url",
      ...numbers.flatMap((number, index) =>
        Object.entries(sets[number]?.parts ?? {}).map(
          ([part, quantity]) => `${index + 1},${part},${part === "z1" ? 8 : 7},${quantity},False,`,
        ),
      ),
    ].join("\n"),
    elementsCsv: "element_id,part_num,color_id,design_id",
    colorsCsv: SHORTCUT_COLORS_CSV,
    ldrawColors: SHORTCUT_LDRAW_COLORS,
    pieces: [WITH_INSERT, PLAIN],
    displayColors: new Map<string, number>(),
  };
}

function owners(sets: Readonly<Record<string, HeldSet>>) {
  return deriveTrackBrushes(SHORTCUT_BRUSHES, shortcutInputs(sets)).map(({ name, systems }) => ({
    name,
    systems: systems?.map(({ system, evidence }) => ({
      system,
      sets: evidence.map(({ sets: count }) => count),
    })),
  }));
}

const INSERT_SET: HeldSet = { theme: 10, parts: { r1: 4, z1: 4, i1: 2 } };
const PLAIN_IN_INSERT_THEME: HeldSet = { theme: 10, parts: { r1: 2, z1: 2 } };
const PLAIN_SET: HeldSet = { theme: 11, parts: { r1: 2, z1: 2 } };
const MANY_PLAIN_SET: HeldSet = { theme: 11, parts: { r1: 6, z1: 6 } };

it("lets a shortcut whose components include another's claim them first in each set, so a set holds the smaller one only from what is left", () => {
  expect(
    owners({ a: INSERT_SET, b: PLAIN_IN_INSERT_THEME, c: PLAIN_SET, d: MANY_PLAIN_SET }),
  ).toEqual([
    { name: "Insert track", systems: [{ system: "ldraw:s100", sets: [1] }] },
    { name: "Plain track", systems: [{ system: "ldraw:s200", sets: [2] }] },
  ]);
  expect(
    owners({
      a: { theme: 10, parts: { r1: 6, z1: 6, i1: 2 } },
      b: PLAIN_SET,
      c: MANY_PLAIN_SET,
    }),
  ).toEqual([
    { name: "Insert track", systems: [{ system: "ldraw:s100", sets: [1] }] },
    { name: "Plain track", systems: [{ system: "ldraw:s200", sets: [2] }] },
  ]);
});

it("gives a system the sets of two brushes hold to the brush with more sets holding it, whichever brush that is", () => {
  expect(
    owners({
      a: INSERT_SET,
      b: PLAIN_IN_INSERT_THEME,
      c: { ...PLAIN_IN_INSERT_THEME },
      d: { ...PLAIN_IN_INSERT_THEME },
      e: PLAIN_SET,
    }),
  ).toEqual([
    {
      name: "Insert track",
      systems: [
        { system: "ldraw:s100", sets: [1] },
        { system: "ldraw:s200", sets: [3] },
      ],
    },
    { name: "Plain track", systems: [] },
  ]);
});

it("stops on a system two brushes' sets hold equally often, naming both and the count", () => {
  expect(() =>
    deriveTrackBrushes(
      SHORTCUT_BRUSHES,
      shortcutInputs({
        a: INSERT_SET,
        b: PLAIN_IN_INSERT_THEME,
        c: { ...PLAIN_IN_INSERT_THEME },
        d: PLAIN_SET,
        e: MANY_PLAIN_SET,
      }),
    ),
  ).toThrow(
    "track system ldraw:s200: the sets of Insert track and Plain track hold its pieces most often, 2 sets each; give it one brush",
  );
});

it("reads a shortcut's components through the library's moves, so a renumbered stub counts as the part it moved to", () => {
  const datText = [
    "0 Train Track Straight (Complete)",
    "0 !LDRAW_ORG Shortcut",
    "1 16 0 0 50 1 0 0 0 1 0 0 0 1 r1.dat",
    "1 8 0 16 0 0 0 1 0 1 0 -1 0 0 OLD.dat",
  ].join("\n");
  expect(shortcutComponents(datText, new Map([["old", "z1"]]))).toEqual([
    { ldraw: "r1", color: 16 },
    { ldraw: "z1", color: 8 },
  ]);
});

it("counts for each of a shortcut's colours only the sets that hold every main-colour part in it", () => {
  const inventoryPartsCsv = [
    "inventory_id,part_num,color_id,quantity,is_spare,img_url",
    ...["1,r1,7", "1,i1,7", "2,r1,7", "2,i1,71"].map((row) => `${row},1,False,`),
  ].join("\n");
  const colors = shortcutProducedColors(
    shortcut("s300", [RAIL, INSERT]),
    { ...shortcutInputs({ a: INSERT_SET, b: INSERT_SET }), inventoryPartsCsv },
    [],
  );

  expect(colors).toEqual([{ ldraw: 7, sets: 1, parts: ["r1", "i1"] }]);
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
