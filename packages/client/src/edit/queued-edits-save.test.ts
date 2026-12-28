import { STUD_LDU } from "@brr/math";
import { worldHeader } from "@brr/schema/world";
import {
  INDEXED_DB,
  WORLD_LOCKS,
  WORLD_REPOSITORY,
  storageModule,
  type IWorldLocks,
} from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import { LAYOUT_PENDING } from "../layout/layout-link.ts";
import { REASON } from "../outcomes/outcome-codes.ts";
import {
  INPUT_CONTROLLER,
  LAYOUT_LINK,
  OUTCOMES,
  SHEET_SETS,
  SIM_WORKER_FACTORY,
  WORLD_SESSION,
} from "../tokens.ts";
import { startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { trackToolId } from "./track-edit-session.ts";
import { WorldSession } from "./world-session.ts";

const TIMEOUT_MS = 120_000;
const disposals: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dispose of disposals.splice(0)) dispose();
  vi.unstubAllGlobals();
});

async function turns(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
}

async function queuedUndo(storage: "kept" | "off" = "kept") {
  const {
    container,
    editor: opened,
    backend,
  } = await startAimedEditor((bound) => {
    bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
    const locks = bound.get(WORLD_LOCKS);
    const transferable: IWorldLocks = {
      async hold(id) {
        const lease = await locks.hold(id);
        return {
          get exclusive() {
            return lease.exclusive;
          },
          canHandOver: true,
          get whenExclusive() {
            return lease.whenExclusive;
          },
          get whenLost() {
            return lease.whenLost;
          },
          handBack: () => lease.handBack(),
          release: () => lease.release(),
        };
      },
    };
    bound.rebind(WORLD_LOCKS).toConstantValue(transferable);
    if (storage === "off") {
      Object.assign(bound.get(WORLD_REPOSITORY), {
        list: () => Promise.reject(new Error("storage is off")),
      });
    }
  });
  const session = container.get(WORLD_SESSION);
  if (!(opened instanceof Editor) || !(session instanceof WorldSession)) {
    throw new Error("the editor and world session are bound to other classes");
  }
  const editor = opened;
  disposals.push(() => editor.dispose());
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
  expect(await session.saveWorld()).toBe(storage === "kept");
  if (
    storage === "kept" &&
    (editor.snapshot().unsavedEdits || editor.snapshot().world?.save !== "saved")
  ) {
    await new Promise<void>((resolve) => {
      const stop = editor.subscribe(() => {
        const snapshot = editor.snapshot();
        if (snapshot.unsavedEdits || snapshot.world?.save !== "saved") return;
        stop();
        resolve();
      });
    });
  }
  const id = editor.snapshot().world?.id ?? "";
  const repository = container.get(WORLD_REPOSITORY);
  const storedTrack = async (): Promise<number> => {
    const stored = await repository.read(id);
    if (!stored.ok) throw new Error("the world couldn't be read");
    return stored.value.manifest.track;
  };
  const exportedTrack = async (): Promise<number> => {
    const exported = await editor.exportWorld();
    exported.delivered();
    const read = await repository.readArchive(exported.bytes);
    if (!read.ok) throw new Error("the export couldn't be read");
    return read.value.manifest.track;
  };
  const track = await (storage === "kept" ? storedTrack() : exportedTrack());
  expect(track).toBeGreaterThan(0);

  let held = true;
  const replay = editor["replay"].bind(editor);
  vi.spyOn(editor as unknown as { replay: typeof replay }, "replay").mockImplementation(
    (...args) => {
      if (held) throw LAYOUT_PENDING;
      replay(...args);
    },
  );
  editor.undo(0);
  await turns();
  const link = container.get(LAYOUT_LINK);
  return {
    container,
    editor,
    backend,
    session,
    repository,
    id,
    track,
    storedTrack,
    exportedTrack,
    release: () => {
      held = false;
      editor["layoutAnswered"]();
    },
    fail: () => link["workerFailed"]("the layout engine stopped"),
  };
}

function observed<T>(promise: Promise<T>): { done: boolean; result: Promise<T> } {
  const state = { done: false, result: promise };
  void promise.then(
    () => {
      state.done = true;
    },
    () => {
      state.done = true;
    },
  );
  return state;
}

