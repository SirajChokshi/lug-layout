import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage } from "./editor-page.ts";

const ROAD_STRAIGHT = "ldraw:44336p04@72";
const CURVE = "track-piece:ldraw:74747";
const ROAD_HALF_WIDTH = 200;
const LICENSE = "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt";

const USER_STRAIGHTS = [
  "0 My level crossing run",
  "0 Name: my-crossing-run.ldr",
  "0 Author: lug-layout e2e, three 9V straights in a row",
  LICENSE,
  "1 72 -320 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 72 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 72 320 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "",
].join("\n");

async function importUserModel(editor: EditorPage, name: string, text: string): Promise<string> {
  const file = test.info().outputPath(name);
  await writeFile(file, text);
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.escape();
  return imported.item;
}

test("a curve laid over the roadway is a crossing, not a refusal", async ({ page }) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(500);
  await editor.placeAt(ROAD_STRAIGHT, { x: 0, z: 0 });
  await editor.placeAt(CURVE, { x: -ROAD_HALF_WIDTH + 40, z: 0 });
  const counts = await editor.trackCounts();
  expect(counts.pieces).toBe(1);
  expect(counts.lastCommit).toMatch(/^(laid|joined)$/u);
  expect(await editor.crossings()).toHaveLength(1);
});

test("a user's own file of 9V straights placed across a road plate is a crossing with ramps on the verge studs", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const run = await importUserModel(editor, "my-crossing-run.ldr", USER_STRAIGHTS);
  await editor.zoom(500);
  await editor.placeAt(ROAD_STRAIGHT, { x: 0, z: 0 });
  await editor.placeAt(run, { x: 0, z: 0 });
  await editor.escape();

  const crossings = await editor.crossings();
  expect(crossings).toHaveLength(1);
  const ramps = crossings[0]?.ramps ?? [];
  expect(ramps.length).toBeGreaterThan(0);
  for (const ramp of ramps) expect(ramp.studMates).toBeGreaterThan(0);
  expect(new Set(ramps.map((ramp) => Math.sign(ramp.z)))).toEqual(new Set([-1, 1]));
  await expect.poll(() => editor.rampPreviewParts()).toBe(ramps.length);
  const summary = page.getByRole("region", { name: "Roads" }).locator(".crossing-summary");
  await expect(summary).toContainText("Flush with the rail top");
  await expect(summary).toContainText(`${ramps.length} still to build`);
});
