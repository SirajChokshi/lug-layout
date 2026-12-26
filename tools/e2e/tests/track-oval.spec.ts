import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage, STUD, TRACK_ITEM, isStudAligned, nearestLattice } from "./editor-page.ts";

const HEADINGS = 16;
const EAST = 0;
const WEST = HEADINGS / 2;
const QUARTER_TURN = HEADINGS / 4;
const SWITCH_PIECE = /^track-piece:ldraw:7554[12]-/u;
const STRAIGHT_PIECE = "track-piece:ldraw:74746";
const SWITCH_STRAIGHT_ENDS = 2;
const CROSSOVER = "track-blueprint:crossover:ldraw:74746";

test("a straight run closed into an oval joins every end exactly", async ({ page }) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);

  const start = { x: -400, z: 0 };
  const run = await editor.dragTrack(start, { x: 400, z: 0 });
  expect(run.lastCommit).toBe("laid");
  expect(run.pieces).toBeGreaterThan(0);
  expect(run.openEnds).toBe(2);
  expect(run.joins).toBe(run.pieces - 1);

  const ends = await editor.trackEnds();
  const west = ends.find((end) => end.heading === WEST);
  const east = ends.find((end) => end.heading === EAST);
  expect(west).toMatchObject({ xLdu: start.x, zLdu: start.z, heading: WEST });
  if (!east || !west)
    throw new Error(`a straight run has ends facing east and west: ${JSON.stringify(ends)}`);
  expect(east.zLdu).toBe(0);
  expect(east.xLdu % STUD).toBe(0);
  expect(east.xLdu).toBeGreaterThan(start.x);

  const oval = await editor.dragTrack(nearestLattice(east), nearestLattice(west));
  expect(oval.lastCommit).toBe("joined");
  expect(oval.pieces).toBeGreaterThan(run.pieces);
  expect(oval.openEnds).toBe(0);
  expect(oval.joins).toBe(oval.pieces);
  expect(await editor.trackEnds()).toEqual([]);

  await editor.waitForFarTierAndMeshesSettled();
  await page.screenshot({ path: test.info().outputPath("track-oval.png") });
});

test("track laid on open ground sits on the studs: a shallow drag and a switch held by its branch end", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);

  const start = { x: -400, z: -200 };
  const run = await editor.dragTrack(start, { x: 400, z: 60 });
  expect(run.lastCommit).toBe("laid");
  const startEnd = (await editor.trackEnds()).find(
    (end) => end.xLdu === start.x && end.zLdu === start.z,
  );
  expect(startEnd).toMatchObject({ xLdu: start.x, zLdu: start.z, heading: WEST });

  const switchItem = (await editor.catalog()).find((entry) => SWITCH_PIECE.test(entry.id));
  if (!switchItem) throw new Error("the palette offers no 9V switch");
  const before = new Set((await editor.trackEnds()).map((end) => JSON.stringify(end)));
  await editor.escape();
  await editor.choose(switchItem.id);
  const cursor = await editor.screenOf({ x: 0, z: 400 });
  await page.mouse.move(cursor.sx, cursor.sy);
  await editor.press("q");
  await editor.press("q");
  await editor.press("r");
  await page.mouse.click(cursor.sx, cursor.sy);
  await editor.escape();

  const laid = (await editor.trackEnds()).filter((end) => !before.has(JSON.stringify(end)));
  const straightEnds = laid.filter((end) => end.heading % QUARTER_TURN === 0);
  expect(straightEnds).toHaveLength(SWITCH_STRAIGHT_ENDS);
  for (const end of straightEnds) {
    expect(isStudAligned(end.xLdu) && isStudAligned(end.zLdu), JSON.stringify(end)).toBe(true);
  }

  await editor.waitForFarTierAndMeshesSettled();
  await page.screenshot({ path: test.info().outputPath("track-on-studs.png") });
});

const HALF_TURN_CURVES = 8;

