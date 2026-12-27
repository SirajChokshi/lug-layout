import {
  ASSET_FETCHER,
  LINK_PROGRESS_SHARE,
  PART_BUNDLE_LOADER,
  type IAssetFetcher,
  type ILinkProgressShare,
  type PartAsset,
  type PartModel,
} from "@brr/catalog";
import { isRot90, rot90Cos, rot90Sin } from "@brr/math";
import {
  SCENE_BACKEND,
  type BackendInfo,
  type BufferMemory,
  INSTANCE_MATRIX_FLOATS,
  isCrossingRampPreviewChunk,
  type ChunkInstances,
  type ISceneBackend,
  type LookSettings,
  type PartPalette,
  type RebaseEvent,
} from "@brr/render";
import { decode, decodedOrThrow, type Decoded } from "@brr/schema/decode";
import type { PlanArchive } from "@brr/schema/plan";
import {
  STARTER_SHELF_FILE,
  StarterShelfV1,
  starterFilePath,
  starterPicturePath,
} from "@brr/schema/starters";
import {
  CREDITS_FILE,
  MANIFEST_FILE,
  WorldShardV3,
  canonicalJson,
  readWorldFiles,
  noteShardEntry,
  shardEntry,
  shardName,
  worldArchiveFiles,
  worldManifest,
  type ImportedFile,
  type WorldArchive,
  type WorldFiles,
  type WorldManifestV2,
  type WorldShardV2,
  type WorldHeader,
  type NoteShardV2,
  isNewerStations,
  type StoredStations,
  type WorldIndexEntry,
  importedSha256,
  parseImportPath,
} from "@brr/schema/world";
import {
  WORLD_REPOSITORY,
  type IWorldRepository,
  type StoredNames,
  type StoredWorld,
  type StoredWorldCheck,
  type WorldChange,
} from "@brr/storage";
import { Container } from "inversify";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import type { IEditor } from "../edit/editor.ts";
import { blueprintId, trackToolId } from "../edit/track-edit-session.ts";
import { toolHints } from "../commands/tool-hints.ts";
import { reasonText } from "../outcomes/reason-text.ts";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { WithFixtureModels } from "../edit/fixture-model.test-support.ts";
import {
  declareOutsideParts,
  starterImporter,
  type OutsidePartFailure,
} from "../import/in-thread-importer.test-support.ts";
import {
  EDITOR,
  EDITOR_CAMERA,
  HOLE_PINS,
  MODEL_IMPORTER,
  NOTICES,
  STARTER_FILES,
  STARTER_WORLDS,
  WORLD_SESSION,
} from "../tokens.ts";
import type { IStarterFiles } from "./starter-files.ts";
import type { IStarterWorlds } from "./starter-worlds.ts";
import {
  declareStarterImports,
  declareStarterOutsideParts,
  recordedOutsideParts,
  STARTER_OUTSIDE_PARTS,
} from "./starter-outside-parts.test-support.ts";
import {
  importedInstances,
  sourceInstances,
  type SourceInstance,
} from "./source-orientation.test-support.ts";
import { MemoryKits } from "../edit/memory-kits.test-support.ts";
import { copiedChunk } from "../edit/copied-chunk.test-support.ts";
import { layoutConfig } from "../layout/layout-module.test-support.ts";

const TRACK_SYSTEM = "ldraw:74746";
const TRACK_ITEM_ID = trackToolId(TRACK_SYSTEM);

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const shippedStartersRoot = new URL("../../../../apps/web/starters/", import.meta.url);
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const RAY_HEIGHT_LDU = 10_000;
const GREEN_BASEPLATE = "ldraw:3811@2";
const LOCOMOTIVE = "omr:10133-1";
const RUN_FROM_X = -800;
const RUN_TO_X = 800;
const RUN_Z = 800;
const DRAG_STEPS = 8;
const SYNTHETIC_BRICK = "brick-2x4";
const LOOP = "loop-and-brick";
const TRAIN_LOOP = "train-loop";
const STATION_STREET = "station-street";
const REST_MS = 200;
const FRAME_MS = 16;
const FIT_ALL_SETTLE_MS = 10_000;
const TRAIN_LOOP_FAR_STRAIGHT = { x: 0, z: -800 };
const MISSING_PART = "missing-part";
const utf8 = new TextEncoder();

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

interface DrawnVehicle {
  readonly model: ChunkInstances;
  readonly posed: boolean;
  readonly yaw: number;
  readonly pitch: number;
  readonly roll: number;
}

class HeadlessBackend implements ISceneBackend {
  readonly chunks = new Map<number, ChunkInstances>();
  readonly vehicles = new Map<number, DrawnVehicle>();
  readonly partIds: string[] = [];
  private aimX = 0;
  private aimZ = 0;
  async init(): Promise<BackendInfo> {
    return {
      requestedApi: "webgl2",
      activeApi: "webgl2",
      adapter: "none",
      backgroundSrgb: 0,
      shadows: false,
      look: NO_LOOK,
    };
  }
  setPalette(palette: PartPalette): void {
    this.partIds.splice(0, this.partIds.length, ...palette.detailed.parts.map((part) => part.id));
  }
  addParts(parts: ReadonlyArray<PartAsset>): void {
    this.partIds.push(...parts.map((part) => part.id));
  }
  setPartMeshes(): void {}
  setFarStuds(): void {}
  setFarModelMesh(): void {}
  setColors(): void {}
  setChunk(key: number, chunk: ChunkInstances): void {
    this.chunks.set(key, copiedChunk(chunk));
  }
  deleteChunk(key: number): void {
    this.chunks.delete(key);
  }
  setNeededMeshListener(): void {}
  setGhost(): void {}
  placeGhost(): void {}
  placeFitGhost(): void {}
  setGhostVerdict(): void {}
  setSelectionBoxes(): void {}
  setHoverBoxes(): void {}
  setMarkers(): void {}
  setTrackEnds(): void {}
  setShadows(): void {}
  setGround(): void {}
  setGuides(): void {}
  setVersionGuides(): void {}
  setNoteShapes(): void {}
  setEnvelope(): void {}
  projectToNdc(): void {}
  setPlanOverlays(): void {}
  setIssueBoxes(): void {}
  aim(x: number, z: number): void {
    this.aimX = x;
    this.aimZ = z;
  }
  rayThrough(_ndcX: number, _ndcY: number, out: Float64Array): void {
    out.set([this.aimX, RAY_HEIGHT_LDU, this.aimZ, 0, -1, 0]);
  }
  rayThroughNdc(_ndc: Float64Array, out: Float64Array): void {
    this.rayThrough(0, 0, out);
  }
  setVehicle(vehicle: number, model: ChunkInstances): void {
    this.vehicles.set(vehicle, { model, posed: false, yaw: 0, pitch: 0, roll: 0 });
  }
  setVehiclePose(
    vehicle: number,
    _x: number,
    _y: number,
    _z: number,
    yaw: number,
    pitch = 0,
    roll = 0,
  ): void {
    const drawn = this.vehicles.get(vehicle);
    if (!drawn) throw new Error(`vehicle ${vehicle} was posed before it was set`);
    this.vehicles.set(vehicle, { model: drawn.model, posed: true, yaw, pitch, roll });
  }
  deleteVehicle(vehicle: number): void {
    this.vehicles.delete(vehicle);
  }
  setView(): void {}
  resize(): void {}
  renderFrame(): void {}
  needsFrame(): boolean {
    return true;
  }
  async waitForGpu(): Promise<void> {}
  bufferMemory(): BufferMemory {
    return { vertexIndexBytes: 0, otherBytes: 0 };
  }
  rebaseLog(): ReadonlyArray<RebaseEvent> {
    return [];
  }
  forceTier(): void {}
  setFarModel(): void {}
}

