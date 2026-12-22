import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, STUD } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const COTTAGE_FILE = "my-cottage.ldr";
const COTTAGE = [
  `0 ${COTTAGE_FILE}, a user's own cottage of official parts on a 6 x 8 plate`,
  `0 Name: ${COTTAGE_FILE}`,
  "0 Author: lug-layout e2e",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3036.dat",
  "1 15 -20 -24 -40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 -20 -24 40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 -20 -48 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "",
].join("\n");

test("the Selection panel's Layer row moves a user's own model to another layer, and Remove layer refuses that layer until it's empty", async ({
  page,
}) => {
  const cottageFile = test.info().outputPath(COTTAGE_FILE);
  await writeFile(cottageFile, COTTAGE);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const cottage = await editor.importModel(cottageFile);
  expect(cottage.status, cottage.text).toBe("placeable");
  await editor.escape();
  await editor.zoom(400);
  await editor.placeAt(BASEPLATE, { x: 0, z: 0 });
  await editor.placeAt(cottage.item, { x: 0, z: 0 });
  const before = await editor.poses();

  const layers = page.locator(".layers-panel");
  await layers.locator("summary").click();
  await expect(layers.getByLabel("Layer to remove")).toHaveCount(0);
  await layers.getByRole("button", { name: "Add a layer" }).click();
  await page.getByRole("menuitem", { name: "Parts layer" }).click();
  await page.keyboard.type("Scenery");
  await page.keyboard.press("Enter");
  await expect(layers.locator(".layer-row[data-current] .layer-name")).toHaveText("Scenery");

  expect(await editor.select({ x: 0, z: 0 })).toBe(cottage.item);
  const field = page.locator('[data-field="selection-layer"]');
  await expect(field.locator("option:checked")).toHaveText("Parts");
  await field.selectOption({ label: "Scenery" });
  await expect(field.locator("option:checked")).toHaveText("Scenery");
  expect(await editor.poses()).toEqual(before);

  await layers.getByRole("button", { name: "Show Scenery" }).click();
  expect(await editor.select({ x: 0, z: 0 })).toBe(BASEPLATE);
  await layers.getByRole("button", { name: "Show Scenery" }).click();

  await layers.getByLabel("Layer to remove").selectOption({ label: "Scenery" });
  await layers.locator('[data-action="remove-layer"]').click();
  await expect(layers.getByRole("alert")).toHaveText(
    '"Scenery": holds 1 model; move them to another layer or delete them first',
  );

  expect(await editor.select({ x: 2 * STUD, z: 0 })).toBe(cottage.item);
  await field.selectOption({ label: "Parts" });
  await layers.locator('[data-action="remove-layer"]').click();
  await expect(layers.locator(".layer-name", { hasText: "Scenery" })).toHaveCount(0);
  await expect(field).toHaveCount(0);

  await editor.press("Control+z");
  await expect(layers.locator(".layer-name", { hasText: "Scenery" })).toHaveCount(1);
  expect(await editor.poses()).toEqual(before);
});
