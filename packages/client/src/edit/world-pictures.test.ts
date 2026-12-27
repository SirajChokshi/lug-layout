import { ASSET_FETCHER, LINK_PROGRESS_SHARE, PART_BUNDLE_LOADER } from "@brr/catalog";
import { INSTANCE_MATRIX_FLOATS, SCENE_BACKEND, type ChunkInstances } from "@brr/render";
import type { WorldIndexEntry } from "@brr/schema/world";
import { INDEXED_DB, PERSISTENT_STORAGE, WORLD_REPOSITORY } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { mainThreadModules } from "../client.module.ts";
import { silentPeers } from "../catalog/silent-peers.test-support.ts";
import type { ItemThumbnail } from "../catalog/thumbnail-scene.ts";
import type { IThumbnailRenderer } from "../catalog/worker-thumbnails.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { installTestLayoutNow, layoutConfig } from "../layout/layout-module.test-support.ts";
import { EDITOR, MODEL_IMPORTER, THUMBNAIL_RENDERER, WORLD_SESSION } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor, type IEditor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { ghostMember, type GhostMember } from "./group-ghost.ts";
import { HeadlessBackend, NO_LOOK } from "./headless-editor.test-support.ts";
import { MemoryKits } from "./memory-kits.test-support.ts";
import { OriginLocks } from "./origin-locks.test-support.ts";
import { TestPage } from "./test-page.test-support.ts";
import { WorldPictures } from "./world-pictures.ts";
import { PAGE_VISIBILITY } from "../tokens.ts";

const CABOOSE = "omr:10014-1";
const PICTURE = "data:image/png;base64,";
const STALE = `${PICTURE}stale`;

function usersFile(name: string, lines: ReadonlyArray<string>): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 ${name}`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test (a user's file written at test time from official parts)",
      ...lines,
      "",
    ].join("\n"),
  );
}

const HALT = usersFile("my-wide-halt.ldr", [
  "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  ...[-240, -80, 80, 240].flatMap((x) => [
    `1 71 ${x} 0 -110 1 0 0 0 1 0 0 0 1 3460.dat`,
    `1 71 ${x} 0 -130 1 0 0 0 1 0 0 0 1 3460.dat`,
  ]),
]);

const COTTAGE = usersFile("my-cottage.ldr", [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3036.dat",
  "1 15 -20 -24 -40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 -20 -48 0 0 0 1 0 1 0 -1 0 0 3001.dat",
]);

class CountingRenderer implements IThumbnailRenderer {
  readonly counts = new Map<string, number>();

  async renderThumbnail(thumbnail: Parameters<IThumbnailRenderer["renderThumbnail"]>[0]) {
    const url = `${PICTURE}${thumbnail.scene.count}-${this.counts.size}`;
    this.counts.set(url, thumbnail.scene.count);
    return url;
  }
}

interface Tab {
  readonly page: TestPage;
  readonly editor: IEditor;
  readonly backend: HeadlessBackend;
  readonly container: Container;
  readonly renderer: CountingRenderer;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function tab(origin: IDBFactory): Promise<Tab> {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const backend = new HeadlessBackend();
  const renderer = new CountingRenderer();
  const page = new TestPage();
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      ...(await layoutConfig()),
    }),
  );
  installTestLayoutNow(container);
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(LINK_PROGRESS_SHARE).toConstantValue(silentPeers);
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  container.rebind(INDEXED_DB).toConstantValue(origin);
  container.rebind(PERSISTENT_STORAGE).toConstantValue(null);
  container.rebind(THUMBNAIL_RENDERER).toConstantValue(renderer);
  container.rebind(PAGE_VISIBILITY).toConstantValue(page);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  return { page, editor, backend, container, renderer };
}

async function imported(editor: IEditor, name: string, bytes: Uint8Array): Promise<string> {
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  await expectWhenNotified(editor, () => expect(editor.snapshot().studChecks).toBe(0));
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}

async function place(on: Tab, item: string, x: number, z: number): Promise<void> {
  await chosen(on.editor, item);
  on.backend.aim(x, z);
  on.editor.pointerMove(0, 0);
  on.editor.click(0, 0, 0);
  await chosen(on.editor, null);
}

async function saved(on: Tab, name: string): Promise<WorldIndexEntry> {
  expect(await on.editor.saveWorld()).toBe(true);
  const entry = (await on.container.get(WORLD_REPOSITORY).list()).find(
    (world) => world.name === name,
  );
  if (!entry) throw new Error(`${name} isn't saved`);
  return entry;
}

