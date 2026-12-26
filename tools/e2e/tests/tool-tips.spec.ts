import { expect, test } from "@playwright/test";
import { EditorPage, startEmpty, TRACK_ITEM } from "./editor-page.ts";

test("each tool shows one short tip in the status bar the first time it is used, and never again", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const tip = page.locator("[data-tool-tip]:visible");
  await expect(tip).toContainText("Click a piece, or drag to box several.");

  await editor.choose(TRACK_ITEM);
  await expect(tip).toContainText("Drag to lay a run of track.");
  const tipBox = await tip.boundingBox();
  const sideBox = await page.locator(".side-panel").boundingBox();
  expect(
    tipBox &&
      sideBox &&
      tipBox.x >= sideBox.x &&
      tipBox.x + tipBox.width <= sideBox.x + sideBox.width,
  ).toBe(true);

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
    await expect(page.locator("[data-tool-tip]:visible")).toBeVisible();
    const clipped = await page.evaluate(() => {
      const footer = document.querySelector(".editor-footer")?.getBoundingClientRect();
      const parts = [
        ...document.querySelectorAll<HTMLElement>(
          ".tool-hud .tool-title, .side-panel .tool-first-tip-text, .tool-hints li, .status-legal-text, .status-legal a",
        ),
      ];
      return parts
        .filter((part) => {
          const box = part.getBoundingClientRect();
          const parent = part.parentElement?.getBoundingClientRect();
          const frame =
            part.closest(".editor-footer, .side-panel")?.getBoundingClientRect() ?? footer;
          return (
            frame === undefined ||
            parent === undefined ||
            part.scrollWidth > part.clientWidth + 1 ||
            box.top < frame.top ||
            box.bottom > frame.bottom ||
            box.right > frame.right ||
            box.right > parent.right + 0.5
          );
        })
        .map((part) => part.textContent ?? "");
    });
    expect(clipped).toEqual([]);
    await expect(page.locator(".status-legal-text")).toBeVisible();
    const legal = await page.locator(".status-legal").evaluate((element) => element.textContent);
    expect(legal).toMatch(/\. Credits/u);
    await expect(page.locator(".tool-hud .tool-hints li")).toHaveCount(3);
  });
});
