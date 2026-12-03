const CHANNELS = 4;
const ALPHA = 3;
const OPAQUE = 255;
const UNPREMULTIPLY_NUMERATOR = 0xff_00_00_00;
const SCALE_ONE = 2 ** 24;
const SCALE_HALF = 2 ** 23;

function unpremultiplied(component: number, alpha: number): number {
  const scale = Math.floor(UNPREMULTIPLY_NUMERATOR / alpha);
  return Math.floor((scale * component + SCALE_HALF) / SCALE_ONE);
}

export function uprightUnpremultiplied(
  pixels: Uint8Array,
  sizePx: number,
  out: Uint8ClampedArray,
): void {
  const row = sizePx * CHANNELS;
  for (let y = 0; y < sizePx; y++) {
    const from = (sizePx - 1 - y) * row;
    const to = y * row;
    for (let x = 0; x < row; x += CHANNELS) {
      const alpha = pixels[from + x + ALPHA] ?? 0;
      for (let c = 0; c < ALPHA; c++) {
        const value = pixels[from + x + c] ?? 0;
        out[to + x + c] =
          alpha === OPAQUE ? value : alpha === 0 ? 0 : unpremultiplied(value, alpha);
      }
      out[to + x + ALPHA] = alpha;
    }
  }
}

function dataUrlOf(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(String(reader.result)));
    reader.addEventListener("error", () => reject(reader.error));
    reader.readAsDataURL(blob);
  });
}

export async function pngDataUrl(pixels: Uint8Array, sizePx: number): Promise<string> {
  const image = new ImageData(sizePx, sizePx);
  uprightUnpremultiplied(pixels, sizePx, image.data);
  const canvas = new OffscreenCanvas(sizePx, sizePx);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("the browser gave no 2D canvas to encode a thumbnail");
  context.putImageData(image, 0, 0);
  return dataUrlOf(await canvas.convertToBlob({ type: "image/png" }));
}
