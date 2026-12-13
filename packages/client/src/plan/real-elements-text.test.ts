import type { MappedElement, RealElements } from "@brr/domain";
import type { RealSetMatch } from "@brr/schema/bundle";
import { describe, expect, it } from "vitest";
import { describeRealElements, elementCounts } from "./real-elements-text.ts";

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

function setListing(legsCategory: number, sameKindLines = 1): RealSetMatch {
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
      category: legsCategory,
      ldraw: null,
    })),
    unmapped: [],
  };
}

const colorName = (code: number): string | null =>
  code === LIGHT_BLUISH_GREY ? "Light_Bluish_Grey" : null;

describe("a set line LDraw has no part for", () => {
  it("explains a never-produced pair only when it is in the pair's Rebrickable part category: 10182-1's door isn't explained by the minifig legs of its colour and count", () => {
    const legs = setListing(MINIFIG_LEGS);
    const sameKind = setListing(DOORS);

    expect({
      counts: elementCounts(neverProducedDoor, legs),
      text: describeRealElements(neverProducedDoor, colorName, legs),
    }).toEqual({
      counts: { neverProduced: 1, explained: 0, unverifiable: 0 },
      text: { neverProduced: ["73435 in Light Bluish Grey ×1"], explained: [], unverifiable: [] },
    });
    expect(elementCounts(neverProducedDoor, sameKind)).toEqual({
      neverProduced: 0,
      explained: 1,
      unverifiable: 0,
    });
  });

  it("explains nothing when two such lines in the pair's category have its colour and count", () => {
    expect(elementCounts(neverProducedDoor, setListing(DOORS, 2))).toEqual({
      neverProduced: 1,
      explained: 0,
      unverifiable: 0,
    });
  });
});
