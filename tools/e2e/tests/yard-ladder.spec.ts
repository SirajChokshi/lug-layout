import { expect, test } from "@playwright/test";
import { EditorPage, TRACK_ITEM, nearestLattice } from "./editor-page.ts";

const YARD_LADDER = "track-blueprint:yard-ladder:ldraw:74746";
const EAST = 0;
const WEST = 8;
const SIDINGS = 3;

test("a yard ladder held over a straight of a hand-drawn oval drops in one click, its switch joined into the oval and each of its sidings a dead end", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(500);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -1280, z: 0 }, { x: 1280, z: 0 });
  const ends = await editor.trackEnds();
  const east = ends.find((end) => end.heading === EAST);
  const west = ends.find((end) => end.heading === WEST);
  if (!east || !west) throw new Error(`a straight run has ends facing east and west`);
  const oval = await editor.dragTrack(nearestLattice(east), nearestLattice(west));
  expect(oval.openEnds).toBe(0);

  await editor.escape();
  await editor.choose(YARD_LADDER);
  const over = await editor.screenOf({ x: -640, z: 0 });
  await page.mouse.move(over.sx, over.sy);
  if (!(await editor.toolHint()).includes("lay it")) await editor.press("x");
  await expect.poll(() => editor.toolHint()).toContain("replaces 2 straights · 3 ends open");
  await page.mouse.click(over.sx, over.sy);

  const laid = await editor.trackCounts();
  expect(laid.openEnds).toBe(SIDINGS);
  const buffers = await editor.trackEnds();
  expect(new Set(buffers.map((end) => end.heading)).size).toBe(1);
  expect(new Set(buffers.map((end) => end.xLdu)).size).toBe(1);
});
