import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage, isCurve, routeMiddle } from "./editor-page.ts";
import { showStarters } from "./starter-walk.ts";

const MY_TWIN_LINE_YARD = fileURLToPath(
  new URL("../../../packages/import/test-data/my-twin-line-yard.ldr", import.meta.url),
);
const MY_LOG_TRAIN = fileURLToPath(
  new URL("../../../packages/import/test-data/my-log-train.ldr", import.meta.url),
);

interface OffCanvas {
  readonly build: ReadonlyArray<string>;
  readonly play: ReadonlyArray<string>;
}

async function offCanvasAfterFitAll(editor: EditorPage): Promise<ReadonlyArray<string>> {
  await editor.page.locator('[data-action="fit-all"]').click();
  return editor.placementsOffCanvas();
}

async function offCanvasInBuildThenPlay(editor: EditorPage): Promise<OffCanvas> {
  const build = await offCanvasAfterFitAll(editor);
  await editor.startPlay();
  await editor.page.locator(".play-follow input").uncheck();
  const play = await offCanvasAfterFitAll(editor);
  return { build, play };
}

test("Fit all in Play, with the library folded away, frames every placement of the Train loop starter on the open canvas clear of the panels, as Fit all in Build does", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await showStarters(page);
  await page.locator('.welcome [data-starter="train-loop"]').click();
  await expect(page.locator(".welcome")).toHaveCount(0);

  expect(await offCanvasInBuildThenPlay(editor)).toEqual({ build: [], play: [] });
});

test("Fit all in Play frames a layout from a user's own files, their twin line yard with their own log train on it, on the open canvas clear of the panels, as Fit all in Build does", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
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

  expect(await offCanvasInBuildThenPlay(editor)).toEqual({ build: [], play: [] });
});
