import { INDEXED_DB, WORLD_REPOSITORY } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { LAYER_SERVICE, TRACK_PIERS } from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { trackToolId } from "./track-edit-session.ts";

const TIMEOUT_MS = 120_000;
const RESTORE_TIMEOUT_MS = 30_000;
const RAISED_PLATES = 9;
const disposals: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dispose of disposals.splice(0)) dispose();
  vi.unstubAllGlobals();
});

async function heldPiers() {
  const {
    container,
    editor: opened,
    backend,
  } = await startAimedEditor((bound) => {
    bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  });
  disposals.push(() => opened.dispose());
  if (!(opened instanceof Editor)) throw new Error("the editor is bound to another class");
  const editor = opened;
  const piers = container.get(TRACK_PIERS);
  const choose = piers.chosen.bind(piers);
  const build = piers.piersFor.bind(piers);
  const gate = Promise.withResolvers<void>();
  let held = true;
  vi.spyOn(piers, "chosen").mockImplementation((request) => (held ? null : choose(request)));
  vi.spyOn(piers, "piersFor").mockImplementation(async (request) => {
    await gate.promise;
    return build(request);
  });
  const placingPiers = (): boolean => editor.snapshot().track?.placingPiers ?? false;
  const drawRaised = async (): Promise<void> => {
    await chosen(editor, trackToolId("ldraw:74746"));
    editor.raiseTrack(RAISED_PLATES);
    backend.aim(-640, 0);
    editor.pointerMove(0, 0);
    expect(editor.dragStart(0, 0)).toBe(true);
    backend.aim(0, 0);
    editor.dragMove(0, 0);
    editor.dragEnd(0, 0, 0);
    expect(placingPiers()).toBe(true);
  };
  const release = async (): Promise<void> => {
    held = false;
    gate.resolve();
    await expectWhenNotified(editor, () => expect(placingPiers()).toBe(false));
  };
  return {
    editor,
    backend,
    layers: container.get(LAYER_SERVICE),
    repository: container.get(WORLD_REPOSITORY),
    drawRaised,
    release,
  };
}

it(
  "drops a raised stroke still waiting for its piers when an Undo and a new edit change the world first",
  async () => {
    const { editor, layers, drawRaised, release } = await heldPiers();
    layers.create("Scenery", "parts");
    await drawRaised();
    editor.undo(0);
    layers.create("Trees", "parts");
    await release();
    const { undo, undoDepth } = editor.snapshot().history;

    expect({
      laid: editor.dump().laidTrack.length,
      commit: editor.snapshot().track?.lastCommit,
      undo,
      undoDepth,
    }).toEqual({ laid: 0, commit: "refused-changed", undo: "layer", undoDepth: 1 });
  },
  TIMEOUT_MS,
);

it.each([
  { stored: "an empty stored undo history", placed: false },
  { stored: "a stored undo step", placed: true },
])(
  "lays a raised stroke whose piers arrive after $stored is restored in the background",
  async ({ placed }) => {
    const { editor, backend, repository, drawRaised, release } = await heldPiers();
    const model = await importUsersBricks(editor, "my-signal-box.ldr", [
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    ]);
    if (placed) await placeAt(editor, backend, model, 0, 640);
    await chosen(editor, null);
    const id = editor.snapshot().world?.id ?? "";
    expect(await editor.saveWorld()).toBe(true);
    expect(await editor.newWorld("Another world")).toBe(true);
    const read = repository.undoHistory.bind(repository);
    const kept = await read(id);
    const reading = Promise.withResolvers<unknown>();
    vi.spyOn(repository, "undoHistory")
      .mockRejectedValueOnce(new Error("storage is busy"))
      .mockImplementation((world, owner) => (world === id ? reading.promise : read(world, owner)));
    expect(await editor.openWorld(id)).toBe(true);
    await drawRaised();
    const before = editor.undoHistoryRevision();
    reading.resolve(kept);
    await vi.waitFor(() => expect(editor.undoHistoryRevision()).not.toBe(before), {
      timeout: RESTORE_TIMEOUT_MS,
    });
    await release();

    expect({
      laid: editor.dump().laidTrack.length,
      undo: editor.snapshot().history.undo,
      undoDepth: editor.snapshot().history.undoDepth,
    }).toEqual({ laid: 2, undo: "lay-track", undoDepth: placed ? 2 : 1 });
  },
  TIMEOUT_MS,
);
