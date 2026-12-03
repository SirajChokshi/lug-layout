import { expect, test, type Locator, type Page } from "@playwright/test";

const PHONE = { width: 393, height: 852 };
const DESKTOP = { width: 1280, height: 800 };
const READY_TIMEOUT_MS = 150_000;

type Shown = (shown: Locator) => Promise<void>;

interface Pointer {
  readonly press: (target: Locator) => Promise<void>;
  readonly rest: (button: Locator) => Promise<void>;
}

const TOUCH: Pointer = {
  press: (target) => target.tap(),
  rest: async (button) => {
    await button.tap();
    await expect(button).toHaveAttribute("aria-pressed", "true");
  },
};

const MOUSE: Pointer = {
  press: (target) => target.click(),
  rest: (button) => button.hover(),
};

async function openStationStop(page: Page, pointer: Pointer): Promise<void> {
  await page.goto("/?api=webgl2");
  await expect(page.locator(".welcome")).toBeVisible({ timeout: READY_TIMEOUT_MS });
  await pointer.press(page.locator('.welcome [data-starter="station-stop"]'));
  await expect(page.locator(".welcome")).toHaveCount(0, { timeout: READY_TIMEOUT_MS });
}

async function pressInSidePanel(page: Page, pointer: Pointer, target: Locator): Promise<void> {
  const drawerToggle = page.locator('.toolstrip [data-action="toggle-side-drawer"]');
  const inDrawer = (await drawerToggle.count()) > 0;
  if (inDrawer) {
    await pointer.press(drawerToggle);
    await expect(drawerToggle).toHaveAttribute("aria-expanded", "true");
  }
  await pointer.press(target);
  if (inDrawer) {
    await pointer.press(drawerToggle);
    await expect(drawerToggle).toHaveAttribute("aria-expanded", "false");
  }
}

async function expectHints(page: Page, pointer: Pointer, shown: Shown): Promise<void> {
  await openStationStop(page, pointer);
  const measure = page.locator('.toolstrip [data-action="measure"]');
  await pointer.rest(measure);
  await shown(measure.locator(".tool-tip"));
  const hudHints = page.locator(".tool-hud .tool-hints");
  await expect(hudHints).toHaveCount(1);
  await shown(hudHints);
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog", { name: "Find" })).toBeVisible();
  const paletteKeys = page.locator(".cmdk-footer");
  await expect(paletteKeys).toHaveCount(1);
  await shown(paletteKeys);
  await page.keyboard.press("Escape");
  await pointer.press(page.locator('.mode-switch [data-action="play-mode"]'));
  await expect(page.locator(".editor")).toHaveAttribute("data-shell-mode", "play");
  const cab = page.locator("section.play-panel");
  await pressInSidePanel(page, pointer, cab.locator('[data-action="play"]'));
  await expect(cab).toHaveAttribute("data-play-status", "running");
  await expect(hudHints).toHaveCount(1);
  await shown(hudHints);
}

test.describe("a phone, by touch", () => {
  test.use({ viewport: PHONE, isMobile: true, hasTouch: true });
  test("hides a tapped tool's tip, the tool hints' clicks, drags and keys and the Find palette's keys, in Build and while a train runs", async ({
    page,
  }) => {
    await expectHints(page, TOUCH, (shown) => expect(shown).toBeHidden());
  });
});

test.describe("a desktop, by mouse", () => {
  test.use({ viewport: DESKTOP });
  test("shows a hovered tool's tip, the tool hints and the Find palette's keys, in Build and while a train runs", async ({
    page,
  }) => {
    await expectHints(page, MOUSE, (shown) => expect(shown).toBeVisible());
  });
});