interface MemoryWorld {
  header: WorldHeader;
  readonly shards: Map<string, WorldShardV2>;
  readonly notes: Map<string, NoteShardV2>;
  stations?: StoredStations | null;
}

const UNWATCHED = (): void => undefined;

class MemoryRepository extends MemoryKits implements IWorldRepository {
  failSaves = false;
  private readonly worlds = new Map<string, MemoryWorld>();
  private readonly deleted = new Set<string>();
  private nextId = 1;

  constructor(private readonly archives: IWorldRepository) {
    super();
  }

  private entry(id: string, world: MemoryWorld): WorldIndexEntry {
    const manifest = worldManifest(world.header, [...world.shards.values()].map(shardEntry));
    return {
      id,
      name: world.header.name,
      placements: manifest.placements,
      track: manifest.track,
      shards: manifest.shards.length,
      savedAt: 0,
    };
  }

  async list(): Promise<ReadonlyArray<WorldIndexEntry>> {
    return [...this.worlds].map(([id, world]) => this.entry(id, world));
  }

  async checkStored(id: string, _imports: Iterable<string>): Promise<StoredWorldCheck> {
    const stored = this.worlds.has(id);
    return { listed: stored, manifest: stored, missingImports: [] };
  }

  watchStored(): () => void {
    return UNWATCHED;
  }

  async create(
    header: WorldHeader,
    shards: ReadonlyArray<WorldShardV2>,
    notes: ReadonlyArray<NoteShardV2>,
    stations: StoredStations | null = null,
  ): Promise<WorldIndexEntry> {
    const id = `world-${this.nextId++}`;
    this.worlds.set(id, { header, shards: new Map(), notes: new Map() });
    return this.save(id, {
      header,
      put: shards,
      drop: [],
      putNotes: notes,
      dropNotes: [],
      stations,
    });
  }

  async restore(
    id: string,
    header: WorldHeader,
    shards: ReadonlyArray<WorldShardV2>,
    notes: ReadonlyArray<NoteShardV2>,
    stations: StoredStations | null = null,
  ): Promise<WorldIndexEntry> {
    this.worlds.set(id, { header, shards: new Map(), notes: new Map() });
    this.deleted.delete(id);
    return this.save(id, {
      header,
      put: shards,
      drop: [],
      putNotes: notes,
      dropNotes: [],
      stations,
    });
  }

  async read(id: string): Promise<Decoded<StoredWorld>> {
    const world = this.worlds.get(id);
    if (!world) return { ok: false, issues: [{ path: id, message: "is not stored" }] };
    const shards = [...world.shards.values()];
    const notes = [...world.notes.values()];
    const manifest = worldManifest(world.header, shards.map(shardEntry), notes.map(noteShardEntry));
    return {
      ok: true,
      value: {
        id,
        manifest,
        shards,
        notes,
        ...(world.stations ? { stations: world.stations } : {}),
      },
    };
  }

  async save(id: string, change: WorldChange): Promise<WorldIndexEntry> {
    if (this.failSaves) throw new DOMException("", "QuotaExceededError");
    const world: MemoryWorld = this.worlds.get(id) ?? {
      header: change.header,
      shards: new Map(),
      notes: new Map(),
    };
    world.header = change.header;
    for (const superChunk of change.drop) world.shards.delete(shardName(superChunk));
    for (const shard of change.put) world.shards.set(shardName(shard.superChunk), shard);
    for (const superChunk of change.dropNotes) world.notes.delete(shardName(superChunk));
    for (const shard of change.putNotes) world.notes.set(shardName(shard.superChunk), shard);
    if (change.stations !== undefined && !isNewerStations(world.stations))
      world.stations = change.stations;
    this.worlds.set(id, world);
    return this.entry(id, world);
  }

  async remove(id: string): Promise<void> {
    this.worlds.delete(id);
  }

  async tombstone(id: string): Promise<void> {
    this.deleted.add(id);
  }

  async tombstoned(id: string): Promise<boolean> {
    return this.deleted.has(id);
  }

  async untombstone(id: string): Promise<void> {
    this.deleted.delete(id);
  }

  async shardFiles(): Promise<never[]> {
    return [];
  }

  packArchive(archive: WorldArchive): Uint8Array {
    return this.archives.packArchive(archive);
  }

  readArchive(bytes: Uint8Array): Promise<Decoded<WorldArchive>> {
    return this.archives.readArchive(bytes);
  }

  readWorldFiles(files: ReadonlyMap<string, Uint8Array>): Promise<Decoded<WorldFiles>> {
    return this.archives.readWorldFiles(files);
  }

  packPlanArchive(archive: PlanArchive): Uint8Array {
    return this.archives.packPlanArchive(archive);
  }

  readPlanArchive(bytes: Uint8Array): Promise<Decoded<PlanArchive>> {
    return this.archives.readPlanArchive(bytes);
  }

  async putImportedFiles(): Promise<void> {}

  async importedFile(): Promise<ImportedFile | undefined> {
    return undefined;
  }

  async importNames(): Promise<StoredNames> {
    return { stored: new Map(), taken: new Map() };
  }
}

class MemoryStarterFiles implements IStarterFiles {
  constructor(
    private readonly files: ReadonlyMap<string, Uint8Array>,
    private readonly undownloadable: ReadonlySet<string>,
  ) {}

  paths(): ReadonlyArray<string> {
    return [...this.files.keys()];
  }

  async read(path: string): Promise<Uint8Array> {
    if (this.undownloadable.has(path)) throw new TypeError("Failed to fetch");
    const bytes = this.files.get(path);
    if (!bytes) throw new Error(`no starter file ${path}`);
    return bytes;
  }

  url(path: string): string | null {
    return this.files.has(path) ? `memory:${path}` : null;
  }
}

const silentPeers: ILinkProgressShare = { share: () => undefined, listen: () => undefined };

async function startEditor(
  starterFiles: ReadonlyMap<string, Uint8Array>,
  undownloadable: ReadonlySet<string> = new Set(),
  recordFailure: OutsidePartFailure | null = null,
  starterFileUrls: ReadonlyMap<string, string> | null = null,
) {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const backend = new HeadlessBackend();
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "disclaimer",
      ...(await layoutConfig()),
      ...(starterFileUrls === null ? {} : { starterFileUrls }),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  const shipped = container.get(PART_BUNDLE_LOADER);
  const loader = new WithFixtureModels(shipped, [SYNTHETIC_BRICK]);
  container.rebind(PART_BUNDLE_LOADER).toConstantValue(loader);
  const importer = starterImporter(loader, {
    read: (partId) => loader.readPartConnectors(STANDARD, partId),
  });
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(recordFailure === null ? importer : importer.recordingFailures(recordFailure));
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const repository = new MemoryRepository(container.get(WORLD_REPOSITORY));
  container.rebind(WORLD_REPOSITORY).toConstantValue(repository);
  if (starterFileUrls === null) {
    container
      .rebind(STARTER_FILES)
      .toConstantValue(new MemoryStarterFiles(starterFiles, undownloadable));
  } else {
    container.rebind(LINK_PROGRESS_SHARE).toConstantValue(silentPeers);
  }
  const starters = container.get(STARTER_WORLDS);
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  await container.get(HOLE_PINS).start();
  return { container, editor, backend, repository, starters };
}

function placed(editor: IEditor): ReadonlyArray<string> {
  const { refs, placements } = editor.dump();
  return placements.refId
    .map(
      (refId, i) =>
        `${refs[refId] ?? refId} ${placements.x[i]},${placements.z[i]} y${placements.yPlates[i]} r${placements.rot[i]}`,
    )
    .toSorted();
}

interface AuthoredWorld {
  readonly files: ReadonlyMap<string, Uint8Array>;
  readonly placed: ReadonlyArray<string>;
  readonly trackPieces: number;
  readonly openEnds: number;
  readonly trains: ReadonlyArray<string>;
}