function storedPicture(value: unknown): { readonly savedAt: number; readonly url: string } | null {
  if (typeof value !== "object" || value === null) return null;
  const savedAt: unknown = "savedAt" in value ? value.savedAt : null;
  const url: unknown = "url" in value ? value.url : null;
  return typeof savedAt === "number" && typeof url === "string" ? { savedAt, url } : null;
}

it("keeps a train standing on a user's own model's track in the picture of a world left before its picture is drawn", async () => {
  const origin = new IDBFactory();
  const on = await tab(origin);
  const repository = on.container.get(WORLD_REPOSITORY);
  const held = Promise.withResolvers<void>();
  const picture = repository.picture.bind(repository);
  const gate = vi.spyOn(repository, "picture").mockImplementation(async (id) => {
    await held.promise;
    return picture(id);
  });
  expect(await on.editor.newWorld("Halt")).toBe(true);
  const halt = await imported(on.editor, "my-wide-halt.ldr", HALT);
  await place(on, halt, 0, 0);
  await place(on, CABOOSE, 0, 0);
  await expectWhenNotified(on.editor, () => expect(on.editor.snapshot().trains.length).toBe(1));
  const entry = await saved(on, "Halt");
  const read = await repository.read(entry.id);
  if (!read.ok) throw new Error("the saved world can't be read");
  expect(read.value.manifest.consists?.map((consist) => consist.track.on)).toEqual(["model"]);

  const leaving = on.editor.worldPicture(entry.id);
  expect(await on.editor.newWorld("Elsewhere")).toBe(true);
  held.resolve();
  const drawn = await leaving;
  gate.mockRestore();
  const kept = storedPicture(await repository.picture(entry.id));

  await repository.putPicture(entry.id, null);
  const fresh = await tab(origin);
  expect(await fresh.editor.openWorld(entry.id)).toBe(true);
  await expectWhenNotified(fresh.editor, () =>
    expect(fresh.editor.snapshot().trains.length).toBe(1),
  );
  const reopened = await fresh.editor.worldPicture(entry.id);
  const whole = fresh.renderer.counts.get(reopened ?? "");

  expect(whole).toBeGreaterThan(0);
  expect(kept).not.toBeNull();
  expect(on.renderer.counts.get(kept?.url ?? "")).toBe(whole);
  expect(on.renderer.counts.get(drawn ?? "")).toBe(whole);
}, 120_000);

it("leaves a closed editor's undrawn world picture for the next editor that opens the world", async () => {
  const origin = new IDBFactory();
  const first = await tab(origin);
  expect(await first.editor.newWorld("Garden")).toBe(true);
  const cottage = await imported(first.editor, "my-cottage.ldr", COTTAGE);
  await place(first, cottage, 0, 0);
  const garden = await saved(first, "Garden");
  first.editor.dispose();
  first.page.show("hidden");
  const left = await first.editor.worldPicture(garden.id);

  const next = await tab(origin);
  const drawn = await pictureOnceOpen(next, garden.id);
  expect({
    left,
    closedDraws: first.renderer.counts.size,
    nextDraws: next.renderer.counts.size,
  }).toEqual({ left: null, closedDraws: 0, nextDraws: 1 });
  expect(drawn).not.toBeNull();
}, 120_000);

it("shows a closed world's saved picture in the list without reading that world's layout", async () => {
  const on = await tab(new IDBFactory());
  const repository = on.container.get(WORLD_REPOSITORY);
  expect(await on.editor.newWorld("Garden")).toBe(true);
  const cottage = await imported(on.editor, "my-cottage.ldr", COTTAGE);
  await place(on, cottage, 0, 0);
  const garden = await saved(on, "Garden");
  expect(await on.editor.newWorld("Elsewhere")).toBe(true);
  await vi.waitFor(
    async () =>
      expect(storedPicture(await repository.picture(garden.id))?.savedAt).toBe(garden.savedAt),
    { timeout: 30_000 },
  );
  const kept = storedPicture(await repository.picture(garden.id));
  const reads = vi.spyOn(repository, "read");
  const renders = on.renderer.counts.size;
  expect(await on.editor.worldPicture(garden.id)).toBe(kept?.url);
  expect(reads.mock.calls.filter(([id]) => id === garden.id)).toEqual([]);
  expect(on.renderer.counts.size).toBe(renders);
}, 120_000);

