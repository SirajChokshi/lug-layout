import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { EditorPage, type LatticePoint } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const VIADUCT = fileURLToPath(
  new URL("../../../packages/test-fixtures/mils/my-viaduct-module.ldr", import.meta.url),
);
const ZOOM_OUT = 600;
const MODULE_AT: LatticePoint = { x: 0, z: 0 };
const UNDER_THE_DECK: LatticePoint = { x: 0, z: 0 };

async function selectedHeight(page: Page): Promise<string> {
  const height = page.locator('.selection-panel:not(.note-panel) output[aria-label="Height"]');
  if ((await height.count()) === 0) return "none";
  return ((await height.textContent()) ?? "").replace(/\s+/gu, " ").trim();
}

async function chooseLevel(page: Page, plates: number | null): Promise<void> {
  await page.getByRole("button", { name: "Levels" }).click();
  await page
    .locator(`[data-action="${plates === null ? "level-all" : `level-${plates}`}"]`)
    .click();
  await expect(page.locator(".menu-list")).toHaveCount(0);
}

test("in the 2D plan a level filter lets a click reach the track under a user's own viaduct module, and All levels brings back the whole stack", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(ZOOM_OUT);
  for (const z of [-640, 640]) await editor.placeAt(BASEPLATE, { x: 0, z });
  const module = await editor.importModel(VIADUCT);
  expect(module.status, module.text).toBe("placeable");
  await editor.placeAt(module.item, MODULE_AT);
  await editor.escape();
  await page.locator('[data-action="view-plan"]').click();
  await expect(page.locator(".view-controls")).toHaveAttribute("data-view", "plan");
  await editor.press("t");
  await editor.dragTrack({ x: 0, z: -900 }, { x: 0, z: 900 });
  await editor.escape();
  await editor.escape();
  const laid = (await editor.laidTrack()).filter((piece) => piece.yPlates === 0);
  expect(laid.length).toBeGreaterThan(0);

  const picked = async () => {
    const item = await editor.select(UNDER_THE_DECK);
    return { item, height: await selectedHeight(page) };
  };
  const unfiltered = await picked();
  await chooseLevel(page, 0);
  await expect(page.getByRole("button", { name: "Levels" })).toContainText("On the table");
  const onTable = await picked();
  await chooseLevel(page, null);
  await expect(page.getByRole("button", { name: "Levels" })).toContainText("All levels");
  const restored = await picked();

  expect(unfiltered.item).toBe(module.item);
  expect(onTable.item).toMatch(/^track-piece:/u);
  expect(onTable.height).toBe("0 plates");
  expect(restored).toEqual(unfiltered);
});
