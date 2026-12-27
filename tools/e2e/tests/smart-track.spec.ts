import { expect, test } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { EditorPage, NINE_VOLT_TRACK, TRACK_ITEM, type TrackEnd } from "./editor-page.ts";

const CROSSING = "ldraw:32087";
const STRAIGHT = "ldraw:74746";
const STUD = 20;
const HALF_TURN = 8;
const LINES_APART = 32 * STUD;
const SWITCHES: ReadonlySet<string> = new Set(["ldraw:75541-f1", "ldraw:75542-f1"]);
const SIX_WIDE_TRACK = "track:ldraw:53401";
const PRESSED_DRAG_STEPS = 8;
const MODEL_TRACK_NAMED =
  "crosses the Train Track 9V Straight laid there; this track is part of my-twin-line-yard.ldr, so Smart track won't cut it";
const SMART_TRACK_DOES = "Lays a real crossing or switch where a drawn run meets laid track.";
const SMART_TRACK_OFF = "Smart track off: a drawn run stops where it meets laid track";
const SMART_OFF_ACROSS_THE_RUN =
  "crosses the Train Track 6 Studs Wide Straight laid there; Smart track is off (S)";
const USERS_YARD = new URL(
  "../../../packages/import/test-data/my-twin-line-yard.ldr",
  import.meta.url,
);

async function smartSwitch(editor: EditorPage): Promise<string | null> {
  return editor.page
    .locator('.track-tool-section [data-action="toggle-smart-track"]')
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

test('the Draw track section says whether Smart track is on and what it does, S says so as it turns it off, and with it off a stroke across or pressed on a laid 6 Studs Wide run says "Smart track is off (S)"', async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(500);
  await editor.choose(SIX_WIDE_TRACK);
  const run = await editor.dragTrack({ x: -640, z: 0 }, { x: 640, z: 0 });
  const panel = page.locator(".track-tool-section");
  const toggle = panel.locator('[data-action="toggle-smart-track"]');
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(panel).toContainText(SMART_TRACK_DOES);
  await editor.press("s");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".toast p")).toHaveText(SMART_TRACK_OFF);
  await editor.chooseTrackSystem(NINE_VOLT_TRACK);
  await expect(editor.root).toHaveAttribute("data-mode", "track");
  await expect(page.locator(".track-brush-panel")).toHaveAttribute(
    "data-track-brush",
    NINE_VOLT_TRACK,
  );
  await editor.dragTrack({ x: 8 * STUD, z: -640 }, { x: 8 * STUD, z: 640 });
  const across = await editor.toolHint();
  await editor.undo();
  const press = await editor.screenOf({ x: -4 * STUD, z: 0 });
  const away = await editor.screenOf({ x: -4 * STUD, z: 640 });
  await page.mouse.move(press.sx, press.sy);
  await page.mouse.down();
  for (let step = 1; step <= PRESSED_DRAG_STEPS; step++) {
    const t = step / PRESSED_DRAG_STEPS;
    await page.mouse.move(press.sx + (away.sx - press.sx) * t, press.sy + (away.sy - press.sy) * t);
  }
  const pressedHint = await editor.toolHint();
  await page.mouse.up();

  expect(run).toMatchObject({ lastCommit: "laid", pieces: 4, openEnds: 2 });
  expect(across).toContain(SMART_OFF_ACROSS_THE_RUN);
  expect(pressedHint).toContain(SMART_OFF_ACROSS_THE_RUN);
  expect((await editor.trackCounts()).pieces).toBe(run.pieces);
});

