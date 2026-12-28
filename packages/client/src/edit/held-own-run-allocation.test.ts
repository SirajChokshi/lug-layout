import { measureSteady } from "@brr/config/allocation";
import { STUD_LDU } from "@brr/math";
import { afterEach, expect, it, vi } from "vitest";
import { startEditor } from "../connect/allocation-editor.test-support.ts";
import { PLACEABLE_CATALOG } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { trackToolId } from "./track-edit-session.ts";
import { moduleFile } from "./user-module-files.test-support.ts";

const TRACK_ITEM = trackToolId("ldraw:74746");
const SIDING = "my-nudged-siding.ldr";
const SIDING_Z_LDU = -5;
const RUN_END_LDU = 960;
const SECOND_SIDING_LDU = 1280;
const FAR_LDU = 200 * STUD_LDU;
const WINDOW_CHECKS = 1_000;
const WARM_WINDOWS = 4;
const MAX_WINDOWS = 400;
const CASE_BUDGET_MS = 100_000;
const NOTHING_PER_CHECK = { young: 0, old: 0 };
const NO_SKIP = { moving: new Set<number>(), owners: new Set<number>() };

afterEach(() => {
  vi.unstubAllGlobals();
});

it("checks a second copy of a user's siding, whose track sits a quarter stud off the grid, against the track drawn from the first, clear where it joins that track and blocked one stud over it, allocating nothing per check, with inlining off", async () => {
  const { editor, backend, container } = await startEditor();
  const bytes = moduleFile(SIDING, [
    "1 2 0 0 420 1 0 0 0 1 0 0 0 1 3811.dat",
    "1 72 -160 0 5 1 0 0 0 1 0 0 0 1 74746.dat",
    "1 72 160 0 5 1 0 0 0 1 0 0 0 1 74746.dat",
  ]);
  expect(await editor.importModelFile({ name: SIDING, bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item ?? null;
  const placeable = container
    .get(PLACEABLE_CATALOG)
    .placeables()
    .find((candidate) => candidate?.id === item);
  if (!placeable) throw new Error(`${SIDING} didn't import`);
  await chosen(editor, item);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  editor.chooseItem(TRACK_ITEM);
  backend.aim(100, SIDING_Z_LDU);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  backend.aim(RUN_END_LDU, SIDING_Z_LDU);
  editor.dragMove(0, 0);
  editor.dragEnd(0, 0, 0);
  await chosen(editor, item);
  backend.aim(SECOND_SIDING_LDU, 0);
  editor.pointerMove(0, 0);
  await vi.waitFor(
    () => {
      const { detailedPartMeshes } = editor.snapshot().meshes;
      expect(detailedPartMeshes.loaded).toBe(detailedPartMeshes.wanted);
    },
    { timeout: 60_000 },
  );

  let x = SECOND_SIDING_LDU;
  const check = (): boolean => editor["modelTrackBlock"](placeable, x, 0, 0, 0, NO_SKIP) === null;
  const checkedAt = (xLdu: number) => {
    x = xLdu;
    return {
      clear: check(),
      perCheck: measureSteady(check, {
        windowCalls: WINDOW_CHECKS,
        warmWindows: WARM_WINDOWS,
        maxWindows: MAX_WINDOWS,
        budgetMs: CASE_BUDGET_MS,
      }),
    };
  };

  expect({
    offGrid: editor.dump().laidTrack.map(({ runFrame }) => runFrame),
    joining: checkedAt(SECOND_SIDING_LDU),
    over: checkedAt(SECOND_SIDING_LDU - STUD_LDU),
    away: checkedAt(FAR_LDU),
  }).toEqual({
    offGrid: [
      { xLdu: -320, zLdu: SIDING_Z_LDU },
      { xLdu: -320, zLdu: SIDING_Z_LDU },
    ],
    joining: { clear: true, perCheck: NOTHING_PER_CHECK },
    over: { clear: false, perCheck: NOTHING_PER_CHECK },
    away: { clear: true, perCheck: NOTHING_PER_CHECK },
  });
}, 240_000);
