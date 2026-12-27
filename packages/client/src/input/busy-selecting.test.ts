import { afterEach, expect, it, vi } from "vitest";
import { importUsersBricks, placeAt, startAimedEditor } from "../edit/aimed-editor.test-support.ts";
import type { IEditor } from "../edit/editor.ts";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { InThreadSim } from "../sim/in-thread-sim.test-support.ts";
import { INPUT_CONTROLLER, LAYOUT_DRIVE, LAYOUT_WORKER, SIM_CLIENT } from "../tokens.ts";
import type { PointerInput } from "./input-controller.ts";

const TIMEOUT_MS = 120_000;
const HOUSE = { x: 0, z: 0 };
const SHED = { x: 400, z: 0 };
const WALL = ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat", "1 4 0 -48 0 1 0 0 0 1 0 0 0 1 3001.dat"];

afterEach(() => {
  vi.unstubAllGlobals();
});

async function answered(editor: IEditor): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await vi.waitFor(() => expect(editor.layoutWaiting()).toBe(false), { timeout: 30_000 });
}

function pointerAt(shiftKey: boolean): PointerInput {
  return {
    pointerId: 1,
    touch: false,
    button: 0,
    clientX: 320,
    clientY: 240,
    ndcX: 0,
    ndcY: 0,
    shiftKey,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    timeStampMs: 0,
    view: { left: 0, top: 0, right: 640, bottom: 480 },
  };
}

it.each(["shift-click", "double click"] as const)(
  "selects the building under a %s made while two turns still wait for the engine",
  async (gesture) => {
    const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
    const { container, editor, backend } = await startAimedEditor((bound) => {
      bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
      bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
      bound.rebind(SIM_CLIENT).toConstantValue(new InThreadSim());
    });
    const input = container.get(INPUT_CONTROLLER);
    const house = await importUsersBricks(editor, "my-house.ldr", WALL);
    const shed = await importUsersBricks(editor, "my-shed.ldr", WALL.slice(0, 1));
    await placeAt(editor, backend, house, HOUSE.x, HOUSE.z);
    await answered(editor);
    await placeAt(editor, backend, shed, SHED.x, SHED.z);
    await answered(editor);
    editor.chooseItem(null);
    backend.aim(HOUSE.x, HOUSE.z);
    editor.click(0, 0, 0);
    await answered(editor);
    input.run("rotate", 0);
    input.run("rotate", 0);
    backend.aim(SHED.x, SHED.z);
    if (gesture === "shift-click") {
      input.pointerDown(pointerAt(true));
      input.pointerUp(pointerAt(true), false);
    } else input.doubleClick(pointerAt(false));
    await answered(editor);
    const { selection, history } = editor.snapshot();
    editor.dispose();

    expect({ minX: selection?.box.minX, maxX: selection?.box.maxX, undo: history.undo }).toEqual({
      minX: gesture === "shift-click" ? HOUSE.x - 40 : SHED.x - 40,
      maxX: SHED.x + 40,
      undo: "rotate",
    });
  },
  TIMEOUT_MS,
);