it(
  "keeps a world unsaved while an edit is queued and saves that edit before switching worlds",
  async () => {
    const world = await queuedUndo();
    expect(world.editor.snapshot()).toMatchObject({
      unsavedEdits: true,
      world: { save: "saving" },
    });
    const switching = observed(world.editor.newWorld("Second"));
    await turns();
    expect(switching.done).toBe(false);
    expect(world.editor.snapshot().world?.id).toBe(world.id);

    world.release();
    expect(await switching.result).toBe(true);
    expect(world.editor.snapshot().world?.id).not.toBe(world.id);
    expect(await world.storedTrack()).toBe(0);
    expect(await world.editor.openWorld(world.id)).toBe(true);
    expect(world.editor.snapshot().world?.track).toBe(0);
  },
  TIMEOUT_MS,
);

it.each(["version", "archive", "LDraw", "handoff"] as const)(
  "waits for a queued edit to apply and save before completing %s",
  async (action) => {
    const world = await queuedUndo();
    const { editor, session, repository, id } = world;
    const run = async (): Promise<number> => {
      switch (action) {
        case "version": {
          if (!(await session.saveVersion("After undo"))) {
            throw new Error("the version wasn't saved");
          }
          const version = (await repository.versions(id)).at(-1);
          if (!version) throw new Error("no version was saved");
          const read = await repository.readVersion(id, version.version);
          if (!read.ok) throw new Error("the version couldn't be read");
          return read.value.manifest.track;
        }
        case "archive":
          return world.exportedTrack();
        case "LDraw": {
          const exported = await editor.exportLdraw();
          return new TextDecoder()
            .decode(exported.bytes)
            .split("\n")
            .filter((line) => line.startsWith("1 ")).length;
        }
        case "handoff": {
          const lease = session["lease"];
          if (!lease) throw new Error("the world has no lease");
          session["heard"](id, lease, "edit-wanted", "another tab");
          await session["fileQueue"];
          if (!session.view().readOnly) throw new Error("editing wasn't handed to the other tab");
          return world.storedTrack();
        }
        default: {
          const unhandled: never = action;
          throw new Error(`unhandled action ${String(unhandled)}`);
        }
      }
    };
    const running = observed(run());
    await turns();
    expect(running.done).toBe(false);
    expect(session.view().readOnly).toBe(false);
    world.release();
    expect(await running.result).toBe(0);
    expect(await world.storedTrack()).toBe(0);
  },
  TIMEOUT_MS,
);

it(
  "refuses to switch, hand off, save versions, or export queued edits after the layout worker stops",
  async () => {
    const world = await queuedUndo();
    const { editor, session, repository, id } = world;
    const switching = editor.newWorld("Second");
    await turns();
    world.fail();

    expect(await switching).toBe(false);
    expect(editor.snapshot()).toMatchObject({
      unsavedEdits: true,
      world: { id, save: "failed" },
    });
    expect(await session.saveVersion("Incomplete")).toBe(false);
    expect(await repository.versions(id)).toEqual([]);
    await expect(editor.exportWorld()).rejects.toThrow("the layout engine stopped");
    await expect(editor.exportLdraw()).rejects.toThrow("the layout engine stopped");

    const lease = session["lease"];
    if (!lease) throw new Error("the world has no lease");
    session["heard"](id, lease, "edit-wanted", "another tab");
    await session["fileQueue"];
    expect(session.view().readOnly).toBe(false);
    expect(await world.storedTrack()).toBe(world.track);

    expect(await session.saveWorld()).toBe(false);
    expect(await editor.newWorld("Third")).toBe(false);
    expect(session.view().fileError).toContain("reload the page");
    expect(editor.snapshot()).toMatchObject({
      unsavedEdits: true,
      world: { id, save: "failed" },
    });
  },
  TIMEOUT_MS,
);

