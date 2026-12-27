import { afterEach, expect, it, vi } from "vitest";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { LAYOUT_DRIVE, LAYOUT_WORKER } from "../tokens.ts";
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
