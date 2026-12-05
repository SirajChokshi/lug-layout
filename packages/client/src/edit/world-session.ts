import {
  DirtyShards,
  SavedNoteShards,
  GroupTable,
  LayerTable,
  worldPlacements,
  type AppliedEdit,
  type AppliedGroupChange,
  type PlanRegion,
  type PlanState,
  type TrackPieceAt,
  type World,
} from "@brr/domain";
import {
  BundlePartUnloaded,
  PartLibraryUnanswered,
  PartLibraryUnserved,
} from "@brr/catalog/part-library-failures";
import { ImportCancelled } from "../import/import-cancelled.ts";
import { CAMERA_FOV_DEGREES } from "@brr/render";
import { decode, issueText, type Decoded, type Issue } from "@brr/schema/decode";
import {
  BRICKLINK_XML_FILE,
  PARTS_CSV_FILE,
  PLAN_SHEET_FILE,
  REBRICKABLE_CSV_FILE,
  planManifest,
  type PlanOutputs,
  type PlanRecordV2,
} from "@brr/schema/plan";
import {
  DEFAULT_WORLD_DOCUMENT,
  IMPORT_REF_PREFIX,
  WORLD_NAME_MAX_LENGTH,
  WorldName,
  canonicalJson,
  migrateShardV1,
  noteShardEntry,
  noteShards,
  referencedImports,
  shardEntry,
  shardName,
  worldDocument,
  worldHeader,
  worldManifest,
  worldNotes,
  worldShards,
  worldShardsV1,
  type ConsistRecordV1,
  type EventRecordV2,
  type ImportedFile,
  type NoteRecordV2,
  type KitIndexEntry,
  type KitLibrary,
  type NoteShardV2,
  type PlacementRecordV1,
  type PlacementRecordV2,
  type SavedViewV1,
  type TrackRecordV1,
  type TrackRecordV2,
  type WorldDocument,
  type WorldFiles,
  type WorldHeader,
  type WorldIndexEntry,
  type WorldManifestV2,
  type WorldShardV2,
} from "@brr/schema/world";
import {
  ASSET_CACHE,
  PERSISTENCE_REQUESTS,
  PERSISTENT_STORAGE,
  IMPORT_COMPACTOR,
  WORLD_LOCKS,
  WORLD_REPOSITORY,
  WORLD_SAVES,
  WorldNotStored,
  contentSha256,
  type IAssetCache,
  type IPersistenceRequests,
  type IImportCompactor,
  type ImportCompaction,
  type IWorldLocks,
  type PersistentStorage,
  type IWorldRepository,
  type IWorldSaves,
  type LibraryImport,
  type StoredImport,
  type WorldLease,
} from "@brr/storage";
import { inject, injectable } from "inversify";
import type { IEditorCamera } from "../camera/editor-camera.ts";
import { ViewCamera } from "../camera/view-camera.ts";
import type { ICredits } from "../credits/credits-service.ts";
import type {
  CreditsView,
  ImportPartCredits,
  PartFileCredit,
  ImportedModelCredit,
} from "../credits/credits-view.ts";
import type { IBomService } from "../bom/bom-service.ts";
import type { IEventDetails } from "../event/event-details.ts";
import { NO_PLANS, planRecord, planStateOf, withPlanState } from "../plan/plan-document.ts";
import { followedPlanId, type IPlanService } from "../plan/plan-service.ts";
import type { IPlanSheetService, IPlanSheetSource } from "../plan/plan-sheet-service.ts";
import type { ILayerService } from "../layers/layer-service.ts";
import { fileImportAction, type ImportSkips } from "../outcomes/import-outcome.ts";
import type { ModelCredit } from "../scene/viewer-scene.ts";
import {
  BOM_SERVICE,
  CREDITS,
  EDITOR_CAMERA,
  EVENT_DETAILS,
  LAYER_SERVICE,
  OUTCOMES,
  PLAN_SERVICE,
  PLAN_SHEET_SERVICE,
  SHEET_SETS,
  TRADEMARK_DISCLAIMER,
} from "../tokens.ts";
import { reasonFor, settleOutcome, type Change, type Reason } from "@brr/schema/outcome";
import { reportRefused, type IOutcomes } from "../outcomes/outcome-channel.ts";
import { CHANGE, REASON, SUBJECT } from "../outcomes/outcome-codes.ts";
import type { OutcomeAction } from "../outcomes/outcome-text.ts";
import type { ISheetSets, SheetSetStore, StoredSheetSets } from "../sheets/sheet-sets.ts";
import { errorText, storageIsFull } from "./error-text.ts";
import { idleSlices, idleTime } from "./idle-time.ts";
import { exportFileName } from "./export-file-name.ts";
import { frameVariantFile, type FrameSource } from "./frame-variant.ts";
import { PLAIN_NUMBER, unusedName } from "./numbered-name.ts";
import { creditsForExport } from "./world-credits.ts";

const WORLD_ARCHIVE_EXTENSION = "brr.zip";

function sheetSetSaveFailure(error: unknown): string {
  return `saving the print sheets failed: ${errorText(error)}. They stay in this tab and are saved with the next change.`;
}
const PLAN_ARCHIVE_EXTENSION = "brrplan.zip";
function restoredWorldText(name: string): string {
  return `This browser cleared the saved copy of ${name}. It's saved again from this tab. Export a .brr.zip to keep a copy outside the browser.`;
}

const OPEN_IN_ANOTHER_TAB = "this world is open in another tab";

function keptFirstWorldNote(reason: string): string {
  return `"${FIRST_WORLD_NAME}" ${reason}, so it's still in the world list`;
}

function keptFirstWorldText(opened: string, reason: string): string {
  return `"${opened}" opened as a world of its own. ${keptFirstWorldNote(reason)}.`;
}

function importedFileStoreFailure(file: string, error: unknown): string {
  return `${file} was added, but it couldn't be stored on this device (${errorText(error)}), so this world can't reopen with it after a reload. Export the world while this tab holds it.`;
}

function modelImportFailureKey(fileName: string): string {
  return `model import ${fileName}`;
}

export type SaveState = "saved" | "saving" | "failed" | "off";

export interface WorldFileView {
  readonly id: string | null;
  readonly name: string;
  readonly placements: number;
  readonly track: number;
  readonly shards: number;
  readonly save: SaveState;
  readonly pinnedBundleVersion: string;
  readonly openMs: number;
}

export interface ExportedWorld {
  readonly fileName: string;
  readonly bytes: Uint8Array;
}

export interface WorldOpeningView {
  readonly file: string;
  readonly model: string | null;
}

export interface WorldRetryView {
  readonly file: string;
  readonly outcome: number | null;
}

export type StorageKept = "persisted" | "best-effort" | "unknown";
export type ImportCompactionView =
  | { readonly status: "waiting" | "running" }
  | ({ readonly status: "done"; readonly ms: number; readonly workMs: number } & ImportCompaction)
  | { readonly status: "failed"; readonly reason: string };

export interface WorldSessionView {
  readonly world: WorldFileView | null;
  readonly worlds: ReadonlyArray<WorldIndexEntry>;
  readonly kits: ReadonlyArray<KitIndexEntry>;
  readonly fileError: string | null;
  readonly storageError: string | null;
  readonly storageWarnings: ReadonlyArray<string>;
  readonly readOnly: boolean;
  readonly unsavedEdits: boolean;
  readonly opening: WorldOpeningView | null;
  readonly worldRetry: WorldRetryView | null;
  readonly storageKept: StorageKept;
  readonly importCompaction: ImportCompactionView;
}

export interface WorldContents {
  readonly allowThirdParty: boolean;
  readonly world: World;
  readonly refs: ReadonlyArray<string>;
  readonly track: ReadonlyArray<TrackRecordV2>;
  readonly consists: ReadonlyArray<ConsistRecordV1>;
  readonly notes: ReadonlyArray<NoteRecordV2>;
  readonly groups: GroupTable;
  readonly unresolved: ReadonlyArray<PlacementRecordV2>;
}

export interface StoredContents {
  readonly shards: ReadonlyArray<WorldShardV2>;
  readonly consists: ReadonlyArray<ConsistRecordV1>;
  readonly notes: ReadonlyArray<NoteRecordV2>;
  readonly document: WorldDocument;
  readonly plans: PlanState;
  readonly groups: GroupTable;
}

export interface ModelImportCredit {
  readonly sha256: string;
  readonly credit: ModelCredit;
  readonly parts: ImportPartCredits;
}

export interface WorldImportCredit {
  readonly sha256: string;
  readonly credit: ModelCredit;
  readonly parts: ImportPartCredits | null;
}

export interface MemberRecords {
  readonly placements: ReadonlyArray<PlacementRecordV1>;
  readonly track: ReadonlyArray<TrackRecordV1>;
  readonly placed: ReadonlyArray<ModelCredit>;
}

export interface KitContents extends MemberRecords {
  readonly imported: ReadonlyArray<ModelImportCredit>;
}

export interface PlanContents extends KitContents {
  readonly region: PlanRegion;
  readonly trainImports: ReadonlyArray<ModelImportCredit>;
}

export interface StoredPlan {
  readonly plan: PlanRecordV2;
  readonly shards: ReadonlyArray<WorldShardV2>;
}

export type PlanOpening =
  | { readonly kind: "opened" }
  | { readonly kind: "present" }
  | { readonly kind: "refused"; readonly issues: ReadonlyArray<Issue> };

export interface UnloadedCounts {
  readonly placements: number;
  readonly trackPieces: number;
  readonly trains: number;
}

export interface WorldLoadReport {
  readonly moved: string | null;
  readonly unloaded: { readonly counts: UnloadedCounts; readonly text: string } | null;
}

export interface IEditedWorld extends IPlanSheetSource {
  contents(): WorldContents;
  loadReport(): WorldLoadReport;
  placedCredits(): ReadonlyArray<ModelCredit>;
  importedCredits(): ReadonlyArray<WorldImportCredit>;
  validate(stored: StoredContents): ReadonlyArray<Issue>;
  load(stored: StoredContents): Promise<ReadonlyArray<Issue>>;
  openedWithOlderNumbers(): boolean;
  reload(stored: StoredContents): Promise<ReadonlyArray<Issue>>;
  addImportedModel(file: LibraryImport, notice: ModelImportNotice): Promise<ModelFileOutcome>;
  prepareImportedModel(file: ImportedFile): void;
  frameSource(file: ImportedFile): Promise<FrameSource>;
  planContents(planId: string): Decoded<PlanContents>;
  planTrainCount(planId: string): number;
  addPlan(plan: StoredPlan): Promise<PlanOpening>;
  selectionContents(): Decoded<KitContents>;
  holdKit(name: string, shards: ReadonlyArray<WorldShardV2>): Promise<ReadonlyArray<Issue>>;
  partsIn(shards: ReadonlyArray<WorldShardV2>): Promise<number | null>;
}

