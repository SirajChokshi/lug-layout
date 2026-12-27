import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  EditorPage,
  TRACK_ITEM,
  curveFarthestFrom,
  nearestLattice,
  type LatticePoint,
} from "./editor-page.ts";

const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);
const COTTAGE_AT: LatticePoint = { x: 0, z: 800 };
const PART_AT: LatticePoint = { x: 300, z: 800 };
const PASTE_AT: LatticePoint = { x: 3200, z: 200 };

function customCottage(): string {
  return [
    "0 Custom cottage built for the copy and paste test",
    "0 Name: custom-cottage.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
    "1 15 -40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 15 40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 15 -40 -24 60 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 15 40 -24 60 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 -40 -48 -60 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 40 -48 60 1 0 0 0 1 0 0 0 1 3001.dat",
    "",
  ].join("\n");
}

function ownBrick(): string {
  return [
    "0 One brick of my own",
    "0 Name: my-brick.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 1 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "",
  ].join("\n");
}

test("a copied group of a user's parts, track and model brings its train along and stays a group of its own where it is pasted", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath("custom-cottage.ldr");
  await writeFile(file, customCottage());
  const cottage = await editor.importModel(file);
  expect(cottage.status, cottage.text).toBe("placeable");
  const wagons = await editor.importModel(MY_WAGONS);
  expect(wagons.status, wagons.text).toBe("placeable");
  const brick = test.info().outputPath("my-brick.ldr");
  await writeFile(brick, ownBrick());
  const part = await editor.importModel(brick);
  expect(part.status, part.text).toBe("placeable");
  await editor.chooseMode("plan");
  await editor.zoom(900);

  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -400, z: 0 }, { x: 400, z: 0 });
  const ends = await editor.trackEnds();
  const east = ends.find((end) => end.heading === 0);
  const west = ends.find((end) => end.heading === 8);
  if (!east || !west) throw new Error(`a straight run has two ends: ${JSON.stringify(ends)}`);
  expect((await editor.dragTrack(nearestLattice(east), nearestLattice(west))).openEnds).toBe(0);
  await editor.escape();
  await editor.placeAt(wagons.item, curveFarthestFrom(await editor.trackRoutes(), []));
  await editor.escape();
  await editor.placeAt(cottage.item, COTTAGE_AT);
  await editor.placeAt(part.item, PART_AT);
  await editor.escape();
  await editor.escape();
  await expect.poll(() => editor.trainsOnRails()).toBe(1);
  const before = await editor.poses();
  expect(before.map((pose) => pose.item).toSorted()).toEqual([cottage.item, part.item].toSorted());
  const trackBefore = (await editor.laidTrack()).length;

  await editor.press("Control+a");
  await editor.press("Control+g");
  const panel = page.locator(".selection-panel");
  await expect(panel).toContainText('Group "Group 1"');
  const grouped = await editor.selectionCount();
  await editor.press("Control+c");
  await expect(page.locator(".tool-hud")).toContainText(`Copied ${grouped + 1}`);

  const target = await editor.screenOf(PASTE_AT);
  await page.mouse.move(target.sx, target.sy);
  await editor.press("Control+v");
  await expect(editor.root).toHaveAttribute("data-gesture", "paste");
  await expect(page.locator(".tool-hud")).toContainText("1 train");
  await page.mouse.move(target.sx + 1, target.sy);
  await page.mouse.click(target.sx, target.sy);
  await expect(editor.root).not.toHaveAttribute("data-gesture", "paste");

  await expect.poll(() => editor.trainsOnRails()).toBe(2);
  expect(await editor.poses()).toHaveLength(before.length * 2);
  expect(await editor.laidTrack()).toHaveLength(trackBefore * 2);
  await expect(panel).toContainText(/Group "Group 1"/u);

  await editor.escape();
  const pastedCottage = (await editor.poses()).find(
    (pose) => pose.item === cottage.item && (pose.x !== COTTAGE_AT.x || pose.z !== COTTAGE_AT.z),
  );
  if (!pastedCottage) throw new Error("the cottage was not pasted");
  await editor.clickAt(pastedCottage);
  expect(await editor.selectionCount()).toBe(grouped);
  await editor.clickAt(COTTAGE_AT);
  expect(await editor.selectionCount()).toBe(grouped);

  await editor.undo();
  await expect.poll(() => editor.trainsOnRails()).toBe(1);
  expect(await editor.poses()).toEqual(before);
  await editor.redo();
  await expect.poll(() => editor.trainsOnRails()).toBe(2);
});
