import { INDEXED_DB, WORLD_REPOSITORY } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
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
  "keeps drawing and saving the open world when another world's opening breaks off half way through replacing it",
  async () => {
    const { editor, backend, container } = await startAimedEditor((bound) => {
      bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
    });
    disposals.push(() => editor.dispose());
    if (!(editor instanceof Editor)) throw new Error("the editor is bound to another class");
    const repository = container.get(WORLD_REPOSITORY);
    const saved = (): Promise<void> =>
      vi.waitFor(() => expect(editor.snapshot().unsavedEdits).toBe(false));
    const storedXs = async (id: string): Promise<ReadonlyArray<number>> => {
      const stored = await repository.read(id);
      if (!stored.ok) throw new Error("the world couldn't be read");
      return stored.value.shards.flatMap(({ placements }) => placements.map(({ x }) => x));
    };
    const openId = (): string => editor.snapshot().world?.id ?? "";
    const brick = await importUsersBricks(editor, "my-bricks.ldr", [
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 14 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    ]);
    const depot = openId();
    await placeAt(editor, backend, brick, 0, 0);
    await saved();
    await editor.newWorld("Yard");
    const yard = openId();
    await placeAt(editor, backend, brick, 320, 0);
    await saved();

    vi.spyOn(
      editor as unknown as { keepModelTablesOfWorld(): void },
      "keepModelTablesOfWorld",
    ).mockImplementationOnce(() => {
      throw new Error("the layout worker hasn't answered yet");
    });
    const opened = await editor.openWorld(depot);
    const { fileError, placements } = editor.snapshot();
    await placeAt(editor, backend, brick, 640, 0);
    await saved();

    expect({ opened, open: openId(), fileError, placements }).toEqual({
      opened: false,
      open: yard,
      fileError: "open failed: the layout worker hasn't answered yet",
      placements: 1,
    });
    expect(await storedXs(yard)).toEqual([320, 640]);
    expect(await storedXs(depot)).toEqual([0]);
  },
  TIMEOUT_MS,
);
