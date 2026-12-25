import { allocationWindows } from "@brr/config/allocation";
import { afterEach, expect, it, vi } from "vitest";
import {
  importUsersBricks,
  placeAt,
  startAimedEditor,
  type AimedBackend,
} from "./aimed-editor.test-support.ts";
import { Editor } from "./editor.ts";
import type { PlacedModel } from "./placed-chunks.ts";

type Ground = readonly [number, number];

const SPUR_STRAIGHTS = 3;
const STRAIGHT_LENGTH_LDU = 320;
const SPUR_AT: Ground = [0, 0];
const HUT_AT: Ground = [0, 400];
const CELLS_ALONG_THE_SPUR = Int32Array.of(-20, 0, -10, 0, 0, 0, 10, 0, 20, 0);
const CELL_COUNT = CELLS_ALONG_THE_SPUR.length / 2;
const WINDOW_CALLS = 1_000;
const WARM_WINDOWS = 60;
const WINDOWS = 30;

async function concreteEditor(): Promise<{ editor: Editor; backend: AimedBackend }> {
  const { editor, backend } = await startAimedEditor();
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  return { editor, backend };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function spurOfStraights(): ReadonlyArray<string> {
  return Array.from({ length: SPUR_STRAIGHTS }, (_, straight) => {
    const x = (straight - (SPUR_STRAIGHTS - 1) / 2) * STRAIGHT_LENGTH_LDU;
    return `1 16 ${x} 0 0 1 0 0 0 1 0 0 0 1 74746.dat`;
  });
}

const HUT_PARTS = [
  "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3003.dat",
  "1 4 0 -48 0 1 0 0 0 1 0 0 0 1 3003.dat",
  "1 15 0 -56 0 1 0 0 0 1 0 0 0 1 3022.dat",
];

async function placeUsersModel(
  editor: Editor,
  backend: AimedBackend,
  name: string,
  lines: ReadonlyArray<string>,
  at: Ground,
): Promise<void> {
  await placeAt(editor, backend, await importUsersBricks(editor, name, lines), ...at);
  editor.chooseItem(null);
}

async function spurAndHut() {
  const { editor, backend } = await concreteEditor();
  await placeUsersModel(editor, backend, "my-spur.ldr", spurOfStraights(), SPUR_AT);
  await placeUsersModel(editor, backend, "my-hut.ldr", HUT_PARTS, HUT_AT);
  await vi.waitFor(() => expect(editor.dump().studChecks).toBe(0), { timeout: 60_000 });
  const models = editor["placed"].models();
  const spur = models.find((model) => model.carried !== null);
  const hut = models.find((model) => model.carried === null);
  if (!spur || !hut) throw new Error("the spur and the hut aren't both placed");
  return { editor, models, spur, hut };
}

function coveredCells(editor: Editor, model: PlacedModel): boolean[] {
  const coverage = editor["tableCoveredUnder"](model);
  return Array.from({ length: CELL_COUNT }, (_, cell) =>
    coverage(CELLS_ALONG_THE_SPUR[2 * cell] ?? 0, CELLS_ALONG_THE_SPUR[2 * cell + 1] ?? 0),
  );
}

it("answers which table cells a user's own spur of 9V straights and a user's hut beside it would cover, without allocating, with inlining off, call after call", async () => {
  const { editor, models, spur, hut } = await spurAndHut();
  const verdicts = { hut: coveredCells(editor, hut), spur: coveredCells(editor, spur) };
  const turns = [hut, spur];
  let next = 0;
  let covered = 0;

  const windows = allocationWindows(
    () => {
      const model = turns[next] ?? hut;
      next = 1 - next;
      const coverage = editor["tableCoveredUnder"](model);
      for (let cell = 0; cell < CELL_COUNT; cell++) {
        const cellX = CELLS_ALONG_THE_SPUR[2 * cell] ?? 0;
        const cellZ = CELLS_ALONG_THE_SPUR[2 * cell + 1] ?? 0;
        if (coverage(cellX, cellZ)) covered++;
      }
    },
    { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
  );

  expect({
    placed: models.length,
    carriedBySpur: editor["trackWorld"].carriedRange(spur),
    verdicts,
    covered: covered > 0,
    windows,
  }).toEqual({
    placed: 2,
    carriedBySpur: [0, SPUR_STRAIGHTS],
    verdicts: {
      hut: Array.from({ length: CELL_COUNT }, () => true),
      spur: Array.from({ length: CELL_COUNT }, () => false),
    },
    covered: true,
    windows: Array.from({ length: WINDOWS }, () => ({ young: 0, old: 0, collections: 0 })),
  });
}, 240_000);