it("redraws a world's picture once the world is opened, after its picture showed an older layout", async () => {
  const origin = new IDBFactory();
  const first = await tab(origin);
  expect(await first.editor.newWorld("Garden")).toBe(true);
  const cottage = await imported(first.editor, "my-cottage.ldr", COTTAGE);
  await place(first, cottage, 0, 0);
  const garden = await saved(first, "Garden");
  await first.editor.worldPicture(garden.id);
  await place(first, cottage, 400, 0);
  expect(await first.editor.saveWorld()).toBe(true);
  expect(await first.editor.newWorld("Elsewhere")).toBe(true);

  const second = await tab(origin);
  const repository = second.container.get(WORLD_REPOSITORY);
  const current = (await repository.list()).find((world) => world.id === garden.id);
  if (!current) throw new Error("the garden isn't saved");
  expect(current.savedAt).not.toBe(0);
  await repository.putPicture(garden.id, { savedAt: current.savedAt - 1, url: STALE });
  await expectWhenNotified(second.editor, () =>
    expect(second.editor.snapshot().worlds.some((world) => world.id === garden.id)).toBe(true),
  );
  expect(await second.editor.worldPicture(garden.id)).toBe(STALE);

  expect(await second.editor.openWorld(garden.id)).toBe(true);
  const redrawn = await vi.waitFor(
    async () => {
      const url = await second.editor.worldPicture(garden.id);
      expect(url).not.toBe(STALE);
      return url;
    },
    { timeout: 30_000 },
  );
  const opened = (await repository.list()).find((world) => world.id === garden.id);
  expect(second.renderer.counts.has(redrawn ?? "")).toBe(true);
  await vi.waitFor(
    async () =>
      expect(storedPicture(await repository.picture(garden.id))?.savedAt).toBe(opened?.savedAt),
    { timeout: 30_000 },
  );
}, 120_000);

it("keeps a closed world's picture through a rename", async () => {
  const on = await tab(new IDBFactory());
  const repository = on.container.get(WORLD_REPOSITORY);
  expect(await on.editor.newWorld("Garden")).toBe(true);
  const cottage = await imported(on.editor, "my-cottage.ldr", COTTAGE);
  await place(on, cottage, 0, 0);
  const garden = await saved(on, "Garden");
  expect(await on.editor.newWorld("Elsewhere")).toBe(true);
  const drawn = await vi.waitFor(
    async () => {
      const kept = storedPicture(await repository.picture(garden.id));
      expect(kept?.savedAt).toBe(garden.savedAt);
      return kept?.url;
    },
    { timeout: 30_000 },
  );
  const renders = on.renderer.counts.size;
  expect(await on.editor.renameWorld(garden.id, "Yard")).toBe(true);
  const yard = (await repository.list()).find((world) => world.id === garden.id);
  await vi.waitFor(
    async () =>
      expect(storedPicture(await repository.picture(garden.id))).toEqual({
        savedAt: yard?.savedAt,
        url: drawn,
      }),
    { timeout: 30_000 },
  );
  expect(on.renderer.counts.size).toBe(renders);
}, 120_000);

it("keeps a world's picture through a save that changes only its notes", async () => {
  const on = await tab(new IDBFactory());
  const repository = on.container.get(WORLD_REPOSITORY);
  expect(await on.editor.newWorld("Garden")).toBe(true);
  const cottage = await imported(on.editor, "my-cottage.ldr", COTTAGE);
  await place(on, cottage, 0, 0);
  const garden = await saved(on, "Garden");
  const drawn = await on.editor.worldPicture(garden.id);
  expect(drawn).not.toBeNull();
  const renders = on.renderer.counts.size;

  on.container.get(WORLD_SESSION).notesEdited();
  const resaved = await saved(on, "Garden");
  expect(resaved.savedAt).not.toBe(garden.savedAt);
  await expectWhenNotified(on.editor, () =>
    expect(on.editor.snapshot().worlds.find((w) => w.id === garden.id)?.savedAt).toBe(
      resaved.savedAt,
    ),
  );
  expect(await on.editor.worldPicture(garden.id)).toBe(drawn);
  expect(on.renderer.counts.size).toBe(renders);
  expect(storedPicture(await repository.picture(garden.id))).toEqual({
    savedAt: resaved.savedAt,
    url: drawn,
  });
}, 120_000);