test("an oval laid piece by piece from the keyboard closes through the join it suggests, and Ctrl+Z walks it back one step at a time", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  const run = await editor.dragTrack({ x: -320, z: 0 }, { x: 320, z: 0 });
  const keys = [
    ...Array<string>(HALF_TURN_CURVES).fill("a"),
    ...Array<string>(run.pieces).fill("w"),
    ...Array<string>(HALF_TURN_CURVES / 2).fill("a"),
  ];
  for (const key of keys) await editor.press(key);
  const suggested = await editor.trackChoice();
  await editor.press("Enter");
  const closed = await editor.trackCounts();
  await editor.waitForFarTierAndMeshesSettled();
  await page.screenshot({ path: test.info().outputPath("oval-by-extending.png") });
  const left: number[] = [];
  for (let step = 0; step <= keys.length; step++) {
    await editor.undo();
    left.push((await editor.laidTrack()).length);
  }

  const loop = run.pieces + keys.length + HALF_TURN_CURVES / 2;
  expect(run).toMatchObject({ lastCommit: "laid", openEnds: 2 });
  expect(suggested).toEqual({ kind: "join", pieces: HALF_TURN_CURVES / 2, joins: true });
  expect(closed).toEqual({ lastCommit: "joined", pieces: loop, openEnds: 0, joins: loop });
  expect(left).toEqual([loop - HALF_TURN_CURVES / 2, ...keys.map((_, i) => loop - 5 - i)]);
});

test("an end that can't be joined, a refused drag, a blocked next piece and a held piece that would cross track each say why", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  const end = { x: -320, z: 0 };
  const offset = { x: -260, z: 40 };
  await editor.dragTrack({ x: -960, z: 0 }, end);
  await editor.dragTrack({ x: 380, z: 40 }, offset);
  await editor.escape();
  const laid = (await editor.laidTrack()).length;

  await editor.hoverAt(await editor.screenOf(end));
  const pointed = await editor.toolHint();
  const released = await editor.dragTrack(end, offset);
  const releasedHint = await editor.toolHint();
  await editor.hoverAt(await editor.screenOf(end));
  await editor.press("w");
  const pressed = await editor.toolHint();
  await editor.choose(STRAIGHT_PIECE);
  await editor.hoverAt(await editor.screenOf(end));
  const held = await editor.toolHint();
  await editor.clickAt(end);

  expect(pointed).toContain("Next piece: straight (blocked)");
  expect(pointed).toContain("studs ahead: no exact join");
  expect(released.lastCommit).toBe("refused-impossible");
  expect(releasedHint).toContain("Nothing laid");
  expect(releasedHint).toContain("no exact join");
  expect(pressed).toContain("Nothing laid");
  expect(pressed).toMatch(/crosses the Train Track 9V \w+ laid there/u);
  expect(held).toMatch(/crosses the Train Track 9V \w+ laid there/u);
  expect(held).toContain("refused here");
  expect(await editor.laidTrack()).toHaveLength(laid);
});

const OVAL = "track-blueprint:oval:ldraw:74746";

test("an oval held beside a laid oval lands as its outer loop where a crossover fits between them", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(1400);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -1280, z: 0 }, { x: 1280, z: 0 });
  const ends = await editor.trackEnds();
  const east = ends.find((end) => end.heading === EAST);
  const west = ends.find((end) => end.heading === WEST);
  if (!east || !west) throw new Error("a straight run has ends facing east and west");
  const inner = await editor.dragTrack(nearestLattice(east), nearestLattice(west));
  expect(inner.openEnds).toBe(0);
  await editor.escape();
  const before = await editor.laidTrack();
  const top = Math.min(...before.map((piece) => Number(piece.position[1])));

  await editor.choose(OVAL);
  const beside = await editor.screenOf({ x: 0, z: (top - 8) * STUD });
  await page.mouse.move(beside.sx, beside.sy);
  await expect.poll(() => editor.toolHint()).toContain("Outer oval");
  await expect.poll(() => editor.toolHint()).not.toContain("refused");
  await page.mouse.click(beside.sx, beside.sy);
  await expect.poll(async () => (await editor.laidTrack()).length).toBeGreaterThan(before.length);
  await editor.escape();
  const both = await editor.laidTrack();
  expect(both.length).toBeGreaterThan(before.length);
  expect(await editor.trackEnds()).toEqual([]);
  const sides = (pieces: typeof both) =>
    pieces
      .filter((piece) => piece.ref === "ldraw:74746" && piece.heading % WEST === 0)
      .map((piece) => Number(piece.position[4]));
  const innerSides = sides(before);
  const outerSides = sides(both.slice(before.length));
  expect(Math.min(...innerSides) - Math.min(...outerSides)).toBe(32);
  expect(Math.max(...outerSides) - Math.max(...innerSides)).toBe(32);

  await editor.choose(CROSSOVER);
  const over = await editor.screenOf({ x: 0, z: top * STUD });
  await page.mouse.move(over.sx, over.sy);
  await expect.poll(() => editor.toolHint()).toContain("replaces 4 straights");
  await page.mouse.click(over.sx, over.sy);
  await expect
    .poll(async () =>
      (await editor.laidTrack()).some((piece) => /^ldraw:7554[12]/u.test(piece.ref)),
    )
    .toBe(true);
  await editor.escape();
  expect(await editor.trackEnds()).toEqual([]);
  expect((await editor.laidTrack()).some((piece) => /^ldraw:7554[12]/u.test(piece.ref))).toBe(true);
});

