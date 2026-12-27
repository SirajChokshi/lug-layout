import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import {
  EditorPage,
  STUD,
  TRACK_ITEM,
  curveFarthestFrom,
  nearestLattice,
  type LatticePoint,
  type ScreenPoint,
} from "./editor-page.ts";

const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);
const WEBGL_ERROR = /GL_INVALID|GL_OUT_OF_MEMORY/u;
const HEADINGS = 16;
const EAST = 0;
const WEST = HEADINGS / 2;
const OVERLAY_HIDDEN =
  ".scene-labels, .placement-chip, .tool-hud, .hotbar-dock { display: none !important; }";
const OFF_CANVAS: ScreenPoint = { sx: 1, sy: 1 };
const SCALE_SPAN_LDU = 8 * STUD;
const LEAST_PX_PER_LDU = 0.12;
const MOST_PX_PER_LDU = 0.2;
const ZOOM_STEP = 100;
const ZOOM_STEPS = 16;
const CHANGED_CHANNEL = 24;
const DRAWN_SHARE_OF_FOOTPRINT = 1 / 8;
const DRAWN_SHARE_OF_LENGTH = 0.7;

interface Drawn {
  readonly areaPx: number;
  readonly extentPx: number;
}

async function planAtRest(page: Page): Promise<void> {
  await expect(
    page.locator("#camera-state"),
    "the frame loop owes the 2D plan no frame: it isn't waiting on the GPU and the backend needs none",
  ).toHaveAttribute("data-frame-owed", "false");
  await expect(page.locator("#camera-state")).toHaveAttribute("data-glide-settled", "true");
  await expect(page.locator(".editor")).toHaveAttribute("data-meshes", "settled");
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            new Promise<boolean>((resolve) => {
              const camera = document.getElementById("camera-state");
              const editor = document.querySelector(".editor");
              const before = camera?.dataset["renderedFrames"];
              const owedBefore = camera?.dataset["frameOwed"];
              requestAnimationFrame(() =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() =>
                    resolve(
                      before !== undefined &&
                        owedBefore === "false" &&
                        camera?.dataset["frameOwed"] === "false" &&
                        camera.dataset["renderedFrames"] === before &&
                        camera.dataset["glideSettled"] === "true" &&
                        editor?.getAttribute("data-meshes") === "settled",
                    ),
                  ),
                ),
              );
            }),
        ),
      {
        message:
          "the 2D plan owes no frame and draws none across consecutive frames, with its camera at rest and every wanted mesh loaded",
      },
    )
    .toBe(true);
}

async function pxPerLdu(editor: EditorPage, at: LatticePoint): Promise<number> {
  const centre = await editor.screenOf(at);
  const east = await editor.screenOf({ x: at.x + SCALE_SPAN_LDU, z: at.z });
  return Math.hypot(east.sx - centre.sx, east.sy - centre.sy) / SCALE_SPAN_LDU;
}

async function zoomOnto(editor: EditorPage, at: LatticePoint): Promise<number> {
  for (let step = 0; step < ZOOM_STEPS; step++) {
    const scale = await pxPerLdu(editor, at);
    if (scale < LEAST_PX_PER_LDU) await editor.zoomAt(at, -ZOOM_STEP);
    else if (scale > MOST_PX_PER_LDU) await editor.zoomAt(at, ZOOM_STEP);
    else return scale;
  }
  throw new Error(`the plan never reached ${LEAST_PX_PER_LDU} to ${MOST_PX_PER_LDU} px per LDU`);
}

async function planAround(page: Page, centre: ScreenPoint, reachPx: number): Promise<Buffer> {
  await page.keyboard.press("Escape");
  await page.mouse.move(OFF_CANVAS.sx, OFF_CANVAS.sy);
  await expect(page.locator("#edit-state")).not.toHaveAttribute("data-held-item", /./u);
  await planAtRest(page);
  const style = await page.addStyleTag({ content: OVERLAY_HIDDEN });
  const png = await page.screenshot({
    clip: {
      x: centre.sx - reachPx,
      y: centre.sy - reachPx,
      width: 2 * reachPx,
      height: 2 * reachPx,
    },
  });
  await style.evaluate((node) => node.parentNode?.removeChild(node));
  return png;
}

