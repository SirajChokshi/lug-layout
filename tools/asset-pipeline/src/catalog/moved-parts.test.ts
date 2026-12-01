import { expect, it } from "vitest";
import type { LdrawPartFacts } from "./crosswalk.ts";
import { partsMovedTo } from "./moved-parts.ts";

function file(title: string): LdrawPartFacts {
  return { title, keywords: [], ldrawOrg: "Part", license: "", components: [] };
}

it("lists, for each part, the old numbers whose ~Moved to stubs end at it, through a chain of moves", () => {
  const library = new Map([
    ["3811", file("Baseplate 32 x 32")],
    ["262", file("~Moved to 3811")],
    ["262old", file("~Moved to 262.dat")],
    ["3001", file("Brick 2 x 4")],
  ]);

  expect(Object.fromEntries(partsMovedTo(library))).toEqual({ "3811": ["262", "262old"] });
});
