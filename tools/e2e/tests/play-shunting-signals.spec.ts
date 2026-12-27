import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { EditorPage, TRACK_ITEM } from "./editor-page.ts";

const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);
const MY_FLATBED = fileURLToPath(
  new URL("../../../packages/import/test-data/my-flatbed-wagon.ldr", import.meta.url),
);
const WAIT_MS = 60_000;

test("coupled and uncoupled imported trains stop at red signals and continue on green", async ({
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
  await editor.placeAt(flatbed.item, { x: 1300, z: 0 });
  await editor.escape();

  const file = test.info().outputPath("my-railway-signal.ldr");
  await writeFile(
    file,
    [
      "0 My railway signal",
      "0 Name: my-railway-signal.ldr",
      "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
      ...[0, 1, 2, 3].map(
        (level) => `1 ${level === 3 ? 4 : 0} 0 ${-24 * level} 0 1 0 0 0 1 0 0 0 1 3003.dat`,
      ),
      "",
    ].join("\n"),
  );
  const signal = await editor.importModel(file);
  expect(signal.status, signal.text).toBe("placeable");
  await editor.placeAt(signal.item, { x: -1600, z: 140 });
  await editor.escape();
  await editor.placeAt(signal.item, { x: 2100, z: 140 });
  await editor.escape();
  expect(await editor.trainsOnRails()).toBe(2);

  await editor.startPlay();
  const panel = page.locator("section.play-panel");
  const rows = panel.locator(".play-train-list .play-train-row");
  await panel.locator('[data-camera="free"]').click();
  await page.locator('[data-action="fit-all"]').click();

  const drive = async (direction: "forward" | "back") => {
    await page.locator(`[data-action="drive-${direction}"]`).click();
  };
  const stop = async () => {
    await page.locator(".play-console button.play-stop").click();
    await expect(panel).toHaveAttribute("data-speed", "0.0", { timeout: WAIT_MS });
  };

  await drive("forward");
  const couple = panel.locator('[data-action="play-couple"]');
  await expect(couple).toBeVisible({ timeout: WAIT_MS });
  await stop();
  await couple.click();
  await expect(rows).toHaveCount(1);

  await panel.locator('[data-action="play-uncouple"][data-uncouple-after="2"]').click();
  await expect(rows).toHaveCount(2);

  await page.locator('[data-action="choose-signals"]').click();
  const signals = page.locator(".play-signal-list li");
  await expect(signals).toHaveCount(2);
  for (const row of await signals.all()) {
    await row.locator('[data-signal-set="stop"]').click();
    await expect(row).toHaveAttribute("data-state", "stop");
  }

  const detached = panel.locator('.play-train-list button[data-train][aria-pressed="false"]');
  await detached.click();
  await drive("back");
  const detachedState = panel.locator(
    '.play-train-list .play-train-row:has(button[data-train][aria-pressed="true"]) .play-train-state',
  );
  await expect(detachedState).toHaveText("stopped at the red signal", { timeout: WAIT_MS });
  const west = await editor.playState();
  expect(west.xLdu).toBeGreaterThan(-1600);
  await signals.nth(0).locator('[data-signal-set="go"]').click();
  await expect
    .poll(async () => west.xLdu - (await editor.playState()).xLdu, { timeout: WAIT_MS })
    .toBeGreaterThan(150);
  await stop();

  await panel.locator('.play-train-list button[data-train="0"]').click();
  await drive("forward");
  const drivenState = panel.locator(
    '.play-train-list .play-train-row:has(button[data-train][aria-pressed="true"]) .play-train-state',
  );
  await expect(drivenState).toHaveText("stopped at the red signal", { timeout: WAIT_MS });
  const east = await editor.playState();
  expect(east.xLdu).toBeLessThan(2100);
  await signals.nth(1).locator('[data-signal-set="go"]').click();
  await expect
    .poll(async () => (await editor.playState()).xLdu - east.xLdu, { timeout: WAIT_MS })
    .toBeGreaterThan(100);
  await stop();
  expect(await editor.playState()).toMatchObject({ status: "running", derailSpeed: 0 });
});
