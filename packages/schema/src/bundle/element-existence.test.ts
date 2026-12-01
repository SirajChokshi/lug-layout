import { describe, expect, it } from "vitest";
import { decode } from "../decode/index.ts";
import { ElementExistence, NO_ELEMENT_FAMILY } from "./element-existence.ts";
import { ELEMENT_EXISTENCE_FORMAT, ElementExistenceFile } from "./index.ts";

const RED = 4;
const BLUE = 1;
const WHITE = 15;
const GLOW = 21;

const file: ElementExistenceFile = {
  format: ELEMENT_EXISTENCE_FORMAT,
  sources: {},
  relaxedRelations: ["P", "M"],
  parts: {
    rebrickable: ["3001", "3001pr0011", "3068b"],
    colorCount: [2, 1, 0],
    colors: [BLUE, RED, WHITE],
    family: [0, 0, NO_ELEMENT_FAMILY],
  },
  families: { colorCount: [3], colors: [BLUE, RED, WHITE] },
};

describe("reading the element-existence table", () => {
  const existence = new ElementExistence(file);

  it("tells a produced pair from one produced only by a print or mould relative, one never produced, and a part the table doesn't list", () => {
    expect([
      existence.status("3001", RED),
      existence.status("3001", WHITE),
      existence.status("3001", GLOW),
      existence.status("3068b", RED),
      existence.status("99999", RED),
    ]).toEqual(["produced", "relative", "never", "never", "unlisted"]);
  });

  it("lists each part and the colours it was itself produced in, leaving out its relatives' colours", () => {
    expect(existence.parts()).toEqual(["3001", "3001pr0011", "3068b"]);
    expect(existence.parts().map((part) => existence.producedColors(part))).toEqual([
      [BLUE, RED],
      [WHITE],
      [],
    ]);
    expect(existence.producedColors("99999")).toEqual([]);
  });

  it("refuses a file whose parts name a family it doesn't carry or aren't in order", () => {
    const ok = decode(ElementExistenceFile, file).ok;
    const strayFamily = decode(ElementExistenceFile, {
      ...file,
      parts: { ...file.parts, family: [0, 1, NO_ELEMENT_FAMILY] },
    }).ok;
    const unordered = decode(ElementExistenceFile, {
      ...file,
      parts: { ...file.parts, rebrickable: ["3001pr0011", "3001", "3068b"] },
    }).ok;
    expect([ok, strayFamily, unordered]).toEqual([true, false, false]);
  });
});
