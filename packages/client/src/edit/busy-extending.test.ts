import { afterEach, expect, it, vi } from "vitest";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { LAYOUT_DRIVE, LAYOUT_WORKER } from "../tokens.ts";
import { startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";

const TIMEOUT_MS = 120_000;
const STRAIGHTS = "track:ldraw:74746";
const STRAIGHT = "ldraw:74746";
const CURVE = "ldraw:74747";

afterEach(() => {
  vi.unstubAllGlobals();
});

async function answered(editor: IEditor): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await vi.waitFor(() => expect(editor.layoutWaiting()).toBe(false), { timeout: 30_000 });
}

async function extendingEditor(): Promise<IEditor> {
  const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
  const { editor, backend } = await startAimedEditor((bound) => {
    bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
    bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
  });
  await chosen(editor, STRAIGHTS);
  backend.aim(-1280, 0);
  editor.pointerMove(0, 0);
  await answered(editor);
  editor.dragStart(0, 0);
  backend.aim(0, 0);
  editor.dragMove(0, 0);
  await answered(editor);
  editor.dragEnd(0, 0, 0);
  await answered(editor);
  return editor;
}

function laid(editor: IEditor): ReadonlyArray<string> {
  return editor.dump().laidTrack.map(({ ref }) => ref);
}

it(
  "lays a piece for every press when the keys that extend a line are pressed quickly",
  async () => {
    const editor = await extendingEditor();
    const before = laid(editor).length;
    editor.extendTrack("straight", 0);
    editor.extendTrack("left", 0);
    editor.extendTrack("right", 0);
    await answered(editor);
    const pressed = laid(editor).slice(before);
    editor.undo(0);
    await answered(editor);
    const undone = laid(editor).slice(before);
    editor.dispose();

    expect({ pressed, undone }).toEqual({
      pressed: [STRAIGHT, CURVE, CURVE],
      undone: [STRAIGHT, CURVE],
    });
  },
  TIMEOUT_MS,
);

it(
  "lays the curve picked at a line's other end when the keys for it are pressed quickly",
  async () => {
    const editor = await extendingEditor();
    const before = laid(editor).length;
    editor.extendTrack("straight", 0);
    editor.cycleConnector();
    editor.cycleTrackChoice(1);
    editor.extendTrack(null, 0);
    await answered(editor);
    const pressed = laid(editor).slice(before);
    editor.dispose();

    expect(pressed).toEqual([STRAIGHT, CURVE]);
  },
  TIMEOUT_MS,
);
