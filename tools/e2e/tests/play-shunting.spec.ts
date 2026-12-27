import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage, TRACK_ITEM } from "./editor-page.ts";

const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);
const MY_FLATBED = fileURLToPath(
  new URL("../../../packages/import/test-data/my-flatbed-wagon.ldr", import.meta.url),
);
const WAIT_MS = 60_000;

test("a builder uncouples imported wagons in Play, leaves one behind and couples to another imported wagon", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -2400, z: 0 }, { x: 2400, z: 0 });
  await editor.escape();

  const wagons = await editor.importModel(MY_WAGONS);
  expect(wagons.status, wagons.text).toBe("placeable");
  await editor.placeAt(wagons.item, { x: 0, z: 0 });
  await editor.escape();
  const flatbed = await editor.importModel(MY_FLATBED);
  expect(flatbed.status, flatbed.text).toBe("placeable");
  await editor.placeAt(flatbed.item, { x: 1600, z: 0 });
  await editor.escape();
  expect(await editor.trainsOnRails()).toBe(2);

  await editor.startPlay();
  const panel = page.locator("section.play-panel");
  const rows = panel.locator(".play-train-list .play-train-row");
  await panel.locator('[data-camera="free"]').click();
  await page.locator('[data-action="fit-all"]').click();
  await expect(rows).toHaveCount(2);

  const stop = async () => {
    await page.locator(".play-console button.play-stop").click();
    await expect(panel).toHaveAttribute("data-speed", "0.0", { timeout: WAIT_MS });
  };
  const drive = async (direction: "forward" | "back") => {
    await page.locator(`[data-action="drive-${direction}"]`).click();
  };

  const start = await editor.playState();
  await panel.locator('[data-action="play-uncouple"][data-uncouple-after="1"]').click();
  await expect(rows).toHaveCount(3);

  const left = page.locator('.train-tag[data-train="2"]');
  await expect(left).toBeVisible();

  await drive("forward");
  await expect
    .poll(async () => Math.abs((await editor.playState()).xLdu - start.xLdu), {
      timeout: WAIT_MS,
    })
    .toBeGreaterThan(100);
  const moved = await editor.playState();
  const forwardIsEast = moved.xLdu > start.xLdu;

  await stop();

  const couple = panel.locator('[data-action="play-couple"]');
  await drive("back");
  await expect(couple).toBeVisible({ timeout: WAIT_MS });
  await stop();
  await couple.click();
  await expect(rows).toHaveCount(2);

  await drive(forwardIsEast ? "forward" : "back");
  await expect(couple).toBeVisible({ timeout: WAIT_MS });
  await stop();
  await expect(couple).toContainText("my-flatbed-wagon");
  await couple.click();
  await expect(rows).toHaveCount(1);

  const joined = await editor.playState();
  await drive(forwardIsEast ? "back" : "forward");
  await expect
    .poll(async () => Math.abs((await editor.playState()).xLdu - joined.xLdu), {
      timeout: WAIT_MS,
    })
    .toBeGreaterThan(300);
  await stop();
  expect(await editor.playState()).toMatchObject({ status: "running", derailSpeed: 0 });

  await editor.press("Shift+P");
  expect(await editor.trainsOnRails()).toBe(2);
});
