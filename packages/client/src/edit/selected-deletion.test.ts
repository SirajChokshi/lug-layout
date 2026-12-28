import type { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { LAYOUT_DRIVE, LAYOUT_LINK, LAYOUT_WORKER } from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";

const TIMEOUT_MS = 120_000;
const disposals: Array<() => void> = [];

afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  vi.unstubAllGlobals();
});

async function answered(editor: IEditor): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await vi.waitFor(() => expect(editor.layoutWaiting()).toBe(false), { timeout: 30_000 });
}

it(
  "deletes selected track and imported models at once, and checks the current world after changes and a worker restart",
  async () => {
    const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
    const { editor, backend, container } = await startAimedEditor((bound: Container) => {
      bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
      bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
    });
    disposals.push(() => editor.dispose());
    const lower = await importUsersBricks(editor, "my-lower-platform.ldr", [
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    ]);
    const upper = await importUsersBricks(editor, "my-upper-plate.ldr", [
      "1 1 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat",
    ]);
    const names = new Map([
      [lower, "lower"],
      [upper, "upper"],
    ]);
    const world = () => {
      const { refs, placements, laidTrack } = editor.dump();
      return {
        models: placements.refId
          .map(
            (ref, i) =>
              `${names.get(refs[ref] ?? "") ?? refs[ref]}@${placements.x[i]},${placements.z[i]}`,
          )
          .toSorted(),
        track: laidTrack.length,
      };
    };
    const select = async (x: number, z: number) => {
      await chosen(editor, null);
      backend.aim(x, z);
      editor.click(0, 0, 0);
      await answered(editor);
      const link = container.get(LAYOUT_LINK);
      do {
        await link.idle();
        await new Promise((resolve) => setTimeout(resolve, 0));
      } while (link.waiting || editor.layoutWaiting());
    };

    editor.setPlacementMode("precise");
    await chosen(editor, "track-piece:ldraw:74746");
    backend.aim(-960, 1200);
    editor.pointerMove(0, 0);
    await answered(editor);
    editor.click(0, 0, 0);
    await answered(editor);
    await placeAt(editor, backend, lower, 0, 0);
    await answered(editor);
    await placeAt(editor, backend, lower, 400, 0);
    await answered(editor);
    const initial = world();
    expect(initial.models).toHaveLength(2);
    expect(initial.track).toBe(1);

    await select(-960, 1200);
    editor.deleteSelection(0);
    expect(world().track).toBe(0);
    editor.undo(0);
    await answered(editor);
    expect(world()).toEqual(initial);

    await select(400, 0);
    editor.deleteSelection(0);
    expect(world().models).toEqual([initial.models.find((name) => name.includes("@0,"))]);
    editor.undo(0);
    await answered(editor);
    expect(world()).toEqual(initial);
    editor.redo(0);
    await answered(editor);
    expect(world().models).toHaveLength(1);
    editor.undo(0);
    await answered(editor);

    await placeAt(editor, backend, upper, 0, 0);
    await answered(editor);
    const stacked = world();
    expect(stacked.models).toHaveLength(3);

    await select(0, 0);
    editor.deleteSelection(0);
    await answered(editor);
    expect(world().models).toEqual(initial.models);

    editor.undo(0);
    await answered(editor);
    expect(world()).toEqual(stacked);

    container.get(LAYOUT_LINK)["workerFailed"]("the layout worker stopped answering");
    await answered(editor);
    await select(400, 0);
    editor.deleteSelection(0);
    await answered(editor);
    expect(world().models).toEqual(stacked.models.filter((name) => !name.includes("@400,")));

    await chosen(editor, null);
    backend.aim(-960, 1200);
    editor.click(0, 0, 0);
    editor.deleteSelection(0);
    await answered(editor);
    expect(world().track).toBe(0);
    editor.undo(0);
    await answered(editor);
    expect(world().track).toBe(1);
  },
  TIMEOUT_MS,
);