it("tells a watcher when a world's picture is drawn after the watcher was told there was none", async () => {
  const origin = new IDBFactory();
  const first = await tab(origin);
  expect(await first.editor.newWorld("Garden")).toBe(true);
  const cottage = await imported(first.editor, "my-cottage.ldr", COTTAGE);
  await place(first, cottage, 0, 0);
  const garden = await saved(first, "Garden");
  expect(await first.editor.newWorld("Elsewhere")).toBe(true);
  await first.container.get(WORLD_REPOSITORY).putPicture(garden.id, null);

  const second = await tab(origin);
  await expectWhenNotified(second.editor, () =>
    expect(second.editor.snapshot().worlds.some((world) => world.id === garden.id)).toBe(true),
  );
  expect(await second.editor.worldPicture(garden.id)).toBeNull();
  const told: string[] = [];
  const unwatch = second.editor.watchWorldPictures((id) => told.push(id));
  expect(await second.editor.openWorld(garden.id)).toBe(true);
  await vi.waitFor(
    async () => {
      expect(await second.editor.worldPicture(garden.id)).not.toBeNull();
    },
    { timeout: 30_000 },
  );
  expect(told).toContain(garden.id);
  unwatch();
}, 120_000);

it("refuses a new world name that another tab has already given to another world", async () => {
  const origin = new IDBFactory();
  const first = await tab(origin);
  expect(await first.editor.newWorld("Garden")).toBe(true);
  const garden = await saved(first, "Garden");
  const second = await tab(origin);
  expect(await second.editor.newWorld("Harbour")).toBe(true);
  await saved(second, "Harbour");

  expect(await first.editor.renameWorld(garden.id, "Harbour")).toBe(false);
  const names = (await first.container.get(WORLD_REPOSITORY).list()).map((world) => world.name);
  expect(names.filter((name) => name === "Harbour")).toHaveLength(1);
  expect(names).toContain("Garden");
}, 120_000);

it("draws a world's picture only once its late imports have arrived, so the picture holds every model", async () => {
  const origin = new IDBFactory();
  const first = await tab(origin);
  expect(await first.editor.newWorld("Garden")).toBe(true);
  const cottage = await imported(first.editor, "my-cottage.ldr", COTTAGE);
  await place(first, "ldraw:3811@2", 0, 0);
  await place(first, cottage, 400, 0);
  const garden = await saved(first, "Garden");
  const whole = await first.editor.worldPicture(garden.id);
  const wholeCount = first.renderer.counts.get(whole ?? "");
  expect(wholeCount).toBeGreaterThan(0);
  expect(await first.editor.newWorld("Elsewhere")).toBe(true);
  await first.container.get(WORLD_REPOSITORY).putPicture(garden.id, null);

  const second = await tab(origin);
  const repository = second.container.get(WORLD_REPOSITORY);
  const importedFile = repository.importedFile.bind(repository);
  const late = Promise.withResolvers<void>();
  const reading = Promise.withResolvers<void>();
  const gate = vi.spyOn(repository, "importedFile").mockImplementation(async (sha256) => {
    reading.resolve();
    await late.promise;
    return importedFile(sha256);
  });
  const grace = Promise.withResolvers<() => void>();
  const schedule = globalThis.setTimeout;
  const timers = vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, ms, ...args) => {
    if (ms === 2000 && typeof callback === "function") {
      grace.resolve(() => callback(...args));
      return schedule(() => undefined, 0);
    }
    return schedule(callback, ms, ...args);
  });
  const opening = second.editor.openWorld(garden.id);
  const [endGrace] = await Promise.all([grace.promise, reading.promise]);
  timers.mockRestore();
  endGrace();
  const session = second.container.get(WORLD_SESSION);
  await expectWhenNotified(session, () =>
    expect(session.view().opening).toEqual({ models: 1, imported: 0 }),
  );
  expect(await second.editor.worldPicture(garden.id)).toBeNull();
  late.resolve();
  expect(await opening).toBe(true);
  await vi.waitFor(() => expect(second.editor.dump().placements.refId.length).toBe(2), {
    timeout: 30_000,
  });
  gate.mockRestore();
  await vi.waitFor(
    async () => {
      const url = await second.editor.worldPicture(garden.id);
      expect(second.renderer.counts.get(url ?? "")).toBe(wholeCount);
    },
    { timeout: 30_000 },
  );
}, 120_000);

