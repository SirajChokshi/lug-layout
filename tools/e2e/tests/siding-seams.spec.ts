import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import {
  EditorPage,
  NINE_VOLT_TRACK,
  TRACK_ITEM,
  nearestLattice,
  type TrackEnd,
} from "./editor-page.ts";

const STUD = 20;
const SEAM = 320;
const TABLE_HALF_DEPTH = 640;
const YARD = "my-switch-yard.ldr";
const MY_YARD = [
  `0 ${YARD}, a user's own yard of official parts`,
  `0 Name: ${YARD}`,
  "0 Author: lug-layout e2e (a user's file written at test time from official parts)",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 75541-f2.dat",
  "1 16 480 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "",
].join("\n");
const DIAGONAL = 4;

function branchOf(ends: ReadonlyArray<TrackEnd>): TrackEnd | undefined {
  return ends.find((end) => end.heading % DIAGONAL !== 0);
}

test("a siding drawn from the leg of a user's own switch beside a table seam ends clear of the seam", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(900);
  await editor.drawTable({ x: -4 * SEAM, z: -TABLE_HALF_DEPTH }, { x: SEAM, z: TABLE_HALF_DEPTH });
  await editor.drawTable({ x: 5 * SEAM, z: TABLE_HALF_DEPTH }, { x: SEAM, z: -TABLE_HALF_DEPTH });
  await page.locator('[data-action="view-orbit"]').click();
  await editor.escape();
  const file = test.info().outputPath(YARD);
  await writeFile(file, MY_YARD);
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.placeAt(imported.item, { x: -160, z: -200 });
  await editor.escape();
  const branch = branchOf(await editor.trackEnds());
  if (!branch) throw new Error("the user's yard has no switch leg");
  const from = nearestLattice(branch);
  await editor.chooseTrackSystem(NINE_VOLT_TRACK);
  await editor.choose(TRACK_ITEM);
  const before = (await editor.laidTrack()).length;
  const ahead = Math.sign(branch.zLdu - -200) || 1;
  const a = await editor.screenOf(from);
  const b = await editor.screenOf({ x: from.x, z: from.z + ahead * 16 * STUD });
  await page.mouse.move(a.sx, a.sy);
  await page.mouse.down();
  for (let step = 1; step <= 10; step++) {
    await page.mouse.move(a.sx + ((b.sx - a.sx) * step) / 10, a.sy + ((b.sy - a.sy) * step) / 10);
  }
  await page.mouse.up();
  await editor.hoverAt(b);
  const laid = await editor.trackCounts();
  const rows = await editor.planRows();
  expect((await editor.laidTrack()).length).toBeGreaterThan(before);
  expect(laid.lastCommit).toBe("laid");
  expect(rows.filter((row) => row.rule === "trackSeam")).toEqual([]);
});
