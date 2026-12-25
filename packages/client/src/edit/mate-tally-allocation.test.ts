import { measureSteady } from "@brr/config/allocation";
import { afterEach, expect, it, vi } from "vitest";
import type { AimedBackend } from "./aimed-backend.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import {
  connectorImporter,
  imported,
  settledAt,
  startFramedEditor,
  usersFile,
} from "./framed-editor.test-support.ts";

const BASEPLATE = "ldraw:3811@2";
const STUD = 20;

afterEach(() => {
  vi.unstubAllGlobals();
});

async function queueSettled(editor: IEditor): Promise<void> {
  while (editor.snapshot().queuedPlacement !== null) {
    await new Promise<void>((resolve) => {
      const stop = editor.subscribe(() => {
        stop();
        resolve();
      });
    });
  }
}

function settledPlacer(editor: IEditor, backend: AimedBackend) {
  return async (item: string, x: number, z: number) => {
    await chosen(editor, item);
    editor.chooseItem(item);
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    await queueSettled(editor);
    return { reason: editor.lastRefusal?.reason ?? null };
  };
}

const MY_SIXTEEN_BY_SIXTEEN_PLATE = [
  "1 71 0 0 -80 1 0 0 0 1 0 0 0 1 92438.dat",
  "1 71 0 0 80 1 0 0 0 1 0 0 0 1 92438.dat",
];
const MY_ONE_BY_ONE_PLATE = ["1 71 0 0 0 1 0 0 0 1 0 0 0 1 3024.dat"];
const STUDS_UNDER_A_SIXTEEN_BY_SIXTEEN_PLATE = 256;
const STUDS_UNDER_A_ONE_BY_ONE_PLATE = 1;
const TALLY_WINDOW_MOVES = 10;
const TALLY_WARM_WINDOWS = 400;
const TALLY_MAX_WINDOWS = 60_000;
const TALLY_BUDGET_MS = 240_000;
const TALLY_CELLS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [STUD, 0],
];

interface WindowBytes {
  readonly young: number;
  readonly old: number;
}

it("tallies the 256 studs a user's own 16 x 16 plate takes on a 3811 on pointer moves that seat it afresh for exactly the young and old bytes a window of a user's own 1 x 1 plate on the same studs, each fully settled after both have been held once, with inlining off", async () => {
  const started = await startFramedEditor({
    importer: connectorImporter,
    simWorker: true,
    missingFrameThrows: true,
  });
  const { editor, backend } = started;
  const big = await imported(
    editor,
    "my-16x16-plate.ldr",
    usersFile("my-16x16-plate.ldr", MY_SIXTEEN_BY_SIXTEEN_PLATE),
  );
  const small = await imported(
    editor,
    "my-1x1-plate.ldr",
    usersFile("my-1x1-plate.ldr", MY_ONE_BY_ONE_PLATE),
  );
  expect((await settledPlacer(editor, backend)(BASEPLATE, 0, 0)).reason).toBeNull();
  let moves = 0;
  const seatAfresh = () => {
    const [x, z] = TALLY_CELLS[moves++ % TALLY_CELLS.length] ?? [0, 0];
    backend.aim(x, z);
    editor.pointerMove(0, 0);
  };
  const studsHeld = () => {
    let studs = 0;
    for (const mate of editor.snapshot().hover?.placement?.mates ?? []) studs += mate.connectors;
    return studs;
  };
  const holding = async (item: string) => {
    await chosen(editor, item);
    await settledAt(started, 0, 0);
  };
  const steadyWindow = async (item: string): Promise<WindowBytes> => {
    await holding(item);
    const perMove = measureSteady(seatAfresh, {
      windowCalls: TALLY_WINDOW_MOVES,
      warmWindows: TALLY_WARM_WINDOWS,
      maxWindows: TALLY_MAX_WINDOWS,
      budgetMs: TALLY_BUDGET_MS,
    });
    return {
      young: Math.round(perMove.young * TALLY_WINDOW_MOVES),
      old: Math.round(perMove.old * TALLY_WINDOW_MOVES),
    };
  };
  for (const item of [small, big]) await holding(item);
  const smallWindow = await steadyWindow(small);
  const smallStuds = studsHeld();
  const bigWindow = await steadyWindow(big);
  const bigStuds = studsHeld();

  expect({ big: bigStuds, small: smallStuds }).toEqual({
    big: STUDS_UNDER_A_SIXTEEN_BY_SIXTEEN_PLATE,
    small: STUDS_UNDER_A_ONE_BY_ONE_PLATE,
  });
  expect(bigWindow).toEqual(smallWindow);
}, 600_000);
