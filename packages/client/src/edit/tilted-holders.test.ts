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
const MY_CLIP_STAND = [
  ...[0, -24, -48, -72, -96, -120, -144, -168].map((y) => `1 4 0 ${y} 0 ${UPRIGHT} 3001.dat`),
  `1 71 0 -176 -30 ${LEANING} 60897.dat`,
];
const MY_FLAGPOLE = [`1 15 0 0 0 ${LEANING} 63965.dat`];
const ON_THE_STAND = [-20, -10] as const;
const ON_THE_CLIP = [0, 50] as const;
const ON_THE_FLAGPOLE = [-50, 50] as const;

function deleteAt(
  editor: IEditor,
  backend: AimedBackend,
  [x, z]: readonly [number, number],
): { readonly deleted: string | null; readonly refusal: string | null; readonly left: number } {
  editor.chooseItem(null);
  backend.aim(x, z);
  editor.click(0, 0, 0);
  const picked = editor.snapshot().selection?.primary ?? null;
  editor.deleteSelection(0);
  return {
    deleted: picked?.label ?? null,
    refusal: editor.snapshot().selectionRefusal,
    left: editor.dump().placements.x.length,
  };
}

afterAll(() => {
  vi.unstubAllGlobals();
});

it("keeps my clip stand while my flagpole leans in its tilted clip with nothing else under it, and deletes it once the flagpole is gone", async () => {
  const { editor, backend } = await startAimedEditor();
  const stand = await importUsersBricks(editor, "my-clip-stand.ldr", MY_CLIP_STAND);
  const flagpole = await importUsersBricks(editor, "my-flagpole.ldr", MY_FLAGPOLE);
  await placeAt(editor, backend, stand, 0, 0);
  await chosen(editor, flagpole);
  backend.aim(...ON_THE_CLIP);
  await vi.waitFor(
    () => {
      editor.pointerMove(0, 0);
      expect(editor.snapshot().hover?.placement).toMatchObject({ accepted: true, joints: 1 });
    },
    { timeout: 60_000 },
  );
  editor.click(0, 0, 0);

  expect(deleteAt(editor, backend, ON_THE_STAND)).toEqual({
    deleted: "my-clip-stand.ldr",
    refusal: expect.stringContaining(
      "my-flagpole.ldr connects only through it, so deleting it would leave my-flagpole.ldr unconnected. Delete my-flagpole.ldr first, or select it too.",
    ),
    left: 2,
  });
  expect(deleteAt(editor, backend, ON_THE_FLAGPOLE)).toEqual({
    deleted: "my-flagpole.ldr",
    refusal: null,
    left: 1,
  });
  expect(deleteAt(editor, backend, ON_THE_STAND)).toEqual({
    deleted: "my-clip-stand.ldr",
    refusal: null,
    left: 0,
  });
}, 240_000);
