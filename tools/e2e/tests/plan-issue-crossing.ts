import { writeFile } from "node:fs/promises";
import { BRICK_LDU } from "@brr/math";
import { expect, type Page, type TestInfo } from "@playwright/test";
import type { EditorPage, LatticePoint } from "./editor-page.ts";

const TABLE_FROM: LatticePoint = { x: 1500, z: -560 };
const TABLE_TO: LatticePoint = { x: 1860, z: 0 };
const POST_AT: LatticePoint = { x: 1900, z: -280 };
const POST = "my-post.ldr";
const POST_BRICKS = 6;
const TRAIN_CLEARANCE = "trainClearance";
const PLAN_ZOOM_STEP = -300;
const PLAN_ZOOM_STEPS = 4;
const RIBBON = { r: 224, g: 138, bMax: 80 };
const ISSUE_INK = { r: 224, g: 17, b: 95 };
const COLOUR_TOLERANCE = 40;
const INK_BLUE_RISE = 30;
const BYTES_PER_ROW_ALIGNMENT = 256;
const READBACK_TIMEOUT_MS = 60_000;
const LEAST_INK_OVER_RIBBON_PX = 40;

export interface Crossing {
  readonly ribbon: number;
  readonly ink: number;
  readonly inkOverRibbon: number;
}

export type FrameCapture = (page: Page) => Promise<Buffer>;

interface ReadbackState {
  want: boolean;
  dataUrl: string | null;
  error: string | null;
}

function post(): string {
  return [
    "0 My post",
    `0 Name: ${POST}`,
    "0 Author: lug-layout e2e (a user's model written at test time from official parts)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    ...Array.from(
      { length: POST_BRICKS },
      (_, level) => `1 4 0 ${-BRICK_LDU * level} 0 1 0 0 0 1 0 0 0 1 3003.dat`,
    ),
    "",
  ].join("\n");
}

export async function sceneScreenshot(page: Page): Promise<Buffer> {
  return page.locator("canvas.scene").screenshot();
}

export function readPresentedWebGpuFrames(alignment: number): void {
  const state: ReadbackState = { want: false, dataUrl: null, error: null };
  Object.assign(window, { presentedFrame: state });
  const configure = GPUCanvasContext.prototype.configure;
  let device: GPUDevice | null = null;
  let format = "";
  GPUCanvasContext.prototype.configure = function (config: GPUCanvasConfiguration) {
    device = config.device;
    format = config.format;
    return configure.call(this, {
      ...config,
      usage: (config.usage ?? GPUTextureUsage.RENDER_ATTACHMENT) | GPUTextureUsage.COPY_SRC,
    });
  };
  const getCurrentTexture = GPUCanvasContext.prototype.getCurrentTexture;
  GPUCanvasContext.prototype.getCurrentTexture = function () {
    const texture = getCurrentTexture.call(this);
    const reading = device;
    if (!state.want || !reading) return texture;
    state.want = false;
    queueMicrotask(() => {
      const { width, height } = texture;
      const bytesPerRow = Math.ceil((width * 4) / alignment) * alignment;
      const buffer = reading.createBuffer({
        size: bytesPerRow * height,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      const encoder = reading.createCommandEncoder();
      encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, { width, height });
      reading.queue.submit([encoder.finish()]);
      const bgra = format.startsWith("bgra");
      void buffer
        .mapAsync(GPUMapMode.READ)
        .then(async () => {
          const source = new Uint8Array(buffer.getMappedRange());
          const pixels = new Uint8ClampedArray(width * height * 4);
          for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
              const from = y * bytesPerRow + x * 4;
              const to = (y * width + x) * 4;
              pixels[to] = source[bgra ? from + 2 : from] ?? 0;
              pixels[to + 1] = source[from + 1] ?? 0;
              pixels[to + 2] = source[bgra ? from : from + 2] ?? 0;
              pixels[to + 3] = 255;
            }
          }
          buffer.unmap();
          const canvas = new OffscreenCanvas(width, height);
          canvas.getContext("2d")?.putImageData(new ImageData(pixels, width, height), 0, 0);
          const blob = await canvas.convertToBlob({ type: "image/png" });
          state.dataUrl = await new Promise<string>((done) => {
            const reader = new FileReader();
            reader.addEventListener("load", () => done(String(reader.result)), { once: true });
            reader.readAsDataURL(blob);
          });
        })
        .catch((error: unknown) => {
          state.error = String(error);
        });
    });
    return texture;
  };
}

export const WEBGPU_ROW_ALIGNMENT = BYTES_PER_ROW_ALIGNMENT;

