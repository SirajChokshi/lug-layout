import { afterEach, expect, it, vi } from "vitest";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import { TRACK_WORLD } from "../tokens.ts";
import { LAYOUT_PENDING } from "./layout-link.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

async function pumped<T>(wires: Wire[], pending: Promise<T>): Promise<T> {
  const state = { done: false };
  const mark = () => {
    state.done = true;
  };
  void pending.then(mark, mark);
  while (!state.done) await settle(wires);
  return pending;
}

function waits(run: () => void): boolean {
  try {
    run();
    return false;
  } catch (error) {
    if (error !== LAYOUT_PENDING) throw error;
    return true;
  }
}

it("reports checks as unfinished while the track network of a user's imported track settles", async () => {
  const wires: Wire[] = [];
  const { editor, backend, container } = await editorOn(wires, true);
  const bytes = new TextEncoder().encode(
    [
      "0 a user's track on a baseplate",
      "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
      "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
      "1 16 -160 -8 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "",
    ].join("\n"),
  );
  expect(await pumped(wires, editor.importModelFile({ name: "my-track.ldr", bytes }))).toBe(true);
  for (let k = 0; k < 400 && editor.snapshot().studChecks > 0; k++) await settle(wires);
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error("the user's track didn't import");
  await pumped(wires, chosen(editor, item));
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor.click(0, 0, 0);
  await settle(wires);
  editor.chooseItem(trackToolId("ldraw:74746"));
  await settle(wires);
  backend.aim(1280, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor.dragStart(0, 0);
  for (let step = 1; step <= 4; step++) {
    backend.aim(1280 + step * 160, 0);
    editor.dragMove(0, 0);
    await settle(wires);
  }
  editor.dragEnd(0, 0, 0);
  await settle(wires);
  editor.chooseItem(null);
  const drawing = container.get(TRACK_WORLD).drawing();
  const wire = wires[0];
  if (!drawing || !wire) throw new Error("no track drawing");
  const frames = async () => {
    for (let k = 0; k < 20; k++) {
      editor["frameWork"](performance.now());
      await settle(wires);
    }
  };
  await frames();
  expect(drawing.pieceCount).toBeGreaterThan(0);
  expect(editor.snapshot().trainClearance.checking).toBe(false);

  wire.holdMain = true;
  editor.undo(performance.now());
  wire.deliverToWorker();
  await new Promise((resolve) => setImmediate(resolve));
  editor["frameWork"](performance.now());
  const pending = {
    settling: drawing.graphSettling,
    checking: editor.snapshot().trainClearance.checking,
    owes: editor["facts"].owes,
    editWaits: waits(() => editor["settleFacts"]()),
    exportWaits: waits(() => editor.settlePlanChecks()),
  };
  wire.holdMain = false;
  await frames();
  expect({
    pending,
    settled: {
      checking: editor.snapshot().trainClearance.checking,
      exportWaits: waits(() => editor.settlePlanChecks()),
    },
  }).toEqual({
    pending: { settling: true, checking: true, owes: true, editWaits: true, exportWaits: true },
    settled: { checking: false, exportWaits: false },
  });
}, 120_000);
