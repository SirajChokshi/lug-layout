import { expect, test } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { EditorPage, TRACK_ITEM, type LatticePoint, type TrackEnd } from "./editor-page.ts";

const STRAIGHT_PIECE = "track-piece:ldraw:74746";
const RIGHT_SWITCH = "track-piece:ldraw:75541-f1";
const SWITCH_NAME = "75541 Train Track 9V Switch Right";
const LEFT_SWITCH = "track-piece:ldraw:75542-f1";
const SWITCH_AT: LatticePoint = { x: 0, z: -800 };
const IMPORT_REF = /^import:[0-9a-f]{64}$/u;
const LAYOUT_NAME = "custom-siding-plate.ldr";
const LAYOUT_AT: LatticePoint = { x: 0, z: 800 };
const JUNCTION_NAME = "custom-junction.ldr";
const JUNCTION_SCENE = new URL(
  "../../../docs/verified-facts/scenes/switch-then-reversed-curve.ldr",
  import.meta.url,
);
const WEST = 8;
const EAST = 0;
const STRAIGHT_LDU = 320;
const RUN_STRAIGHTS = 3;
const SWAP_RUN_STRAIGHTS = 6;

function customLayout(): string {
  return [
    "0 Custom baseplate with two straights, built for the track selection test",
    `0 Name: ${LAYOUT_NAME}`,
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
    "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    "",
  ].join("\n");
}

async function customJunction(): Promise<string> {
  const scene = await readFile(JUNCTION_SCENE, "utf8");
  return [
    "0 Custom junction: a 9V switch, a reversed curve and straights, built for the path select test",
    `0 Name: ${JUNCTION_NAME}`,
    "0 Author: lug-layout e2e (generated at test time from docs/verified-facts/scenes)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    ...scene.split(/\r?\n/u).filter((line) => line.startsWith("1 ")),
    "",
  ].join("\n");
}

function along(end: TrackEnd, ldu: number): LatticePoint {
  const direction = end.heading === WEST ? -1 : 1;
  return { x: end.xLdu + direction * ldu, z: end.zLdu };
}

test("clicking a laid track piece selects it, Delete removes it, undo puts it back, and an imported layout's own track stays part of its model", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath(LAYOUT_NAME);
  await writeFile(file, customLayout());
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.zoom(700);
  await editor.placeAt(imported.item, LAYOUT_AT);
  await editor.escape();

  await editor.choose(TRACK_ITEM);
  const laid = await editor.dragTrack({ x: -400, z: 0 }, { x: 400, z: 0 });
  expect(laid.pieces).toBeGreaterThan(1);
  await editor.escape();

  expect(await editor.select({ x: -240, z: 0 })).toBe(STRAIGHT_PIECE);
  await editor.press("Delete");
  const deleted = await editor.trackCounts();
  expect(deleted.pieces).toBe(laid.pieces - 1);
  expect(await editor.root.getAttribute("data-selection")).toBe("");

  await editor.undo();
  expect(await editor.trackCounts()).toMatchObject({
    pieces: laid.pieces,
    openEnds: laid.openEnds,
    joins: laid.joins,
  });
  expect(await editor.root.getAttribute("data-selection")).toBe(STRAIGHT_PIECE);

  expect(await editor.select(LAYOUT_AT)).toMatch(IMPORT_REF);
  expect((await editor.trackCounts()).pieces).toBe(laid.pieces);

  await editor.select({ x: -240, z: 0 });
  await editor.waitForFarTierAndMeshesSettled();
  await page.screenshot({ path: test.info().outputPath("track-piece-selected.png") });
});

test("double-clicking a laid piece selects its run up to the switch in a user's own track file, Shift-double-click selects all the track joined to it, and double-clicking the file's model selects it without moving the camera, which F then frames", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath(JUNCTION_NAME);
  await writeFile(file, await customJunction());
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.zoom(1200);
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  await editor.escape();

  const ends = await editor.trackEnds();
  const points = ends.find((end) => end.heading === WEST);
  const [main] = ends.filter((end) => end.heading === EAST).toSorted((a, b) => b.zLdu - a.zLdu);
  if (!points || !main) throw new Error(`the junction has no points end and main exit`);
  await editor.choose(TRACK_ITEM);
  const runLdu = RUN_STRAIGHTS * STRAIGHT_LDU;
  const west = await editor.dragTrack(along(points, 0), along(points, runLdu));
  const east = await editor.dragTrack(along(main, 0), along(main, runLdu));
  await editor.escape();
  await editor.escape();
  const counts = { west: west.pieces, east: east.pieces - west.pieces };
  await editor.waitForFarTierAndMeshesSettled();

  const camera = await editor.cameraView();
  const selected = async () => ({
    count: await editor.selectionCount(),
    primary: await editor.root.getAttribute("data-selection"),
    cameraMoved: (await editor.cameraView()) !== camera,
  });
  await editor.doubleClickAt(along(points, STRAIGHT_LDU / 2));
  const westRun = await selected();
  await page.screenshot({ path: test.info().outputPath("run-selected.png") });
  await editor.doubleClickAt(along(main, STRAIGHT_LDU / 2));
  const eastRun = await selected();
  await page.screenshot({ path: test.info().outputPath("run-through-model-selected.png") });
  await editor.doubleClickAt(along(points, STRAIGHT_LDU / 2), "Shift");
  const network = await selected();
  await page.screenshot({ path: test.info().outputPath("network-selected.png") });
  await editor.doubleClickAt(along(main, -STRAIGHT_LDU / 2));
  const model = await selected();
  await editor.press("f");

  expect(counts).toEqual({ west: RUN_STRAIGHTS, east: RUN_STRAIGHTS });
  expect({ westRun, eastRun, network, model }).toEqual({
    westRun: { count: counts.west, primary: STRAIGHT_PIECE, cameraMoved: false },
    eastRun: { count: counts.east + 1, primary: STRAIGHT_PIECE, cameraMoved: false },
    network: { count: counts.west + counts.east + 1, primary: STRAIGHT_PIECE, cameraMoved: false },
    model: { count: 1, primary: imported.item, cameraMoved: false },
  });
  await expect.poll(selected).toEqual({ count: 1, primary: imported.item, cameraMoved: true });
});

