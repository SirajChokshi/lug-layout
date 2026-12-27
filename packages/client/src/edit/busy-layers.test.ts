import { afterEach, expect, it, vi } from "vitest";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { LAYER_SERVICE, LAYOUT_DRIVE, LAYOUT_WORKER } from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import type { IEditor } from "./editor.ts";

const TIMEOUT_MS = 120_000;

afterEach(() => {
  vi.unstubAllGlobals();
});

async function answered(editor: IEditor): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await vi.waitFor(() => expect(editor.layoutWaiting()).toBe(false), { timeout: 30_000 });
}

it(
  "moves a brick to another layer while a loose Technic pin lies on the table",
  async () => {
    const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
    const { container, editor, backend } = await startAimedEditor((bound) => {
      bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
      bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
    });
    const brick = await importUsersBricks(editor, "my-brick.ldr", [
      "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    ]);
    const pin = await importUsersBricks(editor, "my-pin.ldr", [
      "1 0 0 -10 0 1 0 0 0 1 0 0 0 1 2780.dat",
    ]);
    await placeAt(editor, backend, pin, 400, 0);
    await answered(editor);
    await placeAt(editor, backend, brick, 0, 0);
    await answered(editor);
    editor.chooseItem(null);
    const scenery = container.get(LAYER_SERVICE).create("Scenery", "parts");
    if (!scenery.ok) throw new Error("the layer wasn't made");
    editor.click(0, 0, 0);
    editor.moveSelectionToLayer(scenery.value, 0);
    await answered(editor);
    const { placements, selection } = editor.snapshot();

    expect({ placements, moved: selection?.primary.item, layer: selection?.layer }).toEqual({
      placements: 2,
      moved: brick,
      layer: { kind: "one", layer: scenery.value },
    });
    editor.dispose();
  },
  TIMEOUT_MS,
);
