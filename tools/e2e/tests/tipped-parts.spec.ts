import { expect, test, type Page } from "@playwright/test";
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

async function standOnABaseplate(page: Page) {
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
  const atStand = await editor.screenOfPoint(
    (box.minX + box.maxX) / 2,
    box.minY + STAND_TOP_STUD_Y,
    (box.minZ + box.maxZ) / 2 + STAND_FACE_Z,
  );
  return { editor, base, atStand };
}

async function tippedFilesListed(editor: EditorPage, page: Page) {
  const inLibrary = (await editor.catalog()).filter((entry) => entry.label.includes("(tipped)"));
  await page.keyboard.press("Control+K");
  const find = page.getByRole("dialog", { name: "Find" });
  await find.locator(".cmdk-input").fill("tipped");
  const inFind = await find
    .locator('.cmdk-result[data-result^="item:"]', { hasText: "(tipped)" })
    .count();
  await page.keyboard.press("Escape");
  return { inLibrary: inLibrary.length, inFind };
}

function myMast(): string {
  return [
    "0 My signal mast",
    "0 Name: my-mast.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "1 7 0 0 0 1 0 0 0 1 0 0 0 1 4168.dat",
    "",
  ].join("\n");
}

async function holdMyMastOverTheStand(
  editor: EditorPage,
  page: Page,
  mast: string,
  atStand: { readonly sx: number; readonly sy: number },
): Promise<string | null> {
  await editor.choose(mast);
  await page.mouse.move(atStand.sx, atStand.sy);
  await expect
    .poll(
      async () => {
        const placement = await editor.hoverPlacement();
        return placement?.accepted === true && placement.joints > 0;
      },
      { message: "my held mast tips upright and seats on the stand's side studs" },
    )
    .toBe(true);
  const held = await page.locator("#edit-state").getAttribute("data-held-item");
  expect(held).toMatch(IMPORT_REF);
  expect(held).not.toBe(mast);
  return held;
}

function myMastWithALamp(): string {
  return [
    "0 My signal mast with a lamp on its end",
    "0 Name: my-mast-with-a-lamp.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "1 7 0 0 0 1 0 0 0 1 0 0 0 1 4168.dat",
    "1 36 150 8 0 1 0 0 0 1 0 0 0 1 6141.dat",
    "",
  ].join("\n");
}

function myTower(): string {
  return [
    "0 My tower of bricks",
    "0 Name: my-tower.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3004.dat",
    "1 4 0 24 0 1 0 0 0 1 0 0 0 1 3004.dat",
    "1 4 0 48 0 1 0 0 0 1 0 0 0 1 3004.dat",
    "",
  ].join("\n");
}

function myFence(): string {
  return [
    "0 My lattice fence",
    "0 Name: my-fence.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "1 15 0 0 0 1 0 0 0 1 0 0 0 1 3185.dat",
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
  expect(await editor.toolHud()).toContain("3 studs of custom-signal-base.ldr hold it");
  await page.mouse.click(atStand.sx, atStand.sy);
  await editor.escape();

  const placed = (await editor.poses()).toSorted(byItem);
  expect(placed.map((pose) => pose.item).toSorted()).toEqual(
    [BASEPLATE, base.item, tipped ?? ""].toSorted(),
  );
  await editor.saved();
  const reopened = await EditorPage.open(page);
  await expect
    .poll(async () => (await reopened.poses()).toSorted(byItem), {
      timeout: 180_000,
      message: "the mast comes back standing in its stand",
    })
    .toEqual(placed);
});

