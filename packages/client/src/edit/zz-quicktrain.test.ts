import { writeFileSync } from "node:fs";
import type { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { LAYOUT_DRIVE, LAYOUT_WORKER, PLAN_SERVICE } from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import type { TurnDirection } from "./turn.ts";

const TIMEOUT_MS = 120_000;
const STRAIGHTS = "track:ldraw:74746";
const CABOOSE = "omr:10014-1";
const disposals: Array<() => void> = [];

afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  vi.unstubAllGlobals();
});

async function editorAnsweredByMessage(frames: FrameRequestCallback[] = []) {
  const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
  const started = await startAimedEditor((bound: Container) => {
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
    bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
    bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
  });
  disposals.push(() => started.editor.dispose());
  return started;
}

type Started = Awaited<ReturnType<typeof editorAnsweredByMessage>>;

async function answered(editor: IEditor): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await vi.waitFor(() => expect(editor.layoutWaiting()).toBe(false), { timeout: 30_000 });
}

async function answeredBetweenFrames(
  editor: IEditor,
  frames: FrameRequestCallback[],
): Promise<void> {
  const until = performance.now() + 20_000;
  for (let quiet = 0; quiet < 12 && performance.now() < until; quiet++) {
    for (const frame of frames.splice(0)) frame(performance.now());
    await new Promise((resolve) => setTimeout(resolve, 4));
    if (editor.layoutWaiting()) quiet = 0;
  }
  expect(editor.layoutWaiting()).toBe(false);
}

async function layStraights({ editor, backend }: Started): Promise<void> {
  await chosen(editor, STRAIGHTS);
  backend.aim(-960, 0);
  editor.pointerMove(0, 0);
  await answered(editor);
  editor.dragStart(0, 0);
  backend.aim(320, 0);
  editor.dragMove(0, 0);
  await answered(editor);
  editor.dragEnd(0, 0, 0);
  await answered(editor);
}

const ACTIONS: Record<string, (editor: IEditor, aim: (x: number, z: number) => void) => void> = {
  "delete the piece under it": (editor, aim) => {
    aim(-320, 0);
    editor.selectPlacements([]);
    const piece = editor.dump().laidTrack.length;
    void piece;
    editor.selectAll();
    editor.deleteSelection(0);
  },
  "move all": (editor) => {
    editor.selectAll();
    editor.moveSelectionBy(0, 640, 0);
  },
  "turn all": (editor) => {
    editor.selectAll();
    editor.rotate(0, 1);
  },
  "turn the train": (editor, aim) => {
    aim(-320, 0);
    editor.click(0, 0, 0);
    editor.rotate(0, 1);
  },
  "copy all": (editor, aim) => {
    editor.selectAll();
    editor.copySelection();
    aim(-320, 960);
    editor.pasteClipboard(); editor.click(0, 0, 0);
  },
  "drag the train": (editor, aim) => {
    aim(-320, 0);
    editor.dragStart(0, 0);
    aim(-640, 0);
    editor.dragMove(0, 0);
    editor.dragEnd(0, 0, 0);
  },
};

it("probe", async () => {
  const out: Record<string, unknown> = {};
  for (const [name, act] of Object.entries(ACTIONS)) {
    for (const waits of [true, false] as const) {
      const frames: FrameRequestCallback[] = [];
      const started = await editorAnsweredByMessage(frames);
      const { editor, backend } = started;
      const settled = () => answeredBetweenFrames(editor, frames);
      await layStraights(started);
      editor.chooseItem(null);
      await placeAt(editor, backend, CABOOSE, -320, 0);
      await settled();
      editor.chooseItem(null);
      await settled();
      editor.undo(0);
      editor.undo(0);
      await settled();
      editor.redo(0);
      editor.redo(0);
      if (waits) await settled();
      act(editor, (x, z) => { backend.aim(x, z); editor.pointerMove(0, 0); });
      await settled();
      const { selection, track, trains, selectionRefusal } = editor.snapshot();
      const dump = editor.dump() as any;
      out[`${name} ${waits ? "waits" : "quick"}`] = JSON.stringify({ trains: trains.map((t: any) => [t.item, t.onRails]), pieces: track?.pieces, laid: dump.laidTrack.map((p: any) => [p.x, p.z, p.rot]), consists: dump.consists?.map((c: any) => c.anchor ?? c), sel: selection?.tally, refused: selectionRefusal ?? editor.lastRefusal?.reason });
    }
  }
  writeFileSync("/tmp/qt/r/quicktrain.json", JSON.stringify(out, null, 1));
}, 110_000);

it("blink", async () => {
  const frames: FrameRequestCallback[] = [];
  const started = await editorAnsweredByMessage(frames);
  const { editor, backend } = started;
  const settled = () => answeredBetweenFrames(editor, frames);
  const vehicles = new Set<number>();
  (backend as any).setVehicle = (v: number) => { vehicles.add(v); };
  (backend as any).deleteVehicle = (v: number) => { vehicles.delete(v); };
  await layStraights(started);
  editor.chooseItem(null);
  await placeAt(editor, backend, CABOOSE, -320, 0);
  await settled();
  editor.chooseItem(null);
  await settled();
  const look = () => `${vehicles.size} trains drawn, ${editor.snapshot().track?.openEnds} open ends, on rails ${editor.snapshot().trains.map((t: any) => t.onRails)}`;
  const seen: string[] = [look()];
  const watch = async () => { for (let i = 0; i < 40; i++) { for (const frame of frames.splice(0)) frame(performance.now()); const now = look(); if (seen.at(-1) !== now) seen.push(now); await new Promise((r) => setTimeout(r, 0)); } await settled(); const now = look(); if (seen.at(-1) !== now) seen.push(now); };
  backend.aim(160, 0); editor.pointerMove(0, 0); editor.click(0, 0, 0); await settled();
  editor.deleteSelection(0); seen.push("DELETE"); seen.push(look()); await watch();
  editor.undo(0); seen.push("UNDO"); seen.push(look()); await watch();
  editor.redo(0); seen.push("REDO"); seen.push(look()); await watch();
  writeFileSync("/tmp/qt/r/blink.json", JSON.stringify(seen, null, 1));
}, 110_000);
