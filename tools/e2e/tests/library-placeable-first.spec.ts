import { expect, test } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";

const UNPLACEABLE_ROW = '[data-modelled="false"], [data-unplaceable]';

for (const query of ["scorpio", "revolving"]) {
  test(`library search for "${query}" lists what a builder can place above what it can't, and says so before a pick`, async ({
    page,
  }) => {
    const editor = await EditorPage.open(page);
    await editor.searchPalette(query);
    await expect(page.locator(".palette-ranked")).toHaveAttribute("data-omr-status", "ready");
    const rows = await page.locator(".palette-ranked .palette-results > li").evaluateAll(
      (items, selector) =>
        items.map((item) => ({
          placeable: !item.matches(selector),
          told:
            item.matches('[data-modelled="false"]') ||
            item.querySelector(".library-refused, .palette-unplaceable-reason") !== null,
        })),
      UNPLACEABLE_ROW,
    );
    const firstUnplaceable = rows.findIndex((row) => !row.placeable);
    expect(firstUnplaceable).toBeGreaterThan(0);
    expect(rows.slice(firstUnplaceable).some((row) => row.placeable)).toBe(false);
    expect(rows.slice(firstUnplaceable).every((row) => row.told)).toBe(true);
  });
}
