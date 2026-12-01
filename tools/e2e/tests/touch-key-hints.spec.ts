import { expect, test, type Locator, type Page } from "@playwright/test";
import { chooseShellMode } from "./editor-page.ts";

const PHONE = { width: 393, height: 852 };
const DESKTOP = { width: 1280, height: 800 };
const READY_TIMEOUT_MS = 150_000;

type Shown = (hints: Locator) => Promise<void>;

async function openStationStop(page: Page): Promise<void> {
  await page.goto("/?api=webgl2");
  await expect(page.locator(".welcome")).toBeVisible({ timeout: READY_TIMEOUT_MS });
  await page.locator('.welcome [data-starter="station-stop"]').click();
  await expect(page.locator(".welcome")).toHaveCount(0, { timeout: READY_TIMEOUT_MS });
}

async function expectHints(page: Page, shown: Shown): Promise<void> {
  await openStationStop(page);
  const hudHints = page.locator(".tool-hud .tool-hints");
  await expect(hudHints).toHaveCount(1);
  await shown(hudHints);
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog", { name: "Find" })).toBeVisible();
  const paletteKeys = page.locator(".cmdk-footer");
  await expect(paletteKeys).toHaveCount(1);
  await shown(paletteKeys);
  await page.keyboard.press("Escape");
  await chooseShellMode(page, "play");
  const cab = page.locator("section.play-panel");
  await cab.locator('[data-action="play"]').click();
  await expect(cab).toHaveAttribute("data-play-status", "running");
  await expect(hudHints).toHaveCount(1);
  await shown(hudHints);
}

test.describe("a phone, by touch", () => {
  test.use({ viewport: PHONE, isMobile: true, hasTouch: true });
  test("hides the tool hints' clicks, drags and keys and the Find palette's keys, in Build and while a train runs", async ({
    page,
  }) => {
    await expectHints(page, (hints) => expect(hints).toBeHidden());
  });
});

test.describe("a desktop, by mouse", () => {
  test.use({ viewport: DESKTOP });
  test("shows the tool hints and the Find palette's keys, in Build and while a train runs", async ({
    page,
  }) => {
    await expectHints(page, (hints) => expect(hints).toBeVisible());
  });
});