function trainsOf(editor: IEditor): ReadonlyArray<string> {
  return editor.snapshot().trains.map((train) => `${train.item} on rails ${train.onRails}`);
}

async function exportedFiles(
  editor: IEditor,
  repository: IWorldRepository,
): Promise<ReadonlyMap<string, Uint8Array>> {
  const archive = await repository.readArchive((await editor.exportWorld()).bytes);
  if (!archive.ok) throw new Error("the exported world can't be read back");
  return new Map(
    worldArchiveFiles(archive.value)
      .filter((file) => file.name !== CREDITS_FILE)
      .map((file) => [file.name, utf8.encode(file.text)]),
  );
}

async function authorLoopAndBrick(): Promise<AuthoredWorld> {
  const { editor, backend, repository } = await startEditor(new Map());
  expect(await editor.newWorld("Loop and brick")).toBe(true);
  const click = async (item: string, x: number, z: number) => {
    await chosen(editor, item);
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
  };
  await click(GREEN_BASEPLATE, 0, 0);
  await click(`generated:${SYNTHETIC_BRICK}`, 0, 0);
  await chosen(editor, TRACK_ITEM_ID);
  backend.aim(RUN_FROM_X, RUN_Z);
  editor.dragStart(0, 0);
  for (let step = 1; step <= DRAG_STEPS; step++) {
    backend.aim(RUN_FROM_X + ((RUN_TO_X - RUN_FROM_X) * step) / DRAG_STEPS, RUN_Z);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
  await click(LOCOMOTIVE, 0, RUN_Z);
  await chosen(editor, null);
  const { track } = editor.snapshot();
  return {
    files: await exportedFiles(editor, repository),
    placed: placed(editor),
    trackPieces: track?.pieces ?? 0,
    openEnds: track?.openEnds ?? 0,
    trains: trainsOf(editor),
  };
}

function withMissingPart(files: ReadonlyMap<string, Uint8Array>): ReadonlyMap<string, Uint8Array> {
  const decoder = new TextDecoder();
  return new Map(
    [...files].map(([name, bytes]) => {
      if (!name.startsWith("shards/")) return [name, bytes];
      const shard = decodedOrThrow(
        decode(WorldShardV3, JSON.parse(decoder.decode(bytes)), name),
        "the exported shard is invalid",
      );
      const placements = shard.placements.map((p) =>
        p.ref === "ldraw:3811" ? { ...p, ref: "ldraw:99999" } : p,
      );
      return [name, utf8.encode(canonicalJson({ ...shard, placements }))];
    }),
  );
}

function shelfFiles(
  shelf: StarterShelfV1,
  worlds: ReadonlyMap<string, ReadonlyMap<string, Uint8Array>>,
): ReadonlyMap<string, Uint8Array> {
  const files = new Map<string, Uint8Array>([
    [STARTER_SHELF_FILE, utf8.encode(JSON.stringify(shelf))],
  ]);
  for (const [world, worldFiles] of worlds) {
    for (const [name, bytes] of worldFiles) files.set(starterFilePath(world, name), bytes);
  }
  return files;
}

let authored: AuthoredWorld;
let starterFiles: ReadonlyMap<string, Uint8Array>;

beforeAll(async () => {
  authored = await authorLoopAndBrick();
  starterFiles = shelfFiles(
    {
      starters: [
        {
          world: LOOP,
          summary: "A train on a run of track beside a baseplate with a brick on it.",
        },
        { world: MISSING_PART, summary: "The same world, but its baseplate isn't a real part." },
      ],
    },
    new Map([
      [LOOP, authored.files],
      [MISSING_PART, withMissingPart(authored.files)],
    ]),
  );
  starterFiles = new Map([...starterFiles, [starterPicturePath(LOOP), new Uint8Array([1, 2, 3])]]);
  vi.unstubAllGlobals();
}, 120_000);

afterEach(() => {
  vi.unstubAllGlobals();
});

function unloadedWarning(editor: IEditor): string | null {
  const { unloadedParts } = editor.snapshot();
  return unloadedParts === null ? null : reasonText(unloadedParts);
}

it("offers the shelf's starters on a fresh profile and opens one as a new world in place of the profile's untouched empty World 1, holding exactly the exported world, a synthetic brick model, drawn track and a train standing on it included", async () => {
  const { editor, repository, starters } = await startEditor(starterFiles);
  await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
  const offered = starters.view();

  const opened = await starters.open(LOOP);
  const { world, track } = editor.snapshot();

  expect(authored.placed.some((line) => line.startsWith(`generated:${SYNTHETIC_BRICK} `))).toBe(
    true,
  );
  expect(authored.trackPieces).toBeGreaterThan(0);
  expect(authored.trains).toEqual([`${LOCOMOTIVE} on rails true`]);
  expect({ open: offered.open, starters: offered.starters }).toEqual({
    open: true,
    starters: [
      {
        id: LOOP,
        name: "Loop and brick",
        summary: "A train on a run of track beside a baseplate with a brick on it.",
        placements: authored.placed.length + authored.trains.length,
        track: authored.trackPieces,
        picture: `memory:${starterPicturePath(LOOP)}`,
      },
      {
        id: MISSING_PART,
        name: "Loop and brick",
        summary: "The same world, but its baseplate isn't a real part.",
        placements: authored.placed.length + authored.trains.length,
        track: authored.trackPieces,
        picture: null,
      },
    ],
  });
  expect({
    opened,
    welcome: starters.view().open,
    world: world?.name,
    stored: (await repository.list()).map((entry) => entry.name).toSorted(),
    placed: placed(editor),
    trackPieces: track?.pieces,
    openEnds: track?.openEnds,
    trains: trainsOf(editor),
  }).toEqual({
    opened: true,
    welcome: false,
    world: "Loop and brick",
    stored: ["Loop and brick"],
    placed: authored.placed,
    trackPieces: authored.trackPieces,
    openEnds: authored.openEnds,
    trains: authored.trains,
  });
}, 120_000);

it("keeps the welcome card up, showing the starter opening, until the starter's world is open and framed, not from the moment its world first shows", async () => {
  const { editor, starters } = await startEditor(starterFiles);
  await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
  const cardWhileOpening: boolean[] = [];
  const stop = editor.subscribe(() => {
    if (editor.snapshot().world?.name !== "Loop and brick") return;
    if (starters.view().opening !== null) cardWhileOpening.push(starters.view().open);
  });

  const opened = await starters.open(LOOP);
  stop();

  expect({
    opened,
    cardWhileItsWorldShowed: [...new Set(cardWhileOpening)],
    cardOnceOpened: starters.view().open,
  }).toEqual({ opened: true, cardWhileItsWorldShowed: [true], cardOnceOpened: false });
}, 120_000);

it("opens a starter already framed as Fit all, so the view the card uncovers is the one Fit all settles on", async () => {
  const { container, editor, starters } = await startEditor(starterFiles);
  await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
  const camera = container.get(EDITOR_CAMERA);
  const home = camera.savedView();
  const seen: Array<{ view: ReturnType<typeof camera.savedView>; still: boolean }> = [];
  const stop = editor.subscribe(() => {
    if (editor.snapshot().world?.name !== "Loop and brick") return;
    seen.push({ view: camera.savedView(), still: camera.glideSettled() });
  });

  const opened = await starters.open(LOOP);
  stop();
  const uncovered = { view: camera.savedView(), still: camera.glideSettled() };
  camera.fitAll();
  for (let nowMs = 0; !camera.glideSettled() && nowMs < FIT_ALL_SETTLE_MS; nowMs += FRAME_MS) {
    camera.frame(nowMs);
  }

  const fitted = camera.savedView();
  expect({ opened, ...uncovered }).toEqual({ opened: true, view: fitted, still: true });
  expect(fitted).not.toEqual(home);
  expect(seen.length).toBeGreaterThan(0);
  expect(seen).toEqual(seen.map(() => ({ view: fitted, still: true })));
}, 120_000);

it("asks for the model compiler when a starter is picked, before the starter's files arrive, and not while the card only shows", async () => {
  const manifest = starterFilePath(LOOP, MANIFEST_FILE);
  const { container, starters } = await startEditor(starterFiles);
  const warmCompiler = vi.spyOn(container.get(MODEL_IMPORTER), "warmCompiler");
  await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
  const whileShown = warmCompiler.mock.calls.length;
  const arrives = Promise.withResolvers<Uint8Array>();
  const files = container.get(STARTER_FILES);
  const read = files.read.bind(files);
  vi.spyOn(files, "read").mockImplementation((path) =>
    path === manifest ? arrives.promise : read(path),
  );

  const opening = starters.open(LOOP);
  const beforeFiles = [...warmCompiler.mock.calls];
  arrives.resolve(await read(manifest));

  expect(await opening).toBe(true);
  expect({ whileShown, beforeFiles }).toEqual({ whileShown: 0, beforeFiles: [["packed"]] });
}, 120_000);

async function pointedAtStarters() {
  const files = await shippedStarterFiles();
  const { container, editor, starters } = await startEditor(files);
  await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
  const importer = container.get(MODEL_IMPORTER);
  const prefetchRecords = vi.spyOn(importer, "prefetchRecords");
  const prepareWorldFiles = vi.spyOn(container.get(WORLD_SESSION), "prepareWorldFiles");
  const read = vi.spyOn(container.get(STARTER_FILES), "read");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  return {
    container,
    editor,
    starters,
    importer,
    prepareWorldFiles,
    read,
    holdFirstRead: () => {
      const arrives = Promise.withResolvers<Uint8Array>();
      read.mockReturnValueOnce(arrives.promise);
      return () => {
        const held = files.get(read.mock.calls[0]?.[0] ?? "");
        if (held === undefined) throw new Error("no starter file was asked for");
        arrives.resolve(held);
      };
    },
    carried: (starter: string) =>
      starterContents(files, starter)
        .imports.map(({ name }) => name)
        .toSorted(),
    downloaded: () =>
      prefetchRecords.mock.calls.map(([models]) => models.map(({ name }) => name).toSorted()),
  };
}

it("downloads a starter's model records and the official sets' names once while its card is pointed at, without opening it", async () => {
  const { container, editor, starters, importer, read, carried, downloaded } =
    await pointedAtStarters();
  const warmCompiler = vi.spyOn(importer, "warmCompiler");
  const loadOmrSets = vi.spyOn(container.get(PART_BUNDLE_LOADER), "loadOmrSets");
  const world = editor.snapshot().world?.id;

  starters.prepare(TRAIN_LOOP);
  await vi.waitFor(() => expect(downloaded()).toHaveLength(1));
  const readOnce = read.mock.calls.length;
  starters.cancelPrepare();
  starters.prepare(TRAIN_LOOP);
  await vi.advanceTimersByTimeAsync(REST_MS);

  expect(carried(TRAIN_LOOP).length).toBeGreaterThan(0);
  expect({
    compiler: warmCompiler.mock.calls,
    records: downloaded(),
    sets: loadOmrSets.mock.calls,
    readAgain: read.mock.calls.length - readOnce,
    opening: starters.view().opening,
    world: editor.snapshot().world?.id,
  }).toEqual({
    compiler: [["packed"]],
    records: [carried(TRAIN_LOOP)],
    sets: [["standard"]],
    readAgain: 0,
    opening: null,
    world,
  });
}, 120_000);

it("downloads nothing of a starter whose card the pointer only passes over", async () => {
  const { starters, read, carried, downloaded } = await pointedAtStarters();

  starters.prepare(STATION_STREET);
  starters.cancelPrepare();
  await vi.advanceTimersByTimeAsync(REST_MS);
  const afterLeaving = read.mock.calls.length;
  starters.prepare(STATION_STREET);
  starters.prepare(TRAIN_LOOP);
  await vi.waitFor(() => expect(downloaded()).toHaveLength(1));

  expect(afterLeaving).toBe(0);
  expect(read.mock.calls.filter(([path]) => path.startsWith(STATION_STREET))).toEqual([]);
  expect(downloaded()).toEqual([carried(TRAIN_LOOP)]);
}, 120_000);

it.each([
  ["the pointer moves on", (starters: IStarterWorlds) => starters.cancelPrepare()],
  ["the card is closed", (starters: IStarterWorlds) => starters.dismiss()],
])(
  "doesn't download a starter's model records when %s before its files arrive",
  async (_, leave) => {
    const { starters, prepareWorldFiles, holdFirstRead } = await pointedAtStarters();
    const arrive = holdFirstRead();

    starters.prepare(STATION_STREET);
    await vi.advanceTimersByTimeAsync(REST_MS);
    leave(starters);
    arrive();
    await vi.advanceTimersByTimeAsync(REST_MS);

    expect(prepareWorldFiles).not.toHaveBeenCalled();
  },
  120_000,
);

it("doesn't download a starter's model records when another starter is opened before its files arrive", async () => {
  await declareStarterOutsideParts(TRAIN_LOOP);
  const { starters, prepareWorldFiles, holdFirstRead, carried, downloaded } =
    await pointedAtStarters();
  const arrive = holdFirstRead();

  starters.prepare(STATION_STREET);
  await vi.advanceTimersByTimeAsync(REST_MS);
  const opening = starters.open(TRAIN_LOOP);
  arrive();
  vi.useRealTimers();

  expect(await opening).toBe(true);
  expect(prepareWorldFiles).not.toHaveBeenCalled();
  expect(downloaded()).toEqual([carried(TRAIN_LOOP)]);
}, 120_000);

it("downloads nothing of a starter that is pointed at while another one opens", async () => {
  await declareStarterOutsideParts(TRAIN_LOOP);
  const { starters, read, holdFirstRead, carried, downloaded } = await pointedAtStarters();
  const arrive = holdFirstRead();

  const opening = starters.open(TRAIN_LOOP);
  starters.prepare(STATION_STREET);
  await vi.advanceTimersByTimeAsync(REST_MS);
  arrive();
  vi.useRealTimers();

  expect(await opening).toBe(true);
  expect(read.mock.calls.filter(([path]) => path.startsWith(STATION_STREET))).toEqual([]);
  expect(downloaded()).toEqual([carried(TRAIN_LOOP)]);
}, 120_000);

it("downloads a starter's model records the next time its card is pointed at after its files couldn't be read, and says nothing about the failed try", async () => {
  const { starters, read, carried, downloaded } = await pointedAtStarters();
  read.mockRejectedValueOnce(new TypeError("Failed to fetch"));

  starters.prepare(TRAIN_LOOP);
  await vi.advanceTimersByTimeAsync(REST_MS);
  const afterFailure = { downloaded: downloaded(), error: starters.view().error };
  starters.cancelPrepare();
  starters.prepare(TRAIN_LOOP);
  await vi.waitFor(() => expect(downloaded()).toHaveLength(1));

  expect(afterFailure).toEqual({ downloaded: [], error: null });
  expect(downloaded()).toEqual([carried(TRAIN_LOOP)]);
}, 120_000);

it("opens a starter that places a part the bundle doesn't carry without that placement, and says which one it couldn't load", async () => {
  const { editor, repository, starters } = await startEditor(starterFiles);
  await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));

  const opened = await starters.open(MISSING_PART);

  expect({
    opened,
    welcome: starters.view().open,
    world: editor.snapshot().world?.name,
    stored: (await repository.list()).map((entry) => entry.name).toSorted(),
    placed: placed(editor),
    note: unloadedWarning(editor),
  }).toEqual({
    opened: true,
    welcome: false,
    world: "Loop and brick",
    stored: ["Loop and brick"],
    placed: authored.placed.filter((placement) => !placement.startsWith(`${GREEN_BASEPLATE} `)),
    note: "1 placement couldn't be loaded: 99999 in Green. It's kept in the world file but not drawn or counted.",
  });
}, 120_000);

