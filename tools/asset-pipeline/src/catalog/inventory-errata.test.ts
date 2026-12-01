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
import { inventoryColourErrata, type InventoryErrataModel } from "./inventory-errata.ts";

const WHITE = 15;
const TRANS_MEDIUM_BLUE = 41;
const TRANS_LIGHT_BLUE = 43;
const REBRICKABLE_TRANS_MEDIUM_BLUE = 143;
const REBRICKABLE_TRANS_LIGHT_BLUE = 41;
const RED = 4;
const BLUE = 1;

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
    "ldraw:3897": mapped("3897"),
    "ldraw:3897d01": mapped(null, [{ part: "ldraw:3897", color: 16 }]),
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

const existence = new ElementExistence({
  format: ELEMENT_EXISTENCE_FORMAT,
  sources: {},
  relaxedRelations: ["P", "M"],
  parts: {
    rebrickable: ["3001", "3003", "3004", "3897", "4862"],
    colorCount: [1, 2, 2, 1, 1],
    colors: [RED, RED, BLUE, RED, BLUE, RED, REBRICKABLE_TRANS_LIGHT_BLUE],
    family: Array.from({ length: 5 }, () => NO_ELEMENT_FAMILY),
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

const inventoryParts = [
  ["7", "4862", REBRICKABLE_TRANS_LIGHT_BLUE, 2],
  ["7", "3001", RED, 2],
  ["7", "3003", RED, 1],
  ["7", "3003", BLUE, 1],
  ["7", "3004", RED, 1],
].map(([inventory_id, part_num, color_id, quantity]) => ({
  inventory_id: String(inventory_id),
  part_num: String(part_num),
  color_id: String(color_id),
  quantity: String(quantity),
  is_spare: "False",
}));

function errataFor(parts = inventoryParts) {
  return inventoryColourErrata({
    models: [model],
    crosswalk,
    existence,
    inventories: [{ id: "7", version: "1", set_num: "9999-1" }],
    inventoryParts: parts,
    inventoryMinifigs: [],
  });
}

describe("inventory-colour errata for OMR files", () => {
  it("recolours each line of a never-produced pair when the set's inventory lists that part, as many times, in exactly one other colour, naming the inventory and its row", () => {
    const { errata } = errataFor();
    expect(errata.map(({ line, from, to }) => ({ line, from, to }))).toEqual([
      {
        line: 12,
        from: `1 ${TRANS_MEDIUM_BLUE} 0 -24 0 1 0 0 0 1 0 0 0 1 4862.dat`,
        to: `1 ${TRANS_LIGHT_BLUE} 0 -24 0 1 0 0 0 1 0 0 0 1 4862.dat`,
      },
    ]);
    const [erratum] = errata;
    expect(erratum?.evidence).toMatchObject({
      kind: "inventory-colour",
      set: "9999-1",
      inventory: { id: "7", version: 1 },
      part: "4862",
      fromColor: REBRICKABLE_TRANS_MEDIUM_BLUE,
      toColor: REBRICKABLE_TRANS_LIGHT_BLUE,
      quantity: 2,
      rows: [`7,4862,${REBRICKABLE_TRANS_LIGHT_BLUE},2,False`],
    });
    expect(erratum?.evidence.summary).toContain("inventory 7 (version 1)");
    expect(erratum?.evidence.summary).toContain(
      `row 7,4862,${REBRICKABLE_TRANS_LIGHT_BLUE},2,False`,
    );
    expect(decode(OmrErrata, { errata }).ok).toBe(true);
  });

  it("leaves a never-produced pair alone, and says why, when two colours could take it, the quantities differ, its colour comes from a submodel reference, or an assembly carries it", () => {
    const { errata, skipped } = errataFor([
      ...inventoryParts.filter((row) => row.part_num !== "4862"),
      { inventory_id: "7", part_num: "4862", color_id: "41", quantity: "3", is_spare: "False" },
    ]);
    expect(errata).toEqual([]);
    expect(skipped.map(({ part, ldrawColor, reason }) => [part, ldrawColor, reason])).toEqual([
      [
        "ldraw:4862",
        TRANS_MEDIUM_BLUE,
        "the set's inventory lists 4862 in no other colour 2 times beyond what the file already has",
      ],
      [
        "ldraw:3001",
        WHITE,
        "the set's inventory lists 3001 in no other colour 1 times beyond what the file already has",
      ],
      [
        "ldraw:3003",
        TRANS_MEDIUM_BLUE,
        "the set's inventory lists 3003 1 times beyond the file in 2 colours",
      ],
      ["ldraw:3004", WHITE, "some of its instances take their colour from a submodel reference"],
      [
        "ldraw:3897",
        WHITE,
        "it is a component of ldraw:3897d01, and recolouring that line would recolour the assembly's other components too",
      ],
    ]);
  });
});
