import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import {
  EditorPage,
  STUD,
  layoutIdle,
  type LatticePoint,
  type ScreenPoint,
} from "./editor-page.ts";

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
const REFUSED_GREEN_BLUE_SPREAD = 8;
const WARNED_MIN_RED = 130;
const WARNED_LEAD = 120;
const WARNED_RED_OVER_GREEN = 30;
const SIZE_SLACK_PX = 5;
const STRAIGHT_PIECE = "track-piece:ldraw:74746";
const TABLE_UNDER_HALF: readonly [LatticePoint, LatticePoint] = [
  { x: -800, z: -800 },
  { x: 0, z: 800 },
];
const MOVED_TO: LatticePoint = { x: 0, z: 160 };
const MOVED_ONTO_TABLE: LatticePoint = { x: -160, z: 160 };
const PIECE_ON_TABLE: LatticePoint = { x: -640, z: -280 };
const PIECE_OVER_BOOTH: LatticePoint = { x: -160, z: 0 };
const PIECE_OVER_EDGE: LatticePoint = { x: -160, z: 320 };
const LEAST_TRACK_PX_PER_LDU = 0.5;
const MOST_TRACK_PX_PER_LDU = 0.8;
const TIGHT_MARGIN_PX = 40;
const MARKED_PX = 40;
const DRAG_STEPS = 6;
const TABLE_ZOOM_OUT = 400;
const OVERLAY_HIDDEN =
  ".scene-labels, .placement-chip, .tool-hud, .hotbar-dock { display: none !important; }";
const AWAY_PX = 300;
const OFF_CANVAS: ScreenPoint = { sx: 1, sy: 1 };

interface Inked {
  readonly ink: number;
  readonly halo: number;
  readonly refused: number;
  readonly warned: number;
  readonly widthPx: number;
  readonly heightPx: number;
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
  await layoutIdle(page);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

async function zoomOntoFootprint(
  editor: EditorPage,
  least = LEAST_PX_PER_LDU,
  most = MOST_PX_PER_LDU,
): Promise<number> {
  for (let step = 0; step < ZOOM_STEPS; step++) {
    const pxPerLdu = await screenScale(editor);
    if (pxPerLdu < least) await editor.zoomAt(HELD_AT, -ZOOM_STEP);
    else if (pxPerLdu > most) await editor.zoomAt(HELD_AT, ZOOM_STEP);
    else return pxPerLdu;
  }
  throw new Error(`${ZOOM_STEPS} wheel steps didn't bring the footprint to a readable size`);
}

async function screenScale(editor: EditorPage): Promise<number> {
  const at = await editor.screenOf(HELD_AT);
  const east = await editor.screenOf({ x: HELD_AT.x + FOOTPRINT_X_LDU, z: HELD_AT.z });
  return Math.hypot(east.sx - at.sx, east.sy - at.sy) / FOOTPRINT_X_LDU;
}

function clipAround(centre: ScreenPoint, reachPx: number) {
  return {
    x: centre.sx - reachPx,
    y: centre.sy - reachPx,
    width: 2 * reachPx,
    height: 2 * reachPx,
  };
}

async function shotAround(
  page: Page,
  name: string,
  centre: ScreenPoint,
  reachPx: number,
): Promise<Buffer> {
  const style = await page.addStyleTag({ content: OVERLAY_HIDDEN });
  await frames(page);
  const png = await page.screenshot({
    clip: clipAround(centre, reachPx),
    path: test.info().outputPath(`${name}.png`),
  });
  await style.evaluate((node) => node.parentNode?.removeChild(node));
  return png;
}

async function inkedAround(
  page: Page,
  name: string,
  centre: ScreenPoint,
  reachPx: number,
  before: Buffer | null = null,
): Promise<Inked> {
  const png = await shotAround(page, name, centre, reachPx);
  return page.evaluate(
    async ({ bytes, beforeBytes, cssWidth, limits }) => {
      const [shot, unheld] = await Promise.all(
        [bytes, beforeBytes].map(async (encoded) => {
          if (encoded === null) return null;
          const bitmap = await createImageBitmap(
            new Blob([new Uint8Array(encoded)], { type: "image/png" }),
          );
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
          const context = canvas.getContext("2d");
          if (!context) throw new Error("no 2D canvas to read the screenshot back");
          context.drawImage(bitmap, 0, 0);
          return context.getImageData(0, 0, bitmap.width, bitmap.height);
        }),
      );
      if (!shot) throw new Error("no screenshot to read");
      const classes = (data: Uint8ClampedArray, o: number) => {
        const r = data[o] ?? 0;
        const g = data[o + 1] ?? 0;
        const b = data[o + 2] ?? 0;
        const isRefused =
          r >= limits.refusedMinRed &&
          r - Math.max(g, b) >= limits.refusedLead &&
          Math.abs(g - b) <= limits.refusedGreenBlueSpread;
        return {
          isInk:
            Math.max(r, g, b) <= limits.inkMax &&
            Math.max(r, g, b) - Math.min(r, g, b) <= limits.neutralSpread,
          isHalo:
            Math.min(r, g, b) >= limits.haloMin &&
            Math.max(r, g, b) - Math.min(r, g, b) <= limits.neutralSpread,
          isRefused,
          isWarned:
            r >= limits.warnedMinRed &&
            r - b >= limits.warnedLead &&
            r - g >= limits.warnedRedOverGreen &&
            !isRefused,
        };
      };
      const { data, width, height } = shot;
      const earlier = unheld?.data ?? null;
      const none = { isInk: false, isHalo: false, isRefused: false, isWarned: false };
      let ink = 0;
      let halo = 0;
      let refused = 0;
      let warned = 0;
      let minX = width;
      let minY = height;
      let maxX = -1;
      let maxY = -1;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const o = (y * width + x) * 4;
          const now = classes(data, o);
          const was = earlier === null ? none : classes(earlier, o);
          const isInk = now.isInk && !was.isInk;
          const isRefused = now.isRefused && !was.isRefused;
          if (now.isHalo && !was.isHalo) halo++;
          if (now.isWarned && !was.isWarned) warned++;
          if (isInk) ink++;
          if (isRefused) refused++;
          if (!isInk && !isRefused) continue;
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
        }
      }
      const cssPerPx = cssWidth / width;
      return {
        ink,
        halo,
        refused,
        warned,
        widthPx: maxX < 0 ? 0 : (maxX - minX + 1) * cssPerPx,
        heightPx: maxY < 0 ? 0 : (maxY - minY + 1) * cssPerPx,
      };
    },
    {
      bytes: [...png],
      beforeBytes: before === null ? null : [...before],
      cssWidth: clipAround(centre, reachPx).width,
      limits: {
        inkMax: INK_MAX,
        neutralSpread: NEUTRAL_SPREAD,
        haloMin: HALO_MIN,
        refusedMinRed: REFUSED_MIN_RED,
        refusedLead: REFUSED_LEAD,
        refusedGreenBlueSpread: REFUSED_GREEN_BLUE_SPREAD,
        warnedMinRed: WARNED_MIN_RED,
        warnedLead: WARNED_LEAD,
        warnedRedOverGreen: WARNED_RED_OVER_GREEN,
      },
    },
  );
}