it("says only that a starter is opening and then that it opened, by the starter's name", async () => {
  const { container, starters } = await startEditor(starterFiles);
  await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
  const notices = container.get(NOTICES);
  const said = new Map<number, string>();
  notices.subscribe(() => {
    for (const { id, text } of notices.notices()) said.set(id, text);
  });

  const opened = await starters.open(LOOP);

  expect({ opened, said: [...said.values()] }).toEqual({
    opened: true,
    said: ['Opening "Loop and brick"…', 'Opened starter world "Loop and brick"'],
  });
}, 120_000);

function holdDownloads(container: Container): () => void {
  const files = container.get(STARTER_FILES);
  const read = files.read.bind(files);
  const held = Promise.withResolvers<void>();
  vi.spyOn(files, "read").mockImplementation(async (path) => {
    await held.promise;
    return read(path);
  });
  return held.resolve;
}

type Started = Awaited<ReturnType<typeof startEditor>>;

type LeaveCard = (starters: Started["starters"], editor: IEditor) => Promise<unknown>;

const closeCard: LeaveCard = async (starters) => starters.dismiss();

it.each<[string, LeaveCard, boolean, string]>([
  ["the card is closed before its download arrives", closeCard, false, "World 1"],
  ["the card is closed before its download fails", closeCard, true, "World 1"],
  [
    "another world is made before its download arrives",
    (_starters, editor) => editor.newWorld("Blank"),
    false,
    "Blank",
  ],
])(
  "opens no starter and reports nothing when %s, and no longer shows it as opening",
  async (_left, leave, fails, world) => {
    const unreachable = new Set<string>();
    const { editor, starters, container } = await startEditor(starterFiles, unreachable);
    await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
    const release = holdDownloads(container);
    if (fails) unreachable.add(starterFilePath(LOOP, MANIFEST_FILE));

    const opening = starters.open(LOOP);
    const whileDownloading = starters.view().opening;
    await leave(starters, editor);
    starters.show();
    const askedAgain = starters.view().opening;
    release();
    const opened = await opening;
    const card = starters.view();

    expect({
      opening: [whileDownloading, askedAgain, card.opening],
      opened,
      card: { open: card.open, error: card.error },
      world: editor.snapshot().world?.name,
      placed: placed(editor),
    }).toEqual({
      opening: [LOOP, null, null],
      opened: false,
      card: { open: true, error: null },
      world,
      placed: [],
    });
  },
  120_000,
);

