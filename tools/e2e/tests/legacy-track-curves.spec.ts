import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, editStateText, nearestLattice } from "./editor-page.ts";

const TWELVE_VOLT = "rebrickable-theme:234";
const FOUR_POINT_FIVE_VOLT = "rebrickable-theme:235";
const SYSTEMS = [
  { brush: TWELVE_VOLT, curve: "ldraw:3241ac01" },
  { brush: FOUR_POINT_FIVE_VOLT, curve: "ldraw:3229bc01" },
] as const;
const START = { x: -400, z: 0 };
const RUN_END = { x: 400, z: 0 };
const EAST = 0;
const WEST = 8;

const OWN_OVALS = [
  "0 FILE my-legacy-ovals.mpd",
  "0 My legacy ovals",
  "0 Name: my-legacy-ovals.mpd",
  "0 Author: lug-layout e2e",
  "0 !LDRAW_ORG Model",
  "1 16 160 0 0 1 0 0 0 1 0 0 0 1 3240bc01.dat",
  "1 16 480 0 0 1 0 0 0 1 0 0 0 1 3240bc01.dat",
  "1 16 640 0 0 1 0 0 0 1 0 0 0 1 my-12v-quarter.ldr",
  "1 16 1424.628 0 -956.072 -0.19509 0 0.980785 0 1 0 -0.980785 0 -0.19509 3241ac01.dat",
  "1 16 1305.176 0 -1244.457 -0.55557 0 0.83147 0 1 0 -0.83147 0 -0.55557 3241ac01.dat",
  "1 16 1084.457 0 -1465.176 -0.83147 0 0.55557 0 1 0 -0.55557 0 -0.83147 3241ac01.dat",
  "1 16 796.072 0 -1584.629 -0.980786 0 0.19509 0 1 0 -0.19509 0 -0.980786 3241ac01.dat",
  "1 16 480 0 -1600 -1 0 0 0 1 0 0 0 -1 3240bc01.dat",
  "1 16 160 0 -1600 -1 0 0 0 1 0 0 0 -1 3240bc01.dat",
  "1 16 -156.072 0 -1584.628 -0.980785 0 -0.19509 0 1 0 0.19509 0 -0.980785 3241ac01.dat",
  "1 16 -444.457 0 -1465.176 -0.83147 0 -0.55557 0 1 0 0.55557 0 -0.83147 3241ac01.dat",
  "1 16 -665.176 0 -1244.457 -0.55557 0 -0.83147 0 1 0 0.83147 0 -0.55557 3241ac01.dat",
  "1 16 -784.629 0 -956.072 -0.19509 0 -0.980786 0 1 0 0.980786 0 -0.19509 3241ac01.dat",
  "1 16 -784.628 0 -643.928 0.19509 0 -0.980785 0 1 0 0.980785 0 0.19509 3241ac01.dat",
  "1 16 -665.176 0 -355.543 0.55557 0 -0.83147 0 1 0 0.83147 0 0.55557 3241ac01.dat",
  "1 16 -444.457 0 -134.824 0.83147 0 -0.55557 0 1 0 0.55557 0 0.83147 3241ac01.dat",
  "1 16 -156.072 0 -15.371 0.980786 0 -0.19509 0 1 0 0.19509 0 0.980786 3241ac01.dat",
  "1 16 2760 0 0 1 0 0 0 1 0 0 0 1 3228bc01.dat",
  "1 16 3080 0 0 1 0 0 0 1 0 0 0 1 3228bc01.dat",
  "1 16 3396.072 0 -15.372 0.980785 0 0.19509 0 1 0 -0.19509 0 0.980785 3229bc01.dat",
  "1 16 3684.457 0 -134.824 0.83147 0 0.55557 0 1 0 -0.55557 0 0.83147 3229bc01.dat",
  "1 16 3905.176 0 -355.543 0.55557 0 0.83147 0 1 0 -0.83147 0 0.55557 3229bc01.dat",
  "1 16 4024.629 0 -643.928 0.19509 0 0.980786 0 1 0 -0.980786 0 0.19509 3229bc01.dat",
  "1 16 4024.628 0 -956.072 -0.19509 0 0.980785 0 1 0 -0.980785 0 -0.19509 3229bc01.dat",
  "1 16 3905.176 0 -1244.457 -0.55557 0 0.83147 0 1 0 -0.83147 0 -0.55557 3229bc01.dat",
  "1 16 3684.457 0 -1465.176 -0.83147 0 0.55557 0 1 0 -0.55557 0 -0.83147 3229bc01.dat",
  "1 16 3396.072 0 -1584.629 -0.980786 0 0.19509 0 1 0 -0.19509 0 -0.980786 3229bc01.dat",
  "1 16 2443.928 0 -1584.628 -0.980785 0 -0.19509 0 1 0 0.19509 0 -0.980785 3229bc01.dat",
  "1 16 2155.543 0 -1465.176 -0.83147 0 -0.55557 0 1 0 0.55557 0 -0.83147 3229bc01.dat",
  "1 16 1934.824 0 -1244.457 -0.55557 0 -0.83147 0 1 0 0.83147 0 -0.55557 3229bc01.dat",
  "1 16 1815.371 0 -956.072 -0.19509 0 -0.980786 0 1 0 0.980786 0 -0.19509 3229bc01.dat",
  "1 16 1815.372 0 -643.928 0.19509 0 -0.980785 0 1 0 0.980785 0 0.19509 3229bc01.dat",
  "1 16 1934.824 0 -355.543 0.55557 0 -0.83147 0 1 0 0.83147 0 0.55557 3229bc01.dat",
  "1 16 2155.543 0 -134.824 0.83147 0 -0.55557 0 1 0 0.55557 0 0.83147 3229bc01.dat",
  "1 16 2443.928 0 -15.371 0.980786 0 -0.19509 0 1 0 0.19509 0 0.980786 3229bc01.dat",
  "1 16 3080 0 -1600 -1 0 0 0 1 0 0 0 -1 3228bc01.dat",
  "1 16 2760 0 -1600 -1 0 0 0 1 0 0 0 -1 3228bc01.dat",
  "1 4 300 -24 -800 1 0 0 0 1 0 0 0 1 3001.dat",
  "0 NOFILE",
  "0 FILE my-12v-quarter.ldr",
  "0 My 12V quarter",
  "0 Name: my-12v-quarter.ldr",
  "1 16 156.072 0 -15.372 0.980785 0 0.19509 0 1 0 -0.19509 0 0.980785 3241ac01.dat",
  "1 16 444.457 0 -134.824 0.83147 0 0.55557 0 1 0 -0.55557 0 0.83147 3241ac01.dat",
  "1 16 665.176 0 -355.543 0.55557 0 0.83147 0 1 0 -0.83147 0 0.55557 3241ac01.dat",
  "1 16 784.629 0 -643.928 0.19509 0 0.980786 0 1 0 -0.980786 0 0.19509 3241ac01.dat",
  "0 NOFILE",
  "",
].join("\n");

