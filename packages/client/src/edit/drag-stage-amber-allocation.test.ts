import { allocationWindows } from "@brr/config/allocation";
import { GHOST_PART_REFUSED, type ChunkInstances, type GhostGlyphs } from "@brr/render";
import { afterEach, expect, it, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { studMarks } from "../scene/stud-stream.ts";
import { PLACEABLE_CATALOG } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { USERS_WALL, WALL, startOnTheRealBackend } from "./real-backend-editor.test-support.ts";
import { trackToolId } from "./track-edit-session.ts";

const TRACK_TOOL = trackToolId("ldraw:74746");
const DRAG_FROM_X = -900;
const SHORT_OF_THE_WALL_X = -500;
const INTO_THE_WALL_X = 300;
const WINDOW_CALLS = 1_000;
const WARM_WINDOWS = 8;
const WINDOWS = 5;

interface ShownPreview {
  readonly model: ChunkInstances;
  readonly partMarks: Uint8Array;
  readonly studMarks: ReadonlyArray<number>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

async function draggingTrackAtAUsersWall() {
  const { editor, backend, aim, container } = await startOnTheRealBackend();
  const previews: ShownPreview[] = [];
  const setGhost = backend.setGhost.bind(backend);
  backend.setGhost = (
    model: ChunkInstances | null,
    planSprite?: number | null,
    glyphs?: GhostGlyphs | null,
  ) => {
    if (model && glyphs?.parts && glyphs.studs) {
      previews.push({
        model,
        partMarks: glyphs.parts,
        studMarks: [...glyphs.studs.subarray(0, model.studs.count)],
      });
    }
    setGhost(model, planSprite, glyphs);
  };
  expect(
    await editor.importModelFile({ name: WALL, bytes: new TextEncoder().encode(USERS_WALL) }),
  ).toBe(true);
  await expectWhenNotified(editor, () => expect(editor.snapshot().studChecks).toBe(0));
  const wall = editor.snapshot().modelImport?.item;
  if (!wall) throw new Error(`${WALL} didn't import`);
  await chosen(editor, wall);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await chosen(editor, TRACK_TOOL);
  const dragTo = (x: number): ShownPreview => {
    const before = previews.length;
    aim.x = DRAG_FROM_X;
    editor.pointerMove(0, 0);
    editor.dragStart(0, 0);
    aim.x = x;
    editor.dragMove(0, 0);
    const shown = previews.at(-1);
    editor.cancelGesture();
    if (!shown || previews.length === before)
      throw new Error(`the drag to x ${x} showed no preview`);
    return shown;
  };
  const parts = container.get(PLACEABLE_CATALOG).parts();
  return { editor, parts, dragTo };
}

it("marks every stud of a track drag's preview with its own piece's mark, for a drag ending in a piece refused at a user's own wall and one stopping short of it, into the buffer it reuses, allocating nothing in either generation once warm, in every measured window, with inlining off", async () => {
  const { editor, parts, dragTo } = await draggingTrackAtAUsersWall();
  const intoTheWall = dragTo(INTO_THE_WALL_X);
  const shortOfTheWall = dragTo(SHORT_OF_THE_WALL_X);
  let marks: Uint8Array = new Uint8Array(0);
  const marked = (preview: ShownPreview): ReadonlyArray<number> => {
    marks = studMarks(preview.model, parts, preview.partMarks, marks);
    return [...marks.subarray(0, preview.model.studs.count)];
  };
  const markedIntoTheWall = marked(intoTheWall);
  const markedShortOfTheWall = marked(shortOfTheWall);
  let intoTheWallNext = true;
  const windows = allocationWindows(
    () => {
      const preview = intoTheWallNext ? intoTheWall : shortOfTheWall;
      marks = studMarks(preview.model, parts, preview.partMarks, marks);
      intoTheWallNext = !intoTheWallNext;
    },
    { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
  );

  expect({
    placements: editor.snapshot().placements,
    differentRoutes: intoTheWall.model.count !== shortOfTheWall.model.count,
    refusedAtTheWall: intoTheWall.partMarks.includes(GHOST_PART_REFUSED),
    refusedStuds: markedIntoTheWall.includes(GHOST_PART_REFUSED),
    sameAsTheEditorSent: [
      markedIntoTheWall.join() === intoTheWall.studMarks.join(),
      markedShortOfTheWall.join() === shortOfTheWall.studMarks.join(),
    ],
    windows,
  }).toEqual({
    placements: 1,
    differentRoutes: true,
    refusedAtTheWall: true,
    refusedStuds: true,
    sameAsTheEditorSent: [true, true],
    windows: Array.from({ length: WINDOWS }, () => ({ young: 0, old: 0, collections: 0 })),
  });
}, 240_000);
