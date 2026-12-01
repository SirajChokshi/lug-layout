import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, type LatticePoint, type ScreenPoint } from "./editor-page.ts";

const GREEN_BASEPLATE = "ldraw:3811@2";
const MODEL_FILE = "my-ticket-booth.ldr";
const BASEPLATE_AT: LatticePoint = { x: 0, z: 0 };
const HELD_AT: LatticePoint = { x: 0, z: 0 };
const FOOTPRINT_X_LDU = 160;
const FOOTPRINT_Z_LDU = 80;
const ZOOM_STEP = 100;
const ZOOM_STEPS = 16;
const LEAST_PX_PER_LDU = 0.8;
const MOST_PX_PER_LDU = 2;
const CAPTURE_MARGIN_PX = 60;
const INK_MAX = 170;
const NEUTRAL_SPREAD = 24;
const HALO_MIN = 200;
const REFUSED_MIN_RED = 150;
const REFUSED_LEAD = 60;
const EDGE_BAND_PX = 2;
const ARROW_REACH_PX = 22;
const SIZE_SLACK_PX = 5;
const OVERLAY_HIDDEN = ".scene-labels, .placement-chip { display: none !important; }";
const AWAY_PX = 300;

type Side = "-x" | "+x" | "-z" | "+z";

interface Inked {
  readonly ink: number;
  readonly halo: number;
  readonly refused: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly sparsestEdge: "left" | "right" | "top" | "bottom";
}

interface ScreenAxes {
  readonly pxPerLdu: number;
  readonly plusXRight: boolean;
  readonly plusZDown: boolean;
}

function ticketBooth(): string {
  return [
    "0 My ticket booth, a user's own model built from official parts",
    `0 Name: ${MODEL_FILE}`,
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 1 0 0 0 1 0 0 0 1 0 0 0 1 3035.dat",
    "1 14 -40 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 14 40 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 19 0 -32 0 1 0 0 0 1 0 0 0 1 3460.dat",
    "",
  ].join("\n");
}

async function frames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

async function zoomOntoFootprint(editor: EditorPage): Promise<ScreenAxes> {
  for (let step = 0; step < ZOOM_STEPS; step++) {
    const axes = await screenAxes(editor);
    if (axes.pxPerLdu < LEAST_PX_PER_LDU) await editor.zoomAt(HELD_AT, -ZOOM_STEP);
    else if (axes.pxPerLdu > MOST_PX_PER_LDU) await editor.zoomAt(HELD_AT, ZOOM_STEP);
    else return axes;
  }
  throw new Error(`${ZOOM_STEPS} wheel steps didn't bring the footprint to a readable size`);
}

async function screenAxes(editor: EditorPage): Promise<ScreenAxes> {
  const at = await editor.screenOf(HELD_AT);
  const east = await editor.screenOf({ x: HELD_AT.x + FOOTPRINT_X_LDU, z: HELD_AT.z });
  const south = await editor.screenOf({ x: HELD_AT.x, z: HELD_AT.z + FOOTPRINT_X_LDU });
  return {
    pxPerLdu: Math.hypot(east.sx - at.sx, east.sy - at.sy) / FOOTPRINT_X_LDU,
    plusXRight: east.sx > at.sx,
    plusZDown: south.sy > at.sy,
  };
}

function sideOf(edge: Inked["sparsestEdge"], axes: ScreenAxes): Side {
  switch (edge) {
    case "left":
      return axes.plusXRight ? "-x" : "+x";
    case "right":
      return axes.plusXRight ? "+x" : "-x";
    case "top":
      return axes.plusZDown ? "-z" : "+z";
    case "bottom":
      return axes.plusZDown ? "+z" : "-z";
    default: {
      const unhandled: never = edge;
      throw new Error(`unhandled edge ${String(unhandled)}`);
    }
  }
}

