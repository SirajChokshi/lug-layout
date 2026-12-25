import { allocationWindows } from "@brr/config/allocation";
import { afterAll, expect, it, vi } from "vitest";
import { importUsersBricks } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import {
  plainImporter,
  settledAt,
  SIDE_RAY_ON_NDC_ONE_CANVAS_PX,
  startFramedEditor,
} from "./framed-editor.test-support.ts";

const STREET_AT_LDU = 320;
const BESIDE_THE_STREET_Z_LDU = 960;
const PAST_THE_TABLE_EDGE_LDU = 4160;
const WARM_UP_WINDOWS = 15;
const WINDOW_MOVES = 4000;
const WINDOWS = 5;

afterAll(() => {
  vi.unstubAllGlobals();
});

it("holds a user's own road model past the table's edge, beside its own placed copy, without its road readout allocating in either generation, collecting or publishing a new snapshot on pointer moves that leave the readout unchanged, even when V8 inlines nothing, and updates the readout when the hover changes", async () => {
  const started = await startFramedEditor({
    importer: plainImporter,
    canvasWidth: SIDE_RAY_ON_NDC_ONE_CANVAS_PX,
    simWorker: true,
    indexedDb: true,
  });
  const { editor, backend } = started;
  const street = await importUsersBricks(editor, "my-street.ldr", [
    "1 72 0 0 0 1 0 0 0 1 0 0 0 1 44336p04.dat",
  ]);
  await chosen(editor, street);
  backend.aim(STREET_AT_LDU, STREET_AT_LDU);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await chosen(editor, street);
  const away = await settledAt(started, PAST_THE_TABLE_EDGE_LDU, PAST_THE_TABLE_EDGE_LDU);
  editor.pointerMove(0, 0);
  const shown = editor.snapshot();
  const windows = allocationWindows(() => editor.pointerMove(0, 0), {
    windowCalls: WINDOW_MOVES,
    warmWindows: WARM_UP_WINDOWS,
    windows: WINDOWS,
  });
  const sameSnapshot = editor.snapshot() === shown;
  const beside = await settledAt(started, STREET_AT_LDU, BESIDE_THE_STREET_Z_LDU);

  expect({
    placements: editor.snapshot().placements,
    away,
    windows,
    sameSnapshot,
    beside,
  }).toEqual({
    placements: 1,
    away: { pose: [PAST_THE_TABLE_EDGE_LDU, PAST_THE_TABLE_EDGE_LDU], snap: "free" },
    windows: Array.from({ length: WINDOWS }, () => ({ young: 0, old: 0, collections: 0 })),
    sameSnapshot: true,
    beside: { pose: [STREET_AT_LDU, BESIDE_THE_STREET_Z_LDU], snap: "snapped" },
  });
}, 240_000);
