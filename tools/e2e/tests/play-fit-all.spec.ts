import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage, TRACK_ITEM, isCurve, routeMiddle } from "./editor-page.ts";
import { showStarters } from "./starter-walk.ts";

const READY_TIMEOUT_MS = 150_000;

const MY_TWIN_LINE_YARD = fileURLToPath(
  new URL("../../../packages/import/test-data/my-twin-line-yard.ldr", import.meta.url),
);
const MY_LOG_TRAIN = fileURLToPath(
  new URL("../../../packages/import/test-data/my-log-train.ldr", import.meta.url),
);
const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);
const LINE_BESIDE_YARD_Z = -1800;
const LINE_HALF_LENGTH = 800;

interface OffCanvas {
  readonly build: ReadonlyArray<string>;
  readonly play: ReadonlyArray<string>;
}

interface FitAllViews {
  readonly build: string;
  readonly play: string;
}

async function fitAll(editor: EditorPage): Promise<void> {
  await editor.page.locator('[data-action="fit-all"]').click();
}

async function playWithoutFollow(editor: EditorPage): Promise<void> {
  await editor.startPlay();
  await editor.page.locator('.play-camera [data-camera="free"]').click();
}

async function offCanvasInBuildThenPlay(editor: EditorPage): Promise<OffCanvas> {
  await fitAll(editor);
  const build = await editor.placementsOffCanvas();
  await playWithoutFollow(editor);
  await fitAll(editor);
  const play = await editor.placementsOffCanvas();
  return { build, play };
}

async function fitAllViews(editor: EditorPage): Promise<FitAllViews> {
  await fitAll(editor);
  const build = await editor.restingView();
  await playWithoutFollow(editor);
  await fitAll(editor);
  const play = await editor.restingView();
  await editor.press("Shift+P");
  await expect(editor.page.locator("section.play-panel")).toHaveAttribute(
    "data-play-status",
    "idle",
  );
  return { build, play };
}

async function usersYardWithTheirTrain(editor: EditorPage): Promise<void> {
  await editor.serveLdrawLibrary();
  const yard = await editor.importModel(MY_TWIN_LINE_YARD);
  expect(yard.status, yard.text).toBe("placeable");
  await editor.zoom(300);
  await editor.placeAt(yard.item, { x: 0, z: 0 });
  await editor.escape();
  const straight = (await editor.trackRoutes()).find((route) => !isCurve(route));
  if (!straight) throw new Error("the user's yard has no straight track");
  const train = await editor.importModel(MY_LOG_TRAIN);
  expect(train.status, train.text).toBe("placeable");
  await editor.placeAt(train.item, routeMiddle(straight));
  await editor.escape();
  expect(await editor.trainsOnRails()).toBe(1);
}

test("Fit all in Play, with the library folded away, frames every placement of the Train loop starter on the open canvas clear of the panels, as Fit all in Build does", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await showStarters(page);
  await page.locator('.welcome [data-starter="train-loop"]').click();
  await expect(page.locator(".welcome")).toHaveCount(0, { timeout: READY_TIMEOUT_MS });

  expect(await offCanvasInBuildThenPlay(editor)).toEqual({ build: [], play: [] });
});

test("Fit all in Play frames a layout from a user's own files, their twin line yard with their own log train on it, on the open canvas clear of the panels, as Fit all in Build does", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await usersYardWithTheirTrain(editor);

  expect(await offCanvasInBuildThenPlay(editor)).toEqual({ build: [], play: [] });
});

test("Fit all frames what's placed and leaves out the trains on it: the user's own wagons set on a line beside their yard, taller than anything placed and than the train in the yard, leave Fit all's view in Build and in Play exactly as it was", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await usersYardWithTheirTrain(editor);
  const wagons = await editor.importModel(MY_WAGONS);
  expect(wagons.status, wagons.text).toBe("placeable");
  await editor.escape();
  await editor.goTo({ x: 0, z: LINE_BESIDE_YARD_Z });
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack(
    { x: -LINE_HALF_LENGTH, z: LINE_BESIDE_YARD_Z },
    { x: LINE_HALF_LENGTH, z: LINE_BESIDE_YARD_Z },
  );
  await editor.escape();
  const withoutTrainBeside = await fitAllViews(editor);

  await editor.placeAt(wagons.item, { x: 0, z: LINE_BESIDE_YARD_Z });
  await editor.escape();
  expect(await editor.trainsOnRails()).toBe(2);

  expect(await fitAllViews(editor)).toEqual(withoutTrainBeside);
});
