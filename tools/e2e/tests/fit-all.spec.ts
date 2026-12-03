import { expect, test, type Locator, type Page } from "@playwright/test";
import { chooseShellMode } from "./editor-page.ts";

const READY_TIMEOUT_MS = 150_000;
const THROTTLE_PRESSES = 3;
const TRAIN_RUNS_MS = 2_000;

async function settled(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

async function restingView(page: Page, camera: Locator): Promise<string> {
  let view = "";
  await expect
    .poll(async () => {
      const before = view;
      await settled(page);
      view = (await camera.textContent()) ?? "";
      return before !== "" && view === before;
    })
    .toBe(true);
  return view;
}

test("Fit all while a train runs stops following it, so the whole layout stays framed as the train goes round, and ticking Follow follows again", async ({
  page,
}) => {
  await page.goto("/?api=webgl2&state=1");
  const editor = page.locator(".editor");
  await expect(editor).toHaveAttribute("data-status", "ready", { timeout: READY_TIMEOUT_MS });
  await page.locator('.welcome [data-starter="station-stop"]').click();
  await expect(page.locator(".welcome")).toHaveCount(0, { timeout: READY_TIMEOUT_MS });
  await chooseShellMode(page, "play");
  const cab = page.locator("section.play-panel");
  await cab.locator('[data-action="play"]').click();
  await expect(cab).toHaveAttribute("data-play-status", "running");
  for (let press = 0; press < THROTTLE_PRESSES; press++) await page.keyboard.press("]");
  await expect.poll(async () => Number(await cab.getAttribute("data-speed"))).toBeGreaterThan(0);
  const follow = cab.locator(".play-follow input");
  await expect(follow).toBeChecked();
  const camera = page.locator("#camera-state");

  await page.locator('[data-action="fit-all"]').click();
  await expect(follow).not.toBeChecked();
  const framed = await restingView(page, camera);
  await page.waitForTimeout(TRAIN_RUNS_MS);
  const later = await restingView(page, camera);
  await follow.check();
  await expect.poll(async () => camera.textContent()).not.toBe(later);

  expect(later).toBe(framed);
  await expect(cab).toHaveAttribute("data-play-status", "running");
});