it("takes a world's picture scene only when its picture is drawn, not on every save", async () => {
  const on = await tab(new IDBFactory());
  expect(await on.editor.newWorld("Garden")).toBe(true);
  const garden = await saved(on, "Garden");
  await on.editor.worldPicture(garden.id);
  const snapshots = vi.spyOn(Editor.prototype, "pictureMembers");
  await place(on, "ldraw:3811@2", 0, 0);
  await saved(on, "Garden");
  await place(on, "ldraw:3811@2", 640, 0);
  const latest = await saved(on, "Garden");
  expect(snapshots).not.toHaveBeenCalled();
  expect(await on.editor.worldPicture(latest.id)).not.toBeNull();
  expect(snapshots).toHaveBeenCalledTimes(1);
}, 120_000);

it("draws the picture of the world reopened at startup", async () => {
  const origin = new IDBFactory();
  const first = await tab(origin);
  expect(await first.editor.newWorld("Garden")).toBe(true);
  await place(first, "ldraw:3811@2", 0, 0);
  const garden = await saved(first, "Garden");
  await first.editor.worldPicture(garden.id);
  await first.container.get(WORLD_REPOSITORY).putPicture(garden.id, null);

  const second = await tab(origin);
  await expectWhenNotified(second.editor, () =>
    expect(second.editor.snapshot().worlds.length).toBeGreaterThan(0),
  );
  const repository = second.container.get(WORLD_REPOSITORY);
  expect((await repository.list())[0]?.id).toBe(garden.id);
  second.page.show("hidden");
  await vi.waitFor(
    async () =>
      expect(storedPicture(await repository.picture(garden.id))?.savedAt).toBe(garden.savedAt),
    { timeout: 30_000 },
  );
}, 120_000);

async function pictureOnceOpen(on: Tab, id: string): Promise<string | null> {
  expect(await on.editor.openWorld(id)).toBe(true);
  const session = on.container.get(WORLD_SESSION);
  await expectWhenNotified(session, () => {
    expect(session.view().opening).toBeNull();
    expect(session.view().loadingLibrary).toBeNull();
  });
  return on.editor.worldPicture(id);
}

async function leaveFor(on: Tab, name: string): Promise<void> {
  expect(await on.editor.newWorld(name)).toBe(true);
  await saved(on, name);
  on.container.get(WORLD_SESSION).dispose();
}

it("doesn't draw a world's picture again when the world opens unchanged, though its model files come in later", async () => {
  const origin = new IDBFactory();
  const first = await tab(origin);
  expect(await first.editor.newWorld("Garden")).toBe(true);
  const cottage = await imported(first.editor, "my-cottage.ldr", COTTAGE);
  await imported(first.editor, "my-wide-halt.ldr", HALT);
  await place(first, cottage, 0, 0);
  const garden = await saved(first, "Garden");
  const drawn = await first.editor.worldPicture(garden.id);
  expect(drawn).not.toBeNull();
  expect(await first.editor.newWorld("Elsewhere")).toBe(true);
  await saved(first, "Elsewhere");

  for (let openings = 0; openings < 2; openings++) {
    const later = await tab(origin);
    expect(await pictureOnceOpen(later, garden.id)).toBe(drawn);
    expect(later.renderer.counts.size).toBe(0);
    later.container.get(WORLD_SESSION).dispose();
  }
}, 120_000);

interface PartlyDrawn {
  readonly id: string;
  readonly partCount: number;
}

async function drawnWithoutItsCottage(origin: IDBFactory): Promise<PartlyDrawn> {
  const first = await tab(origin);
  expect(await first.editor.newWorld("Garden")).toBe(true);
  const cottage = await imported(first.editor, "my-cottage.ldr", COTTAGE);
  await place(first, cottage, 400, 0);
  const { id } = await saved(first, "Garden");
  await leaveFor(first, "Elsewhere");

  const without = await tab(origin);
  const repository = without.container.get(WORLD_REPOSITORY);
  vi.spyOn(repository, "importedFile").mockResolvedValue(undefined);
  const whole = await pictureOnceOpen(without, id);
  expect(without.renderer.counts.size).toBe(0);
  await place(without, "ldraw:3811@2", 0, 0);
  await saved(without, "Garden");
  const partial = await without.editor.worldPicture(id);
  expect(partial).not.toBe(whole);
  const partCount = without.renderer.counts.get(partial ?? "") ?? 0;
  expect(partCount).toBeGreaterThan(0);
  await leaveFor(without, "Harbour");
  return { id, partCount };
}