test("a selection is named, never shown by its raw id: a switch thrown to its branch in the HUD and the selection panel, and a user's own file in the parts list's Selection scope", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath(LAYOUT_NAME);
  await writeFile(file, customLayout());
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.zoom(700);
  await editor.placeAt(imported.item, LAYOUT_AT);
  await editor.placeAt(RIGHT_SWITCH, SWITCH_AT);
  await editor.escape();
  await editor.escape();
  const ends = await editor.trackEnds();
  const points = ends.find((end) => end.heading === WEST && end.zLdu === SWITCH_AT.z);
  const straight = ends.find((end) => end.heading === EAST && end.zLdu === SWITCH_AT.z);
  if (!points || !straight)
    throw new Error(`the switch has a points and a straight end: ${JSON.stringify(ends)}`);
  await editor.clickAt({
    x: Math.round((points.xLdu + straight.xLdu) / 2 / 20) * 20,
    z: SWITCH_AT.z,
  });
  await editor.throwSelectedSwitch();
  const thrown = await page.locator(".editor").getAttribute("data-selection");
  const hud = await editor.toolHint();
  const panelName = await page.locator(".selection-panel .selection-name").innerText();
  await editor.clickAt(LAYOUT_AT);
  await editor.chooseMode("plan");
  const scope = page.locator("section.bom .bom-controls label").filter({ hasText: "Selection" });

  expect(thrown).toBe("track-piece:ldraw:75541-f2");
  expect({ hud: hud.includes(SWITCH_NAME) && !hud.includes("track-piece:"), panelName }).toEqual({
    hud: true,
    panelName: SWITCH_NAME,
  });
  await expect(scope).toHaveText(`Selection (${LAYOUT_NAME})`);
});

test("Swap hand lays a selected switch's other hand where it lies, in a line drawn off a user's own layout file: the line through it stays joined, only its branch end moves across the line, X swaps it back and each swap is one undo step", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath(LAYOUT_NAME);
  await writeFile(file, customLayout());
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.zoom(1200);
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  await editor.escape();
  const west = (await editor.trackEnds()).find((end) => end.heading === WEST);
  if (!west) throw new Error("the layout's track has no west end");
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack(along(west, 0), along(west, SWAP_RUN_STRAIGHTS * STRAIGHT_LDU));
  await editor.escape();
  const inTheRun = along(west, (SWAP_RUN_STRAIGHTS - 2) * STRAIGHT_LDU - STRAIGHT_LDU / 2);
  const openBefore = await editor.trackEnds();
  await editor.placeAt(RIGHT_SWITCH, inTheRun);
  await editor.escape();
  await editor.escape();
  const state = async () => ({
    selected: await editor.root.getAttribute("data-selection"),
    ends: (await editor.trackEnds()).map((end) => [
      Math.round(end.xLdu),
      Math.round(end.zLdu),
      end.heading,
    ]),
  });

  await editor.clickAt(inTheRun);
  await expect(editor.root).toHaveAttribute("data-selection", RIGHT_SWITCH);
  const right = await state();
  const branch = right.ends.find(
    ([x, z]) =>
      !openBefore.some((open) => Math.round(open.xLdu) === x && Math.round(open.zLdu) === z),
  );
  if (!branch) throw new Error(`the switch left no branch end open: ${JSON.stringify(right)}`);
  const [branchX = 0, branchZ = 0, branchHeading = 0] = branch;
  await editor.swapSelectedSwitchHand();
  await expect(editor.root).toHaveAttribute("data-selection", LEFT_SWITCH);
  const left = await state();
  await editor.press("x");
  await expect(editor.root).toHaveAttribute("data-selection", RIGHT_SWITCH);
  const back = await state();
  await editor.undo();
  const undone = await state();
  await editor.undo();
  const undoneTwice = await state();

  expect(left.ends).toEqual(
    right.ends.map((end) =>
      end === branch ? [branchX, 2 * west.zLdu - branchZ, (16 - branchHeading) % 16] : end,
    ),
  );
  expect({ back, undone, undoneTwice }).toEqual({ back: right, undone: left, undoneTwice: right });
});