function drawnBetween(page: Page, before: Buffer, after: Buffer, cssWidth: number): Promise<Drawn> {
  return page.evaluate(
    async ({ beforeBytes, afterBytes, changedChannel, width }) => {
      const [was, now] = await Promise.all(
        [beforeBytes, afterBytes].map(async (bytes) => {
          const bitmap = await createImageBitmap(
            new Blob([Uint8Array.from(atob(bytes ?? ""), (c) => c.charCodeAt(0))], {
              type: "image/png",
            }),
          );
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
          const context = canvas.getContext("2d");
          if (!context) throw new Error("no 2D canvas to read the screenshot back");
          context.drawImage(bitmap, 0, 0);
          return context.getImageData(0, 0, bitmap.width, bitmap.height);
        }),
      );
      if (!was || !now) throw new Error("both screenshots are read back");
      let changed = 0;
      let minX = now.width;
      let minY = now.height;
      let maxX = -1;
      let maxY = -1;
      for (let y = 0; y < now.height; y++) {
        for (let x = 0; x < now.width; x++) {
          const o = (y * now.width + x) * 4;
          const difference = Math.max(
            Math.abs((now.data[o] ?? 0) - (was.data[o] ?? 0)),
            Math.abs((now.data[o + 1] ?? 0) - (was.data[o + 1] ?? 0)),
            Math.abs((now.data[o + 2] ?? 0) - (was.data[o + 2] ?? 0)),
          );
          if (difference < changedChannel) continue;
          changed++;
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
        }
      }
      const cssPerPx = width / now.width;
      return {
        areaPx: changed * cssPerPx * cssPerPx,
        extentPx: changed === 0 ? 0 : Math.hypot(maxX - minX + 1, maxY - minY + 1) * cssPerPx,
      };
    },
    {
      beforeBytes: before.toString("base64"),
      afterBytes: after.toString("base64"),
      changedChannel: CHANGED_CHANNEL,
      width: cssWidth,
    },
  );
}

test("a user's own wagons set on hand-drawn track draw in the 2D plan where they were set, with no WebGL error", async ({
  page,
}) => {
  const webglErrors: string[] = [];
  page.on("console", (message) => {
    if (WEBGL_ERROR.test(message.text())) webglErrors.push(message.text());
  });
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -400, z: 0 }, { x: 400, z: 0 });
  const ends = await editor.trackEnds();
  const east = ends.find((end) => end.heading === EAST);
  const west = ends.find((end) => end.heading === WEST);
  if (!east || !west) throw new Error(`a straight run has two ends: ${JSON.stringify(ends)}`);
  expect((await editor.dragTrack(nearestLattice(east), nearestLattice(west))).openEnds).toBe(0);
  await editor.escape();
  const wagons = await editor.importModel(MY_WAGONS);
  expect(wagons.status, wagons.text).toBe("placeable");
  const setAt = curveFarthestFrom(await editor.trackRoutes(), []);
  const { wide, deep } = await editor.itemStuds(wagons.item);

  await editor.chooseMode("plan");
  const scale = await zoomOnto(editor, setAt);
  const lengthPx = Math.max(wide, deep) * STUD * scale;
  const footprintPx = wide * deep * STUD * STUD * scale * scale;
  const centre = await editor.screenOf(setAt);
  const empty = await planAround(page, centre, lengthPx);
  await editor.placeAt(wagons.item, setAt);
  expect(await editor.trainsOnRails()).toBe(1);
  const drawn = await drawnBetween(
    page,
    empty,
    await planAround(page, centre, lengthPx),
    2 * lengthPx,
  );

  expect(webglErrors).toEqual([]);
  expect(
    drawn.areaPx,
    `px² the wagons drew around ${setAt.x}, ${setAt.z} LDU, of their ${Math.round(footprintPx)} px² footprint`,
  ).toBeGreaterThanOrEqual(footprintPx * DRAWN_SHARE_OF_FOOTPRINT);
  expect(
    drawn.extentPx,
    `px the wagons' drawing spans around ${setAt.x}, ${setAt.z} LDU, of their ${Math.round(lengthPx)} px length`,
  ).toBeGreaterThanOrEqual(lengthPx * DRAWN_SHARE_OF_LENGTH);
});