export async function presentedWebGpuFrame(page: Page): Promise<Buffer> {
  await page.evaluate(() => {
    const { presentedFrame } = window as unknown as { presentedFrame: ReadbackState };
    presentedFrame.want = true;
    presentedFrame.dataUrl = null;
    presentedFrame.error = null;
  });
  await page.keyboard.press("m");
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const { presentedFrame } = window as unknown as { presentedFrame: ReadbackState };
          return presentedFrame.dataUrl !== null || presentedFrame.error !== null;
        }),
      { timeout: READBACK_TIMEOUT_MS },
    )
    .toBe(true);
  const dataUrl = await page.evaluate(() => {
    const { presentedFrame } = window as unknown as { presentedFrame: ReadbackState };
    return presentedFrame.dataUrl ?? `the WebGPU readback failed: ${presentedFrame.error}`;
  });
  if (!dataUrl.startsWith("data:")) throw new Error(dataUrl);
  return Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
}

async function settledFrame(
  page: Page,
  editor: EditorPage,
  capture: FrameCapture,
): Promise<Buffer> {
  await page.mouse.move(0, 0);
  await editor.waitForFarTierAndMeshesSettled();
  await editor.steadyTriangles();
  return capture(page);
}

async function countCrossing(page: Page, before: Buffer, after: Buffer): Promise<Crossing> {
  return page.evaluate(
    async ([beforeBytes, afterBytes, ribbon, ink, tolerance, blueRise]) => {
      const [ribbonOnly = new Uint8ClampedArray(), withOutline = new Uint8ClampedArray()] =
        await Promise.all(
          [beforeBytes, afterBytes].map(async (bytes) => {
            const bitmap = await createImageBitmap(
              new Blob([new Uint8Array(bytes)], { type: "image/png" }),
            );
            const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
            const context = canvas.getContext("2d");
            if (!context) throw new Error("no 2D canvas to read a frame back");
            context.drawImage(bitmap, 0, 0);
            return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
          }),
        );
      let ribbonPixels = 0;
      let inkPixels = 0;
      let inkOverRibbon = 0;
      for (let i = 0; i < withOutline.length; i += 4) {
        const r0 = ribbonOnly[i] ?? 0;
        const g0 = ribbonOnly[i + 1] ?? 0;
        const b0 = ribbonOnly[i + 2] ?? 0;
        const r1 = withOutline[i] ?? 0;
        const g1 = withOutline[i + 1] ?? 0;
        const b1 = withOutline[i + 2] ?? 0;
        const isRibbon =
          Math.abs(r0 - ribbon.r) <= tolerance &&
          Math.abs(g0 - ribbon.g) <= tolerance &&
          b0 < ribbon.bMax;
        if (isRibbon) ribbonPixels++;
        if (
          Math.abs(r1 - ink.r) <= tolerance &&
          Math.abs(g1 - ink.g) <= tolerance &&
          Math.abs(b1 - ink.b) <= tolerance
        ) {
          inkPixels++;
        }
        if (isRibbon && b1 - b0 > blueRise && g1 < g0) inkOverRibbon++;
      }
      return { ribbon: ribbonPixels, ink: inkPixels, inkOverRibbon };
    },
    [[...before], [...after], RIBBON, ISSUE_INK, COLOUR_TOLERANCE, INK_BLUE_RISE] as const,
  );
}

export async function issueOutlinesAcrossRibbon(
  page: Page,
  editor: EditorPage,
  info: TestInfo,
  capture: FrameCapture,
): Promise<Crossing> {
  await editor.serveLdrawLibrary();
  await editor.drawTable(TABLE_FROM, TABLE_TO);
  const file = info.outputPath(POST);
  await writeFile(file, post());
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.escape();
  await page.locator('.view-controls [data-action="view-plan"]').click();
  await expect(page.locator(".view-controls")).toHaveAttribute("data-view", "plan");
  await editor.goTo(POST_AT);
  for (let step = 0; step < PLAN_ZOOM_STEPS; step++) await editor.zoomAt(POST_AT, PLAN_ZOOM_STEP);
  await editor.placeAt(imported.item, POST_AT);
  await editor.escape();
  await expect
    .poll(async () =>
      (await editor.planRows()).some(
        (row) => row.rule === TRAIN_CLEARANCE && row.message.startsWith(POST),
      ),
    )
    .toBe(true);
  const withOutlines = await settledFrame(page, editor, capture);
  await writeFile(info.outputPath("outlines-across-ribbon.png"), withOutlines);
  await editor.undo();
  await editor.undo();
  await expect.poll(async () => (await editor.plans()).length).toBe(0);
  const ribbonOnly = await settledFrame(page, editor, capture);
  await writeFile(info.outputPath("ribbon-only.png"), ribbonOnly);
  return countCrossing(page, ribbonOnly, withOutlines);
}

export function expectOutlinesDrawnOverRibbon(crossing: Crossing): void {
  expect(crossing.ribbon, "the train's clearance ribbon shows").toBeGreaterThan(0);
  expect(crossing.ink, "the issue outlines show").toBeGreaterThan(0);
  expect(
    crossing.inkOverRibbon,
    "ribbon pixels the issue outlines draw over where they cross the ribbon",
  ).toBeGreaterThanOrEqual(LEAST_INK_OVER_RIBBON_PX);
}
