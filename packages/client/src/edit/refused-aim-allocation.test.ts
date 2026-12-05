import { NO_STUD_TOP } from "@brr/domain";
import { expect, it } from "vitest";
import { PlacementSearch } from "../connect/placement-search.ts";
import { CursorPick } from "./cursor-pick.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import {
  allocatedBy,
  importUsersBricks,
  minorCollectionOrThrow,
  quietWindowOf,
  startAimedEditor,
  warmBrackets,
  type AimedBackend,
  type CallsWindow,
} from "./fixed-window-allocation.test-support.ts";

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
const STACK_TOP_PLATES = 2;
const STUD_TOPS = [STACK_TOP_PLATES, NO_STUD_TOP];
const WINDOW_CALLS = 4000;
const WARM_WINDOWS = 20;
const MEASURED_WINDOWS = 25;
const WINDOW_WARM_CALLS = 1000;
const REFUSED_AIM_ALLOCATION_TIMEOUT_MS = 60_000;

async function placeAt(editor: Editor, backend: AimedBackend, item: string, x: number, z: number) {
  await chosen(editor, item);
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
}

function sweepsOf(editor: Editor, windows: ReadonlyArray<CursorPick>) {
  const held = editor["active"];
  if (!held) throw new Error("the editor holds nothing to sweep for");
  const { volumes } = editor["connectedOf"](held);
  const search = editor["search"];
  if (!(search instanceof PlacementSearch)) {
    throw new Error("the placement search token is bound to another class");
  }
  const studTops = search["studTops"];
  const sweepAt = (aim: number): number => {
    const window = windows[aim];
    if (!window) throw new Error(`no window for aim ${aim}`);
    return studTops.lowestPlates(
      search["scratch"].place(volumes, window),
      search["volumes"],
      search["exempt"],
      search["placedConnectors"],
    );
  };
  let step = 0;
  const sweeps: CallsWindow = (calls) => {
    for (let call = 0; call < calls; call++, step++) sweepAt(step % windows.length);
  };
  let probeStep = 0;
  const emptyProbe: CallsWindow = (calls) => {
    for (let call = 0; call < calls; call++) probeStep++;
  };
  return { sweepAt, sweeps, emptyProbe };
}

it(
  "the stud-top sweep for an aim refused for an overlap allocates nothing: with the arguments the assist walk's begin passes, a user's held plate refused against a user's two-plate stack, where it finds the stack's top studs 2 plates up, and against a user's Technic brick's pin, where it finds none, reads exactly an empty probe's young and old bytes, with no collections, in every measured window",
  async () => {
    const minorCollection = minorCollectionOrThrow();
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
    const { sweepAt, sweeps, emptyProbe } = sweepsOf(editor, windows);
    const found = windows.map((_, aim) => sweepAt(aim));
    warmBrackets();
    for (let call = 0; call < WINDOW_WARM_CALLS; call++) {
      sweeps(1);
      emptyProbe(1);
    }

    const measuredPair = () => {
      minorCollection();
      const sweepWindow = allocatedBy(sweeps, WINDOW_CALLS);
      minorCollection();
      const probe = allocatedBy(emptyProbe, WINDOW_CALLS);
      return { sweeps: sweepWindow, probe };
    };
    for (let warm = 0; warm < WARM_WINDOWS; warm++) measuredPair();
    const measured = Array.from({ length: MEASURED_WINDOWS }, measuredPair);

    expect({ found, measured }).toEqual({
      found: STUD_TOPS,
      measured: measured.map(({ probe }) => ({
        sweeps: quietWindowOf(probe),
        probe: quietWindowOf(probe),
      })),
    });
  },
  REFUSED_AIM_ALLOCATION_TIMEOUT_MS,
);
