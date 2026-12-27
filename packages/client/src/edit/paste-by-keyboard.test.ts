import { BRICK_LDU, PLATE_LDU, STUD_LDU } from "@brr/math";
import { afterEach, expect, it, vi } from "vitest";
import { toolHints } from "../commands/tool-hints.ts";
import { LAYOUT_FOCUS, type KeyFocus } from "../input/key-focus.ts";
import { INPUT_CONTROLLER, SIM_WORKER_FACTORY } from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";

const TIMEOUT_MS = 180_000;
const FIRST_X = -640;
const ON_LAYOUT = { x: 200, z: 440 };
const FAR_STUDS = 8;
const TOWER_BRICKS = 5;
const RAY_LENGTH_LDU = 10_000;
const TOOLBAR_BUTTON = {
  kind: "control",
  role: "button",
  origin: "keyboard",
  inDialog: false,
} satisfies KeyFocus;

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
  const press = (
    key: string,
    changes: { ctrlKey?: boolean; shiftKey?: boolean; focus?: KeyFocus } = {},
  ) =>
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
      ...changes,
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

it(
  "drops a copy that follows the mouse on the tower it is shown on when Enter is pressed, though a tilted camera looks past the tower's top at the table behind",
  async () => {
    const { editor, backend, press } = await copiedBrick();
    const tower = await importUsersBricks(
      editor,
      "my-tower.ldr",
      Array.from(
        { length: TOWER_BRICKS },
        (_, level) => `1 4 0 ${-BRICK_LDU * (level + 1)} 0 1 0 0 0 1 0 0 0 1 3001.dat`,
      ),
    );
    await placeAt(editor, backend, tower, ON_LAYOUT.x, ON_LAYOUT.z);
    await chosen(editor, null);
    const topLdu = TOWER_BRICKS * BRICK_LDU;
    vi.spyOn(backend, "rayThroughNdc").mockImplementation((_ndc, out) => {
      const { x, z } = ON_LAYOUT;
      out.set([x, topLdu + RAY_LENGTH_LDU, z + RAY_LENGTH_LDU, 0, -Math.SQRT1_2, -Math.SQRT1_2]);
    });
    editor.pointerMove(0, 0);

    press("v", { ctrlKey: true });
    press("Enter");

    const { x, z, yPlates } = editor.dump().placements;
    expect({
      dropped: { x: x[2], z: z[2], yPlates: yPlates[2] },
      gesture: editor.snapshot().gesture,
      cursor: editor.snapshot().keyboardCursor,
    }).toEqual({
      dropped: { ...ON_LAYOUT, yPlates: topLdu / PLATE_LDU },
      gesture: null,
      cursor: null,
    });
  },
  TIMEOUT_MS,
);

it(
  "drops a copy pasted while a toolbar button has the keyboard focus on the next Enter, for the layout takes the focus, unless the button is in a dialog",
  async () => {
    const { editor, press, placed } = await copiedBrick();
    editor.pointerLeave();

    const pasted = press("v", { ctrlKey: true, focus: TOOLBAR_BUTTON });
    const focus = pasted === "editor-layout" ? LAYOUT_FOCUS : TOOLBAR_BUTTON;
    const entered = press("Enter", { focus });
    const dropped = { bricks: placed().length, gesture: editor.snapshot().gesture };
    const inDialog = press("v", { ctrlKey: true, focus: { ...TOOLBAR_BUTTON, inDialog: true } });

    expect({ pasted, entered, dropped, inDialog }).toEqual({
      pasted: "editor-layout",
      entered: "editor",
      dropped: { bricks: 2, gesture: null },
      inDialog: "editor",
    });
  },
  TIMEOUT_MS,
);
