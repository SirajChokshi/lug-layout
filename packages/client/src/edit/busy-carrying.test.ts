import { BASE_LAYER_ID } from "@brr/schema/world";
import { afterEach, expect, it, vi } from "vitest";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { LAYER_SERVICE, LAYOUT_DRIVE, LAYOUT_WORKER, OUTCOMES } from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import type { IEditor } from "./editor.ts";

const TIMEOUT_MS = 120_000;
const STUD = 20;

afterEach(() => {
  vi.unstubAllGlobals();
});

async function answered(editor: IEditor): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await vi.waitFor(() => expect(editor.layoutWaiting()).toBe(false), { timeout: 30_000 });
}

it(
  "carries the hut standing on a baseplate through every one of a few quick moves and turns",
  async () => {
    const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
    const { editor, backend } = await startAimedEditor((bound) => {
      bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
      bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
    });
    const base = await importUsersBricks(editor, "my-lawn.ldr", [
      "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
    ]);
    const hut = await importUsersBricks(editor, "my-hut.ldr", [
      "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    ]);
    await placeAt(editor, backend, base, 0, 0);
    await answered(editor);
    await placeAt(editor, backend, hut, 100, 0);
    await answered(editor);
    editor.chooseItem(null);
    const standing = (): ReadonlyArray<string> =>
      editor
        .placedCopies(new Set([base, hut]))
        .map(({ item, x, z }) => `${item === base ? "lawn" : "hut"} ${x},${z}`)
        .toSorted();
    const [lawn] = editor.placedCopies(new Set([base]));
    if (!lawn) throw new Error("the lawn isn't in the world");
    editor.selectPlacements([lawn.key]);
    await answered(editor);
    editor.moveSelectionBy(0, -STUD, 0);
    editor.moveSelectionBy(STUD, 0, 0);
    editor.rotate(0);
    editor.moveSelectionBy(STUD, 0, 0);
    await answered(editor);
    const moved = standing();
    editor.undo(0);
    editor.undo(0);
    await answered(editor);
    const undone = standing();
    editor.dispose();

    expect({ moved, undone }).toEqual({
      moved: ["hut 40,-120", "lawn 40,-20"],
      undone: ["hut 120,-20", "lawn 20,-20"],
    });
  },
  TIMEOUT_MS,
);

it(
  "says which hut a locked layer kept back when its baseplate is dragged while the layout worker answers later",
  async () => {
    const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
    const { editor, backend, container } = await startAimedEditor((bound) => {
      bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
      bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
    });
    const layers = container.get(LAYER_SERVICE);
    const lawn = await importUsersBricks(editor, "my-lawn.ldr", [
      "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
    ]);
    const hut = await importUsersBricks(editor, "my-hut.ldr", [
      "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    ]);
    await placeAt(editor, backend, lawn, 0, 0);
    await answered(editor);
    const ada = layers.create("Ada", "parts");
    if (!ada.ok) throw new Error("the layer wasn't created");
    layers.setActiveLayer(ada.value);
    await placeAt(editor, backend, hut, 100, 0);
    await answered(editor);
    layers.setActiveLayer(BASE_LAYER_ID);
    layers.setLocked(ada.value, true);
    editor.chooseItem(null);
    const zOf = (item: string) => {
      const { refs, placements } = editor.dump();
      const index = placements.refId.findIndex((ref) => refs[ref] === item);
      const z = placements.z[index];
      if (z === undefined) throw new Error(`${item} isn't in the world`);
      return z;
    };
    const before = { lawn: zOf(lawn), hut: zOf(hut) };
    const [copy] = editor.placedCopies(new Set([lawn]));
    if (!copy) throw new Error("the lawn isn't in the world");
    editor.selectPlacements([copy.key]);
    backend.aim(-200, -200);
    editor.selectDragStart(0, 0, false);
    backend.aim(-200, 600);
    editor.selectDragMove(0, 0);
    editor.selectDragEnd(0, 0, 0);
    await answered(editor);
    await vi.waitFor(() => expect(editor.queuedEditsWaiting?.()).toBe(false), { timeout: 30_000 });
    const after = { lawn: zOf(lawn), hut: zOf(hut) };
    const detail = container.get(OUTCOMES).latest()?.text.detail;
    editor.dispose();

    expect({
      lawn: after.lawn - before.lawn,
      hut: after.hut - before.hut,
      detail,
    }).toEqual({
      lawn: 800,
      hut: 0,
      detail: 'my-hut stayed where it was, because layer "Ada" is locked',
    });
  },
  TIMEOUT_MS,
);
