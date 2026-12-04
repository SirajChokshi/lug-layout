import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import {
  EditorPage,
  TRACK_ITEM,
  chooseShellMode,
  curveFarthestFrom,
  nearestLattice,
} from "./editor-page.ts";

const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);
const WEBGL_ERROR = /GL_INVALID|GL_OUT_OF_MEMORY/u;
const HEADINGS = 16;
const EAST = 0;
const WEST = HEADINGS / 2;

async function planAtRest(page: Page): Promise<void> {
  const canvas = page.locator("canvas.scene");
  let shot = await canvas.screenshot();
  await expect
    .poll(
      async () => {
        const next = await canvas.screenshot();
        const still = next.equals(shot);
        shot = next;
        return still;
      },
      { message: "the 2D plan holds still across consecutive screenshots" },
    )
    .toBe(true);
}

test("a user's own wagons set on hand-drawn track draw in the 2D plan with no WebGL error", async ({
  page,
}) => {
  const webglErrors: string[] = [];
  page.on("console", (message) => {
    if (WEBGL_ERROR.test(message.text())) webglErrors.push(message.text());
  });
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
  const wagons = await editor.importModel(MY_WAGONS);
  expect(wagons.status, wagons.text).toBe("placeable");
  await editor.placeAt(wagons.item, curveFarthestFrom(await editor.trackRoutes(), []));
  await editor.escape();
  expect(await editor.trainsOnRails()).toBe(1);

  await chooseShellMode(page, "plan");
  await planAtRest(page);

  expect(webglErrors).toEqual([]);
});