it("opens a starter once when it's picked again while the download a closed card left behind still runs", async () => {
  const { editor, repository, starters, container } = await startEditor(starterFiles);
  await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
  const release = holdDownloads(container);

  const first = starters.open(LOOP);
  starters.dismiss();
  starters.show();
  const second = starters.open(LOOP);
  release();

  expect({
    opened: [await first, await second],
    opening: starters.view().opening,
    world: editor.snapshot().world?.name,
    stored: (await repository.list()).map((entry) => entry.name),
  }).toEqual({
    opened: [false, true],
    opening: null,
    world: "Loop and brick",
    stored: ["Loop and brick"],
  });
}, 120_000);

it("forgets the starter that unsaved edits refused once the starters are asked for again or another world opens", async () => {
  const { editor, backend, repository, starters } = await startEditor(starterFiles);
  await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
  repository.failSaves = true;
  editor.setAllowThirdParty(true);
  await vi.waitFor(() => expect(editor.snapshot().world?.save).toBe("failed"));
  const said = () => {
    const { open, error, blockedByUnsaved } = starters.view();
    return { open, error: error !== null, discard: blockedByUnsaved };
  };

  await starters.open(LOOP);
  const refused = said();
  await chosen(editor, GREEN_BASEPLATE);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const closedByModel = starters.view().open;
  starters.show();
  const askedAgain = said();
  await starters.open(LOOP);
  const refusedAgain = said();
  repository.failSaves = false;
  expect(await editor.newWorld("Blank")).toBe(true);
  const otherWorld = {
    error: starters.view().error,
    discard: starters.view().blockedByUnsaved,
  };
  starters.show();
  const otherWorldAsked = said();

  const refusal = { open: true, error: true, discard: { starter: LOOP, world: "World 1" } };
  const nothing = { open: true, error: false, discard: null };
  expect({ refused, closedByModel, askedAgain, refusedAgain, otherWorld, otherWorldAsked }).toEqual(
    {
      refused: refusal,
      closedByModel: false,
      askedAgain: nothing,
      refusedAgain: refusal,
      otherWorld: { error: null, discard: null },
      otherWorldAsked: nothing,
    },
  );
}, 120_000);

it("reads the starter list again for the next empty world after its first read failed", async () => {
  const unreachable = new Set([STARTER_SHELF_FILE]);
  const { editor, starters } = await startEditor(starterFiles, unreachable);
  await vi.waitFor(() => expect(starters.view().shelf).toBe("failed"));
  starters.dismiss();
  unreachable.clear();

  expect(await editor.newWorld("Blank")).toBe(true);
  expect(starters.view().error).toBeNull();
  expect(starters.view().shelf).not.toBe("failed");
  starters.show();

  await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
  expect({ open: starters.view().open, error: starters.view().error }).toEqual({
    open: true,
    error: null,
  });
  expect(starters.view().starters.map(({ id }) => id)).toContain(LOOP);
}, 120_000);

it.each<[string, boolean, { opened: boolean; world: string }]>([
  ["opens the starter they refused", false, { opened: true, world: "Loop and brick" }],
  [
    "opens no starter when the card is closed before they're discarded",
    true,
    { opened: false, world: "World 1" },
  ],
])(
  "discards the unsaved edits and %s",
  async (_then, closes, outcome) => {
    const { editor, repository, starters } = await startEditor(starterFiles);
    await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
    repository.failSaves = true;
    editor.setAllowThirdParty(true);
    await vi.waitFor(() => expect(editor.snapshot().world?.save).toBe("failed"));
    await starters.open(LOOP);
    const refused = starters.view().blockedByUnsaved;
    repository.failSaves = false;

    const discarding = starters.discardUnsavedAndOpen();
    if (closes) starters.dismiss();
    const opened = await discarding;

    expect({
      refused,
      card: starters.view().open,
      unsaved: editor.snapshot().unsavedEdits,
      opened,
      world: editor.snapshot().world?.name,
    }).toEqual({
      refused: { starter: LOOP, world: "World 1" },
      card: false,
      unsaved: false,
      ...outcome,
    });
  },
  120_000,
);

type WorldOneEdit = (editor: IEditor, backend: HeadlessBackend) => Promise<void>;

it.each<[string, WorldOneEdit, (stored: StoredWorld) => unknown, unknown]>([
  [
    "a baseplate placed on it",
    async (editor, backend) => {
      await chosen(editor, GREEN_BASEPLATE);
      backend.aim(0, 0);
      editor.pointerMove(0, 0);
      editor.click(0, 0, 0);
      await chosen(editor, null);
    },
    ({ manifest }) => manifest.placements,
    1,
  ],
  [
    "only third-party track turned on",
    async (editor) => editor.setAllowThirdParty(true),
    ({ manifest }) => manifest.allowThirdParty,
    true,
  ],
])(
  "keeps a fresh profile's World 1 with %s, stored as it was, when a starter opens from the shelf, and opens the starter as a world of its own",
  async (_edit, edit, editOf, edited) => {
    const { editor, backend, repository, starters } = await startEditor(starterFiles);
    await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
    const first = editor.snapshot().world?.id ?? "";
    await edit(editor, backend);
    await vi.waitFor(() =>
      expect(editor.snapshot()).toMatchObject({ unsavedEdits: false, world: { save: "saved" } }),
    );
    const before = await repository.read(first);
    if (!before.ok) throw new Error("the edited World 1 isn't stored");

    starters.show();
    const opened = await starters.open(LOOP);
    const after = await repository.read(first);

    expect({
      opened,
      welcome: starters.view().open,
      world: editor.snapshot().world?.name,
      placed: placed(editor),
      stored: (await repository.list()).map((entry) => entry.name).toSorted(),
      worldOne: after.ok ? after.value : after.issues,
      edit: after.ok ? editOf(after.value) : null,
    }).toEqual({
      opened: true,
      welcome: false,
      world: "Loop and brick",
      placed: authored.placed,
      stored: ["Loop and brick", "World 1"],
      worldOne: before.value,
      edit: edited,
    });
  },
  120_000,
);

