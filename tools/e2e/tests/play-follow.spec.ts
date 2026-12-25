import { expect, test, type Page } from "@playwright/test";
import { serveLdrawLibrary } from "./editor-page.ts";

const READY_TIMEOUT_MS = 150_000;
const ZOOM_IN_PRESSES = 4;
const THROTTLE_PRESSES = 3;
const SAMPLE_MS = 100;
const LAP_RETURN_SHARE = 1 / 4;
const STILL_FRAMES = 3;

interface CameraView {
  readonly targetX: number;
  readonly targetZ: number;
  readonly distance: number;
}

interface GroundPoint {
  readonly x: number;
  readonly z: number;
}

async function cameraView(page: Page): Promise<CameraView> {
  return JSON.parse((await page.locator("#camera-state").textContent()) ?? "{}");
}

async function glideSettledView(page: Page): Promise<CameraView> {
  await expect(page.locator("#camera-state")).toHaveAttribute("data-glide-settled", "true");
  return cameraView(page);
}

async function glideSettledDistance(page: Page): Promise<number> {
  return (await glideSettledView(page)).distance;
}

async function distanceStill(page: Page): Promise<number> {
  return page.evaluate(
    (stillFrames) =>
      new Promise<number>((resolve) => {
        const readout = document.querySelector("#camera-state");
        let last = Number.NaN;
        let still = 0;
        const sample = (): void => {
          const view: { readonly distance: number } = JSON.parse(readout?.textContent ?? "{}");
          still = view.distance === last ? still + 1 : 0;
          last = view.distance;
          if (still >= stillFrames) resolve(view.distance);
          else requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      }),
    STILL_FRAMES,
  );
}

async function drivenTrainAt(page: Page): Promise<GroundPoint> {
  const panel = page.locator("section.play-panel");
  return {
    x: Number(await panel.getAttribute("data-train-x")),
    z: Number(await panel.getAttribute("data-train-z")),
  };
}

async function recentredWithinALap(
  page: Page,
  framedView: CameraView,
  distances: Set<number>,
): Promise<boolean> {
  const start = await drivenTrainAt(page);
  let farthest = 0;
  for (;;) {
    const view = await cameraView(page);
    distances.add(view.distance);
    if (view.targetX !== framedView.targetX || view.targetZ !== framedView.targetZ) return true;
    const at = await drivenTrainAt(page);
    const away = Math.hypot(at.x - start.x, at.z - start.z);
    farthest = Math.max(farthest, away);
    if (away < farthest * LAP_RETURN_SHARE) return false;
    await page.waitForTimeout(SAMPLE_MS);
  }
}

async function zoomInThenFitAll(
  page: Page,
  rested: (page: Page) => Promise<number>,
): Promise<{ close: number; framed: number }> {
  for (let press = 0; press < ZOOM_IN_PRESSES; press++) {
    await page.getByRole("button", { name: "Zoom", exact: true }).click();
    await page.locator('.menu-list [data-action="zoom-in"]').click();
  }
  const close = await rested(page);
  await page.locator('[data-action="fit-all"]').click();
  return { close, framed: await rested(page) };
}

test("Fit all in Play zooms out to the distance that frames the layout, with Follow on as with it off, and the camera keeps following the train", async ({
  page,
}) => {
  await serveLdrawLibrary(page.context());
  await page.goto("/?api=webgl2&state=1&dev=1");
  await expect(page.locator(".editor")).toHaveAttribute("data-status", "ready", {
    timeout: READY_TIMEOUT_MS,
  });
  await serveLdrawLibrary(page.context());
  const welcome = page.locator(".welcome");
  await welcome.locator('[data-starter="train-loop"]').click();
  await expect(welcome).toHaveCount(0, { timeout: READY_TIMEOUT_MS });
  await page.keyboard.press("Shift+P");
  const panel = page.locator("section.play-panel");
  await expect(panel).toHaveAttribute("data-play-status", "running");
  for (let press = 0; press < THROTTLE_PRESSES; press++) await page.keyboard.press("]");
  await expect.poll(async () => Number(await panel.getAttribute("data-speed"))).toBeGreaterThan(0);
  const follow = panel.locator('.play-camera [data-camera="follow"]');
  const free = panel.locator('.play-camera [data-camera="free"]');
  await expect(follow).toHaveAttribute("aria-pressed", "true");

  await free.click();
  await expect(free).toHaveAttribute("aria-pressed", "true");
  const unfollowed = await zoomInThenFitAll(page, glideSettledDistance);

  await follow.click();
  await expect(follow).toHaveAttribute("aria-pressed", "true");
  const followed = await zoomInThenFitAll(page, distanceStill);
  const distancesWhileFollowing = new Set<number>();
  const recentred = await recentredWithinALap(
    page,
    await cameraView(page),
    distancesWhileFollowing,
  );
  distancesWhileFollowing.add(await distanceStill(page));

  expect({
    zoomedOutUnfollowed: unfollowed.framed > unfollowed.close,
    zoomedOutFollowed: followed.framed > followed.close,
    framedAlike: followed.framed === unfollowed.framed,
    following: (await follow.getAttribute("aria-pressed")) === "true",
    recentredWithinALap: recentred,
    distancesWhileFollowing: [...distancesWhileFollowing],
  }).toEqual({
    zoomedOutUnfollowed: true,
    zoomedOutFollowed: true,
    framedAlike: true,
    following: true,
    recentredWithinALap: true,
    distancesWhileFollowing: [followed.framed],
  });
});
