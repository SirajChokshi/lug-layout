import {
  ELEMENT_EXISTENCE_FORMAT,
  ElementExistence,
  NO_ELEMENT_FAMILY,
  REBRICKABLE_ANY_COLOR,
} from "@brr/schema/bundle";
import { describe, expect, it } from "vitest";
import type { BomLine } from "./bom-counter.ts";
import type { ColorCrosswalkEntry, Crosswalk, PartCrosswalkEntry } from "./catalog-ids.ts";
import { realElementsOf } from "./real-elements.ts";

const BLACK = 0;
const RED = 4;
const WHITE = 15;
const GLOW = 21;
const SPECKLE = 132;
const PLAIN_TILE = "3070b";

const existence = new ElementExistence({
  format: ELEMENT_EXISTENCE_FORMAT,
  sources: {},
  relaxedRelations: ["P", "M"],
  parts: {
    rebrickable: ["3001", "3070b", "3626c", "3815", "41790"],
    colorCount: [2, 0, 1, 1, 1],
    colors: [RED, WHITE, 14, RED, REBRICKABLE_ANY_COLOR],
    family: [NO_ELEMENT_FAMILY, 0, NO_ELEMENT_FAMILY, NO_ELEMENT_FAMILY, NO_ELEMENT_FAMILY],
  },
  families: { colorCount: [1], colors: [WHITE] },
});

function mappedTo(rebrickable: string | null, extra: Partial<PartCrosswalkEntry> = {}) {
  return { rebrickable, bricklink: null, ...extra };
}

function color(rebrickable: number | null): ColorCrosswalkEntry {
  return { rebrickable, bricklink: null };
}

const crosswalk: Crosswalk = {
  parts: new Map([
    ["ldraw:3001", mappedTo("3001")],
    ["ldraw:3070b", mappedTo(PLAIN_TILE)],
    ["ldraw:3626c", mappedTo("3626c")],
    ["ldraw:3815", mappedTo("3815")],
    ["ldraw:973", mappedTo(null)],
    ["ldraw:30000", mappedTo("30000")],
    ["ldraw:4159998c", mappedTo("41790", { stickerSheet: true })],
    [
      "ldraw:76382",
      mappedTo(null, {
        components: [
          { part: "ldraw:3815", color: 16 },
          { part: "ldraw:3626c", color: 14 },
        ],
      }),
    ],
  ]),
  colors: new Map([
    [BLACK, color(BLACK)],
    [RED, color(RED)],
    [WHITE, color(WHITE)],
    [GLOW, color(GLOW)],
    [14, color(14)],
    [SPECKLE, color(null)],
  ]),
  thirdParty: new Map([["bbb:9v-curve", "bbb"]]),
  stickerSheetColor: color(REBRICKABLE_ANY_COLOR),
};

function line(id: string, ldrawColor: number, quantity = 1): BomLine {
  return { part: id, ldrawColor, quantity };
}

