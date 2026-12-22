import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, byPosition, type Pose } from "./editor-page.ts";
import { libraryPart } from "./library-part.ts";

const BASEPLATE = "ldraw:3811@2";
const SIGNAL_MAST = libraryPart("4168");
const LIGHT_GREY = 7;
const BASE_AT = { x: 0, z: 0 };
const STAND_FACE_Z = -4;
const STAND_TOP_STUD_Y = 70;
const IMPORT_REF = /^import:[0-9a-f]{64}$/u;

function customSignalBase(): string {
  return [
    "0 Signal base built for the tipped part test: a train signal stand on a 1 x 4 plate",
    "0 Name: custom-signal-base.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 0 0 0 0 1 0 0 0 1 0 0 0 1 3710.dat",
    "1 7 0 -8 0 1 0 0 0 1 0 0 0 1 4169.dat",
    "",
  ].join("\n");
}

function byItem(a: Pose, b: Pose): number {
  return a.item < b.item ? -1 : a.item > b.item ? 1 : byPosition(a, b);
}

test("a train signal mast from the library, which lies along its length, tips upright onto the side studs of a stand in a custom signal base, and stays standing there after a reload", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(300);
  const baseFile = test.info().outputPath("custom-signal-base.ldr");
  await writeFile(baseFile, customSignalBase());
  await editor.placeAt(BASEPLATE, BASE_AT);
  await editor.escape();
  const base = await editor.importModel(baseFile);
  expect(base.status, base.text).toBe("placeable");
  await editor.clickAt(BASE_AT);
  await editor.escape();
  const box = (await editor.footprints()).find((footprint) => footprint.ref === base.item)?.box;
  if (!box) throw new Error("the placed signal base has no footprint");

  await editor.searchPalette(SIGNAL_MAST.number);
  const mast = await editor.pickLibraryPart(SIGNAL_MAST, LIGHT_GREY);
  expect(mast.status, mast.text).toBe("placeable");
  const centreX = (box.minX + box.maxX) / 2;
  const centreZ = (box.minZ + box.maxZ) / 2;
  const atStand = await editor.screenOfPoint(
    centreX,
    box.minY + STAND_TOP_STUD_Y,
    centreZ + STAND_FACE_Z,
  );
  await page.mouse.move(atStand.sx, atStand.sy);
  await expect
    .poll(
      async () => {
        const placement = await editor.hoverPlacement();
        return placement?.accepted === true && placement.joints > 0;
      },
      { message: "the held mast tips upright and seats on the stand's side studs" },
    )
    .toBe(true);
  const tipped = await page.locator("#edit-state").getAttribute("data-held-item");
  expect(tipped).toMatch(IMPORT_REF);
  expect(tipped).not.toBe(mast.item);
  expect(await editor.toolHud()).toContain("of custom-signal-base.ldr holds it");
  await page.mouse.click(atStand.sx, atStand.sy);
  await editor.escape();

  const placed = (await editor.poses()).toSorted(byItem);
  expect(placed.map((pose) => pose.item).toSorted()).toEqual(
    [BASEPLATE, base.item, tipped ?? ""].toSorted(),
  );
  await expect(page.locator(".world-name")).toHaveAttribute("data-save", "saved");
  const reopened = await EditorPage.open(page);
  await expect
    .poll(async () => (await reopened.poses()).toSorted(byItem), {
      timeout: 180_000,
      message: "the mast comes back standing in its stand",
    })
    .toEqual(placed);
});
