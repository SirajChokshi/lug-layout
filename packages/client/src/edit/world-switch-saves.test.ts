import { INDEXED_DB, WORLD_REPOSITORY } from "@brr/storage";
import type { Container } from "inversify";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { LAYOUT_DRIVE, LAYOUT_WORKER } from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import type { IEditor } from "./editor.ts";

const TIMEOUT_MS = 120_000;
const disposals: Array<() => void> = [];

afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  vi.unstubAllGlobals();
});

async function editorAnsweredByMessage(factory: IDBFactory) {
  const worker = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
  const started = await startAimedEditor((bound: Container) => {
    bound.rebind(INDEXED_DB).toConstantValue(factory);
    bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
    bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
  });
  const { editor, container } = started;
  disposals.push(() => editor.dispose());
  editor.setPlacementMode("precise");
  const repository = container.get(WORLD_REPOSITORY);
  const stored = async (id: string) => {
    const read = await repository.read(id);
    if (!read.ok) throw new Error("the world couldn't be read");
    const { shards } = read.value;
    return shards.flatMap(({ placements }) =>
      placements.map(({ ref, x, z }) => `${ref} ${x},${z}`),
    );
  };
  return { ...started, stored };
}

const worldId = (editor: IEditor): string => editor.snapshot().world?.id ?? "";

async function settled(editor: IEditor): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await vi.waitFor(
    () => {
      expect(editor.layoutWaiting()).toBe(false);
      expect(editor.snapshot().unsavedEdits).toBe(false);
      expect(editor.snapshot().world?.save).toBe("saved");
    },
    { timeout: 30_000 },
  );
}

const SIGN = ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat", "1 2 80 0 0 1 0 0 0 1 0 0 0 1 3020.dat"];
const deletionRestored = (editor: IEditor): Promise<void> =>
  vi.waitFor(() => expect(editor.snapshot().history.undo).toBe("remove"), { timeout: 30_000 });

const LAMP = ["1 14 0 0 0 1 0 0 0 1 0 0 0 1 3005.dat", "1 14 0 -24 0 1 0 0 0 1 0 0 0 1 3005.dat"];
const BENCH = ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat", "1 14 0 -8 0 1 0 0 0 1 0 0 0 1 3001.dat"];

it(
  "stores a model placed for the first time after its world was left for a new one",
  async () => {
    const { editor, backend, stored } = await editorAnsweredByMessage(new IDBFactory());
    const sign = await importUsersBricks(editor, "my-sign.ldr", SIGN);
    expect(await editor.newWorld("Second")).toBe(true);

    await placeAt(editor, backend, sign, 0, 0);
    await settled(editor);

    expect(editor.snapshot().placements).toBe(1);
    expect(await stored(worldId(editor))).toEqual([`${sign} 0,0`]);
  },
  TIMEOUT_MS,
);

it(
  "opens a world holding a model that was picked up and left in another world, and keeps the world it leaves",
  async () => {
    const factory = new IDBFactory();
    const before = await editorAnsweredByMessage(factory);
    const shown = worldId(before.editor);
    expect(await before.editor.newWorld("Holds the sign")).toBe(true);
    const signs = worldId(before.editor);
    const sign = await importUsersBricks(before.editor, "my-sign.ldr", SIGN);
    await placeAt(before.editor, before.backend, sign, 0, 0);
    await settled(before.editor);
    expect(await before.editor.openWorld(shown)).toBe(true);
    const lamp = await importUsersBricks(before.editor, "my-lamp.ldr", LAMP);
    await placeAt(before.editor, before.backend, lamp, 0, 0);
    await settled(before.editor);

    const { editor, backend, stored } = await editorAnsweredByMessage(factory);
    expect(worldId(editor)).toBe(shown);
    await importUsersBricks(editor, "my-sign.ldr", SIGN);
    expect(await editor.newWorld("Benches")).toBe(true);
    const benches = worldId(editor);
    const bench = await importUsersBricks(editor, "my-bench.ldr", BENCH);
    await placeAt(editor, backend, bench, 640, 640);
    await settled(editor);

    const opened = await editor.openWorld(signs);
    const said = editor.snapshot().fileError;
    await placeAt(editor, backend, bench, 0, 640);
    await settled(editor);

    expect({ opened, said, open: worldId(editor) }).toEqual({
      opened: true,
      said: null,
      open: signs,
    });
    expect(await stored(benches)).toEqual([`${bench} 640,640`]);
    expect(await stored(signs)).toEqual([`${sign} 0,0`, `${bench} 0,640`]);
  },
  TIMEOUT_MS,
);

it(
  "stores a deleted model that undo brings back after another world was open in between",
  async () => {
    const factory = new IDBFactory();
    const before = await editorAnsweredByMessage(factory);
    const sign = await importUsersBricks(before.editor, "my-sign.ldr", SIGN);
    await placeAt(before.editor, before.backend, sign, 0, 0);
    await settled(before.editor);
    before.editor.chooseItem(null);
    before.backend.aim(0, 0);
    before.editor.click(0, 0, 0);
    await vi.waitFor(() => expect(before.editor.snapshot().selection).not.toBeNull());
    before.editor.deleteSelection(0);
    await settled(before.editor);

    const { editor, stored } = await editorAnsweredByMessage(factory);
    const id = worldId(editor);
    await deletionRestored(editor);
    expect(await editor.newWorld("Second")).toBe(true);
    expect(await editor.openWorld(id)).toBe(true);
    await deletionRestored(editor);
    expect(await stored(id)).toEqual([]);
    editor.undo(0);
    await settled(editor);

    expect(editor.snapshot().placements).toBe(1);
    expect(await stored(id)).toEqual([`${sign} 0,0`]);
  },
  TIMEOUT_MS,
);
