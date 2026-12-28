import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { ASSET_FETCHER, type IAssetFetcher, type PartAsset } from "@brr/catalog";
import {
  EDITOR,
  IMPORT_WORKER_POOL,
  LAYOUT_LINK,
  mainThreadModules,
  PLAN_SERVICE,
  type IEditor,
  type IImportWorkerPool,
  type ImportRun,
  type IPlanService,
  type LayoutModuleStatus,
} from "@brr/client";
import {
  blueBrickLayout,
  blueBrickParts,
  BrickCompiler,
  importStudioFile,
  framedLayoutParts,
  layoutParts,
  LdrawMirror,
  ModelImportEngine,
  studioSource,
  type BlueBrickLayout,
  type BlueBrickLayoutRequest,
  type BlueBrickPartPlacements,
  type BlueBrickPartsRequest,
  type FetchFunction,
  type IBakeHelper,
  type ImportResult,
  type LayoutPart,
  type AssemblePartFilesRequest,
  type LayoutFramePiece,
  type LayoutFrames,
  type LayoutPartsRequest,
  type RollingDiagnosticsRows,
  type StudioSource,
  type StudioSourceRequest,
  type WriteLayoutRequest,
} from "@brr/import";
import {
  RAY_NDC_X,
  RAY_NDC_Y,
  SCENE_BACKEND,
  type BackendInfo,
  type BufferMemory,
  type ChunkInstances,
  type ISceneBackend,
  type LookSettings,
  type PartPalette,
  type RebaseEvent,
} from "@brr/render";
import type { AssembledFileText } from "@brr/schema/bundle";
import type { Decoded } from "@brr/schema/decode";
import type { PlanArchive } from "@brr/schema/plan";
import {
  noteShardEntry,
  shardEntry,
  shardName,
  worldManifest,
  type NoteShardV2,
  isNewerStations,
  type StoredStations,
  type WorldArchive,
  type KitIndexEntry,
  type WorldFiles,
  type WorldHeader,
  type WorldIndexEntry,
  type WorldVersionEntry,
  type WorldShardV2,
} from "@brr/schema/world";
import {
  WORLD_REPOSITORY,
  type IWorldRepository,
  type ImportName,
  type LibraryImport,
  type StoredImport,
  type StoredNames,
  type StoredWorld,
  type StoredWorldCheck,
  type WorldChange,
} from "@brr/storage";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Bundle } from "./bundle.ts";
import { CANVAS_HEIGHT, CANVAS_WIDTH, VIEW_HALF_WIDTH_LDU } from "./headless-camera.ts";
import { startLayoutWorkerThread } from "./layout-worker-thread.ts";
import { SliceClock } from "./slice-clock.ts";

const RAY_HEIGHT_LDU = 10_000;
const LAYOUT_LOAD_DEADLINE_MS = 60_000;
const LAYOUT_LOAD_POLL_MS = 20;
const UNFETCHED_BUNDLE_URL = "https://bundle.invalid/";
const NO_BAKE_HELPERS: ReadonlyArray<IBakeHelper> = [];
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};

export class AimedBackend implements ISceneBackend {
  constructor(private readonly clock: SliceClock) {}

  private aimX = 0;
  private aimZ = 0;
  private viewHalfWidthLdu = VIEW_HALF_WIDTH_LDU;

  viewHalfWidth(ldu: number): void {
    this.viewHalfWidthLdu = ldu;
  }

  aim(x: number, z: number): void {
    this.aimX = x;
    this.aimZ = z;
  }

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

