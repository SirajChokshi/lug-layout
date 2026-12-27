import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { afterEach, expect, it, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { startEditor } from "../connect/allocation-editor.test-support.ts";
import type { AimedBackend } from "./aimed-backend.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { Editor } from "./editor.ts";
import { trackToolId } from "./track-edit-session.ts";

const TRACK_ITEM = trackToolId("ldraw:74746");
const STRAIGHT_LDU = 320;
const STUD = 20;
const NDC_SPAN_LDU = 4000;
const DRAG_STEP_LDU = 40;
const WINDOW_CALLS = 10_000;
const WARM_WINDOWS = 3;
const WINDOWS = 5;
const NOTHING_ALLOCATED: HeapAllocation = { young: 0, old: 0, collections: 0 };
const CC_BY_4 = "Licensed under CC BY 4.0 : see CAreadme.txt";

type Ground = readonly [number, number];

afterEach(() => {
  vi.unstubAllGlobals();
});

function usersRun(name: string): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 ${name}, a user's own model`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test",
      `0 !LICENSE ${CC_BY_4}`,
      "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "",
    ].join("\n"),
  );
}

async function importAndPlace(editor: Editor, backend: AimedBackend, name: string): Promise<void> {
  expect(await editor.importModelFile({ name, bytes: usersRun(name) })).toBe(true);
  await expectWhenNotified(editor, () => expect(editor.snapshot().studChecks).toBe(0));
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  await chosen(editor, item);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
}

function drawTrack(editor: Editor, backend: AimedBackend, from: Ground, to: Ground): void {
  editor.chooseItem(TRACK_ITEM);
  backend.aim(from[0], from[1]);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  const steps = Math.ceil(Math.abs(to[0] - from[0]) / DRAG_STEP_LDU);
  for (let step = 1; step <= steps; step++) {
    backend.aim(from[0] + ((to[0] - from[0]) * step) / steps, from[1]);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
}

function boxSelect(editor: Editor, backend: AimedBackend, corner: Ground, opposite: Ground): void {
  editor.chooseItem(null);
  backend.aim(0, 0);
  editor.selectDragStart(corner[0] / NDC_SPAN_LDU, -corner[1] / NDC_SPAN_LDU, false);
  editor.selectDragMove(opposite[0] / NDC_SPAN_LDU, -opposite[1] / NDC_SPAN_LDU);
  editor.selectDragEnd(opposite[0] / NDC_SPAN_LDU, -opposite[1] / NDC_SPAN_LDU, 0);
}

it("counts the joins a held user's own track model and a laid piece would open, with inlining off, allocating nothing young or old and collecting nothing in any window of counts", async () => {
  const { editor, backend } = await startEditor();
  await importAndPlace(editor, backend, "my-9v-run.ldr");
  drawTrack(editor, backend, [STRAIGHT_LDU, 0], [3 * STRAIGHT_LDU, 0]);
  drawTrack(editor, backend, [-STRAIGHT_LDU, 0], [-3 * STRAIGHT_LDU, 0]);
  boxSelect(
    editor,
    backend,
    [-STRAIGHT_LDU - STUD, -5 * STUD],
    [2 * STRAIGHT_LDU + STUD, 5 * STUD],
  );
  backend.aim(0, 0);
  editor.selectDragStart(0, 0, false);
  backend.aim(0, 16 * STUD);
  editor.pointerMove(0, 0);
  editor.selectDragMove(0, 0);
  const held = editor["gesture"];
  if (held?.kind !== "move" || !held.placement) throw new Error("the selection isn't held");
  const placement = held.placement;
  let opens = 0;

  const windows = allocationWindows(
    () => {
      opens = editor["opensJoins"](held, placement);
    },
    { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
  );

  expect({ models: held.models.length, pieces: held.pieces.length, opens, windows }).toEqual({
    models: 1,
    pieces: 1,
    opens: 2,
    windows: Array.from({ length: WINDOWS }, () => NOTHING_ALLOCATED),
  });
}, 120_000);
