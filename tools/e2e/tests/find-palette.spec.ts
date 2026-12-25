import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage } from "./editor-page.ts";

const MY_TERRAIN_MODULE = fileURLToPath(
  new URL("../../../packages/import/test-data/terrain-module.ldr", import.meta.url),
);
const ORIGIN = { x: 0, z: 0 };
const KIND_SEPARATOR = " · ";

test("Ctrl K names a user's own imported file and its placed copy by the library's shelf for it, Your models, and an official set as a Set", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const mine = await editor.importModel(MY_TERRAIN_MODULE);
  expect(mine.status, mine.text).toBe("placeable");
  await editor.escape();
  await editor.placeAt(mine.item, ORIGIN);
  await editor.escape();

  await page.keyboard.press("Control+K");
  const find = page.getByRole("dialog", { name: "Find" });
  const kindOf = async (query: string, row: "item" | "placed", title: string): Promise<string> => {
    await find.locator(".cmdk-input").fill(query);
    const result = find.locator(`.cmdk-result[data-result^="${row}:"]`, { hasText: title }).first();
    const meta = (await result.locator(".cmdk-result-meta").textContent()) ?? "";
    return meta.split(KIND_SEPARATOR)[0] ?? "";
  };

  expect({
    mine: await kindOf("terrain-module", "item", "terrain-module.ldr"),
    placed: await kindOf("terrain-module", "placed", "terrain-module.ldr at stud"),
    set: await kindOf("Green Grocer", "item", "10185-1 Green Grocer"),
  }).toEqual({ mine: "Your models", placed: "Your models", set: "Set" });
});

test("picking a library part in Find while the showcase is on leaves the showcase, so the part can be placed", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await page.locator('.view-controls [data-action="toggle-showcase"]').click();
  await expect(editor.root).toHaveAttribute("data-showcase", "on");
  await page.keyboard.press("Control+K");
  const find = page.getByRole("dialog", { name: "Find" });
  await find.locator(".cmdk-input").fill("3001");

  await find.locator('.cmdk-result[data-result^="part:"]').first().click();

  await expect(editor.root).toHaveAttribute("data-showcase", "off");
});

test("a search no row matches in full lists the closest matches under their own heading, in the library and in Find, where the arrows move past the heading", async ({
  page,
}) => {
  await EditorPage.open(page);
  const query = "emerald night steam engine by lego";
  const palette = page.locator(".palette");
  await palette.locator(".palette-search").fill(query);
  const closest = palette.locator("[data-closest-matches]");
  await expect(closest.getByRole("heading", { name: "Closest matches" })).toBeVisible();
  await expect(palette.locator("[data-no-results]")).toBeVisible();
  await expect(closest.locator('li[data-highlighted="true"]')).toContainText("Emerald Night");

  await page.keyboard.press("Control+K");
  const find = page.getByRole("dialog", { name: "Find" });
  const input = find.locator(".cmdk-input");
  await input.fill(query);
  await expect(find.locator("[data-closest-matches]")).toHaveText("Closest matches");
  const picked = find.getByRole("option", { selected: true });
  await expect(picked).toContainText("Emerald Night");
  await input.press("ArrowDown");
  await expect(picked).toHaveAttribute("data-index", "1");
  await input.press("ArrowUp");
  await expect(picked).toContainText("Emerald Night");
});
