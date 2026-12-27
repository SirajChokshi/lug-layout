import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, type LatticePoint } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const ROW_Z = 320;
const GAP_MIDDLE = 1440;
const at = (x: number): LatticePoint => ({ x, z: ROW_Z });

const GAP_SET = [
  "0 my-gap-set.ldr",
  "0 Name: my-gap-set.ldr",
  "0 Author: lug-layout e2e (a user's file written at test time from official parts)",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 16 -320 -8 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 16 0 -8 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 16 320 -8 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 2 -320 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 2 320 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "",
].join("\n");

test("a builder's own track set held over a gap on baseplates says it would join both ends of the gap, names the plate and the track it holds up, and says what to move", async ({
  page,
}) => {
  const file = test.info().outputPath("my-gap-set.ldr");
  await writeFile(file, GAP_SET);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await page.getByRole("button", { name: "2D plan" }).click();
  await editor.zoom(600);
  for (const x of [320, 960, 1600, 2240]) await editor.placeAt(BASEPLATE, at(x));
  await editor.escape();
  await editor.press("t");
  await editor.dragTrack(at(0), at(2560));
  await editor.escape();
  await editor.escape();
  for (const x of [1120, 1440, 1760]) {
    const point = await editor.screenOf(at(x));
    await page.mouse.click(point.sx, point.sy);
    await editor.press("Delete");
  }
  expect(
    (await editor.trackEnds())
      .map(({ xLdu, zLdu }) => [xLdu, zLdu])
      .toSorted(([a = 0], [b = 0]) => a - b),
  ).toEqual([
    [0, ROW_Z],
    [960, ROW_Z],
    [1920, ROW_Z],
    [2560, ROW_Z],
  ]);
  const set = await editor.importModel(file);
  expect(set.status, set.text).toBe("placeable");
  await editor.hoverPlacementAt(set.item, at(GAP_MIDDLE));
  await editor.hoverIn("assist");
  const hover = await editor.hoverState();
  expect(hover?.placement).toMatchObject({ accepted: false, trackJoins: 2, trackEnds: 2 });
  const shown = (await editor.toolHud()).replace(/\s+/gu, " ");
  expect(shown).toContain(
    "Can't replace 3811 Baseplate 32 × 32, Green (112 studs right and 16 studs forward from the layout's starting point) under it: it holds up the Train Track 9V Straight laid there. To place this, move that track off it first",
  );
  expect(shown).toContain("track joins at 2 of 2 ends");
});
