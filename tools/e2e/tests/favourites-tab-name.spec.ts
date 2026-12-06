import { expect, test } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";

test("the favourites tab appears once something is starred, named and counted like every other category tab", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.escape();
  const tabs = page.getByRole("tablist", { name: "Categories" });
  const search = page.locator(".palette-search");
  const favourites = page.locator('.palette-tab[data-filter="favorites"]');

  await expect(tabs.getByRole("tab", { name: "Track" })).toHaveCount(1);
  await expect(favourites).toHaveCount(0);

  await search.fill("3811");
  const star = page.locator(".palette-results .palette-star").first();
  await star.hover();
  await star.click();
  await expect(favourites.locator(".palette-tab-dot")).toBeVisible();
  await expect(favourites).toHaveAccessibleName("Favourites, 1 match");
  await expect(
    tabs.getByRole("tab", { name: /^Track, (?:no matches|[\d,]+ match(?:es)?)$/u }),
  ).toHaveCount(1);

  await search.fill("");
  await expect(favourites).toHaveAccessibleName("Favourites");
});