  setPalette(_palette: PartPalette): void {}
  addParts(_parts: ReadonlyArray<PartAsset>): void {}
  setPartMeshes(): void {}
  setFarStuds(): void {}
  setFarModelMesh(): void {}
  setColors(): void {}
  setChunk(_key: number, _chunk: ChunkInstances): void {}
  deleteChunk(): void {}
  setNeededMeshListener(): void {}
  setGhost(): void {}
  placeGhost(): void {
    this.clock.published();
  }
  placeFitGhost(): void {}
  setGhostVerdict(): void {}
  setSelectionBox(): void {}
  setSelectionBoxes(): void {}
  setHoverBoxes(): void {}
  setShadows(): void {}
  setGround(): void {}
  setGuides(): void {}
  setVersionGuides(): void {}
  setNoteShapes(): void {}
  setEnvelope(): void {}
  projectToNdc(): void {}
  setPlanOverlays(): void {}
  setMarkers(): void {}
  setTrackEnds(): void {}
  setVehicle(): void {}
  setVehiclePose(): void {}
  deleteVehicle(): void {}
  setIssueBoxes(): void {}

  rayThrough(ndcX: number, ndcY: number, out: Float64Array): void {
    out.set([
      this.aimX + ndcX * this.viewHalfWidthLdu,
      RAY_HEIGHT_LDU,
      this.aimZ - (ndcY * this.viewHalfWidthLdu * CANVAS_HEIGHT) / CANVAS_WIDTH,
      0,
      -1,
      0,
    ]);
  }

  rayThroughNdc(ndc: Float64Array, out: Float64Array): void {
    this.rayThrough(ndc[RAY_NDC_X] ?? 0, ndc[RAY_NDC_Y] ?? 0, out);
  }

  setView(): void {}
  resize(): void {}
  renderFrame(): void {}
  needsFrame(): boolean {
    return true;
  }
  async waitForGpu(): Promise<void> {}
  rebaseLog(): ReadonlyArray<RebaseEvent> {
    return [];
  }
  bufferMemory(): BufferMemory {
    return { vertexIndexBytes: 0, otherBytes: 0 };
  }
  forceTier(): void {}
  setFarModel(): void {}
}

class BundleDirectoryFetcher implements IAssetFetcher {
  constructor(private readonly root: string) {}

  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(join(this.root, path));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(join(this.root, path), "utf8");
  }
}

interface MemoryWorld {
  header: WorldHeader;
  readonly shards: Map<string, WorldShardV2>;
  readonly notes: Map<string, NoteShardV2>;
  stations?: StoredStations | null;
}

type WorldArchives = Pick<
  IWorldRepository,
  "packArchive" | "readArchive" | "readWorldFiles" | "packPlanArchive" | "readPlanArchive"
>;

const UNWATCHED = (): void => undefined;

class MemoryWorldRepository implements IWorldRepository {
  private readonly worlds = new Map<string, MemoryWorld>();
  private readonly deleted = new Set<string>();
  private readonly files = new Map<string, LibraryImport>();
  private nextId = 1;

  constructor(private readonly archives: WorldArchives) {}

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

  async checkStored(id: string, imports: Iterable<string>): Promise<StoredWorldCheck> {
    const stored = this.worlds.has(id);
    return {
      listed: stored,
      manifest: stored,
      missingImports: [...imports].filter((sha256) => !this.files.has(sha256)),
    };
  }

  async relist(id: string): Promise<WorldIndexEntry | null> {
    const world = this.worlds.get(id);
    return world === undefined ? null : this.entry(id, world);
  }

  async relistStored(): Promise<void> {}

  watchStored(): () => void {
    return UNWATCHED;
  }

  async forgetRead(): Promise<void> {}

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

