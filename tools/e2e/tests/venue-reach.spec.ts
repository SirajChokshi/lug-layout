import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, type LatticePoint } from "./editor-page.ts";

const BOOTH_FILE = "my-ticket-booth.ldr";
const USER_BOOTH = [
  `0 ${BOOTH_FILE}, a user's own model of official parts`,
  `0 Name: ${BOOTH_FILE}`,
  "0 Author: lug-layout e2e",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 1 -20 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "1 1 20 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "1 14 0 -32 0 1 0 0 0 1 0 0 0 1 3031.dat",
  "",
].join("\n");

const PLAN_MIDDLE: LatticePoint = { x: 7560, z: 5660 };
const TABLE: readonly [LatticePoint, LatticePoint] = [
  { x: 4160, z: 3840 },
  { x: 8960, z: 5760 },
];
const BOOTH_ON_THE_FRONT_EDGE: LatticePoint = { x: 6560, z: 5440 };
const ROOM_FROM_THE_TABLES_BACK = { depth: 2232, z: 768 };
const PILLAR_AT_THE_LEFT_END = { z: 768, depth: 768, x: 240 };
const AISLE_ALONG_THE_FRONT: readonly [LatticePoint, LatticePoint] = [
  { x: 4160, z: 5760 },
  { x: 8960, z: 8000 },
];
const AISLE_DEPTH = { depth: 900 };

async function rowsOf(editor: EditorPage) {
  return (await editor.planRows()).map(({ rule, message }) => ({ rule, message }));
}

test("in a hand-laid venue with no crew aisle, a user's own model is out of reach when its table's only edges near it are on a wall and facing a public aisle, and back in reach once that aisle is the crew's", async ({
  page,
}) => {
  const boothFile = test.info().outputPath(BOOTH_FILE);
  await writeFile(boothFile, USER_BOOTH);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const booth = await editor.importModel(boothFile);
  expect(booth.status, booth.text).toBe("placeable");
  await editor.escape();
  await editor.goTo(PLAN_MIDDLE);
  await editor.chooseMode("plan");
  await page.locator('[data-action="new-plan"]').click();
  await editor.drawTable(...TABLE);
  await editor.placeAt(booth.item, BOOTH_ON_THE_FRONT_EDGE);
  await editor.escape();
  await editor.saved();
  await expect(page.locator(".layout-checks [data-unmeasured]")).toHaveCount(0);
  const onOpenFloor = await rowsOf(editor);

  await editor.addVenueItem("rooms", ROOM_FROM_THE_TABLES_BACK);
  await editor.addVenueItem("obstacles", PILLAR_AT_THE_LEFT_END);
  await editor.drawAisles([AISLE_ALONG_THE_FRONT]);
  await editor.editVenueItem("aisles", 0, AISLE_DEPTH, "public");
  await editor.saved();
  const walledIn = await rowsOf(editor);
  const [pose] = await editor.poses();
  await page.locator("details.layout-checks").first().scrollIntoViewIfNeeded();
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
        message: `${BOOTH_FILE} (on Table 1, ${(pose.x - 320 - TABLE[0].x) / 20} studs from the left and ${(pose.z - 320 - TABLE[0].z) / 20} studs from the back) is out of reach: part of it is more than 750 mm from every table edge you can stand at.`,
      },
    ],
    fromTheCrewAisle: [],
  });
});
