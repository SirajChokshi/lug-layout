import { expect, test } from "@playwright/test";
import { EditorPage, startEmpty, TRACK_ITEM } from "./editor-page.ts";

test("each tool shows one short tip in the status bar the first time it is used, and never again", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const tip = page.locator(".tool-hud [data-tool-tip]");
  await expect(tip).toContainText("Click a piece to select it");

  await editor.choose(TRACK_ITEM);
  await expect(tip).toContainText("Drag across the table to lay a run of track");
  const tipBox = await tip.boundingBox();
  const footerBox = await page.locator(".editor-footer").boundingBox();
  expect(tipBox && footerBox && tipBox.y >= footerBox.y).toBe(true);

  await tip.getByRole("button", { name: "Got it" }).click();
  await expect(tip).toHaveCount(0);

  await editor.escape();
  await expect(editor.root).toHaveAttribute("data-mode", "select");
  await expect(tip).toHaveCount(0);
  await editor.choose(TRACK_ITEM);
  await expect(tip).toHaveCount(0);

  await editor.reload();
  await startEmpty(page);
  await expect(editor.root).toHaveAttribute("data-mode", "select");
  await expect(tip).toHaveCount(0);
  await editor.choose(TRACK_ITEM);
  await expect(tip).toHaveCount(0);
});
