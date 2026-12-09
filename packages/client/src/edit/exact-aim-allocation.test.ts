import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { expect, it, vi } from "vitest";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import {
  importUsersBricks,
  startAimedEditor,
  type AimedBackend,
} from "./aimed-editor.test-support.ts";

const MY_SIDING_YARD = "my-siding-yard-module.ldr";
const YARD_AT = 320;
const AIMS: ReadonlyArray<readonly [number, number]> = [
  [YARD_AT + 80, YARD_AT + 70],
  [YARD_AT, YARD_AT - 200],
  [YARD_AT + 120, YARD_AT + 70],
];
const SLEEPER_LEVEL = 1;
const BRICK_TOP_LEVEL = 3;
const TABLE_LEVEL = 0;
const LEVELS = [SLEEPER_LEVEL, BRICK_TOP_LEVEL, TABLE_LEVEL];
const RAY_FLOATS = 6;
const WINDOWS = { windowCalls: 4000, warmWindows: 20, windows: 25 };
const QUIET_WINDOW: HeapAllocation = { young: 0, old: 0, collections: 0 };
const EXACT_AIM_ALLOCATION_TIMEOUT_MS = 60_000;

async function placeAt(editor: Editor, backend: AimedBackend, item: string, x: number, z: number) {
  await chosen(editor, item);
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
}

it(
  "aiming over a user's module reads its own 9V straight's exact layers without allocating: the outer sleepers aim at the sleeper level, the module's own 1 x 2 brick at its box top, and the gap between two sleepers at the table, in turn",
  async () => {
    const { editor, backend } = await startAimedEditor();
    if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
    const yard = await importUsersBricks(editor, MY_SIDING_YARD, [
      "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
      "1 16 0 -8 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 4 0 -24 200 1 0 0 0 1 0 0 0 1 3004.dat",
    ]);
    editor.setPlacementMode("precise");
    await placeAt(editor, backend, yard, YARD_AT, YARD_AT);
    const rays = AIMS.map(([x, z]) => {
      backend.aim(x, z);
      const ray = new Float64Array(RAY_FLOATS);
      backend.rayThrough(0, 0, ray);
      return ray;
    });
    const grounds = AIMS.map(([x, z]) => Float64Array.of(x, z));
    const aimedAt = (aim: number): number => {
      const ray = rays[aim];
      const ground = grounds[aim];
      if (!ray || !ground) throw new Error(`no ray for aim ${aim}`);
      return editor["aimedYPlates"](ray, ground);
    };
    await vi.waitFor(() => expect(AIMS.map((_, aim) => aimedAt(aim))).toEqual(LEVELS), {
      timeout: EXACT_AIM_ALLOCATION_TIMEOUT_MS,
    });
    let step = 0;
    const aimsInTurn = (): void => {
      aimedAt(step);
      step = (step + 1) % AIMS.length;
    };

    const measured = allocationWindows(aimsInTurn, WINDOWS);

    expect(measured).toEqual(Array.from({ length: WINDOWS.windows }, () => QUIET_WINDOW));
  },
  EXACT_AIM_ALLOCATION_TIMEOUT_MS,
);
