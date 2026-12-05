import { expect, test, type Page } from "@playwright/test";

const READY_TIMEOUT_MS = 150_000;
const ZOOM_IN_PRESSES = 4;
const THROTTLE_PRESSES = 3;
const SAMPLE_MS = 100;
const LAP_RETURN_SHARE = 1 / 4;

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

async function zoomInThenFitAll(page: Page): Promise<{ close: number; framed: number }> {
  for (let press = 0; press < ZOOM_IN_PRESSES; press++) {
    await page.getByRole("button", { name: "Zoom in" }).click();
  }
  const close = (await glideSettledView(page)).distance;
  await page.locator('[data-action="fit-all"]').click();
  return { close, framed: (await glideSettledView(page)).distance };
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
  const follow = panel.locator('.play-camera [data-camera="follow"]');
  const free = panel.locator('.play-camera [data-camera="free"]');
  await expect(follow).toHaveAttribute("aria-pressed", "true");

  await free.click();
  await expect(free).toHaveAttribute("aria-pressed", "true");
  const unfollowed = await zoomInThenFitAll(page);

  await follow.click();
  await expect(follow).toHaveAttribute("aria-pressed", "true");
  const followed = await zoomInThenFitAll(page);
  const distancesWhileFollowing = new Set<number>();
  const recentred = await recentredWithinALap(
    page,
    await cameraView(page),
    distancesWhileFollowing,
  );
  distancesWhileFollowing.add((await glideSettledView(page)).distance);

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
