import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, STUD } from "./editor-page.ts";

const MODULE_FILE = "pin-hole-module.ldr";
const MODULE = [
  "0 Module with empty Technic holes at two edges",
  `0 Name: ${MODULE_FILE}`,
  "0 Author: Brick Railroad e2e",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 0 310 -24 -240 0 0 1 0 1 0 -1 0 0 3701.dat",
  "1 0 310 -24 240 0 0 1 0 1 0 -1 0 0 3701.dat",
  "1 0 -310 -24 -240 0 0 1 0 1 0 -1 0 0 3701.dat",
  "1 0 -310 -24 240 0 0 1 0 1 0 -1 0 0 3701.dat",
  "",
].join("\n");
const MODULE_LDU = 640;
const SEAM_LDU = MODULE_LDU / 2;
const PIN_COLUMNS = [-260, -240, -220, 220, 240, 260];
const PIN_LINE = "2780 Technic Pin with Friction and Slots, Black";
const ADDS_PINS = `Adds 6 × Technic Pin with Friction and Slots to join ${MODULE_FILE}`;
const HINT_TIMEOUT_MS = 60_000;

test("a user's module with empty Technic holes held beside a placed copy snaps where the holes line up, and the click adds the pins that fit both holes, listed as loose parts and undone with it in one step", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath(MODULE_FILE);
  await writeFile(file, MODULE);
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  const module = imported.item;
  await editor.zoom(500);
  await editor.placeAt(module, { x: 0, z: 0 });
  await editor.escape();

  await editor.choose(module);
  const aim = await editor.screenOf({ x: MODULE_LDU + STUD, z: 0 });
  await page.mouse.move(aim.sx, aim.sy);
  await expect
    .poll(() => editor.toolHint(), { timeout: HINT_TIMEOUT_MS })
    .toContain(ADDS_PINS);
  const held = (await editor.hoverIn("assist")).placement;
  await page.mouse.click(aim.sx, aim.sy);
  await editor.escape();
  const placed = await editor.poses();

  await editor.chooseMode("plan");
  await page.locator('input[name="bom-scope"][value="world"]').check();
  await page.getByRole("button", { name: "Build parts list" }).click();
  const looseParts = page.locator('.shopping-group[data-section="parts"] .shopping-line');
  await expect(looseParts).toHaveCount(1);
  const listed = (await looseParts.innerText()).replaceAll("\n", " ");
  await page.screenshot({ path: test.info().outputPath("hole-pins-parts-list.png") });
  await editor.chooseMode("build");
  await editor.undo();

  expect({
    pose: held?.pose,
    modules: placed.filter((pose) => pose.item === module).map(({ x, z }) => [x, z]),
    pins: placed
      .filter((pose) => pose.item !== module)
      .map(({ x, z }) => [x, z])
      .toSorted((a, b) => (a[1] ?? 0) - (b[1] ?? 0)),
    listed,
    undone: (await editor.poses()).map(({ item, x, z }) => [item, x, z]),
  }).toEqual({
    pose: { x: MODULE_LDU, z: 0, yPlates: 0, rot: 0 },
    modules: [
      [0, 0],
      [MODULE_LDU, 0],
    ],
    pins: PIN_COLUMNS.map((z) => [SEAM_LDU, z]),
    listed: expect.stringMatching(new RegExp(`${PIN_LINE}.*× 6`, "u")),
    undone: [[module, 0, 0]],
  });
});
