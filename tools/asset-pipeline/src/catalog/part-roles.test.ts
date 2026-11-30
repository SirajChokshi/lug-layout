import { describe, expect, it } from "vitest";
import { derivePartRoles, type RoleEvidence } from "./part-roles.ts";

const NONE: Omit<RoleEvidence, "part"> = {
  track: false,
  roadCells: 0,
  standsOnlyOnTable: false,
  ramp: false,
};

describe("a palette part's role", () => {
  it("comes from what its geometry shows, whatever the part is called", () => {
    expect(
      derivePartRoles([
        { ...NONE, part: "ldraw:user-flat-sheet", standsOnlyOnTable: true },
        { ...NONE, part: "ldraw:user-road-sheet", standsOnlyOnTable: true, roadCells: 12 },
        { ...NONE, part: "ldraw:user-sunk-road", roadCells: 4 },
        { ...NONE, part: "ldraw:user-ramp", ramp: true },
        { ...NONE, part: "ldraw:user-rail", track: true },
      ]).map(({ part, role }) => [part, role]),
    ).toEqual([
      ["ldraw:user-flat-sheet", "ground"],
      ["ldraw:user-road-sheet", "road"],
      ["ldraw:user-sunk-road", "road"],
      ["ldraw:user-ramp", "detail"],
      ["ldraw:user-rail", "track"],
    ]);
  });

  it("fails on a part that fits no rule or more than one, naming each", () => {
    expect(() =>
      derivePartRoles([
        { ...NONE, part: "ldraw:user-brick" },
        { ...NONE, part: "ldraw:user-road-ramp", roadCells: 3, ramp: true },
      ]),
    ).toThrow(
      "ldraw:user-brick fits no role: no railway wheelset rides it, its top has no road cell, it doesn't stand only on the table, and it isn't a ramp\nldraw:user-road-ramp fits more than one role: road, detail",
    );
  });
});