it("draws a world's picture once more when a model file that was missing is back", async () => {
  const origin = new IDBFactory();
  const garden = await drawnWithoutItsCottage(origin);

  const again = await tab(origin);
  const mended = await pictureOnceOpen(again, garden.id);
  expect(again.renderer.counts.size).toBe(1);
  expect(again.renderer.counts.get(mended ?? "")).toBeGreaterThan(garden.partCount);
  await leaveFor(again, "Orchard");

  const last = await tab(origin);
  expect(await pictureOnceOpen(last, garden.id)).toBe(mended);
  expect(last.renderer.counts.size).toBe(0);
}, 120_000);

it("draws a model that is back when a save that keeps the layout lands before the pictures were compared", async () => {
  const origin = new IDBFactory();
  const garden = await drawnWithoutItsCottage(origin);

  const again = await tab(origin);
  const repository = again.container.get(WORLD_REPOSITORY);
  const picture = repository.picture.bind(repository);
  const busy = Promise.withResolvers<void>();
  const gate = vi.spyOn(repository, "picture").mockImplementation(async (id) => {
    await busy.promise;
    return picture(id);
  });
  expect(await again.editor.openWorld(garden.id)).toBe(true);
  await vi.waitFor(() => expect(gate).toHaveBeenCalled());
  again.container.get(WORLD_SESSION).notesEdited();
  const resaved = await saved(again, "Garden");
  busy.resolve();

  const mended = await again.editor.worldPicture(garden.id);
  expect(again.renderer.counts.get(mended ?? "") ?? 0).toBeGreaterThan(garden.partCount);
  expect(storedPicture(await picture(garden.id))).toEqual({
    savedAt: resaved.savedAt,
    url: mended,
  });
}, 120_000);

const EDITS = 8;
const BETWEEN_EDITS_MS = 5_000;
const HALF_A_MINUTE_MS = 30_000;
const SOON_MS = 2_000;

class MemoryPictures extends MemoryKits {
  read(): never {
    throw new Error("a world's picture never reads the world");
  }
}

const drawnParts = ({ count, matrices }: ChunkInstances): ItemThumbnail => ({
  scene: {
    meshes: [],
    count,
    mesh: new Uint32Array(count),
    color: new Uint32Array(count),
    matrices,
    box: { min: [0, 0, 0], max: [0, 0, 0] },
  },
  colors: [],
});

function parts(count: number): ReadonlyArray<GhostMember> {
  const studs = {
    count: 0,
    primitiveIndex: new Uint8Array(0),
    colorIndex: new Uint16Array(0),
    matrices: new Float32Array(0),
  };
  const instances = {
    originX: 0,
    originZ: 0,
    count,
    partIndex: new Uint16Array(count),
    colorIndex: new Uint16Array(count),
    matrices: new Float32Array(count * INSTANCE_MATRIX_FLOATS),
    studs,
  };
  return [ghostMember(instances, 0, 0, 0, 0)];
}

function picturesAlone() {
  const page = new TestPage();
  const renderer = new CountingRenderer();
  const catalog = { instancesThumbnail: async (model: ChunkInstances) => drawnParts(model) };
  const pictures = new WorldPictures(new MemoryPictures(), catalog, renderer, page);
  const save = (count: number): void =>
    pictures.keep("garden", { savedAt: count, missing: 0 }, () => parts(count));
  return { page, pictures, save, drawn: () => [...renderer.counts.values()] };
}

describe("a world's picture while its builder works", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is drawn once for eight edits five seconds apart, half a minute after the last", async () => {
    const { save, drawn } = picturesAlone();
    for (let edit = 1; edit <= EDITS; edit++) {
      save(edit);
      await vi.advanceTimersByTimeAsync(BETWEEN_EDITS_MS);
    }
    await vi.advanceTimersByTimeAsync(HALF_A_MINUTE_MS - BETWEEN_EDITS_MS - 1);
    const before = drawn();
    await vi.advanceTimersByTimeAsync(1);
    expect({ before, after: drawn() }).toEqual({ before: [], after: [EDITS] });
    await vi.advanceTimersByTimeAsync(HALF_A_MINUTE_MS);
    expect(drawn()).toEqual([EDITS]);
  });

  it("is drawn at once when the page is hidden, and soon after a save that lands while it is", async () => {
    const { page, save, drawn } = picturesAlone();
    save(1);
    page.show("hidden");
    await vi.advanceTimersByTimeAsync(0);
    const onceHidden = drawn();
    save(2);
    await vi.advanceTimersByTimeAsync(SOON_MS);
    const afterSave = drawn();
    page.show("visible");
    page.show("hidden");
    await vi.advanceTimersByTimeAsync(HALF_A_MINUTE_MS);
    expect({ onceHidden, afterSave, later: drawn() }).toEqual({
      onceHidden: [1],
      afterSave: [1, 2],
      later: [1, 2],
    });
  });

  it("is drawn soon after a save while the Worlds list shows it", async () => {
    const { pictures, save, drawn } = picturesAlone();
    const told: string[] = [];
    const unwatch = pictures.subscribe((id) => told.push(id));
    save(1);
    await vi.advanceTimersByTimeAsync(SOON_MS);
    const watched = drawn();
    unwatch();
    save(2);
    await vi.advanceTimersByTimeAsync(SOON_MS);
    expect({ told, watched, unwatched: drawn() }).toEqual({
      told: ["garden"],
      watched: [1],
      unwatched: [1],
    });
  });
});

