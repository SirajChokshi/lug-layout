import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage } from "./editor-page.ts";

function customHouse(): string {
  return [
    "0 FILE my-house.ldr",
    "0 my-house.ldr",
    "0 Name: my-house.ldr",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 walls and floor.ldr",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 furniture.ldr",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 roof.ldr",
    "0 NOFILE",
    "0 FILE walls and floor.ldr",
    "0 walls and floor.ldr",
    "0 Name: walls and floor.ldr",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 41539.dat",
    "1 15 -40 -24 -70 1 0 0 0 1 0 0 0 1 3010.dat",
    "1 15 40 -24 -70 1 0 0 0 1 0 0 0 1 3010.dat",
    "1 15 -40 -24 70 1 0 0 0 1 0 0 0 1 3010.dat",
    "1 15 40 -24 70 1 0 0 0 1 0 0 0 1 3010.dat",
    "1 15 -70 -24 0 0 0 1 0 1 0 -1 0 0 3009.dat",
    "1 15 70 -24 0 0 0 1 0 1 0 -1 0 0 3009.dat",
    "1 4 -40 -48 -70 1 0 0 0 1 0 0 0 1 3010.dat",
    "1 4 40 -48 -70 1 0 0 0 1 0 0 0 1 3010.dat",
    "1 4 -40 -48 70 1 0 0 0 1 0 0 0 1 3010.dat",
    "1 4 40 -48 70 1 0 0 0 1 0 0 0 1 3010.dat",
    "1 4 -70 -48 0 0 0 1 0 1 0 -1 0 0 3009.dat",
    "1 4 70 -48 0 0 0 1 0 1 0 -1 0 0 3009.dat",
    "1 15 -40 -72 -70 1 0 0 0 1 0 0 0 1 3010.dat",
    "1 15 40 -72 -70 1 0 0 0 1 0 0 0 1 3010.dat",
    "1 15 -40 -72 70 1 0 0 0 1 0 0 0 1 3010.dat",
    "1 15 40 -72 70 1 0 0 0 1 0 0 0 1 3010.dat",
    "1 15 -70 -72 0 0 0 1 0 1 0 -1 0 0 3009.dat",
    "1 15 70 -72 0 0 0 1 0 1 0 -1 0 0 3009.dat",
    "1 4 -40 -96 -70 1 0 0 0 1 0 0 0 1 3010.dat",
    "1 4 40 -96 -70 1 0 0 0 1 0 0 0 1 3010.dat",
    "1 4 -40 -96 70 1 0 0 0 1 0 0 0 1 3010.dat",
    "1 4 40 -96 70 1 0 0 0 1 0 0 0 1 3010.dat",
    "1 4 -70 -96 0 0 0 1 0 1 0 -1 0 0 3009.dat",
    "1 4 70 -96 0 0 0 1 0 1 0 -1 0 0 3009.dat",
    "0 NOFILE",
    "0 FILE furniture.ldr",
    "0 furniture.ldr",
    "0 Name: furniture.ldr",
    "1 14 -20 -24 0 1 0 0 0 1 0 0 0 1 3003.dat",
    "1 14 -20 -32 0 1 0 0 0 1 0 0 0 1 3022.dat",
    "1 1 30 -24 -20 1 0 0 0 1 0 0 0 1 3005.dat",
    "1 1 30 -48 -20 1 0 0 0 1 0 0 0 1 3005.dat",
    "1 25 20 -24 30 1 0 0 0 1 0 0 0 1 3004.dat",
    "0 NOFILE",
    "0 FILE roof.ldr",
    "0 roof.ldr",
    "0 Name: roof.ldr",
    "1 0 0 -104 0 1 0 0 0 1 0 0 0 1 41539.dat",
    "1 4 50 -128 -50 1 0 0 0 1 0 0 0 1 3005.dat",
    "0 NOFILE",
    "",
  ].join("\n");
}

test("a builder looks inside a custom house and shows all its pieces again without changing the saved layout or parts list", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(500);
  const file = test.info().outputPath("my-house.mpd");
  await writeFile(file, customHouse());
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.clickAt({ x: 0, z: 0 });
  await editor.escape();
  await editor.waitForFarTierAndMeshesSettled();
  await editor.saved();
  const poses = await editor.poses();
  const box = (await editor.footprints())[0]?.box;
  if (!box) throw new Error("the custom house was not placed");
  const top = await editor.topFaceCentre(box);
  await page.mouse.click(top.sx, top.sy);

  await editor.chooseMode("plan");
  const parts = page.locator('[aria-label="Parts list"]');
  await expect(parts).toHaveAttribute("data-parts-list", "current");
  const count = await parts.locator("[data-parts-glance]").getAttribute("data-parts-glance");
  expect(count).toBe("32");
  await editor.chooseMode("build");

  await page.locator('[data-action="look-inside"]').click();
  const restore = page.getByRole("button", { name: "Show all pieces" });
  await expect(restore).toBeVisible();
  expect(await editor.poses()).toEqual(poses);
  await editor.saved();

  await editor.chooseMode("plan");
  await expect(parts).toHaveAttribute("data-parts-list", "current");
  await expect(parts.locator("[data-parts-glance]")).toHaveAttribute("data-parts-glance", "32");
  await editor.chooseMode("build");

  await restore.click();
  await expect(restore).toHaveCount(0);
  expect(await editor.poses()).toEqual(poses);

  await page.locator('[data-action="look-inside"]').click();
  await expect(restore).toBeVisible();
  await editor.saved();
  await editor.reload();
  await expect.poll(() => editor.poses()).toEqual(poses);
  await expect(restore).toHaveCount(0);
});
