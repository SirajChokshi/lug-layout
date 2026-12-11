import { expect, it } from "vitest";
import type { BlueBrickAliasFile } from "@brr/schema/bluebrick";
import { blueBrickParts } from "./bluebrick-aliases.ts";

function aliases(
  rows: ReadonlyArray<{ id: string; part: string; bricklink: string }>,
): BlueBrickAliasFile {
  return {
    format: 1,
    rule: "",
    aliases: rows.map((row) => ({
      ...row,
      bluebrick: {
        repo: "r",
        commit: "0".repeat(40),
        path: "p",
        sha256: "0".repeat(64),
        description: "d",
        imageUrl: "u",
      },
    })),
  };
}

it("maps a BlueBrick part number to its piece only when the piece is track and the crosswalk maps the row's BrickLink number to it", () => {
  const track = new Set(["ldraw:75541-f1", "ldraw:74746"]);
  const crosswalk = { "2859c01": ["ldraw:75541-f1", "ldraw:75541-f2"], "3001": ["ldraw:3001"] };

  expect(
    blueBrickParts(
      aliases([{ id: "2859", part: "ldraw:75541-f1", bricklink: "2859c01" }]),
      crosswalk,
      track,
    ),
  ).toEqual({
    "2859": "ldraw:75541-f1",
  });
  expect(() =>
    blueBrickParts(
      aliases([{ id: "2859", part: "ldraw:74746", bricklink: "2859c01" }]),
      crosswalk,
      track,
    ),
  ).toThrow(
    "2859: the crosswalk maps BrickLink 2859c01 to ldraw:75541-f1, ldraw:75541-f2, not ldraw:74746",
  );
  expect(() =>
    blueBrickParts(
      aliases([{ id: "3001", part: "ldraw:3001", bricklink: "3001" }]),
      crosswalk,
      track,
    ),
  ).toThrow("3001: ldraw:3001 isn't in the track catalog");
  expect(() =>
    blueBrickParts(
      aliases([{ id: "2861", part: "ldraw:75542-f1", bricklink: "2861c01" }]),
      crosswalk,
      track,
    ),
  ).toThrow(
    "2861: ldraw:75542-f1 isn't in the track catalog; 2861: the crosswalk maps BrickLink 2861c01 to nothing, not ldraw:75542-f1",
  );
});
