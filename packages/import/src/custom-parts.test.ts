import { describe, expect, it } from "vitest";
import { lineReference, renameReferences, sectionList } from "./custom-parts";

describe("custom part text", () => {
  it("reads section headers and sub-file lines whatever whitespace leads or splits them", () => {
    const lines = [
      "\t0  file  My Part.dat",
      " 1\t16 0 0 0 1 0 0 0 1 0 0 0 1  Parts\\My Trim.DAT ",
      "3 16 0 0 0 10 0 0 0 0 10",
      "10 16 0 0 0 1 0 0 0 1 0 0 0 1 my trim.dat",
      "0",
    ];
    const text = lines.join("\n");

    expect(sectionList(text).map((section) => section.name)).toEqual(["my part.dat"]);
    expect(lines.map(lineReference)).toEqual([null, "my trim.dat", null, null, null]);
    const renames = new Map([
      ["my part.dat", "held/part.dat"],
      ["my trim.dat", "held/trim.dat"],
    ]);
    expect(renameReferences(text, renames).split("\n")).toEqual([
      "0 FILE held/part.dat",
      "1 16 0 0 0 1 0 0 0 1 0 0 0 1 held/trim.dat",
      lines[2],
      lines[3],
      lines[4],
    ]);
  });
});
