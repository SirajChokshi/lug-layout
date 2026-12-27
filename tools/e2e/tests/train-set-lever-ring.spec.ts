import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import {
  EditorPage,
  TRACK_ITEM,
  chooseShellMode,
  curveFarthestFrom,
  isCurve,
  nearestLattice,
  routeMiddle,
} from "./editor-page.ts";

const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);
const RIGHT_SWITCH = "track-piece:ldraw:75541-f1";
const HEADINGS = 16;
const EAST = 0;
const WEST = HEADINGS / 2;

const RING_PROBE_PX = 12.5;
const RING_OUTER_PROBE_PX = 14;

test("a pointer 12.5 px from a train-set lever's head pairs it, and the same distance from an unset lever does not", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -800, z: 0 }, { x: 800, z: 0 });
  const ends = await editor.trackEnds();
  const east = ends.find((end) => end.heading === EAST);
  const west = ends.find((end) => end.heading === WEST);
  if (!east || !west) throw new Error("a straight run has two ends");
  await editor.dragTrack(nearestLattice(east), nearestLattice(west));
  await editor.escape();
  const middle = (await editor.trackRoutes())
    .filter((route) => !isCurve(route))
    .map(routeMiddle)
    .toSorted((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0];
  if (!middle) throw new Error("the oval has no straight");
  await editor.placeAt(RIGHT_SWITCH, middle);
  await editor.escape();
  const other = (await editor.trackRoutes())
    .filter((route) => !isCurve(route))
    .map(routeMiddle)
    .toSorted(
      (a, b) =>
        Math.hypot(b.x - middle.x, b.z - middle.z) - Math.hypot(a.x - middle.x, a.z - middle.z),
    )[0];
  if (!other) throw new Error("no second straight");
  await editor.placeAt(RIGHT_SWITCH, other);
  await editor.escape();
  const wagons = await editor.importModel(MY_WAGONS);
  await editor.placeAt(wagons.item, curveFarthestFrom(await editor.trackRoutes(), [middle]));
  await editor.escape();

  const panel = page.locator("section.play-panel");
  await chooseShellMode(page, "play");
  await expect(panel).toHaveAttribute("data-play-status", "running");
  await page.getByRole("button", { name: "Free", exact: true }).click();
  const levers = page.locator(".switch-lever");
  const buttons = page.locator(".play-console .play-switch");
  await expect(levers).toHaveCount(2);
  await buttons.nth(0).click();
  await buttons.nth(1).click();
  await page.locator("canvas.scene").focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press("[");
  const trainSet = page.locator('.switch-lever[data-set-by-train="true"]');
  await expect(trainSet).toHaveCount(1, { timeout: 60_000 });
  await expect(trainSet).toHaveAttribute("data-locked", "false", { timeout: 30_000 });
  await page.locator(".play-console .play-stop").click();
  await expect(panel).toHaveAttribute("data-speed", "0.0");
  const unset = page.locator('.switch-lever[data-set-by-train="false"]');
  await expect(unset).toHaveCount(1);
  await expect(unset).toHaveAttribute("data-locked", "false");

  const restBeside = async (lever: typeof trainSet, distance = RING_PROBE_PX) => {
    const base = await lever.locator(".switch-lever-base").boundingBox();
    if (!base) throw new Error("the lever has no head");
    const x = base.x + base.width / 2;
    const y = base.y + base.height / 2;
    await page.mouse.move(x - distance, y);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          );
        }),
    );
  };

  await restBeside(unset);
  await expect(unset).toHaveAttribute("data-paired", "false");
  await restBeside(trainSet);
  await expect(trainSet).toHaveAttribute("data-paired", "true");
  await restBeside(trainSet, RING_OUTER_PROBE_PX);
  await expect(trainSet).toHaveAttribute("data-paired", "true");
  await restBeside(unset);
  await expect(unset).toHaveAttribute("data-paired", "false");
  await expect(trainSet).toHaveAttribute("data-paired", "false");
});
