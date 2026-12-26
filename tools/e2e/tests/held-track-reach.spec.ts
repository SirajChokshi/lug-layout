import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, STUD, TRACK_ITEM, type ScreenPoint } from "./editor-page.ts";

const STRAIGHT_PIECE = "track-piece:ldraw:74746";
const HALF_TURN = 8;
const ZOOM_OUT = 700;
const OLD_REACH_LDU = 3 * STUD;
const AIM_PX = 12;
const TILT_STEP_PX = 40;
const AWAY_LDU = 8 * STUD;

const MY_SIDING = [
  "0 My siding",
  "0 Name: my-siding.ldr",
  "0 Author: lug-layout e2e (a user's file written at test time from official parts)",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 4 0 -8 0 1 0 0 0 1 0 0 0 1 3020.dat",
  "",
].join("\n");

interface Ahead {
  readonly end: ScreenPoint;
  readonly ux: number;
  readonly uy: number;
  readonly lduPerPx: number;
}

async function lowerTheView(page: Page, steps: number): Promise<void> {
  const box = await page.locator("canvas.scene").boundingBox();
  if (!box) throw new Error("the scene canvas has no box to drag the view from");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(x, y - steps * TILT_STEP_PX, { steps: steps * 4 });
  await page.mouse.up({ button: "right" });
}

async function aheadOfDeepEnd(editor: EditorPage): Promise<Ahead> {
  const ends = await editor.trackEnds();
  let best: Ahead | null = null;
  for (const end of ends) {
    const turn = (end.heading / (2 * HALF_TURN)) * 2 * Math.PI;
    const at = await editor.screenOf({ x: end.xLdu, z: end.zLdu });
    const out = await editor.screenOf({
      x: end.xLdu + Math.round(Math.cos(turn) * AWAY_LDU),
      z: end.zLdu + Math.round(Math.sin(turn) * AWAY_LDU),
    });
    const dx = out.sx - at.sx;
    const dy = out.sy - at.sy;
    const length = Math.hypot(dx, dy);
    const ahead = { end: at, ux: dx / length, uy: dy / length, lduPerPx: AWAY_LDU / length };
    if (best === null || ahead.lduPerPx > best.lduPerPx) best = ahead;
  }
  if (!best) throw new Error("no open end");
  return best;
}

function along(ahead: Ahead, px: number): ScreenPoint {
  return { sx: ahead.end.sx + ahead.ux * px, sy: ahead.end.sy + ahead.uy * px };
}

async function zoomedOutDepthRun(editor: EditorPage, page: Page): Promise<Ahead> {
  await editor.zoom(ZOOM_OUT);
  await lowerTheView(page, 2);
  await editor.choose(TRACK_ITEM);
  const run = await editor.dragTrack({ x: 0, z: 400 }, { x: 0, z: 0 });
  expect(run.lastCommit).toBe("laid");
  await editor.escape();
  let ahead = await aheadOfDeepEnd(editor);
  for (let step = 0; step < 8 && OLD_REACH_LDU / ahead.lduPerPx > 4; step++) {
    await editor.zoom(250);
    ahead = await aheadOfDeepEnd(editor);
  }
  return ahead;
}

test("a held straight attaches ahead of an end running away from the camera at a zoomed-out 3D view", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const ahead = await zoomedOutDepthRun(editor, page);
  expect(OLD_REACH_LDU / ahead.lduPerPx).toBeLessThan(AIM_PX / 2);
  await editor.choose(STRAIGHT_PIECE);
  const aim = along(ahead, AIM_PX);
  await page.mouse.move(aim.sx, aim.sy);
  await expect.poll(() => editor.toolHint()).toContain("attaches exactly");
  const hint = await editor.toolHint();
  for (const said of ["Holding", "Click lay it", "Q next end", "R turn"]) {
    expect(hint).toContain(said);
  }
  expect(hint).not.toContain("Drag: lay track");
  const before = await editor.trackCounts();
  await page.mouse.click(aim.sx, aim.sy);
  await expect.poll(async () => (await editor.trackCounts()).joins).toBe(before.joins + 1);
  expect((await editor.trackCounts()).lastCommit).toBe("joined");
});

test("a held straight attaches ahead of the end of a builder's own siding running away from the camera", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(ZOOM_OUT);
  await lowerTheView(page, 2);
  const file = test.info().outputPath("my-siding.ldr");
  await writeFile(file, MY_SIDING);
  const outcome = await editor.importModel(file);
  expect(outcome.status, outcome.text).toBe("placeable");
  await editor.placeAt(outcome.item, { x: 0, z: 0 }, 1);
  await editor.escape();
  let ahead = await aheadOfDeepEnd(editor);
  for (let step = 0; step < 8 && OLD_REACH_LDU / ahead.lduPerPx > 4; step++) {
    await editor.zoom(250);
    ahead = await aheadOfDeepEnd(editor);
  }
  expect(OLD_REACH_LDU / ahead.lduPerPx).toBeLessThan(AIM_PX / 2);
  await editor.choose(STRAIGHT_PIECE);
  const aim = along(ahead, AIM_PX);
  await page.mouse.move(aim.sx, aim.sy);
  await expect.poll(() => editor.toolHint()).toContain("attaches exactly");
  await page.mouse.click(aim.sx, aim.sy);
  await expect.poll(async () => (await editor.trackCounts()).joins).toBe(1);
  expect((await editor.trackCounts()).lastCommit).toBe("joined");
});

test("with the keyboard cursor a held straight names Enter to lay it and the arrows to move", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const ahead = await zoomedOutDepthRun(editor, page);
  await editor.choose(STRAIGHT_PIECE);
  const aim = along(ahead, 0);
  await page.mouse.move(aim.sx, aim.sy);
  await editor.press("ArrowUp");
  const hint = await editor.toolHint();
  expect(hint).toContain("Holding");
  expect(hint).toMatch(/Enter lay it here/u);
  expect(hint).toMatch(/↑ move/u);
  expect(hint).not.toContain("Click lay it");
});
