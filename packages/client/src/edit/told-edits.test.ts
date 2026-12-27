import { STUD_LDU } from "@brr/math";
import { INDEXED_DB, WORLD_REPOSITORY } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import { LAYOUT_PENDING } from "../layout/layout-link.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { LAYER_SERVICE, LAYOUT_LINK } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { trackToolId } from "./track-edit-session.ts";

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
      const placed = editor["placed"] as unknown as {
        rebuild(keys: Iterable<number>): unknown;
      };
      vi.spyOn(placed, "rebuild").mockImplementationOnce(() => {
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

async function customWorld() {
  const started = await startAimedEditor((bound) => {
    bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  });
  const { editor: opened, backend, container } = started;
  disposals.push(() => opened.dispose());
  if (!(opened instanceof Editor)) throw new Error("the editor is bound to another class");
  const editor = opened;
  const model = await importUsersBricks(editor, "my-signal-tower.ldr", [
    "1 1 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
    "1 2 0 -24 0 1 0 0 0 1 0 0 0 1 3003.dat",
    "1 4 0 -48 0 1 0 0 0 1 0 0 0 1 3003.dat",
  ]);
  await placeAt(editor, backend, model, -320, 320);
  await chosen(editor, null);
  const repository = container.get(WORLD_REPOSITORY);
  const id = editor.snapshot().world?.id ?? "";
  const layers = container.get(LAYER_SERVICE);
  const stored = async () => {
    const read = await repository.read(id);
    if (!read.ok) throw new Error("the world couldn't be read");
    return {
      trackCount: read.value.manifest.track,
      layers: read.value.manifest.layers.map(({ name, locked }) => ({ name, locked })),
    };
  };
  const layTrack = async (): Promise<void> => {
    await chosen(editor, trackToolId("ldraw:74746"));
    editor.setTrackBuildPiers(false);
    backend.aim(-48 * STUD_LDU, 0);
    editor.pointerMove(0, 0);
    expect(editor.dragStart(0, 0)).toBe(true);
    backend.aim(48 * STUD_LDU, 0);
    editor.dragMove(0, 0);
    editor.dragEnd(0, 0, 0);
    editor.dropTrackEnd();
    await chosen(editor, null);
  };
  return { editor, backend, container, repository, id, layers, stored, layTrack };
}

function interruptDrawing(editor: Editor): () => void {
  const placed = editor["placed"] as unknown as {
    rebuild(keys: Iterable<number>): unknown;
  };
  let interrupted = false;
  const spy = vi.spyOn(placed, "rebuild").mockImplementationOnce(() => {
    interrupted = true;
    throw LAYOUT_PENDING;
  });
  return () => {
    spy.mockRestore();
    expect(interrupted).toBe(true);
  };
}

function performInterrupted(editor: Editor, action: () => unknown): void {
  const finished = interruptDrawing(editor);
  try {
    action();
  } catch (error) {
    if (error !== LAYOUT_PENDING) throw error;
  } finally {
    finished();
  }
}

it(
  "stores track and layer edits and their undo and redo when drawing breaks off",
  async () => {
    const { editor, container, id, layers, stored, layTrack } = await customWorld();
    expect(await editor.saveWorld()).toBe(true);
    const initial = await stored();
    expect(initial.trackCount).toBe(0);

    const finished = interruptDrawing(editor);
    await layTrack();
    finished();
    const track = editor.contents().track;
    expect(track.length).toBeGreaterThan(0);
    await vi.waitFor(async () => expect((await stored()).trackCount).toBe(track.length));

    performInterrupted(editor, () => editor.undo(0));
    expect(editor.contents().track).toEqual([]);
    await vi.waitFor(async () => expect((await stored()).trackCount).toBe(0));

    performInterrupted(editor, () => editor.redo(0));
    expect(editor.contents().track).toEqual(track);
    await vi.waitFor(async () => expect((await stored()).trackCount).toBe(track.length));

    performInterrupted(editor, () => {
      const created = layers.create("My signal scenery", "parts");
      expect(created.ok).toBe(true);
    });
    const withLayer = layers.table().layers.map(({ name, locked }) => ({ name, locked }));
    expect(withLayer.map(({ name }) => name)).toContain("My signal scenery");
    await vi.waitFor(async () => expect((await stored()).layers).toEqual(withLayer));

    const layer = layers.table().layers.find(({ name }) => name === "My signal scenery");
    if (!layer) throw new Error("the layer wasn't created");
    performInterrupted(editor, () => layers.setLocked(layer.id, true));
    const locked = withLayer.map((entry) =>
      entry.name === "My signal scenery" ? { ...entry, locked: true } : entry,
    );
    await vi.waitFor(async () => expect((await stored()).layers).toEqual(locked));

    performInterrupted(editor, () => editor.undo(0));
    expect(layers.table().layer(layer.id)?.locked).toBe(false);
    await vi.waitFor(async () => expect((await stored()).layers).toEqual(withLayer));

    performInterrupted(editor, () => editor.redo(0));
    expect(layers.table().layer(layer.id)?.locked).toBe(true);
    await vi.waitFor(async () => expect((await stored()).layers).toEqual(locked));

    expect(await editor.saveWorld()).toBe(true);
    expect(await editor.newWorld("Another custom world")).toBe(true);
    expect(await editor.openWorld(id)).toBe(true);
    expect(editor.contents().track).toEqual(track);
    expect(
      container
        .get(LAYER_SERVICE)
        .table()
        .layers.map(({ name, locked: isLocked }) => ({ name, locked: isLocked })),
    ).toEqual(locked);
    expect(editor.snapshot().unsavedEdits).toBe(false);
  },
  TIMEOUT_MS,
);

async function interruptedKitSave(ending: "world" | "engine") {
  const { editor, backend, container, repository, id } = await customWorld();
  expect(await editor.saveWorld()).toBe(true);
  expect(await editor.newWorld("Second custom world")).toBe(true);
  const otherId = editor.snapshot().world?.id ?? "";
  const other = await importUsersBricks(editor, "my-other-building.ldr", [
    "1 14 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 15 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
  ]);
  await placeAt(editor, backend, other, 640, 640);
  await chosen(editor, null);
  expect(await editor.saveWorld()).toBe(true);
  expect(await editor.openWorld(id)).toBe(true);
  editor.selectAll();

  const read = editor.selectionContents.bind(editor);
  const spy = vi.spyOn(editor, "selectionContents").mockImplementation(() => {
    throw LAYOUT_PENDING;
  });
  const saving = editor.saveKit("Interrupted custom kit", "personal");
  await new Promise<void>((resolve) => setImmediate(resolve));
  if (ending === "world") {
    const opening = new Promise<boolean>((resolve) => {
      editor.inOrder(() => resolve(editor.openWorld(otherId)), true);
    });
    if (!(await settled(opening))) throw new Error("the second world didn't open");
  } else {
    container.get(LAYOUT_LINK)["workerFailed"]("the layout engine stopped");
  }
  expect(await settled(saving)).toBeNull();
  expect(await repository.kits()).toEqual([]);
  spy.mockImplementation(read);
  return { editor, repository, id, otherId };
}

it(
  "cancels a pending kit save when switching worlds and saves only the next world's model",
  async () => {
    const { editor, repository, id, otherId } = await interruptedKitSave("world");
    expect(editor.snapshot().world?.id).toBe(otherId);
    editor.selectAll();
    const saved = await settled(editor.saveKit("Second world's kit", "personal"));
    if (!saved) throw new Error("the second world's kit wasn't saved");
    const archive = await repository.readArchive(saved.bytes);
    if (!archive.ok) throw new Error("the saved kit couldn't be read");
    expect(archive.value.shards.flatMap(({ placements }) => placements)).toHaveLength(1);
    expect(archive.value.imports.map(({ name }) => name)).toEqual(["my-other-building.ldr"]);
    expect(await settled(editor.openWorld(id))).toBe(true);
  },
  TIMEOUT_MS,
);

it(
  "cancels a pending kit save when the layout engine stops and leaves later file actions available",
  async () => {
    const { editor, repository, otherId } = await interruptedKitSave("engine");
    const session = editor["session"];
    expect(await settled(session.renameWorld(otherId, "Renamed second world"))).toBe(true);
    expect(session.view().worlds.map(({ name }) => name)).toContain("Renamed second world");
    expect(editor.snapshot().world?.save).toBe("saved");
    expect(await repository.kits()).toEqual([]);
  },
  TIMEOUT_MS,
);

async function settled<T>(promise: Promise<T>): Promise<T> {
  let done = false;
  void promise.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  await vi.waitFor(() => expect(done).toBe(true), { timeout: 10_000 });
  return promise;
}
