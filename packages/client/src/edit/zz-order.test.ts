import { appendFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { layoutKernelOf, loopbackLayout, messageChannelPorts } from "../layout/layout-module.test-support.ts";
import { LAYOUT_DRIVE, LAYOUT_WORKER } from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import type { IEditor } from "./editor.ts";
afterEach(() => { vi.unstubAllGlobals(); });
const say = (x: unknown) => appendFileSync("/tmp/qt/r/order.out", JSON.stringify(x) + "\n");
async function answered(editor: IEditor): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 100));
  await vi.waitFor(() => expect(editor.layoutWaiting()).toBe(false), { timeout: 30_000 });
}
const FIRST: Record<string, (e: IEditor) => void> = {
  nudge: (e) => e.moveSelectionBy(20, 0, 0), rotate: (e) => e.rotate(0),
};
const THEN = ["shift", "double", "row", "click"] as const;
it.each(Object.keys(FIRST).flatMap((first) => THEN.map((then) => [first, then] as const)))("%s then %s", async (first, then) => {
  const run = async (waits: boolean) => {
    const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
    const { editor, backend } = await startAimedEditor((bound) => {
      bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
      bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
    });
    const wall = await importUsersBricks(editor, "my-wall.ldr", ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat", "1 4 0 -48 0 1 0 0 0 1 0 0 0 1 3001.dat"]);
    const hut = await importUsersBricks(editor, "my-hut.ldr", ["1 2 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat"]);
    await placeAt(editor, backend, wall, 0, 0); await answered(editor);
    await placeAt(editor, backend, hut, 400, 0); await answered(editor);
    editor.chooseItem(null);
    backend.aim(0, 0); editor.pointerMove(0, 0); await answered(editor);
    editor.click(0, 0, 0); await answered(editor);
    const act = FIRST[first]!;
    act(editor); if (waits) await answered(editor);
    act(editor); if (waits) await answered(editor);
    const other = editor.placedCopies(new Set([hut]))[0]!;
    backend.aim(400, 0);
    if (then === "shift") editor.inOrder(() => editor.toggleSelected(0, 0));
    if (then === "double") editor.inOrder(() => { if (!editor.selectTrackPath(0, 0, "run")) editor.selectPiece(0, 0); });
    if (then === "row") editor.inOrder(() => editor.selectPlacements([other.key]));
    if (then === "click") { const d = editor.deferPointerGesture(0, 0); if (d) d.end(0, 0, 0, false, false); else editor.click(0, 0, 0); }
    await answered(editor);
    const s = editor.snapshot();
    const got = { rows: editor.placedCopies(new Set([wall, hut])).map((p) => [p.item === wall ? "wall" : "hut", p.x, p.z, p.rot]), sel: s.selection?.box, undo: s.history.undoDepth };
    editor.dispose(); return got;
  };
  const a = await run(true); const b = await run(false);
  say({ first, then, same: JSON.stringify(a) === JSON.stringify(b), waited: a, rushed: b });
}, 240_000);
