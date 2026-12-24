import { STUD_LDU } from "@brr/math";
import { expect, it } from "vitest";
import {
  sizeText,
  sizedBoxLabel,
  tableDepthText,
  turnedSize,
  type ItemSize,
} from "./size-labels.ts";

const MILS_STRAIGHT: ItemSize = {
  kind: "field",
  studs: [32, 32],
  reachLdu: [33.5 * STUD_LDU, 32 * STUD_LDU],
};
const BRICK: ItemSize = { kind: "field", studs: [4, 2], reachLdu: [4 * STUD_LDU, 2 * STUD_LDU] };
const GROUP: ItemSize = { kind: "field", studs: null, reachLdu: [48 * STUD_LDU, 33.25 * STUD_LDU] };
const STRAIGHT: ItemSize = { kind: "straight", lengthStuds: 16 };
const CURVE: ItemSize = { kind: "curve", radiusStuds: 40, degrees: 22.5 };
const SWITCH: ItemSize = { kind: "switch", lengthStuds: 32, radiusStuds: 40 };

it.each<[string, ItemSize, string, string, string]>([
  [
    "a module whose pins reach past its base",
    MILS_STRAIGHT,
    "32 × 32 studs · reaches 33.5 × 32",
    "32 × 32 studs",
    "32×32",
  ],
  ["a brick its base fills", BRICK, "4 × 2 studs", "4 × 2 studs", "4×2"],
  ["a group, by what it reaches", GROUP, "48 × 33.3 studs", "48 × 33.3 studs", "48×33.3"],
  ["a straight, by its length", STRAIGHT, "16 studs long", "16 studs long", "16 long"],
  ["a curve, by radius and angle", CURVE, "R40 curve, 22.5°", "R40 curve, 22.5°", "R40 22.5°"],
  ["a switch", SWITCH, "32 studs long, R40 branch", "32 studs long, R40 branch", "R40 switch"],
])("reads the size of %s the same way on every surface", (_, size, full, short, compact) => {
  expect([sizeText(size), sizeText(size, "short"), sizeText(size, "compact")]).toEqual([
    full,
    short,
    compact,
  ]);
});

it("names the table depth a field's reach needs, and none for a size with no depth", () => {
  expect([GROUP, BRICK, MILS_STRAIGHT, CURVE].map(tableDepthText)).toEqual([
    "needs 33.3-deep table",
    "needs 2-deep table",
    "needs 32-deep table",
    "",
  ]);
});

it("labels a held or selected thing by its base in studs and centimetres, then what it reaches, turned with it", () => {
  const box = { minX: 0, minY: 0, minZ: 0, maxX: 640, maxY: 24, maxZ: 670 };
  expect([
    sizedBoxLabel("ghost", "ghost", box, MILS_STRAIGHT).text,
    sizedBoxLabel("ghost", "ghost", box, turnedSize(MILS_STRAIGHT, 1)).text,
    sizedBoxLabel("selection", "selection", box, GROUP).text,
  ]).toEqual([
    "32 × 32 studs (25.6 × 25.6 cm) · reaches 33.5 × 32",
    "32 × 32 studs (25.6 × 25.6 cm) · reaches 32 × 33.5",
    "48 × 33.3 studs (38.4 × 26.6 cm)",
  ]);
});