it("offers the starters on the fresh profile's empty world, not again after Start empty, on a new empty world or for a world with models, and whenever asked", async () => {
  const { editor, starters } = await startEditor(starterFiles);
  const states: Array<readonly [string, boolean]> = [["fresh profile", starters.view().open]];
  starters.dismiss();
  states.push(["start empty", starters.view().open]);
  await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
  expect(await starters.open(LOOP)).toBe(true);
  const loop = editor.snapshot().world?.id;
  states.push(["starter opened", starters.view().open]);
  expect(await editor.newWorld("Blank")).toBe(true);
  states.push(["new world", starters.view().open]);
  if (!loop) throw new Error("the starter world has no id");
  expect(await editor.openWorld(loop)).toBe(true);
  states.push(["world with models", starters.view().open]);
  starters.show();
  states.push(["asked", starters.view().open]);

  expect(states).toEqual([
    ["fresh profile", true],
    ["start empty", false],
    ["starter opened", false],
    ["new world", false],
    ["world with models", false],
    ["asked", true],
  ]);
}, 120_000);

it("reads the starter list again when asked for after its first read failed", async () => {
  const unreachable = new Set([STARTER_SHELF_FILE]);
  const { starters } = await startEditor(starterFiles, unreachable);
  await vi.waitFor(() => expect(starters.view().shelf).toBe("failed"));
  starters.dismiss();
  unreachable.clear();

  starters.show();

  await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
  expect(starters.view().error).toBeNull();
  expect(starters.view().starters.map(({ id }) => id)).toContain(LOOP);
}, 120_000);

it("doesn't offer the starters over a world whose only model couldn't be loaded", async () => {
  const { container, editor, backend, repository, starters } = await startEditor(starterFiles);
  starters.dismiss();
  await chosen(editor, GREEN_BASEPLATE);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await chosen(editor, null);
  const files = withMissingPart(await exportedFiles(editor, repository));

  const opened = await container.get(WORLD_SESSION).importWorldFiles(files, "Loop and brick");
  const { placements, readOnly, unloaded } = editor.snapshot();

  expect({
    opened,
    placements,
    readOnly,
    notLoaded: unloaded.length,
    offered: starters.view().open,
  }).toEqual({
    opened: "done",
    placements: 0,
    readOnly: false,
    notLoaded: 1,
    offered: false,
  });
}, 120_000);

it("offers to discard unsaved edits and open only for a starter the unsaved edits refuse, not for one that fails to download", async () => {
  const downloadFails = "download-fails";
  const [shard] = [...authored.files.keys()].filter((name) => name !== MANIFEST_FILE);
  const files = shelfFiles(
    {
      starters: [
        {
          world: LOOP,
          summary: "A train on a run of track beside a baseplate with a brick on it.",
        },
        { world: downloadFails, summary: "The same world, but a file of it can't be downloaded." },
      ],
    },
    new Map([
      [LOOP, authored.files],
      [downloadFails, authored.files],
    ]),
  );
  const { editor, backend, repository, starters } = await startEditor(
    files,
    new Set([starterFilePath(downloadFails, shard ?? "")]),
  );
  await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
  repository.failSaves = true;
  await chosen(editor, GREEN_BASEPLATE);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await vi.waitFor(() => expect(editor.snapshot().world?.save).toBe("failed"));

  const downloaded = await starters.open(downloadFails);
  const afterDownload = starters.view();
  const opened = await starters.open(LOOP);
  const afterRefusal = starters.view();

  expect({
    downloaded,
    error: afterDownload.error,
    discard: afterDownload.blockedByUnsaved,
  }).toEqual({
    downloaded: false,
    error: "the connection failed; check it and try again",
    discard: null,
  });
  expect({ opened, discard: afterRefusal.blockedByUnsaved }).toEqual({
    opened: false,
    discard: { starter: LOOP, world: "World 1" },
  });
  expect({ unsaved: editor.snapshot().unsavedEdits, placed: placed(editor) }).toEqual({
    unsaved: true,
    placed: [`${GREEN_BASEPLATE} 0,0 y0 r0`],
  });
}, 120_000);

const STARTER_ORIGIN = "https://app.test/starters/";
const SILENCE_LIMIT_MS = 55_000;

function serveStarterFiles(
  files: ReadonlyMap<string, Uint8Array>,
  unanswered: ReadonlySet<string>,
): void {
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    const path = url.slice(STARTER_ORIGIN.length);
    const bytes = files.get(path);
    if (!url.startsWith(STARTER_ORIGIN) || bytes === undefined) {
      return Promise.reject(new TypeError("Failed to fetch"));
    }
    if (!unanswered.has(path)) return Promise.resolve(new Response(bytes.slice()));
    return new Promise<Response>((_answer, refuse) => {
      init?.signal?.addEventListener("abort", () =>
        refuse(new DOMException("aborted", "AbortError")),
      );
    });
  });
}

it("gives up on a starter when one of its files gets no answer for 55 s, says the download stopped and stops being busy, and opens the starter when it's picked again", async () => {
  onTestFinished(() => void vi.useRealTimers());
  const [shard] = [...authored.files.keys()].filter((name) => name !== MANIFEST_FILE);
  const unanswered = new Set<string>();
  serveStarterFiles(starterFiles, unanswered);
  const { editor, starters } = await startEditor(
    new Map(),
    new Set(),
    null,
    new Map([...starterFiles.keys()].map((path) => [path, `${STARTER_ORIGIN}${path}`])),
  );
  await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
  const silentFile = starterFilePath(LOOP, shard ?? "");
  unanswered.add(silentFile);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });

  void starters.open(LOOP);
  await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS - 1);
  const waiting = starters.view();
  await vi.advanceTimersByTimeAsync(1);
  const givenUp = starters.view();
  vi.useRealTimers();
  unanswered.clear();
  const pickedAgain = await starters.open(LOOP);

  expect({ opening: waiting.opening, error: waiting.error }).toEqual({
    opening: LOOP,
    error: null,
  });
  expect({ opening: givenUp.opening, error: givenUp.error }).toEqual({
    opening: null,
    error: "the download stopped; check your connection and try again",
  });
  expect({ pickedAgain, placed: placed(editor) }).toEqual({
    pickedAgain: true,
    placed: authored.placed,
  });
}, 120_000);

it("reads a starter list that couldn't be read again when the starters are asked for, and offers them", async () => {
  const undownloadable = new Set([STARTER_SHELF_FILE]);
  const { starters } = await startEditor(starterFiles, undownloadable);
  await vi.waitFor(() => expect(starters.view().shelf).toBe("failed"));
  const failed = starters.view();
  undownloadable.clear();

  starters.show();
  await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));

  expect({ error: failed.error, starters: failed.starters }).toEqual({
    error: "the connection failed; check it and try again",
    starters: [],
  });
  expect({
    error: starters.view().error,
    starters: starters.view().starters.map((starter) => starter.id),
  }).toEqual({ error: null, starters: [LOOP, MISSING_PART] });
}, 120_000);

