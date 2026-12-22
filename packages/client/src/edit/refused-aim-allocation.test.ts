import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { expect, it } from "vitest";
import { SETTLED_AT_ONCE, placementChoice } from "../connect/placement-search.ts";
import { CursorPick, RESTS_ON_TABLE_Y_PLATES } from "./cursor-pick.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import {
  importUsersBricks,
  startAimedEditor,
  type AimedBackend,
} from "./aimed-editor.test-support.ts";

const MY_TWO_PLATES = "my-two-plate-stack.ldr";
const MY_PINNED_BRICK = "my-pinned-technic-brick.ldr";
const MY_PLATE = "my-plate.ldr";
const STACK_AT = 80;
const PINNED_AT = -80;
const JUST_PAST_THE_FRONT_EDGE_LDU = 2;
const OFF_THE_PINS_AXIS_LDU = 12;
const BEHIND_THE_PINNED_BRICK_LDU = -30;
const AIM_X = [STACK_AT, PINNED_AT - OFF_THE_PINS_AXIS_LDU];
const AIM_Z = [JUST_PAST_THE_FRONT_EDGE_LDU, BEHIND_THE_PINNED_BRICK_LDU];
const WINDOWS = { windowCalls: 4000, warmWindows: 20, windows: 25 };
const QUIET_WINDOW: HeapAllocation = { young: 0, old: 0, collections: 0 };
const REFUSED_AIM_ALLOCATION_TIMEOUT_MS = 60_000;

async function placeAt(editor: Editor, backend: AimedBackend, item: string, x: number, z: number) {
  await chosen(editor, item);
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
}

function aimsOf(editor: Editor, windows: ReadonlyArray<CursorPick>) {
  const held = editor["active"];
  if (!held) throw new Error("the editor holds nothing to aim");
  const body = editor["connectedOf"](held);
  const search = editor["search"];
  const choice = placementChoice();
  let walks = false;
  const aimAt = (aim: number): void => {
    const window = windows[aim];
    if (!window) throw new Error(`no window for aim ${aim}`);
    walks = search.begin(body, window, RESTS_ON_TABLE_Y_PLATES, null, choice) !== SETTLED_AT_ONCE;
  };
  const answered = (aim: number) => {
    aimAt(aim);
    return { walks, refused: !choice.accepted };
  };
  let step = 0;
  const aimsInTurn = (): void => {
    aimAt(step);
    step = (step + 1) % windows.length;
  };
  return { answered, aimsInTurn };
}

it(
  "aims the assist walk at a user's held plate refused for an overlap, against a user's two-plate stack, where the walk lifts it to the stack's top studs, and against a user's Technic brick's pin, where there are none, and both aims walk without allocating young or old bytes beyond an empty probe's, with no collections, in every measured window once allocationWindows has settled and confirmed it",
  async () => {
    const { editor, backend } = await startAimedEditor();
    if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
    const stack = await importUsersBricks(editor, MY_TWO_PLATES, [
      "1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3023.dat",
      "1 4 0 -16 0 1 0 0 0 1 0 0 0 1 3023.dat",
    ]);
    const pinned = await importUsersBricks(editor, MY_PINNED_BRICK, [
      "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3700.dat",
      "1 0 0 -14 10 0 0 -1 0 1 0 1 0 0 2780.dat",
    ]);
    const plate = await importUsersBricks(editor, MY_PLATE, [
      "1 14 0 -8 0 1 0 0 0 1 0 0 0 1 3023.dat",
    ]);
    editor.setPlacementMode("precise");
    await placeAt(editor, backend, stack, STACK_AT, 0);
    await placeAt(editor, backend, pinned, PINNED_AT, 0);
    editor.setPlacementMode("assist");
    await chosen(editor, plate);
    const windows = AIM_X.map((x, aim) => {
      backend.aim(x, AIM_Z[aim] ?? 0);
      editor.pointerMove(0, 0);
      const window = new CursorPick();
      window.copy(editor["pick"]);
      return window;
    });
    const { answered, aimsInTurn } = aimsOf(editor, windows);
    const aimed = windows.map((_, aim) => answered(aim));

    const measured = allocationWindows(aimsInTurn, WINDOWS);

    expect({ aimed, measured }).toEqual({
      aimed: windows.map(() => ({ walks: true, refused: true })),
      measured: Array.from({ length: WINDOWS.windows }, () => QUIET_WINDOW),
    });
  },
  REFUSED_AIM_ALLOCATION_TIMEOUT_MS,
);