test("a tip of a builder's own mast file leaves no tipped file of its own in the library or Find after a reopen, whether the mast was only hovered, placed and undone, or placed, and redo brings the placed mast back, and the hotbar lists the mast itself", async ({
  page,
}) => {
  const { editor, atStand } = await standOnABaseplate(page);
  const mastFile = test.info().outputPath("my-mast.ldr");
  await writeFile(mastFile, myMast());
  const mast = await editor.importModel(mastFile);
  expect(mast.status, mast.text).toBe("placeable");
  await editor.escape();
  const none = { inLibrary: 0, inFind: 0 };
  const before = (await editor.poses()).map((pose) => pose.item).toSorted();

  await holdMyMastOverTheStand(editor, page, mast.item, atStand);
  await editor.escape();
  await editor.saved();
  await editor.reload();
  const afterHover = await tippedFilesListed(editor, page);

  await holdMyMastOverTheStand(editor, page, mast.item, atStand);
  await page.mouse.click(atStand.sx, atStand.sy);
  await editor.escape();
  const hotbarItems = await page
    .locator(".hotbar-slot[data-catalog-item]")
    .evaluateAll((slots) => slots.map((slot) => slot.getAttribute("data-catalog-item")));
  const placed = (await editor.poses()).toSorted(byItem);
  await editor.undo();
  const undone = (await editor.poses()).map((pose) => pose.item).toSorted();
  await editor.redo();
  const redone = (await editor.poses()).toSorted(byItem);
  await editor.undo();
  await editor.saved();
  await editor.reload();
  const afterUndo = await tippedFilesListed(editor, page);

  await holdMyMastOverTheStand(editor, page, mast.item, atStand);
  await page.mouse.click(atStand.sx, atStand.sy);
  await editor.escape();
  const placedAgain = (await editor.poses()).toSorted(byItem);
  await editor.saved();
  await editor.reload();
  const afterPlace = await tippedFilesListed(editor, page);
  const reopened = (await editor.poses()).toSorted(byItem);

  expect({ afterHover, afterUndo, afterPlace }).toEqual({
    afterHover: none,
    afterUndo: none,
    afterPlace: none,
  });
  expect(hotbarItems.toSorted()).toEqual([...before, mast.item].toSorted());
  expect(placed).toHaveLength(before.length + 1);
  expect(undone).toEqual(before);
  expect(redone).toEqual(placed);
  expect(reopened).toEqual(placedAgain);
});

test("a builder's own mast with a lamp built onto it tips upright onto the stand's side studs, while their own brick tower, built studs up, stays upright over the same studs", async ({
  page,
}) => {
  const { editor, atStand } = await standOnABaseplate(page);
  const mastFile = test.info().outputPath("my-mast-with-a-lamp.ldr");
  await writeFile(mastFile, myMastWithALamp());
  const mast = await editor.importModel(mastFile);
  expect(mast.status, mast.text).toBe("placeable");
  await holdMyMastOverTheStand(editor, page, mast.item, atStand);
  expect(await editor.toolHud()).toContain("3 studs of custom-signal-base.ldr hold it");
  await page.mouse.click(atStand.sx, atStand.sy);
  await editor.escape();
  expect(await editor.poses()).toHaveLength(3);
  await editor.undo();

  const towerFile = test.info().outputPath("my-tower.ldr");
  await writeFile(towerFile, myTower());
  const tower = await editor.importModel(towerFile);
  expect(tower.status, tower.text).toBe("placeable");
  await editor.choose(tower.item);
  await page.mouse.move(atStand.sx, atStand.sy);
  await expect
    .poll(async () => (await editor.hoverPlacement()) !== null, {
      message: "the held tower has a placement over the stand",
    })
    .toBe(true);
  await page.mouse.move(atStand.sx + 1, atStand.sy);
  await page.waitForTimeout(1_000);
  await expect(page.locator("#edit-state")).toHaveAttribute("data-held-item", tower.item);
  const inWorld = (await editor.catalog()).filter((entry) => entry.label.includes("(tipped)"));
  expect(inWorld).toEqual([]);
});

test("a builder's own lattice fence held over a baseplate stands on its studs wherever it is held, since lying flat its base would sink into the plate", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(300);
  await editor.placeAt(BASEPLATE, BASE_AT);
  await editor.escape();
  const fenceFile = test.info().outputPath("my-fence.ldr");
  await writeFile(fenceFile, myFence());
  const fence = await editor.importModel(fenceFile);
  expect(fence.status, fence.text).toBe("placeable");
  await editor.choose(fence.item);

  for (const [x, z] of [
    [0, 0],
    [45, 30],
    [-85, 60],
    [110, -70],
    [-140, -120],
    [200, 150],
  ] as const) {
    const at = await editor.screenOfPoint(x, 0, z);
    await page.mouse.move(at.sx, at.sy);
    await expect
      .poll(
        async () => {
          const placement = await editor.hoverPlacement();
          const held = await page.locator("#edit-state").getAttribute("data-held-item");
          return placement?.accepted === true && placement.joints > 0 && held === fence.item;
        },
        { message: `my fence stands on the baseplate's studs at ${x}, ${z}` },
      )
      .toBe(true);
  }
});
