import { expect, test } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";

test("the favourites tab is named with its count, as every other category tab is", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.escape();
  const tabs = page.getByRole("tablist", { name: "Categories" });
  const favourites = page.locator('.palette-tab[data-filter="favorites"]');

  await expect(favourites).toHaveAccessibleName("Favourites 0");
  await expect(tabs.getByRole("tab", { name: /^Track \d+$/u })).toHaveCount(1);

  await page.locator(".palette-search").fill("3811");
  const star = page.locator(".palette-results .palette-star").first();
  await star.hover();
  await star.click();
  await expect(favourites.locator(".palette-tab-count")).toHaveText("1");
  await expect(favourites).toHaveAccessibleName("Favourites 1");
});
