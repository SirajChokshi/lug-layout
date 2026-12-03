import { expect, test, type Page } from "@playwright/test";
import { startEmpty } from "./editor-page.ts";

const PHONE = { width: 393, height: 852 };
const PHONE_PIXEL_RATIO = 3;
const READY_TIMEOUT_MS = 150_000;

async function sceneDevicePixelsPerCssPixel(page: Page): Promise<number> {
  await page.goto("/?api=webgl2");
  await expect(page.locator(".editor")).toHaveAttribute("data-status", "ready", {
    timeout: READY_TIMEOUT_MS,
  });
  await startEmpty(page);
  return page
    .locator("canvas.scene")
    .evaluate((canvas: HTMLCanvasElement) => canvas.width / canvas.clientWidth);
}

test.describe("a touch screen at 3 device pixels per CSS pixel", () => {
  test.use({
    viewport: PHONE,
    deviceScaleFactor: PHONE_PIXEL_RATIO,
    isMobile: true,
    hasTouch: true,
  });
  test("draws the scene at 2 device pixels per CSS pixel", async ({ page }) => {
    expect(await sceneDevicePixelsPerCssPixel(page)).toBe(2);
  });
});

test.describe("a mouse at 3 device pixels per CSS pixel", () => {
  test.use({ viewport: PHONE, deviceScaleFactor: PHONE_PIXEL_RATIO });
  test("draws the scene at the screen's own 3", async ({ page }) => {
    expect(await sceneDevicePixelsPerCssPixel(page)).toBe(PHONE_PIXEL_RATIO);
  });
});
