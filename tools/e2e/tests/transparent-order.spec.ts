import { BRICK_LDU, STUD_LDU } from "@brr/math";
import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage, type Box, type ScreenPoint } from "./editor-page.ts";

const STACK = fileURLToPath(
  new URL("../../../packages/import/test-data/my-trans-stack.ldr", import.meta.url),
);
const INSIDE_ONE_CHUNK = { x: 320, z: 320 };
const STACK_STUDS_WIDE = 4;
const STACK_WIDTH_PX = 320;
const ZOOM_STEP = -120;
const ZOOM_STEPS = 24;
const SAMPLE_RADIUS_PX = 2;
const LEAST_TINT_SHARE = 1 / 3;

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function redness({ r, g, b }: Rgb): number {
  return r - (g + b) / 2;
}

async function stackBox(editor: EditorPage, item: string): Promise<Box> {
  const box = (await editor.footprints()).find((footprint) => footprint.ref === item)?.box;
  if (!box) throw new Error("the placed stack has no footprint");
  return box;
}

async function zoomUntilWide(editor: EditorPage): Promise<void> {
  const across = { x: INSIDE_ONE_CHUNK.x + STACK_STUDS_WIDE * STUD_LDU, z: INSIDE_ONE_CHUNK.z };
  for (let step = 0; step < ZOOM_STEPS; step++) {
    const west = await editor.screenOf(INSIDE_ONE_CHUNK);
    const east = await editor.screenOf(across);
    if (Math.abs(east.sx - west.sx) >= STACK_WIDTH_PX) return;
    await editor.zoomAt(INSIDE_ONE_CHUNK, ZOOM_STEP);
  }
  throw new Error(`${ZOOM_STEPS} wheel steps didn't bring the stack to ${STACK_WIDTH_PX} px`);
}

async function colourAt(page: Page, point: ScreenPoint): Promise<Rgb> {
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
    const channel = (offset: number): number => {
      const values: number[] = [];
      for (let o = offset; o < data.length; o += 4) values.push(data[o] ?? 0);
      values.sort((a, b) => a - b);
      return values[Math.floor(values.length / 2)] ?? 0;
    };
    return { r: channel(0), g: channel(1), b: channel(2) };
  }, Array.from(png));
}

test("a stud sunk into the transparent brick stacked on it shows through that brick tinted by it, because transparent parts blend back to front with their own studs, in a user's own file", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const stack = await editor.importModel(STACK);
  expect(stack.status, stack.text).toBe("placeable");
  await editor.goTo(INSIDE_ONE_CHUNK);
  await zoomUntilWide(editor);
  await editor.placeAt(stack.item, INSIDE_ONE_CHUNK);
  await editor.escape();
  const box = await stackBox(editor, stack.item);
  await page.mouse.move(0, 0);
  await editor.waitForFarTierAndMeshesSettled();

  const studX = box.minX + STUD_LDU * 1.5;
  const sunkStud = await editor.screenOfPoint(studX, box.minY + BRICK_LDU, box.maxZ - STUD_LDU / 2);
  const redFace = await editor.screenOfPoint(
    studX + STUD_LDU / 2,
    box.minY + BRICK_LDU * 1.5,
    box.maxZ,
  );
  await page.screenshot({ path: test.info().outputPath("trans-stack.png") });
  const stud = await colourAt(page, sunkStud);
  const wall = await colourAt(page, redFace);

  expect(redness(wall), "the red brick's own front face reads red").toBeGreaterThan(0);
  expect(
    redness(stud),
    `the clear brick's stud inside the red brick (${JSON.stringify(stud)}) is tinted at least a third as red as the red brick's own face between studs (${JSON.stringify(wall)})`,
  ).toBeGreaterThanOrEqual(redness(wall) * LEAST_TINT_SHARE);
});