export interface IWorldFiles {
  readonly worldNameMaxLength: number;
  worldNameIssue(name: string): string | null;
  newWorld(name: string): Promise<boolean>;
  openWorld(id: string): Promise<boolean>;
  deleteWorld(id: string): Promise<boolean>;
  retrySave(): Promise<void>;
  saveWorld(): Promise<boolean>;
  exportWorld(): Promise<ExportedWorld>;
  importWorld(bytes: Uint8Array, fileName?: string): Promise<boolean>;
  retryWorldImport(): Promise<boolean>;
  exportPlan(planId: string): Promise<ExportedWorld | null>;
  openPlan(bytes: Uint8Array): Promise<boolean>;
  saveKit(name: string, library: KitLibrary): Promise<ExportedWorld | null>;
  placeKit(id: string): Promise<boolean>;
  addKitFile(bytes: Uint8Array): Promise<boolean>;
  exportKit(id: string): Promise<ExportedWorld | null>;
  removeKit(id: string): Promise<boolean>;
}

export interface IWorldSession extends IWorldFiles {
  view(): WorldSessionView;
  subscribe(listener: () => void): () => void;
  start(edited: IEditedWorld, bundleVersion: string): Promise<void>;
  placementsEdited(edit: AppliedEdit): void;
  trackEdited(lifted: ReadonlyArray<TrackPieceAt>): void;
  notesEdited(): void;
  documentEdited(): void;
  unloadedRemoved(
    placements: ReadonlyArray<Pick<PlacementRecordV2, "x" | "z">>,
    track: ReadonlyArray<TrackRecordV2>,
  ): void;
  plansEdited(plans: PlanState): void;
  groupsEdited(change: AppliedGroupChange): void;
  pollCamera(): void;
  addModelFile(file: ModelFileInput, notice: ModelImportNotice): Promise<ModelFileOutcome>;
  prepareModelFile(file: ModelFileInput): Promise<void>;
  addFrameVariant(item: string, offsetSixteenths: ArrayLike<number>): Promise<ModelFileOutcome>;
  importWorldFiles(files: ReadonlyMap<string, Uint8Array>): Promise<boolean>;
}

export interface ModelFileInput {
  readonly name: string;
  readonly bytes: Uint8Array;
}

export type ModelImportNotice = "announce" | "quiet";

export type ModelFileOutcome =
  | {
      readonly kind: "added";
      readonly item: string;
      readonly already?: boolean;
      readonly joined?: boolean;
      readonly skips?: Promise<ImportSkips>;
    }
  | {
      readonly kind: "refused";
      readonly reason: string;
      readonly retry?: ImportRetry;
      readonly cause?: Reason;
      readonly skips?: ImportSkips;
    };

export type ImportRetry = "network" | "cancelled";

function libraryFailure(error: unknown): error is PartLibraryUnanswered | PartLibraryUnserved {
  return error instanceof PartLibraryUnanswered || error instanceof PartLibraryUnserved;
}

function importRetry(error: unknown): { readonly retry?: ImportRetry } {
  if (error instanceof ImportCancelled) return { retry: "cancelled" };
  return partSourceFailed(error) ? { retry: "network" } : {};
}

function importCause(error: unknown): { readonly cause?: Reason } {
  if (!(error instanceof BundlePartUnloaded)) return {};
  const part = { kind: SUBJECT.part, id: error.part, name: error.label };
  return { cause: { code: REASON.partMeshUnloaded, subjects: [part] } };
}

class ImportedModelFailure extends Error {
  constructor(
    readonly model: string,
    cause: unknown,
  ) {
    super(`${model}: ${errorText(cause)}`, { cause });
  }
}

function libraryFailureOf(error: unknown): ImportedModelFailure | null {
  return error instanceof ImportedModelFailure && libraryFailure(error.cause) ? error : null;
}

const WORLD_FILE = "the world file";

function worldImportAction(file: string): OutcomeAction {
  return file === WORLD_FILE
    ? FILE_ACTIONS.import
    : { name: `Import ${file}`, done: "Imported world" };
}

function worldImportDetail(error: unknown): string | null {
  const failure = libraryFailureOf(error);
  return failure === null ? null : `${failure.model}: ${modelImportFailure(failure.cause)}`;
}

function worldImportFailure(file: string): (error: unknown) => string {
  return (error) => {
    const detail = worldImportDetail(error);
    return detail === null ? `import failed: ${errorText(error)}` : `Import ${file}: ${detail}`;
  };
}

function worldImportReason(error: unknown): Reason {
  const detail = worldImportDetail(error);
  return detail === null
    ? failedBecause(`import failed: ${errorText(error)}`)
    : { code: REASON.importRefused, subjects: [], detail };
}

function partSourceFailed(error: unknown): boolean {
  return libraryFailure(error) || error instanceof BundlePartUnloaded;
}

export function modelImportFailure(error: unknown): string {
  if (error instanceof ImportCancelled) return "you cancelled the import";
  if (error instanceof PartLibraryUnserved && error.busy) {
    return `${error.message}. Try again in a minute`;
  }
  return partSourceFailed(error) ? `${errorText(error)}. Try again` : errorText(error);
}

function retryText(error: unknown): string {
  if (error instanceof PartLibraryUnserved && error.busy) return " Try again in a minute.";
  return partSourceFailed(error) ? " Try again." : "";
}

export function modelImportFailureSentence(file: string, error: unknown): string {
  return `Couldn't import ${file}: ${errorText(error)}.${retryText(error)}`;
}

const FILE_ACTIONS = {
  reopen: { name: "Reopen the world", done: "Reopened" },
  "new world": { name: "New world", done: "Opened new world" },
  open: { name: "Open the world", done: "Opened" },
  delete: { name: "Delete the world", done: "Deleted world" },
  "saving the plan": { name: "Save the plan file", done: "Saved plan" },
  "opening the plan": { name: "Open the plan file", done: "Opened plan file" },
  "saving the kit": { name: "Save the kit", done: "Saved kit" },
  "placing the kit": { name: "Place the kit", done: "Holding kit" },
  "adding the kit": { name: "Add the kit file", done: "Added kit" },
  "downloading the kit": { name: "Download the kit", done: "Downloaded kit" },
  "removing the kit": { name: "Remove the kit", done: "Removed kit" },
  import: { name: "Import the world file", done: "Imported world" },
  "model import": { name: "Import the model file", done: "Imported" },
} as const satisfies Readonly<Record<string, OutcomeAction>>;

type FileActionName = keyof typeof FILE_ACTIONS;

interface OpenedReport {
  readonly changes: ReadonlyArray<Change>;
  readonly reasons: ReadonlyArray<Reason>;
  readonly noted: boolean;
}

const SAVE: OutcomeAction = { name: "Save", done: "Saved" };
const EXPORT: OutcomeAction = { name: "Export the world", done: "Exported" };

function failedBecause(detail: string): Reason {
  return { code: REASON.failed, subjects: [], detail };
}

function quotedName(name: string): string {
  return `"${name}"`;
}

function listedNames(names: ReadonlyArray<string>): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

type WorldOpening = "opened" | "reloaded";

const CAMERA_SAVE_DELAY_MS = 500;
const NOT_FOLLOWING = (): void => undefined;
const UNSEEN = Number.NaN;
const FIRST_WORLD_NAME = "World 1";
const REPLACES_UNTOUCHED_FIRST_WORLD = true;
const KEEPS_OPEN_WORLD = false;
const NOTHING_STORED: StoredContents = {
  shards: [],
  consists: [],
  notes: [],
  document: DEFAULT_WORLD_DOCUMENT,
  plans: NO_PLANS,
  groups: GroupTable.empty,
};
const UNKEPT_TAGS = "is owned by a contributor, which this editor can't keep yet";

function unusedWorldName(
  name: string,
  worlds: ReadonlyArray<Pick<WorldIndexEntry, "name">>,
): string {
  return unusedName(name, new Set(worlds.map((world) => world.name)), WORLD_NAME_MAX_LENGTH);
}

function firstFreeWorldName(worlds: ReadonlyArray<Pick<WorldIndexEntry, "name">>): string {
  const taken = new Set(worlds.map((world) => world.name));
  for (let number = 1; ; number++) {
    const name = `World ${number}`;
    if (!taken.has(name)) return name;
  }
}

export function newWorldName(
  typed: string,
  worlds: ReadonlyArray<Pick<WorldIndexEntry, "name">>,
): string {
  const trimmed = typed.trim();
  return trimmed === "" ? firstFreeWorldName(worlds) : unusedWorldName(trimmed, worlds);
}

function groupTable(document: WorldDocument): GroupTable {
  const table = GroupTable.of(document.groups, "groups");
  if (!table.ok)
    throw new Error(`a decoded world's groups are refused: ${issueText(table.issues)}`);
  return table.value;
}

function storedContents(
  manifest: WorldManifestV2,
  shards: ReadonlyArray<WorldShardV2>,
  notes: ReadonlyArray<NoteShardV2>,
): Decoded<StoredContents> {
  const plans = planStateOf(manifest);
  if (!plans.ok) return plans;
  return {
    ok: true,
    value: {
      shards,
      consists: manifest.consists ?? [],
      notes: worldNotes(notes),
      document: worldDocument(manifest),
      plans: plans.value,
      groups: groupTable(manifest),
    },
  };
}

function documentTables({ event: _event, ...tables }: WorldDocument): WorldDocument {
  return tables;
}

function persistedApartFromCamera({ view: _view, ...persisted }: WorldManifestV2): string {
  return canonicalJson(persisted);
}

function openable(
  manifest: WorldManifestV2,
  shards: ReadonlyArray<WorldShardV2>,
  notes: ReadonlyArray<NoteShardV2>,
): StoredContents {
  const stored = storedContents(manifest, shards, notes);
  if (!stored.ok) {
    throw new Error(`world "${manifest.name}" can't be opened: ${issueText(stored.issues)}`);
  }
  return stored.value;
}