interface BoothInThePlan {
  readonly editor: EditorPage;
  readonly item: string;
  readonly pxPerLdu: number;
}

async function boothOverBaseplateInThePlan(page: Page): Promise<BoothInThePlan> {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const modelFile = test.info().outputPath(MODEL_FILE);
  await writeFile(modelFile, ticketBooth());
  const model = await editor.importModel(modelFile);
  expect(model.status, model.text).toBe("placeable");
  await editor.escape();
  await editor.placeAt(GREEN_BASEPLATE, BASEPLATE_AT);
  await editor.escape();
  await page.locator('.view-controls [data-action="view-plan"]').click();
  await expect(page.locator(".view-controls")).toHaveAttribute("data-view", "plan");
  await editor.zoom(-ZOOM_STEP);
  return { editor, item: model.item, pxPerLdu: await zoomOntoFootprint(editor) };
}

test("in the 2D plan a user's own model held over a green baseplate is outlined along its footprint in ink on a white halo, the outline turns with R, and it takes the refusal colour where the model can't go", async ({
  page,
}) => {
  const { editor, item, pxPerLdu } = await boothOverBaseplateInThePlan(page);
  const reachPx = FOOTPRINT_X_LDU * pxPerLdu + CAPTURE_MARGIN_PX;
  const long = FOOTPRINT_X_LDU * pxPerLdu;
  const short = FOOTPRINT_Z_LDU * pxPerLdu;

  const point = await editor.aim(item, HELD_AT, 0);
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
    facing: facing.ink > 0 && facing.halo > 0,
    turned: turned.ink > 0 && turned.halo > 0,
    refused: {
      accepted: refusedHover?.accepted ?? null,
      redInk: refused.refused > facing.ink / 2,
      darkInk: refused.ink < facing.ink / 4,
    },
  }).toEqual({
    facing: true,
    turned: true,
    refused: { accepted: false, redInk: true, darkInk: true },
  });
  expect(Math.abs(facing.widthPx - long)).toBeLessThan(SIZE_SLACK_PX);
  expect(Math.abs(facing.heightPx - short)).toBeLessThan(SIZE_SLACK_PX);
  expect(Math.abs(turned.widthPx - short)).toBeLessThan(SIZE_SLACK_PX);
  expect(Math.abs(turned.heightPx - long)).toBeLessThan(SIZE_SLACK_PX);
});

