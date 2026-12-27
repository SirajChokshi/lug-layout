import { appendFileSync } from "node:fs";
import type { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import { runEditorAction, type EditorActionId as CommandId } from "../commands/editor-commands.ts";
import { layoutKernelOf, loopbackLayout, messageChannelPorts } from "../layout/layout-module.test-support.ts";
import { EDITOR_CAMERA, LAYOUT_DRIVE, LAYOUT_WORKER } from "../tokens.ts";
import { startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
afterEach(() => { vi.unstubAllGlobals(); });
const say = (x: unknown) => appendFileSync("/tmp/qt/r/keys.out", JSON.stringify(x) + "\n");
async function answered(editor: IEditor): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 400));
  await vi.waitFor(() => expect(editor.layoutWaiting()).toBe(false), { timeout: 30_000 });
}
const RUNS: ReadonlyArray<ReadonlyArray<CommandId>> = JSON.parse(process.env["KEYS"] ?? "[]");
it.each(RUNS.map((keys) => [keys.join(" "), keys] as const))("%s", async (_name, keys) => {
  const run = async (waits: boolean) => {
    const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
    const { editor, backend, container } = await startAimedEditor((bound: Container) => {
      vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => setTimeout(() => f(performance.now()), 0));
      bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
      bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
    });
    const camera = container.get(EDITOR_CAMERA);
    const to = async (x: number, z: number) => { backend.aim(x, z); editor.pointerMove(0, 0); await answered(editor); };
    await chosen(editor, "track:ldraw:74746");
    await to(-1280, 0); editor.dragStart(0, 0); backend.aim(0, 0); editor.dragMove(0, 0); await answered(editor); editor.dragEnd(0, 0, 0); await answered(editor);
    await to(0, 0);
    const before = editor.dump().laidTrack.length;
    const threw: string[] = [];
    for (const key of keys) { try { editor.inOrder(() => key.startsWith("aim:") ? (backend.aim(...(key.slice(4).split(",").map(Number) as [number, number])), editor.pointerMove(0, 0)) : runEditorAction(editor, camera, key, 0)); } catch (e) { threw.push(`${key}: ${String(e)}`); } if (waits) await answered(editor); }
    await answered(editor);
    const s = editor.snapshot(); const rows = editor.dump().laidTrack.map((r) => JSON.stringify(r, (_k, v) => typeof v === "bigint" ? String(v) : v).slice(0, 160)).slice(-2);
    const got = { before, pieces: editor.dump().laidTrack.length, undo: s.history.undoDepth, threw, mode: s.mode, rows, raise: s.track?.height?.plates };
    editor.dispose();
    return got;
  };
  const a = await run(true); const b = await run(false);
  say({ keys, same: JSON.stringify(a) === JSON.stringify(b), waited: a, rushed: b });
}, 240_000);
