import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, TRACK_ITEM } from "./editor-page.ts";

const SIX_STUD_STRAIGHT = "ldraw:44336p04@72";
const PRECISE_KEY = "a";
const SHOW_JOINS_KEY = "j";

function myCottage(): string {
  return [
    "0 A user's own cottage: two walls of 2 x 4 bricks on a 16 x 16 baseplate",
    "0 Name: my-cottage.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
    "1 15 -40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 15 40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 -40 -48 -60 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 40 -48 -60 1 0 0 0 1 0 0 0 1 3001.dat",
    "",
  ].join("\n");
}

test("a road plate held end-on to a user's own cottage says its road dead-ends there in amber, and once a second plate carries the road on the Roads panel counts that edge flush and turns the table's edges off and on", async ({
  page,
}) => {
  const file = test.info().outputPath("my-cottage.ldr");
  await writeFile(file, myCottage());
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const cottage = await editor.importModel(file);
  expect(cottage.status, cottage.text).toBe("placeable");
  await editor.zoom(300);
  await editor.placeAt(cottage.item, { x: 0, z: 0 });
  await editor.escape();

  await editor.choose(SIX_STUD_STRAIGHT);
  if ((await editor.placementModes()).mode !== "precise") await page.keyboard.press(PRECISE_KEY);
  await expect.poll(async () => (await editor.placementModes()).mode).toBe("precise");
  const endOn = await editor.aim(SIX_STUD_STRAIGHT, { x: 0, z: 480 });
  await expect(page.locator(".placement-chip")).toContainText(
    "Road or sidewalk dead-ends against my-cottage.ldr on 16 studs",
  );
  await expect(editor.root).toHaveAttribute("data-ghost", "warns");
  await page.mouse.click(endOn.sx, endOn.sy);
  await editor.escape();

  const roads = page.getByRole("region", { name: "Roads" });
  await expect(editor.root).toHaveAttribute("data-road-flush", "16");
  await expect(roads).toHaveCount(0);
  await editor.placeAt(SIX_STUD_STRAIGHT, { x: 0, z: 1120 });
  await editor.escape();
  await expect(roads).toHaveCount(0);
  await page.mouse.click(endOn.sx, endOn.sy);
  await expect(roads).toHaveAttribute("data-flush", "16");
  await expect(roads).not.toHaveAttribute("data-joined", "0");
  await editor.escape();
  await expect(roads).toHaveCount(0);
  await expect(page.locator(".layout-checks").locator(".road-open-ends > summary")).toContainText(
    "open end",
  );

  const view = page.locator(".menubar").getByRole("button", { name: "View", exact: true });
  const shown = page.getByRole("menuitemcheckbox", { name: /Show edges on the table/u });
  await view.click();
  await expect(shown).toBeChecked();
  await shown.click();
  await view.click();
  await expect(shown).not.toBeChecked();
  await page.keyboard.press("Escape");
  await page.locator("canvas.scene").hover();
  await editor.press(SHOW_JOINS_KEY);
  await view.click();
  await expect(shown).toBeChecked();
  await page.keyboard.press("Escape");
  await page.screenshot({ path: test.info().outputPath("road-end-flush-against-my-cottage.png") });
});

test("9V track drawn across a road plate lists a level crossing whose suggested ramps Place ramps lays as real parts, counted placed, and one undo takes back", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(500);
  await editor.placeAt(SIX_STUD_STRAIGHT, { x: 0, z: 0 });
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -480, z: 0 }, { x: 480, z: 0 });
  await editor.escape();

  const crossing = page
    .locator(".layout-checks")
    .getByRole("list", { name: "Level crossings" })
    .getByRole("listitem")
    .first();
  await expect(crossing).toContainText("Flush with the rail top");
  await expect(crossing).toContainText("still to build, shown on the table");
  const suggested = Number(await crossing.getAttribute("data-suggested"));
  expect(suggested).toBeGreaterThan(0);
  const before = (await editor.poses()).length;
  await crossing.getByRole("button", { name: /^Place \d+ ramps?$/u }).click();
  await expect(crossing).toHaveAttribute("data-placed", String(suggested));
  await expect(crossing).toHaveAttribute("data-suggested", "0");
  await expect(crossing).toContainText("Every ramp is placed.");
  expect((await editor.poses()).length).toBe(before + suggested);
  await page.screenshot({ path: test.info().outputPath("crossing-ramps-placed.png") });

  await editor.undo();
  await expect(crossing).toHaveAttribute("data-placed", "0");
  expect((await editor.poses()).length).toBe(before);
});
