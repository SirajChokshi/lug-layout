import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import {
  EditorPage,
  TRACK_ITEM,
  isCurve,
  nearestLattice,
  routeMiddle,
  serveLdrawLibrary,
} from "./editor-page.ts";

const READY_TIMEOUT_MS = 150_000;
const ZOOM_IN_PRESSES = 4;
const THROTTLE_PRESSES = 3;
const LAP_RETURN_SHARE = 1 / 4;
const STILL_FRAMES = 3;
const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);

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
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => resolve());
        }),
    );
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

const SAFE_AREA_PANELS = [
  ".chrome",
  ".hotbar-dock",
  ".tool-outcome-overlay",
  ".showcase-bar",
  "footer",
  ".library",
  ".side-panel",
].join(", ");
const TAG_RISE_PX = 34;
const YAW_STEADY_RADIANS = 1e-3;
const CHASE_SETTLE_TIMEOUT_MS = 60_000;
const FOLD_SHIFT_SHARE = 1 / 4;
const COMPACT_VIEWPORT = { width: 1280, height: 800 };

interface ChasedTrain {
  readonly x: number;
  readonly y: number;
  readonly coveredBy: ReadonlyArray<string>;
  readonly columnLeft: number;
}

async function chasedTrain(page: Page): Promise<ChasedTrain> {
  return page.evaluate(
    ({ panels, rise }) => {
      const tag = document.querySelector<SVGGElement>('.train-tags .train-tag[data-driven="true"]');
      const layer = document.querySelector<SVGSVGElement>(".train-tags")?.getBoundingClientRect();
      const columnLeft = document.querySelector(".side-panel")?.getBoundingClientRect().left;
      const placed = tag?.transform.baseVal;
      const at = placed && placed.numberOfItems > 0 ? placed.getItem(0).matrix : null;
      if (!tag || !layer || !at || tag.getAttribute("visibility") !== "visible") {
        return {
          x: Number.NaN,
          y: Number.NaN,
          coveredBy: ["no visible driven train"],
          columnLeft: columnLeft ?? Number.NaN,
        };
      }
      const x = layer.left + at.e;
      const y = layer.top + at.f + rise;
      const coveredBy = document
        .elementsFromPoint(x, y)
        .flatMap((element) => element.closest(panels) ?? [])
        .map((panel) => panel.className || panel.tagName.toLowerCase());
      return { x, y, coveredBy: [...new Set(coveredBy)], columnLeft: columnLeft ?? Number.NaN };
    },
    { panels: SAFE_AREA_PANELS, rise: TAG_RISE_PX },
  );
}

async function yawStep(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const readout = document.querySelector("#camera-state");
        const yaw = (): number => {
          const view: { readonly yaw?: number } = JSON.parse(readout?.textContent ?? "{}");
          return view.yaw ?? Number.NaN;
        };
        const first = yaw();
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(Math.abs(yaw() - first))));
      }),
  );
}

test.describe("in the compact layout", () => {
  test.use({ viewport: COMPACT_VIEWPORT });

  test("Chase keeps a builder's own train in the uncovered canvas, and re-centres it when the right column folds mid-chase", async ({
    page,
  }) => {
    const editor = await EditorPage.open(page);
    await editor.serveLdrawLibrary();
    await editor.zoom(700);
    await editor.choose(TRACK_ITEM);
    await editor.dragTrack({ x: -800, z: 0 }, { x: 800, z: 0 });
    const ends = await editor.trackEnds();
    const east = ends.find((end) => end.heading === 0);
    const west = ends.find((end) => end.heading === 8);
    if (!east || !west) throw new Error("a straight run has two ends");
    await editor.dragTrack(nearestLattice(east), nearestLattice(west));
    await editor.escape();
    const middle = (await editor.trackRoutes())
      .filter((route) => isCurve(route))
      .map(routeMiddle)[0];
    if (!middle) throw new Error("the oval has no curve");
    const wagons = await editor.importModel(MY_WAGONS);
    expect(wagons.status, wagons.text).toBe("placeable");
    await editor.placeAt(wagons.item, middle);
    await editor.escape();
    expect(await editor.trainsOnRails()).toBe(1);
    await editor.startPlay();
    const panel = page.locator("section.play-panel");
    for (let press = 0; press < THROTTLE_PRESSES; press++) await page.keyboard.press("]");
    await expect
      .poll(async () => Number(await panel.getAttribute("data-speed")))
      .toBeGreaterThan(0);
    const chase = panel.locator('.play-camera [data-camera="chase"]');
    await chase.click();
    await expect(chase).toHaveAttribute("aria-pressed", "true");
    await expect.poll(async () => (await chasedTrain(page)).coveredBy).toEqual([]);

    await page.locator(".play-console .play-stop").click();
    await expect.poll(async () => Number(await panel.getAttribute("data-speed"))).toBe(0);
    await expect
      .poll(() => yawStep(page), { timeout: CHASE_SETTLE_TIMEOUT_MS })
      .toBeLessThan(YAW_STEADY_RADIANS);
    const open = await chasedTrain(page);
    expect(open.coveredBy).toEqual([]);

    const fold = page.locator('[data-action="toggle-side-panel"]');
    await expect(fold).toHaveAttribute("aria-expanded", "true");
    await fold.click();
    await expect(fold).toHaveAttribute("aria-expanded", "false");
    await expect
      .poll(async () => (await chasedTrain(page)).columnLeft)
      .toBeGreaterThan(open.columnLeft);
    const { columnLeft } = await chasedTrain(page);
    const towardTheNewCentre = (columnLeft - open.columnLeft) * FOLD_SHIFT_SHARE;
    await expect
      .poll(async () => (await chasedTrain(page)).x - open.x)
      .toBeGreaterThan(towardTheNewCentre);
    expect((await chasedTrain(page)).coveredBy).toEqual([]);
  });
});