async function savedByAnotherTab({
  container,
  id,
}: Awaited<ReturnType<typeof queuedUndo>>): Promise<string> {
  const tab = new Container();
  tab.load(storageModule);
  tab.rebind(INDEXED_DB).toConstantValue(container.get(INDEXED_DB));
  const other = tab.get(WORLD_REPOSITORY);
  const stored = await other.read(id);
  if (!stored.ok) throw new Error("the world couldn't be read");
  const name = "Renamed in another tab";
  await other.save(id, {
    header: { ...worldHeader(stored.value.manifest), name },
    put: [],
    drop: [],
    putNotes: [],
    dropNotes: [],
  });
  return name;
}

it.each([
  ["a save", (session: WorldSession) => session.saveWorld()],
  ["a return to the tab", (session: WorldSession) => session.keepStoredWorld()],
])(
  "keeps a queued edit when %s finds that another tab has saved the world, and holds it unsaved instead of loading the newer copy over it",
  async (_, check) => {
    const world = await queuedUndo();
    const { container, session, repository, id } = world;
    const name = await savedByAnotherTab(world);

    const checking = observed<unknown>(check(session));
    await turns();
    const settledEarly = checking.done;
    world.release();
    const result = await checking.result;

    expect({
      settledEarly,
      saved: result === true,
      view: session.view(),
      said: container
        .get(OUTCOMES)
        .latest()
        ?.outcome.reasons.map(({ code }) => code),
      tracks: await world.exportedTrack(),
    }).toMatchObject({
      settledEarly: false,
      saved: false,
      view: { savedElsewhere: true, readOnly: true, unsavedEdits: true, world: { save: "failed" } },
      said: [REASON.savedElsewhere],
      tracks: 0,
    });
    expect((await repository.list()).find((stored) => stored.id === id)?.name).toBe(name);
  },
  TIMEOUT_MS,
);

it(
  "keeps a queued edit when another tab has saved the world and a changed print sheet can't be stored over that copy",
  async () => {
    const world = await queuedUndo();
    const { container, session, repository } = world;
    await savedByAnotherTab(world);
    const put = vi.spyOn(repository, "putSheetSets");

    container.get(SHEET_SETS).add("plan-0");
    await vi.waitFor(() => expect(put.mock.settledResults[0]?.type).toBe("rejected"));
    await turns();
    const heldEarly = session.view().readOnly;
    world.release();
    await vi.waitFor(() => expect(session.view().savedElsewhere).toBe(true));

    expect({ heldEarly, unsaved: session.view().unsavedEdits }).toEqual({
      heldEarly: false,
      unsaved: true,
    });
    expect(await world.exportedTrack()).toBe(0);
  },
  TIMEOUT_MS,
);

it(
  "keeps a click that waits for the layout engine when a return to the tab finds that another tab has saved the world",
  async () => {
    const world = await queuedUndo();
    const { editor, session, backend } = world;
    world.release();
    expect(await session.saveWorld()).toBe(true);
    await chosen(editor, "ldraw:3811@2");
    backend.aim(0, 0);
    editor.pointerMove(0, 0);
    const aiming = vi.spyOn(editor["query"], "awaitsPublish", "get").mockReturnValue(true);
    editor.click(0, 0, 0);
    expect(editor.snapshot().placements).toBe(0);
    await savedByAnotherTab(world);

    const checking = session.keepStoredWorld();
    await turns();
    aiming.mockRestore();
    editor["layoutAnswered"]();
    await checking;

    expect(editor.snapshot().placements).toBe(1);
    expect(session.view()).toMatchObject({ savedElsewhere: true, unsavedEdits: true });
  },
  TIMEOUT_MS,
);

async function heldBehindQueuedUndo() {
  const world = await queuedUndo();
  const stored = await world.repository.read(world.id);
  if (!stored.ok) throw new Error("the world couldn't be read");
  const { shards } = stored.value;
  expect(shards.length).toBeGreaterThan(0);
  const holding = observed(
    world.editor.holdKit("Yard", { shards, builders: [] }, world.editor.claimHand()),
  );
  await turns();
  expect(holding.done).toBe(false);
  return { ...world, holding };
}