test("in the 2D plan a moved selection and the track tool's held pieces draw from their own glyphs in ink on a white halo, a refused piece in the refusal colour, and a moved selection or a piece over a table's edge in the overhang colour", async ({
  page,
}) => {
  const { editor, item } = await boothOverBaseplateInThePlan(page);
  await editor.zoom(TABLE_ZOOM_OUT);
  await editor.drawTable(...TABLE_UNDER_HALF);
  const pxPerLdu = await zoomOntoFootprint(editor, LEAST_TRACK_PX_PER_LDU, MOST_TRACK_PX_PER_LDU);
  const reachPx = (FOOTPRINT_X_LDU / 2) * pxPerLdu + TIGHT_MARGIN_PX;
  const long = FOOTPRINT_X_LDU * pxPerLdu;
  const short = FOOTPRINT_Z_LDU * pxPerLdu;
  await editor.placeAt(item, HELD_AT);
  await editor.escape();

  await editor.select(HELD_AT);
  const grab = await editor.screenOf(HELD_AT);
  const moved = await editor.screenOf(MOVED_TO);
  const movedOn = await editor.screenOf(MOVED_ONTO_TABLE);
  await page.mouse.move(grab.sx, grab.sy);
  await page.mouse.down();
  await page.mouse.move(moved.sx, moved.sy, { steps: DRAG_STEPS });
  const movedOverEdge = await inkedAround(page, "moved-over-edge", moved, reachPx);
  await page.mouse.move(movedOn.sx, movedOn.sy, { steps: DRAG_STEPS });
  const movedSelection = await inkedAround(page, "moved-selection", movedOn, reachPx);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await editor.escape();

  const halfLength = ((await editor.pieceStuds(STRAIGHT_PIECE)) / 2) * STUD;
  const pieceReachPx = halfLength * pxPerLdu + TIGHT_MARGIN_PX;
  const pieceAt = async (at: LatticePoint) => ({
    aim: await editor.screenOf(at),
    centre: await editor.screenOf({ x: at.x + halfLength, z: at.z }),
  });
  const onTable = await pieceAt(PIECE_ON_TABLE);
  const overBooth = await pieceAt(PIECE_OVER_BOOTH);
  const overEdge = await pieceAt(PIECE_OVER_EDGE);
  await page.mouse.move(OFF_CANVAS.sx, OFF_CANVAS.sy);
  const unheld = async (name: string, { centre }: { readonly centre: ScreenPoint }) =>
    shotAround(page, `${name}-unheld`, centre, pieceReachPx);
  const unheldOnTable = await unheld("piece-on-table", onTable);
  const unheldOverBooth = await unheld("piece-over-booth", overBooth);
  const unheldOverEdge = await unheld("piece-over-edge", overEdge);
  const holdPiece = async (
    name: string,
    { aim, centre }: { readonly aim: ScreenPoint; readonly centre: ScreenPoint },
    unheldShot: Buffer,
  ): Promise<Inked> => {
    await page.mouse.move(aim.sx, aim.sy, { steps: DRAG_STEPS });
    return inkedAround(page, name, centre, pieceReachPx, unheldShot);
  };
  await editor.choose(STRAIGHT_PIECE);
  const plainPiece = await holdPiece("piece-on-table", onTable, unheldOnTable);
  const refusedPiece = await holdPiece("piece-over-booth", overBooth, unheldOverBooth);
  const warnedPiece = await holdPiece("piece-over-edge", overEdge, unheldOverEdge);
  const hint = await editor.toolHint();
  const unlaid = new Set((await editor.footprints()).map((entry) => JSON.stringify(entry)));
  await editor.hoverAt(onTable.aim);
  await editor.clickAt(PIECE_ON_TABLE);
  const laid = (await editor.footprints()).find((entry) => !unlaid.has(JSON.stringify(entry)));
  if (!laid) throw new Error("the straight piece laid on the table has no footprint");
  const wide = (laid.box.maxX - laid.box.minX) / STUD;
  const deep = (laid.box.maxZ - laid.box.minZ) / STUD;

  expect({
    moved: movedSelection.ink > 0 && movedSelection.halo > 0,
    movedOverEdge: movedOverEdge.warned > MARKED_PX && movedOverEdge.halo > 0,
    plain: {
      outlined: plainPiece.ink > 0 && plainPiece.halo > 0,
      marked: plainPiece.refused + plainPiece.warned,
    },
    refused: refusedPiece.refused > MARKED_PX,
    warned: warnedPiece.warned > MARKED_PX,
    hint,
  }).toEqual({
    moved: true,
    movedOverEdge: true,
    plain: { outlined: true, marked: 0 },
    refused: true,
    warned: true,
    hint: expect.stringContaining("would overhang the tables"),
  });
  expect(Math.abs(movedSelection.widthPx - long)).toBeLessThan(SIZE_SLACK_PX);
  expect(Math.abs(movedSelection.heightPx - short)).toBeLessThan(SIZE_SLACK_PX);
  expect(plainPiece.widthPx).toBeGreaterThan((wide - 1) * STUD * pxPerLdu);
  expect(plainPiece.heightPx).toBeLessThan((deep + 1) * STUD * pxPerLdu);
});
