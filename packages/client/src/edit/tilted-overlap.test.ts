import { afterAll, expect, it, vi } from "vitest";
import {
  importUsersBricks,
  placeAt,
  startAimedEditor,
  type AimedBackend,
} from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";

const UPRIGHT = "1 0 0 0 1 0 0 0 1";
const LEANING = "0.8 -0.6 0 0.6 0.8 0 0 0 1";
const MY_BRICK = `1 4 0 0 0 ${UPRIGHT} 3001.dat`;
const MY_BRICK_BEHIND = `1 4 0 0 40 ${UPRIGHT} 3001.dat`;
const LEANING_CLIP = `1 71 0 -40 -30 ${LEANING} 60897.dat`;
const FLAGPOLE_IN_THE_CLIP = `1 15 -14.4 -20.8 -50 ${LEANING} 63965.dat`;
const ON_THE_CLIP = [0, 50] as const;
const FAR_AWAY = [800, 0] as const;

async function movedFromFarAway(
  editor: IEditor,
  backend: AimedBackend,
  item: string,
  to: readonly [number, number],
): Promise<{ readonly at: ReadonlyArray<number>; readonly refusal: string | null }> {
  await placeAt(editor, backend, item, ...FAR_AWAY);
  editor.chooseItem(null);
  editor.click(0, 0, 0);
  editor.moveSelectionBy(to[0] - FAR_AWAY[0], to[1] - FAR_AWAY[1], 0);
  const { x, z } = editor.dump().placements;
  const refusal = editor.snapshot().selectionRefusal;
  editor.deleteSelection(0);
  return { at: [x.at(-1) ?? 0, z.at(-1) ?? 0], refusal };
}

afterAll(() => {
  vi.unstubAllGlobals();
});

it("keeps my flag wall off the wall whose clip its leaning pole fits when their bricks would be the same brick, and lets it stand right behind", async () => {
  const { editor, backend } = await startAimedEditor();
  const clipWall = await importUsersBricks(editor, "my-clip-wall.ldr", [MY_BRICK, LEANING_CLIP]);
  const flagWall = await importUsersBricks(editor, "my-flag-wall.ldr", [
    MY_BRICK,
    FLAGPOLE_IN_THE_CLIP,
  ]);
  const backWall = await importUsersBricks(editor, "my-back-wall.ldr", [
    MY_BRICK_BEHIND,
    FLAGPOLE_IN_THE_CLIP,
  ]);
  const flagpole = await importUsersBricks(editor, "my-flagpole.ldr", [
    `1 15 0 0 0 ${LEANING} 63965.dat`,
  ]);
  await placeAt(editor, backend, clipWall, 0, 0);
  await chosen(editor, flagpole);
  backend.aim(...ON_THE_CLIP);
  await vi.waitFor(
    () => {
      editor.pointerMove(0, 0);
      expect(editor.snapshot().hover?.placement?.joints).toBe(1);
    },
    { timeout: 60_000 },
  );

  expect({
    inTheSameSpace: await movedFromFarAway(editor, backend, flagWall, [0, 0]),
    rightBehind: await movedFromFarAway(editor, backend, backWall, [0, -40]),
  }).toEqual({
    inTheSameSpace: {
      at: FAR_AWAY,
      refusal: "Can't move it there. my-flag-wall: overlaps my-clip-wall",
    },
    rightBehind: { at: [0, -40], refusal: null },
  });
}, 240_000);
