import { STUD_LDU } from "@brr/math";
import { afterEach, expect, it, vi } from "vitest";
import { toolHints } from "../commands/tool-hints.ts";
import { LAYOUT_FOCUS } from "../input/key-focus.ts";
import { INPUT_CONTROLLER, SIM_WORKER_FACTORY } from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";

const TIMEOUT_MS = 180_000;
const FIRST_X = -640;
const ON_LAYOUT = { x: 200, z: 440 };
const FAR_STUDS = 8;

afterEach(() => {
  vi.unstubAllGlobals();
});

async function copiedBrick() {
  const { container, editor, backend } = await startAimedEditor((bindings) =>
    bindings.rebind(SIM_WORKER_FACTORY).toConstantValue(() => new MessageChannel().port1),
  );
  const brick = await importUsersBricks(editor, "my-brick.ldr", [
    "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
  ]);
  await placeAt(editor, backend, brick, FIRST_X, 0);
  await chosen(editor, null);
  backend.aim(FIRST_X, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const input = container.get(INPUT_CONTROLLER);
  const press = (key: string, modifiers: { ctrlKey?: boolean; shiftKey?: boolean } = {}) =>
    input.keyDown({
      key,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      repeat: false,
      composing: false,
      timeStampMs: 0,
      focus: LAYOUT_FOCUS,
      ...modifiers,
    });
  const placed = () => {
    const { x, z } = editor.dump().placements;
    return Array.from(x, (at, i) => ({ x: at, z: z[i] }));
  };
  const hints = () => toolHints(editor.snapshot()).hints.map(({ text }) => text);
  press("c", { ctrlKey: true });
  return { editor, backend, press, placed, hints };
}

it(
  "pastes, moves and drops a copy from the keyboard alone: the copy shows at a cursor in the view at once, the arrows walk it, and Enter drops it there",
  async () => {
    const { editor, press, placed, hints } = await copiedBrick();
    editor.pointerLeave();

    press("v", { ctrlKey: true });
    const shown = editor.snapshot().keyboardCursor;
    if (shown === null) throw new Error("the paste showed no cursor");
    const shownHints = hints();
    press("ArrowRight");
    press("ArrowDown", { shiftKey: true });
    const dropAt = { x: shown.x + STUD_LDU, z: shown.z + FAR_STUDS * STUD_LDU };
    const moved = editor.snapshot().keyboardCursor;
    const before = placed();
    press("Enter");

    expect({
      shownHints,
      moved,
      before,
      after: placed(),
      gesture: editor.snapshot().gesture,
    }).toEqual({
      shownHints: ["drop here", "move", "rotate", "cancel"],
      moved: dropAt,
      before: [{ x: FIRST_X, z: 0 }],
      after: [{ x: FIRST_X, z: 0 }, dropAt],
      gesture: null,
    });
  },
  TIMEOUT_MS,
);

it(
  "drops a copy that follows the mouse where it stands when Enter is pressed",
  async () => {
    const { editor, backend, press, placed, hints } = await copiedBrick();
    backend.aim(ON_LAYOUT.x, ON_LAYOUT.z);
    editor.pointerMove(0, 0);

    press("v", { ctrlKey: true });
    const cursor = editor.snapshot().keyboardCursor;
    const shownHints = hints();
    press("Enter");

    expect({ cursor, shownHints, after: placed() }).toEqual({
      cursor: null,
      shownHints: ["drop", "rotate", "cancel"],
      after: [{ x: FIRST_X, z: 0 }, ON_LAYOUT],
    });
  },
  TIMEOUT_MS,
);