const AXES = 3;
const ROW_FLOATS = 4;
const IDENTITY_ORIENTATION: Orientation = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const REPRESENTATION_ERROR = 1e-6;
const LISTED_MISMATCHES = 5;
const PART_REF = /^ldraw:/u;
const OMR_REF = /^omr:(?<name>.+)$/u;
const STANDARD = "standard";

type Orientation = ReadonlyArray<number>;

interface StarterOrientations {
  readonly world: string;
  readonly missing: ReadonlyArray<string>;
  readonly unexpected: ReadonlyArray<string>;
  readonly drawn: ReadonlyArray<number>;
  readonly sources: number;
  readonly unposed: number;
}

interface ModelSource {
  readonly partIds: ReadonlyArray<string>;
  readonly model: PartModel;
  readonly source: ReadonlyArray<SourceInstance>;
  readonly placedSource: ReadonlyArray<SourceInstance>;
}

interface RigidBodySource {
  readonly parts: string;
  readonly orientations: ReadonlyArray<Orientation>;
}

function recorded<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`${STARTER_OUTSIDE_PARTS} records no ${what}`);
  return value;
}

async function shippedStarterFiles(): Promise<ReadonlyMap<string, Uint8Array>> {
  const root = fileURLToPath(shippedStartersRoot);
  const files = new Map<string, Uint8Array>();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(relative(root, path).split(sep).join("/"), await readFile(path));
  }
  return files;
}

function starterContents(files: ReadonlyMap<string, Uint8Array>, world: string): WorldFiles {
  const prefix = starterFilePath(world, "");
  const decoder = new TextDecoder();
  const texts = new Map<string, string>();
  const imports: ImportedFile[] = [];
  for (const [path, bytes] of files) {
    if (!path.startsWith(prefix)) continue;
    const name = path.slice(prefix.length);
    const carried = parseImportPath(name);
    if (carried) imports.push({ ...carried, bytes });
    else texts.set(name, decoder.decode(bytes));
  }
  const read = decodedOrThrow(readWorldFiles(texts), `${world} is not a readable world`);
  return { ...read, imports };
}

function jsonFile(files: ReadonlyMap<string, Uint8Array>, path: string): unknown {
  const bytes = files.get(path);
  if (!bytes) throw new Error(`no shipped starter file ${path}`);
  return JSON.parse(new TextDecoder().decode(bytes));
}

function orientationAt(matrices: Float32Array, instance: number): number[] {
  const out: number[] = [];
  for (let row = 0; row < AXES; row++) {
    for (let column = 0; column < AXES; column++) {
      out.push(matrices[instance * INSTANCE_MATRIX_FLOATS + row * ROW_FLOATS + column] ?? 0);
    }
  }
  return out;
}

function quarterTurned(orientation: Orientation, rot: number): number[] {
  if (!isRot90(rot)) throw new Error(`rotation ${rot} is not a quarter turn`);
  const cos = rot90Cos(rot);
  const sin = rot90Sin(rot);
  const out: number[] = [];
  for (let column = 0; column < AXES; column++) {
    const x = orientation[column] ?? 0;
    const z = orientation[2 * AXES + column] ?? 0;
    out[column] = cos * x + sin * z;
    out[AXES + column] = orientation[AXES + column] ?? 0;
    out[2 * AXES + column] = -sin * x + cos * z;
  }
  return out;
}

function product(a: Orientation, b: Orientation): number[] {
  const out: number[] = [];
  for (let row = 0; row < AXES; row++) {
    for (let column = 0; column < AXES; column++) {
      let value = 0;
      for (let k = 0; k < AXES; k++) {
        value += (a[row * AXES + k] ?? 0) * (b[k * AXES + column] ?? 0);
      }
      out.push(value);
    }
  }
  return out;
}

function inverse(m: Orientation): number[] {
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0, i = 0] = m;
  const determinant = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  return [
    (e * i - f * h) / determinant,
    (c * h - b * i) / determinant,
    (b * f - c * e) / determinant,
    (f * g - d * i) / determinant,
    (a * i - c * g) / determinant,
    (c * d - a * f) / determinant,
    (d * h - e * g) / determinant,
    (b * g - a * h) / determinant,
    (a * e - b * d) / determinant,
  ];
}

function headingTurn(yaw: number): number[] {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  return [cos, 0, -sin, 0, 1, 0, sin, 0, cos];
}

function within(a: Orientation, b: Orientation): boolean {
  return a.every((value, k) => Math.abs(value - (b[k] ?? 0)) <= REPRESENTATION_ERROR);
}

function isTurnAboutUp(turn: Orientation): boolean {
  const [xx = 0, xy = 0, xz = 0, yx = 0, yy = 0, yz = 0, zx = 0, zy = 0, zz = 0] = turn;
  return within(
    [xy, yx, yz, zy, yy, xx - zz, xz + zx, xx * xx + xz * xz],
    [0, 0, 0, 0, 1, 0, 0, 1],
  );
}

function movedRigidly(drawn: ReadonlyArray<Orientation>, source: RigidBodySource): boolean {
  const [first, firstSource] = [drawn[0], source.orientations[0]];
  if (!first || !firstSource || drawn.length !== source.orientations.length) return false;
  const turn = product(first, inverse(firstSource));
  return (
    isTurnAboutUp(turn) &&
    drawn.every((orientation, k) =>
      within(orientation, product(turn, source.orientations[k] ?? IDENTITY_ORIENTATION)),
    )
  );
}

const CUSTOM_DIGEST = /^custom:[^/]+\//u;

function orientationKey(partId: string, orientation: Orientation): string {
  return `${partId.replace(CUSTOM_DIGEST, "custom:")} ${orientation.map((value) => String(value + 0)).join(" ")}`;
}

