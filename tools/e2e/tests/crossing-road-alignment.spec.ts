import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, type LatticePoint } from "./editor-page.ts";

const ROAD = "ldraw:44336p04@72";
const TRACK = "track:ldraw:53401";
const TRACK_X = -120;

const CUSTOM = [
  "0 my-crossing.ldr",
  "0 Name: my-crossing.ldr",
  "0 Author: lug-layout e2e (a user's file written at test time from official parts)",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  ...[-320, 0, 320].map((z) => `1 72 0 0 ${z} 0 0 1 0 1 0 -1 0 0 53401.dat`),
  "1 4 0 -8 -150 -1 0 0 0 1 0 0 0 -1 3710.dat",
  "1 4 0 -8 150 -1 0 0 0 1 0 0 0 -1 3710.dat",
  "1 4 0 -8 0 -1 0 0 0 1 0 0 0 -1 3020.dat",
  ...[-30, -10, 10, 30].flatMap((x) =>
    [-80, 80].map((z) => `1 15 ${x} -16 ${z} 0 0 1 0 1 0 -1 0 0 4162.dat`),
  ),
  ...[-80, 80].flatMap((z) => [
    `1 15 -120 -16 ${z} 0 0 1 0 1 0 -1 0 0 4515.dat`,
    `1 15 120 -16 ${z} 0 0 -1 0 1 0 1 0 0 4515.dat`,
  ]),
  "",
].join("\n");

async function mode(editor: EditorPage, wanted: "assist" | "precise"): Promise<void> {
  if ((await editor.placementModes()).mode !== wanted) await editor.page.keyboard.press("a");
  await expect.poll(async () => (await editor.placementModes()).mode).toBe(wanted);
}

async function pointAt(editor: EditorPage, item: string, at: LatticePoint, rot = 0) {
  await editor.escape();
  const point = await editor.screenOf(at);
  await editor.choose(item);
  await editor.turnGhostTo(rot);
  await editor.page.mouse.move(point.sx, point.sy);
  return point;
}

async function hover(editor: EditorPage, item: string, at: LatticePoint, rot = 0) {
  await pointAt(editor, item, at, rot);
  await expect.poll(async () => (await editor.hoverState())?.placement?.settled).toBe(true);
  const placement = (await editor.hoverState())?.placement;
  return {
    accepted: placement?.accepted ?? false,
    x: placement?.pose.x,
    z: placement?.pose.z,
    rot: placement?.pose.rot,
    trackJoins: placement?.trackJoins ?? 0,
  };
}

for (const custom of [false, true]) {
  test(
    custom
      ? "a user's imported crossing aligns with the track and the roads on both sides"
      : "the Level Crossing set aligns with the track and the road beside it",
    async ({ page }) => {
      const editor = await EditorPage.open(page);
      await editor.serveLdrawLibrary();
      await editor.zoom(300);
      await page.locator('[data-action="view-plan"]').click();
      await mode(editor, "precise");
      await editor.placeAt(ROAD, { x: -620, z: 0 }, 1);
      if (custom) await editor.placeAt(ROAD, { x: 380, z: 0 }, 1);
      await editor.escape();
      await editor.choose(TRACK);
      await editor.dragTrack({ x: TRACK_X, z: -1120 }, { x: TRACK_X, z: -480 });
      await editor.escape();
      await editor.escape();

      let item = "omr:7936-1";
      if (custom) {
        const file = test.info().outputPath("my-crossing.ldr");
        await writeFile(file, CUSTOM);
        const outcome = await editor.importModel(file);
        expect(outcome.status, outcome.text).toBe("placeable");
        item = outcome.item;
      } else {
        await editor.choose(item);
      }
      const [shiftX, , shiftZ] = await editor.frameShift(item);
      const aligned = { x: TRACK_X - shiftX, z: shiftZ === 0 ? 0 : -shiftZ };
      const off = { x: aligned.x, z: aligned.z + 100 };

      await mode(editor, "precise");
      expect(await hover(editor, item, off)).toMatchObject({ x: off.x, z: off.z, trackJoins: 0 });

      await mode(editor, "assist");
      const expected = { accepted: true, ...aligned, rot: 0, trackJoins: 1 };
      await expect.poll(() => hover(editor, item, off)).toEqual(expected);
      await expect.poll(() => editor.snapState()).toContain("snapped");

      const turned = await hover(editor, item, { x: aligned.x + 60, z: aligned.z }, 1);
      expect(turned).toMatchObject({ accepted: true, ...aligned, trackJoins: 1 });
      expect(turned.rot === 0 || turned.rot === 2).toBe(true);

      const drop = { x: aligned.x - 60, z: aligned.z + 40 };
      await expect.poll(() => hover(editor, item, drop)).toEqual(expected);
      await page.mouse.down();
      await page.mouse.up();
      await expect
        .poll(async () => (await editor.poses()).filter((pose) => pose.item === item).length)
        .toBe(1);
      await editor.escape();
      const placed = (await editor.poses()).filter((pose) => pose.item === item);
      expect(placed).toHaveLength(1);
      expect(placed[0]).toMatchObject({ ...aligned, yPlates: 0, rot: 0 });
    },
  );
}
