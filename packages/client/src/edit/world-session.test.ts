import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { ASSET_FETCHER, LINK_PROGRESS_SHARE } from "@brr/catalog";
import {
  EditHistory,
  GroupTable,
  World,
  addShards,
  ungroupingChange,
  worldPlacements,
  type AppliedEdit,
  type AppliedGroupChange,
  type PlacementRef,
  type PlacementTarget,
  type TrackPieceAt,
} from "@brr/domain";
import { pose16 } from "@brr/math";
import {
  SCENE_BACKEND,
  type BufferMemory,
  type GroundSettings,
  type ISceneBackend,
  type RebaseEvent,
} from "@brr/render";
import { POSE16_IDENTITY } from "@brr/math";
import type { Decoded, Issue } from "@brr/schema/decode";
import { planManifest, planShards, type PlanArchive } from "@brr/schema/plan";
import {
  BASE_LAYER,
  BASE_LAYER_ID,
  DEFAULT_WORLD_DOCUMENT,
  WORLD_NAME_MAX_LENGTH,
  decodeTrackPosition,
  importRef,
  noteShardEntry,
  noteShards,
  shardEntry,
  shardName,
  worldHeader,
  worldManifest,
  worldNotes,
  worldShards,
  worldTrack,
  type ConsistRecordV1,
  type ImportedFile,
  type LayerRecordV2,
  type NoteRecordV2,
  type NoteShardV2,
  isNewerStations,
  stationsFile,
  type StationRecordV1,
  type StoredStations,
  type PlacementRecordV2,
  type SavedViewV1,
  type TrackRecordV2,
  type WorldArchive,
  type WorldHeader,
  type WorldIndexEntry,
  type WorldShardV2,
} from "@brr/schema/world";
import {
  ASSET_CACHE,
  BAKE_CACHE,
  IMPORT_DATABASE,
  INDEXED_DB,
  PERSISTENT_STORAGE,
  WORLD_INDEX_DATABASE,
  WORLD_REPOSITORY,
  WORLD_SAVES,
  WorldNotStored,
  contentSha256,
  worldDatabaseName,
  type IAssetCache,
  type IWorldRepository,
  type IWorldSaves,
  type ImportName,
  type LibraryImport,
  type PersistentStorage,
  type StoredImport,
  type StoredNames,
  type StoredWorld,
  type StoredWorldCheck,
  type WorldChange,
} from "@brr/storage";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { Container } from "inversify";
import { REASON } from "../outcomes/outcome-codes.ts";
import { planSubject } from "../outcomes/reason-subjects.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { mainThreadModules } from "../client.module.ts";
import { eventDraft } from "../event/event-details.ts";
import { NO_PLANS } from "../plan/plan-document.ts";
import {
  BOM_SERVICE,
  CONTRIBUTOR_ROSTER,
  CREDITS,
  EDITOR,
  INPUT_CONTROLLER,
  EDITOR_CAMERA,
  EVENT_DETAILS,
  LAYER_SERVICE,
  OUTCOMES,
  SHEET_SETS,
  TABLE_GROUND,
  UNDERLAY_SERVICE,
  WORLD_SESSION,
} from "../tokens.ts";
import type { UnderlayPatch } from "../underlay/underlay-service.ts";
import type { IOutcomes } from "../outcomes/outcome-channel.ts";
import type { ChosenFile } from "./chosen-files.ts";
import type { ModelCredit } from "../scene/viewer-scene.ts";
import type { BomInput, PlacedParts } from "../bom/bom-service.ts";
import type { FrameSource } from "./frame-variant.ts";
import type { GhostMember } from "./group-ghost.ts";
import type { PlanSheetShapes } from "../plan/plan-sheet-service.ts";
import type { SheetNote } from "../plan/plan-sheet.ts";
import type { ISheetSets } from "../sheets/sheet-sets.ts";
import { WorldSession } from "./world-session.ts";
import type {
  CarriedShards,
  HeldMemberFile,
  IEditedWorld,
  IWorldSession,
  KitContents,
  WorldImportCredit,
  ModelFileInput,
  ModelFileOutcome,
  ModelImportNotice,
  PendingUndoHistory,
  PlanContents,
  PlanOpening,
  StoredContents,
  WorldContents,
  WorldLoadReport,
  WorldSessionView,
} from "./world-session.ts";
import { readOnlyReason, unusedVersionName } from "./world-session.ts";
import { memberEntries, type MemberPreviewSource } from "./member-preview.ts";
import { silentPeers } from "../catalog/silent-peers.test-support.ts";
import { ImportCancelled } from "../import/import-cancelled.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { MemoryKits } from "./memory-kits.test-support.ts";
import { OriginLocks } from "./origin-locks.test-support.ts";

const BASEPLATE = "ldraw:3811";
const BASEPLATE_LDU = 640;

class StubSceneBackend implements ISceneBackend {
  ground: GroundSettings | null = null;
  async init(): Promise<never> {
    throw new Error("not used");
  }
  setPalette(): void {}
  addParts(): void {}
  setPartMeshes(): void {}
  setFarStuds(): void {}
  setFarModelMesh(): void {}
  setColors(): void {}
  setChunk(): void {}
  deleteChunk(): void {}
  setNeededMeshListener(): void {}
  setGhost(): void {}
  placeGhost(): void {}
  placeFitGhost(): void {}
  setGhostVerdict(): void {}
  setSelectionBoxes(): void {}
  setHoverBoxes(): void {}
  setPlanOverlays(): void {}
  setMarkers(): void {}
  setTrackEnds(): void {}
  setShadows(): void {}
  setGround(ground: GroundSettings | null): void {
    this.ground = ground;
  }
  setVehicle(): void {}
  setVehiclePose(): void {}
  deleteVehicle(): void {}
  setIssueBoxes(): void {}
  setGuides(): void {}
  setVersionGuides(): void {}
  setNoteShapes(): void {}
  setEnvelope(): void {}
  projectToNdc(): void {}
  rayThrough(): void {}
  rayThroughNdc(): void {}
  setView(): void {}
  resize(): void {}
  renderFrame(): void {}
  needsFrame(): boolean {
    return false;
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

function baseplateTarget(ref: string, color: number): PlacementTarget | null {
  return ref === BASEPLATE ? { refId: 0, colorId: color } : null;
}

class BaseplateWorld implements IEditedWorld {
  private world = new World();
  private history = new EditHistory(this.world);
  private placed: PlacementRef[] = [];
  groups = GroupTable.empty;
  allowThirdParty = false;
  onceSwapped: () => void = () => undefined;
  private loads = 0;
  readonly heldKits: Array<{ name: string; shards: ReadonlyArray<WorldShardV2> }> = [];
  readonly readAheadBegun: string[][] = [];
  readAheadStopped = 0;

  prefetchImportedModels(files: ReadonlyArray<ImportedFile>): () => void {
    this.readAheadBegun.push(files.map(({ name }) => name));
    return () => {
      this.readAheadStopped++;
    };
  }

  get placements(): number {
    return this.world.size;
  }

  contentsLoaded(): number {
    return this.loads;
  }

  undoHistoryRevision(): number {
    return this.history.revision;
  }

  async undoHistory(): Promise<unknown> {
    return this.history.undoDepth;
  }

  async restoreUndoHistory(): Promise<boolean> {
    return false;
  }

  pendingUndoHistory(): PendingUndoHistory {
    return {
      carry: async () => null,
      matches: async () => false,
    };
  }

  place(column: number, layer = 0): AppliedEdit {
    const x = column * BASEPLATE_LDU;
    const edit = this.history.place({
      refId: 0,
      colorId: 2,
      x,
      z: 0,
      yPlates: 0,
      rot: 0,
      layer,
      group: null,
    });
    this.placed.push(...edit.changes.map((change) => change.placement));
    return edit;
  }

  undo(): AppliedEdit {
    const undone = this.history.undo();
    if (!undone) throw new Error("nothing to undo");
    return undone;
  }

  placeTrain(): AppliedEdit {
    return this.history.placeConsist({
      refId: 0,
      colorId: 0,
      leadReversed: false,
      anchor: {
        track: { kind: "laid", piece: 0, placement: POSE16_IDENTITY, yPlates: 0 },
        route: 0,
        reversed: false,
        offsetLdu: 0,
      },
      coupled: [],
    });
  }

  ungroup(outermost: number): AppliedGroupChange {
    const placements = this.placed.flatMap((member) => {
      const { handle } = member;
      const group = handle?.live ? handle.group : null;
      return handle && group !== null && this.groups.outermost(group) === outermost
        ? [{ member, layer: handle.layer, group }]
        : [];
    });
    const change = ungroupingChange(this.groups, { placements, pieces: [] });
    if (!change.ok) throw new Error(`group ${outermost} wasn't ungrouped`);
    const applied = this.history.regroup(change.value).groups;
    if (!applied) throw new Error("the group edit carried no group change");
    this.groups = applied.after;
    return applied;
  }

  loadReport(): WorldLoadReport {
    return { moved: null, unloaded: null };
  }

  contents(): WorldContents {
    return {
      allowThirdParty: this.allowThirdParty,
      world: this.world,
      refs: [BASEPLATE],
      track: [],
      consists: [],
      notes: [],
      groups: this.groups,
      unresolved: [],
      leftOut: [],
      stations: [],
      stationRoutes: [],
      stationNextId: 0,
    };
  }

  placedCredits(): ReadonlyArray<ModelCredit> {
    return [];
  }

  creditsFor(): ReadonlyArray<ModelCredit> {
    return [];
  }

  importedCredits(): ReadonlyArray<WorldImportCredit> {
    return [];
  }

  placedImports(): ReadonlyArray<string> {
    return [];
  }

  validate({ shards }: StoredContents): ReadonlyArray<Issue> {
    const handles = addShards(new World(), shards, baseplateTarget);
    return handles.ok ? [] : handles.issues;
  }

  openedWithOlderNumbers(): boolean {
    return false;
  }

  async load(
    { shards, groups }: StoredContents,
    _worldName: string,
    leaveOpenWorld: () => Promise<void>,
  ): Promise<ReadonlyArray<Issue>> {
    await leaveOpenWorld();
    const world = new World();
    const handles = addShards(world, shards, baseplateTarget);
    if (!handles.ok) return handles.issues;
    this.loads += 1;
    this.world = world;
    this.history = new EditHistory(world);
    this.placed = handles.value.map((handle) => this.history.adopt(handle));
    this.groups = groups;
    this.onceSwapped();
    return [];
  }

  reload(stored: StoredContents): Promise<ReadonlyArray<Issue>> {
    return this.load(stored, "", async () => undefined);
  }

  settleGesture(): Promise<boolean> {
    return Promise.resolve(true);
  }

  async addArrived(): Promise<ReadonlyArray<Issue>> {
    return [];
  }

  async addImportedModel(_file: LibraryImport): Promise<ModelFileOutcome> {
    return { kind: "refused", reason: "this test imports no models" };
  }

  async connectorsUnreadIn(): Promise<ReadonlyArray<never>> {
    return [];
  }

  prepareImportedModel(): void {}

  async frameSource(): Promise<FrameSource> {
    throw new Error("this test builds no frame variants");
  }

  planContents(): Decoded<PlanContents> {
    return { ok: false, issues: [{ path: "plan", message: "is not saved in this test" }] };
  }

  async trackSupportLoaded(): Promise<void> {}

  async addPlan(): Promise<PlanOpening> {
    return { kind: "refused", issues: [{ path: "plan", message: "is not opened in this test" }] };
  }

  async kitSelectionContents(): Promise<Decoded<KitContents>> {
    return this.selectionContents();
  }

  selectionContents(): Decoded<KitContents> {
    const placements = worldPlacements(this.world, [BASEPLATE]);
    const kit = { placements, track: [], placed: [], imported: [], trainsLeft: [] };
    return { ok: true, value: { ...kit, laysThirdParty: false } };
  }

  claimHand(): number {
    return 1;
  }

  async holdKit(
    name: string,
    { shards }: CarriedShards,
    _claim: number,
    onHeld?: () => void,
  ): Promise<ReadonlyArray<Issue>> {
    this.heldKits.push({ name, shards });
    onHeld?.();
    return [];
  }

  async holdMemberFile(
    name: string,
    carried: CarriedShards,
    claim: number,
    _placement?: "hold" | "saved",
    onHeld?: () => void,
  ): Promise<HeldMemberFile> {
    return {
      issues: await this.holdKit(name, carried, claim, onHeld),
      unloaded: null,
      unloadedTrack: null,
    };
  }

  async previewMemberFile(
    source: MemberPreviewSource,
  ): ReturnType<IEditedWorld["previewMemberFile"]> {
    return {
      contributions: memberEntries(source.shards).map(({ id, kind, record }) => ({
        id,
        kind,
        name: record.ref,
        builder: record.owner ?? null,
        group: null,
        location: "",
        unavailable: null,
      })),
      check: async () => ({ items: new Map(), refusal: null, builders: [] }),
    };
  }

  trainLabels(consists: ReadonlyArray<ConsistRecordV1>): ReadonlyArray<string> {
    return consists.map((consist) => consist.ref);
  }

  async partsIn(shards: ReadonlyArray<WorldShardV2>): Promise<number | null> {
    return shards.reduce((parts, shard) => parts + shard.placements.length, 0);
  }

  pictureMembers(): ReadonlyArray<GhostMember> {
    return [];
  }

  async compareWith(): Promise<void> {}

  bomInput(): BomInput {
    throw new Error("this test counts no parts");
  }

  async itemParts(): Promise<null> {
    return null;
  }

  placedPartsRevision(): number {
    return 0;
  }

  placedParts(): PlacedParts {
    throw new Error("this test counts no parts");
  }

  bomRevision(): string {
    return "0";
  }

  bomWorld(): number {
    return 0;
  }

  settlePlanChecks(): void {}

  planSheetShapes(): PlanSheetShapes {
    throw new Error("this test draws no plan sheet");
  }

  planSheetNotes(): ReadonlyArray<SheetNote> {
    return [];
  }

  worldName(): string {
    throw new Error("this test names no plan sheet");
  }

  exportName(): string {
    throw new Error("this test names no plan sheet");
  }
}

const MY_WAGONS_TRAIN = "my-container-and-tank-wagons.ldr";
const LEFT_BEHIND = `Train left behind: ${MY_WAGONS_TRAIN} (a kit carries parts and track only)`;
const MY_SIGNAL_HUT: ModelFileInput = {
  name: "my-signal-hut.ldr",
  bytes: new TextEncoder().encode(
    [
      "0 My signal hut, a user's own model",
      "0 Name: my-signal-hut.ldr",
      "0 Author: lug-layout test",
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 15 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "",
    ].join("\n"),
  ),
};

class YardWorld extends BaseplateWorld {
  override selectionContents(): Decoded<KitContents> {
    const read = super.selectionContents();
    return read.ok ? { ok: true, value: { ...read.value, trainsLeft: [MY_WAGONS_TRAIN] } } : read;
  }

  override async addImportedModel(): Promise<ModelFileOutcome> {
    return { kind: "added", item: "import:my-signal-hut" };
  }
}

interface MemoryWorld {
  header: WorldHeader;
  readonly shards: Map<string, WorldShardV2>;
  readonly notes: Map<string, NoteShardV2>;
  stations?: StoredStations | null;
}

const UNWATCHED = (): void => undefined;

class FailingSaveRepository extends MemoryKits implements IWorldRepository {
  failSaves = false;
  storageFullSaves = 0;
  private readonly worlds = new Map<string, MemoryWorld>();
  private readonly deleted = new Set<string>();
  private readonly imports = new Map<string, LibraryImport>();
  private nextId = 1;

  storedPlacements(): number {
    let count = 0;
    for (const world of this.worlds.values()) {
      for (const shard of world.shards.values()) count += shard.placements.length;
    }
    return count;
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

  seed(header: WorldHeader): WorldIndexEntry {
    const id = `world-${this.nextId++}`;
    const world = {
      header,
      shards: new Map<string, WorldShardV2>(),
      notes: new Map<string, NoteShardV2>(),
    };
    this.worlds.set(id, world);
    return this.entry(id, world);
  }

  async list(): Promise<ReadonlyArray<WorldIndexEntry>> {
    return [...this.worlds].map(([id, world]) => this.entry(id, world));
  }

  async checkStored(id: string, imports: Iterable<string>): Promise<StoredWorldCheck> {
    const stored = this.worlds.has(id);
    return {
      listed: stored,
      manifest: stored,
      missingImports: [...imports].filter((sha256) => !this.imports.has(sha256)),
    };
  }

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
    if (this.failSaves) throw new Error("the disk failed");
    if (this.storageFullSaves > 0) {
      this.storageFullSaves--;
      throw new DOMException("", "QuotaExceededError");
    }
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

  async putImportedFiles(files: ReadonlyArray<LibraryImport>): Promise<void> {
    for (const file of files) this.imports.set(file.sha256, file);
  }

  async importedFile(sha256: string): Promise<StoredImport | undefined> {
    return this.imports.get(sha256);
  }

  async importNames(files: ReadonlyArray<ImportName>): Promise<StoredNames> {
    const stored = new Map(
      files.flatMap(({ sha256 }) => {
        const file = this.imports.get(sha256);
        return file ? [[sha256, file] as const] : [];
      }),
    );
    const names = new Set([...files, ...stored.values()].map(({ name }) => name));
    const all = [...this.imports.values()];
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

  async shardFiles(): Promise<never[]> {
    return [];
  }

  packArchive(): Uint8Array {
    return new Uint8Array();
  }

  async readArchive(): Promise<Decoded<WorldArchive>> {
    return { ok: false, issues: [{ path: "archive", message: "is not read in this test" }] };
  }

  async readWorldFiles(): Promise<Decoded<WorldArchive>> {
    return this.readArchive();
  }

  packPlanArchive(): Uint8Array {
    return new Uint8Array();
  }

  async readPlanArchive(): Promise<Decoded<PlanArchive>> {
    return { ok: false, issues: [{ path: "archive", message: "is not read in this test" }] };
  }
}

class ViewRecordingRepository extends FailingSaveRepository {
  readonly savedViews: SavedViewV1[] = [];

  override async save(id: string, change: WorldChange): Promise<WorldIndexEntry> {
    this.savedViews.push(change.header.view);
    return super.save(id, change);
  }
}

const startedSessions: Pick<IWorldSession, "dispose">[] = [];

function startedSession(container: Container): IWorldSession {
  const session = container.get(WORLD_SESSION);
  startedSessions.push(session);
  return session;
}

afterEach(() => {
  for (const session of startedSessions.splice(0)) session.dispose();
});

class HistoryRecordingRepository extends ViewRecordingRepository {
  readonly keptHistories: unknown[] = [];

  override async putUndoHistory(id: string, history: unknown): Promise<void> {
    this.keptHistories.push(history);
    return super.putUndoHistory(id, history);
  }
}

async function sessionWithFailingSaves(failure: "plain" | "storage full" = "plain") {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
  container.rebind(LINK_PROGRESS_SHARE).toConstantValue(silentPeers);
  container.rebind(SCENE_BACKEND).toConstantValue(new StubSceneBackend());
  const repository = new FailingSaveRepository();
  container.rebind(WORLD_REPOSITORY).toConstantValue(repository);
  const session = startedSession(container);
  const edited = new BaseplateWorld();
  await session.start(edited, "test");
  expect(session.view().world?.save).toBe("saved");

  session.placementsEdited(edited.place(0));
  await vi.waitFor(() => expect(repository.storedPlacements()).toBe(1));
  if (failure === "plain") repository.failSaves = true;
  else repository.storageFullSaves = Number.POSITIVE_INFINITY;
  session.placementsEdited(edited.place(1));
  await vi.waitFor(() => expect(session.view().world?.save).toBe("failed"));
  return { session, edited, repository, outcomes: container.get(OUTCOMES) };
}

class CountingAssetCache implements IAssetCache {
  cleared = 0;

  async get(): Promise<undefined> {
    return undefined;
  }

  async put(): Promise<void> {}

  async clear(): Promise<void> {
    this.cleared++;
  }
}

class UnclearableAssetCache extends CountingAssetCache {
  override async clear(): Promise<void> {
    await super.clear();
    throw new Error("the asset cache couldn't be cleared");
  }
}

async function sessionWithFullStorage(
  refusals: number,
  assets: CountingAssetCache = new CountingAssetCache(),
  bakes: CountingAssetCache = new CountingAssetCache(),
) {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
  container.rebind(LINK_PROGRESS_SHARE).toConstantValue(silentPeers);
  container.rebind(SCENE_BACKEND).toConstantValue(new StubSceneBackend());
  const repository = new FailingSaveRepository();
  container.rebind(WORLD_REPOSITORY).toConstantValue(repository);
  container.rebind(ASSET_CACHE).toConstantValue(assets);
  container.rebind(BAKE_CACHE).toConstantValue(bakes);
  const session = startedSession(container);
  const edited = new BaseplateWorld();
  await session.start(edited, "test");
  repository.storageFullSaves = refusals;
  session.placementsEdited(edited.place(0));
  await vi.waitFor(() => expect(repository.storageFullSaves).toBe(0));
  await expectWhenNotified(session, () => expect(session.view().world?.save).not.toBe("saving"));
  return { session, repository, assets, edited, outcomes: container.get(OUTCOMES), bakes };
}

function oneKitFile(bytes: Uint8Array): ReadonlyArray<ChosenFile> {
  return [{ name: "kit.brr.zip", read: () => Promise.resolve(bytes) }];
}

function latestSaid(outcomes: IOutcomes) {
  const latest = outcomes.latest();
  if (!latest) return null;
  const { headline, detail } = latest.text;
  return { status: latest.outcome.status, headline, detail };
}

function saidWithReasons(outcomes: IOutcomes) {
  const latest = outcomes.latest();
  return (
    latest && { ...latestSaid(outcomes), reasons: latest.outcome.reasons.map(({ code }) => code) }
  );
}

const CUT_SHORT = "the file is incomplete: it was cut short · download or copy it again";
const DAMAGED = "the file is damaged · download or copy it again";
const ZIP_LOCAL_HEADER_BYTES = 30;
const ZIP_NAME_LENGTH_AT = 26;
const ZIP_EXTRA_LENGTH_AT = 28;

function flippedFirstEntryByte(archive: Uint8Array): Uint8Array {
  const header = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const at =
    ZIP_LOCAL_HEADER_BYTES +
    header.getUint16(ZIP_NAME_LENGTH_AT, true) +
    header.getUint16(ZIP_EXTRA_LENGTH_AT, true);
  const flipped = archive.slice();
  flipped[at] = (flipped[at] ?? 0) ^ 0xff;
  return flipped;
}

const SAVES_ITSELF =
  "every change is saved in this browser as you go; File > Export the world (.brr.zip) makes a file to keep or share";

describe("a save the browser refuses because the site's storage is full", () => {
  it("frees the cached part files and model bakes, which download or bake again, and saves the world on a second try", async () => {
    const offlineDeleted: string[] = [];
    vi.stubGlobal("caches", {
      delete: async (name: string) => {
        offlineDeleted.push(name);
        return true;
      },
    });
    try {
      const { session, repository, assets, bakes } = await sessionWithFullStorage(1);

      expect({
        save: session.view().world?.save,
        stored: repository.storedPlacements(),
        cleared: [assets.cleared, bakes.cleared],
        offlineDeleted,
        fileError: session.view().fileError,
      }).toEqual({
        save: "saved",
        stored: 1,
        cleared: [1, 1],
        offlineDeleted: ["brr-offline-data", "brr-offline-prepared"],
        fileError: null,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("says the world is saved once the next change stores the edits a full storage refused, in place of the refusal", async () => {
    const { session, repository, edited, outcomes } = await sessionWithFullStorage(2);
    const refused = latestSaid(outcomes);

    session.placementsEdited(edited.place(1));
    await expectWhenNotified(session, () => expect(session.view().world?.save).toBe("saved"));

    expect({
      refused: refused?.status,
      stored: repository.storedPlacements(),
      unsavedEdits: session.view().unsavedEdits,
      said: latestSaid(outcomes),
    }).toEqual({
      refused: "refused",
      stored: 2,
      unsavedEdits: false,
      said: {
        status: "applied",
        headline: `Saved "${session.view().world?.name}" in this browser`,
        detail: SAVES_ITSELF,
      },
    });
  });

  it("tries only once more, keeps the edits unsaved when the storage is still full, and reports the save refused with the full storage as its reason", async () => {
    const { session, repository, assets, outcomes } = await sessionWithFullStorage(2);
    const reported = outcomes.latest();

    expect({
      save: session.view().world?.save,
      stored: repository.storedPlacements(),
      cleared: assets.cleared,
      unsaved: session.view().unsavedEdits,
      reported: reported && {
        surface: reported.surface,
        status: reported.outcome.status,
        reasons: reported.outcome.reasons.map((reason) => reason.code),
        headline: reported.text.headline,
        detail: reported.text.detail,
      },
    }).toEqual({
      save: "failed",
      stored: 0,
      cleared: 1,
      unsaved: true,
      reported: {
        surface: "document",
        status: "refused",
        reasons: ["lug:storage-full"],
        headline: "Save",
        detail:
          "this browser's storage for the site is full, even after freeing its cached part files; the edits stay in this tab and saving is tried again with the next change, and File > Export the world keeps them now",
      },
    });
  });

  it("still tries once more when clearing the cached part files fails, and reports the full storage rather than the failed clear", async () => {
    const { session, repository, assets } = await sessionWithFullStorage(
      2,
      new UnclearableAssetCache(),
    );

    expect({
      refusalsLeft: repository.storageFullSaves,
      save: session.view().world?.save,
      stored: repository.storedPlacements(),
      cleared: assets.cleared,
      unsaved: session.view().unsavedEdits,
      fileError: session.view().fileError,
    }).toEqual({
      refusalsLeft: 0,
      save: "failed",
      stored: 0,
      cleared: 1,
      unsaved: true,
      fileError:
        "saving failed: this browser's storage for the site is full. The edits stay in this tab and are saved with the next change.",
    });
  });
});

it("says in plain words when a save fails because the browser's storage for the site is full, which arrives with no message of its own", async () => {
  const { session } = await sessionWithFailingSaves("storage full");

  expect(session.view().fileError).toBe(
    "saving failed: this browser's storage for the site is full. The edits stay in this tab and are saved with the next change.",
  );
});

class GatedCreateRepository extends FailingSaveRepository {
  readonly savedModels: Array<ReadonlyArray<string>> = [];
  importRefusals = 0;
  creating: () => Promise<void> = async () => undefined;

  override async create(
    ...world: Parameters<FailingSaveRepository["create"]>
  ): Promise<WorldIndexEntry> {
    await this.creating();
    return super.create(...world);
  }

  override async save(id: string, change: WorldChange): Promise<WorldIndexEntry> {
    const entry = await super.save(id, change);
    this.savedModels.push(change.header.models ?? []);
    return entry;
  }

  override async putImportedFiles(files: ReadonlyArray<LibraryImport>): Promise<void> {
    if (this.importRefusals > 0) {
      this.importRefusals--;
      throw new DOMException("", "QuotaExceededError");
    }
    return super.putImportedFiles(files);
  }
}

async function startedYard(edited = new YardWorld()) {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
  container.rebind(LINK_PROGRESS_SHARE).toConstantValue(silentPeers);
  container.rebind(SCENE_BACKEND).toConstantValue(new StubSceneBackend());
  const repository = new GatedCreateRepository();
  container.rebind(WORLD_REPOSITORY).toConstantValue(repository);
  container.rebind(ASSET_CACHE).toConstantValue(new CountingAssetCache());
  container.rebind(BAKE_CACHE).toConstantValue(new CountingAssetCache());
  const session = container.get(WORLD_SESSION);
  await session.start(edited, "test");
  const editedWhileCreating = (): void => {
    repository.creating = async () => {
      session.placementsEdited(edited.place(0));
    };
  };
  return { session, edited, repository, editedWhileCreating };
}

describe("leaving a world for a new one", () => {
  it("stores an edit made to the open world while the new one is being created", async () => {
    const { session, repository, editedWhileCreating } = await startedYard();
    editedWhileCreating();

    expect(await session.newWorld("Other")).toBe(true);

    expect(session.view().world?.name).toBe("Other");
    expect(repository.storedPlacements()).toBe(1);
  });

  it("stays on the open world when an edit made meanwhile can't be stored", async () => {
    const { session, edited, repository, editedWhileCreating } = await startedYard();
    editedWhileCreating();
    const save = repository.save.bind(repository);
    vi.spyOn(repository, "save").mockImplementation(async (id, change) => {
      if (change.put.length > 0) throw new Error("the disk failed");
      return save(id, change);
    });

    expect(await session.newWorld("Other")).toBe(false);

    const { world, unsavedEdits, fileError } = session.view();
    expect({ name: world?.name, placed: edited.placements, unsavedEdits }).toEqual({
      name: "World 1",
      placed: 1,
      unsavedEdits: true,
    });
    expect(fileError).toContain('so "World 1" stays open');
  });

  it("keeps the open world's unplaced models when the new world can't be created", async () => {
    const { session, edited, repository } = await startedYard();
    await session.addModelFile(MY_SIGNAL_HUT, "quiet");
    const hut = await contentSha256(MY_SIGNAL_HUT.bytes);
    repository.creating = async () => {
      throw new Error("the disk failed");
    };

    expect(await session.newWorld("Other")).toBe(false);
    session.placementsEdited(edited.place(0));
    await vi.waitFor(() => expect(repository.storedPlacements()).toBe(1));

    expect(repository.savedModels.at(-1)).toEqual([hut]);
  });

  it("stores an imported model on a second try once the cached part files are cleared from a full storage", async () => {
    const { session, repository } = await startedYard();
    repository.importRefusals = 1;

    await session.addModelFile(MY_SIGNAL_HUT, "quiet");
    const hut = await contentSha256(MY_SIGNAL_HUT.bytes);
    await vi.waitFor(async () => expect(await repository.importedFile(hut)).toBeDefined());

    expect(session.view()).toMatchObject({ fileError: null, storageWarnings: [] });
  });
});

class LostModelWorld extends YardWorld {
  override contents(): WorldContents {
    const lost: PlacementRecordV2 = {
      ref: importRef("a".repeat(64)),
      color: 0,
      x: 640,
      z: 0,
      yPlates: 0,
      rot: 0,
    };
    return { ...super.contents(), unresolved: [lost] };
  }
}

it("stores a world the browser cleared again though one of its model files is lost", async () => {
  const { session, edited, repository } = await startedYard(new LostModelWorld());
  const id = session.view().world?.id ?? "";
  vi.spyOn(repository, "save").mockRejectedValueOnce(new WorldNotStored(id));

  session.placementsEdited(edited.place(0));
  await vi.waitFor(() => expect(repository.storedPlacements()).toBe(2));

  expect(session.view().fileError).toContain("It's saved again from this tab");
});

describe("unsaved edits after a failed save", () => {
  it("refuses to open another world when only a train moved since the last save", async () => {
    const { session, edited, repository } = await sessionWithFailingSaves();
    expect(await session.discardUnsavedEdits()).toBe(true);
    const other = repository.seed({
      name: "Other",
      bundleVersion: "test",
      view: { targetX: 0, targetY: 0, targetZ: 0, distance: 2600, yaw: 0, pitch: 0.75 },
      disclaimer: "disclaimer",
      ...DEFAULT_WORLD_DOCUMENT,
    });
    session.placementsEdited(edited.placeTrain());
    await expectWhenNotified(session, () => expect(session.view().world?.save).toBe("failed"));

    expect(await session.openWorld(other.id)).toBe(false);

    const { world, unsavedEdits } = session.view();
    expect({ name: world?.name, unsavedEdits }).toEqual({ name: "World 1", unsavedEdits: true });
    expect(session.view().fileError).toContain(
      `"World 1" has edits that weren't saved (the disk failed)`,
    );
  });

  it.each([
    ["New", (session: IWorldSession) => session.newWorld("Other")],
    ["Import", (session: IWorldSession) => session.importWorld(new Uint8Array())],
  ])("refuses %s and keeps the world and its edits", async (_action, act) => {
    const { session, edited } = await sessionWithFailingSaves();

    expect(await act(session)).toBe(false);

    const view = session.view();
    expect(view.world?.name).toBe("World 1");
    expect(edited.placements).toBe(2);
    expect(view.unsavedEdits).toBe(true);
    expect(view.fileError).toContain(
      `"World 1" has edits that weren't saved (the disk failed) · retry the save, export the world or discard the unsaved edits to go back to its last save`,
    );
  });

  it("discards the edits since the last save on request, then opens another world though saving still fails", async () => {
    const { session, edited, repository } = await sessionWithFailingSaves();
    const other = repository.seed({
      name: "Other",
      bundleVersion: "test",
      view: { targetX: 0, targetY: 0, targetZ: 0, distance: 2600, yaw: 0, pitch: 0.75 },
      disclaimer: "disclaimer",
      ...DEFAULT_WORLD_DOCUMENT,
    });

    expect(await session.discardUnsavedEdits()).toBe(true);
    const discarded = session.view();
    const kept = edited.placements;
    const opened = await session.openWorld(other.id);

    expect({
      kept,
      world: discarded.world?.name,
      save: discarded.world?.save,
      unsaved: discarded.unsavedEdits,
      error: discarded.fileError,
    }).toEqual({ kept: 1, world: "World 1", save: "saved", unsaved: false, error: null });
    expect({ opened, world: session.view().world?.name }).toEqual({ opened: true, world: "Other" });
    expect(repository.failSaves).toBe(true);
  });

  it("refuses Open of another world, then saves everything on Retry and lets the switch through", async () => {
    const { session, repository } = await sessionWithFailingSaves();
    const other = repository.seed({
      name: "Other",
      bundleVersion: "test",
      view: { targetX: 0, targetY: 0, targetZ: 0, distance: 2600, yaw: 0, pitch: 0.75 },
      disclaimer: "disclaimer",
      ...DEFAULT_WORLD_DOCUMENT,
    });

    expect(await session.openWorld(other.id)).toBe(false);
    expect(session.view().world?.name).toBe("World 1");

    repository.failSaves = false;
    await session.retrySave();
    expect(repository.storedPlacements()).toBe(2);
    expect(session.view().unsavedEdits).toBe(false);
    expect(session.view().world?.save).toBe("saved");

    expect(await session.openWorld(other.id)).toBe(true);
    expect(session.view().world?.name).toBe("Other");
  });

  it("reads a world's versions once when it opens, and says so when they can't be read", async () => {
    const versions = { reads: 0, fail: false };
    const readVersions = (stored: IWorldRepository) => async (id: string) => {
      versions.reads++;
      if (versions.fail) throw new Error("the versions can't be read");
      return stored.versions(id);
    };
    const { session } = await sessionOnIndexedDb({
      storage: (stored) =>
        new Proxy(stored, {
          get: (target, key, receiver) =>
            key === "versions" ? readVersions(target) : Reflect.get(target, key, receiver),
        }),
    });
    const first = session.view().world?.id ?? "";
    await session.newWorld("Other");
    versions.reads = 0;
    const opened = await session.openWorld(first);
    const readsToOpen = versions.reads;
    versions.fail = true;
    const other = session.view().worlds.find((world) => world.name === "Other")?.id ?? "";
    await session.openWorld(other);

    expect({ opened, readsToOpen, told: session.view().storageWarnings }).toEqual({
      opened: true,
      readsToOpen: 1,
      told: [
        "The saved versions of Other can't be read here (the versions can't be read). The layout itself opened and is saved as usual.",
      ],
    });
  });

  it("saves an unnamed version under the name offered for it, past the names already taken", async () => {
    const { session } = await sessionOnIndexedDb();
    for (let i = 0; i < 3; i++) await session.saveVersion("");
    const first = session.versions.find((saved) => saved.name === "Version 1");
    await session.removeVersion(session.view().world?.id ?? "", first?.version ?? 0);
    const offered = unusedVersionName(session.versions);
    await session.saveVersion("");

    expect(offered).toBe("Version 4");
    expect(session.versions.map((saved) => saved.name).toSorted()).toEqual([
      "Version 2",
      "Version 3",
      offered,
    ]);
  });

  it("refuses to discard when the browser cleared the saved copy and storing it again failed, and keeps the tab's world", async () => {
    const origin = new IDBFactory();
    const disk = { full: false };
    const { session, edited } = await sessionOnIndexedDb({
      origin,
      storage: (stored) => worldWritesOnFullDisk(stored, disk, ["save", "restore"]),
    });
    session.placementsEdited(edited.place(0));
    await expectWhenNotified(session, () => expect(session.view().world?.save).toBe("saved"));
    disk.full = true;
    session.placementsEdited(edited.place(1));
    await expectWhenNotified(session, () => expect(session.view().world?.save).toBe("failed"));
    await clearSiteData(origin);
    await session.keepStoredWorld();

    const leftForNew = await session.newWorld("Other");
    const refusal = session.view().fileError;
    const discarded = await session.discardUnsavedEdits();
    const view = session.view();

    expect({
      leftForNew,
      refusal,
      discarded,
      world: view.world?.name,
      kept: edited.placements,
      unsaved: view.unsavedEdits,
      error: view.fileError,
    }).toEqual({
      leftForNew: false,
      refusal: `Can't start a new world yet: "World 1" has edits that weren't saved (this browser's storage for the site is full) · retry the save or export the world`,
      discarded: false,
      world: "World 1",
      kept: 2,
      unsaved: true,
      error:
        "discarding the unsaved edits failed: this browser cleared the world's saved copy, so there's no last save to go back to. Export a .brr.zip to keep it",
    });
  });

  it("refuses to discard when a save found the copy cleared and couldn't store it again", async () => {
    const origin = new IDBFactory();
    const disk = { full: false };
    const { session, edited } = await sessionOnIndexedDb({
      origin,
      storage: (stored) => watchingNothing(worldWritesOnFullDisk(stored, disk, ["restore"])),
    });
    session.placementsEdited(edited.place(0));
    await expectWhenNotified(session, () =>
      expect(session.view().world).toMatchObject({ save: "saved", placements: 1 }),
    );
    await clearSiteData(origin);
    disk.full = true;
    session.placementsEdited(edited.place(1));
    await expectWhenNotified(session, () => expect(session.view().world?.save).toBe("failed"));

    const discarded = await session.discardUnsavedEdits();
    const error = session.view().fileError;
    const leftForNew = await session.newWorld("Other");
    const view = session.view();

    expect({
      discarded,
      error,
      leftForNew,
      refusal: view.fileError,
      world: view.world?.name,
      kept: edited.placements,
      unsaved: view.unsavedEdits,
    }).toEqual({
      discarded: false,
      error:
        "discarding the unsaved edits failed: this browser cleared the world's saved copy, so there's no last save to go back to. Export a .brr.zip to keep it",
      leftForNew: false,
      refusal: `Can't start a new world yet: "World 1" has edits that weren't saved (this browser's storage for the site is full) · retry the save or export the world`,
      world: "World 1",
      kept: 2,
      unsaved: true,
    });
  });

  it("refuses to discard, saying the world was deleted, when another tab deleted the open world, and keeps the tab's world and edits without storing the world again", async () => {
    vi.stubGlobal("navigator", {});
    const origin = new IDBFactory();
    const deleting = await sessionOnIndexedDb({ origin });
    deleting.session.placementsEdited(deleting.edited.place(0));
    await expectWhenNotified(deleting.session, () =>
      expect(deleting.session.view().unsavedEdits).toBe(false),
    );
    const id = deleting.session.view().world?.id ?? "";
    const holding = await sessionOnIndexedDb({ origin, storage: watchingNothing });
    await deleting.session.deleteWorld(id);
    holding.session.placementsEdited(holding.edited.place(1));
    await vi.waitFor(() => expect(holding.session.view().world?.save).toBe("deleted"));
    const placementsBefore = holding.edited.placements;

    const discarded = await holding.session.discardUnsavedEdits();
    const view = holding.session.view();
    const reloaded = await sessionOnIndexedDb({ origin });
    const listed = (await reloaded.repository.list()).map((world) => world.id);

    expect({
      discarded,
      error: view.fileError,
      world: view.world?.id,
      kept: holding.edited.placements,
      listed: listed.includes(id),
    }).toEqual({
      discarded: false,
      error: DELETED_WORLD_TOLD,
      world: id,
      kept: placementsBefore,
      listed: false,
    });
  });

  it.each([
    ["the deleting tab's open world", true],
    ["a world the deleting tab hasn't open", false],
  ])(
    "drops %s from the Worlds list of every other open tab once it's deleted, without listing again",
    async (_world, openInDeletingTab) => {
      const origin = new IDBFactory();
      const deleting = await sessionOnIndexedDb({ origin });
      deleting.session.placementsEdited(deleting.edited.place(0));
      await expectWhenNotified(deleting.session, () =>
        expect(deleting.session.view().unsavedEdits).toBe(false),
      );
      const doomed = deleting.session.view().world?.id ?? "";
      expect(await deleting.session.newWorld("Second")).toBe(true);
      const kept = deleting.session.view().world?.id ?? "";
      const others = [await sessionOnIndexedDb({ origin }), await sessionOnIndexedDb({ origin })];
      for (const other of others) expect(await other.session.openWorld(kept)).toBe(true);
      const onDoomed = openInDeletingTab ? await deleting.session.openWorld(doomed) : true;
      const before = others.map(listedWorldNames);

      expect(await deleting.session.deleteWorld(doomed)).toBe(true);
      await vi.waitFor(() => {
        for (const other of others) expect(listedWorldNames(other)).toEqual(["Second"]);
      });

      expect({
        onDoomed,
        before,
        after: others.map(listedWorldNames),
        deleting: listedWorldNames(deleting),
      }).toEqual({
        onDoomed: true,
        before: [
          ["Second", "World 1"],
          ["Second", "World 1"],
        ],
        after: [["Second"], ["Second"]],
        deleting: ["Second"],
      });
    },
  );

  it("refuses to discard, saying this tab deleted the world, when the tab's own delete left it on that world because the next world failed to open, and keeps its edits without storing the world again", async () => {
    const origin = new IDBFactory();
    const { session, repository, edited } = await sessionOnIndexedDb({ origin });
    const id = session.view().world?.id ?? "";
    session.placementsEdited(edited.place(0));
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    vi.spyOn(repository, "save").mockRejectedValue(new Error("the disk is full"));
    session.placementsEdited(edited.place(1));
    await expectWhenNotified(session, () => expect(session.view().world?.save).toBe("failed"));
    vi.spyOn(repository, "create").mockRejectedValueOnce(new Error("the disk failed"));
    await session.deleteWorld(id);
    const placementsBefore = edited.placements;

    const discarded = await session.discardUnsavedEdits();
    const view = session.view();
    const reloaded = await sessionOnIndexedDb({ origin });
    const listed = (await reloaded.repository.list()).map((world) => world.id);

    expect({
      discarded,
      error: view.fileError,
      world: view.world?.id,
      kept: edited.placements,
      listed: listed.includes(id),
    }).toEqual({
      discarded: false,
      error:
        "World 1 was deleted in this tab, so this tab doesn't save it again. Open another world, or export a .brr.zip to keep what's here.",
      world: id,
      kept: placementsBefore,
      listed: false,
    });
  });

  it("aren't saved back into their world by Retry once it was deleted and the next world failed to open, so it stays deleted and isn't reported saved or announced to other tabs", async () => {
    const origin = new IDBFactory();
    const { session, repository, container, edited } = await sessionOnIndexedDb({ origin });
    const id = session.view().world?.id ?? "";
    session.placementsEdited(edited.place(0));
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    const save = vi.spyOn(repository, "save").mockRejectedValue(new Error("the disk is full"));
    session.placementsEdited(edited.place(1));
    await expectWhenNotified(session, () => expect(session.view().world?.save).toBe("failed"));
    vi.spyOn(repository, "create").mockRejectedValueOnce(new Error("the disk failed"));

    const deleted = await session.deleteWorld(id);
    save.mockRestore();
    const told = vi.spyOn(container.get(WORLD_SAVES), "announce");
    await session.retrySave();
    const afterRetry = session.view().world?.save;
    const reloaded = await sessionOnIndexedDb({ origin });

    expect({
      deleted,
      afterRetry,
      toldOtherTabs: told.mock.calls.map(([world]) => world),
      listed: (await reloaded.repository.list()).some((world) => world.id === id),
    }).toEqual({ deleted: false, afterRetry: "deleted", toldOtherTabs: [], listed: false });
  });
});

async function secondsPass(seconds: number): Promise<void> {
  for (let second = 0; second < seconds; second += 1) {
    await vi.advanceTimersByTimeAsync(1_000);
    for (let turn = 0; turn < 10; turn += 1) await new Promise((next) => setImmediate(next));
  }
}

describe("a save that failed", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is tried again by itself for as long as it keeps failing, with no edit and no Retry, without reporting the same failure again, and stores the edits once what stopped it is gone", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { session, repository, outcomes } = await sessionWithFailingSaves();
    const reported = outcomes.latest()?.serial;
    const saves = vi.spyOn(repository, "save");
    await vi.advanceTimersByTimeAsync(60_000);
    const stillFailing = {
      triedAgain: saves.mock.calls.length > 1,
      reportedAgain: outcomes.latest()?.serial !== reported,
      save: session.view().world?.save,
      stored: repository.storedPlacements(),
    };

    repository.failSaves = false;
    await vi.advanceTimersByTimeAsync(600_000);

    const { world, unsavedEdits, fileError } = session.view();
    expect({
      stillFailing,
      save: world?.save,
      stored: repository.storedPlacements(),
      unsavedEdits,
      fileError,
    }).toEqual({
      stillFailing: { triedAgain: true, reportedAgain: false, save: "failed", stored: 1 },
      save: "saved",
      stored: 2,
      unsavedEdits: false,
      fileError: null,
    });
  });

  it("waits for the page to be hidden or shown, not for a timer, before it's tried again after the site's storage was full, and stores the edits then", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { session, repository } = await sessionWithFullStorage(2);
    await vi.advanceTimersByTimeAsync(600_000);
    const afterWaiting = session.view().world?.save;

    await session.saveAgainIfFailed();

    expect({
      afterWaiting,
      save: session.view().world?.save,
      stored: repository.storedPlacements(),
      unsavedEdits: session.view().unsavedEdits,
    }).toEqual({ afterWaiting: "failed", save: "saved", stored: 1, unsavedEdits: false });
  });

  it("is tried again by itself when it was the print sheets', with nothing else changed, without reporting the same failure again", async () => {
    const { session, repository, container, renameSheets, storedSheets } = await sheetedWorld();
    const outcomes = container.get(OUTCOMES);
    const putSheetSets = repository.putSheetSets.bind(repository);
    let failing = true;
    const writes = vi.spyOn(repository, "putSheetSets").mockImplementation(async (...args) => {
      if (failing) throw new DOMException("The disk is not ready.", "UnknownError");
      return putSheetSets(...args);
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });

    renameSheets("Yard sheet");
    await vi.waitFor(() => expect(session.view().world?.save).toBe("failed"));
    const reported = outcomes.latest()?.serial;
    const asked = writes.mock.calls.length;
    await secondsPass(60);
    const stillFailing = {
      triedAgain: writes.mock.calls.length > asked,
      reportedAgain: outcomes.latest()?.serial !== reported,
      save: session.view().world?.save,
    };
    failing = false;
    await secondsPass(300);
    await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));

    expect({
      stillFailing,
      save: session.view().world?.save,
      fileError: session.view().fileError,
      stored: (await storedSheets()).includes("Yard sheet"),
    }).toEqual({
      stillFailing: { triedAgain: true, reportedAgain: false, save: "failed" },
      save: "saved",
      fileError: null,
      stored: true,
    });
  });

  it("stores print sheets a full disk refused soon after a later edit is saved", async () => {
    const { session, edited, renameSheets, storedSheets } = await sheetedWorld();
    const makeRoom = refuseSheetSetWrites(Number.POSITIVE_INFINITY);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    renameSheets("Yard sheet");
    await vi.waitFor(() => expect(session.view().world?.save).toBe("failed"));
    makeRoom();

    session.placementsEdited(edited.place(0));
    await secondsPass(10);
    await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));

    expect({
      save: session.view().world?.save,
      stored: (await storedSheets()).includes("Yard sheet"),
    }).toEqual({ save: "saved", stored: true });
  });

  it.each([
    { world: "QuotaExceededError", sheets: "UnknownError", triedAgain: false },
    { world: "UnknownError", sheets: "QuotaExceededError", triedAgain: true },
  ])(
    "follows the world's own $world when print sheets fail with $sheets too",
    async ({ world, sheets, triedAgain }) => {
      const { session, edited, repository, renameSheets } = await sheetedWorld();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      vi.spyOn(repository, "putSheetSets").mockRejectedValue(new DOMException("Refused.", sheets));
      const saves = vi
        .spyOn(repository, "save")
        .mockRejectedValue(new DOMException("Refused.", world));
      session.placementsEdited(edited.place(0));
      await vi.waitFor(() => expect(session.view().fileError).toMatch(/^saving failed/u));
      renameSheets("Yard sheet");
      await vi.waitFor(() => expect(session.view().fileError).toMatch(/print sheets/u));
      await session.saveAgainIfFailed();
      const asked = saves.mock.calls.length;

      await secondsPass(60);

      expect(saves.mock.calls.length > asked).toBe(triedAgain);
    },
  );

  it("doesn't report a failing check of the stored copy again when the save fails otherwise", async () => {
    const { session, edited, repository, container } = await sessionOnIndexedDb({
      storage: watchingNothing,
    });
    session.placementsEdited(edited.place(0));
    await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));
    const outcomes = container.get(OUTCOMES);
    const checks = vi
      .spyOn(repository, "checkStored")
      .mockRejectedValue(new DOMException("The database couldn't be opened.", "UnknownError"));
    vi.spyOn(repository, "save").mockRejectedValue(
      new DOMException("The disk is not ready.", "UnknownError"),
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    await session.keepStoredWorld();
    session.placementsEdited(edited.place(1));
    await vi.waitFor(() => expect(session.view().fileError).toMatch(/^saving failed/u));
    const reported = outcomes.latest()?.serial;
    const asked = checks.mock.calls.length;

    await secondsPass(60);

    expect({
      checkedAgain: checks.mock.calls.length > asked + 1,
      reportedAgain: outcomes.latest()?.serial !== reported,
    }).toEqual({ checkedAgain: true, reportedAgain: false });
  });

  it("clears by itself when it was a check of the stored copy that failed once", async () => {
    const { session, edited, repository } = await sessionOnIndexedDb({ storage: watchingNothing });
    session.placementsEdited(edited.place(0));
    await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));
    vi.spyOn(repository, "checkStored").mockRejectedValueOnce(
      new DOMException("The database couldn't be opened.", "UnknownError"),
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });

    await session.keepStoredWorld();
    const unconfirmed = session.view().world?.save;
    await secondsPass(10);
    await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));

    const { world, fileError } = session.view();
    expect({ unconfirmed, save: world?.save, fileError }).toEqual({
      unconfirmed: "failed",
      save: "saved",
      fileError: null,
    });
  });

  it("says to export and reload while the browser has lost its link to storage, still exports, and saves by itself if the link comes back", async () => {
    const origin = new LinkLosingIndexedDb();
    const { session, edited, repository } = await sessionOnIndexedDb({
      origin,
      storage: watchingNothing,
    });
    session.placementsEdited(edited.place(0));
    await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));
    const id = session.view().world?.id ?? "";
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    origin.lost = true;

    await session.keepStoredWorld();
    const checked = session.view().fileError;
    session.placementsEdited(edited.place(1));
    await secondsPass(60);
    await vi.waitFor(() => expect(session.view().fileError).toMatch(/^saving failed/u));
    const edit = session.view().fileError;
    const exported = await repository.readArchive((await session.exportWorld()).bytes);
    origin.lost = false;
    await secondsPass(600);
    await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));

    const advice =
      "this browser lost its connection to the site's storage. If this message stays, export the world (File menu, .brr.zip), then reload the page.";
    expect({ checked, edit }).toEqual({
      checked: `World 1 isn't being saved: ${advice}`,
      edit: `saving failed: ${advice}`,
    });
    expect(exported.ok && exported.value.shards.flatMap((shard) => shard.placements)).toHaveLength(
      2,
    );
    expect(session.view()).toMatchObject({ fileError: null, world: { save: "saved" } });
    expect(await placementsStoredIn(repository, id)).toBe(2);
  });

  it("isn't tried again, by itself or when the page is hidden or shown, once another tab deleted the world, which stays deleted", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { session, repository } = await sessionWithFailingSaves();
    const id = session.view().world?.id ?? "";
    await repository.remove(id);
    await repository.tombstone(id);
    await session.keepStoredWorld();
    repository.failSaves = false;
    const saves = vi.spyOn(repository, "save");

    await vi.advanceTimersByTimeAsync(600_000);
    await session.saveAgainIfFailed();

    expect({
      stored: (await repository.list()).map((world) => world.id),
      save: session.view().world?.save,
      triedAgain: saves.mock.calls.length,
    }).toEqual({ stored: [], save: "deleted", triedAgain: 0 });
  });
});

function worldWritesOnFullDisk(
  stored: IWorldRepository,
  disk: { readonly full: boolean },
  writes: ReadonlyArray<"save" | "restore" | "putImportedFiles">,
): IWorldRepository {
  const failing = new Set<PropertyKey>(writes);
  return new Proxy(stored, {
    get: (target, key, receiver) => {
      const value: unknown = Reflect.get(target, key, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]): unknown => {
        if (failing.has(key) && disk.full) {
          throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        }
        return Reflect.apply(value, target, args);
      };
    },
  });
}

class HeldSheetSetRepository extends FailingSaveRepository {
  failSheetSets = false;
  holdSaves = false;
  undoHistoryHeldBy: Promise<void> | null = null;
  private readonly held: Array<() => void> = [];
  private readonly heldSaves: Array<() => void> = [];

  override save(id: string, change: WorldChange): Promise<WorldIndexEntry> {
    if (!this.holdSaves) return super.save(id, change);
    return new Promise((resolve, reject) => {
      this.heldSaves.push(() => void super.save(id, change).then(resolve, reject));
    });
  }

  savesHeld(): number {
    return this.heldSaves.length;
  }

  finishSaves(): void {
    for (const save of this.heldSaves.splice(0)) save();
  }

  override async putUndoHistory(id: string, history: unknown): Promise<void> {
    await this.undoHistoryHeldBy;
    return super.putUndoHistory(id, history);
  }

  override putSheetSets(id: string, sets: unknown): Promise<void> {
    return new Promise((resolve, reject) => {
      this.held.push(() => {
        if (this.failSheetSets)
          reject(new DOMException("The quota has been exceeded.", "QuotaExceededError"));
        else void super.putSheetSets(id, sets).then(resolve);
      });
    });
  }

  heldWrites(): number {
    return this.held.length;
  }

  settle(): void {
    for (const write of this.held.splice(0)) write();
  }
}

class RecordingWorldSaves implements IWorldSaves {
  readonly announced: string[] = [];

  announce(id: string): void {
    this.announced.push(id);
  }

  listen(): () => void {
    return () => undefined;
  }

  tell(): void {}

  hear(): () => void {
    return () => undefined;
  }
}

async function sessionWithHeldSheetSets() {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
  container.rebind(LINK_PROGRESS_SHARE).toConstantValue(silentPeers);
  container.rebind(SCENE_BACKEND).toConstantValue(new StubSceneBackend());
  const repository = new HeldSheetSetRepository();
  container.rebind(WORLD_REPOSITORY).toConstantValue(repository);
  const saves = new RecordingWorldSaves();
  container.rebind(WORLD_SAVES).toConstantValue(saves);
  const assets = new CountingAssetCache();
  container.rebind(ASSET_CACHE).toConstantValue(assets);
  const session = startedSession(container);
  const edited = new BaseplateWorld();
  await session.start(edited, "test");
  expect(session.view().unsavedEdits).toBe(false);
  return {
    session,
    repository,
    saves,
    assets,
    edited,
    camera: container.get(EDITOR_CAMERA),
    sheetSets: container.get(SHEET_SETS),
    outcomes: container.get(OUTCOMES),
  };
}

function savedSince(outcomes: IOutcomes, serial: number): number {
  return outcomes
    .recent()
    .filter(
      (reported) =>
        reported.serial > serial &&
        reported.action.name === "Save" &&
        reported.outcome.status === "applied",
    ).length;
}

async function refusePrintSheets(
  session: IWorldSession,
  repository: HeldSheetSetRepository,
  sheetSets: ISheetSets,
): Promise<void> {
  repository.failSheetSets = true;
  sheetSets.add("plan-0");
  repository.settle();
  await vi.waitFor(() => expect(repository.heldWrites()).toBe(1));
  repository.settle();
  await vi.waitFor(() => expect(session.view().world?.save).toBe("failed"));
  repository.failSheetSets = false;
}

function deleteDatabase(factory: IDBFactory, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(name);
    request.addEventListener("success", () => resolve());
    request.addEventListener("error", () => reject(request.error));
  });
}

function refuseSheetSetWrites(refusals: number): () => void {
  const put = IDBObjectStore.prototype.put;
  let left = refusals;
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function refusedWhileFull(
    this: IDBObjectStore,
    ...args: Parameters<typeof put>
  ) {
    if (this.name === "sheet-sets" && left > 0) {
      left -= 1;
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    }
    return put.apply(this, args);
  });
  return () => {
    left = 0;
  };
}

function refuseOnceOnCommit(storeName: string): void {
  const put = IDBObjectStore.prototype.put;
  const { mockRestore } = vi
    .spyOn(IDBObjectStore.prototype, "put")
    .mockImplementation(function refusedOnCommit(
      this: IDBObjectStore,
      ...args: Parameters<typeof put>
    ) {
      const request = put.apply(this, args);
      if (this.name !== storeName) return request;
      mockRestore();
      const { transaction } = this;
      request.addEventListener("success", () => {
        transaction.abort();
        const error = new DOMException("The quota has been exceeded.", "QuotaExceededError");
        Object.defineProperty(transaction, "error", { value: error });
      });
      return request;
    });
}

it.each(["world's own copy", "world list"])(
  "stores the open world again after the browser cleared the %s and full storage refused the list entry once",
  async (cleared) => {
    const origin = new IDBFactory();
    const { session, edited, repository } = await sessionOnIndexedDb({
      origin,
      storage: watchingNothing,
    });
    session.placementsEdited(edited.place(0));
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    const id = session.view().world?.id ?? "";
    await deleteDatabase(
      origin,
      cleared === "world list" ? WORLD_INDEX_DATABASE : worldDatabaseName(id),
    );
    refuseOnceOnCommit("worlds");

    await session.keepStoredWorld();
    const read = await repository.read(id);

    expect({
      save: session.view().world?.save,
      told: session.view().fileError,
      listed: (await repository.list()).map((world) => world.id),
      placements: read.ok ? read.value.manifest.placements : read.issues,
    }).toEqual({ save: "saved", told: WORLD_1_STORED_AGAIN, listed: [id], placements: 1 });
  },
);

it("deletes a world once the cached part files are freed when full storage refuses its tombstone once", async () => {
  const tab = await sessionOnIndexedDb();
  const id = tab.session.view().world?.id ?? "";
  await tab.session.newWorld("Other");
  refuseOnceOnCommit("deleted");

  const deleted = await tab.session.deleteWorld(id);
  const listed = (await tab.repository.list()).map((world) => world.name);

  expect({ deleted, listed }).toEqual({ deleted: true, listed: ["Other"] });
});

describe("print sheet sets", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("count as unsaved work while a write is in flight and not once it settles, and tell other tabs of the stored write once", async () => {
    const { session, repository, saves, sheetSets } = await sessionWithHeldSheetSets();

    sheetSets.add("plan-0");
    const whileWriting = { unsavedEdits: session.view().unsavedEdits, told: [...saves.announced] };
    repository.settle();

    expect(whileWriting).toEqual({ unsavedEdits: true, told: [] });
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    await sessionQueueFinished(session);
    expect(session.view().world?.save).toBe("saved");
    expect(saves.announced).toEqual(["world-1"]);
  });

  it.each<
    readonly [
      string,
      (held: Awaited<ReturnType<typeof sessionWithHeldSheetSets>>) => Promise<void>,
      boolean,
      { readonly whileSaving: boolean; readonly afterSave: boolean; readonly save: string },
    ]
  >([
    [
      "a placement it stores",
      async ({ session, edited }) => session.placementsEdited(edited.place(0)),
      false,
      { whileSaving: true, afterSave: false, save: "saved" },
    ],
    [
      "a placement it fails to store",
      async ({ session, edited }) => session.placementsEdited(edited.place(0)),
      true,
      { whileSaving: true, afterSave: true, save: "failed" },
    ],
    [
      "only a moved camera",
      async ({ session, camera }) => {
        camera.orbit(5, 0);
        session.pollCamera();
        await vi.advanceTimersByTimeAsync(500);
      },
      false,
      { whileSaving: false, afterSave: false, save: "saved" },
    ],
  ])(
    "settling while a save carrying %s is in flight, keep the world unsaved exactly while that save holds edits it hasn't stored",
    async (_carrying, startSave, fails, expected) => {
      const held = await sessionWithHeldSheetSets();
      const { session, repository, saves, sheetSets } = held;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      repository.holdSaves = true;
      await startSave(held);
      await vi.waitFor(() => expect(repository.savesHeld()).toBe(1));

      sheetSets.add("plan-0");
      repository.settle();
      await vi.waitFor(() => expect(saves.announced).toEqual(["world-1"]));
      const whileSaving = session.view().unsavedEdits;
      repository.failSaves = fails;
      repository.finishSaves();
      await expectWhenNotified(session, () =>
        expect(session.view().world?.save).not.toBe("saving"),
      );

      expect({
        whileSaving,
        afterSave: session.view().unsavedEdits,
        save: session.view().world?.save,
      }).toEqual(expected);
    },
  );

  it("free the cached part files and are stored on a second try when the site's storage is full, telling other tabs once", async () => {
    const { session, repository, saves, assets, sheetSets } = await sessionWithHeldSheetSets();
    repository.failSheetSets = true;

    sheetSets.add("plan-0");
    repository.settle();
    await vi.waitFor(() => expect(repository.heldWrites()).toBe(1));
    repository.failSheetSets = false;
    repository.settle();
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    await sessionQueueFinished(session);

    expect({
      save: session.view().world?.save,
      fileError: session.view().fileError,
      cleared: assets.cleared,
      told: saves.announced,
    }).toEqual({ save: "saved", fileError: null, cleared: 1, told: ["world-1"] });
    expect(await repository.sheetSets("world-1")).toMatchObject({
      plans: { "plan-0": sheetSets.sets("plan-0").map(() => expect.any(Object)) },
    });
  });

  it("report a write the full storage refuses again after one retry in the plain words of a failed save, stay unsaved, tell no other tab, and are stored by Retry, which tells them once", async () => {
    const { session, repository, saves, assets, sheetSets } = await sessionWithHeldSheetSets();
    repository.failSheetSets = true;

    sheetSets.add("plan-0");
    repository.settle();
    await vi.waitFor(() => expect(repository.heldWrites()).toBe(1));
    repository.settle();
    await expectWhenNotified(session, () => expect(session.view().world?.save).toBe("failed"));
    const failed = session.view();
    const clearedOnFailure = assets.cleared;
    const toldOfTheFailure = [...saves.announced];
    repository.failSheetSets = false;
    const retrying = session.retrySave();
    await vi.waitFor(() => expect(repository.heldWrites()).toBe(1));
    repository.settle();
    await retrying;

    expect({
      fileError: failed.fileError,
      unsavedEdits: failed.unsavedEdits,
      clearedOnFailure,
    }).toEqual({
      fileError:
        "saving the print sheets failed: this browser's storage for the site is full. They stay in this tab and are saved with the next change.",
      unsavedEdits: true,
      clearedOnFailure: 1,
    });
    expect(session.view()).toMatchObject({ fileError: null, unsavedEdits: false });
    expect(session.view().world?.save).toBe("saved");
    expect(await repository.sheetSets("world-1")).toMatchObject({
      plans: { "plan-0": sheetSets.sets("plan-0").map(() => expect.any(Object)) },
    });
    expect({ toldOfTheFailure, toldAfterRetry: saves.announced }).toEqual({
      toldOfTheFailure: [],
      toldAfterRetry: ["world-1"],
    });
  });
  it("are stored again with a world whose database and listing the browser cleared, after this tab's save has stored and listed it again, which tells other tabs once, so a reload with no sheet-set change still has them", async () => {
    const factory = new IDBFactory();
    const { session, edited, container } = await sessionOnIndexedDb({
      origin: factory,
      storage: watchingNothing,
    });
    const sheetSets = container.get(SHEET_SETS);
    const yard = sheetSets.add("plan-0");
    sheetSets.update("plan-0", yard.id, { name: "Yard sheet" });
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    const names = sheetSets.sets("plan-0").map((set) => set.name);
    const id = session.view().world?.id ?? "";
    await deleteDatabase(factory, worldDatabaseName(id));
    await deleteDatabase(factory, WORLD_INDEX_DATABASE);
    const told = vi.spyOn(container.get(WORLD_SAVES), "announce");

    session.placementsEdited(edited.place(1));
    await expectWhenNotified(session, () =>
      expect(session.view().fileError).toMatch(/^This browser cleared the saved copy/u),
    );
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    const toldOfTheRestore = told.mock.calls.map(([world]) => world);
    const reloaded = await sessionOnIndexedDb({ origin: factory });
    const reloadedSets = reloaded.container.get(SHEET_SETS);

    expect(toldOfTheRestore).toEqual([id]);
    expect(reloaded.session.view().world?.id).toBe(id);
    expect(names).toContain("Yard sheet");
    await vi.waitFor(() =>
      expect(reloadedSets.sets("plan-0").map((set) => set.name)).toEqual(names),
    );
  });

  it("reach other tabs in one notice when a save that only moved the camera stores a world the browser cleared again", async () => {
    const factory = new IDBFactory();
    const { session, container } = await sessionOnIndexedDb({
      origin: factory,
      storage: watchingNothing,
    });
    const sheetSets = container.get(SHEET_SETS);
    const yard = sheetSets.add("plan-0");
    sheetSets.update("plan-0", yard.id, { name: "Yard sheet" });
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    const id = session.view().world?.id ?? "";
    await deleteDatabase(factory, worldDatabaseName(id));
    const told = vi.spyOn(container.get(WORLD_SAVES), "announce");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });

    container.get(EDITOR_CAMERA).orbit(5, 0);
    session.pollCamera();
    await vi.advanceTimersToNextTimerAsync();
    await expectWhenNotified(session, () =>
      expect(session.view().fileError).toMatch(/^This browser cleared the saved copy/u),
    );
    await expectWhenNotified(session, () => expect(session.view().world?.save).toBe("saved"));

    expect(told.mock.calls.map(([world]) => world)).toEqual([id]);
  });

  it("are stored again with a world the browser cleared once the cached part files are freed, when the site's storage refuses them once", async () => {
    const factory = new IDBFactory();
    const { session, edited, container } = await sessionOnIndexedDb({
      origin: factory,
      storage: watchingNothing,
    });
    const sheetSets = container.get(SHEET_SETS);
    const yard = sheetSets.add("plan-0");
    sheetSets.update("plan-0", yard.id, { name: "Yard sheet" });
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    const names = sheetSets.sets("plan-0").map((set) => set.name);
    const name = session.view().world?.name ?? "";
    await deleteDatabase(factory, worldDatabaseName(session.view().world?.id ?? ""));
    const cleared = vi.spyOn(container.get(ASSET_CACHE), "clear");
    const put = IDBObjectStore.prototype.put;
    let refusals = 1;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function fullOnce(
      this: IDBObjectStore,
      ...args: Parameters<typeof put>
    ) {
      if (this.name === "sheet-sets" && refusals > 0) {
        refusals -= 1;
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }
      return put.apply(this, args);
    });

    session.placementsEdited(edited.place(1));
    await expectWhenNotified(session, () =>
      expect(session.view().fileError).toMatch(/^This browser cleared the saved copy/u),
    );
    const restored = session.view();
    const reloaded = await sessionOnIndexedDb({ origin: factory });
    const reloadedSets = reloaded.container.get(SHEET_SETS);

    expect({
      fileError: restored.fileError,
      save: restored.world?.save,
      unsavedEdits: restored.unsavedEdits,
      cleared: cleared.mock.calls.length,
    }).toEqual({
      fileError: `This browser cleared the saved copy of ${name}. It's saved again from this tab. Export a .brr.zip to keep a copy outside the browser.`,
      save: "saved",
      unsavedEdits: false,
      cleared: 1,
    });
    await vi.waitFor(() =>
      expect(reloadedSets.sets("plan-0").map((set) => set.name)).toEqual(names),
    );
  });

  it("say in plain words, beside the cleared-copy notice, that a world saved again from the tab couldn't store its print sheets, keep the notice through a Retry that fails again, and store them on a Retry with room", async () => {
    const factory = new IDBFactory();
    const { session, edited, container } = await sessionOnIndexedDb({
      origin: factory,
      storage: watchingNothing,
    });
    const sheetSets = container.get(SHEET_SETS);
    const yard = sheetSets.add("plan-0");
    sheetSets.update("plan-0", yard.id, { name: "Yard sheet" });
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    const name = session.view().world?.name ?? "";
    await deleteDatabase(factory, worldDatabaseName(session.view().world?.id ?? ""));
    const put = IDBObjectStore.prototype.put;
    const storageFull = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function full(
      this: IDBObjectStore,
      ...args: Parameters<typeof put>
    ) {
      if (this.name === "sheet-sets") {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }
      return put.apply(this, args);
    });

    session.placementsEdited(edited.place(1));
    await expectWhenNotified(session, () =>
      expect(session.view().fileError).toMatch(/^This browser cleared the saved copy/u),
    );
    const failed = session.view();
    storageFull.mockImplementation(function stillFull(
      this: IDBObjectStore,
      ...args: Parameters<typeof put>
    ) {
      if (this.name === "sheet-sets") {
        throw new DOMException("The disk is not ready.", "UnknownError");
      }
      return put.apply(this, args);
    });
    await session.retrySave();
    const failedAgain = session.view();
    storageFull.mockRestore();
    await session.retrySave();
    const retried = session.view();
    const reloaded = await sessionOnIndexedDb({ origin: factory });
    const reloadedSets = reloaded.container.get(SHEET_SETS);

    const notice = `This browser cleared the saved copy of ${name}. It's saved again from this tab. Export a .brr.zip to keep a copy outside the browser.`;
    expect({
      fileError: failed.fileError,
      save: failed.world?.save,
      unsavedEdits: failed.unsavedEdits,
    }).toEqual({
      fileError: `${notice} Saving the print sheets failed: this browser's storage for the site is full. They stay in this tab and are saved with the next change.`,
      save: "failed",
      unsavedEdits: true,
    });
    expect({
      fileError: failedAgain.fileError,
      save: failedAgain.world?.save,
      unsavedEdits: failedAgain.unsavedEdits,
    }).toEqual({
      fileError: `${notice} Saving the print sheets failed: The disk is not ready. They stay in this tab and are saved with the next change.`,
      save: "failed",
      unsavedEdits: true,
    });
    expect({
      fileError: retried.fileError,
      save: retried.world?.save,
      unsavedEdits: retried.unsavedEdits,
    }).toEqual({ fileError: notice, save: "saved", unsavedEdits: false });
    await vi.waitFor(() =>
      expect(reloadedSets.sets("plan-0").map((set) => set.name)).toContain("Yard sheet"),
    );
  });

  it("are stored by Retry as they are now, not as the refused write left them, when a newer write still in flight is stored first, so the newest name is the one kept", async () => {
    const { session, repository, sheetSets } = await sessionWithHeldSheetSets();
    repository.failSheetSets = true;

    const yard = sheetSets.add("plan-0");
    sheetSets.update("plan-0", yard.id, { name: "Yard sheet" });
    repository.settle();
    await vi.waitFor(() => expect(repository.heldWrites()).toBe(1));
    repository.settle();
    await expectWhenNotified(session, () => expect(session.view().world?.save).toBe("failed"));
    await vi.waitFor(() => expect(repository.heldWrites()).toBe(1));
    repository.failSheetSets = false;
    const retrying = session.retrySave();
    await new Promise((resolve) => setImmediate(resolve));
    repository.settle();
    await vi.waitFor(() => expect(repository.heldWrites()).toBe(1));
    repository.settle();
    await retrying;

    expect(session.view()).toMatchObject({ fileError: null, unsavedEdits: false });
    expect(session.view().world?.save).toBe("saved");
    expect(await repository.sheetSets("world-1")).toMatchObject({
      plans: {
        "plan-0": [
          { name: "Main plan" },
          { name: "Table setup sheets" },
          { name: "Table plan" },
          { name: "Yard sheet" },
        ],
      },
    });
  });

  it("say a write the full storage refuses again after one retry as a refused Save, and Ctrl+S stores them before it says the world is saved", async () => {
    const { session, repository, sheetSets, outcomes } = await sessionWithHeldSheetSets();
    const said = () => latestSaid(outcomes);
    repository.failSheetSets = true;

    sheetSets.add("plan-0");
    repository.settle();
    await vi.waitFor(() => expect(repository.heldWrites()).toBe(1));
    repository.settle();
    await expectWhenNotified(session, () => expect(session.view().world?.save).toBe("failed"));
    const refused = said();
    repository.failSheetSets = false;
    const saving = session.saveWorld();
    await vi.waitFor(() => expect(repository.heldWrites()).toBe(1));
    const beforeStored = said();
    repository.settle();

    expect({
      refused,
      beforeStored,
      saved: await saving,
      said: said(),
      unsavedEdits: session.view().unsavedEdits,
    }).toEqual({
      refused: {
        status: "refused",
        headline: "Save",
        detail:
          "saving the print sheets failed: this browser's storage for the site is full. They stay in this tab and are saved with the next change.",
      },
      beforeStored: refused,
      saved: true,
      said: {
        status: "applied",
        headline: `Saved "${session.view().world?.name}" in this browser`,
        detail: SAVES_ITSELF,
      },
      unsavedEdits: false,
    });
  });

  it("keep Ctrl+S from saying the world is saved until a write still in flight lands, and then it says so once", async () => {
    const { session, repository, sheetSets, outcomes } = await sessionWithHeldSheetSets();
    const before = outcomes.latest()?.serial ?? 0;

    sheetSets.add("plan-0");
    await vi.waitFor(() => expect(repository.heldWrites()).toBe(1));
    let answered = false;
    const saving = session.saveWorld().then((saved) => {
      answered = true;
      return saved;
    });
    await new Promise((resolve) => setImmediate(resolve));
    const whileWriting = { answered, saved: savedSince(outcomes, before) };
    repository.settle();

    expect({
      whileWriting,
      saved: await saving,
      reported: savedSince(outcomes, before),
      unsavedEdits: session.view().unsavedEdits,
    }).toEqual({
      whileWriting: { answered: false, saved: 0 },
      saved: true,
      reported: 1,
      unsavedEdits: false,
    });
  });

  it("say the world is saved once the next change stores print sheets a full storage refused, in place of the refusal", async () => {
    const { session, repository, sheetSets, outcomes } = await sessionWithHeldSheetSets();
    repository.failSheetSets = true;

    sheetSets.add("plan-0");
    repository.settle();
    await vi.waitFor(() => expect(repository.heldWrites()).toBe(1));
    repository.settle();
    await expectWhenNotified(session, () => expect(session.view().world?.save).toBe("failed"));
    const refused = latestSaid(outcomes);
    repository.failSheetSets = false;
    sheetSets.add("plan-0");
    await vi.waitFor(() => expect(repository.heldWrites()).toBe(1));
    repository.settle();
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));

    expect({
      refused: refused?.status,
      save: session.view().world?.save,
      said: latestSaid(outcomes),
    }).toEqual({
      refused: "refused",
      save: "saved",
      said: {
        status: "applied",
        headline: `Saved "${session.view().world?.name}" in this browser`,
        detail: SAVES_ITSELF,
      },
    });
  });

  it("say the world is saved only once a world save still running lands, when refused print sheets store before it", async () => {
    const { session, repository, sheetSets, outcomes, edited } = await sessionWithHeldSheetSets();
    await refusePrintSheets(session, repository, sheetSets);
    const refusal = outcomes.latest()?.serial ?? 0;
    repository.holdSaves = true;

    session.placementsEdited(edited.place(0));
    await vi.waitFor(() => expect(repository.savesHeld()).toBe(1));
    sheetSets.add("plan-0");
    await vi.waitFor(() => expect(repository.heldWrites()).toBe(1));
    repository.settle();
    await vi.waitFor(() => expect(repository.heldWrites()).toBe(0));
    await vi.waitFor(async () =>
      expect(await repository.sheetSets("world-1")).toMatchObject({
        plans: { "plan-0": sheetSets.sets("plan-0").map(() => expect.any(Object)) },
      }),
    );
    await new Promise((resolve) => setImmediate(resolve));
    const whileWorldSaving = {
      saved: savedSince(outcomes, refusal),
      stored: repository.storedPlacements(),
    };
    repository.holdSaves = false;
    repository.finishSaves();
    await expectWhenNotified(session, () => expect(session.view().world?.save).toBe("saved"));

    expect({
      whileWorldSaving,
      saved: savedSince(outcomes, refusal),
      stored: repository.storedPlacements(),
      save: session.view().world?.save,
    }).toEqual({
      whileWorldSaving: { saved: 0, stored: 0 },
      saved: 1,
      stored: 1,
      save: "saved",
    });
  });

  it("land without clearing the unsaved mark of a placement whose undo history is still being written", async () => {
    const { session, repository, sheetSets, edited } = await sessionWithHeldSheetSets();
    const undoHistory = Promise.withResolvers<void>();
    repository.undoHistoryHeldBy = undoHistory.promise;
    const seen = () => ({
      unsavedEdits: session.view().unsavedEdits,
      placements: session.view().world?.placements,
      save: session.view().world?.save,
    });

    session.placementsEdited(edited.place(0));
    sheetSets.add("plan-0");
    await vi.waitFor(() => expect(repository.storedPlacements()).toBe(1));
    repository.settle();
    await vi.waitFor(async () =>
      expect(await repository.sheetSets("world-1")).toMatchObject({
        plans: { "plan-0": sheetSets.sets("plan-0").map(() => expect.any(Object)) },
      }),
    );
    await new Promise((resolve) => setImmediate(resolve));
    const whileWritingUndoHistory = seen();
    undoHistory.resolve();
    await vi.waitFor(() => expect(session.view().world?.save).toBe("saved"));

    expect({ whileWritingUndoHistory, once: seen() }).toEqual({
      whileWritingUndoHistory: { unsavedEdits: true, placements: 0, save: "saving" },
      once: { unsavedEdits: false, placements: 1, save: "saved" },
    });
  });

  it("say the world is saved only once the print sheets still being written land, when the world save a full storage refused lands before them", async () => {
    const { session, repository, sheetSets, outcomes, edited } = await sessionWithHeldSheetSets();
    repository.storageFullSaves = 2;
    session.placementsEdited(edited.place(0));
    await expectWhenNotified(session, () => expect(session.view().world?.save).toBe("failed"));
    const refusal = outcomes.latest()?.serial ?? 0;

    sheetSets.add("plan-0");
    await vi.waitFor(() => expect(repository.heldWrites()).toBe(1));
    session.placementsEdited(edited.place(1));
    await vi.waitFor(() => expect(repository.storedPlacements()).toBe(2));
    await new Promise((resolve) => setImmediate(resolve));
    const whileSheetsWriting = {
      saved: savedSince(outcomes, refusal),
      unsavedEdits: session.view().unsavedEdits,
    };
    repository.settle();
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));

    expect({
      refused: outcomes.recent().find((reported) => reported.serial === refusal)?.outcome.status,
      whileSheetsWriting,
      saved: savedSince(outcomes, refusal),
    }).toEqual({
      refused: "refused",
      whileSheetsWriting: { saved: 0, unsavedEdits: true },
      saved: 1,
    });
  });

  it("finish writing before their world is removed when it's deleted while a write is still in flight", async () => {
    const { session, repository, sheetSets } = await sessionWithHeldSheetSets();
    const remove = repository.remove.bind(repository);
    const writesHeldAtRemoval: number[] = [];
    vi.spyOn(repository, "remove").mockImplementation((id) => {
      writesHeldAtRemoval.push(repository.heldWrites());
      return remove(id);
    });

    sheetSets.add("plan-0");
    const deleting = session.deleteWorld("world-1");
    await new Promise((resolve) => setImmediate(resolve));
    repository.settle();

    expect({ deleted: await deleting, writesHeldAtRemoval }).toEqual({
      deleted: true,
      writesHeldAtRemoval: [0],
    });
  });

  it("leave no database or listing behind when their world is deleted while a write is still in flight", async () => {
    const origin = new IDBFactory();
    const { session, repository, container } = await sessionOnIndexedDb({ origin });
    const id = session.view().world?.id ?? "";

    container.get(SHEET_SETS).add("plan-0");
    const deleted = await session.deleteWorld(id);
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    const databases = (await origin.databases()).map((database) => database.name);
    const listed = (await repository.list()).map((world) => world.id);

    expect({
      deleted,
      database: databases.includes(worldDatabaseName(id)),
      listed: listed.includes(id),
    }).toEqual({ deleted: true, database: false, listed: false });
  });

  it("aren't reported saved or announced to other tabs by a Retry left pending when their world was deleted and the next world failed to open, and the deleted world stays deleted after a reload", async () => {
    const origin = new IDBFactory();
    const { session, repository, container } = await sessionOnIndexedDb({ origin });
    const id = session.view().world?.id ?? "";
    const sheetSets = container.get(SHEET_SETS);
    const yard = sheetSets.add("plan-0");
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    const free = refuseSheetSetWrites(Number.POSITIVE_INFINITY);
    sheetSets.update("plan-0", yard.id, { name: "Yard sheet" });
    await expectWhenNotified(session, () => expect(session.view().world?.save).toBe("failed"));
    vi.spyOn(repository, "create").mockRejectedValueOnce(new Error("the disk failed"));

    const deleted = await session.deleteWorld(id);
    free();
    const told = vi.spyOn(container.get(WORLD_SAVES), "announce");
    await session.retrySave();
    const afterRetry = session.view().world?.save;
    const reloaded = await sessionOnIndexedDb({ origin });
    const listed = (await reloaded.repository.list()).map((world) => world.id);

    expect({
      deleted,
      afterRetry,
      toldOtherTabs: told.mock.calls.map(([world]) => world),
      listed: listed.includes(id),
      sheetSets: (await reloaded.repository.sheetSets(id)) ?? null,
    }).toEqual({
      deleted: false,
      afterRetry: "deleted",
      toldOtherTabs: [],
      listed: false,
      sheetSets: null,
    });
  });

  it("are stored in the order they change when the site's storage refuses an earlier write once, so a reload has the newest sets", async () => {
    const origin = new IDBFactory();
    const { session, container } = await sessionOnIndexedDb({ origin });
    const sheetSets = container.get(SHEET_SETS);
    refuseSheetSetWrites(1);

    const yard = sheetSets.add("plan-0");
    sheetSets.update("plan-0", yard.id, { name: "Yard sheet" });
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    const names = sheetSets.sets("plan-0").map((set) => set.name);
    const reloaded = await sessionOnIndexedDb({ origin });
    const reloadedSets = reloaded.container.get(SHEET_SETS);

    expect({ names, fileError: session.view().fileError }).toEqual({
      names: ["Main plan", "Table setup sheets", "Table plan", "Yard sheet"],
      fileError: null,
    });
    await vi.waitFor(() =>
      expect(reloadedSets.sets("plan-0").map((set) => set.name)).toEqual(names),
    );
  });

  it("are stored with a world a fresh profile opens from an archive in place of the untouched World 1, after freeing the cached part files when the site's storage refuses them once", async () => {
    const origin = new IDBFactory();
    const fresh = await sessionOnIndexedDb({ origin });
    const archive = showArchive(fresh.repository, [PLATE], { ...SHOW, name: "World 1" });
    expect(await fresh.session.importWorld(archive)).toBe(true);
    const opened = fresh.session.view().world;
    const sheetSets = fresh.container.get(SHEET_SETS);
    const cleared = vi.spyOn(fresh.container.get(ASSET_CACHE), "clear");
    refuseSheetSetWrites(1);

    sheetSets.add("plan-0");
    await expectWhenNotified(fresh.session, () =>
      expect(fresh.session.view().unsavedEdits).toBe(false),
    );
    const names = sheetSets.sets("plan-0").map((set) => set.name);
    const reloaded = await sessionOnIndexedDb({ origin });
    const reloadedSets = reloaded.container.get(SHEET_SETS);

    expect({
      worlds: worldNames(fresh.session),
      open: opened?.name,
      save: fresh.session.view().world?.save,
      fileError: fresh.session.view().fileError,
      cleared: cleared.mock.calls.length,
      reopened: reloaded.session.view().world?.id,
    }).toEqual({
      worlds: ["World 1"],
      open: "World 1",
      save: "saved",
      fileError: null,
      cleared: 1,
      reopened: opened?.id,
    });
    await vi.waitFor(() =>
      expect(reloadedSets.sets("plan-0").map((set) => set.name)).toEqual(names),
    );
  });

  it("keeps the world's sheet sets when it stores a cleared copy again", async () => {
    const origin = new IDBFactory();
    const { session, container } = await sessionOnIndexedDb({ origin });
    const id = session.view().world?.id;
    const sheetSets = container.get(SHEET_SETS);
    const yard = sheetSets.add("plan-0");
    sheetSets.update("plan-0", yard.id, { name: "Yard sheet" });
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    const names = sheetSets.sets("plan-0").map((set) => set.name);
    await clearSiteData(origin);

    await session.keepStoredWorld();
    const kept = {
      save: session.view().world?.save,
      unsavedEdits: session.view().unsavedEdits,
    };
    const reloaded = await sessionOnIndexedDb({ origin });
    const reloadedSets = reloaded.container.get(SHEET_SETS);

    expect({ names, kept, reopened: reloaded.session.view().world?.id }).toEqual({
      names: ["Main plan", "Table setup sheets", "Table plan", "Yard sheet"],
      kept: { save: "saved", unsavedEdits: false },
      reopened: id,
    });
    await vi.waitFor(() =>
      expect(reloadedSets.sets("plan-0").map((set) => set.name)).toEqual(names),
    );
  });

  it("say beside the cleared-copy notice that the print sheets couldn't be stored again when this tab stores a cleared copy again, and keep the notice once a Retry stores them", async () => {
    const origin = new IDBFactory();
    const { session, container } = await sessionOnIndexedDb({ origin });
    const sheetSets = container.get(SHEET_SETS);
    const yard = sheetSets.add("plan-0");
    sheetSets.update("plan-0", yard.id, { name: "Yard sheet" });
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    const name = session.view().world?.name ?? "";
    await clearSiteData(origin);
    const put = IDBObjectStore.prototype.put;
    const storageFull = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function full(
      this: IDBObjectStore,
      ...args: Parameters<typeof put>
    ) {
      if (this.name === "sheet-sets") {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }
      return put.apply(this, args);
    });

    await session.keepStoredWorld();
    const failed = session.view();
    storageFull.mockRestore();
    await session.retrySave();
    const retried = session.view();
    const reloaded = await sessionOnIndexedDb({ origin });
    const reloadedSets = reloaded.container.get(SHEET_SETS);

    const notice = `This browser cleared the saved copy of ${name}. It's saved again from this tab. Export a .brr.zip to keep a copy outside the browser.`;
    expect({
      failed: {
        fileError: failed.fileError,
        save: failed.world?.save,
        unsavedEdits: failed.unsavedEdits,
      },
      retried: {
        fileError: retried.fileError,
        save: retried.world?.save,
        unsavedEdits: retried.unsavedEdits,
      },
    }).toEqual({
      failed: {
        fileError: `${notice} Saving the print sheets failed: this browser's storage for the site is full. They stay in this tab and are saved with the next change.`,
        save: "failed",
        unsavedEdits: true,
      },
      retried: { fileError: notice, save: "saved", unsavedEdits: false },
    });
    await vi.waitFor(() =>
      expect(reloadedSets.sets("plan-0").map((set) => set.name)).toContain("Yard sheet"),
    );
  });

  it("are stored by a Retry with room when a tab that opened them unchanged saves their cleared world again and the site's storage refuses them", async () => {
    const origin = new IDBFactory();
    const first = await sessionOnIndexedDb({ origin, storage: watchingNothing });
    const firstSets = first.container.get(SHEET_SETS);
    const yard = firstSets.add("plan-0");
    firstSets.update("plan-0", yard.id, { name: "Yard sheet" });
    await expectWhenNotified(first.session, () =>
      expect(first.session.view().unsavedEdits).toBe(false),
    );
    const names = firstSets.sets("plan-0").map((set) => set.name);
    const { session, container, edited } = await sessionOnIndexedDb({
      origin,
      storage: watchingNothing,
    });
    const sheetSets = container.get(SHEET_SETS);
    await vi.waitFor(() => expect(sheetSets.sets("plan-0").map((set) => set.name)).toEqual(names));
    await clearSiteData(origin);
    const put = IDBObjectStore.prototype.put;
    const storageFull = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function full(
      this: IDBObjectStore,
      ...args: Parameters<typeof put>
    ) {
      if (this.name === "sheet-sets") {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }
      return put.apply(this, args);
    });

    session.placementsEdited(edited.place(1));
    await expectWhenNotified(session, () =>
      expect(session.view().fileError ?? "").toContain("Saving the print sheets failed"),
    );
    const failed = session.view().world?.save;
    storageFull.mockRestore();
    await session.retrySave();
    const retried = session.view();
    const reloaded = await sessionOnIndexedDb({ origin });
    const reloadedSets = reloaded.container.get(SHEET_SETS);

    expect({
      names,
      failed,
      retried: { save: retried.world?.save, unsavedEdits: retried.unsavedEdits },
    }).toEqual({
      names: ["Main plan", "Table setup sheets", "Table plan", "Yard sheet"],
      failed: "failed",
      retried: { save: "saved", unsavedEdits: false },
    });
    await vi.waitFor(() =>
      expect(reloadedSets.sets("plan-0").map((set) => set.name)).toEqual(names),
    );
  });

  it("keeps the world's sheet sets when a save stores a cleared copy again", async () => {
    const origin = new IDBFactory();
    const { session, container, edited } = await sessionOnIndexedDb({
      origin,
      storage: watchingNothing,
    });
    const sheetSets = container.get(SHEET_SETS);
    const yard = sheetSets.add("plan-0");
    sheetSets.update("plan-0", yard.id, { name: "Yard sheet" });
    session.placementsEdited(edited.place(0));
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    const names = sheetSets.sets("plan-0").map((set) => set.name);
    await clearSiteData(origin);

    session.placementsEdited(edited.place(1));
    await expectWhenNotified(session, () =>
      expect(session.view().fileError ?? "").toContain("cleared the saved copy"),
    );
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    const saved = session.view().world?.save;
    const reloaded = await sessionOnIndexedDb({ origin });
    const reloadedSets = reloaded.container.get(SHEET_SETS);

    expect({ names, saved, placements: reloaded.edited.placements }).toEqual({
      names: ["Main plan", "Table setup sheets", "Table plan", "Yard sheet"],
      saved: "saved",
      placements: 2,
    });
    await vi.waitFor(() =>
      expect(reloadedSets.sets("plan-0").map((set) => set.name)).toEqual(names),
    );
  });
});

describe("a world the user deleted", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("isn't stored again by another tab that still has it open in a browser without Web Locks, whose watcher hears the delete as it happens, through that tab's next save and a Retry", async () => {
    vi.stubGlobal("navigator", {});
    const origin = new IDBFactory();
    const keeping = await sessionOnIndexedDb({ origin });
    const id = keeping.session.view().world?.id ?? "";
    keeping.session.placementsEdited(keeping.edited.place(0));
    await expectWhenNotified(keeping.session, () =>
      expect(keeping.session.view().unsavedEdits).toBe(false),
    );
    const deleting = await sessionOnIndexedDb({ origin });
    const openedTheSameWorld = deleting.session.view().world?.id === id;
    await deleting.session.newWorld("Other");

    const deleted = await deleting.session.deleteWorld(id);
    await expectWhenNotified(keeping.session, () =>
      expect(keeping.session.view().fileError).not.toBeNull(),
    );
    await expectWhenNotified(keeping.session, () =>
      expect(keeping.session.view().world?.save).not.toBe("saving"),
    );
    const told = keeping.session.view().fileError;
    const saves = vi.spyOn(keeping.repository, "save");
    keeping.session.placementsEdited(keeping.edited.place(1));
    await vi.waitFor(() => expect(saves).toHaveBeenCalled());
    await expectWhenNotified(keeping.session, () =>
      expect(keeping.session.view().world?.save).not.toBe("saving"),
    );
    await keeping.session.retrySave();
    const listed = (await deleting.repository.list()).map((world) => world.id);

    expect({
      openedTheSameWorld,
      deleted,
      told,
      afterRetry: {
        save: keeping.session.view().world?.save,
        fileError: keeping.session.view().fileError,
      },
      listed: listed.includes(id),
    }).toEqual({
      openedTheSameWorld: true,
      deleted: true,
      told: DELETED_WORLD_TOLD,
      afterRetry: { save: "deleted", fileError: DELETED_WORLD_TOLD },
      listed: false,
    });
  });

  it("F1: takes the tombstone back from the tab and from storage when the world's removal fails, so the world is stored again once the browser clears its copy", async () => {
    const origin = new IDBFactory();
    const tab = await sessionOnIndexedDb({ origin, storage: removalFails });
    tab.session.placementsEdited(tab.edited.place(0));
    await expectWhenNotified(tab.session, () =>
      expect(tab.session.view().unsavedEdits).toBe(false),
    );
    const id = tab.session.view().world?.id ?? "";

    const deleted = await tab.session.deleteWorld(id);
    const tombstoned = await tab.repository.tombstoned(id);
    await deletedDatabase(origin, worldDatabaseName(id));
    await tab.session.keepStoredWorld();
    const listed = (await tab.repository.list()).map((world) => world.id);

    expect({
      deleted,
      tombstoned,
      told: tab.session.view().fileError,
      save: tab.session.view().world?.save,
      listed: listed.includes(id),
    }).toEqual({
      deleted: false,
      tombstoned: false,
      told: WORLD_1_STORED_AGAIN,
      save: "saved",
      listed: true,
    });
  });

  it("F1: keeps the tombstone, in the tab and in storage, when a delete removed the world's own database but not its list entry, so neither the deleting tab nor a tab without Web Locks that still holds the world stores it again", async () => {
    vi.stubGlobal("navigator", {});
    const origin = new IDBFactory();
    const deleting = await sessionOnIndexedDb({ origin, storage: listEntryRemovalFails(origin) });
    deleting.session.placementsEdited(deleting.edited.place(0));
    await expectWhenNotified(deleting.session, () =>
      expect(deleting.session.view().unsavedEdits).toBe(false),
    );
    const id = deleting.session.view().world?.id ?? "";
    const holding = await sessionOnIndexedDb({ origin, storage: watchingNothing });

    const deleted = await deleting.session.deleteWorld(id);
    holding.session.placementsEdited(holding.edited.place(1));
    await vi.waitFor(() => expect(holding.session.view().world?.save).toBe("deleted"));
    await deleting.session.keepStoredWorld();
    const { manifest } = await deleting.repository.checkStored(id, []);

    expect({
      deleted,
      tombstoned: await deleting.repository.tombstoned(id),
      deletingTabStoredItAgain: deleting.session.view().fileError === WORLD_1_STORED_AGAIN,
      holdingTabTold: holding.session.view().fileError,
      manifest,
    }).toEqual({
      deleted: false,
      tombstoned: true,
      deletingTabStoredItAgain: false,
      holdingTabTold: DELETED_WORLD_TOLD,
      manifest: false,
    });
  });

  it("F2: doesn't treat a world as deleted when writing its tombstone fails, so the delete is refused and the world is stored again once the browser clears its copy", async () => {
    const origin = new IDBFactory();
    const tab = await sessionOnIndexedDb({ origin });
    tab.session.placementsEdited(tab.edited.place(0));
    await expectWhenNotified(tab.session, () =>
      expect(tab.session.view().unsavedEdits).toBe(false),
    );
    const id = tab.session.view().world?.id ?? "";
    vi.spyOn(tab.repository, "tombstone").mockRejectedValueOnce(
      new DOMException("The quota has been exceeded.", "QuotaExceededError"),
    );
    vi.mocked(tab.repository.tombstone).mockRejectedValueOnce(
      new DOMException("The quota has been exceeded.", "QuotaExceededError"),
    );

    const deleted = await tab.session.deleteWorld(id);
    await deletedDatabase(origin, worldDatabaseName(id));
    await tab.session.keepStoredWorld();
    const listed = (await tab.repository.list()).map((world) => world.id);

    expect({
      deleted,
      told: tab.session.view().fileError,
      listed: listed.includes(id),
      tombstoned: await tab.repository.tombstoned(id),
    }).toEqual({ deleted: false, told: WORLD_1_STORED_AGAIN, listed: true, tombstoned: false });
  });

  it.each(["on", "silenced"] as const)(
    "F3: lets another tab that still holds the deleted world, in a browser without Web Locks and with its watcher %s, leave it by New world after an edit it can't save, and the world doesn't come back after a reload",
    async (watcher) => {
      vi.stubGlobal("navigator", {});
      const origin = new IDBFactory();
      const deleting = await sessionOnIndexedDb({ origin });
      deleting.session.placementsEdited(deleting.edited.place(0));
      await expectWhenNotified(deleting.session, () =>
        expect(deleting.session.view().unsavedEdits).toBe(false),
      );
      const id = deleting.session.view().world?.id ?? "";
      const holding = await sessionOnIndexedDb(
        watcher === "on" ? { origin } : { origin, storage: watchingNothing },
      );

      const deleted = await deleting.session.deleteWorld(id);
      holding.session.placementsEdited(holding.edited.place(1));
      await vi.waitFor(() => expect(holding.session.view().world?.save).toBe("deleted"));
      const afterEdit = {
        told: holding.session.view().fileError,
        unsavedEdits: holding.session.view().unsavedEdits,
      };
      const left = await holding.session.newWorld("Elsewhere");
      const reloaded = await sessionOnIndexedDb({ origin });
      const listed = (await reloaded.repository.list()).map((world) => world.id);

      expect({
        deleted,
        afterEdit,
        left,
        on: holding.session.view().world?.name,
        listed: listed.includes(id),
      }).toEqual({
        deleted: true,
        afterEdit: { told: DELETED_WORLD_TOLD, unsavedEdits: false },
        left: true,
        on: "Elsewhere",
        listed: false,
      });
    },
  );

  it.each([
    [
      "Open",
      async (session: IWorldSession, repository: IWorldRepository) =>
        session.openWorld((await repository.create({ ...SHOW, name: "Other" }, [], [])).id),
      "Other",
    ],
    ["New", async (session: IWorldSession) => session.newWorld("Elsewhere"), "Elsewhere"],
    [
      "Import",
      async (session: IWorldSession, repository: IWorldRepository) =>
        session.importWorld(showArchive(repository, [PLATE], { ...SHOW, name: "Imported" })),
      "Imported",
    ],
  ] as const)(
    "F3 (Q5): lets a tab leave by %s a world whose stored copy it had lost and then deleted, when its next world fails to open",
    async (_action, leave, next) => {
      const origin = new IDBFactory();
      const tab = await sessionOnIndexedDb({ origin });
      tab.session.placementsEdited(tab.edited.place(0));
      await expectWhenNotified(tab.session, () =>
        expect(tab.session.view().unsavedEdits).toBe(false),
      );
      const id = tab.session.view().world?.id ?? "";
      const restore = vi
        .spyOn(tab.repository, "restore")
        .mockRejectedValue(new Error("the disk is full"));
      const save = vi
        .spyOn(tab.repository, "save")
        .mockRejectedValue(new Error("the disk is full"));
      await deletedDatabase(origin, worldDatabaseName(id));
      await tab.session.keepStoredWorld();
      const lostCopy = tab.session.view().unsavedEdits;
      vi.spyOn(tab.repository, "create").mockRejectedValueOnce(new Error("the disk failed"));

      await tab.session.deleteWorld(id);
      restore.mockRestore();
      save.mockRestore();
      const stillOnTheDeletedWorld = tab.session.view().world?.id === id;
      const holdsThePage = tab.session.view().unsavedEdits;
      const left = await leave(tab.session, tab.repository);
      const listed = (await tab.repository.list()).map((world) => world.id);

      expect({
        lostCopy,
        stillOnTheDeletedWorld,
        holdsThePage,
        left,
        on: tab.session.view().world?.name,
        listed: listed.includes(id),
      }).toEqual({
        lostCopy: true,
        stillOnTheDeletedWorld: true,
        holdsThePage: false,
        left: true,
        on: next,
        listed: false,
      });
    },
  );

  it("F4: stores again a world nobody deleted when the browser clears its copy and the tombstone database can't be read", async () => {
    const origin = new IDBFactory();
    const tab = await sessionOnIndexedDb({ origin });
    tab.session.placementsEdited(tab.edited.place(0));
    await expectWhenNotified(tab.session, () =>
      expect(tab.session.view().unsavedEdits).toBe(false),
    );
    const id = tab.session.view().world?.id ?? "";
    vi.spyOn(tab.repository, "tombstoned").mockRejectedValue(
      new DOMException("The database couldn't be opened.", "UnknownError"),
    );

    await deletedDatabase(origin, worldDatabaseName(id));
    await tab.session.keepStoredWorld();
    const listed = (await tab.repository.list()).map((world) => world.id);
    const storedTombstone = await (await sessionOnIndexedDb({ origin })).repository.tombstoned(id);

    expect({
      told: tab.session.view().fileError,
      save: tab.session.view().world?.save,
      unsavedEdits: tab.session.view().unsavedEdits,
      listed: listed.includes(id),
      storedTombstone,
    }).toEqual({
      told: WORLD_1_STORED_AGAIN,
      save: "saved",
      unsavedEdits: false,
      listed: true,
      storedTombstone: false,
    });
  });

  it("R7: lets the deleting tab leave the deleted world, with edits it couldn't save, when its next world fails to open, says that happened and drops the world from the list, and the world doesn't come back after either tab's reload", async () => {
    vi.stubGlobal("navigator", {});
    const origin = new IDBFactory();
    const deleting = await sessionOnIndexedDb({ origin });
    deleting.session.placementsEdited(deleting.edited.place(0));
    await expectWhenNotified(deleting.session, () =>
      expect(deleting.session.view().unsavedEdits).toBe(false),
    );
    const id = deleting.session.view().world?.id ?? "";
    const holding = await sessionOnIndexedDb({ origin, storage: watchingNothing });
    const save = vi
      .spyOn(deleting.repository, "save")
      .mockRejectedValue(new Error("the disk is full"));
    deleting.session.placementsEdited(deleting.edited.place(1));
    await vi.waitFor(() => expect(deleting.session.view().world?.save).toBe("failed"));
    const show = await deleting.repository.create(SHOW, [], []);
    const read = vi
      .spyOn(deleting.repository, "read")
      .mockRejectedValue(new Error("the disk failed"));

    await deleting.session.deleteWorld(id);
    read.mockRestore();
    const stillOnTheDeletedWorld = deleting.session.view().world?.id === id;
    const unsavedAfterDelete = deleting.session.view().unsavedEdits;
    const told = deleting.session.view().fileError;
    const listedInTab = deleting.session.view().worlds.map((world) => world.id);
    await deleting.session.deleteWorld(id);
    const leftAfterDeletingAgain = deleting.session.view().world?.id !== id;
    const toldOnDeletingAgain = deleting.session.view().fileError;
    save.mockRestore();
    const left = await deleting.session.newWorld("Elsewhere");
    const afterTheDeletingTabsReload = (
      await (await sessionOnIndexedDb({ origin })).repository.list()
    )
      .map((world) => world.id)
      .includes(id);
    holding.session.placementsEdited(holding.edited.place(2));
    await vi.waitFor(() => expect(holding.session.view().world?.save).toBe("deleted"));
    await holding.session.keepStoredWorld();
    const afterTheHoldingTabsReload = (
      await (await sessionOnIndexedDb({ origin })).repository.list()
    )
      .map((world) => world.id)
      .includes(id);

    expect({
      stillOnTheDeletedWorld,
      unsavedAfterDelete,
      told,
      listedInTab,
      leftAfterDeletingAgain,
      toldOnDeletingAgain,
      left,
      on: deleting.session.view().world?.name,
      afterTheDeletingTabsReload,
      afterTheHoldingTabsReload,
    }).toEqual({
      stillOnTheDeletedWorld: true,
      unsavedAfterDelete: false,
      told: "World 1 was deleted, but the next world couldn't open (the disk failed). Open another world, or export a .brr.zip to keep what's here.",
      listedInTab: [show.id],
      leftAfterDeletingAgain: true,
      toldOnDeletingAgain: null,
      left: true,
      on: "Elsewhere",
      afterTheDeletingTabsReload: false,
      afterTheHoldingTabsReload: false,
    });
  });

  it("tells a tab that was following a world another tab deleted that it was deleted but the next world couldn't open, and drops it from that tab's list", async () => {
    vi.stubGlobal("navigator", { locks: new OriginLocks() });
    const origin = new IDBFactory();
    const holder = await sessionOnIndexedDb({ origin });
    holder.session.placementsEdited(holder.edited.place(0));
    await expectWhenNotified(holder.session, () =>
      expect(holder.session.view().unsavedEdits).toBe(false),
    );
    const id = holder.session.view().world?.id ?? "";
    const follower = await sessionOnIndexedDb({ origin });
    const readOnlyBefore = follower.session.view().readOnly;
    vi.spyOn(follower.repository, "read").mockRejectedValue(new Error("the disk failed"));
    vi.spyOn(follower.repository, "create").mockRejectedValue(new Error("the disk failed"));

    await holder.session.deleteWorld(id);
    await expectWhenNotified(follower.session, () =>
      expect(follower.session.view().fileError).not.toBeNull(),
    );
    const view = follower.session.view();

    expect({
      readOnlyBefore,
      told: view.fileError,
      listed: view.worlds.some((world) => world.id === id),
    }).toEqual({
      readOnlyBefore: true,
      told: "World 1 was deleted, but the next world couldn't open (the disk failed). Open another world, or export a .brr.zip to keep what's here.",
      listed: false,
    });
  });

  it("says a world that's still stored is open in another tab when a following tab tries to delete it, even if a leftover tombstone names it", async () => {
    vi.stubGlobal("navigator", { locks: new OriginLocks() });
    const origin = new IDBFactory();
    const holder = await sessionOnIndexedDb({ origin });
    holder.session.placementsEdited(holder.edited.place(0));
    await expectWhenNotified(holder.session, () =>
      expect(holder.session.view().unsavedEdits).toBe(false),
    );
    const id = holder.session.view().world?.id ?? "";
    const follower = await sessionOnIndexedDb({ origin });
    await holder.repository.tombstone(id);

    const deleted = await follower.session.deleteWorld(id);
    const view = follower.session.view();

    expect({
      deleted,
      told: view.fileError,
      readOnly: view.readOnly,
      listed: view.worlds.some((world) => world.id === id),
    }).toEqual({
      deleted: false,
      told: "delete failed: this world is open in another tab",
      listed: true,
      readOnly: true,
    });
  });

  it("Q4: keeps a tab read-only, and able to export, when its reopen of a world that's still stored failed and no other world opened, and reopens that world for editing when the page is shown again once it can be read, so the tab's next edit is saved", async () => {
    vi.stubGlobal("navigator", { locks: new OriginLocks() });
    const origin = new IDBFactory();
    const holder = await sessionOnIndexedDb({ origin });
    holder.session.placementsEdited(holder.edited.place(0));
    await expectWhenNotified(holder.session, () =>
      expect(holder.session.view().unsavedEdits).toBe(false),
    );
    const id = holder.session.view().world?.id ?? "";
    const reader = await sessionOnIndexedDb({ origin });
    const readOnlyBefore = reader.session.view().readOnly;
    const read = vi
      .spyOn(reader.repository, "read")
      .mockRejectedValue(new Error("the disk failed"));

    await holder.session.newWorld("Other");
    await vi.waitFor(() =>
      expect(reader.session.view().fileError).toBe("reopen failed: the disk failed"),
    );
    const readOnlyOnceTheReopenFailed = reader.session.view().readOnly;
    const exported = await reader.repository.readArchive(
      (await reader.session.exportWorld()).bytes,
    );
    await reader.session.keepStoredWorld();
    const readOnlyWhileStillUnreadable = reader.session.view().readOnly;
    read.mockRestore();
    await reader.session.keepStoredWorld();
    const shownAgain = reader.session.view();
    reader.session.placementsEdited(reader.edited.place(1));
    const saved = await reader.session.saveWorld();
    const stored = (await reader.repository.list()).find((world) => world.id === id);

    expect({
      readOnlyBefore,
      readOnlyOnceTheReopenFailed,
      exportedPlacements: exported.ok ? exported.value.manifest.placements : exported.issues,
      readOnlyWhileStillUnreadable,
      readOnlyOnceShownAgain: shownAgain.readOnly,
      onTheReopenedWorld: shownAgain.world?.id === id,
      told: shownAgain.fileError,
      saved,
      storedPlacements: stored?.placements,
    }).toEqual({
      readOnlyBefore: true,
      readOnlyOnceTheReopenFailed: true,
      exportedPlacements: 1,
      readOnlyWhileStillUnreadable: true,
      readOnlyOnceShownAgain: false,
      onTheReopenedWorld: true,
      told: null,
      saved: true,
      storedPlacements: 2,
    });
  });

  it("stores a world again once a restore brings its deleted id back and the tab that deleted it opens it, when the browser then clears its copy", async () => {
    const origin = new IDBFactory();
    const tab = await sessionOnIndexedDb({ origin });
    tab.session.placementsEdited(tab.edited.place(0));
    await expectWhenNotified(tab.session, () =>
      expect(tab.session.view().unsavedEdits).toBe(false),
    );
    const id = tab.session.view().world?.id ?? "";

    const deleted = await tab.session.deleteWorld(id);
    await tab.repository.restore(id, SHOW, [], []);
    const reopened = await tab.session.openWorld(id);
    await deletedDatabase(origin, worldDatabaseName(id));
    await tab.session.keepStoredWorld();
    const listed = (await tab.repository.list()).map((world) => world.id);

    expect({
      deleted,
      reopened,
      told: tab.session.view().fileError,
      listed: listed.includes(id),
      tombstoned: await tab.repository.tombstoned(id),
    }).toEqual({
      deleted: true,
      reopened: true,
      told: "This browser cleared the saved copy of Show. It's saved again from this tab. Export a .brr.zip to keep a copy outside the browser.",
      listed: true,
      tombstoned: false,
    });
  });

  it("isn't stored again by another tab that still holds it, through a save or a check, after the deleting tab reloads, and the deleting tab's next world is kept", async () => {
    const origin = new IDBFactory();
    const deleting = await sessionOnIndexedDb({ origin });
    deleting.session.placementsEdited(deleting.edited.place(0));
    await expectWhenNotified(deleting.session, () =>
      expect(deleting.session.view().unsavedEdits).toBe(false),
    );
    const id = deleting.session.view().world?.id ?? "";
    const holding = await sessionOnIndexedDb({ origin, storage: watchingNothing });
    const held = {
      world: holding.session.view().world?.id,
      readOnly: holding.session.view().readOnly,
    };

    const deleted = await deleting.session.deleteWorld(id);
    const next = deleting.session.view().world?.id;
    await sessionOnIndexedDb({ origin });
    holding.session.placementsEdited(holding.edited.place(1));
    await vi.waitFor(() => expect(holding.session.view().world?.save).toBe("deleted"));
    const toldOnSave = holding.session.view().fileError;
    await holding.session.keepStoredWorld();
    const reloaded = await sessionOnIndexedDb({ origin });
    const listed = (await reloaded.repository.list()).map((world) => world.id);

    expect({
      held,
      deleted,
      toldOnSave,
      toldOnCheck: holding.session.view().fileError,
      deletedListed: listed.includes(id),
      nextListed: typeof next === "string" && next !== id && listed.includes(next),
    }).toEqual({
      held: { world: id, readOnly: false },
      deleted: true,
      toldOnSave: DELETED_WORLD_TOLD,
      toldOnCheck: DELETED_WORLD_TOLD,
      deletedListed: false,
      nextListed: true,
    });
  });

  it("C4: holds no unsaved edits for a world another tab deleted after this tab couldn't confirm its stored copy, so the page isn't held for it", async () => {
    vi.stubGlobal("navigator", {});
    const origin = new IDBFactory();
    const deleting = await sessionOnIndexedDb({ origin });
    deleting.session.placementsEdited(deleting.edited.place(0));
    await expectWhenNotified(deleting.session, () =>
      expect(deleting.session.view().unsavedEdits).toBe(false),
    );
    const id = deleting.session.view().world?.id ?? "";
    const holding = await sessionOnIndexedDb({ origin, storage: watchingNothing });
    const check = vi
      .spyOn(holding.repository, "checkStored")
      .mockRejectedValueOnce(new DOMException("The database couldn't be opened.", "UnknownError"));
    await holding.session.keepStoredWorld();
    const afterFailedCheck = holding.session.view().unsavedEdits;
    check.mockRestore();
    await deleting.session.newWorld("Other");

    await deleting.session.deleteWorld(id);
    holding.session.placementsEdited(holding.edited.place(1));
    await expectWhenNotified(holding.session, () =>
      expect(holding.session.view().fileError).toBe(DELETED_WORLD_TOLD),
    );

    expect({ afterFailedCheck, afterDelete: holding.session.view().unsavedEdits }).toEqual({
      afterFailedCheck: true,
      afterDelete: false,
    });
  });

  it("C7 (F3): lets a tab leave by New a world whose stored copy it couldn't confirm, once another tab deletes it", async () => {
    vi.stubGlobal("navigator", {});
    const origin = new IDBFactory();
    const deleting = await sessionOnIndexedDb({ origin });
    deleting.session.placementsEdited(deleting.edited.place(0));
    await expectWhenNotified(deleting.session, () =>
      expect(deleting.session.view().unsavedEdits).toBe(false),
    );
    const id = deleting.session.view().world?.id ?? "";
    const holding = await sessionOnIndexedDb({ origin, storage: watchingNothing });
    const check = vi
      .spyOn(holding.repository, "checkStored")
      .mockRejectedValueOnce(new DOMException("The database couldn't be opened.", "UnknownError"));
    await holding.session.keepStoredWorld();
    const lostCopy = holding.session.view().unsavedEdits;
    check.mockRestore();
    await deleting.session.newWorld("Other");
    await deleting.session.deleteWorld(id);

    const left = await holding.session.newWorld("Elsewhere");

    expect({ lostCopy, left, on: holding.session.view().world?.name }).toEqual({
      lostCopy: true,
      left: true,
      on: "Elsewhere",
    });
  });

  it("C5: tells the tab whose own delete removed the world's database but not its list entry that it was deleted in this tab, and a tab still holding it that it was deleted in another tab", async () => {
    vi.stubGlobal("navigator", {});
    const origin = new IDBFactory();
    const deleting = await sessionOnIndexedDb({ origin, storage: listEntryRemovalFails(origin) });
    deleting.session.placementsEdited(deleting.edited.place(0));
    await expectWhenNotified(deleting.session, () =>
      expect(deleting.session.view().unsavedEdits).toBe(false),
    );
    const id = deleting.session.view().world?.id ?? "";
    const holding = await sessionOnIndexedDb({ origin, storage: watchingNothing });

    const deleted = await deleting.session.deleteWorld(id);
    const deletingTabAtDelete = deleting.session.view();
    deleting.session.placementsEdited(deleting.edited.place(1));
    holding.session.placementsEdited(holding.edited.place(1));
    await vi.waitFor(() => expect(deleting.session.view().world?.save).toBe("deleted"));
    await vi.waitFor(() => expect(holding.session.view().world?.save).toBe("deleted"));
    const fresh = await sessionOnIndexedDb({ origin });

    expect({
      deleted,
      freshTabOpens: fresh.session.view().world?.id !== id,
      freshTabLists: fresh.session.view().worlds.some((world) => world.id === id),
      deletingTabAtDelete: {
        told: deletingTabAtDelete.fileError,
        listed: deletingTabAtDelete.worlds.some((world) => world.id === id),
      },
      deletingTabTold: deleting.session.view().fileError,
      holdingTabTold: holding.session.view().fileError,
      holdingTabLists: holding.session.view().worlds.some((world) => world.id === id),
    }).toEqual({
      deleted: false,
      freshTabOpens: true,
      freshTabLists: false,
      deletingTabAtDelete: {
        told: "World 1 was deleted in this tab, so this tab doesn't save it again. Open another world, or export a .brr.zip to keep what's here.",
        listed: false,
      },
      deletingTabTold:
        "World 1 was deleted in this tab, so this tab doesn't save it again. Open another world, or export a .brr.zip to keep what's here.",
      holdingTabTold: DELETED_WORLD_TOLD,
      holdingTabLists: false,
    });
  });

  it("drops a world that isn't open from the list and says it was deleted when its delete removed the world's database but not its list entry", async () => {
    const origin = new IDBFactory();
    const tab = await sessionOnIndexedDb({ origin, storage: listEntryRemovalFails(origin) });
    const open = tab.session.view().world?.id ?? "";
    await tab.session.newWorld(SHOW.name);
    const other = { id: tab.session.view().world?.id ?? "" };
    await tab.session.openWorld(open);

    const deleted = await tab.session.deleteWorld(other.id);
    const view = tab.session.view();
    const opened = await tab.session.openWorld(other.id);

    expect({
      deleted,
      told: view.fileError,
      listed: view.worlds.map((world) => world.id),
      opened,
      toldOnOpen: tab.session.view().fileError,
      open: tab.session.view().world?.id,
    }).toEqual({
      deleted: false,
      told: "Show was deleted.",
      listed: [open],
      opened: false,
      toldOnOpen:
        "That world is no longer in this browser. If you exported it, bring it back with File > Import a world (.brr.zip).",
      open,
    });
  });

  it("C8 (M4): keeps the tombstone when the world's removal fails and the check of whether its own copy is still stored fails too, toward the user's delete", async () => {
    const origin = new IDBFactory();
    const tab = await sessionOnIndexedDb({ origin, storage: removalFails });
    tab.session.placementsEdited(tab.edited.place(0));
    await expectWhenNotified(tab.session, () =>
      expect(tab.session.view().unsavedEdits).toBe(false),
    );
    const id = tab.session.view().world?.id ?? "";
    vi.spyOn(tab.repository, "checkStored").mockRejectedValueOnce(
      new DOMException("The database couldn't be opened.", "UnknownError"),
    );

    const deleted = await tab.session.deleteWorld(id);

    expect({
      deleted,
      told: tab.session.view().fileError,
      tombstoned: await tab.repository.tombstoned(id),
    }).toEqual({
      deleted: false,
      told: "delete failed: UnknownError: the database couldn't be deleted",
      tombstoned: true,
    });
  });

  it("C8 (M26): reports the removal's error, not the take-back's, when the world's removal fails and taking its tombstone back fails too", async () => {
    const origin = new IDBFactory();
    const tab = await sessionOnIndexedDb({ origin, storage: removalFails });
    tab.session.placementsEdited(tab.edited.place(0));
    await expectWhenNotified(tab.session, () =>
      expect(tab.session.view().unsavedEdits).toBe(false),
    );
    const id = tab.session.view().world?.id ?? "";
    vi.spyOn(tab.repository, "untombstone").mockRejectedValueOnce(
      new DOMException("The tombstone database couldn't be opened.", "UnknownError"),
    );

    const deleted = await tab.session.deleteWorld(id);

    expect({
      deleted,
      told: tab.session.view().fileError,
      stillOnIt: tab.session.view().world?.id === id,
    }).toEqual({
      deleted: false,
      told: "delete failed: UnknownError: the database couldn't be deleted",
      stillOnIt: true,
    });
  });

  it("G3: says another tab deleted a world whose delete in this tab failed and was taken back, when another tab later deletes it, without Web Locks", async () => {
    vi.stubGlobal("navigator", {});
    const origin = new IDBFactory();
    const tab = await sessionOnIndexedDb({ origin, storage: removalFails });
    tab.session.placementsEdited(tab.edited.place(0));
    await expectWhenNotified(tab.session, () =>
      expect(tab.session.view().unsavedEdits).toBe(false),
    );
    const id = tab.session.view().world?.id ?? "";

    const deleted = await tab.session.deleteWorld(id);
    const other = await sessionOnIndexedDb({ origin, storage: watchingNothing });
    await other.session.newWorld("Other");
    const otherDeleted = await other.session.deleteWorld(id);
    await tab.session.keepStoredWorld();

    expect({ deleted, otherDeleted, told: tab.session.view().fileError }).toEqual({
      deleted: false,
      otherDeleted: true,
      told: DELETED_WORLD_TOLD,
    });
  });

  it("G3: says another tab deleted a world this tab had deleted, restored under its id and opened again, when another tab then deletes it, without Web Locks", async () => {
    vi.stubGlobal("navigator", {});
    const origin = new IDBFactory();
    const tab = await sessionOnIndexedDb({ origin });
    tab.session.placementsEdited(tab.edited.place(0));
    await expectWhenNotified(tab.session, () =>
      expect(tab.session.view().unsavedEdits).toBe(false),
    );
    const id = tab.session.view().world?.id ?? "";

    const deleted = await tab.session.deleteWorld(id);
    await tab.repository.restore(id, SHOW, [], []);
    const reopened = await tab.session.openWorld(id);
    const other = await sessionOnIndexedDb({ origin, storage: watchingNothing });
    await other.session.newWorld("Other");
    const otherDeleted = await other.session.deleteWorld(id);
    await tab.session.keepStoredWorld();

    expect({ deleted, reopened, otherDeleted, told: tab.session.view().fileError }).toEqual({
      deleted: true,
      reopened: true,
      otherDeleted: true,
      told: "Show was deleted in another tab, so this tab doesn't save it again. Open another world, or export a .brr.zip to keep what's here.",
    });
  });

  it("F6: keeps a world marked deleted in this tab, as its stored tombstone is, when its removal fails and taking the tombstone back fails too, so a later clear says it was deleted in this tab", async () => {
    const origin = new IDBFactory();
    const tab = await sessionOnIndexedDb({ origin, storage: removalFails });
    tab.session.placementsEdited(tab.edited.place(0));
    await expectWhenNotified(tab.session, () =>
      expect(tab.session.view().unsavedEdits).toBe(false),
    );
    const id = tab.session.view().world?.id ?? "";
    vi.spyOn(tab.repository, "untombstone").mockRejectedValueOnce(
      new DOMException("The tombstone database couldn't be opened.", "UnknownError"),
    );

    const deleted = await tab.session.deleteWorld(id);
    const tombstoned = await tab.repository.tombstoned(id);
    await deletedDatabase(origin, worldDatabaseName(id));
    await tab.session.keepStoredWorld();
    const { manifest } = await tab.repository.checkStored(id, []);

    expect({ deleted, tombstoned, told: tab.session.view().fileError, manifest }).toEqual({
      deleted: false,
      tombstoned: true,
      told: "World 1 was deleted in this tab, so this tab doesn't save it again. Open another world, or export a .brr.zip to keep what's here.",
      manifest: false,
    });
  });

  it("F5: stores again a world the browser clears when taking back its tombstone fails, says it's saved again, and a reload opens it", async () => {
    const origin = new IDBFactory();
    const tab = await sessionOnIndexedDb({ origin });
    tab.session.placementsEdited(tab.edited.place(0));
    await expectWhenNotified(tab.session, () =>
      expect(tab.session.view().unsavedEdits).toBe(false),
    );
    const id = tab.session.view().world?.id ?? "";
    vi.spyOn(tab.repository, "untombstone").mockRejectedValue(
      new DOMException("The tombstone database couldn't be opened.", "UnknownError"),
    );

    await deletedDatabase(origin, worldDatabaseName(id));
    await tab.session.keepStoredWorld();
    const reloaded = await sessionOnIndexedDb({ origin });

    expect({
      told: tab.session.view().fileError,
      save: tab.session.view().world?.save,
      unsavedEdits: tab.session.view().unsavedEdits,
      reopens: reloaded.session.view().world?.id === id,
    }).toEqual({ told: WORLD_1_STORED_AGAIN, save: "saved", unsavedEdits: false, reopens: true });
  });
});

async function sessionQueueFinished(session: IWorldSession): Promise<void> {
  if (!(session instanceof WorldSession)) throw new Error("the session isn't a WorldSession");
  let queue: Promise<void>;
  do {
    queue = session["fileQueue"];
    await queue;
  } while (queue !== session["fileQueue"]);
}

describe("the watch on the open world's stored copy", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("C1: checks once, and watches once more only to have the browser refuse it, when another tab upgrades the open world's database past the version this tab opens", async () => {
    const origin = new IDBFactory();
    const tab = await sessionOnIndexedDb({ origin });
    tab.session.placementsEdited(tab.edited.place(0));
    await expectWhenNotified(tab.session, () =>
      expect(tab.session.view().unsavedEdits).toBe(false),
    );
    const id = tab.session.view().world?.id ?? "";
    const stored = (await origin.databases()).find((db) => db.name === worldDatabaseName(id));
    const upgrade = origin.open.bind(origin);
    const opens = vi.spyOn(origin, "open");
    const checks = vi.spyOn(tab.repository, "checkStored");
    const watches = vi.spyOn(tab.repository, "watchStored");

    await new Promise<void>((resolve, reject) => {
      const request = upgrade(worldDatabaseName(id), (stored?.version ?? 0) + 1);
      request.addEventListener("success", () => {
        request.result.close();
        resolve();
      });
      request.addEventListener("error", () => reject(request.error));
    });
    await vi.waitFor(() =>
      expect(tab.session.view().fileError).toContain("World 1 isn't saved from here on"),
    );
    await sessionQueueFinished(tab.session);

    expect({
      opens: opens.mock.calls.length,
      checks: checks.mock.calls.length,
      watches: watches.mock.calls.length,
    }).toEqual({ opens: 5, checks: 1, watches: 1 });
  });

  it("tells a tab left open on an older version, once a newer version has updated its world's database, that it can no longer save and to export the world and reload, without promising that the next change saves the edits", async () => {
    const origin = new IDBFactory();
    const tab = await sessionOnIndexedDb({ origin });
    tab.session.placementsEdited(tab.edited.place(0));
    await vi.waitFor(() => expect(tab.session.view().unsavedEdits).toBe(false));
    const id = tab.session.view().world?.id ?? "";
    const stored = (await origin.databases()).find((db) => db.name === worldDatabaseName(id));
    await new Promise<void>((resolve, reject) => {
      const newerTab = origin.open(worldDatabaseName(id), (stored?.version ?? 0) + 1);
      newerTab.addEventListener("success", () => {
        newerTab.result.close();
        resolve();
      });
      newerTab.addEventListener("error", () => reject(newerTab.error));
    });
    await vi.waitFor(() => expect(tab.session.view().world?.save).toBe("failed"));
    const onceUpdated = tab.session.view().fileError;

    tab.session.placementsEdited(tab.edited.place(1));
    await vi.waitFor(() => expect(tab.session.view().fileError).toContain("saving failed"));

    expect([onceUpdated, tab.session.view().fileError]).toEqual([
      "World 1 isn't saved from here on: a newer version of the editor has updated this browser's storage, so this tab can no longer save. Export the world (File menu, .brr.zip) and reload.",
      "saving failed: a newer version of the editor has updated this browser's storage, so this tab can no longer save. Export the world (File menu, .brr.zip) and reload.",
    ]);
  });

  it("G1: stores a world again on its own after each of three separate clears with no check from the user between them, and a reload opens it", async () => {
    const origin = new IDBFactory();
    const tab = await sessionOnIndexedDb({ origin });
    tab.session.placementsEdited(tab.edited.place(0));
    await expectWhenNotified(tab.session, () =>
      expect(tab.session.view().unsavedEdits).toBe(false),
    );
    const id = tab.session.view().world?.id ?? "";
    const checks = vi.spyOn(tab.repository, "checkStored");
    const watch = tab.repository.watchStored.bind(tab.repository);
    let rewatching = Promise.withResolvers<void>();
    vi.spyOn(tab.repository, "watchStored").mockImplementation((world, lost) => {
      const stop = watch(world, lost);
      rewatching.resolve();
      return stop;
    });
    const stored = async () => (await tab.repository.checkStored(id, [])).manifest;
    const perClear: number[] = [];
    const storedAfter: boolean[] = [];

    for (let clear = 0; clear < 3; clear += 1) {
      const before = checks.mock.calls.length;
      rewatching = Promise.withResolvers<void>();
      await deletedDatabase(origin, worldDatabaseName(id));
      await rewatching.promise;
      await sessionQueueFinished(tab.session);
      const after = checks.mock.calls.length;
      storedAfter.push(await stored());
      perClear.push(after - before);
    }
    const reloaded = await sessionOnIndexedDb({ origin });

    expect({
      perClear,
      storedAfter,
      reopens: reloaded.session.view().world?.id === id,
    }).toEqual({ perClear: [1, 1, 1], storedAfter: [true, true, true], reopens: true });
  }, 20_000);

  it("C1: stores a world again on its own at most three times when each copy it stores is gone at once, until the next check it's asked for", async () => {
    const origin = new IDBFactory();
    const restores = vi.fn<(id: string) => void>();
    const tab = await sessionOnIndexedDb({ origin, storage: copiesDontStay(origin, restores) });
    tab.session.placementsEdited(tab.edited.place(0));
    await expectWhenNotified(tab.session, () =>
      expect(tab.session.view().unsavedEdits).toBe(false),
    );
    const id = tab.session.view().world?.id ?? "";

    const session = tab.session;
    if (!(session instanceof WorldSession)) throw new Error("the session isn't a WorldSession");
    const watch = tab.repository.watchStored.bind(tab.repository);
    let exhausted = Promise.withResolvers<void>();
    vi.spyOn(tab.repository, "watchStored").mockImplementation((world, lost) =>
      watch(world, () => {
        const before = session["fileQueue"];
        lost();
        if (session["fileQueue"] === before) exhausted.resolve();
      }),
    );
    await deletedDatabase(origin, worldDatabaseName(id));
    await exhausted.promise;
    await sessionQueueFinished(session);
    expect(restores).toHaveBeenCalledTimes(3);
    const onItsOwn = restores.mock.calls.length;
    exhausted = Promise.withResolvers<void>();
    await session.keepStoredWorld();
    await exhausted.promise;
    await sessionQueueFinished(session);

    expect({ onItsOwn, afterTheCheck: restores.mock.calls.length }).toEqual({
      onItsOwn: 3,
      afterTheCheck: 7,
    });
  });

  it("C1: stores a world the browser cleared again with no check from the user, when the first check fails while the clear is still under way", async () => {
    const origin = new IDBFactory();
    const tab = await sessionOnIndexedDb({ origin });
    tab.session.placementsEdited(tab.edited.place(0));
    await expectWhenNotified(tab.session, () =>
      expect(tab.session.view().unsavedEdits).toBe(false),
    );
    const id = tab.session.view().world?.id ?? "";
    vi.spyOn(tab.repository, "checkStored").mockRejectedValueOnce(
      new DOMException("The connection was closed.", "AbortError"),
    );

    await deletedDatabase(origin, worldDatabaseName(id));
    await expectWhenNotified(tab.session, () =>
      expect(tab.session.view().fileError).toBe(WORLD_1_STORED_AGAIN),
    );
    const reloaded = await sessionOnIndexedDb({ origin });

    expect({
      save: tab.session.view().world?.save,
      reopens: reloaded.session.view().world?.id === id,
    }).toEqual({ save: "saved", reopens: true });
  });

  it.each(["writing its tombstone", "removing its database"] as const)(
    "C2: keeps watching a world whose delete failed at %s, so the browser clearing it later stores it again with no check from the user, and a reload opens it",
    async (failing) => {
      const origin = new IDBFactory();
      const tab = await sessionOnIndexedDb(
        failing === "removing its database" ? { origin, storage: removalFails } : { origin },
      );
      tab.session.placementsEdited(tab.edited.place(0));
      await expectWhenNotified(tab.session, () =>
        expect(tab.session.view().unsavedEdits).toBe(false),
      );
      const id = tab.session.view().world?.id ?? "";
      if (failing === "writing its tombstone") {
        const full = new DOMException("The quota has been exceeded.", "QuotaExceededError");
        vi.spyOn(tab.repository, "tombstone")
          .mockRejectedValueOnce(full)
          .mockRejectedValueOnce(full);
      }

      const deleted = await tab.session.deleteWorld(id);
      await deletedDatabase(origin, worldDatabaseName(id));
      await expectWhenNotified(tab.session, () =>
        expect(tab.session.view().fileError).toBe(WORLD_1_STORED_AGAIN),
      );
      const reloaded = await sessionOnIndexedDb({ origin });

      expect({ deleted, reopens: reloaded.session.view().world?.id === id }).toEqual({
        deleted: false,
        reopens: true,
      });
    },
  );

  it("C8 (M18): watches the world it reopens once the other tab lets it go, so the browser clearing it then stores it again with no check from the user", async () => {
    vi.stubGlobal("navigator", { locks: new OriginLocks() });
    const origin = new IDBFactory();
    const holder = await sessionOnIndexedDb({ origin });
    holder.session.placementsEdited(holder.edited.place(0));
    await expectWhenNotified(holder.session, () =>
      expect(holder.session.view().unsavedEdits).toBe(false),
    );
    const id = holder.session.view().world?.id ?? "";
    const reader = await sessionOnIndexedDb({ origin });
    const readOnlyBefore = reader.session.view().readOnly;

    await holder.session.newWorld("Other");
    await expectWhenNotified(reader.session, () =>
      expect(reader.session.view().readOnly).toBe(false),
    );
    await deletedDatabase(origin, worldDatabaseName(id));
    await expectWhenNotified(reader.session, () =>
      expect(reader.session.view().fileError).toBe(WORLD_1_STORED_AGAIN),
    );
    const { manifest } = await reader.repository.checkStored(id, []);

    expect({ readOnlyBefore, manifest }).toEqual({ readOnlyBefore: true, manifest: true });
  });

  it("C8 (M13): stops watching a world it learns was deleted, so it doesn't check it again when the world's database then goes", async () => {
    const origin = new IDBFactory();
    const tab = await sessionOnIndexedDb({ origin });
    tab.session.placementsEdited(tab.edited.place(0));
    await expectWhenNotified(tab.session, () =>
      expect(tab.session.view().unsavedEdits).toBe(false),
    );
    const id = tab.session.view().world?.id ?? "";
    await tab.repository.tombstone(id);
    await removedListEntry(origin, id);
    await tab.session.keepStoredWorld();
    const told = tab.session.view().fileError;
    const checks = vi.spyOn(tab.repository, "checkStored");

    await deletedDatabase(origin, worldDatabaseName(id));
    await sessionQueueFinished(tab.session);

    expect({ told, checksAfterTheDatabaseWent: checks.mock.calls.length }).toEqual({
      told: DELETED_WORLD_TOLD,
      checksAfterTheDatabaseWent: 0,
    });
  });

  it("C6: leaves no database of a deleted world behind, once a tab that watched it hears the delete from another tab without Web Locks and checks it again", async () => {
    vi.stubGlobal("navigator", {});
    const origin = new IDBFactory();
    const holding = await sessionOnIndexedDb({ origin });
    holding.session.placementsEdited(holding.edited.place(0));
    await expectWhenNotified(holding.session, () =>
      expect(holding.session.view().unsavedEdits).toBe(false),
    );
    const id = holding.session.view().world?.id ?? "";
    const deleting = await sessionOnIndexedDb({ origin });
    await deleting.session.newWorld("Other");

    const deleted = await deleting.session.deleteWorld(id);
    await expectWhenNotified(holding.session, () =>
      expect(holding.session.view().fileError).toBe(DELETED_WORLD_TOLD),
    );
    await holding.session.keepStoredWorld();
    const databases = (await origin.databases()).map((db) => db.name);

    expect({ deleted, left: databases.includes(worldDatabaseName(id)) }).toEqual({
      deleted: true,
      left: false,
    });
  });

  it("C3: doesn't remove a world another tab holds when this tab opens it from a list that still names it while its list entry is gone", async () => {
    vi.stubGlobal("navigator", { locks: new OriginLocks() });
    const origin = new IDBFactory();
    const holding = await sessionOnIndexedDb({ origin, storage: watchingNothing });
    holding.session.placementsEdited(holding.edited.place(0));
    await expectWhenNotified(holding.session, () =>
      expect(holding.session.view().unsavedEdits).toBe(false),
    );
    const id = holding.session.view().world?.id ?? "";
    const opening = await sessionOnIndexedDb({ origin });
    await opening.session.newWorld("Mine");
    const named = opening.session.view().worlds.some((world) => world.id === id);
    await removedListEntry(origin, id);

    const opened = await opening.session.openWorld(id);
    const { manifest } = await holding.repository.checkStored(id, []);
    await holding.session.keepStoredWorld();
    const listedAgain = (await holding.repository.list()).some((world) => world.id === id);

    expect({
      named,
      opened,
      told: opening.session.view().fileError,
      manifest,
      holdingTabTold: holding.session.view().fileError,
      listedAgain,
    }).toEqual({
      named: true,
      opened: false,
      told: "open failed: this world is open in another tab",
      manifest: true,
      holdingTabTold: WORLD_1_STORED_AGAIN,
      listedAgain: true,
    });
  });

  it("G2: leaves no lock behind when it refuses to open a world another tab holds, so a tab that opens the world once its holder lets it go can save it", async () => {
    vi.stubGlobal("navigator", { locks: new OriginLocks() });
    const origin = new IDBFactory();
    const holding = await sessionOnIndexedDb({ origin, storage: watchingNothing });
    holding.session.placementsEdited(holding.edited.place(0));
    await expectWhenNotified(holding.session, () =>
      expect(holding.session.view().unsavedEdits).toBe(false),
    );
    const id = holding.session.view().world?.id ?? "";
    const opening = await sessionOnIndexedDb({ origin });
    await opening.session.newWorld("Mine");
    await removedListEntry(origin, id);

    const opened = await opening.session.openWorld(id);
    const leftIt = await holding.session.newWorld("Elsewhere");
    const third = await sessionOnIndexedDb({ origin });
    const thirdOpened = await third.session.openWorld(id);
    await sessionQueueFinished(third.session);

    expect({
      opened,
      leftIt,
      thirdOpened,
      thirdWorld: third.session.view().world?.id === id,
      thirdReadOnly: third.session.view().readOnly,
    }).toEqual({
      opened: false,
      leftIt: true,
      thirdOpened: true,
      thirdWorld: true,
      thirdReadOnly: false,
    });
  });

  it("stores no prepared offer and tells the builder nothing, in an error or a result, when it checks the stored copy of a world whose offers no lay has placed", async () => {
    const tab = await sessionOnIndexedDb({ edited: new PlanOpeningWorld(() => 0) });
    tab.session.placementsEdited(tab.edited.place(0));
    await expectWhenNotified(tab.session, () =>
      expect(tab.session.view().unsavedEdits).toBe(false),
    );
    const pier = await customModel("track-pier-2x4-1-plates.ldr", 2);
    const offered = await tab.session.addModelFile({ name: pier.name, bytes: pier.bytes }, "offer");
    const storedWhenOffered = (await tab.repository.importedFile(pier.sha256)) !== undefined;

    await tab.session.keepStoredWorld();

    expect({
      offered: offered.kind,
      storedWhenOffered,
      storedAfterCheck: (await tab.repository.importedFile(pier.sha256)) !== undefined,
      told: tab.session.view().fileError,
      said: tab.container
        .get(OUTCOMES)
        .recent()
        .map(({ text }) => text.headline),
      unsaved: tab.session.view().unsavedEdits,
    }).toEqual({
      offered: "added",
      storedWhenOffered: false,
      storedAfterCheck: false,
      told: null,
      said: [],
      unsaved: false,
    });
  });
});

const WORLD_1_STORED_AGAIN =
  "This browser cleared the saved copy of World 1. It's saved again from this tab. Export a .brr.zip to keep a copy outside the browser.";

function listedWorldNames(tab: { readonly session: IWorldSession }): string[] {
  return tab.session
    .view()
    .worlds.map((world) => world.name)
    .toSorted();
}

const DELETED_WORLD_TOLD =
  "World 1 was deleted in another tab, so this tab doesn't save it again. Open another world, or export a .brr.zip to keep what's here.";

function watchingNothing(stored: IWorldRepository): IWorldRepository {
  return new Proxy(stored, {
    get: (target, key, receiver) =>
      key === "watchStored" ? () => () => undefined : Reflect.get(target, key, receiver),
  });
}

async function clearSiteData(origin: IDBFactory): Promise<void> {
  for (const { name } of await origin.databases()) {
    if (name !== undefined && name !== "brr-assets") await deletedDatabase(origin, name);
  }
}

function removedListEntry(origin: IDBFactory, id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = origin.open("brr-worlds");
    request.addEventListener("success", () => {
      const db = request.result;
      const transaction = db.transaction("worlds", "readwrite");
      transaction.objectStore("worlds").delete(id);
      transaction.addEventListener("complete", () => {
        db.close();
        resolve();
      });
      transaction.addEventListener("error", () => reject(transaction.error));
    });
    request.addEventListener("error", () => reject(request.error));
  });
}

function deletedDatabase(origin: IDBFactory, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = origin.deleteDatabase(name);
    request.addEventListener("success", () => resolve());
    request.addEventListener("error", () => reject(request.error));
  });
}

class TrackedWorld extends BaseplateWorld {
  track: ReadonlyArray<TrackRecordV2> = [];
  private readonly undone: Array<ReadonlyArray<TrackRecordV2>> = [];

  override contents(): WorldContents {
    return {
      ...super.contents(),
      track: this.track.map((piece, index) => ({ ...piece, index })),
    };
  }

  override async load(
    ...opening: Parameters<BaseplateWorld["load"]>
  ): Promise<ReadonlyArray<Issue>> {
    const issues = await super.load(...opening);
    this.track = worldTrack(opening[0].shards);
    this.undone.length = 0;
    return issues;
  }

  relay(track: ReadonlyArray<TrackRecordV2>): ReadonlyArray<TrackPieceAt> {
    const kept = new Set(track);
    const lifted = this.track.filter((piece) => !kept.has(piece));
    this.undone.push(this.track);
    this.track = track;
    return lifted.map((piece, index) => ({
      index,
      piece: 0,
      pose: pose16(decodeTrackPosition(piece.position), piece.heading),
      yPlates: piece.yPlates,
      rise: 0,
      layer: 0,
      group: null,
      color: null,
    }));
  }

  before(): ReadonlyArray<TrackRecordV2> {
    return this.undone.at(-1) ?? this.track;
  }
}

function laidAt(x: number, z: number): TrackRecordV2 {
  return {
    index: 0,
    ref: "ldraw:74746",
    heading: 0,
    position: [String(x), "0", "0", "0", String(z), "0", "0", "0"],
    yPlates: 0,
  };
}

type SaveFault = "refused" | "landed" | "full" | "slow";

class FaultySaves {
  readonly saved: WorldChange[] = [];
  private readonly faults: SaveFault[] = [];

  next(...faults: ReadonlyArray<SaveFault>): void {
    this.faults.push(...faults);
  }

  over(stored: IWorldRepository): IWorldRepository {
    const faulty =
      <Args extends ReadonlyArray<unknown>>(
        store: (...args: Args) => Promise<WorldIndexEntry>,
      ): ((...args: Args) => Promise<WorldIndexEntry>) =>
      async (...args) => {
        const fault = this.faults.shift();
        if (fault === "refused") throw new Error("the disk failed");
        if (fault === "full") throw new DOMException("", "QuotaExceededError");
        const summary = await store(...args);
        if (fault === "landed") throw new Error("the world list couldn't be written");
        if (fault === "slow") await new Promise((resolve) => setTimeout(resolve, 2));
        return summary;
      };
    const save = faulty((id: string, change: WorldChange) => {
      this.saved.push(change);
      return stored.save(id, change);
    });
    const restore = faulty(stored.restore.bind(stored));
    return new Proxy(stored, {
      get: (target, key, receiver) =>
        key === "save" ? save : key === "restore" ? restore : Reflect.get(target, key, receiver),
    });
  }
}

const FAR_COLUMN = 100;

function storedShardTexts(origin: IDBFactory, id: string): Promise<ReadonlyMap<string, string>> {
  return new Promise((resolve, reject) => {
    const opening = origin.open(worldDatabaseName(id));
    opening.addEventListener("error", () => reject(opening.error));
    opening.addEventListener("success", () => {
      const db = opening.result;
      const store = db.transaction("shards").objectStore("shards");
      const names = store.getAllKeys();
      const texts = store.getAll();
      texts.addEventListener("success", () => {
        db.close();
        resolve(new Map(names.result.map((name, i) => [String(name), String(texts.result[i])])));
      });
    });
  });
}

async function damageOneArea(origin: IDBFactory, id: string): Promise<void> {
  const [area] = (await storedShardTexts(origin, id)).keys();
  if (area === undefined) throw new Error("the world has no area to damage");
  await new Promise<void>((resolve, reject) => {
    const opening = origin.open(worldDatabaseName(id));
    opening.addEventListener("error", () => reject(opening.error));
    opening.addEventListener("success", () => {
      const db = opening.result;
      const writing = db.transaction("shards", "readwrite");
      writing.objectStore("shards").put("x", area);
      writing.addEventListener("complete", () => {
        db.close();
        resolve();
      });
    });
  });
}

async function wholeSaveTexts(edited: IEditedWorld): Promise<ReadonlyMap<string, string>> {
  const origin = new IDBFactory();
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
  container.rebind(INDEXED_DB).toConstantValue(origin);
  container.rebind(PERSISTENT_STORAGE).toConstantValue(null);
  const { world, refs, track } = edited.contents();
  const whole = worldShards(worldPlacements(world, refs), track);
  const { id } = await container.get(WORLD_REPOSITORY).create(SHOW, whole, []);
  return storedShardTexts(origin, id);
}

function randomBelow(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

async function trackedTab(origin = new IDBFactory()) {
  const faults = new FaultySaves();
  const edited = new TrackedWorld();
  const tab = await sessionOnIndexedDb({
    origin,
    edited,
    storage: (stored) => faults.over(stored),
  });
  return { ...tab, edited, faults, origin };
}

type TrackedTab = Awaited<ReturnType<typeof trackedTab>>;

async function savedWorld({ session }: TrackedTab): Promise<string> {
  await vi.waitFor(
    async () => {
      const { unsavedEdits, world } = session.view();
      if (unsavedEdits || world?.save === "failed") await session.retrySave();
      expect(session.view().unsavedEdits).toBe(false);
      expect(session.view().world?.save).not.toBe("saving");
    },
    { interval: 1, timeout: 5000 },
  );
  return session.view().world?.id ?? "";
}

function relay({ session, edited }: TrackedTab, track: ReadonlyArray<TrackRecordV2>): void {
  session.trackEdited(edited.relay(track));
}

describe("saving after track edits", () => {
  const SHARD_APART_STUDS = 300;
  const FAULTS: ReadonlyArray<ReadonlyArray<SaveFault>> = [
    ["refused"],
    ["landed"],
    ["full"],
    ["full", "full"],
    ["slow"],
    ["slow", "landed"],
    ["refused", "landed"],
  ];

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("writes only the shards an edit changes once this tab has stored the rest", async () => {
    const tab = await trackedTab();
    const near = laidAt(0, 0);
    const far = laidAt(SHARD_APART_STUDS, 0);
    relay(tab, [near, far]);
    await savedWorld(tab);
    tab.faults.saved.length = 0;

    relay(tab, [near, far, laidAt(SHARD_APART_STUDS, 16)]);
    await savedWorld(tab);
    relay(tab, [near]);
    await savedWorld(tab);

    expect(tab.faults.saved.map(({ put, drop }) => [put.length, drop.length])).toEqual([
      [1, 0],
      [0, 1],
    ]);
  });

  it("writes every shard with track again when the world's document changes too, so each is checked against its layers and groups", async () => {
    const tab = await trackedTab();
    const laid = [laidAt(0, 0), laidAt(SHARD_APART_STUDS, 0)];
    relay(tab, laid);
    await savedWorld(tab);

    relay(tab, laid);
    tab.session.documentEdited();
    await savedWorld(tab);

    expect(tab.faults.saved.at(-1)?.put).toHaveLength(laid.length);
  });

  it("leaves the same bytes stored as saving the whole world would, through random edits, failed and retried saves, cleared storage and switched worlds, and a second tab opens the same world", async () => {
    vi.stubGlobal("navigator", { locks: new OriginLocks() });
    const random = randomBelow(20_261_225);
    const tab = await trackedTab();
    const { session, edited, faults, origin } = tab;
    const anywhere = (): TrackRecordV2 =>
      laidAt(random(2) * SHARD_APART_STUDS, random(2) * SHARD_APART_STUDS);
    const other = await tab.repository.create({ ...SHOW, name: "Other" }, [], []);
    const own = session.view().world?.id ?? "";
    const edits: ReadonlyArray<() => void | Promise<unknown>> = [
      () => relay(tab, [...edited.track, anywhere()]),
      () => relay(tab, [...edited.track, ...Array.from({ length: 4 }, anywhere)]),
      () => relay(tab, edited.track.toSpliced(random(edited.track.length), 1)),
      () => relay(tab, edited.track.toSpliced(random(edited.track.length), 4)),
      () => relay(tab, edited.before()),
      () => relay(tab, edited.before()),
      () => relay(tab, [...edited.track]),
      () => relay(tab, []),
      () => {
        const at = random(edited.track.length);
        relay(
          tab,
          edited.track.map((piece, i) => (i === at ? { ...piece, color: random(2) } : piece)),
        );
      },
      () => session.placementsEdited(edited.place(edited.placements)),
      () => session.documentEdited(),
      () => faults.next(...(FAULTS[random(FAULTS.length)] ?? [])),
      () => faults.next(...(FAULTS[random(FAULTS.length)] ?? [])),
      () => savedWorld(tab),
      async () => deletedDatabase(origin, worldDatabaseName(await savedWorld(tab))),
      async () => {
        const id = await savedWorld(tab);
        if (random(2) === 0) await deletedDatabase(origin, worldDatabaseName(id));
        else faults.next("slow");
        relay(tab, [...edited.track, anywhere()]);
        await new Promise((resolve) => setTimeout(resolve, random(4)));
        relay(tab, edited.before());
      },
      async () => session.openWorld((await savedWorld(tab)) === own ? other.id : own),
      async () => {
        await savedWorld(tab);
        await session.discardUnsavedEdits();
      },
    ];

    for (let step = 0; step < 600; step++) {
      await edits[random(edits.length)]?.();
      if (random(3) > 0) continue;
      await savedWorld(tab);
      await session.keepStoredWorld();
      const id = await savedWorld(tab);
      expect(await storedShardTexts(origin, id), `after step ${step}`).toEqual(
        await wholeSaveTexts(edited),
      );
    }
    const id = await savedWorld(tab);
    const follower = await trackedTab(origin);
    await follower.session.openWorld(id);

    expect(follower.edited.contents().track).toEqual(edited.contents().track);
  }, 60_000);
});

describe("camera saving", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("saves a moved camera with the world 500 ms after it settles, once for continuous motion, and never for a still camera or a world's restored view", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const container = new Container();
    container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
    container.rebind(LINK_PROGRESS_SHARE).toConstantValue(silentPeers);
    container.rebind(SCENE_BACKEND).toConstantValue(new StubSceneBackend());
    const repository = new ViewRecordingRepository();
    container.rebind(WORLD_REPOSITORY).toConstantValue(repository);
    const session = startedSession(container);
    const camera = container.get(EDITOR_CAMERA);
    await session.start(new BaseplateWorld(), "test");
    const saves = (): number => repository.savedViews.length;
    const afterStart = saves();

    for (let i = 0; i < 5; i++) {
      session.pollCamera();
      await vi.advanceTimersByTimeAsync(200);
    }
    const afterStill = saves();
    for (let i = 0; i < 10; i++) {
      camera.orbit(5, 0);
      session.pollCamera();
      await vi.advanceTimersByTimeAsync(100);
    }
    const duringMotion = saves();
    await vi.advanceTimersByTimeAsync(399);
    const justBeforeSettled = saves();
    await vi.advanceTimersByTimeAsync(1);
    const settled = saves();
    const settledView = repository.savedViews.at(-1);
    const cameraWhenSettled = camera.savedView();

    const other = repository.seed({
      name: "Other",
      bundleVersion: "test",
      view: { targetX: 640, targetY: 0, targetZ: 640, distance: 2600, yaw: 1, pitch: 0.75 },
      disclaimer: "disclaimer",
      ...DEFAULT_WORLD_DOCUMENT,
    });
    expect(await session.openWorld(other.id)).toBe(true);
    const afterOpen = saves();
    for (let i = 0; i < 5; i++) {
      session.pollCamera();
      await vi.advanceTimersByTimeAsync(200);
    }

    expect({
      afterStill,
      duringMotion,
      justBeforeSettled,
      settled,
      settledView,
      afterRestoredView: saves(),
    }).toEqual({
      afterStill: afterStart,
      duringMotion: afterStart,
      justBeforeSettled: afterStart,
      settled: afterStart + 1,
      settledView: cameraWhenSettled,
      afterRestoredView: afterOpen,
    });
  });

  it("keeps a world's undo history with its save after an edit, and leaves it unwritten when only the camera moved", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const container = new Container();
    container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
    container.rebind(LINK_PROGRESS_SHARE).toConstantValue(silentPeers);
    container.rebind(SCENE_BACKEND).toConstantValue(new StubSceneBackend());
    const repository = new HistoryRecordingRepository();
    container.rebind(WORLD_REPOSITORY).toConstantValue(repository);
    const session = container.get(WORLD_SESSION);
    const camera = container.get(EDITOR_CAMERA);
    const edited = new BaseplateWorld();
    await session.start(edited, "test");
    session.placementsEdited(edited.place(0));
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(repository.keptHistories.at(-1)).toBe(1));
    const afterEdit = [...repository.keptHistories];
    const savesAfterEdit = repository.savedViews.length;

    camera.orbit(5, 0);
    session.pollCamera();
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(repository.savedViews.length).toBe(savesAfterEdit + 1));
    const afterCamera = [...repository.keptHistories];

    session.placementsEdited(edited.place(1));
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(repository.keptHistories.at(-1)).toBe(2));

    expect({ afterCamera, afterSecondEdit: repository.keptHistories }).toEqual({
      afterCamera: afterEdit,
      afterSecondEdit: [...afterEdit, 2],
    });
  });

  it("saves a world opened and moved in the 2D plan with the 3D angle and height it was stored with", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const container = new Container();
    container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
    container.rebind(LINK_PROGRESS_SHARE).toConstantValue(silentPeers);
    container.rebind(SCENE_BACKEND).toConstantValue(new StubSceneBackend());
    const repository = new ViewRecordingRepository();
    container.rebind(WORLD_REPOSITORY).toConstantValue(repository);
    const session = container.get(WORLD_SESSION);
    const camera = container.get(EDITOR_CAMERA);
    await session.start(new BaseplateWorld(), "test");
    let now = 0;
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 10; i++) {
        now += 100;
        camera.frame(now);
        session.pollCamera();
        await vi.advanceTimersByTimeAsync(100);
      }
    };
    camera.setMode("plan");
    await settle();
    const stored = { targetX: 640, targetY: 96, targetZ: 640, distance: 2600, yaw: 1, pitch: 0.75 };
    const other = repository.seed({
      name: "Other",
      bundleVersion: "test",
      view: stored,
      disclaimer: "disclaimer",
      ...DEFAULT_WORLD_DOCUMENT,
    });
    expect(await session.openWorld(other.id)).toBe(true);
    await settle();
    const before = repository.savedViews.length;
    camera.zoomBy(1.5);
    await settle();
    const saved = repository.savedViews.at(-1);

    expect({
      mode: camera.snapshot().mode,
      saved: repository.savedViews.length > before,
      yaw: saved?.yaw,
      pitch: saved?.pitch,
      targetY: saved?.targetY,
    }).toEqual({
      mode: "plan",
      saved: true,
      yaw: stored.yaw,
      pitch: stored.pitch,
      targetY: stored.targetY,
    });
  });

  it("never saves a camera the pointer still holds, though a frame takes longer than the 500 ms save delay, and saves it 500 ms after it's let go", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const container = new Container();
    container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
    container.rebind(LINK_PROGRESS_SHARE).toConstantValue(silentPeers);
    container.rebind(SCENE_BACKEND).toConstantValue(new StubSceneBackend());
    const repository = new ViewRecordingRepository();
    container.rebind(WORLD_REPOSITORY).toConstantValue(repository);
    const session = startedSession(container);
    const camera = container.get(EDITOR_CAMERA);
    await session.start(new BaseplateWorld(), "test");
    const saves = (): number => repository.savedViews.length;
    const afterStart = saves();

    camera.setHeld(true);
    camera.orbit(5, 0);
    session.pollCamera();
    await vi.advanceTimersByTimeAsync(600);
    const afterSlowFrame = saves();
    camera.orbit(5, 0);
    session.pollCamera();
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(200);
      session.pollCamera();
    }
    const heldAtRest = saves();
    camera.setHeld(false);
    session.pollCamera();
    await vi.advanceTimersByTimeAsync(499);
    const justBeforeSettled = saves();
    await vi.advanceTimersByTimeAsync(1);

    expect({
      afterSlowFrame,
      heldAtRest,
      justBeforeSettled,
      settled: saves(),
      settledView: repository.savedViews.at(-1),
    }).toEqual({
      afterSlowFrame: afterStart,
      heldAtRest: afterStart,
      justBeforeSettled: afterStart,
      settled: afterStart + 1,
      settledView: camera.savedView(),
    });
  });
});

function storeTheOldWay(factory: IDBFactory, file: LibraryImport): Promise<void> {
  const archive = new Uint8Array(file.bytes.byteLength + 200_000);
  archive.set(file.bytes, 100_000);
  const view = archive.subarray(100_000, 100_000 + file.bytes.byteLength);
  return new Promise((resolve, reject) => {
    const opening = factory.open(IMPORT_DATABASE);
    opening.addEventListener("error", () => reject(opening.error));
    opening.addEventListener("success", () => {
      const db = opening.result;
      const [store] = db.objectStoreNames;
      if (store === undefined) throw new Error("the import store doesn't exist");
      const transaction = db.transaction(store, "readwrite");
      transaction.objectStore(store).put({ ...file, bytes: view });
      transaction.addEventListener("complete", () => {
        db.close();
        resolve();
      });
      transaction.addEventListener("error", () => reject(transaction.error));
    });
  });
}

it("compacts the user's model files stored as whole archives in idle time after the world opens, and reports what it freed", async () => {
  const factory = new IDBFactory();
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
  container.rebind(LINK_PROGRESS_SHARE).toConstantValue(silentPeers);
  container.rebind(SCENE_BACKEND).toConstantValue(new StubSceneBackend());
  container.rebind(INDEXED_DB).toConstantValue(factory);
  container.rebind(PERSISTENT_STORAGE).toConstantValue(null);
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  const repository = container.get(WORLD_REPOSITORY);
  const bytes = new TextEncoder().encode("0 My shed\n1 2 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n");
  const shed = { sha256: await contentSha256(bytes), name: "my-shed.ldr", bytes, number: 1 };
  await repository.putImportedFiles([shed]);
  await storeTheOldWay(factory, shed);
  const session = startedSession(container);

  await session.start(new BaseplateWorld(), "test");
  const whenOpened = session.view().importCompaction.status;
  await expectWhenNotified(session, () =>
    expect(session.view().importCompaction.status).toBe("done"),
  );
  const stored = await repository.importedFile(shed.sha256);

  expect({
    whenOpened,
    compaction: { ...session.view().importCompaction, ms: 0, workMs: 0 },
    stored: stored && [stored.bytes.buffer.byteLength, new TextDecoder().decode(stored.bytes)],
  }).toEqual({
    whenOpened: "waiting",
    compaction: {
      status: "done",
      ms: 0,
      workMs: 0,
      compacted: 1,
      mismatched: 0,
      freedBytes: 200_000,
    },
    stored: [bytes.byteLength, "0 My shed\n1 2 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n"],
  });
});

class AskedStorage implements PersistentStorage {
  persistRequests = 0;

  constructor(private readonly grants: boolean) {}

  async persist(): Promise<boolean> {
    this.persistRequests++;
    return this.grants;
  }

  async persisted(): Promise<boolean> {
    return this.grants && this.persistRequests > 0;
  }
}

function sessionAsking(storage: PersistentStorage) {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
  container.rebind(LINK_PROGRESS_SHARE).toConstantValue(silentPeers);
  container.rebind(SCENE_BACKEND).toConstantValue(new StubSceneBackend());
  container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  container.rebind(PERSISTENT_STORAGE).toConstantValue(storage);
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  return { session: startedSession(container), repository: container.get(WORLD_REPOSITORY) };
}

it.each([
  ["refuses", false, "best-effort"],
  ["grants", true, "persisted"],
] as const)(
  "says whether this browser keeps the saved worlds when it %s persistent storage on the first save",
  async (_answer, grants, afterSave) => {
    const storage = new AskedStorage(grants);
    const { session } = sessionAsking(storage);
    const edited = new BaseplateWorld();
    await session.start(edited, "test");
    await expectWhenNotified(session, () => expect(session.view().storageKept).not.toBe("unknown"));
    const atOpen = session.view().storageKept;

    session.placementsEdited(edited.place(0));
    await vi.waitFor(() => expect(storage.persistRequests).toBe(1));
    await expectWhenNotified(session, () => expect(session.view().storageKept).toBe(afterSave));

    expect(atOpen).toBe("best-effort");
  },
);

class PromptedStorage implements PersistentStorage {
  asked = false;
  private granted = false;
  private readonly answer = Promise.withResolvers<boolean>();

  persist(): Promise<boolean> {
    this.asked = true;
    return this.answer.promise;
  }

  async persisted(): Promise<boolean> {
    return this.granted;
  }

  allow(): void {
    this.granted = true;
    this.answer.resolve(true);
  }
}

it("stops saying this browser can clear saved worlds once it grants persistent storage after the save that asked, without another save", async () => {
  const storage = new PromptedStorage();
  const { session, repository } = sessionAsking(storage);
  const edited = new BaseplateWorld();
  await session.start(edited, "test");
  session.placementsEdited(edited.place(0));
  await vi.waitFor(() => expect(storage.asked).toBe(true));
  await expectWhenNotified(session, () =>
    expect(session.view().world).toMatchObject({ placements: 1, save: "saved" }),
  );
  await expectWhenNotified(session, () => expect(session.view().storageKept).toBe("best-effort"));
  const saves = vi.spyOn(repository, "save");

  storage.allow();

  await expectWhenNotified(session, () => expect(session.view().storageKept).toBe("persisted"));
  expect(saves).not.toHaveBeenCalled();
});

interface IndexedDbTab {
  readonly origin?: IDBFactory;
  readonly storage?: (stored: IWorldRepository) => IWorldRepository;
  readonly edited?: BaseplateWorld;
}

function stubOf(container: Container): StubSceneBackend {
  const backend = container.get(SCENE_BACKEND);
  if (!(backend instanceof StubSceneBackend)) throw new Error("no stub scene backend");
  return backend;
}

async function sessionOnIndexedDb({
  origin = new IDBFactory(),
  storage,
  edited = new BaseplateWorld(),
}: IndexedDbTab = {}) {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "disclaimer",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  container.rebind(LINK_PROGRESS_SHARE).toConstantValue(silentPeers);
  container.rebind(SCENE_BACKEND).toConstantValue(new StubSceneBackend());
  container.rebind(INDEXED_DB).toConstantValue(origin);
  container.rebind(PERSISTENT_STORAGE).toConstantValue(null);
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  if (storage) {
    const faulty = storage(container.get(WORLD_REPOSITORY));
    container.rebind(WORLD_REPOSITORY).toConstantValue(faulty);
  }
  const session = startedSession(container);
  const repository = container.get(WORLD_REPOSITORY);
  const layers = container.get(LAYER_SERVICE);
  await session.start(edited, "test");
  container.get(TABLE_GROUND).lay({ depthBelowTopLdu: 8 });
  const underlay = container.get(UNDERLAY_SERVICE);
  return { session, repository, layers, edited, container, underlay, backend: stubOf(container) };
}

class LinkLosingIndexedDb extends IDBFactory {
  lost = false;

  override open(name: string, version?: number): IDBOpenDBRequest {
    if (!this.lost) return super.open(name, version);
    const error = new DOMException(
      "Connection to Indexed Database server lost. Refresh the page to try again.",
      "UnknownError",
    );
    const request = Object.assign(new EventTarget(), { error });
    queueMicrotask(() => request.dispatchEvent(new Event("error")));
    return request as unknown as IDBOpenDBRequest;
  }
}

class CountingIndexedDb extends IDBFactory {
  private readonly opened: string[] = [];

  override open(name: string, version?: number): IDBOpenDBRequest {
    this.opened.push(name);
    return super.open(name, version);
  }

  opens(name: string): number {
    return this.opened.filter((opened) => opened === name).length;
  }
}

class PlanOpeningWorld extends BaseplateWorld {
  placedWhenReadAheadStopped = Number.NaN;
  importOpensWhenPlaced = Number.NaN;
  readonly bufferBytesHanded = new Map<string, number>();
  private readonly importOpens: () => number;

  constructor(importOpens: () => number) {
    super();
    this.importOpens = importOpens;
  }

  override async addImportedModel(file: LibraryImport): Promise<ModelFileOutcome> {
    this.bufferBytesHanded.set(file.sha256, file.bytes.buffer.byteLength);
    return { kind: "added", item: "imported" };
  }

  override prefetchImportedModels(files: ReadonlyArray<ImportedFile>): () => void {
    const stop = super.prefetchImportedModels(files);
    return () => {
      this.placedWhenReadAheadStopped = this.bufferBytesHanded.size;
      stop();
    };
  }

  override async addPlan(): Promise<PlanOpening> {
    this.importOpensWhenPlaced = this.importOpens();
    return { kind: "opened", plan: planSubject("plan-0", "Show floor"), over: [] };
  }
}

const utf8 = new TextEncoder();

async function customModel(name: string, bricks: number): Promise<ImportedFile> {
  const lines = [`0 ${name}, ${bricks} bricks`];
  for (let i = 0; i < bricks; i++) {
    lines.push(`1 4 ${(i % 32) * 20} ${-24 * Math.floor(i / 32)} 0 1 0 0 0 1 0 0 0 1 3001.dat`);
  }
  const bytes = utf8.encode(`${lines.join("\n")}\n`);
  return { sha256: await contentSha256(bytes), name, bytes };
}

function planCarrying(files: ReadonlyArray<ImportedFile>): PlanArchive {
  const shards = planShards(
    files.map((file, i) => ({
      ref: importRef(file.sha256),
      color: 0,
      x: i * BASEPLATE_LDU,
      z: 0,
      yPlates: 0,
      rot: 0,
    })),
    [],
  );
  const plan = {
    name: "Show floor",
    originChunkX: 0,
    originChunkZ: 0,
    maxOverhangMm: 0,
    maxReachMm: 700,
    footprint: { roomWidthMm: 4800, roomDepthMm: 3000, tables: [], obstacles: [] },
  };
  return {
    manifest: planManifest(
      { bundleVersion: "test", plan, disclaimer: "disclaimer" },
      shards.map(shardEntry),
    ),
    shards,
    credits: "credits",
    outputs: { "plan.svg": "<svg/>", "parts.csv": "", "bricklink.xml": "", "rebrickable.csv": "" },
    imports: files,
  };
}

describe("plan files", () => {
  it("looks up the names of every model file an opened plan carries over one connection and stores them over another, each held and stored numbered as only its own bytes", async () => {
    const indexedDb = new CountingIndexedDb();
    const edited = new PlanOpeningWorld(() => indexedDb.opens(IMPORT_DATABASE));
    const { session, repository } = await sessionOnIndexedDb({ edited, origin: indexedDb });
    await expectWhenNotified(session, () =>
      expect(session.view().importCompaction.status).toBe("done"),
    );
    const files = await Promise.all([
      customModel("my-station.mpd", 20_000),
      customModel("my-module.ldr", 9_000),
      customModel("my-cottage.ldr", 30),
      customModel("my-module.ldr", 12_000),
      customModel("my-yard.ldr", 15_000),
    ]);

    const importOpensBefore = indexedDb.opens(IMPORT_DATABASE);
    const opened = await session.openPlan({
      name: "my-plan.brrplan.zip",
      bytes: repository.packPlanArchive(planCarrying(files)),
    });
    const importOpensToLookUp = edited.importOpensWhenPlaced - importOpensBefore;
    const importOpensToStore = indexedDb.opens(IMPORT_DATABASE) - edited.importOpensWhenPlaced;
    const stored = await Promise.all(files.map((file) => repository.importedFile(file.sha256)));

    expect({
      opened,
      fileError: session.view().fileError,
      importOpensToLookUp,
      importOpensToStore,
      heldBufferBytes: files.map((file) => edited.bufferBytesHanded.get(file.sha256)),
      numbered: stored.map((file) => `${file?.name} ${file?.number}`).toSorted(),
      storedAsCarried: stored.map((file) => file?.bytes),
      storedBufferBytes: stored.map((file) => file?.bytes.buffer.byteLength),
    }).toEqual({
      opened: true,
      fileError: null,
      importOpensToLookUp: 1,
      importOpensToStore: 1,
      heldBufferBytes: files.map((file) => file.bytes.byteLength),
      numbered: [
        "my-cottage.ldr 1",
        "my-module.ldr 1",
        "my-module.ldr 2",
        "my-station.mpd 1",
        "my-yard.ldr 1",
      ],
      storedAsCarried: files.map((file) => file.bytes),
      storedBufferBytes: files.map((file) => file.bytes.byteLength),
    });
  });

  it("keeps the name and number this device gave a model file when an opened plan carries that file again, under the same name or another, and numbers a file it hasn't seen after them, all over one connection", async () => {
    const indexedDb = new CountingIndexedDb();
    const edited = new PlanOpeningWorld(() => indexedDb.opens(IMPORT_DATABASE));
    const { session, repository } = await sessionOnIndexedDb({ edited, origin: indexedDb });
    await expectWhenNotified(session, () =>
      expect(session.view().importCompaction.status).toBe("done"),
    );
    const [station, yard, depot, unseen] = await Promise.all([
      customModel("my-module.ldr", 3),
      customModel("my-module.ldr", 4),
      customModel("my-depot.ldr", 5),
      customModel("my-module.ldr", 6),
    ]);
    await repository.putImportedFiles([
      { ...station, number: 1 },
      { ...yard, number: 2 },
      { ...depot, number: 1 },
    ]);
    const carried = [yard, { ...depot, name: "adas-depot.ldr" }, unseen];

    const importOpensBefore = indexedDb.opens(IMPORT_DATABASE);
    const opened = await session.openPlan({
      name: "my-plan.brrplan.zip",
      bytes: repository.packPlanArchive(planCarrying(carried)),
    });
    const importOpensToLookUp = edited.importOpensWhenPlaced - importOpensBefore;
    const stored = await Promise.all(
      [station, yard, depot, unseen].map((file) => repository.importedFile(file.sha256)),
    );

    expect({
      opened,
      fileError: session.view().fileError,
      importOpensToLookUp,
      numbered: stored.map((file) => `${file?.name} ${file?.number}`),
    }).toEqual({
      opened: true,
      fileError: null,
      importOpensToLookUp: 1,
      numbered: ["my-module.ldr 1", "my-module.ldr 2", "my-depot.ldr 1", "my-module.ldr 3"],
    });
  });

  it("reads the models an opened plan carries ahead under the names this device gave them, and stops once they are placed", async () => {
    const edited = new PlanOpeningWorld(() => 0);
    const { session, repository } = await sessionOnIndexedDb({ edited });
    const [depot, unseen] = await Promise.all([
      customModel("my-depot.ldr", 5),
      customModel("my-module.ldr", 6),
    ]);
    await repository.putImportedFiles([{ ...depot, number: 1 }]);

    const opened = await session.openPlan({
      name: "my-plan.brrplan.zip",
      bytes: repository.packPlanArchive(
        planCarrying([{ ...depot, name: "adas-depot.ldr" }, unseen]),
      ),
    });

    expect({
      opened,
      begun: edited.readAheadBegun.map((names) => names.toSorted()),
      placedWhenStopped: edited.placedWhenReadAheadStopped,
    }).toEqual({
      opened: true,
      begun: [["my-depot.ldr", "my-module.ldr"]],
      placedWhenStopped: 2,
    });
  });

  it("refuses a plan file carrying a builder's own model that arrives cut short, saying it was cut short and to copy it again, and opens nothing", async () => {
    const edited = new PlanOpeningWorld(() => 0);
    const { session, repository, container } = await sessionOnIndexedDb({ edited });
    const plan = repository.packPlanArchive(
      planCarrying([await customModel("my-station.mpd", 40)]),
    );

    const opened = await session.openPlan({
      name: "my-plan.brrplan.zip",
      bytes: plan.subarray(0, plan.length / 2),
    });

    expect({
      opened,
      openedNothing: Number.isNaN(edited.importOpensWhenPlaced),
      fileError: session.view().fileError,
      said: saidWithReasons(container.get(OUTCOMES)),
    }).toEqual({
      opened: false,
      openedNothing: true,
      fileError: `Open the plan file: ${CUT_SHORT}`,
      said: {
        status: "refused",
        headline: "Open the plan file",
        detail: CUT_SHORT,
        reasons: ["lug:file-incomplete"],
      },
    });
  });
});

class StoredModelWorld extends BaseplateWorld {
  readonly heldBufferBytes = new Map<string, number>();

  override async addImportedModel(file: LibraryImport): Promise<ModelFileOutcome> {
    this.heldBufferBytes.set(file.sha256, file.bytes.buffer.byteLength);
    return { kind: "added", item: "imported" };
  }

  override async load(): Promise<ReadonlyArray<Issue>> {
    return [];
  }
}

it("holds a model file an earlier version stored as a view into its whole archive as only its own bytes when a world placing it opens", async () => {
  const factory = new IDBFactory();
  const edited = new StoredModelWorld();
  const { session, repository } = await sessionOnIndexedDb({ edited, origin: factory });
  await expectWhenNotified(session, () =>
    expect(session.view().importCompaction.status).toBe("done"),
  );
  const shed = { ...(await customModel("my-shed.ldr", 40)), number: 1 };
  await repository.putImportedFiles([shed]);
  await storeTheOldWay(factory, shed);
  const asStored = await repository.importedFile(shed.sha256);
  const placing: PlacementRecordV2 = {
    ref: importRef(shed.sha256),
    color: 0,
    x: 0,
    z: 0,
    yPlates: 0,
    rot: 0,
  };
  const world = await repository.create(SHOW, worldShards([placing], []), []);

  const opened = await session.openWorld(world.id);

  expect({
    storedBufferBytes: asStored?.bytes.buffer.byteLength,
    opened,
    heldBufferBytes: edited.heldBufferBytes.get(shed.sha256),
  }).toEqual({
    storedBufferBytes: shed.bytes.byteLength + 200_000,
    opened: true,
    heldBufferBytes: shed.bytes.byteLength,
  });
});

it("numbers a kept, unplaced model an opened world archive carries after the stored model file of its name", async () => {
  const elsewhere = await sessionOnIndexedDb({ edited: new PlanOpeningWorld(() => 0) });
  const kept = await customModel("my-wall.ldr", 3);
  elsewhere.session.placementsEdited(elsewhere.edited.place(0));
  await elsewhere.session.addModelFile({ name: kept.name, bytes: kept.bytes }, "quiet");
  await expectWhenNotified(elsewhere.session, () =>
    expect(elsewhere.session.view().unsavedEdits).toBe(false),
  );
  const exported = await elsewhere.session.exportWorld();
  const archive = await elsewhere.repository.readArchive(exported.bytes);

  const edited = new PlanOpeningWorld(() => 0);
  const { session, repository } = await sessionOnIndexedDb({ edited });
  const stored = { ...(await customModel("my-wall.ldr", 2)), number: 1 };
  await repository.putImportedFiles([stored]);
  const heldBeforeOpen = edited.bufferBytesHanded.size;
  const opened = await session.importWorld(exported.bytes);

  expect({
    exportedModels: archive.ok ? archive.value.manifest.models : archive.issues,
    exportedPlacesKept: archive.ok
      ? archive.value.shards.some((shard) =>
          shard.placements.some((placement) => placement.ref === importRef(kept.sha256)),
        )
      : archive.issues,
    heldBeforeOpen,
    opened,
    storedNumber: (await repository.importedFile(stored.sha256))?.number,
    keptNumber: (await repository.importedFile(kept.sha256))?.number,
  }).toEqual({
    exportedModels: [kept.sha256],
    exportedPlacesKept: false,
    heldBeforeOpen: 0,
    opened: true,
    storedNumber: 1,
    keptNumber: 2,
  });
});

class HeldLibraryWorld extends BaseplateWorld {
  readonly asked: string[] = [];
  readonly listed: string[] = [];
  private readonly outcomes = new Map<string, PromiseWithResolvers<ModelFileOutcome>>();

  override addImportedModel(
    file: LibraryImport,
    notice?: ModelImportNotice,
  ): Promise<ModelFileOutcome> {
    (notice === "offer" ? this.asked : this.listed).push(file.name);
    return this.outcomeOf(file.name).promise;
  }

  land(name: string): void {
    this.outcomeOf(name).resolve({ kind: "added", item: name });
  }

  refuse(name: string): void {
    this.outcomeOf(name).resolve({ kind: "refused", reason: "it draws nothing" });
  }

  fail(name: string, error: Error): void {
    const { promise, reject } = this.outcomeOf(name);
    promise.catch(() => undefined);
    reject(error);
  }

  cancel(name: string): void {
    this.fail(name, new ImportCancelled());
    this.outcomes.delete(name);
  }

  private outcomeOf(name: string): PromiseWithResolvers<ModelFileOutcome> {
    const outcome = this.outcomes.get(name) ?? Promise.withResolvers<ModelFileOutcome>();
    this.outcomes.set(name, outcome);
    return outcome;
  }
}

describe("a reopened world whose unplaced models are still loading", () => {
  const NAMES = ["my-wall.ldr", "my-shed.ldr", "my-gate.ldr"];

  async function reopened(numbered = true, names = NAMES, fileOf = customModel) {
    const origin = new IDBFactory();
    const seeding = await sessionOnIndexedDb({ origin });
    const files = await Promise.all(names.map((name, at) => fileOf(name, at + 2)));
    await seeding.repository.putImportedFiles(
      files.map((file) => ({
        ...file,
        bytes: file.bytes.slice(),
        ...(numbered ? { number: 1 } : {}),
      })),
    );
    const models = files.map((file) => file.sha256).toSorted();
    const { id } = await seeding.repository.create({ ...SHOW, models }, [], []);
    const edited = new HeldLibraryWorld();
    const tab = await sessionOnIndexedDb({ origin, edited, storage: watchingNothing });
    expect(await tab.session.openWorld(id)).toBe(true);
    const saved = async () => {
      await expectWhenNotified(tab.session, () =>
        expect(tab.session.view().unsavedEdits).toBe(false),
      );
      const stored = await tab.repository.read(id);
      return stored.ok ? stored.value.manifest.models : stored.issues;
    };
    const exported = async () => {
      const archive = await tab.repository.readArchive((await tab.session.exportWorld()).bytes);
      if (!archive.ok) throw new Error("the export can't be read back");
      return {
        models: archive.value.manifest.models,
        files: archive.value.imports.map((file) => file.sha256).toSorted(),
      };
    };
    const storedNumbers = async () => {
      const stored = await Promise.all(models.map((sha) => tab.repository.importedFile(sha)));
      return stored.map((file) => file?.number);
    };
    const allIn = () => vi.waitFor(() => expect(tab.session.view().loadingLibrary).toBeNull());
    return { ...tab, edited, origin, id, models, saved, exported, storedNumbers, allIn };
  }

  it("saves an edit and exports every model file before the first of them is in", async () => {
    const { session, edited, models, saved, exported } = await reopened();
    const atOpen = { opening: session.view().opening, loading: session.view().loadingLibrary };
    session.placementsEdited(edited.place(0));

    expect(atOpen).toEqual({ opening: null, loading: { models: 3, imported: 0 } });
    expect(await saved()).toEqual(models);
    expect(session.view().world).toMatchObject({ save: "saved", placements: 1 });
    expect(await exported()).toEqual({ models, files: models });
    expect(edited.asked).toHaveLength(1);
  });

  it.each(["a check of the stored copy", "a save"])(
    "stores all their files again when %s finds the browser cleared its storage",
    async (finder) => {
      const { session, edited, origin, models, saved, storedNumbers } = await reopened();
      await clearSiteData(origin);
      if (finder === "a save") session.placementsEdited(edited.place(0));
      else await session.keepStoredWorld();

      expect(await saved()).toEqual(models);
      expect(await storedNumbers()).toEqual([1, 1, 1]);
      expect(session.view().fileError).toMatch(/^This browser cleared the saved copy/u);
    },
  );

  it("numbers the ones an older version stored without a number, once, and two files of one name apart", async () => {
    const names = ["my-wall.ldr", "my-shed.ldr", "my-shed.ldr"];
    const { edited, storedNumbers, allIn } = await reopened(false, names);
    for (const name of names) edited.land(name);
    await allIn();

    expect((await storedNumbers()).toSorted()).toEqual([1, 1, 2]);
  });

  it("names a model that fails, lists the others, and keeps every file in saves, exports and a re-import", async () => {
    const { session, edited, models, saved, exported, allIn } = await reopened();
    edited.fail("my-wall.ldr", new Error("the parts library can't be reached"));
    edited.refuse("my-shed.ldr");
    edited.land("my-gate.ldr");
    await allIn();
    const [told = ""] = session.view().storageWarnings;
    session.placementsEdited(edited.place(0));
    const stored = await saved();
    const { bytes } = await session.exportWorld();
    const elsewhere = new HeldLibraryWorld();
    const other = await sessionOnIndexedDb({ edited: elsewhere });
    for (const name of NAMES) elsewhere.land(name);

    expect(edited.listed).toEqual(["my-gate.ldr"]);
    expect(told).toMatch(/can't be reached|draws nothing/u);
    expect(told).toContain("and 1 more");
    expect(stored).toEqual(models);
    expect(await exported()).toEqual({ models, files: models });
    expect(await other.session.importWorld(bytes)).toBe(true);
    const carried = await Promise.all(models.map((sha) => other.repository.importedFile(sha)));
    expect(carried.map((file) => file?.sha256)).toEqual(models);
  });

  it("reads their files ahead until they are all in", async () => {
    const { edited, allIn } = await reopened();
    const begun = edited.readAheadBegun.map((names) => names.toSorted());
    const stoppedEarly = edited.readAheadStopped;
    for (const name of NAMES) edited.land(name);
    await allIn();

    expect({ begun, stoppedEarly, stopped: edited.readAheadStopped }).toEqual({
      begun: [NAMES.toSorted()],
      stoppedEarly: 0,
      stopped: 1,
    });
  });

  it("credits each file an export carries by the author and licence lines in it, or says this app hadn't loaded it, both while they load and when they can't be loaded", async () => {
    const CC_BY_4 = "Licensed under CC BY 4.0 : see CAreadme.txt";
    const wall = [
      "0 FILE my-wall.mpd",
      "0 Author: Ada [ada]",
      `0 !LICENSE ${CC_BY_4}`,
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 my-arch.ldr",
      "0 FILE my-arch.ldr",
      "0 Author: Bo",
      `0 !LICENSE ${CC_BY_4}`,
    ];
    const contents = new Map([
      ["my-wall.mpd", utf8.encode(wall.join("\r\n"))],
      ["my-shed.io", new Uint8Array(deflateRawSync("0 Author: Cleo\n"))],
      ["my-gate.ldr", utf8.encode("0 My gate\n0 Author:\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n")],
      ["my-barn.ldr", Uint8Array.from(Buffer.from("0 Author: Zo\u00eb\n", "latin1"))],
      ["my-mill.ldr", Uint8Array.from(Buffer.from("\uFEFF0 Author: Dov\n", "utf16le"))],
    ]);
    const names = [...contents.keys()];
    const { session, repository, edited, allIn } = await reopened(true, names, async (name) => {
      const bytes = contents.get(name) ?? new Uint8Array();
      return { sha256: await contentSha256(bytes), name, bytes };
    });
    const credited = async () => {
      const archive = await repository.readArchive((await session.exportWorld()).bytes);
      const credits = archive.ok ? archive.value.credits : "";
      const [, listed = ""] = credits.split("\nImported models\n");
      const models = (listed.split("\n\n")[0] ?? "").split(/^ {2}(?=\S)/mu).slice(1);
      return new Map(
        models.map((model) => {
          const [named = "", ...said] = model.trimEnd().split(/\n */u);
          return [named.replace(/ \(sha256 [0-9a-f]{64}\)$/u, ""), said];
        }),
      );
    };
    const whileLoading = await credited();
    for (const name of names) edited.refuse(name);
    await allIn();

    expect(whileLoading).toEqual(
      new Map([
        [
          "my-wall.mpd",
          [
            "Authors: Ada [ada]; Bo",
            `License: ${CC_BY_4}`,
            "Parts not listed: this app hadn't loaded it",
          ],
        ],
        ["my-shed.io", ["Authors, license and parts not listed: this app hadn't loaded it"]],
        ["my-gate.ldr", ["Authors, license and parts not listed: this app hadn't loaded it"]],
        [
          "my-barn.ldr",
          [
            "Authors: Zo\u00eb",
            "License: No !LICENSE line in the file",
            "Parts not listed: this app hadn't loaded it",
          ],
        ],
        [
          "my-mill.ldr",
          [
            "Authors: Dov",
            "License: No !LICENSE line in the file",
            "Parts not listed: this app hadn't loaded it",
          ],
        ],
      ]),
    );
    expect(await credited()).toEqual(whileLoading);
  });

  it("loads the one an import was cancelled over again, after the others", async () => {
    const { session, edited, allIn } = await reopened();
    const [first = ""] = edited.asked;
    edited.cancel(first);
    for (const name of NAMES) edited.land(name);
    await allIn();

    expect(edited.asked).toHaveLength(4);
    expect(edited.asked.at(-1)).toBe(first);
    expect(edited.listed.toSorted()).toEqual(NAMES.toSorted());
    expect(session.view().storageWarnings).toEqual([]);
  });

  it("adds one of them at once when the builder imports its file by hand", async () => {
    const { session, edited, models, exported, storedNumbers, allIn } = await reopened();
    const last = NAMES.findLast((name) => !edited.asked.includes(name)) ?? "";
    edited.land(last);
    const { name, bytes } = await customModel(last, NAMES.indexOf(last) + 2);
    const added = await session.addModelFile({ name, bytes }, "quiet");
    const loadingThen = session.view().loadingLibrary;
    for (const each of NAMES) edited.land(each);
    await allIn();

    expect(added.kind).toBe("added");
    expect(loadingThen).toEqual({ models: 3, imported: 0 });
    expect(await exported()).toEqual({ models, files: models });
    expect(await storedNumbers()).toEqual([1, 1, 1]);
  });

  it("stops when another world opens, which neither lists nor keeps the one that lands late, and loads them all on the way back", async () => {
    const { session, edited, id, models, saved, exported, allIn } = await reopened();
    expect(await session.newWorld("Other")).toBe(true);
    for (const name of NAMES) edited.land(name);
    session.placementsEdited(edited.place(0));
    await saved();
    const inOther = { loading: session.view().loadingLibrary, ...(await exported()) };
    const lateInOther = {
      asked: edited.asked.length,
      listed: [...edited.listed],
      readAheadStopped: edited.readAheadStopped,
    };
    await session.openWorld(id);
    await allIn();

    expect(inOther).toEqual({ loading: null, models: undefined, files: [] });
    expect(lateInOther).toEqual({ asked: 1, listed: [], readAheadStopped: 1 });
    expect(edited.listed.toSorted()).toEqual(NAMES.toSorted());
    expect(await saved()).toEqual(models);
    expect(await exported()).toEqual({ models, files: models });
  });

  it("stops when their world is deleted, and the world opened next has none of them", async () => {
    const { session, repository, edited, id, exported } = await reopened();
    expect(await session.deleteWorld(id)).toBe(true);
    for (const name of NAMES) edited.land(name);

    expect((await repository.list()).some((world) => world.id === id)).toBe(false);
    expect(session.view().loadingLibrary).toBeNull();
    expect(await exported()).toEqual({ models: undefined, files: [] });
    expect(edited.listed).toEqual([]);
  });

  it("are all in the next tab when this one closes after an edit and before they're in", async () => {
    const { session, edited, origin, models, saved } = await reopened();
    session.placementsEdited(edited.place(0));
    await saved();
    const next = await sessionOnIndexedDb({ origin, edited: new HeldLibraryWorld() });
    const archive = await next.repository.readArchive((await next.session.exportWorld()).bytes);

    expect(next.session.view()).toMatchObject({ opening: null, world: { placements: 1 } });
    expect(archive.ok ? archive.value.imports.length : archive.issues).toBe(models.length);
  });
});

it("says how many named versions stay in this browser when a world that has some is exported, and nothing when it has none", async () => {
  const { session, container } = await sessionOnIndexedDb();
  const outcomes = container.get(OUTCOMES);
  const saidOnExport = async () => {
    (await session.exportWorld()).delivered();
    return latestSaid(outcomes);
  };

  const withNone = await saidOnExport();
  await session.saveVersion("Spring show");
  const withOne = await saidOnExport();
  await session.saveVersion("Autumn show");
  const withTwo = await saidOnExport();
  await session.newWorld("Other");
  const withNoneAgain = await saidOnExport();

  const headline = 'Exported "World 1" to World-1.brr.zip';
  expect({ withNone, withOne, withTwo, withNoneAgain }).toEqual({
    withNone: { status: "applied", headline, detail: null },
    withOne: {
      status: "applied",
      headline,
      detail: "its named version stays in this browser",
    },
    withTwo: {
      status: "applied",
      headline,
      detail: "its 2 named versions stay in this browser",
    },
    withNoneAgain: {
      status: "applied",
      headline: 'Exported "Other" to Other.brr.zip',
      detail: null,
    },
  });
});

it("counts the named versions of a listed world, open or not", async () => {
  const { session } = await sessionOnIndexedDb();
  const id = session.view().world?.id ?? "";
  await session.saveVersion("Spring show");
  await session.saveVersion("Autumn show");
  const whileOpen = await session.versionCount(id);
  await session.newWorld("Other");

  expect({
    whileOpen,
    whileClosed: await session.versionCount(id),
    other: await session.versionCount(session.view().world?.id ?? ""),
  }).toEqual({ whileOpen: 2, whileClosed: 2, other: 0 });
});

it("reports the stored named versions on export, and still exports when they can't be read", async () => {
  const { session, repository, container } = await sessionOnIndexedDb();
  const outcomes = container.get(OUTCOMES);
  const id = session.view().world?.id ?? "";
  await repository.saveVersion(id, "Saved in another tab");
  (await session.exportWorld()).delivered();
  const stored = latestSaid(outcomes)?.detail;

  const reading = vi.spyOn(repository, "versions").mockRejectedValue(new Error("can't read"));
  try {
    const count = await session.versionCount(id);
    (await session.exportWorld()).delivered();
    expect({ stored, count, unreadable: latestSaid(outcomes) }).toEqual({
      stored: "its named version stays in this browser",
      count: null,
      unreadable: {
        status: "applied",
        headline: 'Exported "World 1" to World-1.brr.zip',
        detail: "any named versions it has stay in this browser",
      },
    });
  } finally {
    reading.mockRestore();
  }
});

const SHOW: WorldHeader = {
  name: "Show",
  bundleVersion: "test",
  view: { targetX: 0, targetY: 0, targetZ: 0, distance: 2600, yaw: 0, pitch: 0.75 },
  disclaimer: "disclaimer",
  layers: [
    { id: 1, name: "Labels", kind: "notes", visible: true, locked: false, opacity: 80 },
    { ...BASE_LAYER, name: "Plates", locked: true },
    { id: 2, name: "Scenery", kind: "parts", visible: false, locked: false, opacity: 60 },
  ],
  contributors: [{ id: 3, name: "Ada", color: "#1f77b4" }],
  event: { title: "Show layout", startDate: "2027-03-12", endDate: "2027-03-14" },
};
const LABELS = noteShards([
  {
    kind: "text",
    index: 0,
    layer: 1,
    owner: 3,
    text: "Station",
    x: 0,
    z: 0,
    rot: 0,
    heightStuds: 4,
    color: "#000000",
  },
]);
const PLATE: PlacementRecordV2 = { ref: BASEPLATE, color: 2, x: 0, z: 0, yPlates: 0, rot: 0 };

function worldNames(session: IWorldSession): ReadonlyArray<string> {
  return session.view().worlds.map((world) => world.name);
}

function showArchive(
  repository: IWorldRepository,
  placements: ReadonlyArray<PlacementRecordV2>,
  header: WorldHeader = SHOW,
) {
  const shards = worldShards(placements, []);
  return repository.packArchive({
    manifest: worldManifest(header, shards.map(shardEntry), LABELS.map(noteShardEntry)),
    shards,
    notes: LABELS,
    credits: "credits",
    imports: [],
  });
}

function unownedNotesArchive(repository: IWorldRepository): Uint8Array {
  const shards = worldShards([PLATE], []);
  const notes = LABELS.map((shard) => ({
    ...shard,
    notes: shard.notes.map(({ owner: _owner, ...note }) => note),
  }));
  const { contributors: _contributors, ...header } = SHOW;
  return repository.packArchive({
    manifest: worldManifest(header, shards.map(shardEntry), notes.map(noteShardEntry)),
    shards,
    notes,
    credits: "credits",
    imports: [],
  });
}

function emptyPlan(id: string, name: string) {
  return {
    id,
    name,
    originChunkX: 0,
    originChunkZ: 0,
    maxOverhangMm: 0,
    maxReachMm: 700,
    footprint: {
      roomWidthMm: 4800,
      roomDepthMm: 3000,
      tables: [],
      obstacles: [],
      aisles: [],
      rooms: [],
    },
  };
}

describe("schema v2 document data", () => {
  it("keeps an imported world's layers, roster, event and notes through the saves of its edits", async () => {
    const { session, repository, edited } = await sessionOnIndexedDb();
    expect(await session.importWorld(showArchive(repository, [PLATE]))).toBe(true);
    const id = session.view().world?.id ?? "";

    session.placementsEdited(edited.place(1));
    await expectWhenNotified(session, () => expect(session.view().world?.placements).toBe(2));
    const stored = await repository.read(id);
    if (!stored.ok) throw new Error("the edited world didn't reopen");

    const { layers, contributors, event } = stored.value.manifest;
    expect({ layers, contributors, event, notes: stored.value.notes }).toEqual({
      layers: SHOW.layers,
      contributors: SHOW.contributors,
      event: SHOW.event,
      notes: LABELS,
    });
  });

  it("gives a new world, and a world opened without a notes layer, the Notes layer on top of its own, and saves it with the next edit", async () => {
    const { session, repository, layers, edited } = await sessionOnIndexedDb();
    const named = () => layers.table().layers.map(({ id, name, kind }) => [id, name, kind]);
    const storedLayers = async (id: string) => {
      const stored = await repository.read(id);
      if (!stored.ok) throw new Error("the world didn't reopen");
      return stored.value.manifest.layers.map(({ id: layer, name, kind }) => [layer, name, kind]);
    };
    const fresh = named();
    const freshStored = await storedLayers(session.view().world?.id ?? "");
    const tables: LayerRecordV2 = {
      id: 1,
      name: "Tables",
      kind: "plan",
      visible: true,
      locked: false,
      opacity: 100,
    };
    const unmarked: WorldHeader = { ...SHOW, layers: [{ ...BASE_LAYER, name: "Plates" }, tables] };
    const shards = worldShards([PLATE], []);
    const archive = repository.packArchive({
      manifest: worldManifest(unmarked, shards.map(shardEntry)),
      shards,
      notes: [],
      credits: "credits",
      imports: [],
    });

    expect(await session.importWorld(archive)).toBe(true);
    const id = session.view().world?.id ?? "";
    const opened = named();
    const openedStored = await storedLayers(id);
    session.placementsEdited(edited.place(1));
    await expectWhenNotified(session, () => expect(session.view().world?.placements).toBe(2));

    expect({ fresh, freshStored, opened, openedStored, saved: await storedLayers(id) }).toEqual({
      fresh: [
        [BASE_LAYER_ID, "Parts", "parts"],
        [1, "Notes", "notes"],
      ],
      freshStored: fresh,
      opened: [
        [BASE_LAYER_ID, "Plates", "parts"],
        [1, "Tables", "plan"],
        [2, "Notes", "notes"],
      ],
      openedStored: [
        [BASE_LAYER_ID, "Plates", "parts"],
        [1, "Tables", "plan"],
      ],
      saved: opened,
    });
  });

  it("saves an event edit as one undo step, saves the details each undo and redo restores, and brings them back when the world reopens", async () => {
    const { session, repository, container } = await sessionOnIndexedDb();
    const editor = container.get(EDITOR);
    startedSessions.push(editor);
    const events = container.get(EVENT_DETAILS);
    expect(await session.importWorld(showArchive(repository, [PLATE]))).toBe(true);
    const id = session.view().world?.id ?? "";
    const storedEvent = async () => {
      const stored = await repository.read(id);
      if (!stored.ok) throw new Error("the world didn't reopen");
      return stored.value.manifest.event ?? null;
    };
    const saved = (event: unknown) =>
      vi.waitFor(async () => expect(await storedEvent()).toEqual(event));
    const clubbed = { title: "Show layout", club: "PennLUG", startDate: "2027-03-12" };
    expect(events.event()).toEqual(SHOW.event);

    expect(
      events.edit({ ...eventDraft(SHOW.event ?? null), club: "  PennLUG ", endDate: "" }),
    ).toEqual({
      kind: "recorded",
    });
    await saved(clubbed);
    expect(editor.snapshot().history.undoLabel).toBe("event details");
    editor.undo(0);
    await saved(SHOW.event);
    editor.redo(0);
    await saved(clubbed);
    expect(events.edit(eventDraft(null))).toEqual({ kind: "recorded" });
    await saved(null);
    editor.undo(0);
    await saved(clubbed);

    expect(await session.newWorld("Other")).toBe(true);
    expect(events.event()).toBeNull();
    expect(await session.openWorld(id)).toBe(true);
    expect(events.event()).toEqual(clubbed);
  });

  it("opens a world whose placements are on layers, keeps each one's layer when its shard is rewritten, and saves a layer edit", async () => {
    const { session, repository, layers, edited } = await sessionOnIndexedDb();
    const scenic = { ...PLATE, x: BASEPLATE_LDU * 2, layer: 2 };
    expect(await session.importWorld(showArchive(repository, [PLATE, scenic]))).toBe(true);
    const id = session.view().world?.id ?? "";
    expect(layers.table().layers).toEqual(SHOW.layers);

    session.placementsEdited(edited.place(1));
    expect(layers.setLocked(2, true)).toEqual([]);
    session.documentEdited();
    await expectWhenNotified(session, () => expect(session.view().world?.placements).toBe(3));
    const stored = await repository.read(id);
    if (!stored.ok) throw new Error("the edited world didn't reopen");

    expect(stored.value.manifest.layers.find((layer) => layer.id === 2)?.locked).toBe(true);
    expect(
      stored.value.shards.flatMap((shard) => shard.placements.map(({ x, layer }) => [x, layer])),
    ).toEqual([
      [0, undefined],
      [BASEPLATE_LDU, undefined],
      [BASEPLATE_LDU * 2, 2],
    ]);
  });

  it("saves plans in a world with no plan layer onto the Tables layer they add, beside a layer created this session", async () => {
    const { session, repository, layers } = await sessionOnIndexedDb();
    const id = session.view().world?.id ?? "";
    const scenery = layers.create("Scenery", "parts");
    if (!scenery.ok) throw new Error("the layer wasn't created");
    session.documentEdited();
    session.plansEdited({
      regions: [
        {
          id: "plan-1",
          name: "Show floor",
          originChunkX: 0,
          originChunkZ: 0,
          maxOverhangMm: 0,
          maxReachMm: 700,
          footprint: {
            roomWidthMm: 4800,
            roomDepthMm: 3000,
            tables: [],
            obstacles: [],
            aisles: [],
            rooms: [],
          },
        },
      ],
      activePlanId: "plan-1",
      tableTypes: [],
    });
    const storedPlans = async () => {
      const stored = await repository.read(id);
      return stored.ok ? (stored.value.manifest.plans ?? []) : [];
    };
    await vi.waitFor(async () => expect(await storedPlans()).toHaveLength(1));
    const stored = await repository.read(id);
    if (!stored.ok) throw new Error("the planned world didn't reopen");

    const { layers: saved, plans } = stored.value.manifest;
    expect({
      layers: saved.map(({ name, kind }) => [name, kind]),
      planLayer: saved.find((layer) => layer.id === plans?.[0]?.layer)?.name,
      fileError: session.view().fileError,
    }).toEqual({
      layers: [
        ["Tables", "plan"],
        ["Parts", "parts"],
        ["Notes", "notes"],
        ["Scenery", "parts"],
      ],
      planLayer: "Tables",
      fileError: null,
    });
  });

  it("keeps the print sheets of a plan whose sets were changed beside the world and out of its manifest, gives them back to that plan when the world reopens, and keeps nothing for a plan left with its default sheets", async () => {
    const { session, repository, container } = await sessionOnIndexedDb();
    const sheetSets = container.get(SHEET_SETS);
    const id = session.view().world?.id ?? "";
    session.plansEdited({
      regions: [emptyPlan("plan-0", "Show floor"), emptyPlan("plan-1", "Workshop")],
      activePlanId: "plan-0",
      tableTypes: [],
    });
    sheetSets.sets("plan-1");
    const yard = sheetSets.add("plan-0");
    sheetSets.update("plan-0", yard.id, { name: "Yard plan", format: "svg" });
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    const stored = await repository.read(id);
    const kept = await repository.sheetSets(id);

    expect(await session.newWorld("Other")).toBe(true);
    expect(await session.openWorld(id)).toBe(true);
    const names = (planId: string) => sheetSets.sets(planId).map((set) => [set.name, set.format]);

    expect({
      manifestSheets: stored.ok ? stored.value.manifest.sheets : stored.issues,
      kept,
    }).toEqual({
      manifestSheets: undefined,
      kept: {
        version: 2,
        plans: {
          "plan-0": [
            expect.objectContaining({ name: "Main plan" }),
            expect.objectContaining({ name: "Table setup sheets" }),
            expect.objectContaining({ name: "Table plan" }),
            expect.objectContaining({ name: "Yard plan", format: "svg" }),
          ],
        },
      },
    });
    await vi.waitFor(() =>
      expect({ first: names("plan-0"), second: names("plan-1") }).toEqual({
        first: [
          ["Main plan", "pdf"],
          ["Table setup sheets", "pdf"],
          ["Table plan", "pdf"],
          ["Yard plan", "svg"],
        ],
        second: [
          ["Main plan", "pdf"],
          ["Table setup sheets", "pdf"],
          ["Table plan", "pdf"],
        ],
      }),
    );
  });

  it("opens a world whose placements are in nested groups, keeps each one's group when its shard is rewritten, saves an ungroup and leaves the group list out once it's empty", async () => {
    const { session, repository, edited } = await sessionOnIndexedDb();
    const station = { id: 0, name: "Station" };
    const platform = { id: 1, name: "Platform", parent: 0 };
    const grouped = { ...SHOW, groups: [station, platform] };
    const shards = worldShards(
      [
        { ...PLATE, group: 1 },
        { ...PLATE, x: BASEPLATE_LDU * 2, group: 0 },
      ],
      [],
    );
    const archive = repository.packArchive({
      manifest: worldManifest(grouped, shards.map(shardEntry), LABELS.map(noteShardEntry)),
      shards,
      notes: LABELS,
      credits: "credits",
      imports: [],
    });
    expect(await session.importWorld(archive)).toBe(true);
    const id = session.view().world?.id ?? "";
    const opened = edited.groups.groups;
    const ungroup = (outermost: number) => session.groupsEdited(edited.ungroup(outermost));
    const saved = async () => {
      const stored = await repository.read(id);
      if (!stored.ok) throw new Error("the edited world didn't reopen");
      const tags = stored.value.shards.flatMap((shard) =>
        shard.placements.map(({ x, group }) => [x, group]),
      );
      return { groups: stored.value.manifest.groups, tags };
    };

    session.placementsEdited(edited.place(1));
    await expectWhenNotified(session, () => expect(session.view().world?.placements).toBe(3));
    const rewritten = await saved();
    ungroup(0);
    await vi.waitFor(async () => expect((await saved()).groups).toHaveLength(1));
    const ungrouped = await saved();
    ungroup(1);
    await vi.waitFor(async () => expect((await saved()).groups).toBeUndefined());

    expect({ opened, rewritten, ungrouped, emptied: await saved() }).toEqual({
      opened: [station, platform],
      rewritten: {
        groups: [station, platform],
        tags: [
          [0, 1],
          [BASEPLATE_LDU, undefined],
          [BASEPLATE_LDU * 2, 0],
        ],
      },
      ungrouped: {
        groups: [{ id: 1, name: "Platform" }],
        tags: [
          [0, 1],
          [BASEPLATE_LDU, undefined],
          [BASEPLATE_LDU * 2, undefined],
        ],
      },
      emptied: {
        groups: undefined,
        tags: [
          [0, undefined],
          [BASEPLATE_LDU, undefined],
          [BASEPLATE_LDU * 2, undefined],
        ],
      },
    });
  });

  it("keeps each placement's owner and name and the roster through the saves of its edits, and keeps laid track that carries an owner", async () => {
    const { session, repository, edited, container } = await sessionOnIndexedDb();
    const roster = container.get(CONTRIBUTOR_ROSTER);
    const owned = { ...PLATE, owner: 3, name: "Ada's corner" };
    expect(await session.importWorld(showArchive(repository, [owned]))).toBe(true);
    const id = session.view().world?.id ?? "";
    const opened = roster.contributors();
    const added = roster.add("Grace");

    session.placementsEdited(edited.place(1));
    await expectWhenNotified(session, () => expect(session.view().world?.placements).toBe(2));
    const stored = await repository.read(id);
    if (!stored.ok) throw new Error("the edited world didn't reopen");
    const before = await repository.list();
    const shards = worldShards(
      [PLATE],
      [
        {
          index: 0,
          ref: "ldraw:53401",
          heading: 0,
          position: ["0", "0", "0", "0", "0", "0", "0", "0"],
          yPlates: 0,
          owner: 3,
        },
      ],
    );
    const ownedTrack = repository.packArchive({
      manifest: worldManifest(SHOW, shards.map(shardEntry)),
      shards,
      notes: [],
      credits: "credits",
      imports: [],
    });

    expect({
      opened,
      added: added.ok && added.value,
      contributors: stored.value.manifest.contributors,
      placements: stored.value.shards.flatMap((shard) => shard.placements),
    }).toEqual({
      opened: SHOW.contributors,
      added: 0,
      contributors: [...(SHOW.contributors ?? []), { id: 0, name: "Grace", color: "#d62728" }],
      placements: [owned, { ...PLATE, x: BASEPLATE_LDU }],
    });
    expect(await session.importWorld(ownedTrack)).toBe(true);
    const withTrack = await repository.read(session.view().world?.id ?? "");
    expect((await repository.list()).length).toBe(before.length + 1);
    expect(
      withTrack.ok && withTrack.value.shards.flatMap((shard) => shard.track.map((p) => p.owner)),
    ).toEqual([3]);
  });
});

it("refuses to export a world whose file the app couldn't open again, and says why", async () => {
  const { session, repository, container } = await sessionOnIndexedDb();
  const owned = { ...PLATE, owner: 3 };
  expect(await session.importWorld(showArchive(repository, [owned]))).toBe(true);
  container.get(CONTRIBUTOR_ROSTER).restore([]);

  await expect(session.exportWorld()).rejects.toThrow(
    "the file couldn't be opened again, so nothing was downloaded",
  );
  expect(container.get(OUTCOMES).latest()?.outcome.status).toBe("refused");
});

describe("imported world names", () => {
  it("names an imported world whose name a stored world already has with the next free number, cut to fit the longest name, and keeps a free name as the archive has it", async () => {
    const { session, repository } = await sessionOnIndexedDb();
    const longest = "L".repeat(WORLD_NAME_MAX_LENGTH);
    for (const name of ["Show", "Show", "World 1", longest, longest]) {
      const archive = showArchive(repository, [PLATE], { ...SHOW, name });
      expect(await session.importWorld(archive)).toBe(true);
    }

    expect(
      session
        .view()
        .worlds.map((world) => world.name)
        .toSorted(),
    ).toEqual(
      [
        "Show",
        "Show (2)",
        "World 1",
        longest,
        `${longest.slice(0, WORLD_NAME_MAX_LENGTH - " (2)".length)} (2)`,
      ].toSorted(),
    );
  });

  it("opens a world exported as World 1 in a fresh profile under that name, in place of the empty World 1 the profile starts with, storing exactly the archive's world, and keeps a World 1 that holds anything", async () => {
    const exported = { ...SHOW, name: "World 1" };
    const fresh = await sessionOnIndexedDb();
    const archive = showArchive(fresh.repository, [PLATE], exported);
    const sent = await fresh.repository.readArchive(archive);
    if (!sent.ok) throw new Error("the archive doesn't read back");
    const startedWith = worldNames(fresh.session);
    expect(await fresh.session.importWorld(archive)).toBe(true);
    const stored = await fresh.repository.read(fresh.session.view().world?.id ?? "");
    if (!stored.ok) throw new Error("the opened world didn't store");

    const used = await sessionOnIndexedDb();
    used.session.placementsEdited(used.edited.place(1));
    await expectWhenNotified(used.session, () =>
      expect(used.session.view().world?.placements).toBe(1),
    );
    expect(await used.session.importWorld(showArchive(used.repository, [PLATE], exported))).toBe(
      true,
    );

    expect({
      startedWith,
      worlds: worldNames(fresh.session),
      open: fresh.session.view().world?.name,
      manifest: stored.value.manifest,
      shards: stored.value.shards,
      notes: stored.value.notes,
    }).toEqual({
      startedWith: ["World 1"],
      worlds: ["World 1"],
      open: "World 1",
      manifest: sent.value.manifest,
      shards: sent.value.shards,
      notes: sent.value.notes,
    });
    expect(worldNames(used.session).toSorted()).toEqual(["World 1", "World 1 (2)"]);
  });

  it("keeps saving a world opened in a fresh profile in place of World 1 from an archive whose baseplate sits off the stud grid, its edits included", async () => {
    const fresh = await sessionOnIndexedDb();
    const offGrid = { ...PLATE, x: 10, z: 30 };
    const archive = showArchive(fresh.repository, [offGrid], { ...SHOW, name: "World 1" });

    const opened = await fresh.session.importWorld(archive);
    fresh.session.placementsEdited(fresh.edited.place(1));
    await expectWhenNotified(fresh.session, () =>
      expect(fresh.session.view().world?.placements).toBe(2),
    );
    const stored = await fresh.repository.read(fresh.session.view().world?.id ?? "");
    if (!stored.ok) throw new Error("the opened world didn't store");

    expect({
      opened,
      worlds: worldNames(fresh.session),
      save: fresh.session.view().world?.save,
      placed: stored.value.shards.flatMap((shard) => shard.placements.map(({ x, z }) => [x, z])),
    }).toEqual({
      opened: true,
      worlds: ["World 1"],
      save: "saved",
      placed: [
        [10, 30],
        [BASEPLATE_LDU, 0],
      ],
    });
  });

  it("names an untyped new world the lowest World N no stored world has, and a typed name a stored world has with the next free number, so New never repeats a stored world's name", async () => {
    const { session, repository } = await sessionOnIndexedDb();
    expect(await session.newWorld("")).toBe(true);
    expect(await session.newWorld("")).toBe(true);
    const firstWorld = (await repository.list()).find((world) => world.name === "World 1");
    expect(await session.deleteWorld(firstWorld?.id ?? "")).toBe(true);
    expect(await session.newWorld("")).toBe(true);
    expect(await session.newWorld(" World 2 ")).toBe(true);

    expect(
      session
        .view()
        .worlds.map((world) => world.name)
        .toSorted(),
    ).toEqual(["World 1", "World 2", "World 3", "World 2 (2)"].toSorted());
  });
});

async function placementsStoredIn(
  repository: IWorldRepository,
  id: string,
): Promise<number | ReadonlyArray<Issue>> {
  const stored = await repository.read(id);
  return stored.ok ? stored.value.manifest.placements : stored.issues;
}

function versionsRefused(stored: IWorldRepository): IWorldRepository {
  return new Proxy(stored, {
    get: (target, key, receiver) =>
      key === "versions"
        ? () => Promise.reject(new Error("the disk failed"))
        : Reflect.get(target, key, receiver),
  });
}

async function versionedWorld(options: IndexedDbTab = {}) {
  const tab = await sessionOnIndexedDb(options);
  const { session, edited, repository } = tab;
  session.placementsEdited(edited.place(0));
  session.placementsEdited(edited.place(1));
  expect(await session.saveVersion("Before the show")).toBe(true);
  const id = session.view().world?.id ?? "";
  const versionNames = async () => (await repository.versions(id)).map(({ name }) => name);
  return { ...tab, id, versionNames };
}

describe("saved versions", () => {
  it("open as a new world named after both, and leave the open world and its versions as they were", async () => {
    const { session, edited, repository, id, versionNames } = await versionedWorld();
    session.placementsEdited(edited.place(2));

    expect(await session.openVersion(1)).toBe(true);

    const opened = session.view().world;
    expect({ name: opened?.name, placements: edited.placements }).toEqual({
      name: "World 1, Before the show",
      placements: 2,
    });
    session.placementsEdited(edited.place(4));
    session.placementsEdited(edited.place(5));
    await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));
    expect(await placementsStoredIn(repository, opened?.id ?? "")).toBe(4);
    expect(await placementsStoredIn(repository, id)).toBe(3);
    expect(await versionNames()).toEqual(["Before the show"]);
    expect(session.versions).toEqual([]);

    expect(await session.openWorld(id)).toBe(true);
    expect(await session.openVersion(1)).toBe(true);
    expect(session.view().world?.name).toBe("World 1, Before the show (2)");
  });

  it("keep the stations they were saved with when opened as a new world or used to bring a lost world back", async () => {
    const origin = new IDBFactory();
    const { session, repository, id } = await versionedWorld({ origin });
    const stations: StoredStations = {
      format: "brr.stations",
      schemaVersion: 1,
      nextId: 2,
      stations: [],
    };
    const stored = await repository.read(id);
    if (!stored.ok) throw new Error("the world can't be read");
    await repository.save(id, {
      header: worldHeader(stored.value.manifest),
      put: [],
      drop: [],
      putNotes: [],
      dropNotes: [],
      stations,
    });
    expect(await session.saveVersion("With stations")).toBe(true);

    expect(await session.openVersion(2)).toBe(true);
    const opened = await repository.read(session.view().world?.id ?? "");
    expect(opened.ok && opened.value.stations).toEqual(stations);

    await deletedDatabase(origin, worldDatabaseName(id));
    expect(await session.openWorld(id)).toBe(true);
    const recovered = await repository.read(id);
    expect(recovered.ok && recovered.value.stations).toEqual(stations);
  });

  it("can still be opened when one of the world's areas is damaged, since the world opens read-only with the rest", async () => {
    const origin = new IDBFactory();
    const before = await sessionOnIndexedDb({ origin });
    before.session.placementsEdited(before.edited.place(0));
    before.session.placementsEdited(before.edited.place(FAR_COLUMN));
    expect(await before.session.saveVersion("Before the show")).toBe(true);
    const id = before.session.view().world?.id ?? "";
    before.session.dispose();
    await damageOneArea(origin, id);

    const { session, container } = await sessionOnIndexedDb({ origin });
    const opened = session.view();

    expect({
      id: opened.world?.id,
      worlds: worldNames(session),
      partUnread: opened.world?.partUnread,
      readOnly: opened.readOnly,
      refusal: readOnlyReason(opened),
      placements: opened.world?.placements,
      said: opened.fileError,
      takesEditing: await session.takeEditing(),
      following: container.get(INPUT_CONTROLLER).followingOtherTab(),
    }).toEqual({
      id,
      worlds: ["World 1"],
      partUnread: true,
      readOnly: true,
      refusal: REASON.partUnread,
      placements: 1,
      said: `"World 1" opened without 1 of its 2 areas, because this browser can't read that back. The world is read-only here and its saved copy is left as it is. Reload the page to try again, open a saved version (File > Versions), or export this world and open the exported file to go on without what's missing.`,
      takesEditing: false,
      following: false,
    });

    expect(await session.openVersion(1)).toBe(true);
    const version = session.view();
    expect({
      name: version.world?.name,
      placements: version.world?.placements,
      partUnread: version.world?.partUnread,
      readOnly: version.readOnly,
      said: version.fileError,
    }).toEqual({
      name: "World 1, Before the show",
      placements: 2,
      partUnread: undefined,
      readOnly: false,
      said: null,
    });
  });

  it("aren't the only way back from a damaged area, since the world never saves over its stored copy and exports the rest", async () => {
    const origin = new IDBFactory();
    const before = await sessionOnIndexedDb({ origin });
    before.session.placementsEdited(before.edited.place(0));
    before.session.placementsEdited(before.edited.place(FAR_COLUMN));
    await vi.waitFor(() => expect(before.session.view().unsavedEdits).toBe(false));
    const id = before.session.view().world?.id ?? "";
    before.session.dispose();
    await damageOneArea(origin, id);
    const damaged = await storedShardTexts(origin, id);

    const { session, edited, repository } = await sessionOnIndexedDb({ origin });
    const exported = await repository.readArchive((await session.exportWorld()).bytes);
    session.placementsEdited(edited.place(1));
    const saved = await session.saveWorld();

    expect({
      exported: exported.ok && exported.value.manifest.placements,
      saved,
      stored: await storedShardTexts(origin, id),
    }).toEqual({ exported: 1, saved: false, stored: damaged });
    expect(await session.deleteWorld(id)).toBe(true);
    expect(worldNames(session)).toEqual(["World 1"]);
    expect(session.view().world?.id).not.toBe(id);
  });

  it("can still be opened when none of what the world placed can be read", async () => {
    const origin = new IDBFactory();
    const before = await versionedWorld({ origin });
    before.session.dispose();
    await damageOneArea(origin, before.id);

    const { session } = await sessionOnIndexedDb({ origin });

    expect({ id: session.view().world?.id, readOnly: session.view().readOnly }).toEqual({
      id: before.id,
      readOnly: true,
    });
    expect(session.view().fileError).toContain("opened without any of its parts and track");
    expect(await session.openVersion(1)).toBe(true);
    expect(session.view().world?.placements).toBe(2);
  });

  it("don't open, and keep the open world, when the version's copy can't be read", async () => {
    const { session, edited, repository } = await versionedWorld();
    vi.spyOn(repository, "readVersion").mockResolvedValue({
      ok: false,
      issues: [{ path: "manifest", message: "is damaged" }],
    });

    expect(await session.openVersion(1)).toBe(false);

    expect({ said: session.view().fileError, placements: edited.placements }).toEqual({
      said: "opening the version failed: manifest: is damaged",
      placements: 2,
    });
    expect(worldNames(session)).toEqual(["World 1"]);
  });

  it("keep an emptied World 1 when an archive opens in a fresh profile, which would otherwise replace it, versions and all", async () => {
    const { session, edited, repository, id, versionNames } = await versionedWorld();
    session.placementsEdited(edited.undo());
    session.placementsEdited(edited.undo());

    expect(await session.importWorld(worldOneArchive(repository))).toBe(true);

    expect(worldNames(session).toSorted()).toEqual(["World 1", "World 1 (2)"]);
    expect(await versionNames()).toEqual(["Before the show"]);
    expect(await placementsStoredIn(repository, id)).toBe(0);
  });

  it("bring a world back from the newest one when the browser lost only the world's own database, and say so", async () => {
    const origin = new IDBFactory();
    const { session, edited, repository, id, versionNames } = await versionedWorld({ origin });
    session.placementsEdited(edited.place(2));
    expect(await session.saveVersion("After the show")).toBe(true);
    expect(await session.newWorld("Second")).toBe(true);
    await deletedDatabase(origin, worldDatabaseName(id));

    expect(await session.openWorld(id)).toBe(true);

    expect(session.view().fileError).toBe(
      'This browser lost the saved copy of "World 1", so it was brought back from its newest readable version, "After the show".',
    );
    expect({ name: session.view().world?.name, placements: edited.placements }).toEqual({
      name: "World 1",
      placements: 3,
    });
    expect(await placementsStoredIn(repository, id)).toBe(3);
    expect(await versionNames()).toEqual(["Before the show", "After the show"]);
  });

  it("and the world's own copy stay when this app can't read that copy, and opening it says so", async () => {
    const origin = new IDBFactory();
    const { session, repository, id, versionNames } = await versionedWorld({ origin });
    expect(await session.newWorld("Second")).toBe(true);
    await removedListEntry(origin, id);
    vi.spyOn(repository, "relist").mockResolvedValue(null);

    expect(await session.openWorld(id)).toBe(false);

    expect(session.view().fileError).toBe(
      "open failed: its saved copy can't be read by this copy of the app",
    );
    expect((await repository.checkStored(id, [])).manifest).toBe(true);
    expect(await versionNames()).toEqual(["Before the show"]);
  });

  it("don't keep the app from starting, or a world from being stored again, when they can't be read, and the builder is told", async () => {
    const origin = new IDBFactory();
    await versionedWorld({ origin, storage: watchingNothing });

    const { session, edited } = await sessionOnIndexedDb({
      origin,
      storage: (stored) => versionsRefused(watchingNothing(stored)),
    });
    const warnings = [
      "The saved versions of World 1 can't be read here (the disk failed). The layout itself opened and is saved as usual.",
    ];
    expect({ placements: edited.placements, told: session.view().storageWarnings }).toEqual({
      placements: 2,
      told: warnings,
    });

    await clearSiteData(origin);
    await session.keepStoredWorld();
    expect({ save: session.view().world?.save, told: session.view().fileError }).toEqual({
      save: "saved",
      told: WORLD_1_STORED_AGAIN,
    });
  });

  it("are said to be gone when the browser cleared them with the world and only the world could be saved again", async () => {
    const origin = new IDBFactory();
    const { session } = await versionedWorld({ origin, storage: watchingNothing });
    await clearSiteData(origin);

    await session.keepStoredWorld();

    expect(session.view().fileError).toBe(
      "This browser cleared the saved copy of World 1 and its saved versions. The layout is saved again from this tab, but the versions are gone. Export a .brr.zip to keep a copy outside the browser.",
    );
    expect(session.versions).toEqual([]);
  });

  it("are said to be gone when the browser cleared them with the world and the world could be saved again only on a later try", async () => {
    const origin = new IDBFactory();
    const { session, repository } = await versionedWorld({ origin, storage: watchingNothing });
    await clearSiteData(origin);
    const restore = vi
      .spyOn(repository, "restore")
      .mockRejectedValue(new Error("the disk is full"));

    await session.keepStoredWorld();
    const firstTry = session.view().world?.save;
    restore.mockRestore();
    await session.retrySave();

    expect({ firstTry, told: session.view().fileError, versions: session.versions }).toEqual({
      firstTry: "failed",
      told: "This browser cleared the saved copy of World 1 and its saved versions. The layout is saved again from this tab, but the versions are gone. Export a .brr.zip to keep a copy outside the browser.",
      versions: [],
    });
  });

  it("let edits be saved while one is still loading to be compared", async () => {
    const { session, edited, repository, id } = await versionedWorld();
    const loading = Promise.withResolvers<void>();
    const compareWith = vi.spyOn(edited, "compareWith").mockReturnValue(loading.promise);
    const comparing = session.compareWithVersion(1);
    await vi.waitFor(() => expect(compareWith).toHaveBeenCalled());

    session.placementsEdited(edited.place(2));
    const whileLoading = await vi
      .waitFor(async () => expect(await placementsStoredIn(repository, id)).toBe(3))
      .then(
        () => placementsStoredIn(repository, id),
        () => placementsStoredIn(repository, id),
      );
    loading.resolve();

    expect(await comparing).toBe(true);
    expect(whileLoading).toBe(3);
  });
});

type FirstWorldTab = Awaited<ReturnType<typeof sessionOnIndexedDb>>;

const CLUB_TABLE = {
  id: 1,
  name: "Club table",
  widthMm: 1200,
  depthMm: 600,
  heightMm: 750,
  color: "#8c564b",
  owned: 4,
};

function worldOneArchive(repository: IWorldRepository): Uint8Array {
  return showArchive(repository, [PLATE], { ...SHOW, name: "World 1" });
}

function listEntryRemovalFails(origin: IDBFactory): (stored: IWorldRepository) => IWorldRepository {
  return (stored) =>
    new Proxy(stored, {
      get: (target, key, receiver) =>
        key === "remove"
          ? async (id: string) => {
              await deletedDatabase(origin, worldDatabaseName(id));
              throw new Error("UnknownError: the world list couldn't be written");
            }
          : Reflect.get(target, key, receiver),
    });
}

function copiesDontStay(
  origin: IDBFactory,
  restored: (id: string) => void,
): (stored: IWorldRepository) => IWorldRepository {
  return (stored) =>
    new Proxy(stored, {
      get: (target, key, receiver) =>
        key === "restore"
          ? async (...args: Parameters<IWorldRepository["restore"]>) => {
              const summary = await target.restore(...args);
              restored(args[0]);
              await deletedDatabase(origin, worldDatabaseName(args[0]));
              return summary;
            }
          : Reflect.get(target, key, receiver),
    });
}

function removalFails(stored: IWorldRepository): IWorldRepository {
  return new Proxy(stored, {
    get: (target, key, receiver) =>
      key === "remove"
        ? async () => {
            throw new Error("UnknownError: the database couldn't be deleted");
          }
        : Reflect.get(target, key, receiver),
  });
}

describe("opening an archive in place of the untouched World 1", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each<[string, (tab: FirstWorldTab) => void, ReadonlyArray<string>]>([
    ["a renamed layer", ({ layers }) => layers.rename(BASE_LAYER_ID, "Plates"), ["World 1 (2)"]],
    ["a locked layer", ({ layers }) => layers.setLocked(BASE_LAYER_ID, true), ["World 1 (2)"]],
    ["a hidden layer", ({ layers }) => layers.setVisible(BASE_LAYER_ID, false), ["World 1 (2)"]],
    ["an added layer", ({ layers }) => layers.create("Scenery", "parts"), ["World 1 (2)"]],
    [
      "third-party track allowed",
      ({ edited }) => {
        edited.allowThirdParty = true;
      },
      ["World 1 (2)"],
    ],
    [
      "a table type and no plan",
      ({ session }) => session.plansEdited({ ...NO_PLANS, tableTypes: [CLUB_TABLE] }),
      ["World 1 (2)"],
    ],
    ["only a moved camera", ({ container }) => container.get(EDITOR_CAMERA).orbit(5, 0), []],
  ])(
    "keeps a World 1 with %s, where a fresh world differs, and replaces it otherwise",
    async (_setting, configure, keptBeside) => {
      const tab = await sessionOnIndexedDb();
      configure(tab);
      tab.session.documentEdited();
      tab.session.pollCamera();

      expect(await tab.session.importWorld(worldOneArchive(tab.repository))).toBe(true);

      expect(worldNames(tab.session).toSorted()).toEqual(["World 1", ...keptBeside]);
      expect(tab.session.view().world?.name).toBe(keptBeside[0] ?? "World 1");
    },
  );

  it("keeps World 1 when a builder places something in it while the archive is being stored", async () => {
    const { session, edited, repository } = await sessionOnIndexedDb();
    const create = repository.create.bind(repository);
    vi.spyOn(repository, "create").mockImplementation((...world) => {
      session.placementsEdited(edited.place(1));
      return create(...world);
    });

    expect(await session.importWorld(worldOneArchive(repository))).toBe(true);

    expect(
      (await repository.list()).map(({ name, placements }) => `${name}: ${placements}`).toSorted(),
    ).toEqual(["World 1 (2): 1", "World 1: 1"]);
  });

  it("keeps World 1 when another tab has it open read-only as this tab opens an archive of that name, opening the archive under a name of its own, and lets the other tab go on editing World 1", async () => {
    vi.stubGlobal("navigator", { locks: new OriginLocks() });
    const origin = new IDBFactory();
    const opener = await sessionOnIndexedDb({ origin });
    const reader = await sessionOnIndexedDb({ origin });
    const readOnlyBefore = reader.session.view().readOnly;

    expect(await opener.session.importWorld(worldOneArchive(opener.repository))).toBe(true);
    await expectWhenNotified(reader.session, () =>
      expect(reader.session.view().readOnly).toBe(false),
    );
    reader.session.placementsEdited(reader.edited.place(1));
    await expectWhenNotified(reader.session, () =>
      expect(reader.session.view().world?.placements).toBe(1),
    );

    expect({
      readOnlyBefore,
      opener: {
        open: opener.session.view().world?.name,
        worlds: worldNames(opener.session).toSorted(),
        notice: opener.session.view().fileError,
      },
      reader: {
        open: reader.session.view().world?.name,
        worlds: worldNames(reader.session).toSorted(),
        saved: reader.session.view().world?.save,
        notice: reader.session.view().fileError,
      },
      stored: (await opener.repository.list())
        .map(({ name, placements }) => `${name}: ${placements}`)
        .toSorted(),
    }).toEqual({
      readOnlyBefore: true,
      opener: {
        open: "World 1 (2)",
        worlds: ["World 1", "World 1 (2)"],
        notice:
          '"World 1 (2)" opened as a world of its own. "World 1" is open in another tab, so it\'s still in the world list.',
      },
      reader: {
        open: "World 1",
        worlds: ["World 1", "World 1 (2)"],
        saved: "saved",
        notice: null,
      },
      stored: ["World 1 (2): 1", "World 1: 1"],
    });
  });

  it("reports the archive as opened when removing the empty World 1 afterwards fails, says why World 1 stays in the open's outcome, and lists both worlds", async () => {
    const { session, repository, container } = await sessionOnIndexedDb({
      storage: removalFails,
    });

    expect(await session.importWorld(showArchive(repository, [PLATE]))).toBe(true);
    const reported = container.get(OUTCOMES).latest();

    expect({
      open: session.view().world?.name,
      worlds: worldNames(session).toSorted(),
      listed: (await repository.list()).map(({ name }) => name).toSorted(),
      notice: session.view().fileError,
      reported: reported && {
        surface: reported.surface,
        status: reported.outcome.status,
        headline: reported.text.headline,
        detail: reported.text.detail,
      },
    }).toEqual({
      open: "Show",
      worlds: ["Show", "World 1"],
      listed: ["Show", "World 1"],
      notice:
        '"Show" opened as a world of its own. "World 1" couldn\'t be removed (UnknownError: the database couldn\'t be deleted), so it\'s still in the world list.',
      reported: {
        surface: "document",
        status: "applied",
        headline: 'Imported world "Show"',
        detail:
          "\"World 1\" couldn't be removed (UnknownError: the database couldn't be deleted), so it's still in the world list",
      },
    });
  });
});

function placementXs(shards: ReadonlyArray<WorldShardV2>): ReadonlyArray<number> {
  return shards.flatMap((shard) => shard.placements.map(({ x }) => x));
}

describe("kits", () => {
  it("lists the kits another tab saved and drops the ones it removed once the builder is back on this tab", async () => {
    const origin = new IDBFactory();
    const here = await sessionOnIndexedDb({ origin });
    const elsewhere = await sessionOnIndexedDb({ origin });
    elsewhere.edited.place(0);
    const kitNames = () => here.session.view().kits.map(({ name }) => name);

    await elsewhere.session.saveKit("Yard corner", "personal");
    await here.session.keepStoredWorld();
    const afterSave = kitNames();
    const [kit] = here.session.view().kits;
    if (!kit) throw new Error("the other tab's kit isn't listed");
    const held = await here.session.placeKit(kit.id);
    await elsewhere.session.removeKit(kit.id);
    await here.session.keepStoredWorld();

    expect({ afterSave, held, afterRemove: kitNames() }).toEqual({
      afterSave: ["Yard corner"],
      held: true,
      afterRemove: [],
    });
  });

  it("saves the selected parts as a world archive in the personal or club library, places a kit from its stored archive, takes a kit file into the club library and drops a removed kit", async () => {
    const { session, repository, edited } = await sessionOnIndexedDb();
    edited.place(0);
    edited.place(1);
    const blank = await session.saveKit("  ", "personal");
    const blankError = session.view().fileError;
    const pair = await session.saveKit(" Two plates ", "personal");
    edited.place(2);
    const row = await session.saveKit("Three plates", "club");
    const saved = session.view().kits;
    const rowKit = saved.find((kit) => kit.library === "club");
    if (!pair || !row || !rowKit) throw new Error("the kits weren't saved");
    const opened = await repository.readArchive(row.bytes);
    expect(await session.placeKit(rowKit.id)).toBe(true);
    const downloaded = await session.exportKit(rowKit.id);
    const shards = worldShards([PLATE], []);
    const plain = repository.packArchive({
      manifest: worldManifest(SHOW, shards.map(shardEntry)),
      shards,
      notes: [],
      credits: "credits",
      imports: [],
    });
    const withNotes = await session.addKitFiles(oneKitFile(unownedNotesArchive(repository)));
    const notesError = session.view().fileError;
    expect(await session.addKitFiles(oneKitFile(plain))).toBe(true);
    const added = session.view().kits;
    expect(await session.removeKit(rowKit.id)).toBe(true);

    expect({ blank, blankError, files: [pair.fileName, row.fileName] }).toEqual({
      blank: null,
      blankError: "saving the kit failed: kit name: must be 1 to 200 characters, not all spaces",
      files: ["Two-plates.brr.zip", "Three-plates.brr.zip"],
    });
    expect(
      saved.map(({ name, library, placements, track }) => [name, library, placements, track]),
    ).toEqual([
      ["Three plates", "club", 3, 0],
      ["Two plates", "personal", 2, 0],
    ]);
    expect(opened.ok && [opened.value.manifest.name, placementXs(opened.value.shards)]).toEqual([
      "Three plates",
      [0, BASEPLATE_LDU, BASEPLATE_LDU * 2],
    ]);
    expect(edited.heldKits.map(({ name, shards: held }) => [name, placementXs(held)])).toEqual([
      ["Three plates", [0, BASEPLATE_LDU, BASEPLATE_LDU * 2]],
    ]);
    expect(downloaded).toEqual(row);
    expect({ withNotes, notesError }).toEqual({
      withNotes: false,
      notesError:
        "adding the kit failed: a kit holds parts and track only, and the file also holds notes",
    });
    expect(added.map(({ name, library }) => [name, library])).toEqual([
      ["Show", "club"],
      ["Three plates", "club"],
      ["Two plates", "personal"],
    ]);
    expect(session.view().kits.map(({ name }) => name)).toEqual(["Show", "Two plates"]);
    expect((await repository.kits()).map(({ name }) => name)).toEqual(["Show", "Two plates"]);
  });

  it("lists members' different kits of one name under that name with a number, says so, places and downloads each by its listed name, and keeps a kit's listed name when its file is added again", async () => {
    const { session, repository, edited, container } = await sessionOnIndexedDb();
    const outcomes = container.get(OUTCOMES);
    const kitFile = (plates: ReadonlyArray<typeof PLATE>) => {
      const shards = worldShards(plates, []);
      return repository.packArchive({
        manifest: worldManifest({ ...SHOW, name: "World 1" }, shards.map(shardEntry)),
        shards,
        notes: [],
        credits: "credits",
        imports: [],
      });
    };
    const adas = kitFile([PLATE]);
    const bobs = kitFile([PLATE, { ...PLATE, x: PLATE.x + BASEPLATE_LDU }]);
    const listed = () =>
      session
        .view()
        .kits.map(({ name, library }) => [library, name])
        .toSorted();

    await session.addKitFiles(oneKitFile(adas));
    const first = latestSaid(outcomes);
    await session.addKitFiles(oneKitFile(bobs));
    const second = latestSaid(outcomes);
    const club = listed();
    const bobsKit = session.view().kits.find((kit) => kit.placements === 2);
    const adasKit = session.view().kits.find((kit) => kit.placements === 1);
    if (!bobsKit || !adasKit) throw new Error("the kits weren't added");
    await session.placeKit(bobsKit.id);
    const downloaded = await session.exportKit(bobsKit.id);
    await session.removeKit(adasKit.id);
    await session.addKitFiles(oneKitFile(bobs));
    const again = { said: latestSaid(outcomes), listed: listed() };
    edited.place(0);
    const own = await session.saveKit("World 1 (2)", "personal");

    expect({ first, second, club }).toEqual({
      first: {
        status: "applied",
        headline: 'Added kit "World 1" to Club kits',
        detail: null,
      },
      second: {
        status: "applied",
        headline: 'Added kit "World 1 (2)" to Club kits',
        detail: 'Club kits already has a different kit named "World 1"',
      },
      club: [
        ["club", "World 1"],
        ["club", "World 1 (2)"],
      ],
    });
    expect(edited.heldKits.map(({ name }) => name)).toEqual(["World 1 (2)"]);
    expect(downloaded).toEqual({ fileName: "World-1-2.brr.zip", bytes: bobs });
    expect(again).toEqual({
      said: {
        status: "applied",
        headline: 'Added kit "World 1 (2)" to Club kits',
        detail: null,
      },
      listed: [["club", "World 1 (2)"]],
    });
    expect({ file: own?.fileName, listed: listed() }).toEqual({
      file: "World-1-2.brr.zip",
      listed: [
        ["club", "World 1 (2)"],
        ["personal", "World 1 (2)"],
      ],
    });
  });

  it("adds the kit files members sent in one go, naming each file it can't add with its reason and each kit it had to number, and says which file is wrong when none can be added", async () => {
    const { session, repository, container } = await sessionOnIndexedDb();
    const outcomes = container.get(OUTCOMES);
    const worldOf = (plates: number) => {
      const shards = worldShards(
        Array.from({ length: plates }, (_, at) => ({ ...PLATE, x: at * BASEPLATE_LDU })),
        [],
      );
      return repository.packArchive({
        manifest: worldManifest({ ...SHOW, name: "World 1" }, shards.map(shardEntry)),
        shards,
        notes: [],
        credits: "credits",
        imports: [],
      });
    };
    const adas: ChosenFile = { name: "ada.brr.zip", read: async () => worldOf(1) };
    const bobs: ChosenFile = { name: "bob.brr.zip", read: async () => worldOf(2) };
    const withNotes: ChosenFile = {
      name: "cleo.brr.zip",
      read: async () => unownedNotesArchive(repository),
    };
    const moved: ChosenFile = {
      name: "dev.brr.zip",
      read: () => Promise.reject(new Error("the file was moved")),
    };

    const added = await session.addKitFiles([adas, withNotes, bobs, moved]);
    const said = latestSaid(outcomes);
    const shelved = session.view().kits.map(({ name, placements }) => [name, placements]);
    const noneAdded = await session.addKitFiles([withNotes, moved]);

    expect({ added, said, shelved }).toEqual({
      added: true,
      said: {
        status: "partly-applied",
        headline: "Added 2 kits to Club kits, skipped 2 files",
        detail: [
          "cleo.brr.zip: a kit holds parts and track only, and the file also holds notes",
          'bob.brr.zip: listed as "World 1 (2)", because Club kits already has a different kit named "World 1"',
          "dev.brr.zip: the file was moved",
        ].join("; "),
      },
      shelved: [
        ["World 1", 1],
        ["World 1 (2)", 2],
      ],
    });
    expect({ noneAdded, said: latestSaid(outcomes) }).toEqual({
      noneAdded: false,
      said: {
        status: "refused",
        headline: "Add the kit files",
        detail:
          "cleo.brr.zip: a kit holds parts and track only, and the file also holds notes; dev.brr.zip: the file was moved",
      },
    });
  });

  it("keeps a personal kit when the same selection is saved, or its file is added, to the club shelf as well, lists it once on each shelf however often that's done, and leaves each copy placeable after the other is removed", async () => {
    const { session, edited } = await sessionOnIndexedDb();
    const listed = () =>
      session
        .view()
        .kits.map(({ name, library }) => `${library} ${name}`)
        .toSorted();
    const kitOn = (library: string) => {
      const kit = session.view().kits.find((entry) => entry.library === library);
      if (!kit) throw new Error(`no kit is listed on the ${library} shelf`);
      return kit.id;
    };
    edited.place(0);

    const personal = await session.saveKit("Yard", "personal");
    const club = await session.saveKit("Yard", "club");
    if (!personal || !club) throw new Error("the kit wasn't saved");
    const saved = listed();
    await session.saveKit("Yard", "club");
    await session.saveKit("Yard", "personal");
    const savedAgain = listed();
    const downloads = [
      await session.exportKit(kitOn("club")),
      await session.exportKit(kitOn("personal")),
    ];
    await session.removeKit(kitOn("club"));
    const withoutClub = { listed: listed(), places: await session.placeKit(kitOn("personal")) };
    await session.addKitFiles(oneKitFile(personal.bytes));
    await session.addKitFiles(oneKitFile(personal.bytes));
    const added = listed();
    await session.removeKit(kitOn("personal"));
    const withoutPersonal = { listed: listed(), places: await session.placeKit(kitOn("club")) };

    expect({ sameFile: club.bytes, saved, savedAgain, added }).toEqual({
      sameFile: personal.bytes,
      saved: ["club Yard", "personal Yard"],
      savedAgain: ["club Yard", "personal Yard"],
      added: ["club Yard", "personal Yard"],
    });
    expect(downloads.map((file) => file?.bytes)).toEqual([personal.bytes, personal.bytes]);
    expect({ withoutClub, withoutPersonal }).toEqual({
      withoutClub: { listed: ["personal Yard"], places: true },
      withoutPersonal: { listed: ["club Yard"], places: true },
    });
  });

  it("keeps a builder's kit with notes in the club library and opens it as a world instead of placing it", async () => {
    const { session, repository, edited } = await sessionOnIndexedDb();
    const bytes = showArchive(repository, [PLATE]);
    expect(await session.addKitFiles(oneKitFile(bytes))).toBe(true);
    const kit = session.view().kits.find((entry) => entry.name === "Show");
    if (!kit) throw new Error("the builder's kit wasn't added");
    expect(kit.library).toBe("club");

    expect(await session.placeKit(kit.id)).toBe(false);
    expect(session.view().fileError).toContain("choose Open to edit it as a world");
    expect(edited.heldKits).toEqual([]);

    expect(await session.openKit(kit.id)).toBe(true);
    const stored = await repository.read(session.view().world?.id ?? "");
    if (!stored.ok) throw new Error("the builder's kit didn't open");
    expect(stored.value.notes).toEqual(LABELS);
    expect(stored.value.manifest.contributors).toEqual(SHOW.contributors);
  });

  it("leaves the show's builders and their parts collections out of a saved kit's file, and keeps the same selection one kit after a builder joins the show", async () => {
    const { session, repository, edited, container } = await sessionOnIndexedDb();
    const roster = container.get(CONTRIBUTOR_ROSTER);
    const maria = roster.add("Maria");
    if (!maria.ok) throw new Error("Maria wasn't added");
    const collection = { name: "marias-parts.csv", csv: "Part,Color,Quantity\n3001,4,12\n" };
    expect(roster.setInventory(maria.value, collection)).toEqual([]);
    edited.place(0);

    const kits = () => session.view().kits.map(({ id, name, library }) => ({ id, name, library }));
    const saved = await session.saveKit("Signal box", "club");
    if (!saved) throw new Error("the kit wasn't saved");
    const file = await repository.readArchive(saved.bytes);
    const listed = kits();
    expect(roster.add("Bob").ok).toBe(true);
    expect(await session.saveKit("Signal box", "club")).not.toBeNull();

    expect({
      builders: file.ok && file.value.manifest.contributors,
      listed,
      listedAgain: kits(),
    }).toEqual({
      builders: undefined,
      listed: [{ id: expect.any(String), name: "Signal box", library: "club" }],
      listedAgain: listed,
    });
  });

  it("clears a saved kit's note about the trains it left behind once the builder starts the next file action", async () => {
    const { session, repository, edited } = await sessionOnIndexedDb({ edited: new YardWorld() });
    edited.place(0);
    const shards = worldShards([PLATE], []);
    const plainKit = repository.packArchive({
      manifest: worldManifest(SHOW, shards.map(shardEntry)),
      shards,
      notes: [],
      credits: "credits",
      imports: [],
    });
    await session.saveKit("Yard", "personal");
    const [kit] = session.view().kits;
    if (!kit) throw new Error("the kit wasn't saved");
    const notes: Array<readonly [string, string | null, string | null]> = [];
    const afterSavingTheYard = async (action: string, next: () => Promise<unknown>) => {
      await session.saveKit("Yard", "personal");
      const noted = session.view().fileNote;
      await next();
      notes.push([action, noted, session.view().fileNote]);
    };

    await afterSavingTheYard("placing a kit", () => session.placeKit(kit.id));
    await afterSavingTheYard("downloading a kit", () => session.exportKit(kit.id));
    await afterSavingTheYard("adding a kit file", () => session.addKitFiles(oneKitFile(plainKit)));
    await afterSavingTheYard("importing a model", () =>
      session.addModelFile(MY_SIGNAL_HUT, "announce"),
    );

    expect(notes).toEqual([
      ["placing a kit", LEFT_BEHIND, null],
      ["downloading a kit", LEFT_BEHIND, null],
      ["adding a kit file", LEFT_BEHIND, null],
      ["importing a model", LEFT_BEHIND, null],
    ]);
  });

  it("keeps a saved kit's note about the trains it left behind while a model import started before the save stores its file", async () => {
    const { session, repository, edited } = await sessionOnIndexedDb({ edited: new YardWorld() });
    edited.place(0);

    const importing = session.addModelFile(MY_SIGNAL_HUT, "announce");
    const saving = session.saveKit("Yard", "personal");
    await Promise.all([importing, saving]);
    await vi.waitFor(async () =>
      expect(
        (await repository.importNames([{ sha256: "", name: MY_SIGNAL_HUT.name }])).taken.get(
          MY_SIGNAL_HUT.name,
        ),
      ).toHaveLength(1),
    );

    expect(session.view().fileNote).toBe(LEFT_BEHIND);
  });

  it("places a member's world added as a club kit when that world also keeps a model it never placed: the placed model's file is stored with no warning, and the unplaced one stays out of the library", async () => {
    const edited = new PlanOpeningWorld(() => 0);
    const { session, repository } = await sessionOnIndexedDb({ edited });
    const [station, wall] = await Promise.all([
      customModel("my-station.ldr", 3),
      customModel("my-wall.ldr", 4),
    ]);
    const shards = worldShards(
      [{ ref: importRef(station.sha256), color: 0, x: 0, z: 0, yPlates: 0, rot: 0 }],
      [],
    );
    const membersWorld = repository.packArchive({
      manifest: worldManifest(
        { ...SHOW, name: "Ada's world", models: [station.sha256, wall.sha256].toSorted() },
        shards.map(shardEntry),
      ),
      shards,
      notes: [],
      credits: "credits",
      imports: [station, wall],
    });

    const added = await session.addKitFiles(oneKitFile(membersWorld));
    const [kit] = session.view().kits;
    const placed = kit ? await session.placeKit(kit.id) : false;

    expect({
      added,
      placed,
      error: session.view().fileError,
      held: edited.heldKits.map(({ name }) => name),
      stationStored: (await repository.importedFile(station.sha256))?.name,
      wallStored: (await repository.importedFile(wall.sha256))?.name,
    }).toEqual({
      added: true,
      placed: true,
      error: null,
      held: ["Ada's world"],
      stationStored: "my-station.ldr",
      wallStored: undefined,
    });
  });

  it("refuses a kit file that lacks the file of a model it places, even while the open world holds that model", async () => {
    const { session, repository } = await sessionOnIndexedDb({ edited: new OfferYard() });
    const { shed } = await shedArchive(repository);
    const shards = worldShards([{ ...PLATE, ref: importRef(shed.sha256) }], []);
    const lacking = repository.packArchive({
      manifest: worldManifest(SHOW, shards.map(shardEntry)),
      shards,
      notes: [],
      credits: "credits",
      imports: [],
    });
    await session.addModelFile({ name: shed.name, bytes: shed.bytes }, "quiet");

    const added = await session.addKitFiles(oneKitFile(lacking));

    expect({ added, kits: session.view().kits, error: session.view().fileError }).toEqual({
      added: false,
      kits: [],
      error: `adding the kit failed: it places an imported file (sha256 ${shed.sha256}) that isn't stored here`,
    });
  });

  it("names the pieces a member's layout had already left out when their world is added as a club kit, alone, with another member's or beside a different kit of the same name, and again when the kit is picked up", async () => {
    const edited = new ModelYard();
    const { session, repository, container } = await sessionOnIndexedDb({ edited });
    const outcomes = container.get(OUTCOMES);
    const shed = await customModel("my-shed.ldr", 4);
    const shards = worldShards([{ ...PLATE, ref: importRef(shed.sha256) }], []);
    const leftOut = ["lamp.ldr", "sign.ldr"].map((name) => ({
      layout: "my-yard.mpd",
      name,
      reason: "it has only comments, no parts",
      x: 0,
      z: 0,
    }));
    const worldNamed = (name: string, header: Partial<WorldHeader> = {}): ChosenFile => ({
      name: `${name}.brr.zip`,
      read: async () =>
        repository.packArchive({
          manifest: worldManifest({ ...SHOW, name, ...header }, shards.map(shardEntry)),
          shards,
          notes: [],
          credits: "credits",
          imports: [shed],
        }),
    });
    const adas = worldNamed("Ada's yard", { leftOut });
    const pieces = "2 pieces already left out of my-yard.mpd (lamp.ldr, sign.ldr)";

    await session.addKitFiles([adas]);
    const addedAlone = latestSaid(outcomes);
    await session.placeKit(session.view().kits[0]?.id ?? "");
    const pickedUp = { said: latestSaid(outcomes), note: session.view().fileNote };
    await session.addKitFiles([adas, worldNamed("Bob's yard")]);
    const addedTogether = latestSaid(outcomes);
    await session.addKitFiles([worldNamed("Ada's yard", { leftOut: leftOut.slice(1) })]);
    const addedBesideNamesake = latestSaid(outcomes);

    expect({ addedAlone, pickedUp, addedTogether, addedBesideNamesake }).toEqual({
      addedAlone: {
        status: "applied",
        headline: `Added kit "Ada's yard" to Club kits`,
        detail: `it comes without ${pieces}`,
      },
      pickedUp: {
        said: {
          status: "applied",
          headline: `Holding kit "Ada's yard"`,
          detail: `Ada's yard is held without ${pieces}.`,
        },
        note: `Ada's yard is held without ${pieces}.`,
      },
      addedTogether: {
        status: "applied",
        headline: "Added 2 kits to Club kits",
        detail: `Ada's yard.brr.zip: it comes without ${pieces}`,
      },
      addedBesideNamesake: {
        status: "applied",
        headline: `Added kit "Ada's yard (2)" to Club kits`,
        detail: `it comes without 1 piece already left out of my-yard.mpd (sign.ldr); Club kits already has a different kit named "Ada's yard"`,
      },
    });
  });

  it("refuses to place a kit whose stored copy was damaged, saying the file is damaged and to copy it again, and holds nothing", async () => {
    const { session, repository, edited, container } = await sessionOnIndexedDb();
    edited.place(0);
    edited.place(1);
    const saved = await session.saveKit("Yard", "personal");
    const [kit] = session.view().kits;
    if (!saved || !kit) throw new Error("the kit wasn't saved");
    await repository.putKit(kit, flippedFirstEntryByte(saved.bytes));

    const placed = await session.placeKit(kit.id);

    expect({
      placed,
      held: edited.heldKits.length,
      fileError: session.view().fileError,
      said: saidWithReasons(container.get(OUTCOMES)),
    }).toEqual({
      placed: false,
      held: 0,
      fileError: `Place the kit: ${DAMAGED}`,
      said: {
        status: "refused",
        headline: "Place the kit",
        detail: DAMAGED,
        reasons: ["lug:file-damaged"],
      },
    });
  });
});

async function storedColumns(origin: IDBFactory, id: string): Promise<number[]> {
  const reader = await sessionOnIndexedDb({ origin });
  const stored = await reader.repository.read(id);
  if (!stored.ok) throw new Error("the world isn't stored");
  return stored.value.shards
    .flatMap((shard) => shard.placements.map((placement) => placement.x / BASEPLATE_LDU))
    .toSorted((a, b) => a - b);
}

describe("a world this tab opened before another tab edited it", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["with", { locks: new OriginLocks() }],
    ["without", {}],
  ])(
    "is deleted from the list, newest copy and all, once this tab has another world open, %s Web Locks",
    async (_, navigator) => {
      vi.stubGlobal("navigator", navigator);
      vi.stubGlobal("BroadcastChannel", undefined);
      const origin = new IDBFactory();
      const { session, edited, repository } = await sessionOnIndexedDb({ origin });
      session.placementsEdited(edited.place(0));
      await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));
      const id = session.view().world?.id ?? "";
      expect(await session.newWorld("Next")).toBe(true);
      const other = await sessionOnIndexedDb({ origin });
      expect(await other.session.openWorld(id)).toBe(true);
      other.session.placementsEdited(other.edited.place(1));
      await vi.waitFor(() => expect(other.session.view().unsavedEdits).toBe(false));
      expect(await other.session.newWorld("Elsewhere")).toBe(true);

      const deleted = await session.deleteWorld(id);

      expect({
        deleted,
        fileError: session.view().fileError,
        listed: worldNames(session).toSorted(),
        stored: (await repository.list()).map(({ name }) => name).toSorted(),
        tombstoned: await repository.tombstoned(id),
      }).toEqual({
        deleted: true,
        fileError: null,
        listed: ["Elsewhere", "Next"],
        stored: ["Elsewhere", "Next"],
        tombstoned: true,
      });
    },
  );

  it("stays when it was the untouched first world, this tab opens an archive over it and the other tab, without Web Locks, has saved work in it", async () => {
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("BroadcastChannel", undefined);
    const origin = new IDBFactory();
    const opener = await sessionOnIndexedDb({ origin });
    const builder = await sessionOnIndexedDb({ origin });
    const id = builder.session.view().world?.id ?? "";
    const archive = worldOneArchive(opener.repository);
    const create = opener.repository.create.bind(opener.repository);
    vi.spyOn(opener.repository, "create").mockImplementationOnce(async (...args) => {
      builder.session.placementsEdited(builder.edited.place(1));
      await vi.waitFor(() => expect(builder.session.view().unsavedEdits).toBe(false));
      return create(...args);
    });

    expect(await opener.session.importWorld(archive)).toBe(true);

    expect(worldNames(opener.session).toSorted()).toEqual(["World 1", "World 1 (2)"]);
    expect(await storedColumns(origin, id)).toEqual([1]);
  });
});

describe("a stale tab without Web Locks", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    [
      "is checked before the next one opens",
      "checkStored",
      false,
      "new world failed: Another tab saved a newer copy",
    ],
    [
      "waits for the next one's file to be read",
      "readArchive",
      true,
      '"World 1" was edited while "Yard" was opening, and those edits couldn\'t be saved (Another tab saved a newer copy',
    ],
  ] as const)(
    "stays on its world when an edit made while it %s can't be saved over another tab's newer copy",
    async (_, step, heldAlready, told) => {
      vi.stubGlobal("navigator", {});
      vi.stubGlobal("BroadcastChannel", undefined);
      const origin = new IDBFactory();
      const { session, edited, repository } = await sessionOnIndexedDb({ origin });
      const other = await sessionOnIndexedDb({ origin });
      const id = session.view().world?.id ?? "";
      const archive = showArchive(repository, [PLATE], { ...SHOW, name: "Yard" });
      const run = repository[step].bind(repository) as (...args: unknown[]) => unknown;
      vi.spyOn(repository, step as "checkStored").mockImplementationOnce((async (
        ...args: unknown[]
      ) => {
        other.session.placementsEdited(other.edited.place(1));
        await vi.waitFor(() => expect(other.session.view().unsavedEdits).toBe(false));
        session.placementsEdited(edited.place(0));
        await vi.waitFor(() => expect(session.view().savedElsewhere).toBe(heldAlready));
        return run(...args);
      }) as IWorldRepository["checkStored"]);

      const left = await (step === "checkStored"
        ? session.newWorld("Yard")
        : session.importWorld(archive));

      const { world, unsavedEdits, savedElsewhere, fileError } = session.view();
      expect({
        left,
        on: world?.name,
        placed: edited.placements,
        unsavedEdits,
        savedElsewhere,
        worlds: (await repository.list()).map(({ name }) => name),
        stored: await storedColumns(origin, id),
      }).toEqual({
        left: false,
        on: "World 1",
        placed: 1,
        unsavedEdits: true,
        savedElsewhere: true,
        worlds: ["World 1"],
        stored: [1],
      });
      expect(fileError).toContain(told);
    },
  );

  it("keeps the newer work another tab saved, holds this tab's edits unsaved, and opens the newer copy when asked", async () => {
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("BroadcastChannel", undefined);
    const origin = new IDBFactory();
    const stale = await sessionOnIndexedDb({ origin });
    stale.session.placementsEdited(stale.edited.place(0));
    await expectWhenNotified(stale.session, () =>
      expect(stale.session.view().unsavedEdits).toBe(false),
    );
    const id = stale.session.view().world?.id ?? "";
    const newer = await sessionOnIndexedDb({ origin });
    newer.session.placementsEdited(newer.edited.place(1));
    await expectWhenNotified(newer.session, () =>
      expect(newer.session.view().unsavedEdits).toBe(false),
    );

    stale.session.placementsEdited(stale.edited.place(2));
    await expectWhenNotified(stale.session, () =>
      expect(stale.session.view().world?.save).toBe("failed"),
    );
    const afterStaleSave = await storedColumns(origin, id);
    const held = {
      savedElsewhere: stale.session.view().savedElsewhere,
      readOnly: stale.session.view().readOnly,
      unsavedEdits: stale.session.view().unsavedEdits,
      shown: stale.edited.placements,
    };
    const retried = await stale.session.saveWorld();
    await stale.session.keepStoredWorld();
    const deleted = await stale.session.deleteWorld(id);
    const afterOtherTries = await storedColumns(origin, id);
    const opened = await stale.session.discardUnsavedEdits();
    const shownNewer = stale.edited.placements;
    stale.session.placementsEdited(stale.edited.place(3));
    await expectWhenNotified(stale.session, () =>
      expect(stale.session.view().unsavedEdits).toBe(false),
    );

    expect({
      afterStaleSave,
      held,
      retried,
      deleted,
      afterOtherTries,
      opened,
      shownNewer,
      readOnlyAfter: stale.session.view().readOnly,
      afterReopened: await storedColumns(origin, id),
    }).toEqual({
      afterStaleSave: [0, 1],
      held: { savedElsewhere: true, readOnly: true, unsavedEdits: true, shown: 2 },
      retried: false,
      deleted: false,
      afterOtherTries: [0, 1],
      opened: true,
      shownNewer: 2,
      readOnlyAfter: false,
      afterReopened: [0, 1, 3],
    });
  });

  it("says Save failed when it finds a newer save, keeps a refused print-sheet edit unsaved, and still guards the world after a delete that failed", async () => {
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("BroadcastChannel", undefined);
    const origin = new IDBFactory();
    let failRemoval = true;
    const stale = await sessionOnIndexedDb({
      origin,
      storage: (stored) =>
        new Proxy(stored, {
          get: (target, key, receiver) => {
            if (key === "remove" && failRemoval) {
              return () => Promise.reject(new Error("the database couldn't be deleted"));
            }
            const value: unknown = Reflect.get(target, key, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
    });
    stale.session.placementsEdited(stale.edited.place(0));
    await expectWhenNotified(stale.session, () =>
      expect(stale.session.view().unsavedEdits).toBe(false),
    );
    const id = stale.session.view().world?.id ?? "";
    const newer = await sessionOnIndexedDb({ origin });
    const deleteFailed = !(await stale.session.deleteWorld(id));
    failRemoval = false;
    newer.session.placementsEdited(newer.edited.place(1));
    await expectWhenNotified(newer.session, () =>
      expect(newer.session.view().unsavedEdits).toBe(false),
    );

    stale.session.placementsEdited(stale.edited.place(2));
    const saved = await stale.session.saveWorld();
    const sheets = stale.container.get(SHEET_SETS);
    const afterSave = {
      saved,
      savedElsewhere: stale.session.view().savedElsewhere,
      unsavedEdits: stale.session.view().unsavedEdits,
    };
    const opened = await stale.session.discardUnsavedEdits();
    newer.session.placementsEdited(newer.edited.place(3));
    await expectWhenNotified(newer.session, () =>
      expect(newer.session.view().unsavedEdits).toBe(false),
    );
    await vi.waitFor(() => expect(sheets.loading()).toBe(false));
    sheets.add("plan-0");
    await expectWhenNotified(stale.session, () =>
      expect(stale.session.view().savedElsewhere).toBe(true),
    );

    expect({
      deleteFailed,
      afterSave,
      opened,
      sheetEditUnsaved: stale.session.view().unsavedEdits,
      stored: await storedColumns(origin, id),
    }).toEqual({
      deleteFailed: true,
      afterSave: { saved: false, savedElsewhere: true, unsavedEdits: true },
      opened: true,
      sheetEditUnsaved: true,
      stored: [0, 1, 3],
    });
  });

  it("follows a newer save from another tab when this tab comes back with nothing unsaved", async () => {
    vi.stubGlobal("navigator", {});
    const origin = new IDBFactory();
    const idle = await sessionOnIndexedDb({ origin });
    idle.session.placementsEdited(idle.edited.place(0));
    await expectWhenNotified(idle.session, () =>
      expect(idle.session.view().unsavedEdits).toBe(false),
    );
    const newer = await sessionOnIndexedDb({ origin });
    newer.session.placementsEdited(newer.edited.place(1));
    await expectWhenNotified(newer.session, () =>
      expect(newer.session.view().unsavedEdits).toBe(false),
    );

    await idle.session.keepStoredWorld();
    await vi.waitFor(() => expect(idle.edited.placements).toBe(2));
    idle.session.placementsEdited(idle.edited.place(2));
    await expectWhenNotified(idle.session, () =>
      expect(idle.session.view().unsavedEdits).toBe(false),
    );
    const id = idle.session.view().world?.id ?? "";

    expect({
      savedElsewhere: idle.session.view().savedElsewhere,
      readOnly: idle.session.view().readOnly,
      stored: await storedColumns(origin, id),
    }).toEqual({ savedElsewhere: false, readOnly: false, stored: [0, 1, 2] });
  });
});

function refusedReasons(container: Container) {
  return (
    container
      .get(OUTCOMES)
      .latest()
      ?.outcome.reasons.map(({ code }) => code) ?? []
  );
}

describe("two tabs taking turns editing one world", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("closes every broadcast channel the editing and the following tab opened once both sessions are disposed", async () => {
    const opened = new Set<BroadcastChannel>();
    class CountingChannel extends BroadcastChannel {
      constructor(name: string) {
        super(name);
        opened.add(this);
      }

      override close(): void {
        opened.delete(this);
        super.close();
      }
    }
    vi.stubGlobal("BroadcastChannel", CountingChannel);
    vi.stubGlobal("navigator", { locks: new OriginLocks() });
    const origin = new IDBFactory();
    const first = await sessionOnIndexedDb({ origin });
    first.session.placementsEdited(first.edited.place(0));
    await expectWhenNotified(first.session, () =>
      expect(first.session.view().unsavedEdits).toBe(false),
    );
    const second = await sessionOnIndexedDb({ origin });
    const taken = await second.session.takeEditing();
    const openBeforeDispose = opened.size;

    first.session.dispose();
    second.session.dispose();

    expect({
      taken,
      readOnly: [first.session.view().readOnly, second.session.view().readOnly],
      openBeforeDispose: openBeforeDispose > 0,
      stillOpen: [...opened].map((channel) => channel.name),
    }).toEqual({
      taken: true,
      readOnly: [true, false],
      openBeforeDispose: true,
      stillOpen: [],
    });
  }, 30_000);

  it("moves editing to the following tab with the editing tab's last edit saved, and hands it back when that tab asks", async () => {
    vi.stubGlobal("navigator", { locks: new OriginLocks() });
    const origin = new IDBFactory();
    const first = await sessionOnIndexedDb({ origin });
    first.session.placementsEdited(first.edited.place(0));
    await expectWhenNotified(first.session, () =>
      expect(first.session.view().unsavedEdits).toBe(false),
    );
    const second = await sessionOnIndexedDb({ origin });
    const following = second.container.get(INPUT_CONTROLLER).followingOtherTab();
    first.session.placementsEdited(first.edited.place(1));

    const taken = await second.session.takeEditing();
    const afterTake = {
      first: first.session.view().readOnly,
      second: second.session.view().readOnly,
      shown: second.edited.placements,
    };
    second.session.placementsEdited(second.edited.place(2));
    const back = await first.session.takeEditing();

    expect({
      following,
      taken,
      afterTake,
      back,
      first: first.session.view().readOnly,
      second: second.session.view().readOnly,
      shown: first.edited.placements,
    }).toEqual({
      following: true,
      taken: true,
      afterTake: { first: true, second: false, shown: 2 },
      back: true,
      first: false,
      second: true,
      shown: 3,
    });
  }, 30_000);

  it("keeps editing in the tab that took it over when that tab's own request arrives late", async () => {
    vi.stubGlobal("navigator", { locks: new OriginLocks() });
    const origin = new IDBFactory();
    const first = await sessionOnIndexedDb({ origin });
    first.session.placementsEdited(first.edited.place(0));
    await expectWhenNotified(first.session, () =>
      expect(first.session.view().unsavedEdits).toBe(false),
    );
    const second = await sessionOnIndexedDb({ origin });
    const id = second.session.view().world?.id ?? "";
    const notices = first.container.get(WORLD_SAVES);
    const asked: string[] = [];
    const stop = notices.hear(id, (notice, tab) => {
      if (notice === "edit-wanted") asked.push(tab);
    });
    const taken = await second.session.takeEditing();
    const [tab = ""] = asked;
    const before = asked.length;

    notices.tell(id, "edit-wanted", tab);
    await vi.waitFor(() => expect(asked.length).toBeGreaterThan(before));
    const saved = await second.session.saveWorld();
    stop();

    expect({
      taken,
      saved,
      first: first.session.view().readOnly,
      second: second.session.view().readOnly,
    }).toEqual({ taken: true, saved: true, first: true, second: false });
  }, 30_000);

  it("leaves editing where it is, and says so, when the editing tab can't save its edits", async () => {
    vi.stubGlobal("navigator", { locks: new OriginLocks() });
    const origin = new IDBFactory();
    const first = await sessionOnIndexedDb({ origin });
    first.session.placementsEdited(first.edited.place(0));
    await expectWhenNotified(first.session, () =>
      expect(first.session.view().unsavedEdits).toBe(false),
    );
    const second = await sessionOnIndexedDb({ origin });
    vi.spyOn(first.repository, "save").mockRejectedValue(new Error("the disk failed"));
    first.session.placementsEdited(first.edited.place(1));
    await expectWhenNotified(first.session, () =>
      expect(first.session.view().world?.save).toBe("failed"),
    );

    const taken = await second.session.takeEditing();

    expect({
      taken,
      first: first.session.view().readOnly,
      unsaved: first.session.view().unsavedEdits,
      second: second.session.view().readOnly,
      said: refusedReasons(second.container),
    }).toEqual({
      taken: false,
      first: false,
      unsaved: true,
      second: true,
      said: [REASON.otherTabKeptEditing],
    });
  }, 30_000);

  it("lists the versions the editing tab saved, to compare with, and drops the ones it deleted when the builder opens Versions in the following tab", async () => {
    vi.stubGlobal("navigator", { locks: new OriginLocks() });
    const origin = new IDBFactory();
    const first = await sessionOnIndexedDb({ origin });
    first.session.placementsEdited(first.edited.place(0));
    await vi.waitFor(() => expect(first.session.view().unsavedEdits).toBe(false));
    const second = await sessionOnIndexedDb({ origin });
    const versionNames = () => second.session.versions.map(({ name }) => name);
    const compareWith = vi.spyOn(second.edited, "compareWith");

    const saved = await first.session.saveVersion("Before the show");
    await second.session.keepStoredWorld();
    const afterSave = versionNames();
    const compared = await second.session.compareWithVersion(1);
    const deleted = await first.session.removeVersion(first.session.view().world?.id ?? "", 1);
    await second.session.keepStoredWorld();

    expect({
      saved,
      afterSave,
      compared,
      deleted,
      afterDelete: versionNames(),
      lastComparedWith: compareWith.mock.lastCall,
      readOnly: second.session.view().readOnly,
    }).toEqual({
      saved: true,
      afterSave: ["Before the show"],
      compared: true,
      deleted: true,
      afterDelete: [],
      lastComparedWith: [null],
      readOnly: true,
    });
  }, 30_000);

  it("isn't asked for by a tab that another tab's newer save left stale in a browser without Web Locks, so the newer tab keeps editing", async () => {
    vi.stubGlobal("navigator", {});
    const origin = new IDBFactory();
    const stale = await sessionOnIndexedDb({ origin });
    stale.session.placementsEdited(stale.edited.place(0));
    await expectWhenNotified(stale.session, () =>
      expect(stale.session.view().unsavedEdits).toBe(false),
    );
    const newer = await sessionOnIndexedDb({ origin });
    stale.session.placementsEdited(stale.edited.place(1));
    await expectWhenNotified(stale.session, () =>
      expect(stale.session.view().unsavedEdits).toBe(false),
    );
    newer.session.placementsEdited(newer.edited.place(2));
    await expectWhenNotified(newer.session, () =>
      expect(newer.session.view().world?.save).toBe("failed"),
    );
    newer.container.get(EDITOR);
    const following = newer.container.get(INPUT_CONTROLLER).followingOtherTab();

    const taken = await newer.session.takeEditing();
    stale.session.placementsEdited(stale.edited.place(3));
    await expectWhenNotified(stale.session, () =>
      expect(stale.session.view().unsavedEdits).toBe(false),
    );
    const id = stale.session.view().world?.id ?? "";
    const stored = await stale.repository.read(id);

    expect({
      savedElsewhere: newer.session.view().savedElsewhere,
      following,
      taken,
      said: refusedReasons(newer.container),
      newer: newer.session.view().readOnly,
      stale: stale.session.view().readOnly,
      stored: stored.ok
        ? stored.value.shards.flatMap((shard) => shard.placements.map((p) => p.x / BASEPLATE_LDU))
        : null,
    }).toEqual({
      savedElsewhere: true,
      following: false,
      taken: false,
      said: [REASON.savedElsewhere],
      newer: true,
      stale: false,
      stored: [0, 1, 3],
    });
  }, 30_000);

  it("keeps a world whose stations file is newer read-only in the following tab, which doesn't ask the other tab for editing and stays read-only once that tab lets the world go", async () => {
    vi.stubGlobal("navigator", { locks: new OriginLocks() });
    const origin = new IDBFactory();
    const first = await sessionOnIndexedDb({ origin });
    first.session.placementsEdited(first.edited.place(0));
    await expectWhenNotified(first.session, () =>
      expect(first.session.view().unsavedEdits).toBe(false),
    );
    const archive = await first.repository.readArchive((await first.session.exportWorld()).bytes);
    if (!archive.ok) throw new Error("the world didn't export");
    const keptStations = JSON.stringify(
      { format: "brr.stations", schemaVersion: 2, stations: [] },
      null,
      2,
    );
    const imported = await first.session.importWorld(
      first.repository.packArchive({
        ...archive.value,
        stations: { keptStations, schemaVersion: 2 },
      }),
    );
    const newerWorld = first.session.view().world?.id;
    const second = await sessionOnIndexedDb({ origin });

    const taken = await second.session.takeEditing();
    const askedTheOtherTab = refusedReasons(second.container).includes(REASON.otherTabKeptEditing);
    let editable = false;
    second.session.subscribe(() => {
      if (!second.session.view().readOnly) editable = true;
    });
    await first.session.newWorld("Other");
    await vi.waitFor(() =>
      expect(refusedReasons(second.container)).toContain(REASON.otherTabLetGo),
    );

    expect({
      imported,
      opened: second.session.view().world?.id === newerWorld,
      taken,
      askedTheOtherTab,
      editable,
      readOnly: second.session.view().readOnly,
      newerStations: second.session.view().world?.newerStations,
    }).toEqual({
      imported: true,
      opened: true,
      taken: false,
      askedTheOtherTab: false,
      editable: false,
      readOnly: true,
      newerStations: true,
    });
  }, 30_000);

  it.each([
    { shed: "this app can't place any more", places: true, stored: true },
    { shed: "whose file isn't stored here", places: true, stored: false },
    { shed: "whose file can't be read", places: true, stored: true, read: false },
    { shed: "it only keeps, whose file can't be read", places: false, stored: true, read: false },
  ])(
    "follows each save of a world with a user's shed $shed, moves editing to the following tab and back, and keeps the shed in the world",
    async ({ places, stored, read = true }) => {
      vi.stubGlobal("navigator", { locks: new OriginLocks() });
      const origin = new IDBFactory();
      const shed = await customModel("my-shed.ldr", 4);
      const storage = (repository: IWorldRepository) => {
        if (!read) {
          const failure = new Error("Failed to read large IndexedDB value");
          vi.spyOn(repository, "importedFile").mockRejectedValue(failure);
        }
        return repository;
      };
      const tab = () => {
        const edited = new ModelYard();
        edited.outcome = { kind: "refused", reason: "it can't be read" };
        return sessionOnIndexedDb({ origin, storage, edited });
      };
      const first = await tab();
      if (stored) await first.repository.putImportedFiles([{ ...shed, number: 1 }]);
      const { layers: _layers, contributors: _contributors, event: _event, ...header } = SHOW;
      const { id } = await first.repository.create(
        { ...header, ...DEFAULT_WORLD_DOCUMENT, models: [shed.sha256] },
        worldShards(places ? [{ ...PLATE, ref: importRef(shed.sha256) }] : [], []),
        [],
      );
      expect(await first.session.openWorld(id)).toBe(true);
      const second = await tab();
      const outcomes = second.container.get(OUTCOMES);
      const opened = second.session.view().world;
      const reportedOpening = outcomes.latest()?.serial;
      const editAndSave = async ({ session, edited }: typeof first, column: number) => {
        session.placementsEdited(edited.place(column));
        await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));
        const world = await first.repository.read(id);
        if (!world.ok) throw new Error("the world isn't stored");
        return world.value.manifest;
      };

      const saved = await editAndSave(first, 100);
      await vi.waitFor(() =>
        expect(second.session.view().world?.placements).toBe(saved.placements),
      );
      const reportedFollowing = outcomes.latest()?.serial;
      const taken = await second.session.takeEditing();
      const afterTake = [first.session.view().readOnly, second.session.view().readOnly];
      const savedBySecond = await editAndSave(second, 200);
      const back = await first.session.takeEditing();

      expect(opened?.id).toBe(id);
      expect(saved.placements).not.toBe(opened?.placements);
      expect({
        reportedAgain: reportedFollowing !== reportedOpening,
        taken,
        afterTake,
        models: savedBySecond.models,
        back,
        readOnly: [first.session.view().readOnly, second.session.view().readOnly],
        shown: first.session.view().world?.placements,
      }).toEqual({
        reportedAgain: false,
        taken: true,
        afterTake: [true, false],
        models: [shed.sha256],
        back: true,
        readOnly: [false, true],
        shown: savedBySecond.placements,
      });
      first.session.dispose();
      second.session.dispose();
    },
    30_000,
  );

  it.each<[string, (tab: { edited: ModelYard; repository: IWorldRepository }) => void, string]>([
    [
      "import breaks off",
      ({ edited }) => {
        edited.reached = () => Promise.reject(new Error("the part library can't be reached"));
      },
      `Some models "Show" keeps but doesn't place couldn't be added to Your models: my-shed.ldr: the part library can't be reached.`,
    ],
    [
      "file can't be read",
      ({ repository }) => {
        vi.spyOn(repository, "importedFile").mockRejectedValue(new Error("the disk failed"));
      },
      `"Show" keeps 1 model it doesn't place that Your models opened without: the file of imported model`,
    ],
  ])(
    "still says which model it couldn't list after following a save of a world that keeps a user's shed without placing it, when the shed's %s in the following tab",
    async (_cause, fail, warning) => {
      vi.stubGlobal("navigator", { locks: new OriginLocks() });
      const origin = new IDBFactory();
      const shed = await customModel("my-shed.ldr", 4);
      const first = await sessionOnIndexedDb({ origin, edited: new ModelYard() });
      await first.repository.putImportedFiles([{ ...shed, number: 1 }]);
      const { layers: _layers, contributors: _contributors, event: _event, ...header } = SHOW;
      const { id } = await first.repository.create(
        { ...header, ...DEFAULT_WORLD_DOCUMENT, models: [shed.sha256] },
        [],
        [],
      );
      expect(await first.session.openWorld(id)).toBe(true);
      const edited = new ModelYard();
      const storage = (repository: IWorldRepository) => {
        fail({ edited, repository });
        return repository;
      };
      const second = await sessionOnIndexedDb({ origin, edited, storage });
      const warnings = () => second.session.view().storageWarnings;
      await vi.waitFor(() => expect(warnings()).toHaveLength(1));
      const opened = warnings();

      first.session.placementsEdited(first.edited.place(100));
      await vi.waitFor(() => expect(second.session.view().world?.placements).toBe(1));

      expect({ opened, followed: warnings() }).toEqual({
        opened: [expect.stringContaining(warning)],
        followed: opened,
      });
    },
    30_000,
  );

  it("gives editing to the following tab when the tab that had it lets the world go", async () => {
    vi.stubGlobal("navigator", { locks: new OriginLocks() });
    const origin = new IDBFactory();
    const first = await sessionOnIndexedDb({ origin });
    first.session.placementsEdited(first.edited.place(0));
    await expectWhenNotified(first.session, () =>
      expect(first.session.view().unsavedEdits).toBe(false),
    );
    const second = await sessionOnIndexedDb({ origin });
    expect(await second.session.takeEditing()).toBe(true);

    await second.session.newWorld("Other");
    await expectWhenNotified(first.session, () =>
      expect(first.session.view().readOnly).toBe(false),
    );
    first.session.placementsEdited(first.edited.place(1));
    await expectWhenNotified(first.session, () =>
      expect(first.session.view().unsavedEdits).toBe(false),
    );
    const id = first.session.view().world?.id ?? "";
    const stored = await first.repository.read(id);

    expect({
      save: first.session.view().world?.save,
      stored: stored.ok
        ? stored.value.shards.flatMap((shard) => shard.placements.map((p) => p.x / BASEPLATE_LDU))
        : null,
    }).toEqual({ save: "saved", stored: [0, 1] });
  }, 30_000);
});

describe("floor-plan underlay", () => {
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const HALL = { name: "hall.png", bytes: new Uint8Array([...PNG, 1, 2, 3]) };
  const ANNEX = { name: "annex.jpg", bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 4]) };
  const HALL_SHA256 = createHash("sha256").update(HALL.bytes).digest("hex");
  const SCALED = {
    from: [100, 50],
    to: [600, 50],
    distanceMm: 4000,
    x: 640,
    z: 0,
  } satisfies UnderlayPatch;
  const RECORD = { ...SCALED, image: HALL_SHA256, opacity: 50, locked: false };
  const LOCKED = "is locked: unlock it to move, rescale, replace or remove it";

  function hallArchive(repository: IWorldRepository, imports: ReadonlyArray<ImportedFile>) {
    const header: WorldHeader = {
      name: "Hall",
      bundleVersion: "test",
      view: { targetX: 0, targetY: 0, targetZ: 0, distance: 2600, yaw: 0, pitch: 0.75 },
      disclaimer: "disclaimer",
      ...DEFAULT_WORLD_DOCUMENT,
      underlay: RECORD,
    };
    return repository.packArchive({
      manifest: worldManifest(header, []),
      shards: [],
      notes: [],
      credits: "credits",
      imports,
    });
  }

  it("keeps the image and its scale with the world through saves, reopening and an export reopened elsewhere", async () => {
    const { session, repository, underlay, backend } = await sessionOnIndexedDb();
    const id = session.view().world?.id ?? "";
    expect(await underlay.edit(SCALED, HALL)).toEqual([]);
    await session.saveWorld();
    const stored = await repository.read(id);
    const drawn = backend.ground?.underlay;
    expect({
      manifest: stored.ok && stored.value.manifest.underlay,
      file: (await repository.importedFile(HALL_SHA256))?.bytes,
      drawn: drawn && { ...drawn, image: drawn.image.type, undrawn: typeof drawn.undrawn },
    }).toEqual({
      manifest: RECORD,
      file: HALL.bytes,
      drawn: {
        image: "image/png",
        cornerX: -1360,
        cornerZ: -1000,
        lduPerPixel: 20,
        opacity: 0.5,
        undrawn: "function",
      },
    });

    expect(await session.newWorld("Other")).toBe(true);
    expect({ view: underlay.view(), drawn: "underlay" in (backend.ground ?? {}) }).toEqual({
      view: null,
      drawn: false,
    });
    expect(await session.openWorld(id)).toBe(true);
    expect({ name: underlay.view()?.name, record: underlay.view()?.record }).toEqual({
      name: HALL.name,
      record: RECORD,
    });

    const exported = await session.exportWorld();
    const elsewhere = await sessionOnIndexedDb();
    expect(await elsewhere.session.importWorld(exported.bytes)).toBe(true);
    expect(elsewhere.underlay.view()?.record).toEqual(RECORD);
    expect(elsewhere.backend.ground?.underlay?.image.type).toBe("image/png");
  });

  it("applies edits issued back to back in turn; locked, it refuses moving, rescaling, replacing and removing but takes opacity and unlocking", async () => {
    const { underlay } = await sessionOnIndexedDb();
    const backToBack = await Promise.all([
      underlay.edit(SCALED, HALL),
      underlay.edit({ opacity: 70 }),
      underlay.edit({ locked: true }),
    ]);
    expect({ backToBack, record: underlay.view()?.record }).toMatchObject({
      backToBack: [[], [], []],
      record: { opacity: 70, locked: true },
    });
    const refusals = [
      await underlay.edit({ x: 1280 }),
      await underlay.edit({ distanceMm: 8000 }),
      await underlay.edit({}, ANNEX),
      await underlay.remove(),
    ];
    expect(refusals).toEqual(refusals.map(() => [{ path: "underlay", message: LOCKED }]));
    expect(await underlay.edit({ opacity: 80 })).toEqual([]);
    expect(await underlay.edit({ locked: false })).toEqual([]);
    expect(await underlay.edit({ x: 1280 }, ANNEX)).toEqual([]);
    expect({ name: underlay.view()?.name, record: underlay.view()?.record }).toMatchObject({
      name: ANNEX.name,
      record: { x: 1280, opacity: 80, locked: false, distanceMm: 4000 },
    });
  });

  it("keeps the old first point where it lies in the world when the plan is rescaled from other points", async () => {
    const { underlay, backend } = await sessionOnIndexedDb();
    const worldAt = ([px, py]: readonly [number, number]) => {
      const drawn = backend.ground?.underlay;
      if (!drawn) throw new Error("no underlay is drawn");
      return [drawn.cornerX + px * drawn.lduPerPixel, drawn.cornerZ + py * drawn.lduPerPixel];
    };
    expect(await underlay.edit(SCALED, HALL)).toEqual([]);
    expect(worldAt(SCALED.from)).toEqual([640, 0]);

    expect(await underlay.edit({ from: [300, 200], to: [300, 700], distanceMm: 4000 })).toEqual([]);
    expect({ corner: worldAt([0, 0]), wall: worldAt(SCALED.from) }).toEqual({
      corner: [-1360, -1000],
      wall: [640, 0],
    });
    expect(await underlay.edit({ from: [500, 50], to: [600, 50], distanceMm: 1600 })).toEqual([]);
    expect(worldAt([300, 200])).toEqual([4640, 3000]);
  });

  it("places a kit file that also carries a floor-plan underlay, leaving the open world's underlay alone", async () => {
    const { session, repository, underlay } = await sessionOnIndexedDb();
    const shards = worldShards([PLATE], []);
    const kit = repository.packArchive({
      manifest: worldManifest(
        { ...SHOW, name: "Hall kit", underlay: RECORD },
        shards.map(shardEntry),
      ),
      shards,
      notes: [],
      credits: "credits",
      imports: [{ ...HALL, sha256: HALL_SHA256 }],
    });
    expect(await session.addKitFiles(oneKitFile(kit))).toBe(true);
    const [added] = session.view().kits;
    if (!added) throw new Error("the kit wasn't added");
    expect(await session.placeKit(added.id)).toBe(true);
    expect({ error: session.view().fileError, underlay: underlay.view() }).toEqual({
      error: null,
      underlay: null,
    });
  });

  it("opens a world whose image this browser lost without it, says so, and shows it again once the file is back", async () => {
    const origin = new IDBFactory();
    const author = await sessionOnIndexedDb({ origin });
    const hall = { ...HALL, sha256: HALL_SHA256 };
    expect(await author.session.importWorld(hallArchive(author.repository, [hall]))).toBe(true);
    const name = author.session.view().world?.name;
    const withoutImage = await sessionOnIndexedDb({
      origin,
      storage: (stored) => {
        vi.spyOn(stored, "importedFile").mockResolvedValue(undefined);
        return stored;
      },
    });
    const { session, edited } = withoutImage;
    const opened = session.view();
    const shown = withoutImage.underlay.view();
    session.placementsEdited(edited.place(4));
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    const reopened = await sessionOnIndexedDb({ origin });

    expect({ name: opened.world?.name, shown }).toEqual({ name, shown: null });
    expect(opened.storageWarnings).toEqual([
      expect.stringContaining("opened without its floor plan"),
    ]);
    expect(reopened.underlay.view()?.record.image).toBe(HALL_SHA256);
  });

  it("warns that a world holding only a floor plan is unsaved when this browser can't store it", async () => {
    const source = await sessionOnIndexedDb();
    const archive = hallArchive(source.repository, [{ ...HALL, sha256: HALL_SHA256 }]);
    const { session, underlay } = await sessionOnIndexedDb({
      storage: (stored) =>
        new Proxy(stored, {
          get(target, key, receiver) {
            if (key === "list") {
              return async () => {
                throw new Error("storage is off");
              };
            }
            const value: unknown = Reflect.get(target, key, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
    });
    expect(session.view().storageError).not.toBeNull();
    expect(await session.importWorld(archive)).toBe(true);
    expect({ image: underlay.view()?.record.image, unsaved: session.view().unsavedEdits }).toEqual({
      image: HALL_SHA256,
      unsaved: true,
    });
  });

  it("refuses an image that isn't PNG or JPEG, and an archive whose underlay image is missing", async () => {
    const { session, repository, underlay } = await sessionOnIndexedDb();
    const gif = { name: "plan.gif", bytes: new TextEncoder().encode("GIF89a") };
    expect(await underlay.edit(SCALED, gif)).toEqual([
      { path: "underlay.image", message: "plan.gif is not a PNG or JPEG image" },
    ]);
    expect(underlay.view()).toBeNull();

    expect(await session.importWorld(hallArchive(repository, []))).toBe(false);
    expect(session.view().fileError).toBe(
      `import failed: imports/${HALL_SHA256}: is the floor-plan underlay but missing`,
    );
  });
});

describe("an underlay image the browser can't decode", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is refused when picked, and a world that already holds one reports it couldn't be drawn", async () => {
    const { session, underlay, backend } = await sessionOnIndexedDb();
    const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9]);
    const truncated = { name: "truncated-hall.png", bytes: PNG };
    const reason = "truncated-hall.png couldn't be drawn: this browser can't decode it";
    const scaled = {
      from: [0, 0],
      to: [400, 0],
      distanceMm: 8000,
      x: 0,
      z: 0,
    } satisfies UnderlayPatch;
    expect(await underlay.edit(scaled, truncated)).toEqual([]);

    vi.stubGlobal("createImageBitmap", () =>
      Promise.reject(new DOMException("the image could not be decoded", "InvalidStateError")),
    );
    backend.ground?.underlay?.undrawn();
    expect(underlay.view()?.undrawn).toBe(reason);
    await underlay.edit({ opacity: 70 });
    expect(underlay.view()?.undrawn).toBe(reason);

    expect(await underlay.imageIssue(truncated)).toBe(reason);
    expect(await underlay.edit({ ...scaled, x: 640 }, truncated)).toEqual([
      { path: "underlay.image", message: reason },
    ]);
    expect(underlay.view()?.record.x).toBe(0);
    await session.newWorld("Other");
    expect(underlay.view()).toBeNull();
  });
});

class ModelYard extends BaseplateWorld {
  readonly inUse: string[] = [];
  outcome: ModelFileOutcome = { kind: "added", item: "import:my-model" };
  reached: (step: "import" | "hold") => Promise<void> = () => Promise.resolve();

  override placedImports(): ReadonlyArray<string> {
    return this.inUse;
  }

  override validate(): ReadonlyArray<Issue> {
    return [];
  }

  override async addImportedModel(): Promise<ModelFileOutcome> {
    await this.reached("import");
    return this.outcome;
  }

  override async holdKit(
    name: string,
    carried: CarriedShards,
    claim: number,
    onHeld?: () => void,
  ): Promise<ReadonlyArray<Issue>> {
    await this.reached("hold");
    return super.holdKit(name, carried, claim, onHeld);
  }

  override async load(
    _stored: StoredContents,
    _worldName: string,
    leaveOpenWorld: () => Promise<void>,
  ): Promise<ReadonlyArray<Issue>> {
    await leaveOpenWorld();
    return [];
  }
}

async function shedArchive(repository: IWorldRepository, kept: ReadonlyArray<string> = []) {
  const shed = await customModel("my-shed.ldr", 4);
  const shards = worldShards([{ ...PLATE, ref: importRef(shed.sha256) }], []);
  const { layers: _layers, contributors: _contributors, event: _event, ...header } = SHOW;
  const bytes = repository.packArchive({
    manifest: worldManifest(
      { ...header, ...DEFAULT_WORLD_DOCUMENT, ...(kept.length > 0 ? { models: [...kept] } : {}) },
      shards.map(shardEntry),
    ),
    shards,
    notes: [],
    credits: "credits",
    imports: [shed],
  });
  return { shed, bytes };
}

function stationMarkedOn({ index: _index, ...piece }: TrackRecordV2, id: number): StationRecordV1 {
  return {
    id,
    piece: { on: "track", ...piece },
    route: 0,
    direction: "forward",
    offsetSixteenths: 0,
    stopSide: "both",
    dwellTicks: 60,
  };
}

class OfferYard extends ModelYard {
  override async addImportedModel(file?: LibraryImport): Promise<ModelFileOutcome> {
    return { kind: "added", item: importRef(file?.sha256 ?? "") };
  }
}

describe("files of a user's own models", () => {
  it("stores a layout piece's own file when the piece is kept after a framed copy stood in for it", async () => {
    const edited = new OfferYard();
    const { session, repository } = await sessionOnIndexedDb({ edited });
    const crate = await customModel("crate.ldr", 1);
    const framed = await customModel("crate.ldr", 2);
    const plain = importRef(crate.sha256);
    await session.addModelFile(crate, "offer");
    await session.addModelFile({ ...framed, standsInFor: plain }, "offer");

    session.keepModelFile(plain);
    edited.inUse.push(crate.sha256);
    session.placementsEdited(edited.place(0));
    const saved = await session.saveWorld();

    expect({ saved, file: (await repository.importedFile(crate.sha256))?.name }).toEqual({
      saved: true,
      file: "crate.ldr",
    });
  });

  it("stores the models a world keeps but doesn't place when a save finds the world cleared and stores it again", async () => {
    const origin = new IDBFactory();
    const edited = new ModelYard();
    const { session, repository } = await sessionOnIndexedDb({
      origin,
      edited,
      storage: watchingNothing,
    });
    await session.addModelFile(MY_SIGNAL_HUT, "quiet");
    const hut = await contentSha256(MY_SIGNAL_HUT.bytes);
    session.placementsEdited(edited.place(0));
    await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));
    await clearSiteData(origin);

    session.placementsEdited(edited.place(1));
    await vi.waitFor(() => expect(session.view().fileError).toContain("saved again from this tab"));

    const stored = await repository.read(session.view().world?.id ?? "");
    expect({
      listed: stored.ok && stored.value.manifest.models,
      file: (await repository.importedFile(hut))?.name,
    }).toEqual({ listed: [hut], file: MY_SIGNAL_HUT.name });
  });

  it.each(["a save", "a check"] as const)(
    "stores a model another world brought into the tab when the open world uses it after %s found the browser had cleared everything",
    async (found) => {
      const origin = new IDBFactory();
      const edited = new ModelYard();
      const { session, repository } = await sessionOnIndexedDb({
        origin,
        edited,
        storage: watchingNothing,
      });
      await session.addModelFile(MY_SIGNAL_HUT, "quiet");
      const hut = await contentSha256(MY_SIGNAL_HUT.bytes);
      await vi.waitFor(async () => expect(await repository.importedFile(hut)).toBeDefined());
      expect(await session.newWorld("Next show")).toBe(true);
      await clearSiteData(origin);
      session.placementsEdited(edited.place(0));
      if (found === "a check") await session.keepStoredWorld();
      await vi.waitFor(() =>
        expect(session.view().fileError).toContain("saved again from this tab"),
      );

      await session.addModelFile(MY_SIGNAL_HUT, "quiet");
      await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));

      const stored = await repository.read(session.view().world?.id ?? "");
      expect({
        listed: stored.ok && stored.value.manifest.models,
        file: (await repository.importedFile(hut))?.name,
      }).toEqual({ listed: [hut], file: MY_SIGNAL_HUT.name });
    },
  );

  it("doesn't list a model in the open world when the tab holds no file for it", async () => {
    const { session, repository, edited } = await sessionOnIndexedDb();

    session.keepModelFile(importRef("5".repeat(64)));
    session.placementsEdited(edited.place(0));
    expect(await session.saveWorld()).toBe(true);

    const stored = await repository.read(session.view().world?.id ?? "");
    expect(stored.ok && stored.value.manifest.models).toBeUndefined();
  });

  it("keeps the models of a world that only lives in the tab when a world file can't be opened", async () => {
    const edited = new ModelYard();
    const { session, repository } = await sessionOnIndexedDb({
      edited,
      storage: (stored) =>
        Object.assign(stored, { list: () => Promise.reject(new Error("storage is off")) }),
    });
    const exportedModels = async () => {
      const archive = await repository.readArchive((await session.exportWorld()).bytes);
      return archive.ok ? archive.value.imports.map(({ name }) => name) : archive.issues;
    };
    await session.addModelFile(MY_SIGNAL_HUT, "quiet");
    session.placementsEdited(edited.place(0));
    const before = await exportedModels();
    const { bytes } = await shedArchive(repository);
    edited.addImportedModel = () => Promise.reject(new Error("the part library can't be reached"));

    const opened = await session.importWorld(bytes);

    expect({ before, opened, after: await exportedModels() }).toEqual({
      before: [MY_SIGNAL_HUT.name],
      opened: false,
      after: [MY_SIGNAL_HUT.name],
    });
  });

  it.each(["the last world warned about", "a refused world file brought"] as const)(
    "warns that a model %s isn't stored once the open world places it on a full disk",
    async (source) => {
      const edited = new ModelYard();
      const { session, repository } = await sessionOnIndexedDb({
        edited,
        storage: (stored) => worldWritesOnFullDisk(stored, { full: true }, ["putImportedFiles"]),
      });
      const { shed, bytes } = await shedArchive(repository);
      const left =
        source === "a refused world file brought"
          ? !(await session.importWorld(bytes))
          : await session.addModelFile(shed, "quiet").then(async () => {
              await vi.waitUntil(() => session.view().storageWarnings.length === 1);
              (await session.exportWorld()).delivered();
              return session.newWorld("Next show");
            });
      expect(left).toBe(true);
      expect(session.view().storageWarnings).toEqual([]);

      edited.inUse.push(shed.sha256);
      session.placementsEdited(edited.place(0));
      await vi.waitFor(() =>
        expect(session.view().world).toMatchObject({ save: "failed", placements: 1 }),
      );

      expect({
        stored: await repository.importedFile(shed.sha256),
        storageWarnings: session.view().storageWarnings,
      }).toEqual({
        stored: undefined,
        storageWarnings: [expect.stringContaining("couldn't be stored on this device")],
      });
    },
  );
});

describe("worlds and models left unreachable", () => {
  it("opens a complete world whose list entry is gone from a list read earlier, rather than deleting it", async () => {
    const origin = new IDBFactory();
    const { session, repository, edited } = await sessionOnIndexedDb({
      origin,
      storage: watchingNothing,
    });
    session.placementsEdited(edited.place(0));
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    const id = session.view().world?.id ?? "";
    await session.newWorld("Elsewhere");
    await removedListEntry(origin, id);

    const opened = await session.openWorld(id);

    expect({ opened, world: session.view().world?.id, placements: edited.placements }).toEqual({
      opened: true,
      world: id,
      placements: 1,
    });
    expect((await repository.list()).map((world) => world.id)).toContain(id);
  });

  it("opens the stored world, not a new one, when the world list is empty but the world is complete", async () => {
    const origin = new IDBFactory();
    const before = await sessionOnIndexedDb({ origin, storage: watchingNothing });
    before.session.placementsEdited(before.edited.place(0));
    await expectWhenNotified(before.session, () =>
      expect(before.session.view().unsavedEdits).toBe(false),
    );
    const id = before.session.view().world?.id ?? "";
    await removedListEntry(origin, id);

    const after = await sessionOnIndexedDb({ origin });

    expect({ world: after.session.view().world?.id, placements: after.edited.placements }).toEqual({
      world: id,
      placements: 1,
    });
  });

  it("stores a kit file's model with the first save that places it", async () => {
    const edited = new ModelYard();
    const { session, repository } = await sessionOnIndexedDb({ edited });
    const { shed, bytes } = await shedArchive(repository);
    expect(await session.addKitFiles(oneKitFile(bytes))).toBe(true);
    const beforePlacing = await repository.importedFile(shed.sha256);

    edited.inUse.push(shed.sha256);
    session.placementsEdited(edited.place(0));
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));

    expect(beforePlacing).toBeUndefined();
    expect((await repository.importedFile(shed.sha256))?.name).toBe(shed.name);
  });

  it.each([
    { stored: false, warnings: [expect.stringContaining("whose file this browser no longer has")] },
    { stored: true, warnings: [] },
  ])(
    "says so when a world opens without a model it keeps but doesn't place, only when the model's file is gone (stored: $stored)",
    async ({ stored, warnings }) => {
      const { session, repository } = await sessionOnIndexedDb({ edited: new ModelYard() });
      const shed = await customModel("my-shed.ldr", 4);
      if (stored) await repository.putImportedFiles([{ ...shed, number: 1 }]);
      const { layers: _layers, contributors: _contributors, event: _event, ...header } = SHOW;
      const { id } = await repository.create(
        { ...header, ...DEFAULT_WORLD_DOCUMENT, models: [shed.sha256] },
        [],
        [],
      );

      const opened = await session.openWorld(id);

      expect({ opened, warnings: session.view().storageWarnings }).toEqual({
        opened: true,
        warnings,
      });
    },
  );

  it("opens a world for editing when the file of a model it keeps but doesn't place can't be read, says so, and still keeps the model", async () => {
    const shed = await customModel("my-shed.ldr", 4);
    const edited = new ModelYard();
    const { session, repository } = await sessionOnIndexedDb({
      edited,
      storage: (stored) =>
        new Proxy(stored, {
          get: (target, key, receiver) =>
            key === "importedFile"
              ? () => Promise.reject(new Error("Failed to read large IndexedDB value"))
              : Reflect.get(target, key, receiver),
        }),
    });
    await repository.putImportedFiles([{ ...shed, number: 1 }]);
    const { layers: _layers, contributors: _contributors, event: _event, ...header } = SHOW;
    const { id } = await repository.create(
      { ...header, ...DEFAULT_WORLD_DOCUMENT, models: [shed.sha256] },
      [],
      [],
    );

    await session.openWorld(id);
    await vi.waitFor(() => expect(session.view().storageWarnings).not.toEqual([]));
    const { opening, storageWarnings, fileError } = session.view();
    session.placementsEdited(edited.place(0));
    await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));
    const stored = await repository.read(id);

    expect({
      opening,
      fileError,
      storageWarnings,
      placements: stored.ok && stored.value.manifest.placements,
      models: stored.ok && stored.value.manifest.models,
    }).toEqual({
      opening: null,
      fileError: null,
      storageWarnings: [
        `"${SHOW.name}" keeps 1 model it doesn't place that Your models opened without: the file of imported model ${shed.sha256.slice(0, 8)} can't be read here: Failed to read large IndexedDB value. The world still keeps it. Reload the page to try again.`,
      ],
      placements: 1,
      models: [shed.sha256],
    });
  });

  it("imports a world with a model this app can't place any more, and keeps the model's file", async () => {
    const edited = new ModelYard();
    const { session, repository } = await sessionOnIndexedDb({ edited });
    const { shed, bytes } = await shedArchive(repository);
    edited.outcome = { kind: "refused", reason: "it can't be read" };

    const opened = await session.importWorld(bytes);

    expect({ opened, name: session.view().world?.name }).toEqual({ opened: true, name: "Show" });
    expect(session.view().fileError).toContain("my-shed.ldr can't be placed any more");
    expect((await repository.importedFile(shed.sha256))?.name).toBe(shed.name);
  });

  it("holds a member's file whose model this app can't place any more and stores no file for it, but still refuses a plan file and a kit file placing it", async () => {
    const edited = new ModelYard();
    const { session, repository } = await sessionOnIndexedDb({ edited });
    const { shed, bytes } = await shedArchive(repository);
    edited.outcome = { kind: "refused", reason: "it can't be read" };
    const plan = repository.packPlanArchive(planCarrying([shed]));
    const said = async (action: Promise<boolean>) => [await action, session.view().fileError];

    const added = await said(session.addToWorld({ name: "adas-shed.brr.zip", bytes }));
    const held = edited.heldKits.map(({ name }) => name);
    const opened = await said(session.openPlan({ name: "show-floor.brrplan.zip", bytes: plan }));
    const kit = await said(session.addKitFiles(oneKitFile(bytes)));

    const refusal = "the imported file my-shed.ldr can't be placed any more";
    expect({ added, held, opened, kit }).toEqual({
      added: [true, null],
      held: ["Show"],
      opened: [false, `opening the plan failed: ${refusal}`],
      kit: [false, `adding the kit failed: ${refusal}`],
    });
    expect(await repository.importedFile(shed.sha256)).toBeUndefined();
  });

  it("says a plan file opened as a world or a kit is a plan file, a world file opened as a plan is a world file, and where each opens", async () => {
    const { session, repository } = await sessionOnIndexedDb({});
    const { shed, bytes: world } = await shedArchive(repository);
    const plan = repository.packPlanArchive(planCarrying([shed]));
    const said = async (action: Promise<boolean>) => [await action, session.view().fileError];

    const planAsWorld = await said(session.importWorld(plan, "dave.brrplan.zip"));
    const planAsKit = await said(session.addKitFiles(oneKitFile(plan)));
    const worldAsPlan = await said(session.openPlan({ name: "dave.brr.zip", bytes: world }));

    const isPlan =
      "it's a plan file: open it with File > Open a plan file (.brrplan.zip)… or add it with File > Add a world or plan file to this world…";
    expect({ planAsWorld, planAsKit, worldAsPlan }).toEqual({
      planAsWorld: [false, `Import dave.brrplan.zip: ${isPlan}`],
      planAsKit: [false, `Add the kit file: ${isPlan}`],
      worldAsPlan: [
        false,
        "Open the plan file: it's a world file: open it with File > Import a world (.brr.zip)…",
      ],
    });
  });

  it.each<[string, StoredStations | null, string | null]>([
    [
      "names the two stations it leaves behind",
      stationsFile(
        [0, 1].map((id) => stationMarkedOn(laidAt(0, 640), id)),
        [],
        2,
      ),
      "its 2 stations",
    ],
    [
      "names the signal it leaves behind",
      stationsFile([], [], 0, [{ ...PLATE, state: "stop" }]),
      "its 1 signal",
    ],
    [
      "names stations a newer version of the app saved, without a count",
      { keptStations: '{"format":"brr.stations","schemaVersion":2}', schemaVersion: 2 },
      "its stations",
    ],
    ["says nothing of stations its builder marked and removed", stationsFile([], [], 2), null],
  ])("adds a member's shed and track, and %s", async (_said, stations, left) => {
    const { session, repository } = await sessionOnIndexedDb({ edited: new ModelYard() });
    const { shed } = await shedArchive(repository);
    const shards = worldShards([{ ...PLATE, ref: importRef(shed.sha256) }], [laidAt(0, 640)]);
    const { layers: _layers, contributors: _contributors, event: _event, ...header } = SHOW;
    const bytes = repository.packArchive({
      manifest: worldManifest({ ...header, ...DEFAULT_WORLD_DOCUMENT }, shards.map(shardEntry)),
      shards,
      notes: [],
      ...(stations ? { stations } : {}),
      credits: "credits",
      imports: [shed],
    });
    const file = { name: "adas-yard.brr.zip", bytes };
    const without = (state: string) => (left === null ? null : `Show ${state} without ${left}.`);

    const held = [await session.addToWorld(file), session.view().fileNote];
    const reviewed: Array<string | null> = [];
    const added = await session.reviewMemberWorld(file, async (review) => {
      reviewed.push(review.leftBehind);
      const selected = review.contributions.map(({ id }) => id);
      reviewed.push(await review.apply({ selected, placement: "saved" }));
    });

    expect({ held, added, reviewed, note: session.view().fileNote }).toEqual({
      held: [true, without("is held")],
      added: true,
      reviewed: [without("will be added"), null],
      note: without("was added"),
    });
  });

  it("compares the open world with a named version placing a model this app can't place any more", async () => {
    const edited = new ModelYard();
    const { session, repository } = await sessionOnIndexedDb({ edited });
    const { bytes } = await shedArchive(repository);
    edited.outcome = { kind: "refused", reason: "it can't be read" };
    await session.importWorld(bytes);
    expect(await session.saveVersion("Before the show")).toBe(true);
    const comparing = vi.spyOn(edited, "compareWith");

    expect(await session.compareWithVersion(1)).toBe(true);
    expect(comparing).toHaveBeenCalledWith(
      expect.objectContaining({ version: 1, name: "Before the show" }),
    );
  });

  it("keeps an unplaced model in the world's list when this app can't place it any more", async () => {
    const edited = new ModelYard();
    const { session, repository } = await sessionOnIndexedDb({ edited });
    const kept = { ...(await customModel("my-wall.ldr", 3)), number: 1 };
    await repository.putImportedFiles([kept]);
    const world = await repository.create({ ...SHOW, models: [kept.sha256] }, [], []);
    edited.outcome = { kind: "refused", reason: "it can't be read" };
    expect(await session.openWorld(world.id)).toBe(true);
    await expectWhenNotified(session, () => expect(session.view().opening).toBeNull());

    session.placementsEdited(edited.place(0));
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));

    const stored = await repository.read(world.id);
    expect(stored.ok && stored.value.manifest.models).toEqual([kept.sha256]);
  });

  it.each<
    [string, "import" | "hold", (files: IWorldSession, bytes: Uint8Array) => Promise<unknown>]
  >([
    [
      "a model is still importing",
      "import",
      async (files) => (await files.addModelFile(MY_SIGNAL_HUT, "quiet")).kind === "added",
    ],
    [
      "a member's file is still being read",
      "import",
      (files, bytes) => files.addToWorld({ name: "adas-shed.brr.zip", bytes }),
    ],
    [
      "a member's layout is still being held",
      "hold",
      (files, bytes) => files.addToWorld({ name: "adas-shed.brr.zip", bytes }),
    ],
    [
      "a club kit file is still being read",
      "import",
      (files, bytes) => files.addKitFiles(oneKitFile(bytes)),
    ],
  ])("saves edits made while %s, without waiting for it", async (_wait, slow, start) => {
    const edited = new ModelYard();
    const landing = Promise.withResolvers<void>();
    const waiting = Promise.withResolvers<void>();
    edited.reached = async (step) => {
      if (step !== slow) return;
      waiting.resolve();
      await landing.promise;
    };
    const { session, repository } = await sessionOnIndexedDb({ edited });
    const { bytes } = await shedArchive(repository);
    const running = start(session, bytes);
    await waiting.promise;
    const id = session.view().world?.id ?? "";
    const storedPlacements = async () => {
      const stored = await repository.read(id);
      return stored.ok ? stored.value.manifest.placements : null;
    };

    session.placementsEdited(edited.place(0));
    const whileWaiting = await vi
      .waitFor(async () => expect(await storedPlacements()).toBe(1))
      .then(storedPlacements, storedPlacements);
    landing.resolve();

    expect(await running).toBe(true);
    expect(whileWaiting).toBe(1);
  });

  it("names a member's file, each club kit file and a plan file only while that one is read, with the model being read, and no file once it's held, added or refused", async () => {
    const { session, repository } = await sessionOnIndexedDb({ edited: new ModelYard() });
    const { shed, bytes } = await shedArchive(repository);
    const named: Array<WorldSessionView["openingFile"]> = [];
    session.subscribe(() => {
      const { openingFile } = session.view();
      if (openingFile !== (named.at(-1) ?? null)) named.push(openingFile);
    });

    const done = await Promise.all([
      session.addToWorld({ name: "adas-shed.brr.zip", bytes }),
      session.addKitFiles(
        ["bobs-kit.brr.zip", "cleos-kit.brr.zip"].map((name) => ({
          name,
          read: () => Promise.resolve(bytes),
        })),
      ),
      session.openPlan({
        name: "show-floor.brrplan.zip",
        bytes: repository.packPlanArchive(planCarrying([shed])),
      }),
    ]);

    expect(done).toEqual([true, true, false]);
    expect(named).toEqual(
      [
        "adas-shed.brr.zip",
        "bobs-kit.brr.zip",
        "cleos-kit.brr.zip",
        "show-floor.brrplan.zip",
      ].flatMap((file) => [{ file, model: null }, { file, model: "my-shed.ldr" }, null]),
    );
  });

  it("refuses another member's file and a shelf kit from the moment one file is picked, so the first member's layout stays on its way to the cursor, and takes the next one after it", async () => {
    const edited = new ModelYard();
    const { session, repository, container } = await sessionOnIndexedDb({ edited });
    const { bytes } = await shedArchive(repository);
    await session.addKitFiles(oneKitFile(bytes));
    const shelfKit = session.view().kits[0]?.id ?? "";
    const landing = Promise.withResolvers<void>();
    const waiting = Promise.withResolvers<void>();
    edited.reached = async (step) => {
      if (step !== "hold") return;
      waiting.resolve();
      await landing.promise;
    };
    const ada = { name: "adas-shed.brr.zip", bytes };
    const bob = { name: "bobs-shed.brr.zip", bytes };

    const picked = [session.addToWorld(ada), session.addToWorld(bob), session.placeKit(shelfKit)];
    await waiting.promise;
    picked.push(session.addToWorld(bob), session.placeKit(shelfKit));
    landing.resolve();
    const taken = await Promise.all(picked);
    const held = edited.heldKits.length;
    const refusals = container
      .get(OUTCOMES)
      .recent()
      .filter(({ outcome }) => outcome.status === "refused")
      .map(({ text }) => `${text.headline}: ${text.detail}`);
    const next = await session.addToWorld(bob);
    const kitAfterKit = await Promise.all([session.placeKit(shelfKit), session.placeKit(shelfKit)]);

    expect({ taken, held, refusals, next, kitAfterKit }).toEqual({
      taken: [true, false, false, false, false],
      held: 1,
      refusals: [
        "Add to this world: an import is still running",
        "Place the kit: an import is still running",
        "Add to this world: an import is still running",
        "Place the kit: an import is still running",
      ],
      next: true,
      kitAfterKit: [true, true],
    });
  });

  it("refuses another member's file and a shelf kit while a member's file is reviewed and added, and takes the next one once the review is closed, cancelled or failed", async () => {
    const edited = new ModelYard();
    const { session, repository } = await sessionOnIndexedDb({ edited });
    const { bytes } = await shedArchive(repository);
    await session.addKitFiles(oneKitFile(bytes));
    const shelfKit = session.view().kits[0]?.id ?? "";
    const ada = { name: "adas-shed.brr.zip", bytes };
    const bob = { name: "bobs-shed.brr.zip", bytes };
    const others = () =>
      Promise.all([
        session.addToWorld(bob),
        session.reviewMemberWorld(bob, async (review) => {
          await review.apply({
            selected: review.contributions.map(({ id }) => id),
            placement: "hold",
          });
        }),
        session.placeKit(shelfKit),
      ]);
    const reading: Array<string | null> = [];
    const during: Array<Promise<ReadonlyArray<boolean>>> = [];
    const preview = edited.previewMemberFile.bind(edited);
    vi.spyOn(edited, "previewMemberFile").mockImplementationOnce((source) => {
      reading.push(session.view().openingFile?.file ?? null);
      during.push(others());
      return preview(source);
    });
    edited.reached = async (step) => {
      if (step !== "hold") return;
      edited.reached = () => Promise.resolve();
      during.push(others());
    };
    const reviewing = session.reviewMemberWorld(ada, async (review) => {
      during.push(others());
      void review.apply({
        selected: review.contributions.map(({ id }) => id),
        placement: "hold",
      });
    });
    during.push(others());
    const applied = await reviewing;
    const held = edited.heldKits.length;
    const broken = await session.reviewMemberWorld(
      { name: "broken.brr.zip", bytes: new Uint8Array() },
      async () => undefined,
    );
    const cancelled = await session.reviewMemberWorld(bob, async () => undefined);
    const thrown = await session
      .reviewMemberWorld(bob, () => Promise.reject(new Error("the review broke")))
      .catch((error: unknown) => String(error));
    const next = await session.placeKit(shelfKit);

    expect({ applied, held, reading, during: await Promise.all(during) }).toEqual({
      applied: true,
      held: 1,
      reading: ["adas-shed.brr.zip"],
      during: [
        [false, false, false],
        [false, false, false],
        [false, false, false],
        [false, false, false],
      ],
    });
    expect({ broken, cancelled, thrown, next }).toEqual({
      broken: false,
      cancelled: false,
      thrown: "Error: the review broke",
      next: true,
    });
  });

  it("saves an edit made while a world file is still being read, and keeps it when the new world takes over", async () => {
    const edited = new ModelYard();
    const { session, repository } = await sessionOnIndexedDb({ edited });
    const { bytes } = await shedArchive(repository);
    session.placementsEdited(edited.place(0));
    await expectWhenNotified(session, () => expect(session.view().unsavedEdits).toBe(false));
    const id = session.view().world?.id ?? "";
    const landing = Promise.withResolvers<void>();
    const readArchive = repository.readArchive.bind(repository);
    vi.spyOn(repository, "readArchive").mockImplementation(async (input) => {
      await landing.promise;
      return readArchive(input);
    });
    const storedPlacements = async () => {
      const stored = await repository.read(id);
      return stored.ok ? stored.value.manifest.placements : null;
    };
    const importing = session.importWorld(bytes);
    await vi.waitFor(() => expect(repository.readArchive).toHaveBeenCalled());

    session.placementsEdited(edited.place(1));
    const whileReading = await vi
      .waitFor(async () => expect(await storedPlacements()).toBe(2))
      .then(storedPlacements, storedPlacements);
    landing.resolve();

    expect(await importing).toBe(true);
    expect(session.view().world?.id).not.toBe(id);
    expect({ whileReading, after: await storedPlacements() }).toEqual({
      whileReading: 2,
      after: 2,
    });
  });

  it("says it's saving, not saved, while an edit waits behind another file action", async () => {
    const edited = new ModelYard();
    const { session, repository } = await sessionOnIndexedDb({ edited });
    const landing = Promise.withResolvers<void>();
    const list = repository.list.bind(repository);
    vi.spyOn(repository, "list").mockImplementation(async () => {
      await landing.promise;
      return list();
    });
    const { bytes } = await shedArchive(repository);
    const importing = session.importWorld(bytes);
    await vi.waitFor(() => expect(repository.list).toHaveBeenCalled());

    session.placementsEdited(edited.place(0));
    const said = await vi
      .waitFor(() => expect(session.view().world?.save).toBe("saving"))
      .then(
        () => session.view().world?.save,
        () => session.view().world?.save,
      );
    landing.resolve();
    await importing;

    expect(said).toBe("saving");
  });

  it("says it's saving from the moment an edit is made, never saved while the edit isn't stored yet", async () => {
    const edited = new ModelYard();
    const { session } = await sessionOnIndexedDb({ edited });
    const before = session.view().world?.save;
    const shown: Array<string | undefined> = [];
    session.subscribe(() => shown.push(session.view().world?.save));

    session.placementsEdited(edited.place(0));
    const atOnce = session.view().world?.save;
    await expectWhenNotified(session, () => expect(session.view().world?.save).toBe("saved"));

    expect({ before, atOnce, firstShown: shown[0], last: shown.at(-1) }).toEqual({
      before: "saved",
      atOnce: "saving",
      firstShown: "saving",
      last: "saved",
    });
  });
});

const OTHER_SHARD_COLUMN = 8;

class NotedYard extends ModelYard {
  private notes: ReadonlyArray<NoteRecordV2> = [];

  write(text: string): void {
    this.notes = worldNotes(LABELS).map(({ owner: _owner, ...note }) => ({ ...note, text }));
  }

  override contents(): WorldContents {
    return { ...super.contents(), notes: this.notes };
  }
}

async function sceneryYard(storage?: IndexedDbTab["storage"]) {
  const origin = new IDBFactory();
  const edited = new NotedYard();
  const tab = await sessionOnIndexedDb({ origin, edited, ...(storage ? { storage } : {}) });
  const { session, layers } = tab;
  const withoutScenery = layers.table();
  const scenery = layers.create("Scenery", "parts");
  if (!scenery.ok) throw new Error("the Scenery layer wasn't created");
  session.documentEdited();
  session.placementsEdited(edited.place(0, scenery.value));
  await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));
  const undoScenery = (): void => {
    session.placementsEdited(edited.undo());
    layers.restore(withoutScenery);
    session.documentEdited();
  };
  return { ...tab, origin, edited, id: session.view().world?.id ?? "", undoScenery };
}

const PRINT_SHEETS_REFUSED = `"World 1" has edits that weren't saved (this browser's storage for the site is full) · retry the save, export the world or discard the unsaved edits to go back to its last save`;

async function sheetedWorld() {
  const tab = await sessionOnIndexedDb();
  const { session, repository, container } = tab;
  const sheetSets = container.get(SHEET_SETS);
  const id = session.view().world?.id ?? "";
  session.plansEdited({
    regions: [emptyPlan("plan-0", "Show floor")],
    activePlanId: "plan-0",
    tableTypes: [],
  });
  await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));
  const set = sheetSets.add("plan-0");
  const renameSheets = (name: string): void => {
    sheetSets.update("plan-0", set.id, { name });
  };
  renameSheets("Main yard");
  await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));
  const storedSheets = async () => JSON.stringify(await repository.sheetSets(id));
  return { ...tab, id, sheetSets, renameSheets, storedSheets };
}

class DownloadingYard extends ModelYard {
  downloading: Promise<void> = Promise.resolve();

  override async addPlan(): Promise<PlanOpening> {
    await this.downloading;
    return { kind: "opened", plan: planSubject("plan-0", "Show floor"), over: [] };
  }

  override async holdKit(
    name: string,
    carried: CarriedShards,
    claim: number,
    onHeld?: () => void,
  ): Promise<ReadonlyArray<Issue>> {
    await this.downloading;
    return super.holdKit(name, carried, claim, onHeld);
  }

  override async partsIn(shards: ReadonlyArray<WorldShardV2>): Promise<number | null> {
    await this.downloading;
    return super.partsIn(shards);
  }

  override planContents(): Decoded<PlanContents> {
    const contents = { placements: [], track: [], placed: [], imported: [], trainsLeft: [] };
    const region = emptyPlan("plan-0", "Show floor");
    return {
      ok: true,
      value: {
        ...contents,
        region,
        laysThirdParty: false,
        trainImports: [],
        missing: null,
        labelsLeft: {
          names: 0,
          builders: 0,
          trackBuilders: 0,
          groups: 0,
          layers: 0,
          notes: [],
          stations: 0,
          signals: 0,
        },
      },
    };
  }
}

async function downloadingYard() {
  const source = await sessionOnIndexedDb();
  source.session.placementsEdited(source.edited.place(0));
  const { bytes } = await source.session.exportWorld();
  const edited = new DownloadingYard();
  const tab = await sessionOnIndexedDb({ edited });
  await tab.session.addKitFiles(oneKitFile(bytes));
  const landing = Promise.withResolvers<void>();
  return { ...tab, edited, bytes, landing };
}

type DownloadingTab = Awaited<ReturnType<typeof downloadingYard>>;

async function openCarriedPlan({ session, repository }: DownloadingTab): Promise<boolean> {
  const model = await customModel("my-shed.ldr", 4);
  const bytes = repository.packPlanArchive(planCarrying([model]));
  return session.openPlan({ name: "yard.brrplan.zip", bytes });
}

const DOWNLOADS: ReadonlyArray<
  readonly [waiting: string, finish: (tab: DownloadingTab) => Promise<unknown>]
> = [
  [
    "a plan file's model imports",
    (tab) => {
      tab.edited.reached = (step) => (step === "import" ? tab.landing.promise : Promise.resolve());
      return openCarriedPlan(tab);
    },
  ],
  [
    "a plan file's parts download",
    (tab) => {
      tab.edited.downloading = tab.landing.promise;
      return openCarriedPlan(tab);
    },
  ],
  [
    "a kit's parts download",
    ({ session, edited, landing }) => {
      edited.downloading = landing.promise;
      return session.placeKit(session.view().kits[0]?.id ?? "");
    },
  ],
  [
    "the parts of a world added to this one download",
    ({ session, edited, bytes, landing }) => {
      edited.downloading = landing.promise;
      return session.addToWorld({ name: "yard.brr.zip", bytes });
    },
  ],
  [
    "a kit file's parts download",
    ({ session, edited, bytes, landing }) => {
      edited.downloading = landing.promise;
      return session.addKitFiles(oneKitFile(bytes));
    },
  ],
  [
    "an exported world's credits download",
    ({ session, container, landing }) => {
      const credits = container.get(CREDITS);
      const load = credits.loadReachable.bind(credits);
      vi.spyOn(credits, "loadReachable").mockImplementation(() => landing.promise.then(load));
      return session.exportWorld().then(({ fileName }) => fileName === "World-1.brr.zip");
    },
  ],
  [
    "a saved plan's parts list downloads",
    ({ session, container, landing }) => {
      vi.spyOn(container.get(BOM_SERVICE), "billOfMaterials").mockImplementation(async () => {
        await landing.promise;
        throw new Error("offline");
      });
      return session.exportPlan("plan-0").then((exported) => exported === null);
    },
  ],
];

async function threeWorlds(storage?: IndexedDbTab["storage"]) {
  const origin = new IDBFactory();
  const tab = await sessionOnIndexedDb({ origin, ...(storage ? { storage } : {}) });
  await tab.session.newWorld("Second");
  await tab.session.newWorld("Third");
  return { ...tab, origin, id: tab.session.view().world?.id ?? "" };
}

describe("saving", () => {
  it("leaves a world that opens again after every save when a layer and what's on it are undone while a save is still storing a model file", async () => {
    const { session, edited, repository, id, undoScenery } = await sceneryYard();
    const { shed, bytes } = await shedArchive(repository);
    await session.addKitFiles(oneKitFile(bytes));
    edited.inUse.push(shed.sha256);
    const putImportedFiles = repository.putImportedFiles.bind(repository);
    const storing = Promise.withResolvers<void>();
    const storesFile = vi
      .spyOn(repository, "putImportedFiles")
      .mockImplementationOnce(async (files) => {
        await storing.promise;
        return putImportedFiles(files);
      });
    const save = repository.save.bind(repository);
    const opensAfterSave: Array<number | ReadonlyArray<Issue>> = [];
    vi.spyOn(repository, "save").mockImplementation(async (...args) => {
      const summary = await save(...args);
      opensAfterSave.push(await placementsStoredIn(repository, id));
      return summary;
    });

    session.placementsEdited(edited.place(OTHER_SHARD_COLUMN));
    await vi.waitFor(() => expect(storesFile).toHaveBeenCalled());
    session.placementsEdited(edited.undo());
    undoScenery();
    storing.resolve();
    await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));

    expect(opensAfterSave).toEqual([2, 0]);
  });

  it("stores a world the browser cleared again at once when a layer and what's on it are undone while its model files are being stored", async () => {
    const { session, repository, id, origin, undoScenery } = await sceneryYard(watchingNothing);
    const saves: Array<string | undefined> = [];
    session.subscribe(() => saves.push(session.view().world?.save));
    await deletedDatabase(origin, worldDatabaseName(id));
    vi.spyOn(repository, "putImportedFiles").mockImplementationOnce(async () => undoScenery());

    session.documentEdited();
    await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));

    expect(saves).not.toContain("failed");
    expect(await placementsStoredIn(repository, id)).toBe(0);
  });

  it("stores a note changed back while a world the browser cleared is being stored again", async () => {
    const { session, edited, repository, id, origin } = await sceneryYard(watchingNothing);
    const write = (text: string): void => {
      edited.write(text);
      session.notesEdited();
    };
    write("Station");
    await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));
    await deletedDatabase(origin, worldDatabaseName(id));
    const save = repository.save.bind(repository);
    vi.spyOn(repository, "save").mockImplementationOnce((...args) => {
      write("Yard");
      return save(...args);
    });
    const restore = repository.restore.bind(repository);
    vi.spyOn(repository, "restore").mockImplementationOnce((...args) => {
      write("Station");
      return restore(...args);
    });

    session.placementsEdited(edited.place(1));
    await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));

    const stored = await repository.read(id);
    expect(stored.ok && worldNotes(stored.value.notes)).toMatchObject([{ text: "Station" }]);
  });

  it("never says a world is saved while a model file it places can't be stored, whatever else is saved or checked, and says so once the file is stored", async () => {
    const disk = { full: true };
    const edited = new ModelYard();
    const { session, repository, container } = await sessionOnIndexedDb({
      edited,
      storage: (stored) => worldWritesOnFullDisk(stored, disk, ["putImportedFiles"]),
    });
    const outcomes = container.get(OUTCOMES);
    const hut = await contentSha256(MY_SIGNAL_HUT.bytes);
    await session.addModelFile(MY_SIGNAL_HUT, "quiet");
    await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));
    const shown = new Set<string | undefined>();
    const stopWatching = session.subscribe(() => shown.add(session.view().world?.save));
    const placed = async (column: number) => {
      session.placementsEdited(edited.place(column));
      await vi.waitFor(() => expect(session.view().world?.placements).toBe(column + 1));
      return { unsaved: session.view().unsavedEdits, said: latestSaid(outcomes)?.status };
    };

    edited.inUse.push(hut);
    const first = await placed(0);
    await session.keepStoredWorld();
    const afterCheck = await placed(1);
    stopWatching();
    expect({ first, afterCheck, shown: [...shown] }).toEqual({
      first: { unsaved: true, said: "refused" },
      afterCheck: { unsaved: true, said: "refused" },
      shown: ["saving", "failed"],
    });

    disk.full = false;
    await placed(2);
    await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));
    expect({
      file: (await repository.importedFile(hut))?.name,
      save: session.view().world?.save,
      told: session.view().fileError,
      said: latestSaid(outcomes)?.headline,
    }).toEqual({
      file: MY_SIGNAL_HUT.name,
      save: "saved",
      told: null,
      said: 'Saved "World 1" in this browser',
    });
  });

  it("says a world is saved again once a check that couldn't confirm its stored copy finds it whole", async () => {
    const { session, edited, repository } = await sessionOnIndexedDb({ storage: watchingNothing });
    session.placementsEdited(edited.place(0));
    await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));
    vi.spyOn(repository, "checkStored").mockRejectedValueOnce(
      new DOMException("The database couldn't be opened.", "UnknownError"),
    );
    const shown = () => {
      const { world, unsavedEdits, fileError } = session.view();
      return { save: world?.save, unsavedEdits, told: fileError };
    };

    await session.keepStoredWorld();
    const unconfirmed = shown();
    await session.keepStoredWorld();

    expect({ unconfirmed, confirmed: shown() }).toEqual({
      unconfirmed: {
        save: "failed",
        unsavedEdits: true,
        told: expect.stringContaining("can't say whether World 1 is still saved here"),
      },
      confirmed: { save: "saved", unsavedEdits: false, told: null },
    });
  });

  it("refuses to leave a world whose print sheets a full disk refused, and leaves once there's room to store them", async () => {
    const { session, renameSheets, storedSheets } = await sheetedWorld();
    const makeRoom = refuseSheetSetWrites(Number.POSITIVE_INFINITY);
    renameSheets("Yard sheet");

    const leftWhileFull = await session.newWorld("Next");
    const { world, unsavedEdits, fileError } = session.view();
    makeRoom();
    const left = await session.newWorld("Next");

    expect({ leftWhileFull, on: world?.name, unsavedEdits, fileError }).toEqual({
      leftWhileFull: false,
      on: "World 1",
      unsavedEdits: true,
      fileError: `Can't start a new world yet: ${PRINT_SHEETS_REFUSED}`,
    });
    expect({ left, on: session.view().world?.name }).toEqual({ left: true, on: "Next" });
    expect(await storedSheets()).toContain("Yard sheet");
  });

  it("goes back to the stored print sheets when changes a full disk refused are discarded, and then leaves", async () => {
    const { session, sheetSets, renameSheets } = await sheetedWorld();
    refuseSheetSetWrites(Number.POSITIVE_INFINITY);
    renameSheets("Yard sheet");
    await vi.waitFor(() => expect(session.view().world?.save).toBe("failed"));
    const names = () => sheetSets.sets("plan-0").map((set) => set.name);

    const discarded = await session.discardUnsavedEdits();
    await vi.waitFor(() => expect(names()).toContain("Main yard"));

    expect({ discarded, changed: names().includes("Yard sheet") }).toEqual({
      discarded: true,
      changed: false,
    });
    expect(await session.newWorld("Next")).toBe(true);
  });

  it("stays on a world whose print sheets are changed while the next one opens and a full disk refuses them", async () => {
    const { session, repository, renameSheets } = await sheetedWorld();
    const create = repository.create.bind(repository);
    vi.spyOn(repository, "create").mockImplementationOnce((...args) => {
      refuseSheetSetWrites(Number.POSITIVE_INFINITY);
      renameSheets("Yard sheet");
      return create(...args);
    });

    const left = await session.newWorld("Next");

    expect({ left, on: session.view().world?.name, told: session.view().fileError }).toEqual({
      left: false,
      on: "World 1",
      told: expect.stringContaining(
        `"World 1" was edited while "Next" was opening, and those edits couldn't be saved (this browser's storage for the site is full)`,
      ),
    });
  });

  it("saves a version while a full disk refuses the print sheets, which a version doesn't hold", async () => {
    const { session, renameSheets } = await sheetedWorld();
    refuseSheetSetWrites(Number.POSITIVE_INFINITY);
    renameSheets("Yard sheet");

    expect(await session.saveVersion("Before the show")).toBe(true);
  });

  it("counts a world of only laid track as unsaved when this browser can't store it", async () => {
    class LaidYard extends BaseplateWorld {
      override contents(): WorldContents {
        return {
          ...super.contents(),
          track: [
            {
              index: 0,
              ref: "ldraw:74746",
              heading: 0,
              position: Array.from({ length: 8 }, () => "0"),
              yPlates: 0,
            },
          ],
        };
      }
    }
    const source = await sessionOnIndexedDb();
    const { bytes } = await source.session.exportWorld();
    const { session } = await sessionOnIndexedDb({
      edited: new LaidYard(),
      storage: (stored) =>
        Object.assign(stored, { list: () => Promise.reject(new Error("storage is off")) }),
    });

    expect(await session.importWorld(bytes)).toBe(true);
    expect(session.view()).toMatchObject({ storageError: "storage is off", unsavedEdits: true });
  });

  it.each(DOWNLOADS)("saves edits made while %s, and then finishes", async (_, finish) => {
    const tab = await downloadingYard();
    const { session, edited, repository, landing } = tab;
    const id = session.view().world?.id ?? "";
    const finished = finish(tab);
    await new Promise((resolve) => setTimeout(resolve, 50));

    session.placementsEdited(edited.place(0));
    session.placementsEdited(edited.place(1));
    const meanwhile = await vi
      .waitFor(() => expect(session.view().unsavedEdits).toBe(false))
      .then(
        () => "saved",
        () => "still waiting",
      );
    const stored = await repository.read(id);
    landing.resolve();

    expect({
      meanwhile,
      stored: stored.ok && stored.value.manifest.placements,
      finished: await finished,
    }).toEqual({ meanwhile: "saved", stored: 2, finished: true });
  });

  it("puts every stored world back on the list when the browser loses only the list, and opens the one that was open next time", async () => {
    const { session, origin } = await threeWorlds(watchingNothing);

    await deletedDatabase(origin, WORLD_INDEX_DATABASE);
    await session.keepStoredWorld();
    const listed = worldNames(session).toSorted();
    const next = await sessionOnIndexedDb({ origin });

    expect({ listed, nextOpens: next.session.view().world?.name }).toEqual({
      listed: ["Second", "Third", "World 1"],
      nextOpens: "Third",
    });
  });

  it("puts the other stored worlds back on the list when a save has already listed the open one again", async () => {
    const { session, repository, origin, id } = await threeWorlds();
    const checkStored = repository.checkStored.bind(repository);
    const checked = vi.spyOn(repository, "checkStored").mockImplementationOnce(async (...args) => {
      await repository.relist(id);
      return checkStored(...args);
    });

    await deletedDatabase(origin, WORLD_INDEX_DATABASE);
    await vi.waitFor(() => expect(checked).toHaveBeenCalled());
    await session.saveWorld();
    const next = await sessionOnIndexedDb({ origin });

    expect({
      listed: worldNames(next.session).toSorted(),
      nextOpens: next.session.view().world?.name,
    }).toEqual({ listed: ["Second", "Third", "World 1"], nextOpens: "Third" });
  });

  it("makes room and lists the stored worlds again when storage is full and the world list is gone", async () => {
    const { session, origin } = await threeWorlds();
    session.dispose();
    await deletedDatabase(origin, WORLD_INDEX_DATABASE);
    const put = IDBObjectStore.prototype.put;
    const listing = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementation(function refusedByFullStorage(
        this: IDBObjectStore,
        ...args: Parameters<typeof put>
      ) {
        const request = put.apply(this, args);
        if (this.name !== "worlds") return request;
        listing.mockRestore();
        const { transaction } = this;
        const full = new DOMException("", "QuotaExceededError");
        request.addEventListener("success", () => {
          transaction.abort();
          Object.defineProperty(transaction, "error", { value: full });
        });
        return request;
      });

    const next = await sessionOnIndexedDb({ origin });

    expect({
      listed: worldNames(next.session).toSorted(),
      storageError: next.session.view().storageError,
    }).toEqual({ listed: ["Second", "Third", "World 1"], storageError: null });
  });

  it("starts with a world it can store when the search for unlisted worlds fails", async () => {
    const { session, edited } = await sessionOnIndexedDb({
      storage: (stored) =>
        Object.assign(stored, {
          relistStored: () => Promise.reject(new Error("the databases can't be listed")),
        }),
    });

    session.placementsEdited(edited.place(0));
    const saved = await session.saveWorld();

    expect({ storageError: session.view().storageError, saved }).toEqual({
      storageError: null,
      saved: true,
    });
  });

  it("starts, and stores a cleared world again, when the kits can't be read, and says so once", async () => {
    const origin = new IDBFactory();
    const { session, edited, repository } = await sessionOnIndexedDb({
      origin,
      storage: (stored) =>
        Object.assign(watchingNothing(stored), {
          kits: () => Promise.reject(new Error("the kits' database is damaged")),
        }),
    });
    const id = session.view().world?.id ?? "";
    session.placementsEdited(edited.place(0));
    await vi.waitFor(() => expect(session.view().world?.placements).toBe(1));

    await deletedDatabase(origin, worldDatabaseName(id));
    await session.keepStoredWorld();

    expect(session.view()).toMatchObject({
      world: { save: "saved", placements: 1 },
      unsavedEdits: false,
      storageWarnings: [
        "Your kits can't be read here (the kits' database is damaged). Worlds open and save as usual.",
      ],
    });
    expect((await repository.read(id)).ok).toBe(true);
  });
});

async function yardAndDepot() {
  const tab = await sessionOnIndexedDb();
  const { session, edited } = tab;
  await session.newWorld("Depot");
  const depot = session.view().world?.id ?? "";
  session.placementsEdited(edited.place(0));
  await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));
  await session.newWorld("Yard");
  const yard = session.view().world?.id ?? "";
  session.placementsEdited(edited.place(1));
  session.placementsEdited(edited.place(2));
  await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));
  const columns = async (id: string): Promise<ReadonlyArray<number>> => {
    const stored = await tab.repository.read(id);
    if (!stored.ok) throw new Error("the world isn't stored");
    return placementXs(stored.value.shards).map((x) => x / BASEPLATE_LDU);
  };
  return { ...tab, depot, yard, columns };
}

const breaksOff = (): never => {
  throw new Error("the layout worker hasn't answered yet");
};

describe("a world whose opening breaks off once its contents are in the editor", () => {
  it("shows the world that was open again, and goes on saving that world's own contents", async () => {
    const { session, edited, depot, yard, columns } = await yardAndDepot();
    edited.onceSwapped = () => {
      edited.onceSwapped = () => undefined;
      breaksOff();
    };

    const opened = await session.openWorld(depot);
    const { world, readOnly, fileError } = session.view();
    session.placementsEdited(edited.place(3));
    await vi.waitFor(() => expect(session.view().unsavedEdits).toBe(false));

    expect({ opened, open: world?.id, readOnly, fileError }).toEqual({
      opened: false,
      open: yard,
      readOnly: false,
      fileError: "open failed: the layout worker hasn't answered yet",
    });
    expect(await columns(yard)).toEqual([1, 2, 3]);
    expect(await columns(depot)).toEqual([0]);
  });

  it("saves and exports nothing under the name of the world that was open when that world can't be shown again either", async () => {
    const { session, edited, repository, depot, yard, columns } = await yardAndDepot();
    edited.onceSwapped = breaksOff;

    expect(await session.openWorld(depot)).toBe(false);
    const saves = vi.spyOn(repository, "save");
    session.placementsEdited(edited.place(3));
    await session.saveWorld();

    expect(session.view()).toMatchObject({
      readOnly: true,
      storageWarnings: [
        `"Yard" couldn't be shown again after the world you opened stopped half way (the layout worker hasn't answered yet). It's stored as you left it. Reload the page to open it.`,
      ],
    });
    await expect(session.exportWorld()).rejects.toThrow("reload the page to open it again");
    expect(saves).not.toHaveBeenCalled();
    expect(await columns(yard)).toEqual([1, 2]);
    expect(await columns(depot)).toEqual([0]);
  });
});

describe("saved versions", () => {
  it("stay when another world opens between asking to delete one of them and deleting it", async () => {
    const { session, edited, repository } = await sessionOnIndexedDb();
    session.placementsEdited(edited.place(0));
    expect(await session.saveVersion("Before the show")).toBe(true);
    const id = session.view().world?.id ?? "";
    await session.newWorld("Other");
    session.placementsEdited(edited.place(0));
    expect(await session.saveVersion("Other's only copy")).toBe(true);
    const other = session.view().world?.id ?? "";
    expect(await session.openWorld(id)).toBe(true);

    const opening = session.openWorld(other);
    const removed = await session.removeVersion(id, 1);
    await opening;

    expect({
      removed,
      said: session.view().fileError,
      kept: (await repository.versions(id)).map(({ name }) => name),
      others: (await repository.versions(other)).map(({ name }) => name),
    }).toEqual({
      removed: false,
      said: "deleting the version failed: another world opened meanwhile, so it was kept",
      kept: ["Before the show"],
      others: ["Other's only copy"],
    });

    expect(await session.removeVersion(other, 1)).toBe(true);
    expect(await repository.versions(other)).toEqual([]);
    expect((await repository.versions(id)).map(({ name }) => name)).toEqual(["Before the show"]);
  });
});

describe("receiving a builder's returned work", () => {
  it("exports no builder's contribution when the open world can't be shown again", async () => {
    const { session, edited, depot } = await yardAndDepot();
    edited.onceSwapped = breaksOff;
    expect(await session.openWorld(depot)).toBe(false);

    for (const format of ["world", "kit"] as const) {
      expect(await session.exportBuilder(3, format)).toBeNull();
      expect(session.view().fileError).toContain("reload the page to open it again");
    }
  });

  it("keeps the previous world available to open when every saved version slot is used", async () => {
    const { session, repository } = await sessionOnIndexedDb();
    const header: WorldHeader = {
      ...SHOW,
      layers: [BASE_LAYER],
      groups: [{ id: 1, name: "Ada's yard", owner: 3 }],
    };
    const pack = (placements: ReadonlyArray<PlacementRecordV2>): Uint8Array => {
      const shards = worldShards(placements, []);
      return repository.packArchive({
        manifest: worldManifest(header, shards.map(shardEntry)),
        shards,
        notes: [],
        credits: "",
        imports: [],
      });
    };
    const original = { ...PLATE, group: 1 };
    const moved = { ...original, x: BASEPLATE_LDU * 2 };
    expect(await session.importWorld(pack([original]))).toBe(true);
    const id = session.view().world?.id ?? "";
    for (let n = 1; n <= 20; n++) await repository.saveVersion(id, `Version ${n}`);
    const before = await repository.read(id);
    if (!before.ok) throw new Error("the original world wasn't stored");

    expect(await session.returnBuilder(3, { name: "ada.brr.zip", bytes: pack([moved]) })).toBe(
      true,
    );

    const after = await repository.read(id);
    if (!after.ok) throw new Error("the returned world wasn't stored");
    expect(after.value.shards.flatMap((shard) => shard.placements.map((p) => p.x))).toEqual([
      moved.x,
    ]);
    const backup = session
      .view()
      .worlds.find((world) => world.name === "Show (before Ada returned work)");
    if (!backup) throw new Error("the previous world wasn't saved");
    expect(await repository.versions(id)).toHaveLength(20);
    expect(await session.openWorld(backup.id)).toBe(true);
    const restored = await repository.read(backup.id);
    if (!restored.ok) throw new Error("the previous world didn't open");
    expect(restored.value.shards).toEqual(before.value.shards);
    expect(restored.value.manifest.groups).toEqual(before.value.manifest.groups);
  });
});
