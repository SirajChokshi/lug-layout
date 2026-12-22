import { expect, test } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";

const COMPACT = { width: 1280, height: 800 };
const TOOLS = ["Select", "Draw track", "Measure", "Annotate"] as const;
const ANNOTATE_TOOLS = ["zone-tool", "label-tool", "ruler-tool"] as const;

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
  await toolbar.getByRole("button", { name: "Annotate", exact: true }).click();
  for (const action of ANNOTATE_TOOLS) {
    await expect(page.locator(`.menu-list [data-action="${action}"]`)).toHaveAccessibleName(/\S/u);
  }
});