describe("badge L1, real elements", () => {
  it("checks a sticker's sheet at the sheet's own colour, whatever colour the sticker is placed in", () => {
    const result = realElementsOf([line("ldraw:4159998c", SPECKLE)], crosswalk, existence);
    expect([result.level, result.unverifiable]).toEqual(["real", []]);
  });

  it("is real when every mapped pair was produced, counting a pair produced only as a print or mould relative", () => {
    expect(
      realElementsOf(
        [line("ldraw:3001", RED, 3), line("ldraw:3070b", WHITE)],
        crosswalk,
        existence,
      ),
    ).toEqual({
      level: "real",
      checked: 2,
      relative: [
        {
          part: "ldraw:3070b",
          ldrawColor: WHITE,
          quantity: 1,
          expandedFrom: null,
          rebrickablePart: PLAIN_TILE,
          rebrickableColor: WHITE,
        },
      ],
      neverProduced: [],
      unverifiable: [],
    });
  });

  it("counts 10205-1's electric part, which Rebrickable lists only in no colour or any colour, as produced in the black the model gives it", () => {
    expect(realElementsOf([line("ldraw:4159998c", BLACK, 6)], crosswalk, existence)).toEqual({
      level: "real",
      checked: 1,
      relative: [],
      neverProduced: [],
      unverifiable: [],
    });
  });

  it("names each mapped pair that was never produced, with the Rebrickable pair it looked up", () => {
    const result = realElementsOf(
      [line("ldraw:3001", GLOW, 2), line("ldraw:3001", RED), line("ldraw:3815", WHITE)],
      crosswalk,
      existence,
    );
    expect(result.level).toBe("never-produced");
    expect(result.neverProduced).toEqual([
      {
        part: "ldraw:3001",
        ldrawColor: GLOW,
        quantity: 2,
        expandedFrom: null,
        rebrickablePart: "3001",
        rebrickableColor: GLOW,
      },
      {
        part: "ldraw:3815",
        ldrawColor: WHITE,
        quantity: 1,
        expandedFrom: null,
        rebrickablePart: "3815",
        rebrickableColor: WHITE,
      },
    ]);
    expect(result.checked).toBe(1);
  });

  it("can't verify a custom, third-party or unmapped part, an unmapped colour, or a part the table doesn't list, and never calls them never produced", () => {
    const result = realElementsOf(
      [
        line("custom:0123abcd", RED),
        line("bbb:9v-curve", RED),
        line("ldraw:973", RED),
        line("ldraw:3001", SPECKLE),
        line("ldraw:973", SPECKLE),
        line("ldraw:30000", RED),
        line("ldraw:3001", RED),
      ],
      crosswalk,
      existence,
    );
    expect(result.level).toBe("unverifiable");
    expect(result.neverProduced).toEqual([]);
    expect(
      result.unverifiable.map((element) => [element.part, element.ldrawColor, element.reason]),
    ).toEqual([
      ["bbb:9v-curve", RED, "third-party"],
      ["custom:0123abcd", RED, "custom"],
      ["ldraw:30000", RED, "unlisted"],
      ["ldraw:3001", SPECKLE, "color"],
      ["ldraw:973", RED, "part"],
      ["ldraw:973", SPECKLE, "part-and-color"],
    ]);
    expect(result.checked).toBe(1);
  });

  it("checks a part sold only assembled as that assembly when the plan draws all its pieces and the assembly was produced in its colour, piece by piece when it wasn't, and never checks a piece of a part", () => {
    const assembled: Crosswalk = {
      ...crosswalk,
      parts: new Map<string, PartCrosswalkEntry>([
        ...crosswalk.parts,
        [
          "ldraw:my-torso",
          mappedTo(null, {
            assembledAs: [
              {
                assembly: "ldraw:my-figure",
                with: [{ part: "ldraw:3001", color: 16, quantity: 2 }],
              },
            ],
          }),
        ],
        ["ldraw:my-figure", mappedTo("3815")],
        ["ldraw:my-section", mappedTo(null, { pieceOfPart: true })],
      ]),
    };
    const result = realElementsOf(
      [
        line("ldraw:my-torso", RED),
        line("ldraw:3001", RED, 2),
        line("ldraw:my-torso", WHITE),
        line("ldraw:3001", WHITE, 2),
        line("ldraw:my-section", RED, 24),
      ],
      assembled,
      existence,
    );
    expect({
      level: result.level,
      checked: result.checked,
      neverProduced: result.neverProduced,
      unverifiable: result.unverifiable.map((element) => [
        element.part,
        element.ldrawColor,
        element.quantity,
        element.reason,
      ]),
    }).toEqual({
      level: "unverifiable",
      checked: 2,
      neverProduced: [],
      unverifiable: [["ldraw:my-torso", WHITE, 1, "part"]],
    });
  });

  it("checks an assembly through its components, in the colours they take from it", () => {
    const result = realElementsOf([line("ldraw:76382", WHITE, 2)], crosswalk, existence);
    expect(result.level).toBe("never-produced");
    expect(result.neverProduced).toEqual([
      {
        part: "ldraw:3815",
        ldrawColor: WHITE,
        quantity: 2,
        expandedFrom: "ldraw:76382",
        rebrickablePart: "3815",
        rebrickableColor: WHITE,
      },
    ]);
    expect(result.checked).toBe(1);
  });
});
