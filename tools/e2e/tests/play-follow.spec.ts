import { expect, test, type Page } from "@playwright/test";

const READY_TIMEOUT_MS = 150_000;
const ZOOM_IN_PRESSES = 4;
const THROTTLE_PRESSES = 3;
const REST_CHECK_MS = 250;
const REST_FRAMES = 3;

interface CameraView {
  readonly targetX: number;
  readonly targetZ: number;
  readonly distance: number;
}

async function cameraView(page: Page): Promise<CameraView> {
  return JSON.parse((await page.locator("#camera-state").textContent()) ?? "{}");
}

async function zoomInThenFitAll(page: Page): Promise<number> {
  for (let press = 0; press < ZOOM_IN_PRESSES; press++) {
    await page.getByRole("button", { name: "Zoom in" }).click();
  }
  const close = await distanceAtRest(page);
  await page.locator('[data-action="fit-all"]').click();
  return close;
}

async function distanceAtRest(page: Page): Promise<number> {
  let rested = Number.NaN;
  await expect
    .poll(
      async () => {
        const held = await page.evaluate(
          ({ frames, ms }) =>
            new Promise<number | null>((resolve) => {
              const dump = document.getElementById("camera-state");
              const first: number = JSON.parse(dump?.textContent ?? "{}").distance;
              const startMs = performance.now();
              let seen = 0;
              const check = (): void => {
                const current: number = JSON.parse(dump?.textContent ?? "{}").distance;
                if (current !== first) {
                  resolve(null);
                  return;
                }
                seen += 1;
                if (seen >= frames && performance.now() - startMs >= ms) resolve(first);
                else requestAnimationFrame(check);
              };
              requestAnimationFrame(check);
            }),
          { frames: REST_FRAMES, ms: REST_CHECK_MS },
        );
        if (held !== null) rested = held;
        return held !== null;
      },
      { message: "the camera's distance holds across consecutive rendered frames" },
    )
    .toBe(true);
  return rested;
}

test("Fit all in Play zooms out to the distance that frames the layout, with Follow on as with it off, and the camera keeps following the train", async ({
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
  const closeUnfollowed = await zoomInThenFitAll(page);
  await expect.poll(async () => (await cameraView(page)).distance).toBeGreaterThan(closeUnfollowed);
  const framed = await distanceAtRest(page);

  await follow.check();
  const closeFollowed = await zoomInThenFitAll(page);
  await expect.poll(async () => (await cameraView(page)).distance).toBe(framed);
  const before = await cameraView(page);
  await expect
    .poll(async () => {
      const now = await cameraView(page);
      return now.targetX !== before.targetX || now.targetZ !== before.targetZ;
    })
    .toBe(true);

  expect({
    zoomedOutUnfollowed: framed > closeUnfollowed,
    zoomedOutFollowed: framed > closeFollowed,
    following: await follow.isChecked(),
  }).toEqual({ zoomedOutUnfollowed: true, zoomedOutFollowed: true, following: true });
});