const IMPORTED_LOOP = fileURLToPath(
  new URL("../../../packages/import/test-data/my-own-9v-loop.ldr", import.meta.url),
);

test("an oval held beside a 9V loop carried by an imported model lands as that loop's outer loop", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(IMPORTED_LOOP);
  expect(imported.status, imported.text).toBe("placeable");
  await page.locator('.view-controls [data-action="view-plan"]').click();
  await editor.zoom(1400);
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  await editor.escape();
  await editor.press("t");
  expect((await editor.modelTrack()).pieces).toBeGreaterThan(0);
  const before = await editor.laidTrack();

  await editor.choose(OVAL);
  let beside = await editor.screenOf({ x: 0, z: 0 });
  for (const z of [200, -200, 400, -400, 600, -600, 800, -800, 1000, -1000, 1200, -1200]) {
    beside = await editor.screenOf({ x: 0, z });
    await page.mouse.move(beside.sx, beside.sy);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
    if ((await editor.toolHint()).includes("Outer oval")) break;
  }
  await expect.poll(() => editor.toolHint()).toContain("Outer oval");
  await expect.poll(() => editor.toolHint()).toContain("32 studs out");
  await page.mouse.click(beside.sx, beside.sy);
  await editor.escape();
  const after = await editor.laidTrack();
  expect(after.length).toBeGreaterThan(before.length);
  expect(await editor.trackEnds()).toEqual([]);
});

const OFF_LATTICE_LOOP = fileURLToPath(
  new URL("../../../packages/import/test-data/my-own-9v-loop-off-lattice.ldr", import.meta.url),
);
const OFF_LATTICE_HINT =
  "the loop beside it sits off the stud lattice, so no outer loop can sit beside it";

test("an oval held beside an imported 9V loop off the lattice is refused, saying the loop sits off the lattice", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(OFF_LATTICE_LOOP);
  expect(imported.status, imported.text).toBe("placeable");
  await page.locator('.view-controls [data-action="view-plan"]').click();
  await editor.zoom(1400);
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  await editor.escape();
  await editor.press("t");
  expect((await editor.modelTrack()).runFrame).toBeGreaterThan(0);
  const before = await editor.laidTrack();

  await editor.choose(OVAL);
  let beside = await editor.screenOf({ x: 0, z: 0 });
  for (const z of [200, -200, 400, -400, 600, -600, 800, -800, 1000, -1000, 1200, -1200]) {
    beside = await editor.screenOf({ x: 0, z });
    await page.mouse.move(beside.sx, beside.sy);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
    if ((await editor.toolHint()).includes(OFF_LATTICE_HINT)) break;
  }
  await expect.poll(() => editor.toolHint()).toContain(OFF_LATTICE_HINT);
  await expect.poll(() => editor.toolHint()).not.toContain("Outer oval");
  await page.mouse.click(beside.sx, beside.sy);
  await editor.escape();
  expect(await editor.laidTrack()).toEqual(before);
});

test("a crossover held over a straight of a hand-drawn single-line oval is refused, saying there's no second line and how to get one", async ({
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
  await editor.choose(CROSSOVER);
  const over = await editor.screenOf({ x: 0, z: 0 });
  await page.mouse.move(over.sx, over.sy);
  await expect.poll(() => editor.toolHint()).toContain("no second line here to cross over to");
  await page.mouse.click(over.sx, over.sy);

  expect(await editor.trackCounts()).toMatchObject({ pieces: oval.pieces, openEnds: 0 });
});
