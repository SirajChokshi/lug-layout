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
import { erratumOf, inventoryErrata, type InventoryErrataModel } from "./inventory-errata.ts";
import type { NativePartUse } from "./native-omr-errata.ts";

const WHITE = 15;
const RED = 4;
const BLUE = 1;
const TRANS_MEDIUM_BLUE = 41;
const TRANS_LIGHT_BLUE = 43;
const REBRICKABLE_TRANS_MEDIUM_BLUE = 143;
const REBRICKABLE_TRANS_LIGHT_BLUE = 41;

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
    "ldraw:64798": mapped("64798"),
    "ldraw:23186": mapped("23186"),
    "ldraw:6567c01": mapped("6567c01"),
    "ldraw:13760": mapped("13760"),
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

function facts(title: string): LdrawPartFacts {
  return { title, keywords: [], ldrawOrg: "Part", license: "", components: [] };
}

const ldrawParts = new Map<string, LdrawPartFacts>([
  ["3852a", facts("Equipment Hairbrush Long Handle")],
  ["3852b", facts("Equipment Hairbrush Short Handle")],
  ["73435", facts("~Door 1 x 4 x 5 Right with Smoke Glass (Obsolete)")],
  ["73194c01", facts("Door 1 x 4 x 5 Right with Trans Clear Glass")],
  ["4343c02", facts("~Moved to 73194c01")],
  ["47899c01", facts("Door 1 x 4 x 5 Left with Trans Clear Glass")],
  ["23186", facts("Minifig Hair Swept Left Tousled")],
  ["13760", facts("Windscreen 2 x 6 x 2 Train without Glass")],
]);

const RIGHT_DOORS_WITH_THE_SAME_FRAME_AND_GLASS_PLACEMENTS = ["ldraw:73194c01", "ldraw:73435"];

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
  ["64798", [BLUE]],
  ["6567c01", [BLUE]],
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

function placed(
  part: string,
  ldrawColor: number,
  quantity: number,
  lines: ReadonlyArray<number>,
  inherited = false,
): NativePartUse {
  return {
    part: `ldraw:${part}`,
    color: ldrawColor,
    quantity,
    inherited,
    lines: lines.map((line) => ({
      line,
      text: `1 ${ldrawColor} 0 ${-24 * line} 0 1 0 0 0 1 0 0 0 1 ${part}.dat`,
    })),
  };
}