it(
  "ends a kit's wait for the layout engine once the engine has stopped for good, whether it was already waiting or asks afterwards",
  async () => {
    const world = await heldBehindQueuedUndo();
    const stored = await world.repository.read(world.id);
    if (!stored.ok) throw new Error("the world couldn't be read");
    world.fail();
    const refused = [
      {
        path: "Yard",
        message: "The layout engine stopped. Reload the page to keep building.",
      },
    ];
    expect(await world.holding.result).toEqual(refused);
    expect(
      await world.editor.holdKit(
        "Yard",
        { shards: stored.value.shards, builders: [] },
        world.editor.claimHand(),
      ),
    ).toEqual(refused);
  },
  TIMEOUT_MS,
);

it(
  "ends a kit's wait for the layout engine when the world it was meant for is replaced",
  async () => {
    const world = await heldBehindQueuedUndo();
    expect(await world.editor.discardUnsavedEdits()).toBe(true);
    const issues = await world.holding.result;
    expect(issues.map(({ message }) => message)).toEqual([
      expect.stringContaining("another world was opened"),
    ]);
    expect(world.editor.snapshot().world?.track).toBe(world.track);
  },
  TIMEOUT_MS,
);

it(
  "drops a queued edit that fails, says so, and still applies the edits queued behind it",
  async () => {
    const world = await heldBehindQueuedUndo();
    const raised: unknown[] = [];
    const later = globalThis.queueMicrotask;
    vi.stubGlobal("queueMicrotask", (run: () => void) =>
      later(() => {
        try {
          run();
        } catch (error) {
          raised.push(error);
        }
      }),
    );
    const failure = new Error("the undo failed");
    vi.spyOn(world.editor as unknown as { replay: () => void }, "replay").mockImplementation(() => {
      throw failure;
    });
    world.release();
    expect(await world.holding.result).toEqual([]);
    await turns();
    expect(raised).toEqual([failure]);
    expect(world.editor.queuedEditsWaiting()).toBe(false);
    expect(await world.session.saveWorld()).toBe(true);
    expect(await world.storedTrack()).toBe(world.track);
  },
  TIMEOUT_MS,
);

it(
  "exports what a tab holds, and says it lacks the last edits, when the layout worker stops in a browser that can't store the world",
  async () => {
    const { container, track, exportedTrack, fail } = await queuedUndo("off");
    fail();

    expect(await exportedTrack()).toBe(track);
    expect(container.get(OUTCOMES).latest()?.text.detail).toBe(
      "the layout engine stopped before your last edits were applied, so the export doesn't have them",
    );
  },
  TIMEOUT_MS,
);

it.each(["off", "kept"] as const)(
  "runs the export command after the layout worker stops with an edit waiting, with storage %s",
  async (storage) => {
    const { container, fail, release } = await queuedUndo(storage);
    container.rebind(SIM_WORKER_FACTORY).toConstantValue(() => new MessageChannel().port1);
    const input = container.get(INPUT_CONTROLLER);
    const commands: string[] = [];
    input.setShell({
      runShellCommand: (id) => {
        commands.push(id);
      },
      savePicture: () => undefined,
      overlayOpen: () => false,
      devCommands: () => false,
      closeOverlay: () => undefined,
      focusLayout: () => undefined,
    });

    input.run("export-world", 0);
    expect(commands).toEqual([]);
    fail();
    input.run("export-world", 0);
    input.run("export-ldraw", 0);
    expect(commands).toEqual(["export-world", "export-ldraw"]);
    release();
  },
  TIMEOUT_MS,
);

it(
  "exports a world another tab deleted, and warns about missing edits in both formats, after the layout worker stops",
  async () => {
    const { container, editor, repository, id, track, exportedTrack, fail } = await queuedUndo();
    await repository.tombstone(id);
    await repository.remove(id);
    fail();

    const warning =
      "the layout engine stopped before your last edits were applied, so the export doesn't have them";
    expect(await exportedTrack()).toBe(track);
    expect(container.get(OUTCOMES).latest()?.text.detail).toBe(warning);
    const ldraw = await editor.exportLdraw();
    expect(ldraw.bytes.length).toBeGreaterThan(0);
    expect(container.get(OUTCOMES).latest()?.text.detail).toBe(warning);
    expect(await repository.tombstoned(id)).toBe(true);
  },
  TIMEOUT_MS,
);