const PRECISE_CURVES = [
  "0 FILE my-precise-legacy-curves.mpd",
  "0 My precise legacy curves",
  "0 Name: my-precise-legacy-curves.mpd",
  "0 Author: lug-layout e2e",
  "1 16 2000.00000000 0 1200.00000000 1 0 0 0 1 0 0 0 1 no-such-part.dat",
  "1 16 1840.00000000 0 1200.00000000 1 0 0 0 1 0 0 0 1 3240bc01.dat",
  "1 16 2156.07225761 0 1184.62822432 0.98078528 0 0.19509032 0 1 0 -0.19509032 0 0.98078528 3241ac01.dat",
  "1 16 2444.45648642 0 1065.17568984 0.83146961 0 0.55557023 0 1 0 -0.55557023 0 0.83146961 3241ac01.dat",
  "1 16 2665.17568984 0 844.45618642 0.55557023 0 0.83146961 0 1 0 -0.83146961 0 0.55557023 3241ac01.dat",
  "1 16 2784.62822432 0 556.07225761 0.19509032 0 0.98078528 0 1 0 -0.98078528 0 0.19509032 3241ac01.dat",
  "1 16 2000.00000000 0 2000.00000000 1 0 0 0 1 0 0 0 1 my-4v5-pair.ldr",
  "1 4 2300.00000000 -24 1600.00000000 1 0 0 0 1 0 0 0 1 3001.dat",
  "0 NOFILE",
  "0 FILE my-4v5-pair.ldr",
  "0 My 4.5V pair",
  "1 16 156.07225761 0 -15.37177568 0.98078528 0 0.19509032 0 1 0 -0.19509032 0 0.98078528 3229bc01.dat",
  "1 16 444.45618642 0 -134.82431016 0.83146961 0 0.55557023 0 1 0 -0.55557023 0 0.83146961 3229bc01.dat",
  "0 NOFILE",
  "",
].join("\n");

