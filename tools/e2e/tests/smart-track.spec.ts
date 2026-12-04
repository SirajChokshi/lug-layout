import { expect, test } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { EditorPage, TRACK_ITEM, type TrackEnd } from "./editor-page.ts";

const CROSSING = "ldraw:32087";
const STRAIGHT = "ldraw:74746";
const STUD = 20;
const HALF_TURN = 8;
const LINES_APART = 32 * STUD;
const SWITCHES: ReadonlySet<string> = new Set(["ldraw:75541-f1", "ldraw:75542-f1"]);
const USERS_YARD = new URL(
  "../../../packages/import/test-data/my-twin-line-yard.ldr",
  import.meta.url,
);

async function smartSwitch(editor: EditorPage): Promise<string | null> {
  return editor.page
    .locator('section.track-height-panel [data-action="toggle-smart-track"]')
    .getAttribute("aria-pressed");
}

async function refs(editor: EditorPage): Promise<ReadonlyArray<string>> {
  return (await editor.laidTrack()).map((piece) => piece.ref);
}

test("with Smart track on, a stroke across laid track lays the 9V crossing in place of a straight as one undo step, and once S turns it off the same stroke stops short", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(500);
  await editor.choose(TRACK_ITEM);
  const line = await editor.dragTrack({ x: -640, z: 0 }, { x: 640, z: 0 });
  const smartOn = await smartSwitch(editor);
  const crossed = await editor.dragTrack({ x: 8 * STUD, z: -640 }, { x: 8 * STUD, z: 640 });
  const crossedRefs = await refs(editor);
  const crossedHint = await editor.toolHint();
  await editor.undo();
  const undone = await editor.trackCounts();
  await editor.press("s");
  const smartOff = await smartSwitch(editor);
  const stopped = await editor.dragTrack({ x: 8 * STUD, z: -640 }, { x: 8 * STUD, z: 640 });

  expect(line).toMatchObject({ lastCommit: "laid", pieces: 4, openEnds: 2 });
  expect(smartOn).toBe("true");
  expect(crossedRefs.filter((ref) => ref === CROSSING)).toHaveLength(1);
  expect(crossedRefs.filter((ref) => ref === STRAIGHT).length).toBeGreaterThan(3);
  expect(crossed).toMatchObject({ lastCommit: "laid", openEnds: 4, joins: crossed.pieces - 1 });
  expect(crossedHint).not.toContain("would cross");
  expect(undone).toMatchObject({ pieces: 4, openEnds: 2, joins: 3 });
  expect(smartOff).toBe("false");
  expect(await refs(editor)).not.toContain(CROSSING);
  expect(stopped.pieces).toBeLessThan(crossed.pieces);
  expect(await editor.toolHint()).toContain("crosses the Train Track 9V Straight laid there");
});

test("never cuts into the track of a user's own layout imported from their .ldr, and from its open end lays a crossing through laid track that joins the layout exactly", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const file = test.info().outputPath("my-twin-line-yard.ldr");
  await writeFile(file, await readFile(USERS_YARD));
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.escape();
  await editor.zoom(300);
  await editor.placeAt(imported.item, { x: 800, z: 0 });
  await editor.escape();
  const west = (await editor.trackEnds())
    .filter((end: TrackEnd) => end.heading === HALF_TURN)
    .toSorted((a, b) => b.zLdu - a.zLdu)[0];
  if (!west) throw new Error("the user's yard has no open end facing west");
  await editor.choose(TRACK_ITEM);

  const acrossYard = await editor.dragTrack(
    { x: west.xLdu + 40 * STUD, z: west.zLdu - 24 * STUD },
    { x: west.xLdu + 40 * STUD, z: west.zLdu + 24 * STUD },
  );
  const acrossYardHint = await editor.toolHint();
  const acrossYardRefs = await refs(editor);
  await editor.undo();
  const ns = await editor.dragTrack(
    { x: west.xLdu - 24 * STUD, z: west.zLdu - 24 * STUD },
    { x: west.xLdu - 24 * STUD, z: west.zLdu + 24 * STUD },
  );
  const fromYard = await editor.dragTrack(
    { x: west.xLdu, z: west.zLdu },
    { x: west.xLdu - 48 * STUD, z: west.zLdu },
  );

  expect(acrossYard.lastCommit).toBe("laid");
  expect(acrossYardHint).toContain("crosses the Train Track 9V Straight laid there");
  expect(acrossYardHint).not.toContain("no part fits");
  expect(acrossYardRefs).not.toContain(CROSSING);
  expect((await refs(editor)).filter((ref) => ref === CROSSING)).toHaveLength(1);
  expect(fromYard.joins - ns.joins).toBe(fromYard.pieces - ns.pieces + 1);
});

test("with Smart track on, a stroke from one laid line to a parallel one lays a crossover of two switches as one undo step, and one ending on the track of a user's own layout imported from their .ldr stops short", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const file = test.info().outputPath("my-twin-line-yard.ldr");
  await writeFile(file, await readFile(USERS_YARD));
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.escape();
  await editor.zoom(700);
  await editor.placeAt(imported.item, { x: 0, z: -1600 });
  await editor.escape();
  const yardEnd = (await editor.trackEnds())
    .filter((end: TrackEnd) => end.heading === HALF_TURN)
    .toSorted((a, b) => b.zLdu - a.zLdu)[0];
  if (!yardEnd) throw new Error("the user's yard has no open end facing west");
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -1280, z: 0 }, { x: 1280, z: 0 });
  const lines = await editor.dragTrack({ x: -1280, z: LINES_APART }, { x: 1280, z: LINES_APART });

  const crossover = await editor.dragTrack({ x: -880, z: 0 }, { x: 720, z: LINES_APART });
  const crossoverRefs = await refs(editor);
  await editor.undo();
  const undone = await editor.trackCounts();
  const ontoYard = await editor.dragTrack(
    { x: yardEnd.xLdu + 30 * STUD, z: yardEnd.zLdu + 40 * STUD },
    { x: yardEnd.xLdu + 60 * STUD, z: yardEnd.zLdu },
  );

  expect(crossoverRefs.filter((ref) => SWITCHES.has(ref))).toHaveLength(2);
  expect(crossover).toMatchObject({ lastCommit: "joined", openEnds: lines.openEnds });
  expect(undone).toEqual({ ...lines, lastCommit: undone.lastCommit });
  expect(ontoYard.lastCommit).toBe("laid");
  expect(await editor.toolHint()).toContain("crosses the Train Track 9V Straight laid there");
  expect((await refs(editor)).filter((ref) => SWITCHES.has(ref))).toEqual([]);
});
