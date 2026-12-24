import { expect } from "@playwright/test";
import { EditorPage, TRACK_ITEM } from "./editor-page.ts";
import { requireWebGpu, webGpuTest as test } from "./webgpu-test.ts";
import { MY_WAGONS } from "./user-models.ts";

const RUN_FROM = { x: -800, z: 0 };
const RUN_TO = { x: 800, z: 0 };
const ZOOM_OUT = 700;
const ON_THE_RUN = { x: 0, z: 0 };
const ON_RAILS = "follows the rails";

test("on WebGPU, a user's own wagons held on laid track in the 2D plan draw there without stopping the editor", async ({
  page,
}) => {
  const editor = await EditorPage.open(page, "", "webgpu");
  await requireWebGpu(editor);
  await editor.serveLdrawLibrary();
  const wagons = await editor.importModel(MY_WAGONS);
  expect(wagons.status, wagons.text).toBe("placeable");
  await editor.chooseMode("plan");
  await editor.zoom(ZOOM_OUT);
  await editor.choose(TRACK_ITEM);
  const run = await editor.dragTrack(RUN_FROM, RUN_TO);
  expect(run.pieces).toBeGreaterThan(0);
  await editor.escape();

  await editor.choose(wagons.item);
  const onTrack = await editor.screenOf(ON_THE_RUN);
  await page.mouse.move(onTrack.sx, onTrack.sy);
  await expect.poll(() => editor.toolHud()).toContain(ON_RAILS);
  await editor.steadyTriangles();

  expect({
    status: await editor.root.getAttribute("data-status"),
    errors: await page.locator(".editor .error").allInnerTexts(),
  }).toEqual({ status: "ready", errors: [] });
});