const model: InventoryErrataModel = {
  name: "9999-1",
  file: "9999-1.mpd",
  sha256: "0".repeat(64),
  set: "9999-1",
  uses: [
    placed("4862", TRANS_MEDIUM_BLUE, 2, [14]),
    placed("3001", WHITE, 1, [6]),
    placed("3003", TRANS_MEDIUM_BLUE, 1, [7]),
    placed("3004", WHITE, 1, [], true),
    placed("3897d01", WHITE, 1, [9]),
    placed("3852a", RED, 1, [10]),
    placed("73435", WHITE, 1, [11]),
  ],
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

const HAIR_CATEGORY = "65";
const WINDSCREEN_CATEGORY = "47";

const partCategories = new Map([
  ["64798", HAIR_CATEGORY],
  ["23186", HAIR_CATEGORY],
  ["6567c01", WINDSCREEN_CATEGORY],
  ["13760", WINDSCREEN_CATEGORY],
]);

const WINDSCREEN_HOLDS_ITS_FRAME = {
  rel_type: "B",
  parent_part_num: "6567c01",
  child_part_num: "13760",
};

function errataFor(
  set: ReadonlyArray<InventoryLine> = SET,
  forModel: InventoryErrataModel = model,
) {
  return inventoryErrata({
    models: [forModel],
    sameComponents: [RIGHT_DOORS_WITH_THE_SAME_FRAME_AND_GLASS_PLACEMENTS],
    crosswalk,
    ldrawParts,
    partCategories,
    relationships: [WINDSCREEN_HOLDS_ITS_FRAME],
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
  "no part the set lists in its colour, as many times beyond the file, is a revision, alternate, sibling variant or same-components shortcut of it, or the only one in its Rebrickable part category";

describe("inventory errata for OMR files", () => {
  it("recolours a never-produced pair the set lists in one other colour, and replaces a part the set lists as its revision or as the same shortcut with other glass, naming the inventory and its rows", () => {
    const { drafts } = errataFor();
    expect(
      drafts.map(({ line, from, edit, evidence }) => [line, from, edit, evidence.kind]),
    ).toEqual([
      [14, model.uses[0]?.lines[0]?.text, { color: TRANS_LIGHT_BLUE }, "inventory-colour"],
      [10, model.uses[5]?.lines[0]?.text, { part: "ldraw:3852b" }, "inventory-part"],
      [11, model.uses[6]?.lines[0]?.text, { part: "ldraw:73194c01" }, "inventory-part"],
    ]);
    expect(drafts.map(({ evidence }) => evidence.summary)).toEqual([
      expect.stringContaining("inventory 7 (version 1) lists 4862 2 times in Trans Light Blue"),
      expect.stringContaining("ldraw:3852b is its letter revision in Rebrickable"),
      expect.stringContaining(
        "ldraw:73194c01 is its LDraw shortcut of the same component parts in other colours",
      ),
    ]);
    expect(drafts[0]?.evidence).toMatchObject({
      inventory: { id: "7", version: 1 },
      rows: [`7,4862,${REBRICKABLE_TRANS_LIGHT_BLUE},2,False`],
    });
    const errata = drafts.map((draft) => erratumOf(draft, draft.from));
    expect(decode(OmrErrata, { errata }).ok).toBe(true);
  });

  it("recolours a pair whose quantity differs from the set's when the set lists the part in exactly one other colour and the file has none in it", () => {
    const { drafts } = errataFor(
      SET.map((line): InventoryLine => (line[0] === "4862" ? ["4862", line[1], 3] : line)),
    );
    const [recolour] = drafts.filter(({ evidence }) => evidence.kind === "inventory-colour");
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
        `the set's inventory lists 3001 in no single other colour as many times beyond the file, or that the file lacks, or that the file lacks with at least 1 of it, and ${NOTHING_QUALIFIES}`,
      ],
      [
        "ldraw:3003",
        TRANS_MEDIUM_BLUE,
        `the set's inventory lists 3003 in no single other colour as many times beyond the file, or that the file lacks, or that the file lacks with at least 1 of it, and ${NOTHING_QUALIFIES}`,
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

  it("recolours to the one colour the file lacks that holds the pair's count when it lacks several, and replaces a part with the only one of its Rebrickable category the set lists in its colour and count, but never with a part one of them holds", () => {
    const shop: InventoryErrataModel = {
      ...model,
      uses: [
        placed("3003", TRANS_MEDIUM_BLUE, 2, [7]),
        placed("64798", RED, 1, [20]),
        placed("6567c01", RED, 2, [21]),
      ],
    };
    const { drafts, skipped } = errataFor(
      [
        ["3003", RED, 1],
        ["3003", BLUE, 3],
        ["23186", RED, 1],
        ["13760", RED, 2],
      ],
      shop,
    );
    expect(drafts.map(({ line, edit, evidence }) => [line, edit, evidence.kind])).toEqual([
      [7, { color: BLUE }, "inventory-colour"],
      [20, { part: "ldraw:23186" }, "inventory-part"],
    ]);
    expect(drafts.map(({ evidence }) => evidence.summary)).toEqual([
      expect.stringContaining(
        "lists 3003 ×3 in Blue, the one colour it lists it in that the file has none in and at least 2 of",
      ),
      expect.stringContaining(
        "ldraw:23186 is its only counterpart in the same Rebrickable part category",
      ),
    ]);
    expect(skipped.map(({ part, reason }) => [part, reason])).toEqual([
      [
        "ldraw:6567c01",
        `the set's inventory lists 6567c01 in no other colour, and ${NOTHING_QUALIFIES}`,
      ],
    ]);
  });
});
