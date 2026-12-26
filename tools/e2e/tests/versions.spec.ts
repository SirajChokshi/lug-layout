import { expect, test, type Locator } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chooseFromFileMenu, EditorPage, STUD, TRACK_ITEM } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const STRAIGHT_LDU = 16 * STUD;
const SIGNAL_BOX_AT = { x: 2 * STRAIGHT_LDU, z: 20 * STUD };
const NEW_BASEPLATE_AT = { x: STRAIGHT_LDU, z: -40 * STUD };
const NUDGES = 6;

function mySignalBox(): string {
  return [
    "0 My signal box, a user's own model built from official parts",
    "0 Name: my-signal-box.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 7 0 0 0 1 0 0 0 1 0 0 0 1 3036.dat",
    "1 4 -20 -24 -40 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 -20 -48 -40 1 0 0 0 1 0 0 0 1 3003.dat",
    "1 1 20 -24 40 1 0 0 0 1 0 0 0 1 3003.dat",
    "",
  ].join("\n");
}

async function changes(legend: Locator) {
  return {
    added: await legend.getAttribute("data-added"),
    removed: await legend.getAttribute("data-removed"),
    moved: await legend.getAttribute("data-moved"),
  };
}

test("a named version compared in the 2D plan marks a user's own model moved, a track piece removed and a baseplate added, survives a reload, follows undo back to no change, Stop clears it, and the version opens as a new world", async ({
  page,
}) => {
  const file = test.info().outputPath("my-signal-box.ldr");
  await writeFile(file, mySignalBox());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const signalBox = await editor.importModel(file);
  expect(signalBox.status, signalBox.text).toBe("placeable");
  await page.locator('.view-controls [data-action="view-plan"]').click();
  await editor.zoom(400);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: 0, z: 0 }, { x: 4 * STRAIGHT_LDU, z: 0 });
  await editor.placeAt(signalBox.item, SIGNAL_BOX_AT);
  await editor.escape();

  await chooseFromFileMenu(page, "world-versions");
  const dialog = page.getByRole("dialog", { name: "Versions" });
  await dialog.getByLabel("Save this layout as").fill("BW 2027 v1");
  await dialog.getByRole("button", { name: "Save version" }).click();
  await expect(dialog.locator("[data-version]")).toHaveText([/^BW 2027 v1/u]);
  await dialog.getByRole("button", { name: /^Close/u }).click();

  expect(await editor.select(SIGNAL_BOX_AT)).toBe(signalBox.item);
  for (let nudge = 0; nudge < NUDGES; nudge++) await editor.press("ArrowRight");
  await editor.select({ x: STRAIGHT_LDU / 2, z: 0 });
  await editor.press("Delete");
  await editor.placeAt(BASEPLATE, NEW_BASEPLATE_AT);
  await editor.escape();
  await editor.saved();
  await editor.reload();
  await page.locator('.view-controls [data-action="view-plan"]').click();
  await page.locator('[data-action="fit-all"]').click();

  await chooseFromFileMenu(page, "world-versions");
  await dialog.locator("[data-version]").getByRole("button", { name: "Compare" }).click();
  await expect(dialog).toHaveCount(0);
  const legend = page.locator(".version-legend");
  await expect.poll(() => changes(legend)).toEqual({ added: "1", removed: "1", moved: "1" });

  await editor.select({ x: SIGNAL_BOX_AT.x + NUDGES * STUD, z: SIGNAL_BOX_AT.z });
  await editor.press("ArrowLeft");
  await expect.poll(() => changes(legend)).toEqual({ added: "1", removed: "1", moved: "1" });
  for (let nudge = 1; nudge < NUDGES; nudge++) await editor.press("ArrowLeft");
  await expect.poll(() => changes(legend)).toEqual({ added: "1", removed: "1", moved: "0" });
  for (let nudge = 0; nudge < NUDGES; nudge++) await editor.undo();
  await expect.poll(() => changes(legend)).toEqual({ added: "1", removed: "1", moved: "1" });

  await legend.getByRole("button", { name: "Stop" }).click();
  await expect(legend).toHaveCount(0);

  const browserDialogs: string[] = [];
  page.on("dialog", (native) => {
    browserDialogs.push(native.message());
    void native.dismiss();
  });
  const shownWorld = page.locator(".world-title-name");
  const world = await shownWorld.innerText();
  const worldId = await page.locator(".world-title").getAttribute("data-world-id");
  await chooseFromFileMenu(page, "world-versions");
  await dialog.getByRole("button", { name: "Open version BW 2027 v1 as a new world" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(shownWorld).toHaveText(`${world}, BW 2027 v1`);
  expect(await editor.select(SIGNAL_BOX_AT)).toBe(signalBox.item);
  await editor.escape();
  await chooseFromFileMenu(page, "open-world");
  await page.locator(`[data-world-row="${worldId}"]`).getByRole("button", { name: "Open" }).click();
  await expect(shownWorld).toHaveText(world);

  await chooseFromFileMenu(page, "world-versions");
  await dialog.getByRole("button", { name: "Delete version BW 2027 v1" }).click();
  const confirmation = page.getByRole("alertdialog", { name: 'Delete version "BW 2027 v1"?' });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "Delete" }).click();
  await expect(confirmation).toHaveCount(0);
  await expect(dialog.locator("[data-version]")).toHaveCount(0);
  expect(browserDialogs).toEqual([]);
});

const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);

test("comparing a version marks a user's own train set on the track as added and taken off as nothing once undone", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await page.locator('.view-controls [data-action="view-plan"]').click();
  await editor.zoom(400);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: 0, z: 0 }, { x: 6 * STRAIGHT_LDU, z: 0 });
  await editor.escape();
  const wagons = await editor.importModel(MY_WAGONS);
  expect(wagons.status, wagons.text).toBe("placeable");

  await chooseFromFileMenu(page, "world-versions");
  const dialog = page.getByRole("dialog", { name: "Versions" });
  await dialog.getByRole("button", { name: "Save version" }).click();
  await expect(dialog.locator("[data-version]")).toHaveCount(1);
  await dialog.locator("[data-version]").getByRole("button", { name: "Compare" }).click();
  const legend = page.locator(".version-legend");
  await expect.poll(() => changes(legend)).toEqual({ added: "0", removed: "0", moved: "0" });

  await editor.placeAt(wagons.item, { x: 3 * STRAIGHT_LDU, z: 0 });
  expect(await editor.trainsOnRails()).toBe(1);
  await editor.escape();
  await expect.poll(() => changes(legend)).toEqual({ added: "1", removed: "0", moved: "0" });

  await editor.undo();
  await expect.poll(() => changes(legend)).toEqual({ added: "0", removed: "0", moved: "0" });
});
