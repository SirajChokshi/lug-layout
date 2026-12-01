import { describe, expect, it } from "vitest";
import {
  CROSSWALK_FORMAT,
  ELEMENT_EXISTENCE_FORMAT,
  ElementExistence,
  NO_ELEMENT_FAMILY,
  OmrErrata,
  type CrosswalkFile,
  type CrosswalkPart,
} from "@brr/schema/bundle";
import { decode } from "@brr/schema/decode";
import type { LdrawPartFacts } from "./crosswalk.ts";
import { inventoryErrata, type InventoryErrataModel } from "./inventory-errata.ts";

const WHITE = 15;
const RED = 4;
const BLUE = 1;
const TRANS_MEDIUM_BLUE = 41;
const TRANS_LIGHT_BLUE = 43;
const REBRICKABLE_TRANS_MEDIUM_BLUE = 143;
const REBRICKABLE_TRANS_LIGHT_BLUE = 41;
const FRAME_PLACEMENT = "0 114 0 -1 0 0 0 -1 0 0 0 1";
const MIRRORED_FRAME_PLACEMENT = "0 114 0 1 0 0 0 -1 0 0 0 -1";
const GLASS_PLACEMENT = "0 0 0 1 0 0 0 1 0 0 0 1";

function mapped(
  rebrickable: string | null,
  components?: CrosswalkPart["components"],
): CrosswalkPart {
  return {
    rebrickable,
    bricklink: null,
    via: { rebrickable: null, bricklink: null },
    ...(components ? { components } : {}),
  };
}

function color(name: string, rebrickable: number) {
  return { name, rebrickable, bricklink: null };
}

const crosswalk: CrosswalkFile = {
  format: CROSSWALK_FORMAT,
  sources: {},
  parts: {
    "ldraw:4862": mapped("4862"),
    "ldraw:3001": mapped("3001"),
    "ldraw:3003": mapped("3003"),
    "ldraw:3004": mapped("3004"),
    "ldraw:3852a": mapped("3852a"),
    "ldraw:3852b": mapped("3852b"),
    "ldraw:3897": mapped("3897"),
    "ldraw:3897d01": mapped(null, [{ part: "ldraw:3897", color: 16 }]),
    "ldraw:73435": mapped("73194c02"),
    "ldraw:73194c01": mapped("73194c01"),
    "ldraw:4343c02": mapped("73194c01"),
    "ldraw:47899c01": mapped("47899c01"),
  },
  colors: {
    [WHITE]: color("White", WHITE),
    [TRANS_MEDIUM_BLUE]: color("Trans_Medium_Blue", REBRICKABLE_TRANS_MEDIUM_BLUE),
    [TRANS_LIGHT_BLUE]: color("Trans_Light_Blue", REBRICKABLE_TRANS_LIGHT_BLUE),
    [RED]: color("Red", RED),
    [BLUE]: color("Blue", BLUE),
  },
  bricklinkParts: {},
  bricklinkPartVariants: {},
  bricklinkColors: {},
};

function facts(title: string, components: LdrawPartFacts["components"] = []): LdrawPartFacts {
  return { title, keywords: [], ldrawOrg: "Part", license: "", components };
}

function door(glass: number, frame: string): LdrawPartFacts["components"] {
  return [
    { id: "4343", color: 16, placement: frame },
    { id: "4344", color: glass, placement: GLASS_PLACEMENT },
  ];
}

const ldrawParts = new Map<string, LdrawPartFacts>([
  ["3852a", facts("Equipment Hairbrush Long Handle")],
  ["3852b", facts("Equipment Hairbrush Short Handle")],
  ["73435", facts("~Door 1 x 4 x 5 Right with Smoke Glass (Obsolete)", door(39, FRAME_PLACEMENT))],
  ["73194c01", facts("Door 1 x 4 x 5 Right with Trans Clear Glass", door(47, FRAME_PLACEMENT))],
  ["4343c02", facts("~Moved to 73194c01", [{ id: "73194c01", color: 16 }])],
  [
    "47899c01",
    facts("Door 1 x 4 x 5 Left with Trans Clear Glass", door(47, MIRRORED_FRAME_PLACEMENT)),
  ],
]);

const produced: ReadonlyArray<readonly [string, ReadonlyArray<number>]> = [
  ["3001", [RED]],
  ["3003", [RED, BLUE]],
  ["3004", [RED, BLUE]],
  ["3852a", [BLUE]],
  ["3852b", [RED]],
  ["3897", [RED]],
  ["47899c01", [WHITE]],
  ["4862", [REBRICKABLE_TRANS_LIGHT_BLUE]],
  ["73194c01", [WHITE]],
  ["73194c02", [BLUE]],
];

const existence = new ElementExistence({
  format: ELEMENT_EXISTENCE_FORMAT,
  sources: {},
  relaxedRelations: ["P", "M"],
  parts: {
    rebrickable: produced.map(([part]) => part),
    colorCount: produced.map(([, colors]) => colors.length),
    colors: produced.flatMap(([, colors]) => colors),
    family: produced.map(() => NO_ELEMENT_FAMILY),
  },
  families: { colorCount: [], colors: [] },
});