const FOUR_SEGMENT_OVALS = [
  "0 FILE my-four-segment-ovals.mpd",
  "0 My four-segment ovals",
  "0 Name: my-four-segment-ovals.mpd",
  "0 Author: lug-layout e2e",
  "0 !LDRAW_ORG Model",
  "1 16 160 0 0 1 0 0 0 1 0 0 0 1 3240bc01.dat",
  "1 16 480 0 0 1 0 0 0 1 0 0 0 1 3240bc01.dat",
  "1 16 640 0 0 1 0 0 0 1 0 0 0 1 my-12v-four.dat",
  "1 16 1440 0 -800 0 0 1 0 1 0 -1 0 0 my-12v-four.dat",
  "1 16 480 0 -1600 -1 0 0 0 1 0 0 0 -1 3240bc01.dat",
  "1 16 160 0 -1600 -1 0 0 0 1 0 0 0 -1 3240bc01.dat",
  "1 16 0 0 -1600 -1 0 0 0 1 0 0 0 -1 my-12v-four.dat",
  "1 16 -800 0 -800 0 0 -1 0 1 0 1 0 0 my-12v-four.dat",
  "1 16 2760 0 0 1 0 0 0 1 0 0 0 1 3228bc01.dat",
  "1 16 3080 0 0 1 0 0 0 1 0 0 0 1 3228bc01.dat",
  "1 16 3240 0 0 1 0 0 0 1 0 0 0 1 my-4v5-four.dat",
  "1 16 4040 0 -800 0 0 1 0 1 0 -1 0 0 my-4v5-four.dat",
  "1 16 3080 0 -1600 -1 0 0 0 1 0 0 0 -1 3228bc01.dat",
  "1 16 2760 0 -1550 -1 0 0 0 1 0 0 0 -1 3228b.dat",
  "1 16 2760 0 -1650 -1 0 0 0 1 0 0 0 -1 3228b.dat",
  "1 16 2600 0 -1600 -1 0 0 0 1 0 0 0 -1 my-4v5-four.dat",
  "1 16 1800 0 -800 0 0 -1 0 1 0 1 0 0 my-4v5-four.dat",
  "1 16 5000 0 0 0.98078528 0 0.19509032 0 1 0 -0.19509032 0 0.98078528 3230b.dat",
  "1 16 5019.509032 0 98.078528 0.98078528 0 0.19509032 0 1 0 -0.19509032 0 0.98078528 3229b.dat",
  "1 4 300 -24 -800 1 0 0 0 1 0 0 0 1 3001.dat",
  "0 NOFILE",
  "0 FILE my-12v-four.dat",
  "0 My copy of the 3241ac04 quarter",
  "1 16 156.072 0 -15.372 0.980785 0 0.19509 0 1 0 -0.19509 0 0.980785 3241ac01.dat",
  "1 16 444.457 0 -134.824 0.83147 0 0.55557 0 1 0 -0.55557 0 0.83147 3241ac01.dat",
  "1 16 665.176 0 -355.543 0.55557 0 0.83147 0 1 0 -0.83147 0 0.55557 3241ac01.dat",
  "1 16 784.629 0 -643.928 0.19509 0 0.980786 0 1 0 -0.980786 0 0.19509 3241ac01.dat",
  "1 8 306.147 16 -60.896 -0.382683 0 0.92388 0 1 0 -0.92388 0 -0.382683 767.dat",
  "1 8 565.686 16 -234.314 -0.707107 0 0.707107 0 1 0 -0.707107 0 -0.707107 767.dat",
  "1 8 739.104 16 -493.853 -0.92388 0 0.382683 0 1 0 -0.382683 0 -0.92388 767.dat",
  "0 NOFILE",
  "0 FILE my-4v5-four.dat",
  "0 My copy of the 3229bc04 quarter",
  "1 16 156.072 0 -15.372 0.980785 0 0.19509 0 1 0 -0.19509 0 0.980785 3229bc01.dat",
  "1 16 444.457 0 -134.824 0.83147 0 0.55557 0 1 0 -0.55557 0 0.83147 3229bc01.dat",
  "1 16 665.176 0 -355.543 0.55557 0 0.83147 0 1 0 -0.83147 0 0.55557 3229bc01.dat",
  "1 16 784.629 0 -643.928 0.19509 0 0.980786 0 1 0 -0.980786 0 0.19509 3229bc01.dat",
  "1 8 306.147 16 -60.896 -0.382683 0 0.92388 0 1 0 -0.92388 0 -0.382683 767.dat",
  "1 8 565.686 16 -234.314 -0.707107 0 0.707107 0 1 0 -0.707107 0 -0.707107 767.dat",
  "1 8 739.104 16 -493.853 -0.92388 0 0.382683 0 1 0 -0.382683 0 -0.92388 767.dat",
  "0 NOFILE",
  "",
].join("\n");

