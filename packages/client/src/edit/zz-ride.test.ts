import { appendFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { layoutKernelOf, loopbackLayout, messageChannelPorts } from "../layout/layout-module.test-support.ts";
import { LAYOUT_DRIVE, LAYOUT_WORKER } from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import type { IEditor } from "./editor.ts";
afterEach(() => { vi.unstubAllGlobals(); });
const say = (x: unknown) => appendFileSync("/tmp/qt/r/ride.out", JSON.stringify(x) + "\n");
async function answered(editor: IEditor): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 100));
  await vi.waitFor(() => expect(editor.layoutWaiting()).toBe(false), { timeout: 30_000 });
}
const ACTS: Record<string, (e: IEditor) => void> = {
  n1: (e) => e.moveSelectionBy(0, -20, 0), n2: (e) => e.moveSelectionBy(20, 0, 0), r: (e) => e.rotate(0), u: (e) => e.undo(0), d: (e) => e.redo(0),
};
it.each(["n1 n2", "n1 n1", "r n1", "r r", "n1 r", "n1 n2 n1", "n1 u n2", "n1 n2 u", "n1 u d n2"])("%s", async (acts) => {
  const run = async (waits: boolean) => {
    const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
    const { editor, backend } = await startAimedEditor((bound) => {
      bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
      bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
    });
    const base = await importUsersBricks(editor, "my-base.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]);
    const hut = await importUsersBricks(editor, "my-hut.ldr", ["1 2 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat"]);
    await placeAt(editor, backend, base, 0, 0); await answered(editor);
    await placeAt(editor, backend, hut, 0, 0); await answered(editor);
    editor.chooseItem(null);
    const [b] = editor.placedCopies(new Set([base]));
    editor.selectPlacements([b!.key]); await answered(editor);
    for (const a of acts.split(" ")) { ACTS[a]!(editor); if (waits) await answered(editor); }
    await answered(editor);
    const got = { rows: editor.placedCopies(new Set([base, hut])).map((p) => [p.item === base ? "base" : "hut", p.x, p.z]), undo: editor.snapshot().history.undoDepth };
    editor.dispose(); return got;
  };
  const a = await run(true); const b = await run(false);
  say({ acts, same: JSON.stringify(a) === JSON.stringify(b), waited: a, rushed: b });
}, 240_000);
