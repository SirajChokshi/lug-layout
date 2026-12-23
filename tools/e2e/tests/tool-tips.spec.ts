import { expect, test } from "@playwright/test";
import { EditorPage, startEmpty, TRACK_ITEM } from "./editor-page.ts";

test("each tool shows one short tip in the status bar the first time it is used, and never again", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const tip = page.locator(".tool-hud [data-tool-tip]");
  await expect(tip).toContainText("Click a piece, or drag to box several.");

  await editor.choose(TRACK_ITEM);
  await expect(tip).toContainText("Drag to lay a run of track.");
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

test.describe("at 1024×768", () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test("the Draw track tip, the tool's name and all its key hints stay readable together", async ({
    page,
  }) => {
    const editor = await EditorPage.open(page);
    await editor.choose(TRACK_ITEM);
    await expect(page.locator(".tool-hud [data-tool-tip]")).toBeVisible();
    const clipped = await page.evaluate(() => {
      const hudElement = document.querySelector(".tool-hud");
      const hud = hudElement?.getBoundingClientRect();
      const parts = [
        ...document.querySelectorAll<HTMLElement>(
          ".tool-hud .tool-title, .tool-first-tip-text, .tool-hints li, .status-legal a",
        ),
      ];
      return parts
        .filter((part) => {
          const box = part.getBoundingClientRect();
          const footer = document.querySelector(".editor-footer")?.getBoundingClientRect();
          return (
            hud === undefined ||
            footer === undefined ||
            box.top < footer.top ||
            box.bottom > footer.bottom ||
            box.right > footer.right ||
            (hudElement?.contains(part) === true &&
              box.right > (part.parentElement?.getBoundingClientRect().right ?? 0) + 0.5)
          );
        })
        .map((part) => part.textContent ?? "");
    });
    expect(clipped).toEqual([]);
    await expect(page.locator(".tool-hud .tool-hints li")).toHaveCount(3);
  });
});