  peek(id: string): Promise<Decoded<StoredWorld>> {
    return this.read(id);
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

  async readReadablePart(): Promise<null> {
    return null;
  }

  private readonly savedVersions = new Map<
    string,
    Array<{ entry: WorldVersionEntry; world: StoredWorld }>
  >();

  async saveVersion(id: string, name: string): Promise<WorldVersionEntry> {
    const world = await this.read(id);
    if (!world.ok) throw new Error("the version wasn't saved");
    const versions = this.savedVersions.get(id) ?? [];
    const entry = { version: (versions.at(-1)?.entry.version ?? 0) + 1, name, savedAt: 0 };
    this.savedVersions.set(id, [...versions, { entry, world: world.value }]);
    return entry;
  }

  async removeVersion(id: string, version: number): Promise<void> {
    this.savedVersions.set(
      id,
      (this.savedVersions.get(id) ?? []).filter(({ entry }) => entry.version !== version),
    );
  }

  async versions(id: string): Promise<ReadonlyArray<WorldVersionEntry>> {
    return (this.savedVersions.get(id) ?? []).map(({ entry }) => entry);
  }

  async readVersion(id: string, version: number): Promise<Decoded<StoredWorld>> {
    const found = this.savedVersions.get(id)?.find(({ entry }) => entry.version === version);
    return found
      ? { ok: true, value: found.world }
      : { ok: false, issues: [{ path: `version ${version}`, message: "is not stored" }] };
  }

  async save(id: string, change: WorldChange): Promise<WorldIndexEntry> {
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

  async putImportedFiles(files: ReadonlyArray<LibraryImport>): Promise<void> {
    for (const file of files) this.files.set(file.sha256, file);
  }

  async importedFile(sha256: string): Promise<StoredImport | undefined> {
    return this.files.get(sha256);
  }

  async importNames(files: ReadonlyArray<ImportName>): Promise<StoredNames> {
    const stored = new Map(
      files.flatMap(({ sha256 }) => {
        const file = this.files.get(sha256);
        return file ? [[sha256, file] as const] : [];
      }),
    );
    const names = new Set([...files, ...stored.values()].map(({ name }) => name));
    const all = [...this.files.values()];
    return {
      stored,
      taken: new Map(
        [...names].map((name) => [
          name,
          all.flatMap((file) => (file.name === name ? [file.number] : [])),
        ]),
      ),
    };
  }

  async kits(): Promise<ReadonlyArray<KitIndexEntry>> {
    return [];
  }

  async kitArchive(): Promise<undefined> {
    return undefined;
  }

  async putKit(): Promise<void> {
    throw new Error("the held-out harness stores no kits");
  }

  async removeKit(): Promise<void> {}

  async sheetSets(): Promise<unknown> {
    return undefined;
  }

  async putSheetSets(): Promise<void> {}

  async picture(): Promise<unknown> {
    return undefined;
  }

  async putPicture(): Promise<void> {}

  async undoHistory(): Promise<unknown> {
    return undefined;
  }

  async putUndoHistory(): Promise<void> {}
}

class InProcessImportPool implements IImportWorkerPool {
  cancelImports(): void {}

  constructor(
    private readonly bundle: Bundle,
    private readonly fetchUrl: FetchFunction,
  ) {}

  async run(request: ImportRun): Promise<ImportResult> {
    const compiler = new BrickCompiler(this.bundle.compiler);
    const mirror = new LdrawMirror(this.bundle.source, this.fetchUrl);
    const engine = new ModelImportEngine(
      compiler,
      mirror,
      this.bundle.connectors,
      this.bundle.records,
      () => performance.now(),
      NO_BAKE_HELPERS,
      null,
    );
    const { input } = request;
    switch (input.kind) {
      case "ldraw":
        return engine.importText(input.job);
      case "studio":
        return importStudioFile(engine, compiler, mirror, input);
      default: {
        const unhandled: never = input;
        throw new Error(`unhandled import input ${String(unhandled)}`);
      }
    }
  }

  async rollingDiagnostics(): Promise<RollingDiagnosticsRows> {
    return {};
  }

  async assemblePartFiles({
    files,
  }: Omit<AssemblePartFilesRequest, "kind">): Promise<ReadonlyArray<AssembledFileText>> {
    return new BrickCompiler(this.bundle.compiler).assemblePartFiles(files);
  }

  async layoutParts({
    fileName,
    text,
  }: Omit<LayoutPartsRequest, "kind">): Promise<ReadonlyArray<LayoutPart>> {
    const compiler = new BrickCompiler(this.bundle.compiler);
    return framedLayoutParts(compiler, layoutParts(compiler, fileName, text));
  }

  async writeLayout({ layout }: Omit<WriteLayoutRequest, "kind">): Promise<string> {
    return new BrickCompiler(this.bundle.compiler).writeLayout(layout);
  }

  async layoutFrames(pieces: ReadonlyArray<LayoutFramePiece>): Promise<LayoutFrames> {
    return new BrickCompiler(this.bundle.compiler).layoutFrames(pieces);
  }

  studioSource({ input }: Omit<StudioSourceRequest, "kind">): Promise<StudioSource> {
    return studioSource(
      new BrickCompiler(this.bundle.compiler),
      new LdrawMirror(this.bundle.source, this.fetchUrl),
      input,
    );
  }

  blueBrickLayout({
    bytes,
    bundle,
  }: Omit<BlueBrickLayoutRequest, "kind">): Promise<BlueBrickLayout> {
    return blueBrickLayout(
      new BrickCompiler(this.bundle.compiler),
      new LdrawMirror(bundle.source, this.fetchUrl),
      bytes,
      bundle,
    );
  }

  async blueBrickParts({
    bytes,
    targets,
  }: Omit<BlueBrickPartsRequest, "kind">): Promise<BlueBrickPartPlacements> {
    return blueBrickParts(new BrickCompiler(this.bundle.compiler), bytes, targets);
  }

  async thumbnail(): Promise<string> {
    throw new Error("the held-out harness draws no thumbnails");
  }

  async modelTable(): Promise<Uint32Array> {
    throw new Error("the held-out harness builds model tables on its own layout module");
  }

  warmCompiler(): void {}
  compilerIdentity(): Promise<string | null> {
    return Promise.resolve(null);
  }

  openRecords(): void {}
  async prefetchRecords(): Promise<void> {}
}

export interface HeadlessEditor {
  readonly editor: IEditor;
  readonly backend: AimedBackend;
  readonly frame: () => Promise<void>;
  readonly answered: () => Promise<void>;
  readonly clock: SliceClock;
  readonly plans: IPlanService;
}

const scheduledFrames: FrameRequestCallback[] = [];

function scheduleFrame(callback: FrameRequestCallback): number {
  scheduledFrames.push(callback);
  return scheduledFrames.length;
}

async function runScheduledFrames(): Promise<void> {
  const due = scheduledFrames.splice(0);
  const startMs = performance.now();
  for (const callback of due) callback(startMs);
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function settledLayoutModule(
  editor: IEditor,
  clock: SliceClock,
): Promise<LayoutModuleStatus> {
  const deadline = clock.realMs() + LAYOUT_LOAD_DEADLINE_MS;
  while (editor.snapshot().engine.layout.state === "loading" && clock.realMs() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, LAYOUT_LOAD_POLL_MS));
  }
  return editor.snapshot().engine.layout;
}

export async function startHeadlessEditor(
  bundleRoot: string,
  bundle: Bundle,
  fetchUrl: FetchFunction,
): Promise<HeadlessEditor> {
  globalThis.requestAnimationFrame = scheduleFrame;
  const clock = new SliceClock();
  const backend = new AimedBackend(clock);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: UNFETCHED_BUNDLE_URL,
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
      startLayoutWorker: startLayoutWorkerThread,
      engine: { layout: { bytes: await engineModuleBytes("layout") }, compiler: null, sim: null },
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher(bundleRoot));
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  container.rebind(IMPORT_WORKER_POOL).toConstantValue(new InProcessImportPool(bundle, fetchUrl));
  const archives = container.get(WORLD_REPOSITORY);
  container.rebind(WORLD_REPOSITORY).toConstantValue(new MemoryWorldRepository(archives));
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: CANVAS_WIDTH,
    clientHeight: CANVAS_HEIGHT,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  const layout = await settledLayoutModule(editor, clock);
  if (layout.state !== "loaded") {
    throw new Error(`the headless editor didn't load the layout module: ${JSON.stringify(layout)}`);
  }
  const link = container.get(LAYOUT_LINK);
  const frame = async (): Promise<void> => {
    await link.idle();
    await runScheduledFrames();
    await link.idle();
  };
  const answered = (): Promise<void> => link.idle();
  return { editor, backend, frame, answered, clock, plans: container.get(PLAN_SERVICE) };
}