for (const system of SYSTEMS) {
  test(`the ${system.brush} brush lays a closed oval of its own curves`, async ({ page }) => {
    const editor = await EditorPage.open(page);
    await editor.zoom(900);
    await page.locator('[data-action="draw-track"]').click();
    const panel = page.locator(".track-brush-panel");
    await panel.locator(`[data-brush^="${system.brush}"]`).first().click();
    const run = await editor.dragTrack(START, RUN_END);
    expect(run.lastCommit).toBe("laid");
    const ends = await editor.trackEnds();
    const east = ends.find((end) => end.heading === EAST);
    const west = ends.find((end) => end.heading === WEST);
    if (!east || !west) throw new Error(`a laid run has two ends: ${JSON.stringify(ends)}`);
    const oval = await editor.dragTrack(nearestLattice(east), nearestLattice(west));
    expect(oval.lastCommit).toBe("joined");
    expect(oval.openEnds).toBe(0);
    expect(oval.joins).toBe(oval.pieces);
    expect((await editor.laidTrack()).some((piece) => piece.ref === system.curve)).toBe(true);
  });
}

test("a builder's own file of loosely printed 12V and 4.5V curves keeps the curves its prints don't identify unjoined", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const file = test.info().outputPath("my-legacy-ovals.mpd");
  await writeFile(file, OWN_OVALS);
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.zoom(400);
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  await editor.escape();
  await editor.press("t");
  const track = await editor.modelTrack();
  expect(track.offField).toBeGreaterThan(0);
  const counts = await editor.trackCounts();
  expect(counts.openEnds).toBeGreaterThan(0);
});

test("a builder's own precisely printed 12V and 4.5V curves, loose and in its own submodel, join at their rail ends", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const file = test.info().outputPath("my-precise-legacy-curves.mpd");
  await writeFile(file, PRECISE_CURVES);
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.zoom(400);
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  await editor.escape();
  await editor.press("t");
  expect(await editor.modelTrack()).toMatchObject({
    pieces: 7,
    offField: 0,
    unanchored: 0,
  });
  const counts = await editor.trackCounts();
  expect(counts.joins).toBe(5);
  expect(counts.openEnds).toBe(4);
});

const OFF_PLATE_TRACK = [
  "0 FILE my-off-plate-track.mpd",
  "0 My off-plate track",
  "0 Name: my-off-plate-track.mpd",
  "0 Author: lug-layout e2e",
  "0 !LDRAW_ORG Model",
  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 3228bc01.dat",
  "1 4 0 2 400 1 0 0 0 1 0 0 0 1 3001.dat",
  "0 NOFILE",
  "",
].join("\n");

test("a track piece a few LDU off a plate is reported and left unjoined", async ({ page }) => {
  const editor = await EditorPage.open(page);
  const file = test.info().outputPath("my-off-plate-track.mpd");
  await writeFile(file, OFF_PLATE_TRACK);
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.zoom(400);
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  await editor.escape();
  await editor.press("t");
  expect(await editor.modelTrack()).toMatchObject({ pieces: 0, offField: 1 });
  expect((await editor.trackCounts()).joins).toBe(0);
  const state = JSON.parse(await editStateText(page)) as {
    world: {
      bakes: Array<{
        id: string;
        lattice: { aabbMin: [number, number, number] };
        cells: { restY: number };
      }>;
      placements: { yPlates: number[] };
    };
  };
  const bake = state.world.bakes.find((entry) => entry.id === imported.item);
  expect(bake?.lattice.aabbMin[1]).toBe(-26);
  expect(bake?.cells.restY).toBe(-26);
  expect(state.world.placements.yPlates).toEqual([0]);
});

test("a builder's own file of four-segment 12V and 4.5V curves and loose rails joins as closed ovals", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const file = test.info().outputPath("my-four-segment-ovals.mpd");
  await writeFile(file, FOUR_SEGMENT_OVALS);
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.zoom(400);
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  await editor.escape();
  await editor.press("t");
  expect(await editor.modelTrack()).toMatchObject({
    pieces: 16,
    offField: 0,
    unanchored: 0,
  });
  const counts = await editor.trackCounts();
  expect(counts.joins).toBe(16);
  expect(counts.openEnds).toBe(0);
});
