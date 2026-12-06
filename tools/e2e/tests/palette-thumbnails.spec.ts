import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage } from "./editor-page.ts";

const MY_STRAIGHT = fileURLToPath(
  new URL("../../../packages/test-fixtures/mils/my-mils-straight.ldr", import.meta.url),
);
const THUMBNAIL_TIMEOUT_MS = 60_000;
const WEBGL_ERROR = /GL_INVALID|GL_OUT_OF_MEMORY/u;
const MIN_COVERED_SHARE = 0.05;

interface ReadbackWindow {
  syncWebglReadbacks: string[];
}

function watchSyncWebglReadbacks(): void {
  const webgl = new WeakSet<HTMLCanvasElement>();
  const readbacks: string[] = [];
  Object.assign(window, { syncWebglReadbacks: readbacks });
  const canvas = HTMLCanvasElement.prototype;
  const getContext = canvas.getContext;
  Object.defineProperty(canvas, "getContext", {
    value(this: HTMLCanvasElement, ...args: unknown[]): unknown {
      const context: unknown = Reflect.apply(getContext, this, args);
      if (context instanceof WebGL2RenderingContext || context instanceof WebGLRenderingContext) {
        webgl.add(this);
      }
      return context;
    },
  });
  for (const name of ["toDataURL", "toBlob"] as const) {
    const original = canvas[name];
    Object.defineProperty(canvas, name, {
      value(this: HTMLCanvasElement, ...args: unknown[]): unknown {
        if (webgl.has(this)) readbacks.push(name);
        return Reflect.apply(original, this, args);
      },
    });
  }
  const context = WebGL2RenderingContext.prototype;
  const readPixels = context.readPixels;
  Object.defineProperty(context, "readPixels", {
    value(this: WebGL2RenderingContext, ...args: unknown[]): unknown {
      if (ArrayBuffer.isView(args[args.length - 1])) readbacks.push("readPixels");
      return Reflect.apply(readPixels, this, args);
    },
  });
}

test("a user's own model gets a library thumbnail that shows it, drawn with no WebGL error and no synchronous readback of a WebGL canvas, so drawing it never holds up the page", async ({
  page,
}) => {
  await page.addInitScript(watchSyncWebglReadbacks);
  const glErrors: string[] = [];
  page.on("console", (message) => {
    if (WEBGL_ERROR.test(message.text())) glErrors.push(message.text());
  });
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(MY_STRAIGHT);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  await editor.escape();

  const thumbnail = page.locator(`.palette img.palette-thumb[data-thumb="${imported.item}"]`);
  await thumbnail.waitFor({ timeout: THUMBNAIL_TIMEOUT_MS });
  const coveredShare = await thumbnail.evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) return 0;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let covered = 0;
    for (let alpha = 3; alpha < data.length; alpha += 4) if ((data[alpha] ?? 0) > 0) covered += 1;
    return covered / (canvas.width * canvas.height);
  });
  const syncReadbacks = await page.evaluate(
    () => (window as unknown as ReadbackWindow).syncWebglReadbacks,
  );

  expect({
    showsTheModel: coveredShare > MIN_COVERED_SHARE,
    syncReadbacks,
    glErrors,
  }).toEqual({ showsTheModel: true, syncReadbacks: [], glErrors: [] });
  await thumbnail.screenshot({ path: test.info().outputPath("my-straight-thumbnail.png") });
});
