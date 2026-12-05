import type { RealSetMatch } from "@brr/schema/bundle";
import { describe, expect, it } from "vitest";
import { standInsOf } from "./real-element-stand-ins.ts";
import type { MappedElement, RealElements } from "./real-elements.ts";

const LIGHT_BLUISH_GREY = 71;
const DOORS = 16;
const MINIFIG_LEGS = 61;

const door: MappedElement = {
  part: "ldraw:73435",
  ldrawColor: LIGHT_BLUISH_GREY,
  quantity: 1,
  expandedFrom: null,
  rebrickablePart: "73194c02",
  rebrickableColor: LIGHT_BLUISH_GREY,
};

const neverProducedDoor: RealElements = {
  level: "never-produced",
  checked: 1,
  relative: [],
  neverProduced: [door],
  unverifiable: [],
};

function setListing(category: number, sameKindLines = 1): RealSetMatch {
  return {
    set: "10182-1",
    inventory: { id: "1", version: 1 },
    verdict: "fails",
    matched: 0,
    missing: [{ part: "73194c02", color: LIGHT_BLUISH_GREY, quantity: 1, category: DOORS }],
    surplus: Array.from({ length: sameKindLines }, (_, i) => ({
      part: `970c1${4 + i}`,
      color: LIGHT_BLUISH_GREY,
      quantity: 1,
      category,
      ldraw: null,
    })),
    unmapped: [],
  };
}

describe("a set line LDraw has no part for", () => {
  it("stands in for a never-produced pair only when it is in the pair's Rebrickable part category: 10182-1's door isn't the minifig legs of its colour and count", () => {
    expect({
      legs: standInsOf(neverProducedDoor, setListing(MINIFIG_LEGS)),
      sameKind: standInsOf(neverProducedDoor, setListing(DOORS)),
    }).toEqual({
      legs: [],
      sameKind: [
        {
          part: "73194c02",
          color: LIGHT_BLUISH_GREY,
          set: "10182-1",
          line: { part: "970c14", color: LIGHT_BLUISH_GREY, quantity: 1, category: DOORS },
        },
      ],
    });
  });

  it("stands in for nothing when two such lines in the pair's category have its colour and count", () => {
    expect(standInsOf(neverProducedDoor, setListing(DOORS, 2))).toEqual([]);
  });
});
