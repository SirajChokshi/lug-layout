import { expect, test, type Page } from "@playwright/test";
import { EditorPage, showDrawer } from "./editor-page.ts";

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 320, height: 568 };
const TABLET = { width: 768, height: 1024 };
const READY_TIMEOUT_MS = 150_000;
const ZOOM_FREE_PX = 16;
const TEXT_FIELDS =
  ".side-panel :is(select, textarea, input:is([type=text], [type=number], [type=date], :not([type])))";

async function openStarter(page: Page, starter: string): Promise<void> {
  await page.goto("/?api=webgl2&state=1");
  await page.locator(`.welcome [data-starter="${starter}"]`).tap({ timeout: READY_TIMEOUT_MS });
  await expect(page.locator(".welcome")).toHaveCount(0, { timeout: READY_TIMEOUT_MS });
  await expect(page.locator(".world-not-kept")).toBeVisible({ timeout: READY_TIMEOUT_MS });
}

async function tapCanvas(page: Page, share: { x: number; y: number }): Promise<void> {
  const size = page.viewportSize();
  if (!size) throw new Error("the page has no viewport");
  await page.touchscreen.tap(size.width * share.x, size.height * share.y);
}

async function chooseLabels(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Annotate", exact: true }).tap();
  await page.locator('.menu-list [data-action="label-tool"]').tap();
}

for (const viewport of [PHONE, TABLET]) {
  test.describe(`a ${viewport.width} px touchscreen`, () => {
    test.use({ viewport, isMobile: true, hasTouch: true });

    test(`a label placed by a tap at ${viewport.width} px takes the typed text, and tapping away keeps it`, async ({
      page,
    }) => {
      await EditorPage.open(page);
      await chooseLabels(page);
      await tapCanvas(page, { x: 0.48, y: 0.6 });
      const field = page.locator(".note-panel").getByLabel("Text", { exact: true });
      await expect(field).toBeFocused();
      await page.keyboard.type("Yard");
      await expect(field).toHaveValue("Yard");

      const drawer = page.locator('[data-action="toggle-side-drawer"]');
      if ((await drawer.count()) > 0) await drawer.tap();
      else await tapCanvas(page, { x: 0.48, y: 0.75 });
      await expect(page.locator(".note-texts text").first()).toHaveText("Yard");
    });
  });
}

test.describe("a phone", () => {
  test.use({ viewport: PHONE, isMobile: true, hasTouch: true });

  test("the side drawer folds away when it shows something on the canvas or arms a table tool, and its text fields are large enough that Safari doesn't zoom in", async ({
    page,
  }) => {
    await openStarter(page, "station-street");
    const editor = page.locator(".editor");
    await showDrawer(page, "toggle-side-drawer");
    const checks = page.locator("details.layout-checks");
    if (!(await checks.evaluate((element: HTMLDetailsElement) => element.open))) {
      await checks.locator(":scope > summary").tap();
    }
    await page.locator(".layout-checks .road-open-ends > summary").tap();
    await page.locator(".road-issues").getByRole("button", { name: "Show" }).first().tap();
    await expect.soft(editor).not.toHaveAttribute("data-drawer");

    await page.locator('[data-action="plan-mode"]').tap();
    await showDrawer(page, "toggle-side-drawer");
    await page.locator('[data-action="new-plan"]').tap();
    await expect(page.locator(".plan-panel")).toHaveAttribute("data-active-plan", /.+/u);
    await expect(editor).toHaveAttribute("data-drawer", "side");
    const small = await page
      .locator(TEXT_FIELDS)
      .evaluateAll(
        (fields, minPx) =>
          fields
            .filter((field) => parseFloat(getComputedStyle(field).fontSize) < minPx)
            .map((field) => field.getAttribute("name") ?? field.className),
        ZOOM_FREE_PX,
      );
    expect.soft(small).toEqual([]);

    await page.locator('.side-panel [data-action="view-plan"]').tap();
    await expect.soft(editor).not.toHaveAttribute("data-drawer");
    await showDrawer(page, "toggle-side-drawer");
    await page.locator('[data-action="draw-table"]').first().tap();
    await expect(editor).toHaveAttribute("data-mode", "table");
    await expect.soft(editor).not.toHaveAttribute("data-drawer");
    for (const tool of ["draw-aisles", "draw-table"]) {
      await showDrawer(page, "toggle-side-drawer");
      await page.locator(`[data-action="${tool}"]`).first().tap();
      await expect.soft(editor, `after ${tool}`).not.toHaveAttribute("data-drawer");
    }
  });

  test("a held tool shows its name without its key until the finger lifts", async ({ page }) => {
    await EditorPage.open(page);
    const measure = page.locator('.toolstrip [data-action="measure"]');
    const box = await measure.boundingBox();
    if (!box) throw new Error("the Measure button isn't laid out");
    const tip = measure.locator(".tool-tip");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
    });
    await expect(tip).toBeVisible();
    expect(await tip.innerText()).toBe("Measure");
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(tip).toBeHidden();
  });
});

test.describe("a 320 px phone", () => {
  test.use({ viewport: SMALL_PHONE, isMobile: true, hasTouch: true });

  test("the backup flag stays whole while the world saves, a notice spans the canvas, and tapping a hotbar picture picks it", async ({
    page,
  }) => {
    await openStarter(page, "train-loop");
    const notice = await page.locator(".toasts").boundingBox();
    expect.soft(notice?.width).toBeGreaterThan(SMALL_PHONE.width * 0.9);

    await page.evaluate(() => {
      const reach = { px: 0, saving: false };
      Object.assign(window, { flagReach: reach });
      const record = (): void => {
        const flag = document.querySelector(".world-not-kept .icon");
        if (flag) reach.px = Math.max(reach.px, flag.getBoundingClientRect().right);
        reach.saving ||= document.querySelector('.world-title[data-save="saving"]') !== null;
      };
      const menubar = document.querySelector(".menubar");
      if (!menubar) throw new Error("the editor has no menubar");
      new MutationObserver((changes) => {
        record();
        for (const change of changes) {
          if (
            change.oldValue === "saving" &&
            change.target instanceof Element &&
            change.target.matches(".world-title")
          ) {
            reach.saving = true;
          }
        }
      }).observe(menubar, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["data-save"],
        attributeOldValue: true,
      });
      const watch = (): void => {
        record();
        requestAnimationFrame(watch);
      };
      watch();
    });
    await showDrawer(page, "toggle-library");
    await page.locator('.palette [data-section="baseplates"] [data-item]').first().tap();
    await tapCanvas(page, { x: 0.5, y: 0.75 });
    const preview = page.getByRole("region", { name: "Placement preview" });
    const place = preview.getByRole("button", { name: "Place", exact: true });
    await expect(place).toBeEnabled();
    await place.tap();
    const slot = page.locator(".hotbar-slot").first();
    await expect(slot).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, "flagReach")))
      .toMatchObject({ saving: true });
    const reach = await page.evaluate(() => Reflect.get(window, "flagReach").px);
    expect
      .soft(reach)
      .toBeLessThanOrEqual(await page.locator(".menubar").evaluate((bar) => bar.clientWidth));

    await page.keyboard.press("Escape");
    await expect(slot).toHaveAttribute("aria-pressed", "false");
    const picture = await slot
      .locator(".hotbar-shape, .hotbar-sketch, img.palette-thumb")
      .boundingBox();
    if (!picture) throw new Error("the slot has no picture");
    await page.touchscreen.tap(picture.x + picture.width / 2, picture.y + picture.height / 2);
    await expect(slot).toHaveAttribute("aria-pressed", "true");
  });
});
