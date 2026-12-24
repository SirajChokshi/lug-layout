import { expect, test } from "@playwright/test";
import type { LatticePoint } from "./editor-page.ts";
import { BOOTH_FILE, boothOnTable, rowsOf } from "./booth-venue.ts";

const ROOM_FROM_THE_TABLES_BACK = { depth: 2232, z: 768 };
const PILLAR_AT_THE_LEFT_END = { z: 768, depth: 768, x: 240 };
const AISLE_ALONG_THE_FRONT: readonly [LatticePoint, LatticePoint] = [
  { x: 4160, z: 5760 },
  { x: 8960, z: 8000 },
];
const AISLE_DEPTH = { depth: 900 };

test("in a hand-laid venue with no crew aisle, a user's own model is out of reach when its table's only edges near it are on a wall and facing a public aisle, and back in reach once that aisle is the crew's", async ({
  page,
}) => {
  const editor = await boothOnTable(page);
  const onOpenFloor = await rowsOf(editor);

  await editor.addVenueItem("rooms", ROOM_FROM_THE_TABLES_BACK);
  await editor.addVenueItem("obstacles", PILLAR_AT_THE_LEFT_END);
  await editor.drawAisles([AISLE_ALONG_THE_FRONT]);
  await editor.editVenueItem("aisles", 0, AISLE_DEPTH, "public");
  await editor.saved();
  const walledIn = await rowsOf(editor);
  const [pose] = await editor.poses();
  await page.locator(".plan-checks").first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("venue-reach-public-aisle.png") });

  await page.locator('[data-venue="aisles"]').first().locator("select").selectOption("crew");
  await editor.saved();
  const fromTheCrewAisle = await rowsOf(editor);

  if (!pose) throw new Error("the booth wasn't placed");
  expect({ onOpenFloor, walledIn, fromTheCrewAisle }).toEqual({
    onOpenFloor: [],
    walledIn: [
      {
        rule: "reach",
        message: `${BOOTH_FILE} at stud ${pose.x / 20}, ${pose.z / 20} is out of reach: part of it is more than 750 mm from every table edge you can stand at.`,
      },
    ],
    fromTheCrewAisle: [],
  });
});
