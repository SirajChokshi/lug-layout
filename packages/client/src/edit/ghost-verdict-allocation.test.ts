import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import type { ChunkInstances, GhostGlyphs, GhostVerdict, ISceneBackend } from "@brr/render";
import { afterEach, expect, it, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { TRACK_WORLD } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { Editor } from "./editor.ts";
import { USERS_WALL, WALL, startOnTheRealBackend } from "./real-backend-editor.test-support.ts";

const SHORT_WALL = "my-short-wall.ldr";
const USERS_SHORT_WALL = [
  `0 ${SHORT_WALL}, a user's own three-brick wall of official parts`,
  `0 Name: ${SHORT_WALL}`,
  "0 Author: lug-layout test",
  "1 1 -80 0 0 1 0 0 0 1 0 0 0 1 3007.dat",
  "1 2 80 0 0 1 0 0 0 1 0 0 0 1 3007.dat",
  "1 14 0 -24 0 1 0 0 0 1 0 0 0 1 3007.dat",
  "",
].join("\n");
const PAST_THE_STAGE_LDU = 300;
const REBUILD_WINDOW_CALLS = 1_000;
const WINDOW_CALLS = 10_000;
const WARM_WINDOWS = 20;
const WINDOWS = 20;
const REFUSED: GhostVerdict = { tone: "refused", hit: null, blockers: [], precise: true };
const REFUSED_ON_THE_PLACED_WALL: GhostVerdict = {
  tone: "refused",
  hit: { minX: 120, minY: 0, minZ: -20, maxX: 160, maxY: 72, maxZ: 20 },
  blockers: [],
  precise: true,
};
const REFUSED_ON_A_SIXTEENTHS_BAND_OF_THE_PLACED_WALL: GhostVerdict = {
  tone: "refused",
  hit: { minX: 140, minY: 0.5, minZ: 0, maxX: 160, maxY: 9, maxZ: 20 },
  blockers: [],
  precise: true,
};
const WARNS: GhostVerdict = { tone: "warns", hit: null, blockers: [], precise: true };
const FITS: GhostVerdict = { tone: "fits", hit: null, blockers: [], precise: false };

afterEach(() => {
  vi.unstubAllGlobals();
});

async function holdingASecondWallPastTheStage() {
  const { editor, backend, aim } = await startOnTheRealBackend();
  expect(
    await editor.importModelFile({ name: WALL, bytes: new TextEncoder().encode(USERS_WALL) }),
  ).toBe(true);
  await expectWhenNotified(editor, () => expect(editor.snapshot().studChecks).toBe(0));
  const wall = editor.snapshot().modelImport?.item;
  if (!wall) throw new Error(`${WALL} didn't import`);
  await chosen(editor, wall);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await chosen(editor, wall);
  aim.x = PAST_THE_STAGE_LDU;
  editor.pointerMove(0, 0);
  return { editor, backend, wall };
}

function windowsChanging(
  backend: ISceneBackend,
  verdicts: ReadonlyArray<GhostVerdict | null>,
): ReadonlyArray<HeapAllocation> {
  let call = 0;
  return allocationWindows(
    () => {
      backend.setGhostVerdict(verdicts[call % verdicts.length] ?? null);
      call++;
    },
    { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
  );
}

const ALLOCATES_NOTHING: ReadonlyArray<HeapAllocation> = Array.from({ length: WINDOWS }, () => ({
  young: 0,
  old: 0,
  collections: 0,
}));

interface ShownGhost {
  readonly instances: ChunkInstances;
  readonly glyphs: GhostGlyphs | null;
}

function windowsRebuilding(
  backend: ISceneBackend,
  ghosts: ReadonlyArray<ShownGhost>,
): ReadonlyArray<HeapAllocation> {
  let call = 0;
  return allocationWindows(
    () => {
      const ghost = ghosts[call % ghosts.length];
      backend.setGhost(ghost?.instances ?? null, null, ghost?.glyphs ?? null);
      call++;
    },
    { windowCalls: REBUILD_WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
  );
}

async function importedItem(editor: Editor, name: string, ldraw: string): Promise<string> {
  expect(await editor.importModelFile({ name, bytes: new TextEncoder().encode(ldraw) })).toBe(true);
  await expectWhenNotified(editor, () => expect(editor.snapshot().studChecks).toBe(0));
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}

async function heldGhostOf(
  editor: Editor,
  backend: ISceneBackend,
  item: string,
): Promise<ShownGhost> {
  const shown = vi.spyOn(backend, "setGhost");
  await chosen(editor, item);
  editor.pointerMove(0, 0);
  const [instances, , glyphs] = shown.mock.lastCall ?? [];
  shown.mockRestore();
  if (!instances) throw new Error(`holding ${item} showed no ghost`);
  return { instances, glyphs: glyphs ?? null };
}

it("changes the verdict on a held user's wall past the stage, refused to warned and back, with and without a hit box, whole or on a sixteenths band, repeats it and clears it, and changes it with nothing held, allocating nothing in either generation once warm, in every measured window, with inlining off", async () => {
  const { editor, backend, wall } = await holdingASecondWallPastTheStage();
  const held = { placements: editor.snapshot().placements, holding: editor.snapshot().activeItem };
  const alternating = windowsChanging(backend, [REFUSED, WARNS]);
  const withAHitBox = windowsChanging(backend, [REFUSED_ON_THE_PLACED_WALL, WARNS, FITS]);
  const withASixteenthsHitBox = windowsChanging(backend, [
    REFUSED_ON_A_SIXTEENTHS_BAND_OF_THE_PLACED_WALL,
    WARNS,
    FITS,
  ]);
  const repeated = windowsChanging(backend, [REFUSED]);
  const clearedAndBack = windowsChanging(backend, [null, WARNS]);
  await chosen(editor, null);
  const nothingHeld = windowsChanging(backend, [REFUSED, WARNS]);

  expect({
    held,
    alternating,
    withAHitBox,
    withASixteenthsHitBox,
    repeated,
    clearedAndBack,
    nothingHeld,
  }).toEqual({
    held: { placements: 1, holding: wall },
    alternating: ALLOCATES_NOTHING,
    withAHitBox: ALLOCATES_NOTHING,
    withASixteenthsHitBox: ALLOCATES_NOTHING,
    repeated: ALLOCATES_NOTHING,
    clearedAndBack: ALLOCATES_NOTHING,
    nothingHeld: ALLOCATES_NOTHING,
  });
}, 240_000);

it("rebuilds the held ghost from a user's six-brick wall to a user's three-brick wall and back, its footprint outlined in a warning's ink, allocating nothing in either generation once warm, in every measured window, with inlining off", async () => {
  const { editor, backend, aim } = await startOnTheRealBackend();
  const wall = await importedItem(editor, WALL, USERS_WALL);
  const shortWall = await importedItem(editor, SHORT_WALL, USERS_SHORT_WALL);
  aim.x = PAST_THE_STAGE_LDU;
  const held = [
    await heldGhostOf(editor, backend, wall),
    await heldGhostOf(editor, backend, shortWall),
  ];
  backend.setGhostVerdict(WARNS);

  expect({
    parts: held.map(({ instances }) => instances.count),
    rebuilt: windowsRebuilding(backend, held),
  }).toEqual({ parts: [6, 3], rebuilt: ALLOCATES_NOTHING });
}, 240_000);

it("rebuilds the ghost between two of a 9V drag's previews, four pieces and seven, curves and a straight, allocating nothing in either generation once warm, in every measured window, with inlining off", async () => {
  const { backend, container } = await startOnTheRealBackend();
  const drawing = container.get(TRACK_WORLD).drawing();
  if (!drawing) throw new Error("the editor has no track drawing");
  const previewTo = (x: number, z: number): ShownGhost => {
    drawing.beginDrag(-400, -600, -400, -600);
    drawing.moveDrag(x, z);
    const ghost = drawing.ghost();
    drawing.cancelDrag();
    if (!ghost) throw new Error(`a drag to ${x}, ${z} previews nothing`);
    return { instances: ghost.instances, glyphs: ghost.glyphs };
  };
  const previews = [previewTo(800, 0), previewTo(1600, 400)];

  expect({
    pieces: previews.map(({ instances }) => instances.count),
    rebuilt: windowsRebuilding(backend, previews),
  }).toEqual({ pieces: [4, 7], rebuilt: ALLOCATES_NOTHING });
}, 240_000);
