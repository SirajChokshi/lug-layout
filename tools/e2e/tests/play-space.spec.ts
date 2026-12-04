import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage, TRACK_ITEM, nearestLattice } from "./editor-page.ts";

const MY_LOG_TRAIN = fileURLToPath(
  new URL("../../../packages/import/test-data/my-log-train.ldr", import.meta.url),
);
const HEADINGS = 16;
const EAST = 0;
const WEST = HEADINGS / 2;

test("in Play, Space stops a user's own train after a mouse click on Follow, still toggles a Follow reached by Tab, and on the Throttle still stops the train", async ({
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
  await editor.dragTrack(nearestLattice(east), nearestLattice(west));
  await editor.escape();
  const train = await editor.importModel(MY_LOG_TRAIN);
  expect(train.status, train.text).toBe("placeable");
  await editor.placeAt(train.item, { x: 0, z: 0 });
  await editor.escape();
  await editor.startPlay();
  const panel = page.locator("section.play-panel");
  const speed = async () => Number(await panel.getAttribute("data-speed"));
  const follow = page.locator(".play-follow input");
  const throttle = page.locator(".play-throttle input");
  await expect(panel).toHaveAttribute("data-speed", "0.0");
  await page.keyboard.press("]");
  await expect.poll(speed).toBeGreaterThan(0);

  await follow.click();
  const clicked = await follow.isChecked();
  await page.keyboard.press(" ");
  await expect(panel).toHaveAttribute("data-speed", "0.0");
  const afterMouseSpace = await follow.isChecked();

  await page.keyboard.press("]");
  await expect.poll(speed).toBeGreaterThan(0);
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(follow).toBeFocused();
  const beforeTabSpace = await follow.isChecked();
  await page.keyboard.press(" ");
  const afterTabSpace = await follow.isChecked();
  const stillMoving = await speed();

  await throttle.focus();
  await page.keyboard.press(" ");
  await expect(panel).toHaveAttribute("data-speed", "0.0");

  expect({ afterMouseSpace, afterTabSpace, moving: stillMoving > 0 }).toEqual({
    afterMouseSpace: clicked,
    afterTabSpace: !beforeTabSpace,
    moving: true,
  });
  await expect(throttle).toHaveValue("0");
});