async function inkedAround(
  page: Page,
  name: string,
  centre: ScreenPoint,
  reachPx: number,
): Promise<Inked> {
  const style = await page.addStyleTag({ content: OVERLAY_HIDDEN });
  await frames(page);
  const clip = {
    x: centre.sx - reachPx,
    y: centre.sy - reachPx,
    width: 2 * reachPx,
    height: 2 * reachPx,
  };
  const png = await page.screenshot({ clip, path: test.info().outputPath(`${name}.png`) });
  await style.evaluate((node) => node.parentNode?.removeChild(node));
  return page.evaluate(
    async ({ bytes, cssWidth, limits }) => {
      const bitmap = await createImageBitmap(
        new Blob([new Uint8Array(bytes)], { type: "image/png" }),
      );
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no 2D canvas to read the screenshot back");
      context.drawImage(bitmap, 0, 0);
      const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
      const lined = new Uint8Array(width * height);
      let ink = 0;
      let halo = 0;
      let refused = 0;
      let minX = width;
      let minY = height;
      let maxX = -1;
      let maxY = -1;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const o = (y * width + x) * 4;
          const r = data[o] ?? 0;
          const g = data[o + 1] ?? 0;
          const b = data[o + 2] ?? 0;
          const isInk =
            Math.max(r, g, b) <= limits.inkMax &&
            Math.max(r, g, b) - Math.min(r, g, b) <= limits.neutralSpread;
          const isRefused =
            r >= limits.refusedMinRed &&
            r - Math.max(g, b) >= limits.refusedLead &&
            Math.abs(g - b) <= limits.neutralSpread;
          if (
            Math.min(r, g, b) >= limits.haloMin &&
            Math.max(r, g, b) - Math.min(r, g, b) <= limits.neutralSpread
          ) {
            halo++;
          }
          if (isInk) ink++;
          if (isRefused) refused++;
          if (!isInk && !isRefused) continue;
          lined[y * width + x] = 1;
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
        }
      }
      const band = (fromX: number, toX: number, fromY: number, toY: number): number => {
        let count = 0;
        for (let y = Math.max(fromY, 0); y <= Math.min(toY, height - 1); y++) {
          for (let x = Math.max(fromX, 0); x <= Math.min(toX, width - 1); x++) {
            count += lined[y * width + x] ?? 0;
          }
        }
        return count;
      };
      const reach = limits.bandPx - 1;
      const edges = {
        left: band(minX, minX + reach, minY, maxY),
        right: band(maxX - reach, maxX, minY, maxY),
        top: band(minX, maxX, minY, minY + reach),
        bottom: band(minX, maxX, maxY - reach, maxY),
      };
      const sparsestEdge = (Object.keys(edges) as Array<keyof typeof edges>).reduce((a, b) =>
        edges[b] < edges[a] ? b : a,
      );
      const cssPerPx = cssWidth / width;
      return {
        ink,
        halo,
        refused,
        widthPx: maxX < 0 ? 0 : (maxX - minX + 1) * cssPerPx,
        heightPx: maxY < 0 ? 0 : (maxY - minY + 1) * cssPerPx,
        sparsestEdge,
      };
    },
    {
      bytes: [...png],
      cssWidth: clip.width,
      limits: {
        inkMax: INK_MAX,
        neutralSpread: NEUTRAL_SPREAD,
        haloMin: HALO_MIN,
        refusedMinRed: REFUSED_MIN_RED,
        refusedLead: REFUSED_LEAD,
        bandPx: EDGE_BAND_PX,
      },
    },
  );
}

test("in the 2D plan a user's own model held over a green baseplate is outlined along its footprint in ink on a white halo, with an arrow off the side its file faces that turns with R, and the outline turns the refusal colour where it can't go", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const modelFile = test.info().outputPath(MODEL_FILE);
  await writeFile(modelFile, ticketBooth());
  const model = await editor.importModel(modelFile);
  expect(model.status, model.text).toBe("placeable");
  await editor.escape();
  await editor.placeAt(GREEN_BASEPLATE, BASEPLATE_AT);
  await editor.escape();
  await page.locator('[data-action="view-plan"]').click();
  await expect(page.locator(".view-controls")).toHaveAttribute("data-view", "plan");
  await editor.zoom(-ZOOM_STEP);
  const axes = await zoomOntoFootprint(editor);
  const reachPx = FOOTPRINT_X_LDU * axes.pxPerLdu + CAPTURE_MARGIN_PX;
  const long = FOOTPRINT_X_LDU * axes.pxPerLdu;
  const short = FOOTPRINT_Z_LDU * axes.pxPerLdu;

  const point = await editor.aim(model.item, HELD_AT, 0);
  await editor.hoverIn("assist");
  const facing = await inkedAround(page, "held-facing", point, reachPx);
  await editor.turnGhostTo(1);
  await editor.hoverIn("assist");
  const turned = await inkedAround(page, "held-turned", point, reachPx);
  await editor.turnGhostTo(0);
  await page.mouse.click(point.sx, point.sy);
  await page.mouse.move(point.sx + AWAY_PX, point.sy);
  await page.mouse.move(point.sx, point.sy, { steps: 4 });
  await editor.hoverIn("assist");
  const refusedHover = await editor.hoverPlacement();
  const refused = await inkedAround(page, "held-refused", point, reachPx);

  expect({
    facing: {
      inked: facing.ink > 0 && facing.halo > 0,
      side: sideOf(facing.sparsestEdge, axes),
    },
    turned: {
      inked: turned.ink > 0 && turned.halo > 0,
      side: sideOf(turned.sparsestEdge, axes),
    },
    refused: {
      accepted: refusedHover?.accepted ?? null,
      redInk: refused.refused > facing.ink / 2,
      darkInk: refused.ink < facing.ink / 4,
    },
  }).toEqual({
    facing: { inked: true, side: "+z" },
    turned: { inked: true, side: "+x" },
    refused: { accepted: false, redInk: true, darkInk: true },
  });
  expect(Math.abs(facing.widthPx - long)).toBeLessThan(SIZE_SLACK_PX);
  expect(Math.abs(facing.heightPx - short - ARROW_REACH_PX)).toBeLessThan(SIZE_SLACK_PX);
  expect(Math.abs(turned.widthPx - short - ARROW_REACH_PX)).toBeLessThan(SIZE_SLACK_PX);
  expect(Math.abs(turned.heightPx - long)).toBeLessThan(SIZE_SLACK_PX);
});
