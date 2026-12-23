import { decode, decodedOrThrow } from "@brr/schema/decode";
import {
  STARTER_PICTURES_DIRECTORY,
  STARTER_PICTURES_FILE,
  STARTER_SHELF_FILE,
  StarterShelfV1,
  starterPicturePath,
  type StarterPicturesV1,
} from "@brr/schema/starters";
import { expect, test, type Page } from "@playwright/test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { STARTERS_ROOT, starterSource } from "../src/starter-picture-source.ts";

const READY_TIMEOUT_MS = 150_000;
const PICTURE_WIDTH = 640;
const PICTURE_HEIGHT = 400;
const CAPTION_BAND_PX = 28;
const LAYOUT_SATURATION = 40;
const BACKGROUND_TOLERANCE = 6;
const MARGIN = 0.04;
const WEBP_QUALITY = 0.86;

async function shelf(): Promise<ReadonlyArray<string>> {
  const text = await readFile(join(STARTERS_ROOT, STARTER_SHELF_FILE), "utf8");
  const decoded = decodedOrThrow(
    decode(StarterShelfV1, JSON.parse(text), STARTER_SHELF_FILE),
    "the starter shelf is invalid",
  );
  return decoded.starters.map((starter) => starter.world);
}

async function showcasePicture(page: Page, world: string): Promise<Buffer> {
  await page.goto("/?api=webgl2");
  const editor = page.locator(".editor");
  await expect(editor).toHaveAttribute("data-status", "ready", { timeout: READY_TIMEOUT_MS });
  await page.locator(`.welcome [data-starter="${world}"]`).click();
  await expect(page.locator(".welcome")).toHaveCount(0, { timeout: READY_TIMEOUT_MS });
  await expect(editor).toHaveAttribute("data-meshes", "settled", { timeout: READY_TIMEOUT_MS });
  await expect(editor).not.toHaveAttribute("data-far-tier", "loading", {
    timeout: READY_TIMEOUT_MS,
  });
  await page.keyboard.press("h");
  await expect(editor).toHaveAttribute("data-showcase", "on");
  await expect(editor).toHaveAttribute("data-meshes", "settled", { timeout: READY_TIMEOUT_MS });
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  const download = page.waitForEvent("download");
  await page.locator('.showcase-bar [data-action="save-picture"]').click();
  return readFile(await (await download).path());
}

async function tilePicture(page: Page, png: Buffer): Promise<Buffer> {
  const encoded = await page.evaluate(
    async ({
      base64,
      width,
      height,
      captionBand,
      saturation,
      backgroundTolerance,
      margin,
      quality,
    }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const source = new OffscreenCanvas(image.naturalWidth, image.naturalHeight - captionBand);
      const reader = source.getContext("2d");
      if (!reader) throw new Error("no 2D canvas to read the showcase picture with");
      reader.drawImage(image, 0, 0);
      const { data } = reader.getImageData(0, 0, source.width, source.height);
      const background = [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0];
      const bounds = (counts: (red: number, green: number, blue: number) => boolean) => {
        let left = source.width;
        let top = source.height;
        let right = -1;
        let bottom = -1;
        for (let y = 0; y < source.height; y++) {
          for (let x = 0; x < source.width; x++) {
            const i = (y * source.width + x) * 4;
            if (!counts(data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0)) continue;
            if (x < left) left = x;
            if (x > right) right = x;
            if (y < top) top = y;
            if (y > bottom) bottom = y;
          }
        }
        return { left, top, right, bottom };
      };
      const coloured = bounds(
        (red, green, blue) => Math.max(red, green, blue) - Math.min(red, green, blue) >= saturation,
      );
      const { left, top, right, bottom } =
        coloured.right >= 0
          ? coloured
          : bounds(
              (red, green, blue) =>
                Math.abs(red - (background[0] ?? 0)) > backgroundTolerance ||
                Math.abs(green - (background[1] ?? 0)) > backgroundTolerance ||
                Math.abs(blue - (background[2] ?? 0)) > backgroundTolerance,
            );
      if (right < 0) throw new Error("the showcase picture shows no layout");
      const aspect = width / height;
      const contentWidth = (right - left + 1) * (1 + 2 * margin);
      const contentHeight = (bottom - top + 1) * (1 + 2 * margin);
      const cropWidth = Math.max(contentWidth, contentHeight * aspect);
      const cropHeight = cropWidth / aspect;
      const cropLeft = (left + right + 1) / 2 - cropWidth / 2;
      const cropTop = (top + bottom + 1) / 2 - cropHeight / 2;
      const tile = new OffscreenCanvas(width, height);
      const painter = tile.getContext("2d");
      if (!painter) throw new Error("no 2D canvas to draw the tile picture on");
      painter.fillStyle = `rgb(${background.join(",")})`;
      painter.fillRect(0, 0, width, height);
      painter.imageSmoothingQuality = "high";
      painter.drawImage(source, cropLeft, cropTop, cropWidth, cropHeight, 0, 0, width, height);
      const blob = await tile.convertToBlob({ type: "image/webp", quality });
      if (blob.type !== "image/webp") throw new Error("this browser can't write WebP pictures");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return btoa(binary);
    },
    {
      base64: png.toString("base64"),
      width: PICTURE_WIDTH,
      height: PICTURE_HEIGHT,
      captionBand: CAPTION_BAND_PX,
      saturation: LAYOUT_SATURATION,
      backgroundTolerance: BACKGROUND_TOLERANCE,
      margin: MARGIN,
      quality: WEBP_QUALITY,
    },
  );
  return Buffer.from(encoded, "base64");
}

test("draws each starter's welcome tile picture from the starter as the editor's showcase saves it", async ({
  browser,
}) => {
  const worlds = await shelf();
  const directory = join(STARTERS_ROOT, STARTER_PICTURES_DIRECTORY);
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true });
  const pictures: StarterPicturesV1 = {};
  for (const world of worlds) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const picture = await tilePicture(page, await showcasePicture(page, world));
    await context.close();
    await writeFile(join(STARTERS_ROOT, starterPicturePath(world)), picture);
    pictures[world] = { source: await starterSource(world) };
  }
  await writeFile(
    join(STARTERS_ROOT, STARTER_PICTURES_FILE),
    `${JSON.stringify(pictures, null, 2)}\n`,
  );
});