async function edited(on: Tab, name: string, edits: number): Promise<WorldIndexEntry> {
  for (let edit = 0; edit < edits; edit++) {
    await place(on, "ldraw:3811@2", edit * 640, 0);
    await saved(on, name);
  }
  return saved(on, name);
}

async function keptPicture(on: Tab, world: WorldIndexEntry): Promise<string> {
  const repository = on.container.get(WORLD_REPOSITORY);
  return vi.waitFor(
    async () => {
      const kept = storedPicture(await repository.picture(world.id));
      if (kept?.savedAt !== world.savedAt) throw new Error("the picture isn't of this save");
      return kept.url;
    },
    { timeout: 30_000 },
  );
}

it("draws a world's picture once, of its last save, when the world is left after eight edits or its page is hidden", async () => {
  const on = await tab(new IDBFactory());
  expect(await on.editor.newWorld("Garden")).toBe(true);
  const garden = await edited(on, "Garden", EDITS);
  expect(on.renderer.counts.size).toBe(0);
  expect(await on.editor.newWorld("Yard")).toBe(true);
  const gardenPicture = await keptPicture(on, garden);
  expect([...on.renderer.counts.keys()]).toEqual([gardenPicture]);
  const one = (on.renderer.counts.get(gardenPicture) ?? 0) / EDITS;

  const yard = await edited(on, "Yard", 2);
  expect(on.renderer.counts.size).toBe(1);
  on.page.show("hidden");
  const yardPicture = await keptPicture(on, yard);
  expect([...on.renderer.counts.values()]).toEqual([EDITS * one, 2 * one]);
  on.page.show("visible");
  on.page.show("hidden");
  expect(await on.editor.worldPicture(yard.id)).toBe(yardPicture);
  expect(await on.editor.worldPicture(garden.id)).toBe(gardenPicture);
  expect(on.renderer.counts.size).toBe(2);
}, 120_000);

it("never draws a world's picture in a tab that only follows the tab editing it", async () => {
  vi.stubGlobal("navigator", { locks: new OriginLocks() });
  const origin = new IDBFactory();
  const editing = await tab(origin);
  expect(await editing.editor.newWorld("Garden")).toBe(true);
  const garden = await edited(editing, "Garden", 1);

  const following = await tab(origin);
  expect(await following.editor.openWorld(garden.id)).toBe(true);
  expect(following.editor.snapshot().readOnly).toBe(true);
  expect(await following.editor.worldPicture(garden.id)).toBeNull();
  following.page.show("hidden");
  expect(await following.editor.newWorld("Elsewhere")).toBe(true);
  expect(await following.editor.worldPicture(garden.id)).toBeNull();
  expect(following.renderer.counts.size).toBe(0);

  editing.page.show("hidden");
  const kept = await keptPicture(editing, garden);
  expect(await following.editor.worldPicture(garden.id)).toBe(kept);
  expect(editing.renderer.counts.size).toBe(1);
}, 120_000);

async function gardenKnownToBoth(origin: IDBFactory) {
  const first = await tab(origin);
  expect(await first.editor.newWorld("Garden")).toBe(true);
  const garden = await edited(first, "Garden", 1);
  const one = first.renderer.counts.get((await first.editor.worldPicture(garden.id)) ?? "") ?? 0;
  expect(one).toBeGreaterThan(0);
  const second = await tab(origin);
  return { first, second, garden, one };
}

async function listed(on: Tab, world: WorldIndexEntry): Promise<void> {
  await expectWhenNotified(on.editor, () =>
    expect(on.editor.snapshot().worlds.find(({ id }) => id === world.id)?.savedAt).toBe(
      world.savedAt,
    ),
  );
}

