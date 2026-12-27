import { readFile } from "node:fs/promises";
import { afterAll, expect, it, vi } from "vitest";
import { startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { expectWhenNotified } from "../notified.test-support.ts";

const YARD = "my-twin-line-yard.ldr";
const YARD_URL = new URL(`../../../import/test-data/${YARD}`, import.meta.url);
const TRACK_ITEM = "track:ldraw:74746";
const TEST_TIMEOUT_MS = 120_000;
const REACH_LDU = 1600;
const STEP_LDU = 40;
const JITTER_LDU = 1.5;
const JITTERS = 16;
const HALF_TURN = 8;

afterAll(() => {
  vi.unstubAllGlobals();
});

it.each([true, false])(
  "keeps the track view while a drag off a user's yard wobbles without changing its route, with Smart track %s, and its live readouts follow the cursor",
  async (smart) => {
    const { editor, backend } = await startAimedEditor();
    expect(
      await editor.importModelFile({ name: YARD, bytes: new Uint8Array(await readFile(YARD_URL)) }),
    ).toBe(true);
    await expectWhenNotified(editor, () => expect(editor.snapshot().studChecks).toBe(0));
    const item = editor.snapshot().modelImport?.item;
    if (!item) throw new Error(`${YARD} didn't import`);
    await chosen(editor, item);
    backend.aim(0, 0);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    editor.chooseItem(TRACK_ITEM);
    editor.setSmartTrack(smart);
    const end = editor.dump().trackEnds.find((open) => open.heading === HALF_TURN);
    if (!end) throw new Error("the yard has no west end");

    backend.aim(end.xLdu, end.zLdu);
    editor.pointerMove(0, 0);
    editor.dragStart(0, 0);
    for (let along = STEP_LDU; along <= REACH_LDU; along += STEP_LDU) {
      backend.aim(end.xLdu - along, end.zLdu);
      editor.dragMove(0, 0);
    }
    const before = editor.snapshot().track;
    const dragBefore = before?.drag;
    if (!before || !dragBefore) throw new Error("no drag view");
    expect(dragBefore.pieces).toBeGreaterThan(0);
    const misses = new Set<number>();
    const views = new Set<unknown>();
    for (let i = 0; i < JITTERS; i++) {
      const angle = (2 * Math.PI * i) / JITTERS;
      backend.aim(
        end.xLdu - REACH_LDU + JITTER_LDU * Math.cos(angle),
        end.zLdu + JITTER_LDU * Math.sin(angle),
      );
      editor.dragMove(0, 0);
      const track = editor.snapshot().track;
      views.add(track);
      misses.add(track?.drag?.missStuds ?? Number.NaN);
    }
    expect(views.size).toBe(1);
    expect(misses.size).toBeGreaterThan(1);
    expect(editor.snapshot().track?.solve?.samples).toBeGreaterThan(JITTERS);

    backend.aim(end.xLdu - REACH_LDU - 2 * 320, end.zLdu);
    editor.dragMove(0, 0);
    const after = editor.snapshot().track;
    expect(after).not.toBe(before);
    expect(after?.drag?.pieces).toBeGreaterThan(dragBefore.pieces);
    editor.dragEnd(0, 0, 0);
  },
  TEST_TIMEOUT_MS,
);
