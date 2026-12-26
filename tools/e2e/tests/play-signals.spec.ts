import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { EditorPage, TRACK_ITEM, nearestLattice } from "./editor-page.ts";

const MY_LOG_TRAIN = fileURLToPath(
  new URL("../../../packages/import/test-data/my-log-train.ldr", import.meta.url),
);

test("a builder's own model beside the track stops a train on red and lets it go on green", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -640, z: 0 }, { x: 640, z: 0 });
  const ends = await editor.trackEnds();
  const east = ends.find((end) => end.heading === 0);
  const west = ends.find((end) => end.heading === 8);
  if (!east || !west) throw new Error(`a straight run has two ends: ${JSON.stringify(ends)}`);
  await editor.dragTrack(nearestLattice(east), nearestLattice(west));
  await editor.escape();

  const train = await editor.importModel(MY_LOG_TRAIN);
  expect(train.status, train.text).toBe("placeable");
  await editor.placeAt(train.item, { x: 0, z: 0 });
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
  await editor.placeAt(signal.item, { x: 320, z: 120 });
  await editor.escape();
  await editor.placeAt(signal.item, { x: -320, z: 120 });
  await editor.escape();

  await editor.startPlay();
  const panel = page.locator("section.play-panel");
  await page.locator('.play-camera [data-camera="free"]').click();
  await page.locator('[data-action="choose-signals"]').click();
  const rows = page.locator(".play-signal-list li");
  await expect(rows).toHaveCount(2);
  for (const row of await rows.all()) {
    await row.locator('[data-signal-set="stop"]').click();
    await expect(row).toHaveAttribute("data-state", "stop");
  }
  await expect(page.locator('.signal-mark[data-state="stop"]')).toHaveCount(2);

  await panel.locator('[data-action="run-all-trains"]').click();
  const state = panel.locator(".play-train-list .play-train-state").first();
  await expect(state).toHaveText("stopped at the red signal", { timeout: 60_000 });
  const stopped = await editor.playState();
  await page.waitForTimeout(1000);
  const still = await editor.playState();
  expect(still.xLdu).toBeCloseTo(stopped.xLdu, 1);
  expect(still.zLdu).toBeCloseTo(stopped.zLdu, 1);
  expect(Math.abs(stopped.xLdu)).toBeLessThan(400);

  const ahead = stopped.xLdu >= 0 ? 0 : 1;
  await page.locator(`.signal-mark[data-signal="${ahead}"]`).click();
  await expect(rows.nth(ahead)).toHaveAttribute("data-state", "go");
  await expect
    .poll(
      async () => {
        const now = await editor.playState();
        return Math.hypot(now.xLdu - stopped.xLdu, now.zLdu - stopped.zLdu);
      },
      { timeout: 60_000 },
    )
    .toBeGreaterThan(150);

  await panel.locator('[data-action="stop-play"]').click();
  await editor.saved();
  await editor.reload();
  await editor.startPlay();
  await expect(page.locator(".signal-mark[data-state='go']")).toHaveCount(1);
  await expect(page.locator(".signal-mark[data-state='stop']")).toHaveCount(1);
});
