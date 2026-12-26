import { expect, test } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { EditorPage, TRACK_ITEM, curveFarthestFrom, nearestLattice } from "./editor-page.ts";

const LOCOMOTIVE = "omr:10133-1";
const OFFICIAL_CABOOSE = new URL("../../../.cache/omr/10014-1.mpd", import.meta.url);
const PINNED_LOCOMOTIVE_FILE = fileURLToPath(
  new URL("../../../.cache/omr/10133-1.mpd", import.meta.url),
);
const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);
const HEADINGS = 16;
const EAST = 0;
const WEST = HEADINGS / 2;
const THROTTLE_PRESSES = 4;
const RUN_DEADLINE_MS = 30_000;
const SAMPLE_MS = 200;
const LOCOMOTIVE_AT = { x: 0, z: 0 };
const CABOOSE_AT = { x: -100, z: 1600 };

async function writeMyBlueCaboose(path: string): Promise<void> {
  const official = await readFile(OFFICIAL_CABOOSE, "utf8");
  const custom = official
    .replace(
      "1 0 -187 -43 -0.04 0 0 1 0 1 0 -1 0 0 73092.DAT",
      "1 0 -182 -43 -0.03 0 0 1 0 1 0 -1 0 0 73092.DAT",
    )
    .replace(
      "1 0 187 -43 -0.02 0 0 -1 0 1 0 1 0 0 73092.DAT",
      "1 0 182 -43 -0.02 0 0 -1 0 1 0 1 0 0 73092.DAT",
    )
    .replaceAll("10014 - ", "my blue caboose - ")
    .split("\n")
    .map((line) => line.replace(/^1 0 /u, "1 1 "))
    .join("\n");
  await writeFile(path, custom);
}

test("a builder's import of a pinned official locomotive file brings its bogies onto its base and stands on the rails", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -400, z: 0 }, { x: 400, z: 0 });
  await editor.escape();

  const imported = await editor.importModel(PINNED_LOCOMOTIVE_FILE);
  expect(imported.status, imported.text).toBe("placeable");
  await expect(
    page.locator('.model-import[data-file="10133-1.mpd"] [data-kind="omrErrata"]'),
  ).toContainText("Modified from OMR");
  await editor.clickAt(LOCOMOTIVE_AT);
  await editor.escape();
  await expect.poll(() => editor.trainsOnRails()).toBe(1);
});

test("trains set by hand on a hand-drawn oval, imported ones included, couple when held on a standing train, run from where they stand, are picked to drive from their tags on the table, and are still on the rails after a reload", async ({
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
  const oval = await editor.dragTrack(nearestLattice(east), nearestLattice(west));
  expect(oval.openEnds).toBe(0);
  await editor.escape();

  const file = test.info().outputPath("my-blue-caboose.mpd");
  await writeMyBlueCaboose(file);
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  const wagons = await editor.importModel(MY_WAGONS);
  expect(wagons.status, wagons.text).toBe("placeable");
  await editor.placeAt(LOCOMOTIVE, LOCOMOTIVE_AT);
  await editor.placeAt(imported.item, CABOOSE_AT);
  await editor.placeAt(wagons.item, LOCOMOTIVE_AT);
  const coupled = page.locator("section.play-panel li", { hasText: "Locomotive + 1" });
  await expect(coupled).toHaveCount(1);
  await expect(coupled).not.toContainText(basename(MY_WAGONS));
  expect(await editor.trainsOnRails()).toBe(2);
  await editor.undo();
  await expect(coupled).toHaveCount(0);
  expect(await editor.trainsOnRails()).toBe(2);
  const curve = curveFarthestFrom(await editor.trackRoutes(), [LOCOMOTIVE_AT, CABOOSE_AT]);
  await editor.placeAt(wagons.item, curve);
  await editor.escape();

  expect(await editor.trainsOnRails()).toBe(3);
  expect(await editor.poses()).toEqual([]);
  await editor.undo();
  expect(await editor.trainsOnRails()).toBe(2);
  await editor.redo();
  expect(await editor.trainsOnRails()).toBe(3);

  await editor.startPlay();
  expect(await editor.playState()).toMatchObject({
    status: "running",
    bogiesOff: 0,
    derailSpeed: 0,
  });
  const cab = page.locator("section.play-panel");
  await cab.locator('[data-camera="free"]').click();
  await page.locator('[data-action="fit-all"]').click();
  await editor.restingView();
  const wagonsTag = page.locator('.train-tag[data-train="2"]');
  await expect(wagonsTag).toContainText(`3 · ${basename(MY_WAGONS)}`.slice(0, 20));
  await wagonsTag.locator("text").click();
  await expect(cab).toHaveAttribute("data-driven", "2");
  await expect(page.locator('.play-train-list button[aria-pressed="true"]')).toContainText(
    `3 · ${basename(MY_WAGONS)}`,
  );
  const standing = await editor.playState();
  for (let press = 0; press < THROTTLE_PRESSES; press++) await editor.press("]");
  await expect
    .poll(async () => (await editor.playState()).xLdu, {
      timeout: RUN_DEADLINE_MS,
      intervals: [SAMPLE_MS],
    })
    .not.toBe(standing.xLdu);
  await editor.press("Shift+P");

  const reopened = await EditorPage.open(page);
  expect(await reopened.trainsOnRails()).toBe(3);
  await page.screenshot({ path: test.info().outputPath("rolling-stock.png") });
});

const AWAY_FROM_TRACK = { x: 0, z: 480 };

test("a train or a user's own wagons dropped away from the track is refused as not on the rails and nothing is placed, and the same train dropped on the track stands on the rails", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -400, z: 0 }, { x: 400, z: 0 });
  await editor.escape();
  const wagons = await editor.importModel(MY_WAGONS);
  expect(wagons.status, wagons.text).toBe("placeable");
  const chip = page.locator(".placement-chip");
  const outcome = page.locator(".tool-outcome");

  for (const item of [LOCOMOTIVE, wagons.item]) {
    const point = await editor.aim(item, AWAY_FROM_TRACK);
    await expect(chip).toContainText(/not on the rails/i);
    await page.mouse.click(point.sx, point.sy);
    await expect(outcome).toContainText(/not on the rails/i);
    expect(await editor.poses()).toEqual([]);
    expect(await editor.trainsOnRails()).toBe(0);
  }
  await page.screenshot({ path: test.info().outputPath("train-away-refused.png") });

  await editor.placeAt(LOCOMOTIVE, LOCOMOTIVE_AT);
  await expect.poll(() => editor.trainsOnRails()).toBe(1);
});
