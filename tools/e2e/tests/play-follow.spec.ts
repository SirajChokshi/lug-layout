import { expect, test, type Page } from "@playwright/test";

const READY_TIMEOUT_MS = 150_000;
const ZOOM_IN_PRESSES = 4;
const THROTTLE_PRESSES = 3;
const TRAIN_RUNS_MS = 2_000;

interface CameraView {
  readonly targetX: number;
  readonly targetZ: number;
  readonly distance: number;
}

async function cameraView(page: Page): Promise<CameraView> {
  return JSON.parse((await page.locator("#camera-state").textContent()) ?? "{}");
}

interface ZoomedIn {
  readonly start: number;
  readonly close: number;
}

async function zoomInThenFitAll(page: Page): Promise<ZoomedIn> {
  const start = await distanceAtRest(page);
  for (let press = 0; press < ZOOM_IN_PRESSES; press++) {
    await page.getByRole("button", { name: "Zoom in" }).click();
  }
  const close = await distanceAtRest(page);
  await page.locator('[data-action="fit-all"]').click();
  return { start, close };
}

async function twoFrames(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

async function distanceAtRest(page: Page): Promise<number> {
  let rested = Number.NaN;
  await expect
    .poll(async () => {
      const before = (await cameraView(page)).distance;
      await twoFrames(page);
      rested = (await cameraView(page)).distance;
      return rested === before;
    })
    .toBe(true);
  return rested;
}

test("in Play, Zoom in zooms as far and Fit all zooms out to the distance that frames the layout with Follow on as with it off, and Fit all then stops following, so the layout stays framed as the train runs", async ({
  page,
}) => {
  await page.goto("/?api=webgl2&state=1&dev=1");
  await expect(page.locator(".editor")).toHaveAttribute("data-status", "ready", {
    timeout: READY_TIMEOUT_MS,
  });
  const welcome = page.locator(".welcome");
  await welcome.locator('[data-starter="train-loop"]').click();
  await expect(welcome).toHaveCount(0);
  await page.keyboard.press("Shift+P");
  const panel = page.locator("section.play-panel");
  await expect(panel).toHaveAttribute("data-play-status", "running");
  for (let press = 0; press < THROTTLE_PRESSES; press++) await page.keyboard.press("]");
  await expect.poll(async () => Number(await panel.getAttribute("data-speed"))).toBeGreaterThan(0);
  const follow = panel.getByLabel("Follow");
  await expect(follow).toBeChecked();

  await follow.uncheck();
  const unfollowed = await zoomInThenFitAll(page);
  await expect
    .poll(async () => (await cameraView(page)).distance)
    .toBeGreaterThan(unfollowed.close);
  const framed = await distanceAtRest(page);

  await follow.check();
  const followed = await zoomInThenFitAll(page);
  await expect.poll(async () => (await cameraView(page)).distance).toBe(framed);
  const fitted = await cameraView(page);
  await page.waitForTimeout(TRAIN_RUNS_MS);
  const later = await cameraView(page);

  expect({
    zoomedOutUnfollowed: framed > unfollowed.close,
    zoomedOutFollowed: framed > followed.close,
    following: await follow.isChecked(),
    stayedFramed: later.targetX === fitted.targetX && later.targetZ === fitted.targetZ,
  }).toEqual({
    zoomedOutUnfollowed: true,
    zoomedOutFollowed: true,
    following: false,
    stayedFramed: true,
  });
  expect(followed.close / followed.start, "Zoom in's zoom with Follow on").toBeCloseTo(
    unfollowed.close / unfollowed.start,
    6,
  );
  await expect(panel).toHaveAttribute("data-play-status", "running");
});