const TRAIN = [
  "0 FILE train.ldr",
  "0 A user's train, as an OMR file",
  "0 !LDRAW_ORG Model",
  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 car.ldr",
  "1 16 100 0 0 1 0 0 0 1 0 0 0 1 car.ldr",
  "1 15 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
  `1 ${TRANS_MEDIUM_BLUE} 0 -48 0 1 0 0 0 1 0 0 0 1 3003.dat`,
  "1 15 0 -72 0 1 0 0 0 1 0 0 0 1 roof.ldr",
  "1 15 0 -96 0 1 0 0 0 1 0 0 0 1 3897d01.dat",
  "1 4 0 -120 0 1 0 0 0 1 0 0 0 1 3852a.dat",
  "1 15 0 -144 0 1 0 0 0 1 0 0 0 1 73435.dat",
  "0 FILE car.ldr",
  "0 !LDRAW_ORG Model",
  `1 ${TRANS_MEDIUM_BLUE} 0 -24 0 1 0 0 0 1 0 0 0 1 4862.dat`,
  "0 FILE roof.ldr",
  "0 !LDRAW_ORG Model",
  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 3004.dat",
  "",
].join("\n");

const model: InventoryErrataModel = {
  name: "9999-1",
  file: "9999-1.mpd",
  sha256: "0".repeat(64),
  set: "9999-1",
  text: TRAIN,
};

type InventoryLine = readonly [part: string, color: number, quantity: number];

const SET: ReadonlyArray<InventoryLine> = [
  ["4862", REBRICKABLE_TRANS_LIGHT_BLUE, 2],
  ["3001", RED, 2],
  ["3001", BLUE, 2],
  ["3003", RED, 1],
  ["3003", BLUE, 1],
  ["3004", RED, 1],
  ["3852b", RED, 1],
  ["73194c01", WHITE, 1],
  ["47899c01", WHITE, 1],
];

function errataFor(set: ReadonlyArray<InventoryLine> = SET) {
  return inventoryErrata({
    models: [model],
    crosswalk,
    ldrawParts,
    relationships: [],
    existence,
    inventories: [{ id: "7", version: "1", set_num: "9999-1" }],
    inventoryParts: set.map(([part, colorId, quantity]) => ({
      inventory_id: "7",
      part_num: part,
      color_id: String(colorId),
      quantity: String(quantity),
      is_spare: "False",
    })),
    inventoryMinifigs: [],
    inventorySets: [],
  });
}

const NOTHING_QUALIFIES =
  "no part the set lists in its colour, as many times beyond the file, is a revision, alternate, sibling variant or same-components shortcut of it";

describe("inventory errata for OMR files", () => {
  it("recolours a never-produced pair the set lists in one other colour, and replaces a part the set lists as its revision or as the same shortcut with other glass, naming the inventory and its rows", () => {
    const { errata } = errataFor();
    expect(errata.map(({ line, to, evidence }) => [line, to, evidence.kind])).toEqual([
      [14, `1 ${TRANS_LIGHT_BLUE} 0 -24 0 1 0 0 0 1 0 0 0 1 4862.dat`, "inventory-colour"],
      [10, "1 4 0 -120 0 1 0 0 0 1 0 0 0 1 3852b.dat", "inventory-part"],
      [11, "1 15 0 -144 0 1 0 0 0 1 0 0 0 1 73194c01.dat", "inventory-part"],
    ]);
    expect(errata.map(({ evidence }) => evidence.summary)).toEqual([
      expect.stringContaining("inventory 7 (version 1) lists 4862 2 times in Trans Light Blue"),
      expect.stringContaining("ldraw:3852b is its letter revision in Rebrickable"),
      expect.stringContaining(
        "ldraw:73194c01 is its LDraw shortcut of the same component parts in other colours",
      ),
    ]);
    expect(errata[0]?.evidence).toMatchObject({
      inventory: { id: "7", version: 1 },
      rows: [`7,4862,${REBRICKABLE_TRANS_LIGHT_BLUE},2,False`],
    });
    expect(decode(OmrErrata, { errata }).ok).toBe(true);
  });

  it("recolours a pair whose quantity differs from the set's when the set lists the part in exactly one other colour and the file has none in it", () => {
    const { errata } = errataFor(
      SET.map((line): InventoryLine => (line[0] === "4862" ? ["4862", line[1], 3] : line)),
    );
    const [recolour] = errata.filter(({ evidence }) => evidence.kind === "inventory-colour");
    expect(recolour?.evidence.summary).toContain(
      "lists 4862 ×3 in Trans Light Blue, the one other colour it lists it in that the file has none in",
    );
  });

  it("leaves a never-produced pair alone, and says why, when no colour or related part qualifies, its colour comes from a submodel reference, or an assembly carries it", () => {
    const { skipped } = errataFor(SET.filter(([part]) => part !== "3852b"));
    expect(skipped.map(({ part, ldrawColor, reason }) => [part, ldrawColor, reason])).toEqual([
      [
        "ldraw:3001",
        WHITE,
        `the set's inventory lists 3001 in no single other colour as many times beyond the file, or that the file lacks, and ${NOTHING_QUALIFIES}`,
      ],
      [
        "ldraw:3003",
        TRANS_MEDIUM_BLUE,
        `the set's inventory lists 3003 in no single other colour as many times beyond the file, or that the file lacks, and ${NOTHING_QUALIFIES}`,
      ],
      ["ldraw:3004", WHITE, "some of its instances take their colour from a submodel reference"],
      [
        "ldraw:3897",
        WHITE,
        "it is a component of ldraw:3897d01, and changing that line would change the assembly's other components too",
      ],
      [
        "ldraw:3852a",
        RED,
        `the set's inventory lists 3852a in no other colour, and ${NOTHING_QUALIFIES}`,
      ],
    ]);
  });
});
