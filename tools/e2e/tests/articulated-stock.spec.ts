import { expect, test } from "@playwright/test";
import { basename, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { EditorPage, TRACK_ITEM, curveFarthestFrom, nearestLattice } from "./editor-page.ts";

const ARTICULATED_WELL_CAR = fileURLToPath(
  new URL("../../../.cache/omr/10170-1.mpd", import.meta.url),
);
const MY_ARTICULATED_TRAIN = fileURLToPath(
  new URL("../../../packages/import/test-data/my-articulated-turntable-train.ldr", import.meta.url),
);
const HEADINGS = 16;
const EAST = 0;
const WEST = HEADINGS / 2;
const STRAIGHT_AT = { x: 0, z: 0 };
const THROTTLE_PRESSES = 4;
const RUN_DEADLINE_MS = 30_000;
const SAMPLE_MS = 200;

test("articulated cars, an official set and a user's own on turntable trucks, each stand on a curve and run around it", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -400, z: 0 }, { x: 400, z: 0 });
  const ends = await editor.trackEnds();
  const east = ends.find((end) => end.heading === EAST);
  const west = ends.find((end) => end.heading === WEST);
  if (!east || !west) throw new Error(`a straight run has two ends: ${JSON.stringify(ends)}`);
  expect((await editor.dragTrack(nearestLattice(east), nearestLattice(west))).openEnds).toBe(0);
  await editor.escape();

  const wellCar = await editor.importModel(ARTICULATED_WELL_CAR);
  expect(wellCar.status, wellCar.text).toBe("placeable");
  const mine = await editor.importModel(MY_ARTICULATED_TRAIN);
  expect(mine.status, mine.text).toBe("placeable");
  const routes = await editor.trackRoutes();
  const wellCarCurve = curveFarthestFrom(routes, [STRAIGHT_AT]);
  const myCurve = curveFarthestFrom(routes, [STRAIGHT_AT, wellCarCurve]);
  await editor.placeAt(wellCar.item, wellCarCurve);
  await editor.placeAt(mine.item, myCurve);
  await editor.escape();
  expect(await editor.trainsOnRails()).toBe(2);
  expect(await editor.poses()).toEqual([]);

  await editor.startPlay();
  for (const file of [ARTICULATED_WELL_CAR, MY_ARTICULATED_TRAIN]) {
    const train = basename(file, extname(file));
    const listed = page.locator(".play-train-list button", { hasText: train });
    await listed.click();
    await expect(listed).toHaveAttribute("aria-pressed", "true");
    const standing = await editor.playState();
    expect(standing, train).toMatchObject({ status: "running", bogiesOff: 0, derailSpeed: 0 });
    for (let press = 0; press < THROTTLE_PRESSES; press++) await editor.press("]");
    await expect
      .poll(async () => (await editor.playState()).xLdu, {
        timeout: RUN_DEADLINE_MS,
        intervals: [SAMPLE_MS],
      })
      .not.toBe(standing.xLdu);
    expect(await editor.playState(), train).toMatchObject({ bogiesOff: 0, derailSpeed: 0 });
  }
  await page.screenshot({ path: test.info().outputPath("articulated-stock.png") });
});
