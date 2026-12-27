import { afterEach, expect, it, vi } from "vitest";
import { trackToolId } from "../edit/track-edit-session.ts";
import { LAYOUT_LINK } from "../tokens.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

const STUD_LDU = 20;
const WALL = [
  "0 A user's own wall",
  "0 Name: my-wall.ldr",
  "0 Author: lug-layout test",
  "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 80 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "",
].join("\n");

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("moves track beside a user's own wall without asking the layout worker about pieces far from it, and still refuses a piece that runs into it", async () => {
  const wires: Wire[] = [];
  const { editor, backend, container } = await editorOn(wires);
  editor.chooseItem(trackToolId("ldraw:74746"));
  backend.aim(-1600, 0);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  for (let step = 1; step <= 16; step++) {
    backend.aim(-1600 + step * 200, 0);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
  await settle(wires);
  const importing = editor.importModelFile({
    name: "my-wall.ldr",
    bytes: new TextEncoder().encode(WALL),
  });
  const imported = { done: false };
  void importing.then(() => {
    imported.done = true;
  });
  while (!imported.done) await settle(wires);
  expect(await importing).toBe(true);
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error("the wall didn't import");
  editor.chooseItem(item);
  await settle(wires);
  while (editor.snapshot().pendingItem !== null) await settle(wires);
  backend.aim(0, 10 * STUD_LDU);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor.click(0, 0, 0);
  await settle(wires);
  editor.chooseItem(null);
  await settle(wires);
  editor.selectAll();
  await settle(wires);
  const selection = editor["selection"];
  editor["select"](selection.members.filter((member) => member.kind === "track"));
  await settle(wires);

  const link = container.get(LAYOUT_LINK);
  const check = editor["pieceRefusal"].bind(editor);
  const asked: number[] = [];
  const refusals: Array<string | null> = [];
  vi.spyOn(editor as unknown as { pieceRefusal: typeof check }, "pieceRefusal").mockImplementation(
    (edit, poses) => {
      const { owed } = link;
      try {
        const refusal = check(edit, poses);
        refusals.push(refusal?.reason ?? null);
        return refusal;
      } finally {
        if (link.owed > owed) asked.push(link.owed - owed);
      }
    },
  );
  const move = async (studs: number) => {
    asked.length = 0;
    refusals.length = 0;
    const before = JSON.stringify(editor.dump().laidTrack);
    editor.moveSelectionBy(0, studs * STUD_LDU, 0);
    await settle(wires);
    return {
      asked: asked.reduce((sum, count) => sum + count, 0),
      refusal: refusals.at(-1) ?? null,
      moved: JSON.stringify(editor.dump().laidTrack) !== before,
    };
  };
  const pieces = editor.dump().laidTrack.length;
  const free = await move(1);
  const blocked = await move(8);

  expect({
    pieces,
    models: editor.dump().placements.x.length,
    free,
    blocked: { ...blocked, asked: blocked.asked < pieces ? "only nearby pieces" : blocked.asked },
  }).toEqual({
    pieces: 10,
    models: 1,
    free: { asked: 0, refusal: null, moved: true },
    blocked: {
      asked: "only nearby pieces",
      refusal: "Train Track 9V Straight #5: runs into my-wall",
      moved: false,
    },
  });
}, 120_000);
