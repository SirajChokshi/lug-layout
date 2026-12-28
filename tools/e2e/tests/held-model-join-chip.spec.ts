import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, TRACK_ITEM, type ScreenPoint } from "./editor-page.ts";

const MY_9V_STOP = [
  "0 my-9v-stop",
  "0 Name: my-9v-stop.ldr",
  "0 Author: A user",
  "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "",
].join("\n");
const JOINS_THE_RUN = { x: 0, z: 0 };
const CLEAR_OF_THE_RUN = { x: 0, z: -400 };
const WITHIN_TAP_SLOP_PX = 2;
const MODEL_JOIN = "The end your model joins";

type TouchPhase = "touchStart" | "touchMove" | "touchEnd";

async function holdMy9vStopBesideARun(editor: EditorPage): Promise<string> {
  await editor.serveLdrawLibrary();
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: 320, z: 0 }, { x: 960, z: 0 });
  await editor.escape();
  const path = test.info().outputPath("my-9v-stop.ldr");
  await writeFile(path, MY_9V_STOP);
  const file = await editor.importModel(path);
  expect(file.status, file.text).toBe("placeable");
  return file.item;
}

function chipJoinLine(page: Page) {
  return page.locator('.placement-chip [data-line="model-join"]');
}

async function fingerOn(
  page: Page,
): Promise<(type: TouchPhase, at: ReadonlyArray<ScreenPoint>) => Promise<unknown>> {
  const cdp = await page.context().newCDPSession(page);
  return (type, at) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: at.map((point, id) => ({ x: point.sx, y: point.sy, id })),
    });
}

test("a user's own file of 9V straights held over a laid run's open end names the end it joins by the pointer, in the Key's own mark, while the Key stays folded, and drops it where it joins nothing", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const item = await holdMy9vStopBesideARun(editor);
  const key = page.locator("details.canvas-key");

  await editor.hoverPlacementAt(item, JOINS_THE_RUN);
  await expect.poll(async () => (await editor.hoverPlacement())?.trackJoins).toBe(1);
  await expect(chipJoinLine(page)).toHaveText(MODEL_JOIN);
  await expect(chipJoinLine(page).locator('.cue-glyph[data-cue="end-target"]')).toHaveCount(1);
  await expect(key).not.toHaveAttribute("open");

  await editor.hoverAt(await editor.screenOf(CLEAR_OF_THE_RUN));
  await expect.poll(async () => (await editor.hoverPlacement())?.trackJoins).toBe(0);
  await expect(chipJoinLine(page)).toHaveCount(0);
});

test.describe("on touch", () => {
  test.use({ hasTouch: true });

  test("a finger tapping over a laid run's open end with a user's own file of 9V straights held names the end it joins in the placement preview, before it is placed", async ({
    page,
  }) => {
    const editor = await EditorPage.open(page);
    const item = await holdMy9vStopBesideARun(editor);
    const at = await editor.screenOf(JOINS_THE_RUN);
    await editor.choose(item);
    const touch = await fingerOn(page);

    await touch("touchStart", [at]);
    await touch("touchMove", [{ sx: at.sx + WITHIN_TAP_SLOP_PX, sy: at.sy }]);
    await touch("touchEnd", []);
    await expect.poll(async () => (await editor.hoverPlacement())?.trackJoins).toBe(1);
    const previewJoin = page.locator('.touch-placement [data-line="model-join"]');
    await expect(previewJoin).toHaveText(MODEL_JOIN);
    await expect(previewJoin.locator('.cue-glyph[data-cue="end-target"]')).toHaveCount(1);
    await expect(page.locator(".placement-chip")).toBeHidden();
  });
});
