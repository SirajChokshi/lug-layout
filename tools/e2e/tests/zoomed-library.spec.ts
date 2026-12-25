import { expect, test } from "@playwright/test";
import { EditorPage, showDrawer } from "./editor-page.ts";

const SCREEN_1280_BY_1024_AT_400_PERCENT = { width: 320, height: 256 };
const SCREEN_1920_BY_1080_AT_400_PERCENT = { width: 480, height: 270 };
const EDGE_INSET_PX = 1;

function shownWhole(row: Element, inset: number): boolean {
  row.scrollIntoView({ block: "center" });
  const box = row.getBoundingClientRect();
  return [box.top + inset, box.bottom - inset].every((y) => {
    const hit = document.elementFromPoint(box.left + box.width / 2, y);
    return hit !== null && row.contains(hit);
  });
}

for (const viewport of [SCREEN_1280_BY_1024_AT_400_PERCENT, SCREEN_1920_BY_1080_AT_400_PERCENT]) {
  test.describe(`zoomed in until the window is ${viewport.width} by ${viewport.height}`, () => {
    test.use({ viewport });

    test("a whole library row shows between the search box and the Kits bar, and it can be picked", async ({
      page,
    }) => {
      await EditorPage.open(page);
      await showDrawer(page, "toggle-library");
      const row = page.locator('[data-section="baseplates"] .palette-row').first();
      await expect(row).toBeVisible();

      expect(await row.evaluate(shownWhole, EDGE_INSET_PX)).toBe(true);

      const part = row.locator(".palette-row-label");
      await part.click();
      await expect(part).toHaveAttribute("aria-pressed", "true");
    });
  });
}
