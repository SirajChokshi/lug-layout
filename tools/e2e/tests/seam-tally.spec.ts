import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { EditorPage, type LatticePoint } from "./editor-page.ts";

const MODULE = "my-module-with-holes-along-its-edges.ldr";
const HOLED_MODULE = "my-module-with-holes-facing-out.ldr";
const BRIDGE = "my-bridge-plate.ldr";
const LEFT_TABLE: readonly [LatticePoint, LatticePoint] = [
  { x: -640, z: -320 },
  { x: 0, z: 320 },
];
const RIGHT_TABLE: readonly [LatticePoint, LatticePoint] = [
  { x: 640, z: 320 },
  { x: 0, z: -320 },
];
const LEFT_MODULE: LatticePoint = { x: -320, z: 0 };
const RIGHT_MODULE: LatticePoint = { x: 320, z: 0 };
const ACROSS_THE_SEAM: LatticePoint = { x: 0, z: -120 };

function userFile(name: string, lines: ReadonlyArray<string>): string {
  return [
    `0 ${name}`,
    `0 Name: ${name}`,
    "0 Author: lug-layout e2e (a user's model written at test time from official parts)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    ...lines,
    "",
  ].join("\n");
}

const MODULE_LINES = [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 0 300 -24 -120 1 0 0 0 1 0 0 0 1 3700.dat",
  "1 0 300 -24 120 1 0 0 0 1 0 0 0 1 3700.dat",
  "1 0 -300 -24 -120 1 0 0 0 1 0 0 0 1 3700.dat",
  "1 0 -300 -24 120 1 0 0 0 1 0 0 0 1 3700.dat",
];
const HOLED_MODULE_LINES = [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 0 310 -24 -120 0 0 1 0 1 0 -1 0 0 3700.dat",
  "1 0 310 -24 120 0 0 1 0 1 0 -1 0 0 3700.dat",
  "1 0 -310 -24 -120 0 0 1 0 1 0 -1 0 0 3700.dat",
  "1 0 -310 -24 120 0 0 1 0 1 0 -1 0 0 3700.dat",
];
const SEAM_HOLE_ZS = [-120, 120];
const BRIDGE_LINES = ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3022.dat"];

test("the plan's seam check tallies a user's own modules butted at the seam between two tables, their Technic holes running along the seam rather than across it, joined once a user's own plate bridges them, and butted again on undo, and the plate stands across the seam", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(900);
  await editor.drawTable(...LEFT_TABLE);
  await editor.drawTable(...RIGHT_TABLE);
  const moduleFile = test.info().outputPath(MODULE);
  const bridgeFile = test.info().outputPath(BRIDGE);
  await writeFile(moduleFile, userFile(MODULE, MODULE_LINES));
  await writeFile(bridgeFile, userFile(BRIDGE, BRIDGE_LINES));
  const module = await editor.importModel(moduleFile);
  expect(module.status, module.text).toBe("placeable");
  await editor.placeAt(module.item, LEFT_MODULE);
  await editor.placeAt(module.item, RIGHT_MODULE);
  await editor.escape();
  await editor.chooseMode("plan");
  const seamCheck = page.locator('.layout-checks .plan-checks > li[data-check="seam"]');
  const tally = seamCheck.locator(".plan-seams");
  await expect(tally).toHaveText("Seams: 0 joined · 1 butted");
  await expect(seamCheck).toHaveAttribute("data-check-errors", "0");
  await page.screenshot({ path: test.info().outputPath("butted.png") });

  await editor.chooseMode("build");
  const bridge = await editor.importModel(bridgeFile);
  expect(bridge.status, bridge.text).toBe("placeable");
  await editor.placeAt(bridge.item, ACROSS_THE_SEAM);
  await editor.escape();
  await editor.chooseMode("plan");
  await expect(tally).toHaveText("Seams: 1 joined · 0 butted");
  await expect(seamCheck).toHaveAttribute("data-check-errors", "1");
  await page.screenshot({ path: test.info().outputPath("bridged.png") });

  await editor.undo();
  await expect(tally).toHaveText("Seams: 0 joined · 1 butted");
  await expect(seamCheck).toHaveAttribute("data-check-errors", "0");
});

test("a user's own modules butted at the seam between two tables, with empty Technic holes facing each other across it, get the parts that join those holes, and the plan's seam check tallies the seam joined", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(900);
  await editor.drawTable(...LEFT_TABLE);
  await editor.drawTable(...RIGHT_TABLE);
  const moduleFile = test.info().outputPath(HOLED_MODULE);
  await writeFile(moduleFile, userFile(HOLED_MODULE, HOLED_MODULE_LINES));
  const module = await editor.importModel(moduleFile);
  expect(module.status, module.text).toBe("placeable");
  await editor.placeAt(module.item, LEFT_MODULE);
  await editor.choose(module.item);
  const aim = await editor.screenOf(RIGHT_MODULE);
  await page.mouse.move(aim.sx, aim.sy);
  const addsParts = new RegExp(`Adds 2 × .+ to join ${HOLED_MODULE.replaceAll(".", "\\.")}`, "u");
  await expect.poll(() => editor.toolHint(), { timeout: 60_000 }).toMatch(addsParts);
  await editor.placeAt(module.item, RIGHT_MODULE);
  await editor.escape();
  const placed = await editor.poses();
  await editor.chooseMode("plan");
  const seamCheck = page.locator('.layout-checks .plan-checks > li[data-check="seam"]');
  const tally = seamCheck.locator(".plan-seams");
  await expect(tally).toHaveText("Seams: 1 joined · 0 butted");
  await page.screenshot({ path: test.info().outputPath("joined-by-parts.png") });

  expect({
    modules: placed.filter((pose) => pose.item === module.item).map(({ x, z }) => [x, z]),
    partsAtTheSeam: placed
      .filter((pose) => pose.item !== module.item)
      .map(({ x, z }) => [x, z])
      .toSorted((a, b) => (a[1] ?? 0) - (b[1] ?? 0)),
  }).toEqual({
    modules: [
      [LEFT_MODULE.x, LEFT_MODULE.z],
      [RIGHT_MODULE.x, RIGHT_MODULE.z],
    ],
    partsAtTheSeam: SEAM_HOLE_ZS.map((z) => [0, z]),
  });
});
