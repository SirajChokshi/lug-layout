import { expect, test, type Locator, type Page } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";

async function controlled(page: Page, search: Locator): Promise<string | null> {
  const id = await search.getAttribute("aria-controls");
  if (id === null) return null;
  return (await page.locator(`[id="${id}"]`).count()) > 0 ? id : `${id} (missing)`;
}

test("the library search names the results list it controls only while that list is shown", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.escape();
  const search = page.locator(".palette-search");

  const browsing = await controlled(page, search);
  await search.fill("3811");
  await expect(page.locator(".palette-results").first()).toBeVisible();
  const searching = await controlled(page, search);
  await search.fill("");
  const cleared = await controlled(page, search);

  expect({ browsing, searching, cleared }).toEqual({
    browsing: null,
    searching: "palette-results",
    cleared: null,
  });
});
