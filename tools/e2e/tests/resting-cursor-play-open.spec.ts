import { expect, test } from "@playwright/test";
import {
  EditorPage,
  TRACK_ITEM,
  chooseShellMode,
  curveFarthestFrom,
  nearestLattice,
  straightNearest,
} from "./editor-page.ts";
import { MY_WAGONS } from "./user-models.ts";

const RIGHT_SWITCH = "track-piece:ldraw:75541-f1";
const HEADINGS = 16;
const EAST = 0;
const WEST = HEADINGS / 2;

test("Play pairs a builder's switch lever already under a resting cursor when Play opens, before the pointer moves", async ({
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
  if (!east || !west) throw new Error("a straight run has two ends");
  await editor.dragTrack(nearestLattice(east), nearestLattice(west));
  await editor.escape();
  const middle = straightNearest(await editor.trackRoutes(), { x: 0, z: 0 });
  await editor.placeAt(RIGHT_SWITCH, middle);
  await editor.escape();
  const wagons = await editor.importModel(MY_WAGONS);
  await editor.placeAt(wagons.item, curveFarthestFrom(await editor.trackRoutes(), [middle]));
  await editor.escape();

  const panel = page.locator("section.play-panel");
  const base = page.locator(".switch-lever .switch-lever-base");
  await chooseShellMode(page, "play");
  await expect(panel).toHaveAttribute("data-play-status", "running");
  await page.waitForTimeout(2_000);
  const box = await base.boundingBox();
  if (!box) throw new Error("the lever has no box");
  await chooseShellMode(page, "build");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.locator("canvas.scene").focus();
  await page.keyboard.press("Shift+P");
  await expect(panel).toHaveAttribute("data-play-status", "running");
  await expect(page.locator(".switch-lever")).toHaveAttribute("data-paired", "true");
  await expect(page.locator(".play-console .play-switch")).toHaveAttribute("data-paired", "true");
});
