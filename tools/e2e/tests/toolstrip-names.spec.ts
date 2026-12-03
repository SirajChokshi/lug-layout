import { expect, test } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";

const COMPACT = { width: 1280, height: 800 };
const TOOLS = ["Select", "Draw track", "Measure", "Zone", "Label", "Ruler"] as const;

test("every placement tool keeps its name in the compact layout, where the toolstrip hides its labels", async ({
  page,
}) => {
  await page.setViewportSize(COMPACT);
  await EditorPage.open(page);
  await expect(page.locator(".editor")).toHaveAttribute("data-layout", "compact");
  const toolbar = page.getByRole("toolbar", { name: "Placement tools" });

  for (const name of TOOLS) {
    await expect(toolbar.getByRole("button", { name, exact: true })).toBeVisible();
  }
  for (const button of await toolbar.getByRole("button").all()) {
    await expect(button).toHaveAccessibleName(/\S/u);
  }
});
