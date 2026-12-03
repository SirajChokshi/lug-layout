import { CROSSWALK_FORMAT, type CrosswalkFile, type CrosswalkPart } from "@brr/schema/bundle";
import { expect, it } from "vitest";
import { crosswalkMaps } from "./crosswalk.ts";

function part(bricklink: string, via: CrosswalkPart["via"]["bricklink"]): CrosswalkPart {
  return { rebrickable: null, bricklink, via: { rebrickable: null, bricklink: via } };
}

const file: CrosswalkFile = {
  format: CROSSWALK_FORMAT,
  sources: {},
  parts: {
    "ldraw:3815b": part("970", "ldraw-keyword"),
    "ldraw:3815": part("970", "obsolete:3815b"),
    "ldraw:3816c": part("971", "rebrickable-api"),
    "ldraw:3816": part("971", "obsolete:3816c"),
    "ldraw:2454": part("2454", "variants:2454a+2454b"),
  },
  colors: {},
  bricklinkParts: {},
  bricklinkPartVariants: {},
  bricklinkColors: {},
};

it("flags a BrickLink id as keyword-only when it came from LDraw keywords, through an obsolete file's replacement or its agreeing variants", () => {
  const { parts } = crosswalkMaps(file, []);

  expect(
    Object.fromEntries([...parts].map(([id, ids]) => [id, ids.bricklinkFromKeywordOnly === true])),
  ).toEqual({
    "ldraw:3815b": true,
    "ldraw:3815": true,
    "ldraw:3816c": false,
    "ldraw:3816": false,
    "ldraw:2454": true,
  });
});
