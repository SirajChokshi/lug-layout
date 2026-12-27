import { expect, test } from "@playwright/test";
import { EditorPage, startEmpty, TRACK_ITEM } from "./editor-page.ts";

function sidePanelStop(): { readonly name: string; readonly coveredPx: number } | null {
  const focused = document.activeElement;
  const tip = document.querySelector(".side-panel [data-tool-tip]");
  if (!focused?.closest(".side-panel") || tip === null) return null;
  const name = focused.getAttribute("aria-label") ?? focused.textContent ?? "";
  if (tip.contains(focused)) return { name, coveredPx: 0 };
  const control = focused.getBoundingClientRect();
  const over = tip.getBoundingClientRect();
  const coveredPx = Math.min(control.bottom, over.bottom) - Math.max(control.top, over.top);
  return { name, coveredPx: Math.max(0, Math.round(coveredPx)) };
}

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

test.describe("at 1280×720", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test("Tab through the side panel in Plan never leaves the focused control behind the tip", async ({
    page,
  }) => {
    const editor = await EditorPage.openStarter(page, "train-loop");
    await editor.chooseMode("plan");
    await page.locator('[data-action="check-layout"]').click();
    await expect(page.locator(".side-panel [data-tool-tip]")).toBeVisible();
    await page.locator(".side-panel summary:visible").first().focus();
    const covered: string[] = [];
    let stops = 0;
    for (
      let stop = await page.evaluate(sidePanelStop);
      stop !== null;
      stop = await page.evaluate(sidePanelStop)
    ) {
      stops++;
      if (stop.coveredPx > 0) covered.push(`${stop.name} is ${stop.coveredPx} px behind the tip`);
      await page.keyboard.press("Tab");
    }
    expect(stops).toBeGreaterThan(1);
    expect(covered).toEqual([]);
  });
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