function partsShown(on: Tab, url: string | null): number {
  return on.renderer.counts.get(url ?? "") ?? 0;
}

function openWorldsList(on: Tab, id: string) {
  let picture: string | null = null;
  const ask = (): void => {
    void on.editor.worldPicture(id).then((url) => {
      picture = url;
    });
  };
  const close = on.editor.watchWorldPictures((drawn) => {
    if (drawn === id) ask();
  });
  ask();
  return { shown: () => picture, close };
}

it("draws a world's last edits in the tab that takes over editing before their picture was drawn, for the Worlds list opened then and again later", async () => {
  vi.stubGlobal("navigator", { locks: new OriginLocks() });
  const { first, second, garden, one } = await gardenKnownToBoth(new IDBFactory());
  expect(await second.editor.openWorld(garden.id)).toBe(true);
  expect(second.editor.snapshot().readOnly).toBe(true);
  await place(first, "ldraw:3811@2", 640, 0);
  const latest = await saved(first, "Garden");

  expect(await second.container.get(WORLD_SESSION).takeEditing()).toBe(true);
  expect(second.renderer.counts.size).toBe(0);
  for (const opened of ["first", "again"]) {
    const list = openWorldsList(second, garden.id);
    await vi.waitFor(
      () =>
        expect({ opened, parts: partsShown(second, list.shown()) }).toEqual({
          opened,
          parts: 2 * one,
        }),
      { timeout: 30_000 },
    );
    list.close();
  }
  expect(second.renderer.counts.size).toBe(1);
  expect(partsShown(second, await keptPicture(second, latest))).toBe(2 * one);
}, 120_000);

it("doesn't draw a world again in the tab that takes over editing when the other tab has drawn it meanwhile", async () => {
  vi.stubGlobal("navigator", { locks: new OriginLocks() });
  const { first, second, garden, one } = await gardenKnownToBoth(new IDBFactory());
  expect(await second.editor.openWorld(garden.id)).toBe(true);
  await place(first, "ldraw:3811@2", 640, 0);
  const latest = await saved(first, "Garden");
  const drawing = Promise.withResolvers<void>();
  const render = first.renderer.renderThumbnail.bind(first.renderer);
  vi.spyOn(first.renderer, "renderThumbnail").mockImplementation(async (thumbnail) => {
    await drawing.promise;
    return render(thumbnail);
  });
  first.page.show("hidden");

  expect(await second.container.get(WORLD_SESSION).takeEditing()).toBe(true);
  await listed(second, latest);
  drawing.resolve();
  const drawn = await keptPicture(first, latest);
  expect(first.renderer.counts.get(drawn)).toBe(2 * one);
  second.page.show("hidden");
  expect(await second.editor.worldPicture(garden.id)).toBe(drawn);
  expect(second.renderer.counts.size).toBe(0);
}, 120_000);

it("draws a world's last edits when it is opened from a list that is older than its last save", async () => {
  vi.stubGlobal("navigator", { locks: new OriginLocks() });
  const { first, second, garden, one } = await gardenKnownToBoth(new IDBFactory());
  expect(await second.editor.newWorld("Elsewhere")).toBe(true);
  await place(first, "ldraw:3811@2", 640, 0);
  const latest = await saved(first, "Garden");
  first.container.get(WORLD_SESSION).dispose();

  expect(await second.editor.openWorld(garden.id)).toBe(true);
  await listed(second, latest);
  const drawn = await second.editor.worldPicture(garden.id);
  expect(partsShown(second, drawn)).toBe(2 * one);
}, 120_000);

it("draws a world's last edits in a tab without Web Locks that comes back to another tab's save", async () => {
  vi.stubGlobal("navigator", {});
  const { first, second, garden, one } = await gardenKnownToBoth(new IDBFactory());
  expect(await second.editor.openWorld(garden.id)).toBe(true);
  await place(first, "ldraw:3811@2", 640, 0);
  const latest = await saved(first, "Garden");

  await second.container.get(WORLD_SESSION).keepStoredWorld();
  const known = second.editor.snapshot().worlds.find(({ id }) => id === garden.id);
  expect(known?.savedAt).toBe(latest.savedAt);
  const drawn = await second.editor.worldPicture(garden.id);
  expect(partsShown(second, drawn)).toBe(2 * one);
}, 120_000);
