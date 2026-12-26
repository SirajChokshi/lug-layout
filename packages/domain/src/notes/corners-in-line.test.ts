import { decode } from "@brr/schema/decode";
import { ZoneNoteV2, type StudPoint } from "@brr/schema/world";
import { expect, it } from "vitest";
import { cornersInLine } from "./zone-outline.ts";

function zoneWith(outline: ReadonlyArray<StudPoint>) {
  return decode(ZoneNoteV2, {
    kind: "zone",
    index: 0,
    layer: 1,
    name: "Yard",
    color: "#88cc44",
    outline,
  });
}

it("tells corners in one line, which the schema refuses, from a sliver one stud wide, which it keeps, out to the far ends of the lattice", () => {
  const far = 2 ** 31 - 8;
  const line: StudPoint[] = [
    [-far, -far],
    [0, 0],
    [far, far],
  ];
  const sliver: StudPoint[] = [
    [0, 0],
    [far - 20, far - 40],
    [far - 40, far - 60],
  ];

  expect(
    [line, sliver].map((outline) => ({
      inLine: cornersInLine(outline),
      kept: zoneWith(outline).ok,
    })),
  ).toEqual([
    { inLine: true, kept: false },
    { inLine: false, kept: true },
  ]);
});
