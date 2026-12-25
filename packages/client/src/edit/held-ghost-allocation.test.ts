import { allocationWindows } from "@brr/config/allocation";
import { afterAll, expect, it, vi } from "vitest";
import { chosen } from "./editor-choice.test-support.ts";
import {
  imported,
  plainImporter,
  settledAt,
  SIDE_RAY_ON_NDC_ONE_CANVAS_PX,
  startFramedEditor,
  usersFile,
} from "./framed-editor.test-support.ts";

const PLATE_AT_LDU = 320;
const PAST_THE_TABLE_EDGE_LDU = 4160;
const WARM_UP_WINDOWS = 15;
const WINDOW_MOVES = 4000;
const WINDOWS = 5;
const TIMEOUT_MS = 240_000;

afterAll(() => {
  vi.unstubAllGlobals();
});

it(
  "holds a user's own model still past the table's edge, beside a user's own placed plate, without the held ghost allocating in either generation or collecting on pointer moves that leave its hover unchanged, even when V8 inlines nothing",
  async () => {
    const started = await startFramedEditor({
      importer: plainImporter,
      canvasWidth: SIDE_RAY_ON_NDC_ONE_CANVAS_PX,
      simWorker: true,
      indexedDb: true,
    });
    const { editor, backend } = started;
    const plate = await imported(
      editor,
      "my-plain-plate.ldr",
      usersFile("my-plain-plate.ldr", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]),
    );
    const shed = await imported(
      editor,
      "my-shed.ldr",
      usersFile("my-shed.ldr", [
        "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
        "1 14 0 -48 0 1 0 0 0 1 0 0 0 1 3003.dat",
      ]),
    );
    await chosen(editor, plate);
    backend.aim(PLATE_AT_LDU, PLATE_AT_LDU);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    await chosen(editor, shed);
    const at = await settledAt(started, PAST_THE_TABLE_EDGE_LDU, PAST_THE_TABLE_EDGE_LDU);
    editor.pointerMove(0, 0);
    const shown = editor.snapshot();
    const windows = allocationWindows(() => editor.pointerMove(0, 0), {
      windowCalls: WINDOW_MOVES,
      warmWindows: WARM_UP_WINDOWS,
      windows: WINDOWS,
    });

    expect({
      placements: editor.snapshot().placements,
      at,
      windows,
      sameSnapshot: editor.snapshot() === shown,
    }).toEqual({
      placements: 1,
      at: { pose: [PAST_THE_TABLE_EDGE_LDU, PAST_THE_TABLE_EDGE_LDU], snap: null },
      windows: Array.from({ length: WINDOWS }, () => ({ young: 0, old: 0, collections: 0 })),
      sameSnapshot: true,
    });
  },
  TIMEOUT_MS,
);