test("with Smart track on, a stroke across or pressed on the track of a user's own .ldr placed as a model lays a crossing or a switch joined exactly to one of its open ends", async ({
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
  const modelEnds = await editor.trackEnds();
  const west = modelEnds
    .filter((end: TrackEnd) => end.heading === HALF_TURN)
    .toSorted((a, b) => b.zLdu - a.zLdu)[0];
  if (!west) throw new Error("the user's yard has no open end facing west");
  const stillOpen = async () => {
    const now = await editor.trackEnds();
    return modelEnds.filter((end) =>
      now.some((at) => at.xLdu === end.xLdu && at.zLdu === end.zLdu && at.heading === end.heading),
    ).length;
  };
  await editor.choose(TRACK_ITEM);

  const across = await editor.dragTrack(
    { x: west.xLdu + 40 * STUD, z: west.zLdu - 24 * STUD },
    { x: west.xLdu + 40 * STUD, z: west.zLdu + 24 * STUD },
  );
  const acrossRefs = await refs(editor);
  const acrossOpen = await stillOpen();
  await editor.undo();
  const press = await editor.screenOf({ x: west.xLdu + 40 * STUD, z: west.zLdu });
  const away = await editor.screenOf({ x: west.xLdu + 60 * STUD, z: west.zLdu - 20 * STUD });
  await page.mouse.move(press.sx, press.sy);
  await page.mouse.down();
  for (let step = 1; step <= PRESSED_DRAG_STEPS; step++) {
    const t = step / PRESSED_DRAG_STEPS;
    await page.mouse.move(press.sx + (away.sx - press.sx) * t, press.sy + (away.sy - press.sy) * t);
  }
  const pressed = await editor.toolHint();
  await page.mouse.up();
  const pressedRefs = await refs(editor);
  const pressedOpen = await stillOpen();

  expect(across.lastCommit).toBe("laid");
  expect(acrossRefs.filter((ref) => ref === CROSSING)).toHaveLength(1);
  expect(acrossOpen).toBe(modelEnds.length - 1);
  expect(pressed).not.toContain(MODEL_TRACK_NAMED);
  expect(pressedRefs.filter((ref) => SWITCHES.has(ref))).toHaveLength(1);
  expect(pressedOpen).toBe(modelEnds.length - 1);
});

test("never cuts into the track of a user's own layout imported from their .ldr, crosses beside it at an open end, and from its open end lays a crossing through laid track that joins the layout exactly", async ({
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
  expect(acrossYardHint).not.toContain("no part fits");
  expect(acrossYardRefs.filter((ref) => ref === CROSSING)).toHaveLength(1);
  expect((await refs(editor)).filter((ref) => ref === CROSSING)).toHaveLength(1);
  expect(fromYard.joins - ns.joins).toBe(fromYard.pieces - ns.pieces + 1);
});

test("with Smart track on, a stroke from one laid line to a parallel one lays a crossover of two switches as one undo step, and one ending on the track of a user's own layout imported from their .ldr joins it exactly at an open end", async ({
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
  const yardEnds = await editor.trackEnds();
  const yardEnd = yardEnds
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
  const endsAfter = await editor.trackEnds();
  const yardStillOpen = yardEnds.filter((end) =>
    endsAfter.some(
      (at) => at.xLdu === end.xLdu && at.zLdu === end.zLdu && at.heading === end.heading,
    ),
  );
  expect(ontoYard.lastCommit).toBe("joined");
  expect(await editor.toolHint()).not.toContain(MODEL_TRACK_NAMED);
  expect(yardStillOpen.length).toBeLessThan(yardEnds.length);
});

const MAIN_WEST_LDU = -1920;

function mainAt(xStuds: number, zStuds: number): { x: number; z: number } {
  return { x: MAIN_WEST_LDU + xStuds * STUD, z: zStuds * STUD };
}

test("with Smart track on, a stroke that leaves a main and comes back to it closes a passing loop with a switch at each end", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(500);
  await editor.choose(TRACK_ITEM);
  const main = await editor.dragTrack({ x: MAIN_WEST_LDU, z: 0 }, { x: -MAIN_WEST_LDU, z: 0 });
  const corners = [mainAt(24, 0), mainAt(40, -30), mainAt(120, -30), mainAt(160, 0.3)];
  const stroke = corners.flatMap((corner, i) => {
    const previous = corners[i - 1];
    if (!previous) return [corner];
    const steps = Math.max(
      1,
      Math.ceil(Math.hypot(corner.x - previous.x, corner.z - previous.z) / STUD),
    );
    return Array.from({ length: steps }, (_v, k) => ({
      x: previous.x + ((corner.x - previous.x) * (k + 1)) / steps,
      z: previous.z + ((corner.z - previous.z) * (k + 1)) / steps,
    }));
  });
  const loop = await editor.strokeTrack(stroke);

  expect((await refs(editor)).filter((ref) => SWITCHES.has(ref))).toHaveLength(2);
  expect(loop).toMatchObject({ lastCommit: "joined", openEnds: main.openEnds });
  expect(loop.pieces).toBeGreaterThan(main.pieces);
});