function owned(record: { readonly owner?: number }): boolean {
  return record.owner !== undefined;
}

function openedLayers(document: WorldDocument): LayerTable {
  const table = LayerTable.of(document.layers, "layers");
  if (!table.ok)
    throw new Error(`a decoded world's layers are refused: ${issueText(table.issues)}`);
  return table.value.withDefaultLayers();
}

function unkeptTagIssues(shards: ReadonlyArray<WorldShardV2>): Issue[] {
  return shards.flatMap((shard) => {
    const path = `shard ${shardName(shard.superChunk)}`;
    return [
      ...shard.placements.flatMap((placement, i) =>
        owned(placement) ? [{ path: `${path}.placements.${i}`, message: UNKEPT_TAGS }] : [],
      ),
      ...shard.track.flatMap((piece, i) =>
        owned(piece) ? [{ path: `${path}.track.${i}`, message: UNKEPT_TAGS }] : [],
      ),
    ];
  });
}

function bySha256<T extends { readonly sha256: string }>(models: ReadonlyArray<T>): T[] {
  const sorted = [...models];
  sorted.sort((a, b) => (a.sha256 < b.sha256 ? -1 : a.sha256 > b.sha256 ? 1 : 0));
  return sorted;
}

function byReference(parts: ReadonlyArray<PartFileCredit>): PartFileCredit[] {
  const unique = [...new Map(parts.map((part) => [part.reference, part])).values()];
  unique.sort((a, b) => (a.reference < b.reference ? -1 : a.reference > b.reference ? 1 : 0));
  return unique;
}

interface OpenWorld {
  readonly id: string | null;
  readonly name: string;
  readonly pinnedBundleVersion: string;
  readonly openMs: number;
  readonly document: WorldDocument;
}

class ViewRecord implements SavedViewV1 {
  targetX = UNSEEN;
  targetY = UNSEEN;
  targetZ = UNSEEN;
  distance = UNSEEN;
  yaw = UNSEEN;
  pitch = UNSEEN;
}

@injectable()
export class WorldSession implements IWorldSession {
  readonly worldNameMaxLength = WORLD_NAME_MAX_LENGTH;
  private readonly listeners = new Set<() => void>();
  private state: WorldSessionView = {
    world: null,
    worlds: [],
    kits: [],
    fileError: null,
    storageError: null,
    storageWarnings: [],
    readOnly: false,
    unsavedEdits: false,
    opening: null,
    worldRetry: null,
    storageKept: "unknown",
    importCompaction: { status: "waiting" },
  };
  private edited: IEditedWorld | null = null;
  private retryOpening: (() => Promise<boolean>) | null = null;
  private bundleVersion = "";
  private readonly dirty = new DirtyShards();
  private readonly savedNotes = new SavedNoteShards();
  private current: OpenWorld | null = null;
  private cameraDirty = false;
  private consistsDirty = false;
  private notesDirty = false;
  private documentDirty = false;
  private plans: PlanState = NO_PLANS;
  private plansDirty = false;
  private readonly lastView = new ViewRecord();
  private saveScheduled = false;
  private cameraSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private cameraSaveDueMs = 0;
  private fileQueue: Promise<void> = Promise.resolve();
  private creditsView: Promise<CreditsView> | null = null;
  private lease: WorldLease | null = null;
  private stopFollowingSaves: () => void = NOT_FOLLOWING;
  private reloadQueued = false;
  private saveFailed = false;
  private lastSaveError: string | null = null;
  private actionFailure: { readonly key: string; readonly fileError: string } | null = null;
  private savePending = false;
  private worldSavesInFlight = 0;
  private savedReports = 0;
  private sheetSetWritesInFlight = 0;
  private lastSheetSetWrite: Promise<void> = Promise.resolve();
  private unstoredSheetSets: {
    readonly worldId: string;
    readonly record: StoredSheetSets;
    readonly fileError: string;
  } | null = null;
  private readonly importedFiles = new Map<string, LibraryImport>();

  constructor(
    @inject(WORLD_REPOSITORY) private readonly repository: IWorldRepository,
    @inject(WORLD_LOCKS) private readonly locks: IWorldLocks,
    @inject(WORLD_SAVES) private readonly saves: IWorldSaves,
    @inject(EDITOR_CAMERA) private readonly camera: IEditorCamera,
    @inject(CREDITS) private readonly credits: ICredits,
    @inject(TRADEMARK_DISCLAIMER) private readonly disclaimer: string,
    @inject(PLAN_SHEET_SERVICE) private readonly sheets: IPlanSheetService,
    @inject(BOM_SERVICE) private readonly boms: IBomService,
    @inject(EVENT_DETAILS) private readonly events: Pick<IEventDetails, "event" | "restore">,
    @inject(LAYER_SERVICE) private readonly layers: Pick<ILayerService, "table" | "reset">,
    @inject(SHEET_SETS) private readonly sheetSets: Pick<ISheetSets, "showWorld">,
    @inject(PERSISTENT_STORAGE) private readonly storage: PersistentStorage | null,
    @inject(PERSISTENCE_REQUESTS)
    private readonly persistence: Pick<IPersistenceRequests, "onSettled">,
    @inject(ASSET_CACHE) private readonly assets: Pick<IAssetCache, "clear">,
    @inject(IMPORT_COMPACTOR) private readonly compactor: IImportCompactor,
    @inject(PLAN_SERVICE) private readonly planService: Pick<IPlanService, "onRenamed" | "plans">,
    @inject(OUTCOMES) private readonly outcomes: IOutcomes,
  ) {}

  private reportDone(
    action: OutcomeAction,
    object: string,
    changes: ReadonlyArray<Change>,
    reasons: ReadonlyArray<Reason> = [],
    surface: "canvas" | "document" = "document",
  ): void {
    this.outcomes.report(
      { ...action, object },
      settleOutcome(changes, reasons, "refused"),
      surface,
    );
  }

  private worldSubject(): Change {
    const current = this.current;
    return {
      kind: "extension",
      code: CHANGE.opened,
      subjects: [{ kind: SUBJECT.world, id: current?.id ?? "unsaved", name: current?.name ?? "" }],
    };
  }

  private openedReport(base: ReadonlyArray<Reason> = []): OpenedReport {
    const { moved, unloaded } = this.editedWorld().loadReport();
    const reasons: Reason[] = [...base];
    const changes: Change[] = [this.worldSubject()];
    if (moved !== null) reasons.push({ code: REASON.partsMoved, subjects: [], detail: moved });
    if (unloaded !== null) {
      reasons.push({ code: REASON.partsUnloaded, subjects: [], detail: unloaded.text });
      const reason = reasons.length - 1;
      const { placements, trackPieces, trains } = unloaded.counts;
      const skipped = [
        [SUBJECT.placement, placements],
        [SUBJECT.trackPiece, trackPieces],
        [SUBJECT.train, trains],
      ] as const;
      for (const [kind, count] of skipped) {
        if (count > 0) {
          changes.push({ kind: "skipped", subject: { kind, id: "unloaded" }, count, reason });
        }
      }
    }
    return { changes, reasons, noted: reasons.length > base.length };
  }

  private reportOpened(
    action: OutcomeAction,
    object: string,
    base: ReadonlyArray<Reason>,
    quiet: "canvas" | "document" = "document",
  ): void {
    const { changes, reasons, noted } = this.openedReport(base);
    this.reportDone(action, object, changes, reasons, noted ? "document" : quiet);
  }

  private failed(action: FileActionName, fileError: string): void {
    this.update({ fileError });
    reportRefused(this.outcomes, FILE_ACTIONS[action], failedBecause(fileError), "document");
  }

