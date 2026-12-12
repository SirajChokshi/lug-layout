import { STUD_LDU } from "@brr/math";
import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage, type Box, type LatticePoint, type ScreenPoint } from "../tests/editor-page.ts";

const MY_FINISHES = fileURLToPath(
  new URL("../../../packages/import/test-data/my-finishes.mpd", import.meta.url),
);
const PLACED_AT: LatticePoint = { x: 320, z: 320 };
const PLATE_HALF_LDU = 8 * STUD_LDU;
const LEAST_PX_PER_LDU = 1;
const ZOOM_STEP = -120;
const ZOOM_STEPS = 24;
const SAMPLE_RADIUS_PX = 2;
const CHANNEL_SLACK = 6;
const DARK_PLATE_GREY = [0x64, 0x64, 0x64];
const GLOW_IN_DARK_OPAQUE_OVER_PLATE = [0xdd, 0xfb, 0xaf];
const TRANS_GREEN_OVER_PLATE = [0x5c, 0x87, 0x6b];
const OVERLAY_HIDDEN = ".scene-labels, .placement-chip, .tool-hud { display: none !important; }";

function onPlate(box: Box, fileX: number, fileZ: number): LatticePoint {
  return { x: box.minX + PLATE_HALF_LDU + fileX, z: box.minZ + PLATE_HALF_LDU - fileZ };
}

async function zoomUntilReadable(editor: EditorPage, box: Box): Promise<void> {
  for (let step = 0; step < ZOOM_STEPS; step++) {
    const west = await editor.screenOf(onPlate(box, -PLATE_HALF_LDU, 0));
    const east = await editor.screenOf(onPlate(box, PLATE_HALF_LDU, 0));
    if (Math.abs(east.sx - west.sx) / (2 * PLATE_HALF_LDU) >= LEAST_PX_PER_LDU) return;
    await editor.zoomAt(onPlate(box, 0, 0), ZOOM_STEP);
  }
  throw new Error(
    `${ZOOM_STEPS} wheel steps didn't bring the plate to ${LEAST_PX_PER_LDU} px an LDU`,
  );
}

async function colourAt(page: Page, point: ScreenPoint): Promise<ReadonlyArray<number>> {
  const clip = {
    x: point.sx - SAMPLE_RADIUS_PX,
    y: point.sy - SAMPLE_RADIUS_PX,
    width: 2 * SAMPLE_RADIUS_PX + 1,
    height: 2 * SAMPLE_RADIUS_PX + 1,
  };
  const png = await page.screenshot({ clip });
  return page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(
      new Blob([new Uint8Array(bytes)], { type: "image/png" }),
    );
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no 2D canvas to read the screenshot back");
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    return [0, 1, 2].map((offset) => {
      const values: number[] = [];
      for (let o = offset; o < data.length; o += 4) values.push(data[o] ?? 0);
      values.sort((a, b) => a - b);
      return values[Math.floor(values.length / 2)] ?? 0;
    });
  }, Array.from(png));
}

function near(colour: ReadonlyArray<number>, expected: ReadonlyArray<number>): boolean {
  return colour.every((channel, i) => Math.abs(channel - (expected[i] ?? 0)) <= CHANNEL_SLACK);
}

test("in the 2D plan a translucent brick standing on an opaque plate in a user's own file shows laid over the plate by its own alpha, so a nearly opaque glow brick and a trans-green one no longer vanish into the plate", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const finishes = await editor.importModel(MY_FINISHES);
  expect(finishes.status, finishes.text).toBe("placeable");
  await editor.goTo(PLACED_AT);
  await editor.zoom(400);
  await editor.placeAt(finishes.item, PLACED_AT);
  await editor.escape();
  const box = (await editor.footprints()).find((footprint) => footprint.ref === finishes.item)?.box;
  if (!box) throw new Error("the placed file has no footprint");
  await page.locator('.view-controls [data-action="view-plan"]').click();
  await expect(page.locator(".view-controls")).toHaveAttribute("data-view", "plan");
  await editor.zoom(ZOOM_STEP);
  await zoomUntilReadable(editor, box);
  await page.mouse.move(0, 0);
  await page.addStyleTag({ content: OVERLAY_HIDDEN });
  await editor.waitForFarTierAndMeshesSettled();

  const glow = await editor.screenOf(onPlate(box, -6 * STUD_LDU, STUD_LDU));
  const transGreen = await editor.screenOf(onPlate(box, 6 * STUD_LDU, 5 * STUD_LDU));
  const bare = await editor.screenOf(onPlate(box, 10 * STUD_LDU, STUD_LDU));
  await page.mouse.move(0, 0);
  await page.screenshot({ path: test.info().outputPath("plan-translucent-faces.png") });
  const read = {
    bare: await colourAt(page, bare),
    glow: await colourAt(page, glow),
    transGreen: await colourAt(page, transGreen),
  };

  expect(
    near(read.bare, DARK_PLATE_GREY),
    `the bare dark grey plate reads ${JSON.stringify(read.bare)}`,
  ).toBe(true);
  expect(
    {
      glow: near(read.glow, GLOW_IN_DARK_OPAQUE_OVER_PLATE),
      transGreen: near(read.transGreen, TRANS_GREEN_OVER_PLATE),
    },
    JSON.stringify(read),
  ).toEqual({ glow: true, transGreen: true });
});
