import { INDEXED_DB, WORLD_REPOSITORY } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import { LAYOUT_PENDING } from "../layout/layout-link.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { Editor } from "./editor.ts";

const TIMEOUT_MS = 120_000;
const disposals: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dispose of disposals.splice(0)) dispose();
  vi.unstubAllGlobals();
});

it(
  "stores an undo and a placement whose drawing breaks off waiting for the layout worker",
  async () => {
    const { editor, backend, container } = await startAimedEditor((bound) => {
      bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
    });
    disposals.push(() => editor.dispose());
    if (!(editor instanceof Editor)) throw new Error("the editor is bound to another class");
    const repository = container.get(WORLD_REPOSITORY);
    const storedXs = async (): Promise<ReadonlyArray<number>> => {
      const stored = await repository.read(editor.snapshot().world?.id ?? "");
      if (!stored.ok) throw new Error("the world couldn't be read");
      return stored.value.shards.flatMap(({ placements }) => placements.map(({ x }) => x));
    };
    const drawingBreaksOffOnce = (): void => {
      vi.spyOn(editor["placed"], "apply").mockImplementationOnce(() => {
        throw LAYOUT_PENDING;
      });
    };
    const brick = await importUsersBricks(editor, "my-bricks.ldr", [
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 14 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    ]);
    await placeAt(editor, backend, brick, 0, 0);
    await vi.waitFor(async () => expect(await storedXs()).toEqual([0]));

    drawingBreaksOffOnce();
    editor.undo(0);
    await vi.waitFor(async () => expect(await storedXs()).toEqual([]));

    drawingBreaksOffOnce();
    await placeAt(editor, backend, brick, 320, 0);
    await vi.waitFor(async () => expect(await storedXs()).toEqual([320]));
    expect(editor.snapshot().unsavedEdits).toBe(false);
  },
  TIMEOUT_MS,
);
