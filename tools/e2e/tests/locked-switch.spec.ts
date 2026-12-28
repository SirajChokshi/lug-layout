import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import {
  EditorPage,
  TRACK_ITEM,
  chooseShellMode,
  isCurve,
  nearestLattice,
  routeMiddle,
} from "./editor-page.ts";

const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);
const WAGONS = "my-container-and-tank-wagons.ldr";
const WAGONS_TRAIN = `1 · ${WAGONS}`;
const RIGHT_SWITCH = "track-piece:ldraw:75541-f1";
const HEADINGS = 16;
const EAST = 0;
const WEST = HEADINGS / 2;
const UNLOCK_LAYER = "click its lock in Layers to unlock it";

test("a locked switch says why it is locked and how to unlock it: a user's own train standing on it in Build, a locked layer, and in Play a train on it or about to reach it", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -800, z: 0 }, { x: 800, z: 0 });
  const ends = await editor.trackEnds();
  const east = ends.find((end) => end.heading === EAST);
  const west = ends.find((end) => end.heading === WEST);
  if (!east || !west) throw new Error(`a straight run has two ends: ${JSON.stringify(ends)}`);
  expect((await editor.dragTrack(nearestLattice(east), nearestLattice(west))).openEnds).toBe(0);
  await editor.escape();
  const middle = (await editor.trackRoutes())
    .filter((route) => !isCurve(route))
    .map(routeMiddle)
    .toSorted((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0];
  if (!middle) throw new Error("the oval has no straight");
  await editor.placeAt(RIGHT_SWITCH, middle);
  await editor.escape();
  const wagons = await editor.importModel(MY_WAGONS);
  expect(wagons.status, wagons.text).toBe("placeable");
  await editor.placeAt(wagons.item, middle);
  await editor.escape();
  expect(await editor.trainsOnRails()).toBe(1);
  const switchRef = async () =>
    (await editor.laidTrack()).find((piece) => piece.ref.includes("75541"))?.ref;
  const before = await switchRef();

  const outcome = page.locator(".tool-outcome-detail");
  const drawTrack = page.getByRole("button", { name: "Draw track" });
  const throwInBuild = async () => {
    if ((await drawTrack.getAttribute("aria-pressed")) !== "true") await drawTrack.click();
    await expect(drawTrack).toHaveAttribute("aria-pressed", "true");
    await editor.clickAt(middle);
  };
  await throwInBuild();
  await editor.escape();
  await expect(outcome).toHaveText(
    "my-container-and-tank-wagons stands on this track (0.1 studs back from the layout's starting point) · move it off to unlock this track",
  );
  expect(await switchRef()).toBe(before);

  const layers = page.locator(".side-panel .layers-panel");
  if (!(await layers.evaluate((element) => (element as HTMLDetailsElement).open))) {
    await layers.locator(":scope > summary").click();
  }
  const lock = layers.getByRole("button", { name: "Lock Parts", exact: true });
  await lock.click();
  await expect(lock).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await editor.clickAt(middle);
  await expect.poll(() => editor.toolHint()).toContain(`Layer "Parts" is locked · ${UNLOCK_LAYER}`);
  expect(await switchRef()).toBe(before);
  await lock.click();
  await expect(lock).toHaveAttribute("aria-pressed", "false");

  await chooseShellMode(page, "play");
  const panel = page.locator("section.play-panel");
  await expect(panel).toHaveAttribute("data-play-status", "running");
  const driving = page.locator(".play-console");
  const lever = page.locator(".switch-lever");
  const callout = page.locator(".switch-lever-callout tspan");
  await expect(lever).toHaveAttribute("data-locked", "true");
  await lever.locator(".switch-lever-base").click();
  await expect(callout).toHaveText([
    `Locked: ${WAGONS_TRAIN} is on it`,
    `Drive ${WAGONS_TRAIN} off this switch to unlock it`,
  ]);
  await expect(driving.locator(".play-error")).toHaveText(
    `Switch 1 (Train Track 9V Switch Right Straight) is locked: ${WAGONS_TRAIN} is on it. Drive ${WAGONS_TRAIN} off this switch to unlock it.`,
  );
  await expect(driving.locator(".play-switch")).toHaveAttribute(
    "title",
    `Switch 1 (Train Track 9V Switch Right Straight), set straight. Locked: ${WAGONS_TRAIN} is on it. Drive ${WAGONS_TRAIN} off this switch to unlock it.`,
  );
  await expect(panel).toHaveAttribute("data-switches", "s");

  const stop = driving.locator("button.play-stop");
  await driving.locator('[data-action="drive-back"]').click();
  await expect(lever).toHaveAttribute("data-locked", "false");
  await stop.click();
  await expect(panel).toHaveAttribute("data-speed", "0.0");
  await expect(callout).toHaveCount(0);

  const throttle = driving.locator('input[type="range"]');
  const creep = Number(await throttle.getAttribute("step"));
  const aheadTitle = `Switch 1 (Train Track 9V Switch Right Straight), set straight. Locked: ${WAGONS_TRAIN} is about to reach it. Use Back to move ${WAGONS_TRAIN} away and unlock it.`;
  const refusal = () =>
    page.evaluate(() => ({
      callout: Array.from(
        document.querySelectorAll(".switch-lever-callout tspan"),
        (line) => line.textContent,
      ),
      error: document.querySelector(".play-console .play-error")?.textContent ?? null,
      title: document.querySelector(".play-console .play-switch")?.getAttribute("title") ?? null,
    }));
  const refusedAhead = {
    callout: [
      `Locked: ${WAGONS_TRAIN} is about to reach it`,
      `Use Back to move ${WAGONS_TRAIN} away and unlock it`,
    ],
    error: `Switch 1 (Train Track 9V Switch Right Straight) is locked: ${WAGONS_TRAIN} is about to reach it. Use Back to move ${WAGONS_TRAIN} away and unlock it.`,
    title: aheadTitle,
  };
  const sameRefusal = (seen: Awaited<ReturnType<typeof refusal>>) =>
    JSON.stringify(seen) === JSON.stringify(refusedAhead);
  let seen = await refusal();
  for (let attempt = 0; attempt < 6 && !sameRefusal(seen); attempt++) {
    await throttle.fill(String(creep));
    await expect
      .poll(() => lever.getAttribute("data-locked"), { timeout: 120_000, intervals: [20] })
      .toBe("true");
    await lever.locator(".switch-lever-base").click();
    await expect(callout).not.toHaveCount(0);
    seen = await refusal();
    if (sameRefusal(seen)) break;
    await driving.locator('[data-action="drive-back"]').click();
    await expect(lever).toHaveAttribute("data-locked", "false");
    await stop.click();
    await expect(panel).toHaveAttribute("data-speed", "0.0");
  }
  expect(seen).toEqual(refusedAhead);
  await expect(panel).toHaveAttribute("data-switches", "s");

  await driving.locator('[data-action="drive-back"]').click();
  await expect(lever).toHaveAttribute("data-locked", "false");
  await stop.click();
  await expect(lever).toHaveAttribute("data-refused", "false");
  await lever.locator(".switch-lever-base").click();
  await expect(panel).toHaveAttribute("data-switches", "d");
});
