import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

const READY_TIMEOUT_MS = 150_000;
const JOINED_MARKER_RGB = [0x1f, 0xbf, 0x4a] as const;
const MARKER_TOLERANCE = 10;
const PANELS = [".chrome", ".library", ".side-panel", ".tool-hud", ".canvas-key"] as const;
const LAYOUT_CLIP = { x: 420, y: 160, width: 740, height: 560 } as const;
const PLAN_ZOOM_STEPS = 3;

interface PictureFile {
  readonly name: string;
  readonly bytes: Buffer;
}

interface PictureLook {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly markerPixels: number;
}

async function openMainStreet(page: Page): Promise<void> {
  await page.goto("/?api=webgl2&state=1");
  const editor = page.locator(".editor");
  await expect(editor).toHaveAttribute("data-status", "ready", { timeout: READY_TIMEOUT_MS });
  await page.locator('.welcome [data-starter="main-street"]').click();
  await expect(page.locator(".welcome")).toHaveCount(0, { timeout: READY_TIMEOUT_MS });
  await expect(editor).toHaveAttribute("data-meshes", "settled", { timeout: READY_TIMEOUT_MS });
  await expect(editor).not.toHaveAttribute("data-far-tier", "loading");
}

async function settled(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

async function resting(page: Page, camera: Locator): Promise<boolean> {
  const before = await camera.textContent();
  await settled(page);
  return (await camera.textContent()) === before;
}

function lookAt(page: Page, png: Buffer): Promise<PictureLook> {
  return page.evaluate(
    async ({ base64, marker, tolerance }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.naturalWidth, image.naturalHeight);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no 2D canvas to read the picture with");
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      let markerPixels = 0;
      for (let i = 0; i < data.length; i += 4) {
        const near =
          Math.abs((data[i] ?? 0) - marker[0]) <= tolerance &&
          Math.abs((data[i + 1] ?? 0) - marker[1]) <= tolerance &&
          Math.abs((data[i + 2] ?? 0) - marker[2]) <= tolerance;
        if (near) markerPixels++;
      }
      return { widthPx: canvas.width, heightPx: canvas.height, markerPixels };
    },
    { base64: png.toString("base64"), marker: JOINED_MARKER_RGB, tolerance: MARKER_TOLERANCE },
  );
}

async function savedPicture(page: Page, button: string): Promise<PictureFile> {
  const download = page.waitForEvent("download");
  await page.locator(button).click();
  const file = await download;
  const path = await file.path();
  return { name: file.suggestedFilename(), bytes: await readFile(path) };
}

async function canvasSize(page: Page): Promise<{ widthPx: number; heightPx: number }> {
  return page.locator("canvas.scene").evaluate((canvas: HTMLCanvasElement) => ({
    widthPx: canvas.width,
    heightPx: canvas.height,
  }));
}

test("the showcase view hides the editor and its overlays, keeps the camera and the selection, refuses edits, and Esc brings the editor back", async ({
  page,
}) => {
  await openMainStreet(page);
  const editor = page.locator(".editor");
  const camera = page.locator("#camera-state");
  await page.locator("canvas.scene").click({ position: { x: 800, y: 470 } });
  await expect(editor).not.toHaveAttribute("data-selection-count", "0");
  const selected = await editor.getAttribute("data-selection-count");
  const placements = await page.locator("#edit-state").getAttribute("data-placements");
  await settled(page);
  const editingLook = await lookAt(page, await page.screenshot({ clip: LAYOUT_CLIP }));
  const view = await camera.textContent();

  await page.keyboard.press("h");
  await expect(editor).toHaveAttribute("data-showcase", "on");
  for (const panel of PANELS) await expect(page.locator(panel)).toBeHidden();
  await expect(page.locator(".showcase-bar")).toBeVisible();
  await expect(page.locator("footer.editor-footer")).toBeVisible();
  await page.keyboard.press("Delete");
  await page.keyboard.press("t");
  await settled(page);
  const showcaseLook = await lookAt(page, await page.screenshot({ clip: LAYOUT_CLIP }));
  const showcase = {
    camera: await camera.textContent(),
    placements: await page.locator("#edit-state").getAttribute("data-placements"),
    mode: await editor.getAttribute("data-mode"),
  };

  await page.keyboard.press("Escape");
  await expect(editor).toHaveAttribute("data-showcase", "off");
  for (const panel of PANELS) await expect(page.locator(panel)).toBeVisible();
  await expect(page.locator(".showcase-bar")).toBeHidden();

  expect(editingLook.markerPixels).toBeGreaterThan(0);
  expect({ ...showcase, markerPixels: showcaseLook.markerPixels }).toEqual({
    camera: view,
    placements,
    mode: "select",
    markerPixels: 0,
  });
  await expect(editor).toHaveAttribute("data-selection-count", selected ?? "");
});

test("Save picture saves the 3D view and the 2D plan at the canvas size, named after the world, with none of the editor's overlays, and twice the size on request", async ({
  page,
}) => {
  await openMainStreet(page);
  const menu = page.locator(".world-menu");
  await menu.locator("> summary").click();
  const canvas = await canvasSize(page);
  await settled(page);
  const orbitView = await lookAt(page, await page.screenshot({ clip: LAYOUT_CLIP }));
  const orbit = await savedPicture(page, '.world-menu [data-action="save-picture"]');
  await expect(menu.locator('[data-picture="saved"]')).toContainText(orbit.name);
  await page.keyboard.press("p");
  await expect(page.locator(".view-controls")).toHaveAttribute("data-view", "plan");
  for (let step = 0; step < PLAN_ZOOM_STEPS; step++) await page.keyboard.press("=");
  const camera = page.locator("#camera-state");
  await expect.poll(async () => resting(page, camera)).toBe(true);
  await expect(page.locator(".editor")).toHaveAttribute("data-meshes", "settled");
  await settled(page);
  const planView = await lookAt(page, await page.screenshot({ clip: LAYOUT_CLIP }));
  const plan = await savedPicture(page, '.world-menu [data-action="save-picture-2x"]');

  expect([orbitView.markerPixels, planView.markerPixels].every((count) => count > 0)).toBe(true);
  expect([
    { name: orbit.name, ...(await lookAt(page, orbit.bytes)) },
    { name: plan.name, ...(await lookAt(page, plan.bytes)) },
  ]).toEqual([
    { name: "Main-street.3d.png", ...canvas, markerPixels: 0 },
    {
      name: "Main-street.plan.2x.png",
      widthPx: canvas.widthPx * 2,
      heightPx: canvas.heightPx * 2,
      markerPixels: 0,
    },
  ]);
  expect(await canvasSize(page)).toEqual(canvas);
});
