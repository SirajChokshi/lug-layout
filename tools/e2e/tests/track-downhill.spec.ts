import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const ROAD = "ldraw:44336p04@72";
const VIADUCT_PLATES = 6;
const DESCENT_PIECES = 6;
const DRAG_STEPS = 12;
const MY_VIADUCT = `0 My viaduct
0 Name: my-viaduct.ldr
0 Author: A Builder
0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt
1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat
1 7 -200 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat
1 7 -200 -48 0 0 0 1 0 1 0 -1 0 0 3001.dat
1 7 200 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat
1 7 200 -48 0 0 0 1 0 1 0 -1 0 0 3001.dat
1 16 -160 -56 0 1 0 0 0 1 0 0 0 1 74746.dat
1 16 160 -56 0 1 0 0 0 1 0 0 0 1 74746.dat
`;

async function settled(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

async function pierCount(editor: EditorPage, viaduct: string): Promise<number> {
  return (await editor.poses()).filter((p) => p.item.startsWith("import:") && p.item !== viaduct)
    .length;
}

test("a user's own raised viaduct comes back down to the table from both raised ends on held piers, by Next piece and by a drag, while the track tool still draws at the viaduct's height", async ({
  page,
}, testInfo) => {
  const file = testInfo.outputPath("my-viaduct.ldr");
  await writeFile(file, MY_VIADUCT);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await page.locator('[data-action="view-plan"]').click();
  await editor.goTo({ x: 960, z: 320 });
  await editor.zoom(500);
  for (const x of [960, 2240]) await editor.placeAt(BASEPLATE, { x, z: 320 });
  await editor.placeAt(ROAD, { x: 1600, z: 320 });
  for (const x of [-320, -960, -1600]) await editor.placeAt(BASEPLATE, { x, z: 320 });
  await editor.escape();
  const model = await editor.importModel(file);
  expect(model.status, model.text).toBe("placeable");
  await editor.placeAt(model.item, { x: 320, z: 320 });
  await editor.escape();
  const a = await editor.screenOf({ x: 960, z: 0 });
  const b = await editor.screenOf({ x: 1600, z: 0 });
  const c = await editor.screenOf({ x: 960, z: 320 });
  const scale = (b.sx - a.sx) / 640;
  const at = (x: number, z: number) => ({
    sx: a.sx + (x - 960) * scale,
    sy: a.sy + (z * (c.sy - a.sy)) / 320,
  });
  const height = page.locator(".track-height-panel");
  await editor.press("t");
  await page.getByRole("button", { name: "1 plate a piece" }).click();
  for (let i = 0; i < VIADUCT_PLATES; i++) await editor.press("PageUp");
  await expect(height).toHaveAttribute("data-drawing-plates", String(VIADUCT_PLATES));

  const east = at(640, 320);
  await page.mouse.move(east.sx, east.sy);
  const choice = page.getByRole("button", { name: "Down to the table" });
  await expect(choice).toHaveCount(1);
  await choice.click();
  await expect(page.locator(".track-extend")).toHaveAttribute("data-choice", "descent");
  await page.mouse.move(east.sx, east.sy);
  await settled(page);
  await editor.press("Enter");
  await expect
    .poll(async () => (await editor.trackEnds()).map((end) => end.yPlates).toSorted())
    .toEqual([0, VIADUCT_PLATES]);
  await expect.poll(() => pierCount(editor, model.item)).toBe(DESCENT_PIECES - 1);
  await expect(height).toHaveAttribute("data-drawing-plates", "0");

  await editor.press("Escape");
  for (let i = 0; i < VIADUCT_PLATES; i++) await editor.press("PageUp");
  await expect(height).toHaveAttribute("data-drawing-plates", String(VIADUCT_PLATES));
  const west = at(0, 320);
  await page.mouse.move(west.sx, west.sy);
  await settled(page);
  await page.mouse.down();
  const far = at(-2000, 320);
  for (let s = 1; s <= DRAG_STEPS; s++) {
    await page.mouse.move(west.sx + ((far.sx - west.sx) * s) / DRAG_STEPS, west.sy);
  }
  await expect(page.locator(".tool-hud")).toContainText("down to the table");
  await editor.press("End");
  await expect(height).toHaveAttribute("data-drawing-plates", "0");
  await settled(page);
  await page.mouse.up();

  await expect
    .poll(async () => (await editor.trackEnds()).map((end) => end.yPlates))
    .toEqual([0, 0]);
  await expect(height).not.toHaveAttribute("data-placing-piers", "true");
  await expect.poll(() => pierCount(editor, model.item)).toBe(2 * (DESCENT_PIECES - 1));
  expect(await editor.unsupportedTrack()).toBe(0);
});