  view(): WorldSessionView {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private update(patch: Partial<WorldSessionView>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  async start(edited: IEditedWorld, bundleVersion: string): Promise<void> {
    this.edited = edited;
    this.bundleVersion = bundleVersion;
    await this.openFirstWorld();
    this.persistence.onSettled(() => void this.checkStorageKept());
    void this.checkStorageKept();
    void this.compactStoredImports();
  }

  private async checkStorageKept(): Promise<void> {
    if (this.storage === null || this.state.storageError !== null) return;
    const persisted = await this.storage.persisted().catch(() => null);
    const storageKept: StorageKept =
      persisted === null ? "unknown" : persisted ? "persisted" : "best-effort";
    if (storageKept !== this.state.storageKept) this.update({ storageKept });
  }

  private async compactStoredImports(): Promise<void> {
    if (this.state.storageError !== null) return;
    await idleTime();
    const started = performance.now();
    const slices = idleSlices();
    let pausedMs = 0;
    const pause = async (): Promise<void> => {
      const paused = performance.now();
      await slices();
      pausedMs += performance.now() - paused;
    };
    this.update({ importCompaction: { status: "running" } });
    try {
      const outcome = await this.compactor.compact(pause);
      const ms = performance.now() - started;
      this.update({
        importCompaction: { status: "done", ms, workMs: ms - pausedMs, ...outcome },
      });
    } catch (error) {
      this.update({ importCompaction: { status: "failed", reason: errorText(error) } });
    }
  }

  private editedWorld(): IEditedWorld {
    if (!this.edited) throw new Error("the world session has no edited world before it starts");
    return this.edited;
  }

  private freshHeader(name: string): WorldHeader {
    return {
      name,
      bundleVersion: this.bundleVersion,
      view: new ViewCamera(CAMERA_FOV_DEGREES).savedView(),
      disclaimer: this.disclaimer,
      ...DEFAULT_WORLD_DOCUMENT,
    };
  }

  private newWorldHeader(name: string): WorldHeader {
    return { ...this.freshHeader(name), layers: [...LayerTable.defaults.layers] };
  }

  private header(current: OpenWorld): WorldHeader {
    const { consists, groups, allowThirdParty } = this.editedWorld().contents();
    const event = this.events.event();
    const {
      groups: _opened,
      allowThirdParty: _stored,
      ...document
    } = worldDocument(current.document);
    return {
      name: current.name,
      bundleVersion: this.bundleVersion,
      view: this.camera.savedView(),
      disclaimer: this.disclaimer,
      ...(consists.length > 0 ? { consists: [...consists] } : {}),
      ...withPlanState({ ...document, layers: [...this.layers.table().layers] }, this.plans),
      ...(event === null ? {} : { event }),
      ...(groups.groups.length > 0 ? { groups: [...groups.groups] } : {}),
      ...(allowThirdParty ? { allowThirdParty: true } : {}),
    };
  }

  private inFileQueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.fileQueue.then(task);
    this.fileQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  placementsEdited(edit: AppliedEdit): void {
    for (const change of edit.changes) {
      if (change.from) this.dirty.touch(change.from.x, change.from.z);
      if (change.to) this.dirty.touch(change.to.x, change.to.z);
    }
    if (edit.consists.length > 0) this.consistsDirty = true;
    this.scheduleSave();
  }

  trackEdited(lifted: ReadonlyArray<TrackPieceAt>): void {
    this.dirty.touchTrackPieces(lifted);
    this.dirty.touchTrack(this.editedWorld().contents().track);
    this.scheduleSave();
  }

  notesEdited(): void {
    this.notesDirty = true;
    this.scheduleSave();
  }

  documentEdited(): void {
    if (this.state.readOnly) return;
    this.documentDirty = true;
    this.scheduleSave();
  }

  unloadedRemoved(
    placements: ReadonlyArray<Pick<PlacementRecordV2, "x" | "z">>,
    track: ReadonlyArray<TrackRecordV2>,
  ): void {
    if (this.state.readOnly) return;
    for (const { x, z } of placements) this.dirty.touch(x, z);
    this.dirty.touchTrack(track);
    this.dirty.touchTrack(this.editedWorld().contents().track);
    this.documentDirty = true;
    this.scheduleSave();
  }

  plansEdited(plans: PlanState): void {
    this.plans = plans;
    if (this.state.readOnly) return;
    this.plansDirty = true;
    this.scheduleSave();
  }

  groupsEdited(change: AppliedGroupChange): void {
    for (const { member } of change.placements) {
      const handle = member.handle;
      if (handle?.live) this.dirty.touch(handle.x, handle.z);
    }
    const track = this.editedWorld().contents().track;
    this.dirty.touchTrack(change.pieces.flatMap(({ member }) => track[member] ?? []));
    this.documentDirty = true;
    this.scheduleSave();
  }

  private unsavedContent(): boolean {
    return (
      this.dirty.size > 0 ||
      this.consistsDirty ||
      this.notesDirty ||
      this.documentDirty ||
      this.plansDirty
    );
  }

  private scheduleSave(): void {
    this.syncUnsaved();
    if (this.saveScheduled) return;
    this.saveScheduled = true;
    setTimeout(() => {
      this.saveScheduled = false;
      void this.inFileQueue(() => this.saveNow());
    }, 0);
  }

  pollCamera(): void {
    if (this.camera.matchesView(this.lastView)) return;
    this.camera.copyView(this.lastView);
    if (this.current !== null) this.cameraMoved();
  }

  private cameraMoved(): void {
    this.cameraDirty = true;
    this.cameraSaveDueMs = performance.now() + CAMERA_SAVE_DELAY_MS;
    if (this.cameraSaveTimer === null) {
      this.cameraSaveTimer = setTimeout(this.saveSettledCamera, CAMERA_SAVE_DELAY_MS);
    }
  }

  private readonly saveSettledCamera = (): void => {
    const remainingMs = this.cameraSaveDueMs - performance.now();
    if (remainingMs > 0) {
      this.cameraSaveTimer = setTimeout(this.saveSettledCamera, remainingMs);
      return;
    }
    this.cameraSaveTimer = null;
    void this.inFileQueue(() => this.saveNow());
  };

  private async withRoomToStore<T>(store: () => Promise<T>): Promise<T> {
    try {
      return await store();
    } catch (error) {
      if (!storageIsFull(error)) throw error;
      await this.assets.clear().catch(() => undefined);
      return store();
    }
  }

  private canSave(): boolean {
    return (
      this.current !== null &&
      this.current.id !== null &&
      this.state.storageError === null &&
      !this.state.readOnly
    );
  }

  private async saveNow(): Promise<void> {
    const current = this.current;
    if (!current || current.id === null || !this.canSave()) return;
    if (!this.unsavedContent() && !this.cameraDirty) return;
    const contents = this.editedWorld().contents();
    const change = this.dirty.take(
      contents.world,
      contents.refs,
      contents.track,
      contents.unresolved,
    );
    const notesWereDirty = this.notesDirty;
    const noteChange = notesWereDirty
      ? this.savedNotes.change(contents.notes)
      : { put: [], drop: [] };
    const cameraWasDirty = this.cameraDirty;
    const consistsWereDirty = this.consistsDirty;
    const documentWasDirty = this.documentDirty;
    const plansWereDirty = this.plansDirty;
    this.cameraDirty = false;
    this.consistsDirty = false;
    this.notesDirty = false;
    this.documentDirty = false;
    this.plansDirty = false;
    this.setWorldView(current, { save: "saving" });
    let landed: "stored" | "restored" | null = null;
    this.worldSavesInFlight += 1;
    try {
      let restored = false;
      const { id } = current;
      const worldChange = {
        header: this.header(current),
        put: change.put,
        drop: change.drop,
        putNotes: noteChange.put,
        dropNotes: noteChange.drop,
      };
      const summary = await this.withRoomToStore(() => this.repository.save(id, worldChange)).catch(
        async (error: unknown) => {
          if (!(error instanceof WorldNotStored)) throw error;
          restored = true;
          return this.restoreClearedWorld(current, id);
        },
      );
      this.savedNotes.accept(noteChange);
      void this.checkStorageKept();
      const rewritten =
        change.put.length + change.drop.length + noteChange.put.length + noteChange.drop.length;
      if (rewritten > 0 || consistsWereDirty || documentWasDirty || plansWereDirty) {
        this.saves.announce(current.id);
      }
      this.current = { ...current, pinnedBundleVersion: this.bundleVersion };
      const unsaved = this.unsavedContent() || this.cameraDirty;
      this.setWorldView(this.current, {
        save: unsaved ? "saving" : this.unstoredSheetSets === null ? "saved" : "failed",
        placements: summary.placements,
        track: summary.track,
        shards: summary.shards,
      });
      this.update({
        worlds: this.state.worlds.map((item) => (item.id === summary.id ? summary : item)),
        ...(this.saveFailed ? { fileError: null } : {}),
        ...(restored ? { fileError: restoredWorldText(current.name) } : {}),
      });
      this.saveFailed = false;
      this.lastSaveError = null;
      this.syncUnsaved();
      landed = restored ? "restored" : "stored";
    } catch (error) {
      this.dirty.restore(change);
      this.cameraDirty ||= cameraWasDirty;
      this.consistsDirty ||= consistsWereDirty;
      this.notesDirty ||= notesWereDirty;
      this.documentDirty ||= documentWasDirty;
      this.plansDirty ||= plansWereDirty;
      this.saveFailed = true;
      this.lastSaveError = errorText(error);
      this.syncUnsaved();
      this.setWorldView(current, { save: "failed" });
      const fileError = `saving failed: ${errorText(error)}. The edits stay in this tab and are saved with the next change.`;
      this.update({ fileError });
      this.reportSavePending(fileError);
    } finally {
      this.worldSavesInFlight -= 1;
    }
    if (landed === "restored") this.reportRestored(current.name);
    else if (landed === "stored") this.reportSavedOnceStored();
  }

  private syncUnsaved(): void {
    const unsavedEdits = this.unsavedContent() || this.unstoredContent() || this.sheetSetsUnsaved();
    if (unsavedEdits !== this.state.unsavedEdits) this.update({ unsavedEdits });
  }

  retrySave(): Promise<void> {
    return this.inFileQueue(async () => {
      const reported = this.savedReports;
      await this.saveNow();
      await this.storeUnstoredSheetSets();
      if (this.allStored() && this.savedReports === reported) this.reportSaved();
    });
  }

  private allStored(): boolean {
    return (
      !this.saveFailed &&
      this.worldSavesInFlight === 0 &&
      !this.unsavedContent() &&
      this.unstoredSheetSets === null &&
      this.sheetSetWritesInFlight === 0
    );
  }

  private async storeUnstoredSheetSets(): Promise<void> {
    await this.lastSheetSetWrite;
    const unstored = this.unstoredSheetSets;
    if (unstored !== null && unstored.worldId === this.current?.id) {
      await this.storeSheetSets(unstored.worldId, unstored.record);
    }
  }

  saveWorld(): Promise<boolean> {
    return this.inFileQueue(async () => {
      if (this.state.storageError !== null) {
        reportRefused(this.outcomes, SAVE, reasonFor(REASON.storageUnavailable), "document");
        return false;
      }
      if (this.state.readOnly) {
        reportRefused(this.outcomes, SAVE, reasonFor(REASON.readOnly), "document");
        return false;
      }
      const reported = this.savedReports;
      await this.saveNow();
      if (this.saveFailed) return false;
      await this.storeUnstoredSheetSets();
      if (this.unstoredSheetSets !== null) return false;
      if (this.savedReports === reported) this.reportSaved();
      return true;
    });
  }

  private reportSavePending(fileError: string): void {
    this.savePending = true;
    reportRefused(this.outcomes, SAVE, failedBecause(fileError), "document");
  }

  private reportSavedOnceStored(): void {
    if (this.savePending && this.allStored()) this.reportSaved();
  }

  private reportSaved(): void {
    this.savePending = false;
    this.savedReports += 1;
    this.reportDone(
      SAVE,
      `${quotedName(this.current?.name ?? "")} in this browser`,
      [this.worldSubject()],
      [reasonFor(REASON.savesItself)],
    );
  }

  private reportRestored(name: string): void {
    this.savePending = false;
    this.reportDone(
      SAVE,
      `${quotedName(name)} in this browser again`,
      [this.worldSubject()],
      [{ code: REASON.explained, subjects: [], detail: restoredWorldText(name) }],
    );
  }

  private unstoredContent(): boolean {
    if (this.state.storageError === null) return false;
    const { world, notes } = this.editedWorld().contents();
    return world.size > 0 || notes.length > 0 || this.plans.regions.length > 0;
  }

  private setWorldView(current: OpenWorld, patch: Partial<WorldFileView>): void {
    const previous = this.state.world?.id === current.id ? this.state.world : null;
    this.update({
      world: {
        id: current.id,
        name: current.name,
        placements: previous?.placements ?? 0,
        track: previous?.track ?? 0,
        shards: previous?.shards ?? 0,
        save: previous?.save ?? "saved",
        pinnedBundleVersion: current.pinnedBundleVersion,
        openMs: current.openMs,
        ...patch,
      },
    });
  }

  private async refreshWorlds(): Promise<void> {
    if (this.state.storageError !== null) return;
    this.update({ worlds: await this.repository.list(), kits: await this.repository.kits() });
  }

  private async openFirstWorld(): Promise<void> {
    let worlds: ReadonlyArray<WorldIndexEntry>;
    try {
      worlds = await this.repository.list();
    } catch (error) {
      await this.startWithoutStorage(errorText(error));
      return;
    }
    const [latest] = worlds;
    try {
      if (latest) await this.openStored(latest.id);
      else await this.createWorld(FIRST_WORLD_NAME);
    } catch (error) {
      try {
        await this.createWorld(newWorldName("", worlds));
      } catch (fallback) {
        await this.startWithoutStorage(errorText(fallback));
        return;
      }
      this.failed("open", `opening "${latest?.name ?? ""}" failed: ${errorText(error)}`);
      await this.refreshWorlds();
      return;
    }
    const reopened = this.openedReport([reasonFor(REASON.historyAfterLoad)]);
    if (latest && (latest.placements + latest.track > 0 || reopened.noted)) {
      this.reportDone(
        FILE_ACTIONS.reopen,
        quotedName(latest.name),
        reopened.changes,
        reopened.reasons,
        reopened.noted ? "document" : "canvas",
      );
    }
    await this.refreshWorlds();
  }

  private async startWithoutStorage(reason: string): Promise<void> {
    const current: OpenWorld = {
      id: null,
      name: FIRST_WORLD_NAME,
      pinnedBundleVersion: this.bundleVersion,
      openMs: 0,
      document: DEFAULT_WORLD_DOCUMENT,
    };
    await this.loadEditedWorld(current.name, NOTHING_STORED, "opened");
    this.restoreView(null);
    this.finishOpen(current, [], null, NOTHING_STORED.plans);
    this.setWorldView(current, { placements: 0, shards: 0, save: "off" });
    this.update({ storageError: reason, worlds: [] });
  }

  private async takeLease(id: string): Promise<void> {
    this.lease?.release();
    this.stopFollowingSaves();
    this.stopFollowingSaves = NOT_FOLLOWING;
    const lease = await this.locks.hold(id);
    this.lease = lease;
    this.update({ readOnly: !lease.exclusive });
    if (lease.exclusive) return;
    this.stopFollowingSaves = this.saves.listen(id, () => this.otherTabSaved(id, lease));
    void lease.whenExclusive.then(() =>
      this.fileAction("reopen", async () => {
        if (this.lease !== lease) return;
        this.stopFollowingSaves();
        this.stopFollowingSaves = NOT_FOLLOWING;
        try {
          await this.loadWorld(id);
          this.update({ readOnly: false });
          this.reportOpened(
            FILE_ACTIONS.reopen,
            quotedName(this.current?.name ?? ""),
            [reasonFor(REASON.otherTabLetGo)],
            "canvas",
          );
        } catch (error) {
          const name = this.current?.name ?? "";
          lease.release();
          this.lease = null;
          this.update({ readOnly: false });
          await this.openLatestOrNew();
          this.failed(
            "reopen",
            `"${name}" can't be reopened after the other tab let it go: ${errorText(error)}`,
          );
        }
        await this.refreshWorlds();
      }),
    );
  }

  private otherTabSaved(id: string, lease: WorldLease): void {
    if (this.reloadQueued) return;
    this.reloadQueued = true;
    void this.fileAction(
      "reopen",
      async () => {
        this.reloadQueued = false;
        if (this.lease !== lease || !this.state.readOnly) return;
        await this.loadWorld(id, "reloaded");
      },
      true,
      false,
    );
  }

  private async openLatestOrNew(): Promise<void> {
    const [next] = await this.repository.list();
    if (next) await this.openStored(next.id);
    else await this.createWorld(FIRST_WORLD_NAME);
  }

  private async openStored(id: string): Promise<void> {
    await this.takeLease(id);
    await this.loadWorld(id);
  }

  private restoreView(savedView: SavedViewV1 | null): void {
    this.camera.restoreView(savedView);
    this.camera.copyView(this.lastView);
  }

  private finishOpen(
    current: OpenWorld,
    notes: ReadonlyArray<NoteShardV2>,
    event: EventRecordV2 | null,
    plans: PlanState,
  ): void {
    this.events.restore(event);
    this.current = current;
    this.plans = plans;
    this.sheetSets.showWorld(current.id === null ? null : this.sheetSetStore(current.id));
    this.dirty.clear();
    this.savedNotes.reset(notes);
    this.cameraDirty = false;
    this.consistsDirty = false;
    this.notesDirty = false;
    this.documentDirty = false;
    this.plansDirty = false;
    this.saveFailed = false;
    this.lastSaveError = null;
    this.unstoredSheetSets = null;
    this.savePending = false;
    this.update({ fileError: null, storageWarnings: [] });
    this.syncUnsaved();
  }

  private warnWhileOpen(warning: string): void {
    if (this.state.storageWarnings.includes(warning)) return;
    this.update({ storageWarnings: [...this.state.storageWarnings, warning] });
  }

  private sheetSetStore(id: string): SheetSetStore {
    return {
      load: () => this.repository.sheetSets(id),
      save: (record) => {
        if (this.state.readOnly || this.current?.id !== id) return;
        void this.storeSheetSets(id, record);
      },
    };
  }

  private async storeSheetSets(worldId: string, record: StoredSheetSets): Promise<void> {
    const put = (): Promise<void> =>
      this.withRoomToStore(() => this.repository.putSheetSets(worldId, record));
    const write = this.sheetSetWritesInFlight === 0 ? put() : this.lastSheetSetWrite.then(put);
    this.lastSheetSetWrite = write.catch(() => undefined);
    this.sheetSetWritesInFlight += 1;
    this.syncUnsaved();
    try {
      await write;
      this.saves.announce(worldId);
      if (this.unstoredSheetSets?.worldId === worldId) this.sheetSetsStored(this.unstoredSheetSets);
    } catch (error) {
      if (this.current?.id === worldId) this.sheetSetsUnstored(worldId, record, error);
    } finally {
      this.sheetSetWritesInFlight -= 1;
      this.syncUnsaved();
      this.reportSavedOnceStored();
    }
  }

  private sheetSetsUnstored(worldId: string, record: StoredSheetSets, error: unknown): void {
    const fileError = sheetSetSaveFailure(error);
    this.unstoredSheetSets = { worldId, record, fileError };
    if (this.current) this.setWorldView(this.current, { save: "failed" });
    this.update({ fileError });
    this.reportSavePending(fileError);
  }

  private sheetSetsStored(unstored: { readonly fileError: string }): void {
    this.unstoredSheetSets = null;
    if (this.state.fileError === unstored.fileError) this.update({ fileError: null });
    if (this.current && !this.saveFailed && this.state.world?.save === "failed") {
      this.setWorldView(this.current, { save: this.unsavedContent() ? "saving" : "saved" });
    }
  }

  private sheetSetsUnsaved(): boolean {
    return this.sheetSetWritesInFlight > 0 || this.unstoredSheetSets !== null;
  }

  private async createWorld(name: string): Promise<void> {
    const started = performance.now();
    const summary = await this.repository.create(this.newWorldHeader(name), [], []);
    await this.takeLease(summary.id);
    const current: OpenWorld = {
      id: summary.id,
      name,
      pinnedBundleVersion: this.bundleVersion,
      openMs: performance.now() - started,
      document: DEFAULT_WORLD_DOCUMENT,
    };
    await this.loadEditedWorld(name, NOTHING_STORED, "opened");
    this.restoreView(null);
    this.finishOpen(current, [], null, NOTHING_STORED.plans);
    this.setWorldView(current, { placements: 0, shards: 0, save: "saved" });
  }

  private async loadEditedWorld(
    name: string,
    stored: StoredContents,
    opening: WorldOpening,
  ): Promise<void> {
    const unkept = unkeptTagIssues(stored.shards);
    if (unkept.length > 0) throw new Error(`world "${name}" can't be opened: ${issueText(unkept)}`);
    const edited = this.editedWorld();
    const issues = await (opening === "opened" ? edited.load(stored) : edited.reload(stored));
    if (issues.length > 0) {
      throw new Error(`world "${name}" can't be opened: ${issueText(issues)}`);
    }
    this.layers.reset(openedLayers(stored.document));
  }

  private async loadShards(
    id: string | null,
    stored: Omit<WorldFiles, "imports">,
    contents: StoredContents,
    started: number,
    opening: WorldOpening,
  ): Promise<void> {
    const { manifest, notes } = stored;
    await this.loadEditedWorld(manifest.name, contents, opening);
    const opened: OpenWorld = {
      id,
      name: manifest.name,
      pinnedBundleVersion: manifest.bundleVersion,
      openMs: performance.now() - started,
      document: documentTables(worldDocument(manifest)),
    };
    if (opening === "opened") this.restoreView(manifest.view);
    this.finishOpen(opened, notes, manifest.event ?? null, contents.plans);
    this.setWorldView(opened, {
      placements: manifest.placements,
      track: manifest.track,
      shards: manifest.shards.length,
      save: id === null ? "off" : "saved",
    });
    if (this.canSave() && this.editedWorld().openedWithOlderNumbers()) {
      this.dirty.touchShards(manifest.shards.map((entry) => entry.superChunk));
      this.consistsDirty = true;
      this.scheduleSave();
    }
  }

  private async loadWorld(id: string, opening: WorldOpening = "opened"): Promise<void> {
    const started = performance.now();
    const stored = await this.repository.read(id);
    if (!stored.ok) throw new Error(`world ${id} can't be read: ${issueText(stored.issues)}`);
    const { manifest, shards, notes } = stored.value;
    const contents = openable(manifest, shards, notes);
    const numbered = await this.ensureImports(contents, (sha256) =>
      this.repository.importedFile(sha256),
    );
    await this.loadShards(id, stored.value, contents, started, opening);
    if (opening === "opened") await this.storeNumbers(numbered, manifest.name);
  }

  private async ensureImports(
    stored: Pick<StoredContents, "shards" | "consists">,
    fileOf: (sha256: string) => Promise<StoredImport | undefined>,
  ): Promise<ReadonlyArray<LibraryImport>> {
    const numbered: LibraryImport[] = [];
    for (const sha256 of referencedImports(stored.shards, stored.consists)) {
      const found = this.importedFiles.get(sha256) ?? (await fileOf(sha256));
      if (!found) {
        throw new Error(`it places an imported file (sha256 ${sha256}) that isn't stored here`);
      }
      const file = await this.numberedImport(found);
      const opening = this.state.opening;
      if (opening !== null) this.update({ opening: { ...opening, model: file.name } });
      const added = await this.editedWorld()
        .addImportedModel(file, "quiet")
        .catch((error: unknown) => {
          throw new ImportedModelFailure(file.name, error);
        });
      if (added.kind === "refused") {
        throw new Error(`the imported file ${file.name} can't be placed any more`);
      }
      this.importedFiles.set(sha256, file);
      if (found.number === undefined) numbered.push(file);
    }
    return numbered;
  }

  private async numberedImport(file: StoredImport): Promise<LibraryImport> {
    const known = this.importedFiles.get(file.sha256);
    if (known) return known;
    const { sha256, name, bytes } = file;
    if (file.number !== undefined) return { sha256, name, bytes, number: file.number };
    const stored =
      this.state.storageError === null ? await this.repository.importNumbers(name) : [];
    const taken = new Set(stored);
    for (const other of this.importedFiles.values()) {
      if (other.name === name) taken.add(other.number);
    }
    let number = PLAIN_NUMBER;
    while (taken.has(number)) number++;
    return { sha256, name, bytes, number };
  }

  private async storeNumbers(
    numbered: ReadonlyArray<LibraryImport>,
    opened: string,
  ): Promise<void> {
    if (this.state.storageError !== null) return;
    try {
      await this.repository.putImportedFiles(numbered);
    } catch (error) {
      const fileError = `"${opened}" opened, but the names of its model files couldn't be stored on this device (${errorText(error)})`;
      this.update({ fileError });
      this.warnWhileOpen(fileError);
      reportRefused(this.outcomes, SAVE, failedBecause(fileError), "document");
    }
  }

  private async restoreClearedWorld(current: OpenWorld, id: string) {
    const contents = this.editedWorld().contents();
    const shards = worldShards(worldPlacements(contents.world, contents.refs), contents.track);
    await this.repository.putImportedFiles(
      this.loadedImports(shards, contents.consists).map((file) => this.libraryImport(file)),
    );
    return this.repository.restore(id, this.header(current), shards, noteShards(contents.notes));
  }

  private libraryImport(file: ImportedFile): LibraryImport {
    const listed = this.importedFiles.get(file.sha256);
    if (!listed) throw new Error(`the imported file ${file.name} wasn't added to the library`);
    return listed;
  }

  private unsavedRefusal(action: FileActionName): string | null {
    if (
      this.state.storageError !== null ||
      (this.dirty.size === 0 && !this.notesDirty && !this.documentDirty && !this.plansDirty)
    ) {
      return null;
    }
    const reason = this.lastSaveError === null ? "" : ` (saving failed: ${this.lastSaveError})`;
    return `${action} refused: "${this.current?.name ?? ""}" has unsaved edits${reason}. Retry the save, or export the world first.`;
  }

  private fileAction(
    action: FileActionName,
    task: () => Promise<void>,
    keepsCurrentEdits = false,
    savesFirst = true,
    failureText: (error: unknown) => string = (error) => `${action} failed: ${errorText(error)}`,
    failureKey: string = action,
    outcomeAction: OutcomeAction = FILE_ACTIONS[action],
    outcomeReason: (error: unknown) => Reason = (error) => failedBecause(failureText(error)),
  ): Promise<boolean> {
    return this.inFileQueue(async () => {
      if (savesFirst) await this.saveNow();
      const refusal = keepsCurrentEdits ? null : this.unsavedRefusal(action);
      if (refusal !== null) {
        this.update({ fileError: refusal });
        reportRefused(
          this.outcomes,
          outcomeAction,
          { code: REASON.explained, subjects: [], detail: refusal },
          "document",
        );
        return false;
      }
      try {
        await task();
        this.clearOwnFailure(failureKey);
        return true;
      } catch (error) {
        const fileError = failureText(error);
        this.actionFailure = { key: failureKey, fileError };
        this.update({ fileError });
        reportRefused(this.outcomes, outcomeAction, outcomeReason(error), "document");
        return false;
      }
    });
  }

  private clearOwnFailure(key: string): void {
    const failure = this.actionFailure;
    if (failure?.key !== key) return;
    this.actionFailure = null;
    if (this.state.fileError === failure.fileError) this.update({ fileError: null });
  }

  worldNameIssue(name: string): string | null {
    const trimmed = name.trim();
    if (trimmed === "") return null;
    const checked = decode(WorldName, trimmed, "name");
    return checked.ok ? null : checked.issues.map((issue) => issue.message).join("; ");
  }

  newWorld(name: string): Promise<boolean> {
    return this.fileAction("new world", async () => {
      if (this.state.storageError !== null) throw new Error("storage is unavailable");
      const issue = this.worldNameIssue(name);
      if (issue !== null) throw new Error(`the name ${issue}`);
      const created = newWorldName(name, await this.repository.list());
      await this.createWorld(created);
      await this.refreshWorlds();
      this.reportDone(FILE_ACTIONS["new world"], quotedName(created), [this.worldSubject()]);
    });
  }

  openWorld(id: string): Promise<boolean> {
    return this.fileAction("open", async () => {
      if (this.state.storageError !== null || this.current?.id === id) return;
      await this.openStored(id);
      await this.refreshWorlds();
      this.reportOpened(FILE_ACTIONS.open, quotedName(this.current?.name ?? ""), [
        reasonFor(REASON.historyPerWorld),
      ]);
    });
  }

  deleteWorld(id: string): Promise<boolean> {
    return this.fileAction(
      "delete",
      async () => {
        if (this.state.storageError !== null) throw new Error("storage is unavailable");
        await this.lastSheetSetWrite;
        const current = this.current?.id === id;
        const name = this.state.worlds.find((world) => world.id === id)?.name ?? "";
        if (current) {
          const lease = this.lease;
          if (this.state.readOnly || !lease?.exclusive) throw new Error(OPEN_IN_ANOTHER_TAB);
          await this.repository.remove(id);
          lease.release();
          this.lease = null;
          await this.openLatestOrNew();
        } else if (!(await this.removeUnopened(id))) {
          throw new Error(OPEN_IN_ANOTHER_TAB);
        }
        await this.refreshWorlds();
        const removed: Change = { kind: "removed", subject: { kind: SUBJECT.world, id, name } };
        if (!current) {
          this.reportDone(FILE_ACTIONS.delete, quotedName(name), [removed]);
          return;
        }
        const next = this.openedReport();
        this.reportDone(
          FILE_ACTIONS.delete,
          `${quotedName(name)} and opened ${quotedName(this.current?.name ?? "")}`,
          [removed, ...next.changes],
          next.reasons,
        );
      },
      true,
    );
  }

  private async removeUnopened(id: string): Promise<boolean> {
    const lease = await this.locks.hold(id);
    try {
      if (!lease.exclusive) return false;
      await this.repository.remove(id);
      return true;
    } finally {
      lease.release();
    }
  }

  async exportWorld(): Promise<ExportedWorld> {
    try {
      const exported = await this.packWorld();
      const name = this.current?.name ?? "";
      this.reportDone(EXPORT, `${quotedName(name)} to ${exported.fileName}`, [
        { kind: "added", subject: { kind: SUBJECT.file, id: exported.fileName } },
      ]);
      return exported;
    } catch (error) {
      reportRefused(this.outcomes, EXPORT, failedBecause(errorText(error)), "document");
      throw error;
    }
  }

  private packWorld(): Promise<ExportedWorld> {
    return this.inFileQueue(async () => {
      await this.saveNow();
      void this.checkStorageKept();
      const current = this.current;
      if (!current) throw new Error("no world is open");
      const edited = this.editedWorld();
      const imported = this.importedModelCredits(edited.importedCredits());
      const credits = this.credits.exportText(
        creditsForExport(await this.loadCredits(), edited.placedCredits(), imported),
      );
      const { contents, shards, notes, manifest } = this.persisted(current);
      return {
        fileName: exportFileName(current.name, [], WORLD_ARCHIVE_EXTENSION),
        bytes: this.repository.packArchive({
          manifest,
          shards,
          notes,
          credits,
          imports: this.loadedImports(shards, contents.consists),
        }),
      };
    });
  }

  private persisted(current: OpenWorld) {
    const contents = this.editedWorld().contents();
    const shards = worldShards(
      [...worldPlacements(contents.world, contents.refs), ...contents.unresolved],
      contents.track,
    );
    const notes = noteShards(contents.notes);
    const manifest = worldManifest(
      this.header(current),
      shards.map(shardEntry),
      notes.map(noteShardEntry),
    );
    return { contents, shards, notes, manifest };
  }

  private loadedImports(
    shards: ReadonlyArray<WorldShardV2>,
    consists: ReadonlyArray<ConsistRecordV1>,
  ): ImportedFile[] {
    return [...referencedImports(shards, consists)].map((sha256) => this.loadedImport(sha256));
  }

  private loadedImport(sha256: string): ImportedFile {
    const file = this.importedFiles.get(sha256);
    if (!file) throw new Error(`the imported file with sha256 ${sha256} isn't loaded`);
    return file;
  }

  private importedModelCredits(
    models: ReadonlyArray<WorldImportCredit>,
  ): ReadonlyArray<ImportedModelCredit> {
    const unique = new Map(bySha256(models).map((model) => [model.sha256, model]));
    return [...unique.values()].map((model) => ({
      name: this.loadedImport(model.sha256).name,
      sha256: model.sha256,
      authors: [...new Set(model.credit.sections.map((section) => section.author))],
      licenses: [...new Set(model.credit.sections.flatMap((section) => section.license ?? []))],
      parts:
        model.parts === null
          ? null
          : { custom: byReference(model.parts.custom), library: byReference(model.parts.library) },
    }));
  }

  importWorld(bytes: Uint8Array, fileName: string = WORLD_FILE): Promise<boolean> {
    return this.importArchive(
      () => this.repository.readArchive(bytes),
      fileName,
      REPLACES_UNTOUCHED_FIRST_WORLD,
    );
  }

  importWorldFiles(files: ReadonlyMap<string, Uint8Array>): Promise<boolean> {
    return this.importArchive(
      () => this.repository.readWorldFiles(files),
      WORLD_FILE,
      KEEPS_OPEN_WORLD,
    );
  }

  retryWorldImport(): Promise<boolean> {
    const retry = this.retryOpening;
    if (retry === null) return Promise.resolve(false);
    this.retryOpening = null;
    this.update({ worldRetry: null });
    return retry();
  }

  async exportPlan(planId: string): Promise<ExportedWorld | null> {
    let followed: string | null = planId;
    let name = this.planService.plans().find((plan) => plan.id === planId)?.name ?? planId;
    const unfollow = this.planService.onRenamed((renames) => {
      if (followed === null) return;
      name = renames.dropped.get(followed)?.name ?? name;
      followed = followedPlanId(followed, renames);
    });
    let exported: ExportedWorld | null = null;
    try {
      await this.fileAction(
        "saving the plan",
        async () => {
          if (followed === null) throw new Error(`"${name}" is no longer open`);
          const packed = await this.packPlan(followed);
          exported = packed;
          this.update({ fileError: null });
          this.reportPlanSaved(followed, packed.fileName);
        },
        true,
      );
    } finally {
      unfollow();
    }
    return exported;
  }

  private reportPlanSaved(planId: string, fileName: string): void {
    const plan = this.plans.regions.find((region) => region.id === planId);
    const trains = this.editedWorld().planTrainCount(planId);
    const tableTypes = this.plans.tableTypes.length;
    const event = this.events.event() !== null;
    const leftOut = [
      ...(trains > 0 ? [`${trains} ${trains === 1 ? "train" : "trains"}`] : []),
      ...(event ? ["the event details"] : []),
      ...(tableTypes > 0 ? [`${tableTypes} table ${tableTypes === 1 ? "type" : "types"}`] : []),
    ];
    const skipped: Change[] = [
      ...(trains > 0
        ? [
            {
              kind: "skipped",
              subject: { kind: SUBJECT.train, id: "trains" },
              count: trains,
              reason: 0,
            } as const,
          ]
        : []),
      ...(tableTypes > 0
        ? [
            {
              kind: "skipped",
              subject: { kind: SUBJECT.tableType, id: "table-types" },
              count: tableTypes,
              reason: 0,
            } as const,
          ]
        : []),
    ];
    const reasons: Reason[] =
      leftOut.length === 0
        ? []
        : [
            {
              code: REASON.planFileLeavesOut,
              subjects: [],
              detail: `it leaves out ${listedNames(leftOut)}`,
            },
          ];
    this.reportDone(
      FILE_ACTIONS["saving the plan"],
      `${quotedName(plan?.name ?? "")} to ${fileName}`,
      [{ kind: "added", subject: { kind: SUBJECT.file, id: fileName } }, ...skipped],
      reasons,
    );
  }

  private async planOutputs(planId: string): Promise<PlanOutputs> {
    const edited = this.editedWorld();
    const sheet = this.sheets.printable(edited, planId);
    const { files } = await this.boms.billOfMaterials(edited, { kind: "plan", planId });
    return {
      [PLAN_SHEET_FILE]: sheet,
      [PARTS_CSV_FILE]: files.plainCsv,
      [BRICKLINK_XML_FILE]: files.brickLinkXml,
      [REBRICKABLE_CSV_FILE]: files.rebrickableCsv,
    };
  }

  private async packPlan(planId: string): Promise<ExportedWorld> {
    const read = this.editedWorld().planContents(planId);
    if (!read.ok) throw new Error(issueText(read.issues));
    const [loadedCredits, outputs] = await Promise.all([
      this.loadCredits(),
      this.planOutputs(planId),
    ]);
    const { region, placements, track, placed, imported, trainImports } = read.value;
    const files = bySha256(imported).map((model) => this.loadedImport(model.sha256));
    const credited = this.importedModelCredits([...imported, ...trainImports]);
    const credits = this.credits.exportText(creditsForExport(loadedCredits, placed, credited));
    const shards = worldShardsV1(placements, track);
    const manifest = planManifest(
      {
        bundleVersion: this.bundleVersion,
        plan: planRecord(region),
        disclaimer: this.disclaimer,
      },
      shards.map(shardEntry),
    );
    return {
      fileName: exportFileName(this.current?.name ?? "", [region.name], PLAN_ARCHIVE_EXTENSION),
      bytes: this.repository.packPlanArchive({
        manifest,
        shards,
        credits,
        outputs,
        imports: files,
      }),
    };
  }

  openPlan(bytes: Uint8Array): Promise<boolean> {
    return this.fileAction(
      "opening the plan",
      async () => {
        const archive = await this.repository.readPlanArchive(bytes);
        if (!archive.ok) throw new Error(issueText(archive.issues));
        const { manifest, imports } = archive.value;
        const shards = archive.value.shards.map(migrateShardV1);
        await this.placeCarried(
          manifest.bundleVersion,
          shards,
          imports,
          "the plan opened",
          async () => {
            const opening = await this.editedWorld().addPlan({ plan: manifest.plan, shards });
            switch (opening.kind) {
              case "opened":
                return [];
              case "refused":
                return opening.issues;
              case "present":
                throw new Error(`${manifest.plan.name} is already in this world`);
              default: {
                const unhandled: never = opening;
                throw new Error(`unhandled plan opening ${String(unhandled)}`);
              }
            }
          },
        );
      },
      true,
    );
  }

  private async placeCarried(
    bundleVersion: string,
    shards: ReadonlyArray<WorldShardV2>,
    imports: ReadonlyArray<ImportedFile>,
    opened: string,
    place: () => Promise<ReadonlyArray<Issue>>,
  ): Promise<void> {
    if (this.state.readOnly) {
      throw new Error("this world is open in another tab, so it's read-only here");
    }
    const carried = new Map(imports.map((file) => [file.sha256, file]));
    await this.ensureImports({ shards, consists: [] }, async (sha256) => carried.get(sha256));
    const issues = await place();
    if (issues.length > 0) {
      const pinned =
        bundleVersion === this.bundleVersion
          ? ""
          : ` (saved with bundle ${bundleVersion}; this app has bundle ${this.bundleVersion})`;
      throw new Error(`${issueText(issues)}${pinned}`);
    }
    this.update({ fileError: null });
    await this.storeOpenedImports(imports, opened);
  }

  private async storeOpenedImports(
    imports: ReadonlyArray<ImportedFile>,
    opened: string,
  ): Promise<void> {
    if (this.state.storageError !== null) return;
    try {
      await this.repository.putImportedFiles(imports.map((file) => this.libraryImport(file)));
    } catch (error) {
      const fileError = `${opened}, but its model files couldn't be stored on this device (${errorText(error)}), so this world can't reopen with them after a reload. Export the world while this tab holds them.`;
      this.update({ fileError });
      this.warnWhileOpen(fileError);
      reportRefused(
        this.outcomes,
        SAVE,
        { code: REASON.explained, subjects: [], detail: fileError },
        "document",
      );
    }
  }

  async saveKit(name: string, library: KitLibrary): Promise<ExportedWorld | null> {
    let saved: ExportedWorld | null = null;
    await this.fileAction(
      "saving the kit",
      async () => {
        if (this.state.storageError !== null) throw new Error("storage is unavailable");
        const kitName = decode(WorldName, name.trim(), "kit name");
        if (!kitName.ok) throw new Error(issueText(kitName.issues));
        const read = this.editedWorld().selectionContents();
        if (!read.ok) throw new Error(issueText(read.issues));
        const { placements, track, placed, imported } = read.value;
        const shards = worldShards(placements, track);
        const manifest = worldManifest(this.freshHeader(kitName.value), shards.map(shardEntry));
        const credits = this.credits.exportText(
          creditsForExport(await this.loadCredits(), placed, this.importedModelCredits(imported)),
        );
        const imports = this.loadedImports(shards, []);
        const bytes = this.repository.packArchive({
          manifest,
          shards,
          notes: [],
          credits,
          imports,
        });
        await this.storeKit(manifest, library, bytes, await this.editedWorld().partsIn(shards));
        const fileName = exportFileName(manifest.name, [], WORLD_ARCHIVE_EXTENSION);
        saved = { fileName, bytes };
        const shelf = library === "club" ? `Club kits as ${fileName}` : "Personal kits";
        this.reportDone(
          FILE_ACTIONS["saving the kit"],
          `${quotedName(manifest.name)} to ${shelf}`,
          [
            {
              kind: "added",
              subject: { kind: SUBJECT.kit, id: manifest.name, name: manifest.name },
            },
          ],
        );
      },
      true,
    );
    return saved;
  }

  placeKit(id: string): Promise<boolean> {
    return this.fileAction(
      "placing the kit",
      async () => {
        const archive = await this.repository.readArchive((await this.storedKit(id)).bytes);
        if (!archive.ok) throw new Error(issueText(archive.issues));
        const { manifest, shards, imports } = archive.value;
        await this.placeCarried(manifest.bundleVersion, shards, imports, "the kit is held", () =>
          this.editedWorld().holdKit(manifest.name, shards),
        );
      },
      true,
    );
  }

  addKitFile(bytes: Uint8Array): Promise<boolean> {
    return this.fileAction(
      "adding the kit",
      async () => {
        if (this.state.storageError !== null) throw new Error("storage is unavailable");
        const archive = await this.repository.readArchive(bytes);
        if (!archive.ok) throw new Error(issueText(archive.issues));
        const { manifest, notes, shards, imports } = archive.value;
        if (manifest.placements + manifest.track === 0) {
          throw new Error("the file holds no parts or track");
        }
        if ((manifest.consists ?? []).length > 0 || notes.length > 0) {
          throw new Error(
            "a kit holds parts and track only, and the file also holds trains or notes",
          );
        }
        const carried = new Map(imports.map((file) => [file.sha256, file]));
        await this.ensureImports({ shards, consists: [] }, async (sha256) => carried.get(sha256));
        await this.storeKit(manifest, "club", bytes, await this.editedWorld().partsIn(shards));
        this.reportDone(
          FILE_ACTIONS["adding the kit"],
          `${quotedName(manifest.name)} to Club kits`,
          [
            {
              kind: "added",
              subject: { kind: SUBJECT.kit, id: manifest.name, name: manifest.name },
            },
          ],
        );
      },
      true,
    );
  }

  async exportKit(id: string): Promise<ExportedWorld | null> {
    let exported: ExportedWorld | null = null;
    await this.fileAction(
      "downloading the kit",
      async () => {
        const { kit, bytes } = await this.storedKit(id);
        const fileName = exportFileName(kit.name, [], WORLD_ARCHIVE_EXTENSION);
        exported = { fileName, bytes };
        this.reportDone(
          FILE_ACTIONS["downloading the kit"],
          `${quotedName(kit.name)} as ${fileName}`,
          [{ kind: "added", subject: { kind: SUBJECT.file, id: fileName } }],
        );
      },
      true,
    );
    return exported;
  }

  removeKit(id: string): Promise<boolean> {
    return this.fileAction(
      "removing the kit",
      async () => {
        const name = this.state.kits.find((kit) => kit.id === id)?.name ?? "";
        await this.repository.removeKit(id);
        this.update({ kits: await this.repository.kits() });
        this.reportDone(FILE_ACTIONS["removing the kit"], quotedName(name), [
          { kind: "removed", subject: { kind: SUBJECT.kit, id, name } },
        ]);
      },
      true,
    );
  }

  private async storeKit(
    manifest: WorldManifestV2,
    library: KitLibrary,
    bytes: Uint8Array,
    parts: number | null,
  ): Promise<void> {
    const { name, placements, track } = manifest;
    const id = await contentSha256(bytes);
    const counted = parts === null ? {} : { parts };
    await this.repository.putKit({ id, name, library, placements, track, ...counted }, bytes);
    this.update({ kits: await this.repository.kits(), fileError: null });
  }

  private async storedKit(id: string): Promise<{ kit: KitIndexEntry; bytes: Uint8Array }> {
    const kit = this.state.kits.find((entry) => entry.id === id);
    const bytes = kit && (await this.repository.kitArchive(id));
    if (!kit || !bytes) throw new Error("that kit is no longer stored here");
    return { kit, bytes };
  }

  private loadCredits(): Promise<CreditsView> {
    this.creditsView ??= this.credits.load().catch((error: unknown) => {
      this.creditsView = null;
      throw error;
    });
    return this.creditsView;
  }

  private async importArchive(
    read: () => Promise<Decoded<WorldFiles>>,
    file: string,
    replacesUntouchedFirstWorld: boolean,
  ): Promise<boolean> {
    this.retryOpening = null;
    const imported = await this.fileAction(
      "import",
      async () => {
        this.update({ opening: { file, model: null }, worldRetry: null });
        try {
          await this.importArchiveNow(read, replacesUntouchedFirstWorld);
        } catch (error) {
          if (libraryFailureOf(error) !== null) {
            this.retryOpening = () => this.importArchive(read, file, replacesUntouchedFirstWorld);
          }
          throw error;
        } finally {
          this.update({ opening: null });
        }
      },
      false,
      true,
      worldImportFailure(file),
      "import",
      worldImportAction(file),
      worldImportReason,
    );
    if (!imported && this.retryOpening !== null) {
      this.update({ worldRetry: { file, outcome: this.outcomes.latest()?.serial ?? null } });
    }
    return imported;
  }

  private async importArchiveNow(
    read: () => Promise<Decoded<WorldFiles>>,
    replacesUntouchedFirstWorld: boolean,
  ): Promise<void> {
    const started = performance.now();
    const archive = await read();
    if (!archive.ok) throw new Error(issueText(archive.issues));
    const { manifest, shards, notes, imports } = archive.value;
    const decoded = storedContents(manifest, shards, notes);
    if (!decoded.ok) throw new Error(issueText(decoded.issues));
    const stored = decoded.value;
    const unkept = unkeptTagIssues(shards);
    if (unkept.length > 0) throw new Error(issueText(unkept));
    const carried = new Map(imports.map((file) => [file.sha256, file]));
    await this.ensureImports(stored, async (sha256) => carried.get(sha256));
    if (this.state.storageError === null) {
      await this.repository.putImportedFiles(imports.map((file) => this.libraryImport(file)));
    }
    const issues = this.editedWorld().validate(stored);
    if (issues.length > 0) throw new Error(issueText(issues));
    if (this.state.storageError !== null) {
      await this.loadShards(null, archive.value, stored, started, "opened");
      this.reportOpened(FILE_ACTIONS.import, quotedName(manifest.name), [
        reasonFor(REASON.historyPerWorld),
      ]);
      return;
    }
    const replaced = replacesUntouchedFirstWorld ? await this.untouchedFirstWorld() : null;
    const listed = await this.repository.list();
    const header = worldHeader(manifest);
    const summary = await this.repository.create(
      { ...header, name: unusedWorldName(header.name, listed) },
      shards,
      notes,
    );
    await this.openStored(summary.id);
    let firstWorldNote: string | null = null;
    if (replaced !== null) {
      const others = listed.filter((world) => world.id !== replaced);
      firstWorldNote = await this.replaceFirstWorld(replaced, unusedWorldName(header.name, others));
    }
    await this.refreshWorlds();
    this.reportOpened(FILE_ACTIONS.import, quotedName(this.current?.name ?? summary.name), [
      reasonFor(REASON.historyPerWorld),
      ...(firstWorldNote === null
        ? []
        : [{ code: REASON.explained, subjects: [], detail: firstWorldNote }]),
    ]);
  }

  private async untouchedFirstWorld(): Promise<string | null> {
    const current = this.current;
    if (!current?.id || this.state.readOnly) return null;
    const stored = await this.repository.list();
    if (stored.length !== 1 || stored[0]?.id !== current.id) return null;
    const fresh = worldManifest(this.newWorldHeader(FIRST_WORLD_NAME), []);
    const untouched =
      persistedApartFromCamera(this.persisted(current).manifest) ===
      persistedApartFromCamera(fresh);
    return untouched ? current.id : null;
  }

  private async replaceFirstWorld(id: string, ownName: string): Promise<string | null> {
    const kept = await this.whyFirstWorldStays(id);
    if (kept === null) return this.renameOpened(ownName);
    this.update({ fileError: keptFirstWorldText(this.current?.name ?? "", kept) });
    return keptFirstWorldNote(kept);
  }

  private async whyFirstWorldStays(id: string): Promise<string | null> {
    try {
      return (await this.removeUnopened(id)) ? null : "is open in another tab";
    } catch (error) {
      return `couldn't be removed (${errorText(error)})`;
    }
  }

  private async renameOpened(name: string): Promise<string | null> {
    const current = this.current;
    if (!current?.id || current.name === name) return null;
    try {
      const stored = await this.repository.read(current.id);
      if (!stored.ok) throw new Error(issueText(stored.issues));
      await this.repository.save(current.id, {
        header: { ...worldHeader(stored.value.manifest), name },
        put: [],
        drop: [],
        putNotes: [],
        dropNotes: [],
      });
    } catch (error) {
      const unnamed = `it couldn't take the name "${name}" (${errorText(error)})`;
      this.update({ fileError: `"${current.name}" opened, but ${unnamed}` });
      return unnamed;
    }
    this.current = { ...current, name };
    this.setWorldView(this.current, {});
    return null;
  }

  async addModelFile(input: ModelFileInput, notice: ModelImportNotice): Promise<ModelFileOutcome> {
    let outcome: ModelFileOutcome | null = null;
    const failureKey = modelImportFailureKey(input.name);
    await this.fileAction(
      "model import",
      async () => {
        try {
          outcome = await this.addModelBytes(input, notice, failureKey);
        } catch (error) {
          if (notice === "quiet") throw error;
          outcome = {
            kind: "refused",
            reason: modelImportFailure(error),
            ...importRetry(error),
            ...importCause(error),
          };
        }
      },
      true,
      false,
      (error) => modelImportFailureSentence(input.name, error),
      failureKey,
      fileImportAction(input.name),
      (error) => failedBecause(modelImportFailure(error)),
    );
    return outcome ?? { kind: "refused", reason: this.state.fileError ?? "the import failed" };
  }

  private async addModelBytes(
    input: ModelFileInput,
    notice: ModelImportNotice,
    failureKey: string,
  ): Promise<ModelFileOutcome> {
    const sha256 = await contentSha256(input.bytes);
    const known = this.importedFiles.get(sha256);
    const stored =
      known === undefined && this.state.storageError === null
        ? await this.repository.importedFile(sha256)
        : undefined;
    const file =
      known ??
      (await this.numberedImport(
        stored ?? { sha256, name: input.name, bytes: input.bytes.slice() },
      ));
    const chosen = known === undefined ? file : { ...known, name: input.name };
    const placed = await this.editedWorld().addImportedModel(chosen, notice);
    if (placed.kind === "added" && !known) {
      this.importedFiles.set(sha256, file);
      if (this.state.storageError === null && stored?.number === undefined) {
        void this.fileAction(
          "model import",
          () => this.storeImportedFile(file, input.name),
          true,
          false,
          (error) => importedFileStoreFailure(input.name, error),
          failureKey,
          SAVE,
        );
      }
    }
    return placed;
  }

  private async storeImportedFile(file: LibraryImport, name: string): Promise<void> {
    try {
      await this.repository.putImportedFiles([file]);
    } catch (error) {
      this.warnWhileOpen(importedFileStoreFailure(name, error));
      throw error;
    }
  }

  async addFrameVariant(
    item: string,
    offsetSixteenths: ArrayLike<number>,
  ): Promise<ModelFileOutcome> {
    const source = item.startsWith(IMPORT_REF_PREFIX)
      ? this.importedFiles.get(item.slice(IMPORT_REF_PREFIX.length))
      : undefined;
    if (!source) return { kind: "refused", reason: `${item} is not an imported file` };
    let frame: FrameSource;
    try {
      frame = await this.editedWorld().frameSource(source);
    } catch (error) {
      return { kind: "refused", reason: errorText(error) };
    }
    return this.addModelFile(frameVariantFile(source, frame, offsetSixteenths), "quiet");
  }

  async prepareModelFile(input: ModelFileInput): Promise<void> {
    const sha256 = await contentSha256(input.bytes);
    if (this.importedFiles.has(sha256) || this.edited === null) return;
    this.edited.prepareImportedModel({ sha256, name: input.name, bytes: input.bytes.slice() });
  }
}
