import { describe, expect, it } from "vitest";
import {
  CROSSWALK_FORMAT,
  ElementExistenceFile,
  type CrosswalkFile,
  type CrosswalkPart,
} from "@brr/schema/bundle";
import { decode } from "@brr/schema/decode";
import { deriveElementExistence } from "./element-existence.ts";
import { inventoryColorCounts } from "./library-parts.ts";

const RED = 4;
const BLUE = 1;
const WHITE = 15;
const GLOW = 21;
const PEARL_GOLD = 297;

function mapped(rebrickable: string | null): CrosswalkPart {
  return { rebrickable, bricklink: null, via: { rebrickable: null, bricklink: null } };
}

const crosswalk: CrosswalkFile = {
  format: CROSSWALK_FORMAT,
  sources: {},
  parts: {
    "ldraw:3001": mapped("3001"),
    "ldraw:3001p11": mapped("3001pr0011"),
    "ldraw:3068b": mapped("3068b"),
    "ldraw:3010": mapped("3010"),
    "ldraw:2357": mapped("2357"),
    "ldraw:973": mapped("973"),
    "ldraw:custom-lookalike": mapped(null),
    "ldraw:30000": mapped("30000"),
  },
  colors: {},
  bricklinkParts: {},
  bricklinkPartVariants: {},
  bricklinkColors: {},
};

const inventoryParts = [
  "inventory_id,part_num,color_id,quantity,is_spare,img_url",
  `1,3001,${RED},4,False,`,
  `1,3001,${RED},1,True,`,
  `2,3001pr0011,${WHITE},1,False,`,
  `2,3068bpr0042,${PEARL_GOLD},1,False,`,
  `3,3068a,${BLUE},2,False,`,
  `3,3010old,${GLOW},1,False,`,
  `3,2357alt,${BLUE},1,False,`,
  `4,973pat01,${RED},1,False,`,
  `4,99999,${RED},1,False,`,
].join("\n");

const elements = [
  { element_id: "300101", part_num: "3001", color_id: String(BLUE), design_id: "" },
  { element_id: "300121", part_num: "3001", color_id: String(RED), design_id: "" },
];

const relationships = [
  { rel_type: "P", child_part_num: "3001pr0011", parent_part_num: "3001" },
  { rel_type: "P", child_part_num: "3068bpr0042", parent_part_num: "3068b" },
  { rel_type: "M", child_part_num: "3068b", parent_part_num: "3068a" },
  { rel_type: "M", child_part_num: "3010old", parent_part_num: "3010" },
  { rel_type: "A", child_part_num: "2357alt", parent_part_num: "2357" },
  { rel_type: "T", child_part_num: "973pat01", parent_part_num: "973" },
];

function derived() {
  return deriveElementExistence(
    {
      crosswalk,
      inventoryColors: inventoryColorCounts(inventoryParts),
      elements,
      relationships,
    },
    {},
  );
}

function slices(counts: ReadonlyArray<number>, colors: ReadonlyArray<number>): number[][] {
  let at = 0;
  return counts.map((count) => {
    const slice = colors.slice(at, at + count);
    at += count;
    return slice;
  });
}

function colorsByPart({ parts, families }: ElementExistenceFile) {
  const own = slices(parts.colorCount, parts.colors);
  const family = slices(families.colorCount, families.colors);
  return Object.fromEntries(
    parts.rebrickable.map((part, i) => {
      const produced = own[i] ?? [];
      const relatives = family[parts.family[i] ?? -1] ?? [];
      return [part, { produced, relative: relatives.filter((c) => !produced.includes(c)) }];
    }),
  );
}

describe("the element-existence table", () => {
  it("lists every Rebrickable part the crosswalk maps, with the colours its inventories and elements produced, and the colours only its print and mould relatives were produced in", () => {
    const { file, report } = derived();
    expect(colorsByPart(file)).toEqual({
      "2357": { produced: [], relative: [] },
      "3001": { produced: [BLUE, RED], relative: [WHITE] },
      "3001pr0011": { produced: [WHITE], relative: [BLUE, RED] },
      "3010": { produced: [], relative: [GLOW] },
      "3068b": { produced: [], relative: [BLUE, PEARL_GOLD] },
      "30000": { produced: [], relative: [] },
      "973": { produced: [], relative: [] },
    });
    expect(report).toEqual({
      parts: 7,
      produced: 3,
      elementsOnly: 1,
      relative: 6,
      families: 3,
      withoutColor: 3,
    });
    expect(file.relaxedRelations).toEqual(["P", "M"]);
  });

  it("decodes with the bundle schema it ships under", () => {
    expect(decode(ElementExistenceFile, derived().file).ok).toBe(true);
  });
});
