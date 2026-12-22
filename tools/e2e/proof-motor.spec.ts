import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage, TRACK_ITEM } from "./tests/editor-page.ts";

const MY_MOTOR_CAR = fileURLToPath(
  new URL("../../packages/import/test-data/my-9v-motor-car.mpd", import.meta.url),
);

test("builder places a 9V motor car on 9V track", async ({ page }) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(500);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -640, z: 0 }, { x: 640, z: 0 });
  await editor.escape();
  await page.waitForTimeout(800);

  const imported = await editor.importModel(MY_MOTOR_CAR);
  expect(imported.status, imported.text).toBe("placeable");
  await page.waitForTimeout(600);
  const point = await editor.aim(imported.item, { x: 0, z: 0 });
  await page.waitForTimeout(1200);
  await page.mouse.click(point.sx, point.sy);
  await page.waitForTimeout(1200);
  await editor.escape();
  await page.mouse.move(point.sx + 300, point.sy + 200);
  const trains = await editor.trainsOnRails();
  console.log(`PROOF trains on rails: ${trains}`);

  const centre = await editor.canvasCentre();
  await page.mouse.move(centre.sx, centre.sy);
  await page.mouse.wheel(0, -350);
  await page.waitForTimeout(800);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(centre.sx + 40, centre.sy - 200, { steps: 20 });
  await page.mouse.up({ button: "right" });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${process.env["PROOF_OUT"]}/placed.png` });

  await page.keyboard.press("Shift+P");
  await page.waitForTimeout(800);
  await page.keyboard.press("[");
  await page.keyboard.press("[");
  for (let second = 1; second <= 6; second++) {
    await page.waitForTimeout(1000);
    const play = await editor.playState();
    console.log(
      `PROOF play ${second}s: status ${play.status}, train x ${play.xLdu}, z ${play.zLdu}, bogies off ${play.bogiesOff}`,
    );
  }
  await page.screenshot({ path: `${process.env["PROOF_OUT"]}/play.png` });
});
