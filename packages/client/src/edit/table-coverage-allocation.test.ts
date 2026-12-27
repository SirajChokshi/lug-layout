import { allocationWindows } from "@brr/config/allocation";
import { afterEach, expect, it, vi } from "vitest";
import {
  importUsersBricks,
  placeAt,
  startAimedEditor,
  type AimedBackend,
} from "./aimed-editor.test-support.ts";
import { Editor } from "./editor.ts";

type Ground = readonly [number, number];

const SPUR_STRAIGHTS = 3;
const STRAIGHT_LENGTH_LDU = 320;
const SPUR_AT: Ground = [0, 0];
const HUT_AT: Ground = [0, 400];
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

it("answers whether a user's own spur of 9V straights and a user's hut stand on the table, without allocating, with inlining off, call after call", async () => {
  const { editor, models, spur, hut } = await spurAndHut();
  const ids = [hut, spur].map((model) => editor["searchIds"].get(model.id) ?? -1);
  const standing = { stands: false, coveredSeen: false };
  const verdict = (index: number): boolean[] => {
    const model = index === 0 ? hut : spur;
    editor["search"].standsOnTable(
      ids[index] ?? -1,
      0,
      editor["tableCoveredUnder"](model),
      standing,
    );
    return [standing.stands, standing.coveredSeen];
  };
  const verdicts = { hut: verdict(0), spur: verdict(1) };
  editor["search"].standsOnTable(ids[1] ?? -1, 0, editor["tableCoveredUnder"](hut), standing);
  const underAnotherModel = { ...standing };
  const turns = [hut, spur];
  let next = 0;
  let covered = 0;

  const windows = allocationWindows(
    () => {
      const index = next;
      next = 1 - next;
      const model = turns[index] ?? hut;
      editor["search"].standsOnTable(
        ids[index] ?? -1,
        0,
        editor["tableCoveredUnder"](model),
        standing,
      );
      if (standing.stands || standing.coveredSeen) covered++;
    },
    { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
  );

  expect({
    placed: models.length,
    carriedBySpur: editor["trackWorld"].carriedRange(spur),
    verdicts,
    underAnotherModel,
    covered: covered > 0,
    windows,
  }).toEqual({
    placed: 2,
    carriedBySpur: [0, SPUR_STRAIGHTS],
    verdicts: {
      hut: [true, false],
      spur: [true, false],
    },
    underAnotherModel: { stands: false, coveredSeen: true },
    covered: true,
    windows: Array.from({ length: WINDOWS }, () => ({ young: 0, old: 0, collections: 0 })),
  });
}, 240_000);
