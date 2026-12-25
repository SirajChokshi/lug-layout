import { expect, test } from "@playwright/test";
import { EditorPage, NINE_VOLT_TRACK, TRACK_ITEM, STUD } from "./editor-page.ts";

const CROSSING = "ldraw:32087";
const STRAIGHT = "ldraw:74746";
const SIX_WIDE_TRACK = "track:ldraw:53401";
const PRESSED_DRAG_STEPS = 8;
const SMART_TRACK_DOES = "Lays a real crossing or switch where a drawn run meets laid track.";
const SMART_TRACK_OFF = "Smart track off: a drawn run stops where it meets laid track";
const SMART_OFF_ACROSS_THE_RUN =
  "crosses the Train Track 6 Studs Wide Straight laid there; Smart track is off (S)";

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
  await expect(page.locator(`.palette [data-item="${TRACK_ITEM}"]`)).toHaveAttribute(
    "aria-pressed",
    "true",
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
