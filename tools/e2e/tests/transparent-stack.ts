import { BRICK_LDU, STUD_LDU } from "@brr/math";
import { expect, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import type { Box, EditorPage, ScreenPoint } from "./editor-page.ts";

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
const PROBE_EDGE_PX = 64;
const PROBE_CAPTURE_MS = 1_000;
const BYTES_PER_ROW_ALIGNMENT = 256;

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface StackColours {
  readonly wall: Rgb;
  readonly stud: Rgb;
}

export interface CanvasProbe {
  readonly texture: ReadonlyArray<number>;
  readonly capture: ReadonlyArray<number>;
}

export const OPAQUE_RED_TEXEL = [255, 0, 0, 255] as const;
export const OPAQUE_RED_PIXEL = [255, 0, 0] as const;
export const UNCOMPOSITED_CAPTURE_PIXEL = [255, 255, 255] as const;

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

async function medianColour(page: Page, png: Buffer): Promise<Rgb> {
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

async function colourAt(page: Page, point: ScreenPoint): Promise<Rgb> {
  const clip = {
    x: point.sx - SAMPLE_RADIUS_PX,
    y: point.sy - SAMPLE_RADIUS_PX,
    width: 2 * SAMPLE_RADIUS_PX + 1,
    height: 2 * SAMPLE_RADIUS_PX + 1,
  };
  return medianColour(page, await page.screenshot({ clip }));
}

export async function placeStackAndReadColours(
  page: Page,
  editor: EditorPage,
  screenshotPath: string,
): Promise<StackColours> {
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
  await page.screenshot({ path: screenshotPath });
  return { stud: await colourAt(page, sunkStud), wall: await colourAt(page, redFace) };
}

export function expectSunkStudTinted({ wall, stud }: StackColours): void {
  expect(redness(wall), "the red brick's own front face reads red").toBeGreaterThan(0);
  expect(
    redness(stud),
    `the clear brick's stud inside the red brick (${JSON.stringify(stud)}) is tinted at least a third as red as the red brick's own face between studs (${JSON.stringify(wall)})`,
  ).toBeGreaterThanOrEqual(redness(wall) * LEAST_TINT_SHARE);
}

export async function probeWebGpuCanvasCapture(page: Page): Promise<CanvasProbe> {
  const texture = await page.evaluate(
    async ({ edge, rowAlignment }) => {
      const gpu = navigator.gpu;
      const adapter = await gpu.requestAdapter();
      if (!adapter) throw new Error("this page has no WebGPU adapter to probe with");
      const device = await adapter.requestDevice();
      const canvas = document.createElement("canvas");
      canvas.id = "webgpu-capture-probe";
      canvas.width = edge;
      canvas.height = edge;
      canvas.style.cssText = `position:fixed;left:0;top:0;width:${edge}px;height:${edge}px;z-index:2147483647;`;
      document.body.appendChild(canvas);
      const context = canvas.getContext("webgpu");
      if (!context) throw new Error("the probe canvas has no WebGPU context");
      context.configure({
        device,
        format: "rgba8unorm",
        alphaMode: "opaque",
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
      const opaqueRed: GPUColor = { r: 1, g: 0, b: 0, a: 1 };
      const clearRed = (encoder: GPUCommandEncoder, view: GPUTextureView): void => {
        encoder
          .beginRenderPass({
            colorAttachments: [{ view, loadOp: "clear", storeOp: "store", clearValue: opaqueRed }],
          })
          .end();
      };
      const readback = device.createBuffer({
        size: rowAlignment,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      const first = context.getCurrentTexture();
      const encoder = device.createCommandEncoder();
      clearRed(encoder, first.createView());
      encoder.copyTextureToBuffer(
        { texture: first },
        { buffer: readback, bytesPerRow: rowAlignment },
        { width: 1, height: 1 },
      );
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const texel = Array.from(new Uint8Array(readback.getMappedRange(), 0, 4));
      readback.unmap();
      let drawing = true;
      const draw = (): void => {
        if (!drawing) return;
        const next = device.createCommandEncoder();
        clearRed(next, context.getCurrentTexture().createView());
        device.queue.submit([next.finish()]);
        requestAnimationFrame(draw);
      };
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => {
          draw();
          resolve();
        }),
      );
      canvas.addEventListener("stop-probe", () => {
        drawing = false;
      });
      await device.queue.onSubmittedWorkDone();
      return texel;
    },
    {
      edge: PROBE_EDGE_PX,
      rowAlignment: BYTES_PER_ROW_ALIGNMENT,
    },
  );
  const centre = PROBE_EDGE_PX / 2;
  try {
    const deadline = performance.now() + PROBE_CAPTURE_MS;
    for (;;) {
      const colour = await medianColour(
        page,
        await page.screenshot({ clip: { x: centre - 2, y: centre - 2, width: 5, height: 5 } }),
      );
      const capture = [colour.r, colour.g, colour.b];
      if (
        capture.every((channel, i) => channel === OPAQUE_RED_PIXEL[i]) ||
        performance.now() >= deadline
      )
        return { texture, capture };
    }
  } finally {
    await page.evaluate(() => {
      const canvas = document.getElementById("webgpu-capture-probe");
      canvas?.dispatchEvent(new Event("stop-probe"));
      canvas?.remove();
    });
  }
}