function tally(keys: ReadonlyArray<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

function surplus(more: Map<string, number>, fewer: Map<string, number>): ReadonlyArray<string> {
  return [...more]
    .filter(([key, count]) => count > (fewer.get(key) ?? 0))
    .map(([key, count]) => `${count - (fewer.get(key) ?? 0)}× ${key}`)
    .slice(0, LISTED_MISMATCHES);
}

async function modelSource(container: Container, name: string): Promise<ModelSource> {
  const { bundle, entry, model } = await container
    .get(PART_BUNDLE_LOADER)
    .loadModel(STANDARD, name);
  const source = await sourceInstances(entry);
  const partIds = Array.from(model.partIndex, (part) => bundle.parts[part]?.id ?? "");
  const walked = source.map((instance) => instance.partId);
  if (walked.join(" ") !== partIds.join(" ")) {
    throw new Error(`walking ${name}'s source file doesn't give the parts its bake draws`);
  }
  return { partIds, model, source, placedSource: await sourceInstances(entry, "carried") };
}

function omrModelName(ref: string): string | null {
  return OMR_REF.exec(ref)?.groups?.["name"] ?? null;
}

async function sourcePlacedParts(
  container: Container,
  shards: ReadonlyArray<WorldShardV2>,
  imports: ReadonlyArray<ImportedFile>,
): Promise<ReadonlyArray<string>> {
  const keys: string[] = [];
  const decoder = new TextDecoder();
  for (const placement of shards.flatMap((shard) => shard.placements)) {
    const name = omrModelName(placement.ref);
    const sha256 = importedSha256(placement.ref);
    const imported = imports.find((file) => file.sha256 === sha256);
    if (imported) {
      for (const instance of importedInstances(decoder.decode(imported.bytes))) {
        const stored = instance.orientation.map((value) => Math.fround(value));
        keys.push(orientationKey(instance.partId, quarterTurned(stored, placement.rot)));
      }
    } else if (name !== null) {
      const { placedSource } = await modelSource(container, name);
      for (const instance of placedSource) {
        const stored = instance.orientation.map((value) => Math.fround(value));
        keys.push(orientationKey(instance.partId, quarterTurned(stored, placement.rot)));
      }
    } else if (PART_REF.test(placement.ref)) {
      keys.push(orientationKey(placement.ref, quarterTurned(IDENTITY_ORIENTATION, placement.rot)));
    } else {
      throw new Error(
        `starter placement ${placement.ref} is neither an OMR model, a part nor a file the starter carries`,
      );
    }
  }
  return keys;
}

function drawnPlacedParts(
  backend: HeadlessBackend,
  shards: ReadonlyArray<WorldShardV2>,
): ReadonlyArray<string> {
  const laidTrack = new Set(shards.flatMap((shard) => shard.track.map((piece) => piece.ref)));
  const keys: string[] = [];
  for (const [key, chunk] of backend.chunks) {
    if (isCrossingRampPreviewChunk(key)) continue;
    for (let i = 0; i < chunk.count; i++) {
      const partId = backend.partIds[chunk.partIndex[i] ?? 0] ?? "";
      if (!laidTrack.has(partId))
        keys.push(orientationKey(partId, orientationAt(chunk.matrices, i)));
    }
  }
  return keys;
}

function rigidBodySource(
  instances: ArrayLike<number>,
  { partIds, source }: ModelSource,
): RigidBodySource {
  return {
    parts: Array.from(instances, (i) => partIds[i] ?? "").join(" "),
    orientations: Array.from(instances, (i) => source[i]?.orientation ?? []),
  };
}

async function consistSources(
  container: Container,
  manifest: WorldManifestV2,
): Promise<ReadonlyArray<RigidBodySource>> {
  const bodies: RigidBodySource[] = [];
  const vehicleRefs = (manifest.consists ?? []).flatMap((consist) => [
    consist.ref,
    ...(consist.coupled ?? []).map((vehicle) => vehicle.ref),
  ]);
  for (const ref of vehicleRefs) {
    const name = omrModelName(ref);
    if (name === null) throw new Error(`consist vehicle ${ref} is not an OMR model`);
    const walked = await modelSource(container, name);
    const riding = new Set<number>();
    for (const vehicle of walked.model.vehicles) {
      for (const instances of [vehicle.body, ...vehicle.bogies.map((bogie) => bogie.instances)]) {
        for (const i of instances) riding.add(i);
        bodies.push(rigidBodySource(instances, walked));
      }
    }
    const beside = walked.source.flatMap((_, i) => (riding.has(i) ? [] : [i]));
    if (beside.length > 0) bodies.push(rigidBodySource(beside, walked));
  }
  return bodies;
}

function unmatchedVehicles(
  backend: HeadlessBackend,
  sources: ReadonlyArray<RigidBodySource>,
): { readonly drawn: ReadonlyArray<number>; readonly sources: number; readonly unposed: number } {
  const open = [...sources];
  const drawn: number[] = [];
  let unposed = 0;
  for (const [id, vehicle] of backend.vehicles) {
    if (!vehicle.posed || vehicle.pitch !== 0 || vehicle.roll !== 0) unposed++;
    const parts = Array.from(vehicle.model.partIndex, (p) => backend.partIds[p] ?? "").join(" ");
    const turn = headingTurn(vehicle.yaw);
    const orientations = Array.from({ length: vehicle.model.count }, (_, k) =>
      product(turn, orientationAt(vehicle.model.matrices, k)),
    );
    const at = open.findIndex(
      (source) => source.parts === parts && movedRigidly(orientations, source),
    );
    if (at < 0) drawn.push(id);
    else open.splice(at, 1);
  }
  return { drawn, sources: open.length, unposed };
}

it("opens the shipped Train loop with straights a Passing siding drops into as held, replacing straights and leaving every end joined", async () => {
  const { editor, backend, starters } = await startEditor(await shippedStarterFiles());
  await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
  await declareStarterOutsideParts(TRAIN_LOOP);
  expect(await starters.open(TRAIN_LOOP)).toBe(true);
  const before = editor.snapshot().track;
  await chosen(editor, blueprintId("passing-siding", TRACK_SYSTEM));
  backend.aim(TRAIN_LOOP_FAR_STRAIGHT.x, TRAIN_LOOP_FAR_STRAIGHT.z);
  editor.pointerMove(0, 0);
  const held = toolHints(editor.snapshot()).detail;
  editor.click(0, 0, 0);
  const after = editor.snapshot().track;

  expect({
    held,
    openEnds: [before?.openEnds, after?.openEnds],
    grew: (after?.pieces ?? 0) > (before?.pieces ?? 0),
    trains: trainsOf(editor),
  }).toEqual({
    held: "replaces 8 straights",
    openEnds: [0, 0],
    grew: true,
    trains: [`${LOCOMOTIVE} on rails true`],
  });
}, 120_000);

it("draws every shipped starter's parts in the orientations their sources give them: pinned OMR sets, the files the starter carries compiled offline from pinned LDraw files, coupled cars, mirrored parts and the figures beside trains included, and no suggested crossing ramp as a part", async () => {
  const files = await shippedStarterFiles();
  const shelf = decodedOrThrow(
    decode(StarterShelfV1, jsonFile(files, STARTER_SHELF_FILE), STARTER_SHELF_FILE),
    "the shipped shelf is invalid",
  );
  const results: StarterOrientations[] = [];
  for (const { world } of shelf.starters) {
    const { manifest, shards, imports } = starterContents(files, world);
    const { container, backend, starters } = await startEditor(files);
    await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
    await declareStarterOutsideParts(world);
    expect(await starters.open(world)).toBe(true);
    const expected = tally(await sourcePlacedParts(container, shards, imports));
    const drawn = tally(drawnPlacedParts(backend, shards));
    const vehicles = unmatchedVehicles(backend, await consistSources(container, manifest));
    results.push({
      world,
      missing: surplus(expected, drawn),
      unexpected: surplus(drawn, expected),
      ...vehicles,
    });
  }

  expect(results).toEqual(
    shelf.starters.map(({ world }) => ({
      world,
      missing: [],
      unexpected: [],
      drawn: [],
      sources: 0,
      unposed: 0,
    })),
  );
}, 600_000);

it("refuses to open a shipped starter when one of its imports leaves an outside part undeclared, naming the file and the part", async () => {
  const failures: string[] = [];
  const { starters } = await startEditor(await shippedStarterFiles(), new Set(), (issues) =>
    failures.push(...issues),
  );
  await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
  const [first, ...declared] = await recordedOutsideParts(TRAIN_LOOP);
  const undeclared = recorded(first, `outside parts for ${TRAIN_LOOP}`);
  declareStarterImports(declared);

  expect(await starters.open(TRAIN_LOOP)).toBe(false);
  expect(failures).toEqual(
    undeclared.parts.map(
      (part) => `${undeclared.file} uses ${part}, which the part bundle doesn't list`,
    ),
  );
}, 120_000);

it("fails a shipped starter's test when it declares an outside part one of the starter's imports doesn't use, naming the file and the part", async () => {
  const failures: string[] = [];
  const { starters } = await startEditor(await shippedStarterFiles(), new Set(), (issues) =>
    failures.push(...issues),
  );
  await vi.waitFor(() => expect(starters.view().shelf).toBe("ready"));
  const imports = await recordedOutsideParts(TRAIN_LOOP);
  const { file, parts } = recorded(imports[0], `outside parts for ${TRAIN_LOOP}`);
  const unused = recorded(
    imports.flatMap((entry) => entry.parts).find((part) => !parts.includes(part)),
    `outside part for ${TRAIN_LOOP} that ${file} leaves out`,
  );
  declareStarterImports(imports);
  declareOutsideParts(file, [unused]);
  onTestFinished(() => {
    expect(failures).toEqual([
      `${file} declares ${unused}, but no import of ${file} in this test uses it`,
    ]);
  });

  expect(await starters.open(TRAIN_LOOP)).toBe(true);
}, 120_000);
