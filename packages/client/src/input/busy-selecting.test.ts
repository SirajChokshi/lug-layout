import { afterEach, expect, it, vi } from "vitest";
import { importUsersBricks, placeAt, startAimedEditor } from "../edit/aimed-editor.test-support.ts";
import { chosen } from "../edit/editor-choice.test-support.ts";
import type { IEditor } from "../edit/editor.ts";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { InThreadSim } from "../sim/in-thread-sim.test-support.ts";
import { INPUT_CONTROLLER, LAYOUT_DRIVE, LAYOUT_WORKER, SIM_CLIENT } from "../tokens.ts";
import type { IInputController, PointerInput } from "./input-controller.ts";

const TIMEOUT_MS = 120_000;
const HOUSE = { x: 0, z: 0 };
const SHED = { x: 400, z: 0 };
const TRACK_Z = 1200;
const NDC_SPAN_LDU = 4000;
const STRAIGHTS = "track:ldraw:74746";
const WALL = ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat", "1 4 0 -48 0 1 0 0 0 1 0 0 0 1 3001.dat"];

const disposals: Array<() => void> = [];

afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  vi.unstubAllGlobals();
});

async function answered(editor: IEditor): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await vi.waitFor(() => expect(editor.layoutWaiting()).toBe(false), { timeout: 30_000 });
}

function pointerAt(x: number, z: number, shiftKey: boolean, touch: boolean): PointerInput {
  return {
    pointerId: 1,
    touch,
    button: 0,
    clientX: 320 + x / 4,
    clientY: 240 + z / 4,
    ndcX: x / NDC_SPAN_LDU,
    ndcY: -z / NDC_SPAN_LDU,
    shiftKey,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    timeStampMs: 0,
    view: { left: 0, top: 0, right: 640, bottom: 480 },
  };
}

function press(input: IInputController, pointer: PointerInput): void {
  input.pointerDown(pointer);
  input.pointerUp(pointer, false);
}

async function placedHouse() {
  const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
  const { container, editor, backend } = await startAimedEditor((bound) => {
    bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
    bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
    bound.rebind(SIM_CLIENT).toConstantValue(new InThreadSim());
  });
  disposals.push(() => editor.dispose());
  const input = container.get(INPUT_CONTROLLER);
  const house = await importUsersBricks(editor, "my-house.ldr", WALL);
  await placeAt(editor, backend, house, HOUSE.x, HOUSE.z);
  await answered(editor);
  const turnTwice = async (): Promise<void> => {
    await chosen(editor, null);
    backend.aim(HOUSE.x, HOUSE.z);
    editor.click(0, 0, 0);
    await answered(editor);
    input.run("rotate", 0);
    input.run("rotate", 0);
    expect(editor.queuedEditsWaiting?.()).toBe(true);
  };
  return { editor, backend, input, turnTwice };
}

const ADDING = [
  {
    gesture: "shift-click",
    several: false,
    act: (input: IInputController) => press(input, pointerAt(SHED.x, SHED.z, true, false)),
  },
  {
    gesture: "tap while selecting several",
    several: true,
    act: (input: IInputController) => press(input, pointerAt(SHED.x, SHED.z, false, true)),
  },
  {
    gesture: "box drag while selecting several",
    several: true,
    act: (input: IInputController) => {
      const corner = pointerAt(SHED.x + 200, SHED.z + 200, false, true);
      input.pointerDown(pointerAt(SHED.x - 200, SHED.z - 200, false, true));
      input.pointerMove(corner);
      input.pointerUp(corner, false);
    },
  },
];

it.each(ADDING)(
  "adds the building under a $gesture made while two turns still wait for the engine",
  async ({ several, act }) => {
    const { editor, backend, input, turnTwice } = await placedHouse();
    const shed = await importUsersBricks(editor, "my-shed.ldr", WALL.slice(0, 1));
    await placeAt(editor, backend, shed, SHED.x, SHED.z);
    await answered(editor);
    if (several) {
      await chosen(editor, null);
      input.setSelectingSeveral(true);
    }
    await turnTwice();
    backend.aim(0, 0);
    act(input);
    await answered(editor);
    const { selection, history } = editor.snapshot();

    expect({ minX: selection?.box.minX, maxX: selection?.box.maxX, undo: history.undo }).toEqual({
      minX: HOUSE.x - 40,
      maxX: SHED.x + 40,
      undo: "rotate",
    });
  },
  TIMEOUT_MS,
);

it(
  "selects the whole track run under a double click made while two turns still wait for the engine",
  async () => {
    const { editor, backend, input, turnTwice } = await placedHouse();
    await chosen(editor, STRAIGHTS);
    backend.aim(-960, TRACK_Z);
    editor.pointerMove(0, 0);
    await answered(editor);
    editor.dragStart(0, 0);
    backend.aim(320, TRACK_Z);
    editor.dragMove(0, 0);
    await answered(editor);
    editor.dragEnd(0, 0, 0);
    await answered(editor);
    const laid = editor.dump().laidTrack.length;
    expect(laid).toBeGreaterThan(1);
    await turnTwice();
    backend.aim(0, 0);
    const pointer = pointerAt(-800, TRACK_Z, false, false);
    press(input, pointer);
    press(input, pointer);
    input.doubleClick(pointer);
    await answered(editor);
    const { selection, history } = editor.snapshot();

    expect({ selected: selection?.members.map(({ kind }) => kind), undo: history.undo }).toEqual({
      selected: Array.from({ length: laid }, () => "track"),
      undo: "rotate",
    });
  },
  TIMEOUT_MS,
);
