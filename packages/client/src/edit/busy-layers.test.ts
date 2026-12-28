import { BASE_LAYER_ID } from "@brr/schema/world";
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
  "moves a brick to another layer while loose Technic pins lie on the table",
  async () => {
    const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
    const { container, editor, backend } = await startAimedEditor((bound) => {
      bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
      bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
    });
    disposals.push(() => editor.dispose());
    const brick = await importUsersBricks(editor, "my-brick.ldr", [
      "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    ]);
    const pin = await importUsersBricks(editor, "my-pin.ldr", [
      "1 0 0 -10 0 1 0 0 0 1 0 0 0 1 2780.dat",
    ]);
    await placeAt(editor, backend, pin, 400, 0);
    await answered(editor);
    await placeAt(editor, backend, pin, 600, 0);
    await answered(editor);
    await placeAt(editor, backend, brick, 0, 0);
    await answered(editor);
    editor.chooseItem(null);
    const scenery = container.get(LAYER_SERVICE).create("Scenery", "parts");
    if (!scenery.ok) throw new Error("the layer wasn't made");
    editor.selectPlacements(editor.placedCopies(new Set([brick])).map(({ key }) => key));
    await answered(editor);
    editor.moveSelectionToLayer(scenery.value, 0);
    await answered(editor);

    const { refs, placements } = editor.dump();
    const layers = placements.refId.map((ref, i) => `${refs[ref]} on ${placements.layer[i]}`);
    expect({ layers: layers.toSorted(), selected: editor.snapshot().selection?.layer }).toEqual({
      layers: [
        `${brick} on ${scenery.value}`,
        `${pin} on ${BASE_LAYER_ID}`,
        `${pin} on ${BASE_LAYER_ID}`,
      ].toSorted(),
      selected: { kind: "one", layer: scenery.value },
    });
  },
  TIMEOUT_MS,
);
