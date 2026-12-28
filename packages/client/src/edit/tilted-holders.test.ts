import { afterAll, expect, it, vi } from "vitest";
import {
  importUsersBricks,
  placeAt,
  startAimedEditor,
  type AimedBackend,
} from "./aimed-editor.test-support.ts";
import { ConnectorSites } from "./connector-sites.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";

const UPRIGHT = "1 0 0 0 1 0 0 0 1";
const LEANING = "0.8 -0.6 0 0.6 0.8 0 0 0 1";
const MY_CLIP_STAND = [
  ...[0, -24, -48, -72, -96, -120, -144, -168].map((y) => `1 4 0 ${y} 0 ${UPRIGHT} 3001.dat`),
  `1 71 0 -176 -30 ${LEANING} 60897.dat`,
];
const MY_FLAGPOLE = [`1 15 0 0 0 ${LEANING} 63965.dat`];
const MY_BRICK = [`1 4 0 0 0 ${UPRIGHT} 3001.dat`];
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

it("lists every connector of my clip stand only once a brick I hold rests on nothing", async () => {
  const { editor, backend } = await startAimedEditor();
  const stand = await importUsersBricks(editor, "my-clip-stand.ldr", MY_CLIP_STAND);
  const brick = await importUsersBricks(editor, "my-brick.ldr", MY_BRICK);
  await placeAt(editor, backend, "ldraw:3811@2", 600, 600);
  await placeAt(editor, backend, stand, 0, 0);
  const listed = vi.spyOn(ConnectorSites.prototype, "model");
  const evaluated = vi.spyOn(ConnectorSites.prototype, "tilted");
  await chosen(editor, brick);
  const holdAt = (x: number, joints: number): Promise<void> =>
    vi.waitFor(
      () => {
        backend.aim(x, 600);
        editor.pointerMove(0, 0);
        expect(editor.snapshot().hover?.placement).toMatchObject({ accepted: true, joints });
      },
      { timeout: 60_000 },
    );
  await holdAt(600, 8);
  await holdAt(640, 8);
  expect(evaluated).toHaveBeenCalled();
  expect(listed).not.toHaveBeenCalled();
  await holdAt(1600, 0);
  expect(listed).toHaveBeenCalled();
}, 240_000);
