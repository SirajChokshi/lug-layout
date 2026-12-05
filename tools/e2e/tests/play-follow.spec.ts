import { expect, test, type Page } from "@playwright/test";

const READY_TIMEOUT_MS = 150_000;
const ZOOM_IN_PRESSES = 4;
const THROTTLE_PRESSES = 3;

interface CameraView {
  readonly targetX: number;
  readonly targetZ: number;
  readonly distance: number;
}

async function cameraView(page: Page): Promise<CameraView> {
  return JSON.parse((await page.locator("#camera-state").textContent()) ?? "{}");
}

async function glideSettledView(page: Page): Promise<CameraView> {
  await expect(page.locator("#camera-state")).toHaveAttribute("data-glide-settled", "true");
  return cameraView(page);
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
  const before = await cameraView(page);
  const glideSettledWhileFollowing = new Set<string | null>();
  await expect
    .poll(async () => {
      glideSettledWhileFollowing.add(
        await page.locator("#camera-state").getAttribute("data-glide-settled"),
      );
      const now = await cameraView(page);
      return now.targetX !== before.targetX || now.targetZ !== before.targetZ;
    })
    .toBe(true);

  expect({
    zoomedOutUnfollowed: unfollowed.framed > unfollowed.close,
    zoomedOutFollowed: followed.framed > followed.close,
    framedAlike: followed.framed === unfollowed.framed,
    following: (await follow.getAttribute("aria-pressed")) === "true",
    glideSettledWhileFollowing: [...glideSettledWhileFollowing],
  }).toEqual({
    zoomedOutUnfollowed: true,
    zoomedOutFollowed: true,
    framedAlike: true,
    following: true,
    glideSettledWhileFollowing: ["true"],
  });
});
