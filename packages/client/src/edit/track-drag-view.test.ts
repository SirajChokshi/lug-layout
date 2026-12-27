import { readFile } from "node:fs/promises";
import { afterAll, expect, it, vi } from "vitest";
import { noExactJoinText } from "../commands/tool-hints.ts";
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

it.each([true, false])(
  "says how far a user's yard's open end is from where a stroke can reach when no track joins it, with Smart track %s",
  async (smart) => {
    const { editor, backend } = await startAimedEditor();
    expect(
      await editor.importModelFile({ name: YARD, bytes: new Uint8Array(await readFile(YARD_URL)) }),
    ).toBe(true);
    await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), {
      timeout: IMPORT_TIMEOUT_MS,
    });
    const item = editor.snapshot().modelImport?.item;
    if (!item) throw new Error(`${YARD} didn't import`);
    await chosen(editor, item);
    backend.aim(0, 0);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    editor.chooseItem(TRACK_ITEM);
    editor.setSmartTrack(smart);
    const moduleEnd = editor.dump().trackEnds.find((open) => open.heading === HALF_TURN);
    if (!moduleEnd) throw new Error("the yard has no west end");
    const drag = (
      from: { x: number; z: number },
      to: { x: number; z: number },
      release: boolean,
    ) => {
      backend.aim(from.x, from.z);
      editor.pointerMove(0, 0);
      editor.dragStart(0, 0);
      for (let step = 1; step <= 8; step++) {
        backend.aim(from.x + ((to.x - from.x) * step) / 8, from.z + ((to.z - from.z) * step) / 8);
        editor.dragMove(0, 0);
      }
      if (release) editor.dragEnd(0, 0, 0);
    };
    const aside = 40;
    drag(
      { x: moduleEnd.xLdu - 1280, z: moduleEnd.zLdu + aside },
      { x: moduleEnd.xLdu - 640, z: moduleEnd.zLdu + aside },
      true,
    );
    const siding = editor
      .dump()
      .trackEnds.find(
        (open) => open.heading === 0 && Math.abs(open.zLdu - (moduleEnd.zLdu + aside)) < 1,
      );
    if (!siding) throw new Error("the siding has no east end");
    drag({ x: siding.xLdu, z: siding.zLdu }, { x: moduleEnd.xLdu, z: moduleEnd.zLdu }, false);
    const view = editor.snapshot().track?.drag;
    expect(view?.closure).toBe("impossible");
    expect(view?.fitMiss.map((miss) => [miss.code, miss.count])).toEqual([
      ["brick-track:stroke-ahead", 16],
      ["brick-track:stroke-left", 2],
      ["brick-track:stroke-reach", undefined],
      ["brick-track:module-behind", 16],
      ["brick-track:module-right", 2],
    ]);
    expect(noExactJoinText(view?.fitMiss ?? [])).toBe(
      "no exact join: target 16 studs ahead; target 2 studs to the left; this run would join exactly at the ghost's end; move the module 16 studs back and 2 studs right to join there",
    );
    editor.dragEnd(0, 0, 0);
    const after = editor.snapshot().track;
    expect(after?.lastCommit).toBe("refused-impossible");
    expect(after?.lastFitMiss.map((miss) => miss.code)).toContain("brick-track:stroke-reach");

    const curved = editor.dump().trackEnds.find((open) => open.heading % 4 !== 0);
    if (!curved) throw new Error("the yard has no skewed open end");
    drag({ x: siding.xLdu, z: siding.zLdu }, { x: curved.xLdu, z: curved.zLdu }, false);
    const skewed = editor.snapshot().track?.drag;
    expect(skewed?.closure).toBe("impossible");
    expect(skewed?.fitMiss.map((miss) => [miss.code, miss.count])).toContainEqual([
      "brick-track:stroke-apart",
      undefined,
    ]);
    const skewedText = noExactJoinText(skewed?.fitMiss ?? []);
    expect(skewedText).toContain("target off this run's line");
    expect(skewedText).not.toMatch(/about \d+ studs/u);
    editor.dragEnd(0, 0, 0);
  },
);
