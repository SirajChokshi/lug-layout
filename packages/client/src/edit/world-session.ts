import { assetCacheWrites } from "../catalog/caching-asset-fetcher.ts";
import type { ImportProgressWatcher } from "../catalog/import-progress-relay.ts";
import { builderArchive, returnBuilderArchive, type BuilderFormat } from "./builder-handoff.ts";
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
import { ConnectorsUnread } from "../catalog/placeable-catalog.ts";
import { ImportCancelled } from "../import/import-cancelled.ts";
import { CAMERA_FOV_DEGREES } from "@brr/render";
import { decode, issueText, type Decoded, type Issue } from "@brr/schema/decode";
import {
  BRICKLINK_XML_FILE,
  PARTS_CSV_FILE,
  PLAN_SHEET_FILE,
  REBRICKABLE_CSV_FILE,
  planManifest,
  planShards,
  worldShardOfPlan,
  type PlanMissingPieces,
  type PlanOutputs,
  type PlanRecordV2,
} from "@brr/schema/plan";
import {
  DEFAULT_WORLD_DOCUMENT,
  IMPORT_REF_PREFIX,
  STATIONS_SCHEMA_VERSION,
  MANIFEST_FILE,
  WORLD_NAME_MAX_LENGTH,
  WorldName,
  canonicalJson,
  noteShardEntry,
  noteShards,
  referencedImports,
  shardEntry,
  shardName,
  rollingStockCount,
  worldDocument,
  worldHeader,
  worldManifest,
  issuesReason,
  worldNotes,
  worldShards,
  type ConsistRecordV1,
  type EventRecordV2,
  type GroupRecordV2,
  type ImportedFile,
  type UnderlayRecordV2,
  type LeftOutPieceV2,
  stationsFile,
  type SignalRecordV1,
  type StationRecordV1,
  type StationRouteV1,
  isNewerStations,
  type NewerStationsFile,
  type StoredStations,
  type NoteRecordV2,
  type KitIndexEntry,
  type WorldVersionEntry,
  type KitLibrary,
  type NoteShardV2,
  type ContributorRecordV2,
  type PlacementRecordV2,
  type PlanSheetsV2,
  type SavedViewV1,
  type TrackRecordV2,
  type WorldArchive,
  type WorldDocument,
  type WorldFiles,
  type WorldHeader,
  type WorldIndexEntry,
  type WorldManifestV2,
  type WorldShardV2,
  type SuperChunk,
} from "@brr/schema/world";
import {
  MOST_VERSIONS,
  ASSET_CACHE,
  BAKE_CACHE,
  PERSISTENCE_REQUESTS,
  PERSISTENT_STORAGE,
  IMPORT_COMPACTOR,
  WORLD_DELETIONS,
  WORLD_LOCKS,
  WORLD_REPOSITORY,
  WORLD_SAVES,
  StoredByNewerVersion,
  WorldNotStored,
  WorldSavedElsewhere,
  contentSha256,
  type IAssetCache,
  type IPersistenceRequests,
  type IImportCompactor,
  type ImportCompaction,
  type IWorldDeletions,
  type IWorldLocks,
  type PersistentStorage,
  type IWorldRepository,
  type IWorldSaves,
  type WorldNotice,
  type LibraryImport,
  type StoredImport,
  type StoredNames,
  type WorldLease,
  type WorldChange,
  type StoredWorld,
  type PartlyReadWorld,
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
import { partDisplayTitle } from "../bom/part-labels.ts";
import type { IEventDetails } from "../event/event-details.ts";
import { builderOf } from "../bom/builders.ts";
import { NO_PLANS, planRecord, planStateOf, withPlanState } from "../plan/plan-document.ts";
import { followedPlanId, type IPlanService } from "../plan/plan-service.ts";
import type { IPlanSheetService, IPlanSheetSource } from "../plan/plan-sheet-service.ts";
import type { ILayerService } from "../layers/layer-service.ts";
import { fileImportAction, namedFile, type ImportSkips } from "../outcomes/import-outcome.ts";
import type { IContributorRoster } from "../contributors/contributor-roster.ts";
import {
  memberEntries,
  selectedMemberShards,
  type MemberCheck,
  type MemberContribution,
  type MemberPreviewSource,
  type MemberReview,
} from "./member-preview.ts";
import type { ModelCredit } from "../scene/viewer-scene.ts";
import {
  BOM_SERVICE,
  CONTRIBUTOR_ROSTER,
  CREDITS,
  EDITOR_CAMERA,
  EVENT_DETAILS,
  LAYER_SERVICE,
  OUTCOMES,
  PLAN_SERVICE,
  PLAN_SHEET_SERVICE,
  SHEET_SETS,
  TRADEMARK_DISCLAIMER,
  WORLD_PICTURES,
} from "../tokens.ts";
import type { IWorldPictures } from "./world-pictures.ts";
import {
  PART_SUBJECT,
  ReasonError,
  reasonFor,
  reasonOfError,
  settleOutcome,
  type Change,
  type Reason,
  type Subject,
} from "@brr/schema/outcome";
import { reportRefused, type IOutcomes } from "../outcomes/outcome-channel.ts";
import { CHANGE, REASON, REMEDY, SUBJECT, type ReasonCode } from "../outcomes/outcome-codes.ts";
import { reasonText, tallied } from "../outcomes/reason-text.ts";
import { planSubject } from "../outcomes/reason-subjects.ts";
import { subjectsText, type OutcomeAction } from "../outcomes/outcome-text.ts";
import type { ChosenFile } from "./chosen-files.ts";
import type {
  ISheetSets,
  SheetSetStore,
  StoredSheetSets,
  UnreadableSheetSets,
} from "../sheets/sheet-sets.ts";
import { variantSourceTag } from "../catalog/catalog-listing.ts";
import { NOT_AN_UNDERLAY_IMAGE, underlayImageType } from "../underlay/underlay-image.ts";
import { clearSavedCoverage } from "../layout/saved-coverage.ts";
import {
  errorText,
  releaseOfflineData,
  saveErrorText,
  storageIsFull,
  storageLinkLost,
} from "./error-text.ts";
import { idleSlices, idleTime } from "./idle-time.ts";
import { exportFileName, exportOwnerName } from "./export-file-name.ts";
import { tippedVariantFile } from "./tipped-variant.ts";
import { frameVariantFile, type FrameSource } from "./frame-variant.ts";
import { turnedFrameVariantFile, type FrameTurn } from "./turned-frame-file.ts";
import { PLAIN_NUMBER, firstNumberedName, unusedName } from "./numbered-name.ts";
import { creditsForExport, unloadedModelCredit } from "./world-credits.ts";
import type { GhostMember } from "./group-ghost.ts";
import { omrErrataOf } from "../catalog/recorded-corrections.ts";

const WORLD_ARCHIVE_EXTENSION = "brr.zip";
const NO_SOURCES: ReadonlyArray<string> = [];
const VARIANT_HEADER_BYTES = 1024;

function variantTagOf(file: StoredImport): string | null {
  return variantSourceTag(new TextDecoder().decode(file.bytes.subarray(0, VARIANT_HEADER_BYTES)));
}

function sourcesFirst<T extends { readonly file: StoredImport }>(entries: ReadonlyArray<T>): T[] {
  const tags = new Map(entries.map(({ file }) => [file.sha256, variantTagOf(file)]));
  const depthOf = (sha256: string, seen: ReadonlySet<string>): number => {
    const tag = tags.get(sha256);
    if (tag === null || tag === undefined) return 0;
    const source = entries.find(
      ({ file }) => file.sha256 !== sha256 && file.sha256.startsWith(tag) && !seen.has(file.sha256),
    );
    return source ? 1 + depthOf(source.file.sha256, new Set([...seen, sha256])) : 0;
  };
  return entries
    .map((entry) => ({ entry, depth: depthOf(entry.file.sha256, new Set()) }))
    .toSorted((a, b) => a.depth - b.depth)
    .map(({ entry }) => entry);
}

const EDITS_KEPT = "The edits stay in this tab and are saved with the next change.";
const SHEET_SETS_KEPT = "They stay in this tab and are saved with the next change.";
const EXPORT_THEN_RELOAD =
  "If this message stays, export the world (File menu, .brr.zip), then reload the page.";

function keptText(reason: string, kept: string): string {
  return storageLinkLost(reason) ? EXPORT_THEN_RELOAD : kept;
}

function nextStationIdOf(stations: ReadonlyArray<StationRecordV1>): number {
  return stations.reduce((next, station) => Math.max(next, station.id + 1), 0);
}

function newerStationsText({ schemaVersion }: NewerStationsFile): string {
  return `This world's stations file (stations.json) was saved by a newer version of the app (version ${schemaVersion}, newer than version ${STATIONS_SCHEMA_VERSION}, the newest this app reads), so the world is read-only here and that file is kept as it is. Open the world in a newer version of the app to change it.`;
}

function partlyReadText({
  world,
  areas,
  unreadAreas,
  notesUnread,
  stationsUnread,
}: PartlyReadWorld): string {
  const missing = [
    ...(unreadAreas === 0
      ? []
      : [
          unreadAreas === areas
            ? "any of its parts and track"
            : `${unreadAreas} of its ${areas} areas`,
        ]),
    ...(notesUnread ? ["some of its notes"] : []),
    ...(stationsUnread ? ["its stations"] : []),
  ];
  return `"${world.manifest.name}" opened without ${joinedList(missing)}, because this browser can't read that back. The world is read-only here and its saved copy is left as it is. Reload the page to try again, open a saved version (File > Versions), or export this world and open the exported file to go on without what's missing.`;
}

function sheetSetSaveFailure(reason: string): string {
  return `saving the print sheets failed: ${reason}. ${keptText(reason, SHEET_SETS_KEPT)}`;
}
function unreadableSheetSetsText(unreadable: UnreadableSheetSets): string {
  if ("error" in unreadable) {
    return `The saved print sheets couldn't be read (${errorText(unreadable.error)}), so they can't be changed here: changes stay in this tab and aren't saved. Reload the page to read them again.`;
  }
  const { version, newest } = unreadable;
  const saved =
    typeof version === "number" && version > newest
      ? `saved by a newer version of the app (version ${version}, newer than version ${newest}, the newest this app reads)`
      : `stored in a form this app can't read (version ${JSON.stringify(version) ?? "missing"})`;
  return `These print sheets were ${saved}, so they can't be changed here: changes stay in this tab and aren't saved. Open the world in a newer version of the app to change them.`;
}
const PLAN_ARCHIVE_EXTENSION = "brrplan.zip";
function restoredWorldText(name: string, versionsGone: boolean): string {
  const restored = versionsGone
    ? `This browser cleared the saved copy of ${name} and its saved versions. The layout is saved again from this tab, but the versions are gone.`
    : `This browser cleared the saved copy of ${name}. It's saved again from this tab.`;
  return `${restored} Export a .brr.zip to keep a copy outside the browser.`;
}

function broughtBackText(name: string, version: string): string {
  return `This browser lost the saved copy of "${name}", so it was brought back from its newest readable version, "${version}".`;
}

function unlistedVersionsText(name: string, error: unknown): string {
  return `The saved versions of ${name} can't be read here (${errorText(error)}). The layout itself opened and is saved as usual.`;
}

function unlistedKitsText(error: unknown): string {
  return `Your kits can't be read here (${errorText(error)}). Worlds open and save as usual.`;
}

function noticeWithSheetSetFailure(notice: string, reason: string): string {
  return `${notice} Saving the print sheets failed: ${reason}. ${keptText(reason, SHEET_SETS_KEPT)}`;
}

interface UnstoredSheetSets {
  readonly worldId: string;
  readonly reason: string;
  readonly retryable: boolean;
  readonly fileError: string;
  readonly fileErrorOnceStored: string | null;
}

function unrestoredWorldText(name: string, error: unknown): string {
  return `This browser cleared the saved copy of ${name}, and it can't be saved again here (${errorText(error)}). It's only in this tab now: export a .brr.zip to keep it.`;
}

function unconfirmedWorldText(name: string, error: unknown): string {
  return error instanceof StoredByNewerVersion
    ? `${name} isn't saved from here on: ${error.message}.`
    : `This browser can't say whether ${name} is still saved here (${errorText(error)}). Export a .brr.zip to keep a copy.`;
}

function unstoredModelsText(name: string, error: unknown): string {
  return `The model files ${name} places aren't stored in this browser and can't be stored again (${errorText(error)}), so it won't reopen after a reload. Export a .brr.zip to keep it.`;
}

function deletedWorldText(name: string): string {
  return `${name} was deleted in another tab, so this tab doesn't save it again. Open another world, or export a .brr.zip to keep what's here.`;
}

function deletedHereText(name: string): string {
  return `${name} was deleted in this tab, so this tab doesn't save it again. Open another world, or export a .brr.zip to keep what's here.`;
}

class WorldDeleted extends Error {
  constructor(name: string, here: boolean) {
    super(here ? deletedHereText(name) : deletedWorldText(name));
  }
}

class UnopenedWorldDeleted extends Error {
  constructor(name: string) {
    super(`${name} was deleted.`);
  }
}

class NextWorldUnopened extends Error {
  constructor(name: string, error: unknown) {
    super(
      `${name} was deleted, but the next world couldn't open (${errorText(error)}). Open another world, or export a .brr.zip to keep what's here.`,
    );
  }
}

function toldAsIs(error: unknown, fallback: string): string {
  return error instanceof NextWorldUnopened ||
    error instanceof WorldDeleted ||
    error instanceof UnopenedWorldDeleted ||
    error instanceof WorldGone
    ? error.message
    : fallback;
}

class WorldGone extends Error {
  constructor(name: string | undefined, kept: string | null) {
    const gone = `${name === undefined ? "That world" : `"${name}"`} is no longer in this browser. If you exported it, bring it back with File > Import a world (.brr.zip).`;
    super(kept === null ? gone : `${kept} ${gone}`);
  }
}

interface StoredStanding {
  readonly stored: boolean;
  readonly broughtBack: string | null;
}

const STORED: StoredStanding = { stored: true, broughtBack: null };
const GONE: StoredStanding = { stored: false, broughtBack: null };

function joinedNotes(...notes: ReadonlyArray<string | null>): string | null {
  return notes.filter((note) => note !== null).join(" ") || null;
}

const NOT_WATCHING = (): void => undefined;

const WATCHED_CHECKS = 3;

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

function swappedNamesStoreFailure(file: string, error: unknown): string {
  return `The two versions of ${file} swapped names, but that couldn't be stored on this device (${errorText(error)}), so they have their old names again after a reload.`;
}

function modelImportFailureKey(fileName: string): string {
  return `model import ${fileName}`;
}

export type SaveState = "saved" | "saving" | "failed" | "off" | "deleted";

export interface WorldFileView {
  readonly id: string | null;
  readonly name: string;
  readonly placements: number;
  readonly track: number;
  readonly shards: number;
  readonly save: SaveState;
  readonly pinnedBundleVersion: string;
  readonly openMs: number;
  readonly newerStations: boolean;
  readonly partUnread?: boolean;
}

export type LdrawExportOutcome =
  | { readonly fileName: string; readonly failure: string }
  | { readonly fileName: string; readonly failure: null; readonly worldName: string };

export interface LdrawExportHeader {
  readonly worldName: string;
  readonly disclaimer: string;
  readonly credits: string;
}

export interface ExportedWorld {
  readonly fileName: string;
  readonly bytes: Uint8Array;
}

export interface WorldExport extends ExportedWorld {
  delivered(): void;
}

interface PackedWorld extends WorldExport {
  readonly missing: ReadonlyArray<string>;
  readonly lacksLastEdits: boolean;
}

export interface ReportedWorldExport extends WorldExport {
  undelivered(error: unknown): void;
}

export interface WorldFileOpeningView {
  readonly file: string;
  readonly model: string | null;
  readonly starter?: true;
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

export interface WorldOpeningView {
  readonly models: number;
  readonly imported: number;
}

export function worldReadOnly(view: Pick<WorldSessionView, "readOnly" | "opening">): boolean {
  return view.readOnly || view.opening !== null;
}

export function readOnlyReason(
  view: Pick<WorldSessionView, "opening" | "savedElsewhere" | "world">,
):
  | typeof REASON.readOnly
  | typeof REASON.stillOpening
  | typeof REASON.savedElsewhere
  | typeof REASON.partUnread {
  if (view.world?.partUnread) return REASON.partUnread;
  if (view.opening !== null) return REASON.stillOpening;
  return view.savedElsewhere ? REASON.savedElsewhere : REASON.readOnly;
}

function brokenOffText(name: string, error: unknown): string {
  return `"${name}" couldn't be shown again after the world you opened stopped half way (${errorText(error)}). It's stored as you left it. Reload the page to open it.`;
}

function savedElsewhereText(name: string): string {
  return `Another tab saved a newer copy of "${name}", so this tab stopped saving and left that copy as it is. Export this tab's edits to keep them, or open the newer copy.`;
}

export interface VersionComparison {
  readonly version: number;
  readonly name: string;
  readonly added: number;
  readonly removed: number;
  readonly moved: number;
}

export interface WorldSessionView {
  readonly world: WorldFileView | null;
  readonly opening: WorldOpeningView | null;
  readonly loadingLibrary: WorldOpeningView | null;
  readonly worlds: ReadonlyArray<WorldIndexEntry>;
  readonly kits: ReadonlyArray<KitIndexEntry>;
  readonly fileError: string | null;
  readonly fileNote: string | null;
  readonly storageError: string | null;
  readonly storageWarnings: ReadonlyArray<string>;
  readonly readOnly: boolean;
  readonly savedElsewhere: boolean;
  readonly unsavedEdits: boolean;
  readonly openingFile: WorldFileOpeningView | null;
  readonly creditsAwaited: boolean;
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
  readonly leftOut: ReadonlyArray<LeftOutPieceV2>;
  readonly stations: ReadonlyArray<StationRecordV1>;
  readonly stationRoutes: ReadonlyArray<StationRouteV1>;
  readonly stationNextId: number;
  readonly signals?: ReadonlyArray<SignalRecordV1>;
}

export interface StoredContents {
  readonly shards: ReadonlyArray<WorldShardV2>;
  readonly consists: ReadonlyArray<ConsistRecordV1>;
  readonly models: ReadonlyArray<string>;
  readonly sheets: ReadonlyArray<PlanSheetsV2>;
  readonly notes: ReadonlyArray<NoteRecordV2>;
  readonly stations: ReadonlyArray<StationRecordV1>;
  readonly stationRoutes: ReadonlyArray<StationRouteV1>;
  readonly stationNextId: number;
  readonly signals?: ReadonlyArray<SignalRecordV1>;
  readonly newerStations: NewerStationsFile | null;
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
  readonly placements: ReadonlyArray<PlacementRecordV2>;
  readonly track: ReadonlyArray<TrackRecordV2>;
  readonly placed: ReadonlyArray<ModelCredit>;
  readonly laysThirdParty: boolean;
}

export interface KitContents extends MemberRecords {
  readonly imported: ReadonlyArray<ModelImportCredit>;
  readonly trainsLeft: ReadonlyArray<string>;
}

export interface MemberLabels {
  readonly names: number;
  readonly builders: number;
  readonly trackBuilders: number;
  readonly groups: number;
  readonly layers: number;
  readonly notes: ReadonlyArray<NoteRecordV2["kind"]>;
  readonly stations: number;
  readonly signals: number;
}

export interface PlanContents extends KitContents {
  readonly region: PlanRegion;
  readonly missing: PlanMissingPieces | null;
  readonly labelsLeft: MemberLabels;
  readonly trainImports: ReadonlyArray<ModelImportCredit>;
}

export interface StoredPlan {
  readonly plan: PlanRecordV2;
  readonly shards: ReadonlyArray<WorldShardV2>;
  readonly missing?: PlanMissingPieces;
  readonly event?: EventRecordV2;
}

export type PlanOpening =
  | { readonly kind: "opened"; readonly plan: Subject; readonly over: ReadonlyArray<Subject> }
  | { readonly kind: "present" }
  | { readonly kind: "overlaps" | "blocked"; readonly reason: string }
  | { readonly kind: "refused"; readonly issues: ReadonlyArray<Issue> };

export interface UnloadedCounts {
  readonly placements: number;
  readonly trackPieces: number;
  readonly trains: number;
}

export interface WorldLoadReport {
  readonly moved: Reason | null;
  readonly converted?: ReadonlyArray<{ readonly x: number; readonly z: number }>;
  readonly unloaded: { readonly counts: UnloadedCounts; readonly reason: Reason } | null;
}

export interface UnloadedItems {
  readonly count: number;
  readonly parts: string;
}

export interface CarriedShards {
  readonly shards: ReadonlyArray<WorldShardV2>;
  readonly builders: ReadonlyArray<ContributorRecordV2>;
  readonly innerGroups?: ReadonlyArray<GroupRecordV2>;
}

export interface CarriedMemberFile extends CarriedShards {
  readonly trains: ReadonlyArray<ConsistRecordV1>;
}

export interface HeldMemberFile {
  readonly issues: ReadonlyArray<Issue>;
  readonly unloaded: UnloadedItems | null;
  readonly unloadedTrack: UnloadedItems | null;
}

type LeftUnloaded = Omit<HeldMemberFile, "issues">;

const NOTHING_UNLOADED: LeftUnloaded = { unloaded: null, unloadedTrack: null };

function onceHeld(report: () => void): { readonly held: () => void; readonly opened: () => void } {
  let held = false;
  let opened = false;
  return {
    held: () => {
      if (held) return;
      held = true;
      if (opened) report();
    },
    opened: () => {
      opened = true;
      if (held) report();
    },
  };
}

const LEAVES_REFUSED_OUT: (sha256: string, refusal: string | null) => void = () => undefined;

export interface PendingUndoHistory {
  carry(
    kept: Promise<unknown>,
  ): Promise<{ readonly value: unknown; readonly changed: boolean } | null>;
  matches(
    kept: unknown,
    stamp: { readonly sorted: string; readonly unsorted: () => Promise<string> },
  ): Promise<boolean>;
}

interface UndoHistoryOpening {
  readonly id: string | null;
  revision: number;
  readonly contents: number;
  history: PendingUndoHistory | null;
  pending: boolean;
  read?: boolean;
  unread?: boolean;
  deferred?: boolean;
  retry?: ReturnType<typeof setTimeout> | null;
  recovering?: Promise<void> | null;
  delay?: number;
  recoveryHistory?: PendingUndoHistory | null;
  owner?: string;
}

export interface IEditedWorld extends IPlanSheetSource {
  contents(): WorldContents;
  contentsLoaded(): number;
  undoHistoryRevision(): number;
  undoHistory(): Promise<unknown>;
  restoreUndoHistory(
    kept: unknown,
    restored?: (revision: number, changed: boolean) => void,
    pending?: PendingUndoHistory,
    merge?: boolean,
  ): Promise<boolean>;
  pendingUndoHistory(previous?: PendingUndoHistory): PendingUndoHistory;
  watchUndoHistory?(): void;
  rememberUndoHistory?(): void;
  forgetUndoHistory?(): void;
  loadReport(): WorldLoadReport;
  placedCredits(): ReadonlyArray<ModelCredit>;
  creditsFor(
    records: ReadonlyArray<{ readonly ref: string; readonly color: number }>,
  ): ReadonlyArray<ModelCredit>;
  importedCredits(kept: ReadonlyArray<string>): ReadonlyArray<WorldImportCredit>;
  placedImports(): ReadonlyArray<string>;
  validate(stored: StoredContents): ReadonlyArray<Issue>;
  load(
    stored: StoredContents,
    worldName: string,
    leaveOpenWorld: () => Promise<void>,
    worldId?: string | null,
  ): Promise<ReadonlyArray<Issue>>;
  openedWithOlderNumbers(): boolean;
  reload(stored: StoredContents): Promise<ReadonlyArray<Issue>>;
  settleGesture(): Promise<boolean>;
  queuedEditsWaiting?(): boolean;
  clicksWaiting?(): boolean;
  layoutStopped?(): boolean;
  onQueuedEdits?(listener: () => void): () => void;
  resumeQueuedEdits?(): void;
  addArrived(worldName: string): Promise<ReadonlyArray<Issue>>;
  addImportedModel(
    file: LibraryImport,
    notice: ModelImportNotice,
    forPlacement?: boolean,
    onFiles?: ImportProgressWatcher,
  ): Promise<ModelFileOutcome>;
  connectorsUnreadIn(models: Iterable<string>): Promise<ReadonlyArray<Subject>>;
  prepareImportedModel(file: ImportedFile): void;
  prefetchImportedModels(files: ReadonlyArray<ImportedFile>): () => void;
  frameSource(file: ImportedFile, copyOf: string | null): Promise<FrameSource>;
  planContents(planId: string): Decoded<PlanContents>;
  trackSupportLoaded(): Promise<void>;
  addPlan(plan: StoredPlan): Promise<PlanOpening>;
  kitSelectionContents(): Promise<Decoded<KitContents>>;
  cancelKitReads?(): void;
  memberHoldWaits?(): boolean;
  claimHand(): number;
  holdKit(
    name: string,
    carried: CarriedShards,
    claim: number,
    onHeld?: () => void,
  ): Promise<ReadonlyArray<Issue>>;
  holdMemberFile(
    name: string,
    carried: CarriedMemberFile,
    claim: number,
    placement?: "hold" | "saved",
    onHeld?: () => void,
  ): Promise<HeldMemberFile>;
  previewMemberFile(source: MemberPreviewSource): Promise<{
    readonly contributions: ReadonlyArray<MemberContribution>;
    check(selected: ReadonlyArray<string>): Promise<MemberCheck>;
  }>;
  trainLabels(
    consists: ReadonlyArray<ConsistRecordV1>,
    imports: ReadonlyArray<ImportedFile>,
  ): ReadonlyArray<string>;
  partsIn(shards: ReadonlyArray<WorldShardV2>): Promise<number | null>;
  pictureMembers(): ReadonlyArray<GhostMember>;
  compareWith(
    compared: {
      readonly version: number;
      readonly name: string;
      readonly stored: StoredContents;
    } | null,
  ): Promise<void>;
}

export interface IWorldFiles {
  readonly worldNameMaxLength: number;
  readonly versionsLimit: number;
  readonly versions: ReadonlyArray<WorldVersionEntry>;
  worldNameIssue(name: string): string | null;
  newWorld(name: string): Promise<boolean>;
  openWorld(id: string): Promise<boolean>;
  versionCount(id: string): Promise<number | null>;
  deleteWorld(id: string): Promise<boolean>;
  worldRenameIssue(id: string, name: string): string | null;
  renameWorld(id: string, name: string): Promise<boolean>;
  worldPicture(id: string): Promise<string | null>;
  watchWorldPictures(listener: (id: string) => void): () => void;
  retrySave(): Promise<void>;
  saveAgainIfFailed(): Promise<void>;
  takeEditing(): Promise<boolean>;
  giveBackEditing(): void;
  saveWorld(): Promise<boolean>;
  keepStoredWorld(): Promise<void>;
  discardUnsavedEdits(): Promise<boolean>;
  saveVersion(name: string): Promise<boolean>;
  compareWithVersion(version: number | null): Promise<boolean>;
  openVersion(version: number): Promise<boolean>;
  removeVersion(world: string, version: number): Promise<boolean>;
  exportWorld(): Promise<ReportedWorldExport>;
  exportBuilder(
    builderId: number,
    format: BuilderFormat,
    returning?: boolean,
  ): Promise<ExportedWorld | null>;
  returnBuilder(builderId: number, file: ModelFileInput): Promise<boolean>;
  openKit(id: string): Promise<boolean>;
  ldrawExported(outcome: LdrawExportOutcome): void;
  importWorld(bytes: Uint8Array, fileName?: string): Promise<boolean>;
  retryWorldImport(): Promise<boolean>;
  exportPlan(planId: string): Promise<ExportedWorld | null>;
  openPlan(file: ModelFileInput): Promise<boolean>;
  addToWorld(file: ModelFileInput): Promise<boolean>;
  reviewMemberWorld(
    file: ModelFileInput,
    review: (review: MemberReview) => Promise<void>,
  ): Promise<boolean>;
  saveKit(name: string, library: KitLibrary): Promise<ExportedWorld | null>;
  placeKit(id: string): Promise<boolean>;
  addKitFiles(files: ReadonlyArray<ChosenFile>): Promise<boolean>;
  exportKit(id: string): Promise<ExportedWorld | null>;
  removeKit(id: string): Promise<boolean>;
}

export interface IWorldSession extends IWorldFiles {
  fileOnItsWay(): boolean;
  ldrawExportHeader(recapture?: () => void): Promise<LdrawExportHeader>;
  inOpenWorld<T>(read: () => Promise<T>): Promise<T>;
  view(): WorldSessionView;
  blank(name: string, mapModels: ReadonlySet<string>): Promise<boolean>;
  deleteBlank(id: string, name: string, mapModels: ReadonlySet<string>): Promise<boolean>;
  modelFileName(sha256: string): string | null;
  subscribe(listener: () => void): () => void;
  start(edited: IEditedWorld, bundleVersion: string): Promise<void>;
  dispose(): void;
  placementsEdited(edit: AppliedEdit): void;
  trackEdited(lifted: ReadonlyArray<TrackPieceAt>): void;
  notesEdited(): void;
  documentEdited(): void;
  undoHistoryEdited(): void;
  underlay(): WorldUnderlay | null;
  editUnderlay(
    change: (held: WorldUnderlay | null) => Promise<WorldUnderlay | null>,
  ): Promise<boolean>;
  unloadedRemoved(
    placements: ReadonlyArray<Pick<PlacementRecordV2, "x" | "z">>,
    track: ReadonlyArray<TrackRecordV2>,
  ): void;
  plansEdited(plans: PlanState): void;
  groupsEdited(change: AppliedGroupChange): void;
  pollCamera(): void;
  addModelFile(
    file: ModelFileInput,
    notice: ModelImportNotice,
    filesCountedIn?: ImportProgressWatcher,
    refusal?: () => string | null,
  ): Promise<ModelFileOutcome>;
  keepModelFile(item: string, inOpenWorld?: boolean): void;
  forgetModelFiles(items: ReadonlyArray<string>): void;
  modelNumber(item: string): number | null;
  swapModelNumbers(one: string, other: string): ReadonlyMap<string, number>;
  prepareModelFile(file: ModelFileInput): Promise<void>;
  addFrameVariant(
    item: string,
    offsetSixteenths: ArrayLike<number>,
    copyOf: string | null,
  ): Promise<ModelFileOutcome>;
  addTippedVariant(item: string, orientation: number): Promise<ModelFileOutcome>;
  addTurnedFrameVariant(
    item: string,
    turned: FrameTurn,
    copyOf: string | null,
  ): Promise<ModelFileOutcome>;
  importWorldFiles(
    files: ReadonlyMap<string, Uint8Array>,
    name: string,
  ): Promise<FileActionOutcome>;
}

export type FileActionOutcome = "done" | "refusedUnsaved" | "failed";

export interface ModelFileInput {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly standsInFor?: string;
}

export type ModelImportNotice = "announce" | "pick" | "quiet" | "list" | "offer";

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
      readonly noLattice?: true;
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
  if (error instanceof BundlePartUnloaded) {
    const title = partDisplayTitle(error.part, error.title);
    const name =
      title === error.title ? error.label : `${error.part.replace(/^ldraw:/u, "")} ${title}`;
    const part = { kind: SUBJECT.part, id: error.part, name };
    return { cause: { code: REASON.partMeshUnloaded, subjects: [part] } };
  }
  const carried = reasonOfError(error);
  return carried === null ? {} : { cause: carried };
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
    if (detail !== null) return `Import ${file}: ${detail}`;
    const reason = reasonOfError(error);
    return reason === null
      ? `import failed: ${errorText(error)}`
      : `${worldImportAction(file).name}: ${reasonText(reason)}`;
  };
}

function worldImportReason(error: unknown): Reason {
  const detail = worldImportDetail(error);
  if (detail !== null) return { code: REASON.importRefused, subjects: [], detail };
  return reasonOfError(error) ?? failedBecause(`import failed: ${errorText(error)}`);
}

function partSourceFailed(error: unknown): boolean {
  return (
    libraryFailure(error) ||
    error instanceof BundlePartUnloaded ||
    error instanceof ConnectorsUnread
  );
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

export const FILE_ACTIONS = {
  reopen: { name: "Reopen the world", done: "Reopened" },
  "new world": { name: "New world", done: "Opened new world" },
  open: { name: "Open the world", done: "Opened" },
  delete: { name: "Delete the world", done: "Deleted world" },
  rename: { name: "Rename the world", done: "Renamed world" },
  "saving the plan": { name: "Save the plan file", done: "Saved plan" },
  "opening the plan": { name: "Open the plan file", done: "Opened plan file" },
  "saving the kit": { name: "Save the kit", done: "Saved kit" },
  "placing the kit": { name: "Place the kit", done: "Holding kit" },
  "adding to this world": { name: "Add to this world", done: "Holding" },
  "exporting a builder": { name: "Export a builder's contribution", done: "Exported" },
  "returning a builder's work": { name: "Return a builder's work", done: "Returned" },
  "adding the kit": { name: "Add the kit file", done: "Added kit" },
  "downloading the kit": { name: "Download the kit", done: "Downloaded kit" },
  "removing the kit": { name: "Remove the kit", done: "Removed kit" },
  import: { name: "Import the world file", done: "Imported world" },
  "model import": { name: "Import the model file", done: "Imported" },
  "discarding the unsaved edits": {
    name: "Discard the unsaved edits",
    done: "Went back to the last save of",
  },
  "saving the version": { name: "Save the version", done: "Saved version" },
  "comparing versions": { name: "Compare versions", done: "Compared" },
  "opening the version": { name: "Open the version", done: "Opened version" },
  "deleting the version": { name: "Delete the version", done: "Deleted version" },
  "opening the starter": { name: "Open the starter world", done: "Opened starter world" },
} as const satisfies Readonly<Record<string, OutcomeAction>>;

type FileActionName = keyof typeof FILE_ACTIONS;

const WORLD_REPLACING_ACTIONS: ReadonlySet<FileActionName> = new Set<FileActionName>([
  "reopen",
  "new world",
  "open",
  "import",
  "discarding the unsaved edits",
  "opening the version",
  "opening the starter",
]);

interface WaitingOpenReport {
  readonly action: OutcomeAction;
  readonly object: string;
  readonly report: () => void;
}

interface OpenedReport {
  readonly changes: ReadonlyArray<Change>;
  readonly reasons: ReadonlyArray<Reason>;
  readonly noted: boolean;
}

const SAVE: OutcomeAction = { name: "Save", done: "Saved" };
const EXPORT: OutcomeAction = { name: "Export the world", done: "Exported" };
const EXPORT_LDRAW: OutcomeAction = { name: "Export as LDraw", done: "Exported" };
const ADD_KIT_FILES: OutcomeAction = { name: "Add the kit files", done: "Added" };

function issuesError(issues: ReadonlyArray<Issue>): Error {
  const text = issueText(issues);
  const reason = issuesReason(issues);
  return reason === null ? new Error(text) : new ReasonError(reason, text);
}

function planClosed(planId: string, name: string): ReasonError {
  const reason: Reason = {
    code: REASON.planClosed,
    subjects: [planSubject(planId, name)],
    remedies: [
      { code: REMEDY.reopenPlan, subjects: [] },
      { code: REMEDY.exportAnotherPlan, subjects: [] },
    ],
  };
  return new ReasonError(reason, reasonText(reason));
}

function planFileOverlaps(fileName: string, detail: string): ReasonError {
  const reason: Reason = {
    code: REASON.planFileOverlaps,
    subjects: [{ kind: SUBJECT.file, id: fileName, name: fileName }],
    detail,
    remedies: [
      { code: REMEDY.openInNewWorld, subjects: [] },
      { code: REMEDY.addToThisWorld, subjects: [] },
    ],
  };
  return new ReasonError(reason, reasonText(reason));
}

function failedBecause(detail: string): Reason {
  return { code: REASON.failed, subjects: [], detail };
}

function libraryFailureReason(
  code: ReasonCode,
  part: string,
  remedy: (typeof REMEDY)[keyof typeof REMEDY],
): Reason {
  return {
    code,
    subjects: [{ kind: PART_SUBJECT, id: part, name: part }],
    remedies: [{ code: remedy, subjects: [] }],
  };
}

function failureReason(error: unknown, detail: string): Reason {
  if (error instanceof PartLibraryUnanswered) {
    return libraryFailureReason(REASON.libraryUnanswered, error.part, REMEDY.tryAgain);
  }
  if (error instanceof PartLibraryUnserved) {
    return error.busy
      ? libraryFailureReason(REASON.libraryBusy, error.part, REMEDY.tryInAMinute)
      : libraryFailureReason(REASON.libraryUnserved, error.part, REMEDY.tryAgain);
  }
  return importCause(error).cause ?? failedBecause(detail);
}

function saveRefusal(error: unknown, detail: string): Reason {
  return storageIsFull(error) ? reasonFor(REASON.storageFull) : failedBecause(detail);
}

function unopenableText(issues: ReadonlyArray<Issue>): string {
  const more = issues.length - 1;
  const others = more > 0 ? `, and ${more} more ${more === 1 ? "problem" : "problems"}` : "";
  return `the file couldn't be opened again, so nothing was downloaded (${issueText(issues.slice(0, 1))}${others})`;
}

function quotedName(name: string): string {
  return `"${name}"`;
}

function listedNames(names: ReadonlyArray<string>): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

type WorldOpening = "opened" | "reloaded";

const CREDITS_AWAITED_NOTICE_MS = 1_000;
const CAMERA_SAVE_DELAY_MS = 500;
const SAVE_RETRY_FIRST_MS = 5_000;
const SAVE_RETRY_LONGEST_MS = 300_000;
const NOT_FOLLOWING = (): void => undefined;
const TAKE_RETRY_MS = 250;
const TAKE_POLL_MS = 20;
const TAKE_DEADLINE_MS = 8000;
const GRANT_WAIT_MS = 2000;
const HANDOFF_PASS_MS = 1000;
const HANDOFF_RELEASE_MS = 50;
const UNSEEN = Number.NaN;
const FIRST_WORLD_NAME = "World 1";
const REPLACES_UNTOUCHED_FIRST_WORLD = true;
const NOTHING_STORED: StoredContents = {
  shards: [],
  consists: [],
  models: [],
  sheets: [],
  notes: [],
  stations: [],
  stationRoutes: [],
  stationNextId: 0,
  newerStations: null,
  document: DEFAULT_WORLD_DOCUMENT,
  plans: NO_PLANS,
  groups: GroupTable.empty,
};
const NO_STORED_NUMBERS: ReadonlyMap<string, ReadonlyArray<number>> = new Map();
const MODELS_GRACE_MS = 2000;

interface HeldLibrary {
  readonly files: ReadonlyArray<LibraryImport>;
  readonly numbered: ReadonlyArray<LibraryImport>;
  readonly unread: ReadonlyArray<string>;
}

class OpeningModels {
  private readonly settled = new Set<string>();
  readonly refusals: string[] = [];

  constructor(private readonly awaited: ReadonlySet<string>) {}

  settle(sha256: string, refusal: string | null): boolean {
    if (refusal !== null) this.refusals.push(refusal);
    if (!this.awaited.has(sha256)) return false;
    this.settled.add(sha256);
    return true;
  }

  view(): WorldOpeningView {
    return { models: this.awaited.size, imported: this.settled.size };
  }
}

function lostGroupsText(name: string): string {
  return `Some parts in "${name}" belonged to a group the file no longer lists, so they opened ungrouped.`;
}

function unfinishedOpenText(name: string, error: unknown): string {
  return `"${name}" couldn't finish opening once its models were in (${errorText(error)}), so it stays read-only here and nothing in it changes. Reload the page to open it again.`;
}

function skippedModelsText(name: string, refusals: ReadonlyArray<string>): string {
  return `"${name}" opened without some of its models: ${refusals.join("; ")}. They stay in the world, and what they place is listed as not loaded in the World section.`;
}

function failedModelsText(name: string, failed: ReadonlyArray<string>): string {
  const [models, they] =
    failed.length === 1 ? ["1 model", "It stays"] : [`${failed.length} models`, "They stay"];
  return `"${name}" opened without ${models} that couldn't be loaded this time (${failed.join("; ")}). ${they} in the world, listed as not loaded. Reload the page to try again.`;
}

function lostModelsText(name: string, count: number): string {
  const [models, them] = count === 1 ? ["1 model", "it"] : [`${count} models`, "them"];
  return `"${name}" keeps ${models} it doesn't place, whose file this browser no longer has, so Your models opened without ${them}. Import the file again to bring ${them} back.`;
}

export const IMPORT_LABEL_DIGITS = 8;

function unreadModelText(sha256: string, error: unknown): string {
  return `the file of imported model ${sha256.slice(0, IMPORT_LABEL_DIGITS)} can't be read here: ${errorText(error)}`;
}

function unreadLibraryText(name: string, unread: ReadonlyArray<string>): string {
  const [models, them] =
    unread.length === 1 ? ["1 model", "it"] : [`${unread.length} models`, "them"];
  return `"${name}" keeps ${models} it doesn't place that Your models opened without: ${unread.join("; ")}. The world still keeps ${them}. Reload the page to try again.`;
}

function unshownUnderlayText(name: string, error: unknown): string {
  return `"${name}" opened without its floor plan: ${errorText(error)}. Add the image again to show it.`;
}

function unlistedModelsText(name: string, refusals: ReadonlyArray<string>): string {
  const [first = ""] = refusals;
  const others = refusals.length === 1 ? "" : `, and ${refusals.length - 1} more`;
  return `Some models "${name}" keeps but doesn't place couldn't be added to Your models: ${first}${others}. Their files stay saved with the world and in its exports. Reload the page to try them again.`;
}

function ownBuffer(bytes: Uint8Array): Uint8Array {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes
    : bytes.slice();
}

const STARTER_ACTION = "opening the starter";
const UNSAVED_REFUSED_ACTIONS: ReadonlyMap<string, string> = new Map([
  ["new world", "start a new world"],
  ["open", "open another world"],
  ["delete", "delete a world"],
  ["import", "import a world"],
  [STARTER_ACTION, "open a starter world"],
  ["reopen", "reopen this world"],
  ["opening the version", "open a version"],
]);

function unsavedRefusalText(action: FileActionName, refusal: Reason): string {
  return `Can't ${UNSAVED_REFUSED_ACTIONS.get(action) ?? action} yet: ${reasonText(refusal)}`;
}

function unusedWorldName(
  name: string,
  worlds: ReadonlyArray<Pick<WorldIndexEntry, "name">>,
): string {
  return unusedName(name, new Set(worlds.map((world) => world.name)), WORLD_NAME_MAX_LENGTH);
}

function versionWorldName(world: string, version: string): string {
  const suffix = `, ${version}`;
  const room = WORLD_NAME_MAX_LENGTH - suffix.length;
  return room > 0 ? `${world.slice(0, room).trimEnd()}${suffix}` : version;
}

function firstFreeWorldName(worlds: ReadonlyArray<Pick<WorldIndexEntry, "name">>): string {
  return firstNumberedName("World", new Set(worlds.map((world) => world.name)));
}

export function newWorldName(
  typed: string,
  worlds: ReadonlyArray<Pick<WorldIndexEntry, "name">>,
): string {
  const trimmed = typed.trim();
  return trimmed === "" ? firstFreeWorldName(worlds) : unusedWorldName(trimmed, worlds);
}

export function unusedVersionName(
  versions: ReadonlyArray<Pick<WorldVersionEntry, "name">>,
): string {
  const taken = new Set(versions.map((version) => version.name));
  let number = versions.length + 1;
  while (taken.has(`Version ${number}`)) number++;
  return `Version ${number}`;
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
  stations: StoredStations | null,
): Decoded<StoredContents> {
  const plans = planStateOf(manifest);
  if (!plans.ok) return plans;
  const newer = isNewerStations(stations) ? stations : null;
  const kept = stations === null || isNewerStations(stations) ? null : stations;
  return {
    ok: true,
    value: {
      shards,
      consists: manifest.consists ?? [],
      models: manifest.models ?? [],
      sheets: manifest.sheets ?? [],
      notes: worldNotes(notes),
      stations: kept?.stations ?? [],
      stationRoutes: kept?.routes ?? [],
      signals: kept?.signals ?? [],
      stationNextId: kept === null ? 0 : (kept.nextId ?? nextStationIdOf(kept.stations)),
      newerStations: newer,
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
  stations: StoredStations | null,
): StoredContents {
  const stored = storedContents(manifest, shards, notes, stations);
  if (!stored.ok) {
    throw new Error(`world "${manifest.name}" can't be opened: ${issueText(stored.issues)}`);
  }
  return stored.value;
}

function openedLayers(document: WorldDocument): LayerTable {
  const table = LayerTable.of(document.layers, "layers");
  if (!table.ok)
    throw new Error(`a decoded world's layers are refused: ${issueText(table.issues)}`);
  return table.value.withDefaultLayers();
}

const NO_STORED_NAMES: StoredNames = { stored: new Map(), taken: NO_STORED_NUMBERS };

interface CarriedPlan {
  readonly name: string;
  readonly tables: number;
}

interface MemberFile extends CarriedMemberFile {
  readonly name: string;
  readonly bundleVersion: string;
  readonly innerGroups: ReadonlyArray<GroupRecordV2>;
  readonly imports: ReadonlyArray<ImportedFile>;
  readonly leftOut: ReadonlyArray<LeftOutPieceV2>;
  readonly builders: ReadonlyArray<ContributorRecordV2>;
  readonly notes: number;
  readonly stationsLeft: ReadonlyArray<string>;
  readonly layers: number;
  readonly plans: ReadonlyArray<CarriedPlan>;
  readonly missing?: PlanMissingPieces;
}

const PLAN_ARCHIVE_SUFFIX = /(?:\.brrplan)?\.zip$/iu;
const NOT_A_PLAN = `${MANIFEST_FILE}.format`;

function planFileName(fileName: string, plan: PlanRecordV2): string {
  const stem = fileName.replace(PLAN_ARCHIVE_SUFFIX, "").trim();
  return decode(WorldName, stem, "name").ok ? stem : plan.name;
}

function countedText(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function joinedList(items: ReadonlyArray<string>): string {
  const last = items.at(-1) ?? "";
  return items.length < 2 ? last : `${items.slice(0, -1).join(", ")} and ${last}`;
}

function planLeftBehind({ name, tables }: CarriedPlan): string {
  return tables === 0
    ? `the room of ${name}`
    : `the room and ${countedText(tables, "table", "tables")} of ${name}`;
}

function cantLoad(items: UnloadedItems | null, one: string, many: string): ReadonlyArray<string> {
  return items === null
    ? []
    : [`${countedText(items.count, one, many)} this app can't load (${items.parts})`];
}

function alreadyLeftOut(pieces: ReadonlyArray<LeftOutPieceV2>): ReadonlyArray<string> {
  return [...Map.groupBy(pieces, ({ layout }) => layout)].map(([layout, left]) => {
    const names = tallied(left.map(({ name }) => name));
    return `${countedText(left.length, "piece", "pieces")} already left out of ${layout} (${names})`;
  });
}

function stationsLeft(file: StoredStations | undefined): ReadonlyArray<string> {
  if (file === undefined) return [];
  if (isNewerStations(file)) return ["its stations"];
  const stations = file.stations.length;
  const signals = file.signals?.length ?? 0;
  return [
    ...(stations === 0 ? [] : [`its ${countedText(stations, "station", "stations")}`]),
    ...(signals === 0 ? [] : [`its ${countedText(signals, "signal", "signals")}`]),
  ];
}

interface MemberTrain {
  readonly label: string;
  readonly loaded: boolean;
}

function railAgainText(trains: ReadonlyArray<MemberTrain>, state: string): string {
  const loaded = trains.filter((train) => train.loaded);
  if (loaded.length === 0) return "";
  const all = trains.length === 1 ? "the train" : "the trains";
  const named =
    loaded.length === trains.length ? all : joinedList(loaded.map(({ label }) => label));
  return ` Set ${named} on the rails again${state === "was added" ? "." : " once it's placed."}`;
}

function leftBehindText(
  member: MemberFile,
  trains: ReadonlyArray<MemberTrain>,
  { unloaded, unloadedTrack }: LeftUnloaded,
  state = "is held",
): string | null {
  const left = [
    ...cantLoad(unloaded, "placement", "placements"),
    ...cantLoad(unloadedTrack, "track piece", "track pieces"),
    ...alreadyLeftOut(member.leftOut),
    ...(trains.length === 0
      ? []
      : [
          `its ${trains.length === 1 ? "train" : `${trains.length} trains`} ${joinedList(trains.map(({ label }) => label))}`,
        ]),
    ...(member.notes === 0 ? [] : [`its ${countedText(member.notes, "note", "notes")}`]),
    ...member.stationsLeft,
    ...(member.layers === 0 ? [] : [`its ${countedText(member.layers, "layer", "layers")}`]),
    ...member.plans.map(planLeftBehind),
    ...(member.missing ? missingNamed(member.missing) : []),
  ];
  if (left.length === 0) return null;
  return `${member.name} ${state} without ${joinedList(left)}.${railAgainText(trains, state)}`;
}

function carriedShards(
  document: WorldDocument,
  shards: ReadonlyArray<WorldShardV2>,
): CarriedShards {
  const groups = groupTable(document);
  return {
    shards: shards.map((shard) => ({
      ...shard,
      placements: shard.placements.map((placement) => {
        const owner = builderOf(placement.owner, placement.group, groups);
        return owner === null ? placement : { ...placement, owner };
      }),
      track: shard.track.map((piece) => {
        const owner = builderOf(piece.owner, piece.group, groups);
        return owner === null ? piece : { ...piece, owner };
      }),
    })),
    builders: document.contributors ?? [],
  };
}

function addedLayersUsed(shards: ReadonlyArray<WorldShardV2>): number {
  const used = shards.flatMap((shard) =>
    [...shard.placements, ...shard.track].flatMap(({ layer }) => layer ?? []),
  );
  return new Set(used).size;
}

function expectCarried(
  referenced: Iterable<string>,
  imports: ReadonlyArray<Pick<ImportedFile, "sha256">>,
): void {
  const carried = new Set(imports.map((file) => file.sha256));
  for (const sha256 of referenced) {
    if (!carried.has(sha256)) {
      throw new Error(`it places an imported file (sha256 ${sha256}) that isn't stored here`);
    }
  }
}

function memberWorld({ manifest, shards, notes, stations, imports }: WorldFiles): MemberFile {
  const plans = planStateOf(manifest);
  if (!plans.ok) throw new Error(issueText(plans.issues));
  const trains = manifest.consists ?? [];
  const brought = referencedImports(shards, trains);
  expectCarried(referencedImports(shards, trains, manifest.models ?? []), imports);
  return {
    name: manifest.name,
    bundleVersion: manifest.bundleVersion,
    ...carriedShards(manifest, shards),
    innerGroups: manifest.groups ?? [],
    imports: imports.filter((file) => brought.has(file.sha256)),
    leftOut: manifest.leftOut ?? [],
    trains,
    builders: manifest.contributors ?? [],
    notes: worldNotes(notes).length,
    stationsLeft: stationsLeft(stations),
    layers: addedLayersUsed(shards),
    plans: plans.value.regions.map(({ name, footprint }) => ({
      name,
      tables: footprint.tables.length,
    })),
  };
}

const KIT_LEAVES = "a kit carries parts and track only";
const PLAN_LEAVES = "a plan file carries no trains";

interface PackedPlan {
  readonly exported: ExportedWorld;
  readonly trainsLeft: ReadonlyArray<string>;
  readonly missing: PlanMissingPieces | null;
  readonly labelsLeft: MemberLabels;
}

function namesOf(trains: ReadonlyArray<string>): string {
  return trains.toSorted().join(", ");
}

function trainsLeftNote(trains: ReadonlyArray<string>, why: string): string | null {
  if (trains.length === 0) return null;
  return `${trains.length === 1 ? "Train" : "Trains"} left behind: ${namesOf(trains)} (${why})`;
}

function trainsNamed(trains: ReadonlyArray<string>): string {
  return `${trains.length === 1 ? "the train" : "the trains"} ${namesOf(trains)}`;
}

function missingLeft(count: number, item: string, unmet: string): string[] {
  return count === 0 ? [] : [`${countedText(count, item, `${item}s`)} that couldn't be ${unmet}`];
}

function missingNamed(missing: PlanMissingPieces | null): string[] {
  if (missing === null) return [];
  return [
    ...missingLeft(missing.leftOut.length, "layout piece", "placed"),
    ...missingLeft(missing.placements.length, "placement", "loaded"),
    ...missingLeft(missing.track.length, "track piece", "loaded"),
  ];
}

function labelLeft(what: string, count: number, one: string, many: string): string[] {
  return count === 0
    ? []
    : [`the ${count === 1 ? what : `${what}s`} of ${countedText(count, one, many)}`];
}

function itemsLeft(count: number, one: string): string[] {
  return count === 0 ? [] : [countedText(count, one, `${one}s`)];
}

const NOTE_NOUNS = {
  zone: "zone",
  text: "label",
  ruler: "ruler",
  legend: "legend",
} as const satisfies Record<NoteRecordV2["kind"], string>;

function labelsNamed(labels: MemberLabels): string[] {
  const { names, builders, trackBuilders, groups, layers, notes, stations, signals } = labels;
  return [
    ...labelLeft("name", names, "model", "models"),
    ...labelLeft("builder", builders, "model", "models"),
    ...labelLeft("builder", trackBuilders, "track piece", "track pieces"),
    ...itemsLeft(groups, "group"),
    ...itemsLeft(layers, "layer"),
    ...Object.entries(NOTE_NOUNS).flatMap(([kind, noun]) =>
      itemsLeft(notes.filter((note) => note === kind).length, noun),
    ),
    ...itemsLeft(stations, "station"),
    ...itemsLeft(signals, "signal"),
  ];
}

function ownedCount(items: ReadonlyArray<{ readonly owner?: number }>): number {
  return items.filter(({ owner }) => owner !== undefined).length;
}

function venueBuildersNamed(plan: PlanRegion | undefined): string[] {
  if (!plan) return [];
  const { tables, aisles } = plan.footprint;
  return [
    ...labelLeft("builder", ownedCount(tables), "table", "tables"),
    ...labelLeft("builder", ownedCount(aisles), "aisle", "aisles"),
  ];
}

function extrasText(trains: ReadonlyArray<string>, notes: boolean, stations: boolean): string {
  const parts = [
    ...(notes ? ["notes"] : []),
    ...(stations ? ["stations"] : []),
    ...(trains.length > 0 ? [trainsNamed(trains)] : []),
  ];
  const last = parts.pop() ?? "";
  return parts.length === 0 ? last : `${parts.join(", ")} and ${last}`;
}

const KIT_SHELVES: Readonly<Record<KitLibrary, string>> = {
  personal: "Personal kits",
  club: "Club kits",
};

function trainsSkipped(trains: ReadonlyArray<string>): Change[] {
  if (trains.length === 0) return [];
  return [
    {
      kind: "skipped",
      subject: { kind: SUBJECT.train, id: "trains" },
      count: trains.length,
      reason: 0,
    },
  ];
}

function modelFilesSkipped(missing: ReadonlyArray<string>): Change[] {
  if (missing.length === 0) return [];
  return [
    {
      kind: "skipped",
      subject: { kind: SUBJECT.file, id: "model-files" },
      count: missing.length,
      reason: 0,
    },
  ];
}

function modelFilesMissing(missing: ReadonlyArray<string>): Reason[] {
  if (missing.length === 0) return [];
  const models = joinedList(missing.map((sha256) => sha256.slice(0, IMPORT_LABEL_DIGITS)));
  const detail =
    missing.length === 1
      ? `this browser doesn't have the file of imported model ${models}, so the export keeps where it stands and lists it as not loaded`
      : `this browser doesn't have the files of imported models ${models}, so the export keeps where they stand and lists them as not loaded`;
  return [{ code: REASON.explained, subjects: [], detail }];
}

function lastEditsMissing(lacksLastEdits: boolean): Reason[] {
  if (!lacksLastEdits) return [];
  const detail =
    "the layout engine stopped before your last edits were applied, so the export doesn't have them";
  return [{ code: REASON.explained, subjects: [], detail }];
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

class NextLease {
  stopFollowing: () => void = NOT_FOLLOWING;
  savedWhileOpening = false;
  readonly heldElsewhere: boolean;

  constructor(readonly lease: WorldLease) {
    this.heldElsewhere = !lease.exclusive;
  }
}

export interface WorldUnderlay {
  readonly record: UnderlayRecordV2;
  readonly file: ImportedFile;
}

interface OpenWorld {
  readonly id: string | null;
  readonly name: string;
  readonly pinnedBundleVersion: string;
  readonly openMs: number;
  readonly document: WorldDocument;
  readonly newerStations: NewerStationsFile | null;
  readonly partUnread?: string;
  readonly underlay: WorldUnderlay | null;
}

function readOnlyText({ partUnread, newerStations }: OpenWorld): string | null {
  if (partUnread !== undefined) return partUnread;
  return newerStations === null ? null : newerStationsText(newerStations);
}

async function underlayOf(
  manifest: WorldManifestV2,
  fileOf: (sha256: string) => Promise<ImportedFile | undefined>,
): Promise<WorldUnderlay | null> {
  const record = manifest.underlay;
  if (!record) return null;
  const file = await fileOf(record.image);
  if (!file) throw new Error(`its floor-plan underlay (sha256 ${record.image}) isn't stored here`);
  if (underlayImageType(file.bytes) === null) {
    throw new Error(`its floor-plan underlay ${file.name} ${NOT_AN_UNDERLAY_IMAGE}`);
  }
  return { record, file };
}

function withoutUnderlay({ underlay: _underlay, ...document }: WorldDocument): WorldDocument {
  return document;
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
  readonly versionsLimit = MOST_VERSIONS;
  private savedVersions: ReadonlyArray<WorldVersionEntry> = [];

  get versions(): ReadonlyArray<WorldVersionEntry> {
    return this.savedVersions;
  }
  private readonly listeners = new Set<() => void>();
  private state: WorldSessionView = {
    world: null,
    opening: null,
    loadingLibrary: null,
    worlds: [],
    kits: [],
    fileError: null,
    fileNote: null,
    storageError: null,
    storageWarnings: [],
    readOnly: false,
    savedElsewhere: false,
    unsavedEdits: false,
    openingFile: null,
    creditsAwaited: false,
    worldRetry: null,
    storageKept: "unknown",
    importCompaction: { status: "waiting" },
  };
  private edited: IEditedWorld | null = null;
  private retryOpening: (() => Promise<FileActionOutcome>) | null = null;
  private bundleVersion = "";
  private readonly dirty = new DirtyShards();
  private readonly savedNotes = new SavedNoteShards();
  private current: OpenWorld | null = null;
  private worldOpenings = 0;
  private cameraDirty = false;
  private undoHistoryKept: { readonly revision: number } | null = null;
  private undoHistorySaving: { readonly revision: number } | null = null;
  private undoHistoryOpening: UndoHistoryOpening = {
    id: null,
    revision: 0,
    contents: 0,
    history: null,
    pending: false,
  };
  private undoHistoryDirty = false;
  private consistsDirty = false;
  private notesDirty = false;
  private documentDirty = false;
  private plans: PlanState = NO_PLANS;
  private plansDirty = false;
  private readonly lastView = new ViewRecord();
  private saveScheduled = false;
  private cameraSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private cameraSaveDueMs = 0;
  private saveRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private saveRetryDelayMs = SAVE_RETRY_FIRST_MS;
  private fileQueue: Promise<void> = Promise.resolve();
  private addingToWorld = false;
  private openingModels: OpeningModels | null = null;
  private libraryModels: OpeningModels | null = null;
  private openedWhenIn: WaitingOpenReport | null = null;
  private modelsIn: Promise<void> = Promise.resolve();
  private creditsView: Promise<CreditsView> | null = null;
  private lease: WorldLease | null = null;
  private readonly tab = `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  private stopHearing: () => void = NOT_FOLLOWING;
  private grantTimer: ReturnType<typeof setTimeout> | null = null;
  private grantedTab: string | null = null;
  private handedTo: string | null = null;
  private intended: { readonly tab: string; readonly until: number } | null = null;
  private taking: Promise<boolean> | null = null;
  private tookOver = false;
  private stopFollowingSaves: () => void = NOT_FOLLOWING;
  private readonly stopHearingDeletes: () => void;
  private readonly reloadsQueued = new Set<WorldLease>();
  private saveFailed = false;
  private lastSaveError: string | null = null;
  private saveRetryable = false;
  private copyCheckError: string | null = null;
  private errorsBeingRetried: ReadonlyArray<string | null | undefined> = [];
  private retryFailed = false;
  private copyLost = false;
  private contentsOpen = 0;
  private copyLostText: string | null = null;
  private unstoredModels: ReadonlyArray<string> = [];
  private readonly exportedModels = new Map<string, Set<string>>();
  private unwatchStoredCopy: () => void = NOT_WATCHING;
  private actionFailure: { readonly key: string; readonly fileError: string } | null = null;
  private savePending = false;
  private worldSavesInFlight = 0;
  private savedReports = 0;
  private sheetSetWritesInFlight = 0;
  private contentSaving = false;
  private lastSheetSetWrite: Promise<void> = Promise.resolve();
  private discarding = false;
  private lateEditsStoredIn: string | null = null;
  private restoringWorld: string | null = null;
  private openSheetSets: SheetSetStore | null = null;
  private newestSheetSets: {
    readonly worldId: string;
    readonly record: StoredSheetSets;
    readonly store: SheetSetStore;
  } | null = null;
  private unstoredSheetSets: UnstoredSheetSets | null = null;
  private readonly importedFiles = new Map<string, LibraryImport>();
  private readonly unlistedFiles = new Map<string, LibraryImport>();
  private readonly unstoredFiles = new Set<string>();
  private readonly refusedStorage = new Set<string>();
  private ungrouped: ReadonlyArray<SuperChunk> = [];
  private savesDuringAction: Promise<void> | null = null;
  private readonly foundFileNames = new Map<string, string>();
  private readonly unstoredOffers = new Set<string>();
  private readonly releasedOffers = new Map<string, LibraryImport>();
  private keptModels = new Set<string>();
  private unreadConnectorsWarning: string | null = null;
  private comparedVersion: number | null = null;
  private readonly deletedWorlds = new Set<string>();
  private readonly deletedHere = new Set<string>();
  private watchedChecksLeft = WATCHED_CHECKS;
  private renamingOnly = false;
  private pictureHeld = false;
  private readSinceListed: { readonly id: string } | null = null;

  constructor(
    @inject(WORLD_REPOSITORY) private readonly repository: IWorldRepository,
    @inject(WORLD_PICTURES) private readonly pictures: IWorldPictures,
    @inject(WORLD_LOCKS) private readonly locks: IWorldLocks,
    @inject(WORLD_SAVES) private readonly saves: IWorldSaves,
    @inject(WORLD_DELETIONS) private readonly deletions: IWorldDeletions,
    @inject(EDITOR_CAMERA) private readonly camera: IEditorCamera,
    @inject(CREDITS) private readonly credits: ICredits,
    @inject(TRADEMARK_DISCLAIMER) private readonly disclaimer: string,
    @inject(PLAN_SHEET_SERVICE) private readonly sheets: IPlanSheetService,
    @inject(BOM_SERVICE) private readonly boms: IBomService,
    @inject(EVENT_DETAILS)
    private readonly events: Pick<IEventDetails, "event" | "restore">,
    @inject(LAYER_SERVICE) private readonly layers: Pick<ILayerService, "table" | "reset">,
    @inject(PERSISTENT_STORAGE) private readonly storage: PersistentStorage | null,
    @inject(PERSISTENCE_REQUESTS)
    private readonly persistence: Pick<IPersistenceRequests, "onSettled">,
    @inject(ASSET_CACHE) private readonly assets: Pick<IAssetCache, "clear">,
    @inject(BAKE_CACHE) private readonly bakes: Pick<IAssetCache, "clear">,
    @inject(IMPORT_COMPACTOR) private readonly compactor: IImportCompactor,
    @inject(PLAN_SERVICE) private readonly planService: Pick<
      IPlanService,
      "onRenamed" | "plans" | "settle" | "editsWaiting" | "onEditsWaiting"
    >,
    @inject(OUTCOMES) private readonly outcomes: IOutcomes,
    @inject(CONTRIBUTOR_ROSTER)
    private readonly roster: Pick<IContributorRoster, "contributors" | "restore" | "onEdit">,
    @inject(SHEET_SETS)
    private readonly sheetSets: Pick<
      ISheetSets,
      "showWorld" | "storeAgain" | "loading" | "subscribe" | "records" | "restore"
    >,
  ) {
    roster.onEdit(() => this.documentEdited());
    this.stopHearingDeletes = deletions.listen((id) => this.deletedElsewhere(id));
    this.stopHearingPlanEdits = this.planService.onEditsWaiting(this.planEditsWaitingChanged);
  }

  private readonly stopHearingPlanEdits: () => void;

  private stopHearingEditorEdits: () => void = () => undefined;
  private disposed = false;

  private planEditsWaiting(): boolean {
    return (
      !this.state.readOnly &&
      (this.planService.editsWaiting() || this.edited?.queuedEditsWaiting?.() === true)
    );
  }

  private inputWaiting(): boolean {
    return (
      this.planEditsWaiting() || (!this.state.readOnly && this.edited?.clicksWaiting?.() === true)
    );
  }

  private pendingEditsStopped(): boolean {
    return this.disposed || this.edited?.layoutStopped?.() === true;
  }

  private async waitForPendingEdits(): Promise<void> {
    while (!this.discarding && this.planEditsWaiting() && !this.pendingEditsStopped()) {
      this.edited?.resumeQueuedEdits?.();
      await new Promise<void>((resolve) => {
        const stops: Array<() => void> = [];
        const check = (): void => {
          if (!this.discarding && this.planEditsWaiting() && !this.pendingEditsStopped()) return;
          this.pendingEditWaits.delete(check);
          for (const stop of stops) stop();
          resolve();
        };
        this.pendingEditWaits.add(check);
        stops.push(this.planService.onEditsWaiting(check));
        const stopEditor = this.edited?.onQueuedEdits?.(check);
        if (stopEditor) stops.push(stopEditor);
      });
    }
  }

  private readonly pendingEditWaits = new Set<() => void>();

  private pendingEditsDetail(): string {
    return this.pendingEditsStopped()
      ? "the layout engine stopped before all edits were applied; reload the page to reopen the saved world"
      : "some edits are still waiting to be applied";
  }

  private async savePendingEditsNow(): Promise<void> {
    await this.saveNow();
    while (
      !this.discarding &&
      this.planEditsWaiting() &&
      !this.pendingEditsStopped() &&
      this.canSave()
    ) {
      await this.saveNow();
    }
    const opening = this.undoHistoryOpening;
    if (opening.unread && !this.discarding && this.canSave()) {
      await this.recoverUndoHistory(opening);
    } else if (opening.deferred && !this.discarding) {
      if (
        opening.pending &&
        !opening.read &&
        opening.id !== null &&
        this.undoHistoryActive(opening) &&
        this.canSave()
      ) {
        try {
          await this.repository.undoHistory(opening.id);
          opening.read = true;
        } catch {
          return;
        }
      }
      await this.writeRecoveredUndoHistory(opening);
    }
  }

  private async saveBeforeExport(): Promise<void> {
    if (this.current !== null && this.openBrokeOff()) {
      throw new Error("the open world isn't shown whole; reload the page to open it again");
    }
    await this.savePendingEditsNow();
    if (this.planEditsWaiting() && this.pendingEditsStopped()) {
      await this.lastSheetSetWrite;
      const id = this.current?.id;
      if (id !== null && id !== undefined && this.state.storageError === null) {
        await this.deletedWorld(id);
      }
    }
    if (this.planEditsWaiting() && !this.exportsWithoutPendingEdits()) {
      throw new Error(`Can't export yet: ${this.pendingEditsDetail()}`);
    }
  }

  private exportsWithoutPendingEdits(): boolean {
    return (
      this.pendingEditsStopped() &&
      (this.state.storageError !== null ||
        this.unsavedContent() ||
        this.copyLost ||
        this.sheetSetsUnsaved() ||
        this.openWorldDeleted())
    );
  }

  private readonly planEditsWaitingChanged = (): void => {
    const current = this.current;
    const save = this.state.world?.save;
    if (current && !this.saveFailed) {
      if (
        this.inputWaiting() &&
        this.pendingEditsStopped() &&
        (save === "saved" || save === "saving")
      ) {
        this.setWorldView(current, { save: "failed" });
      } else if (this.inputWaiting() && save === "saved") {
        this.setWorldView(current, { save: "saving" });
      } else if (!this.inputWaiting() && save === "saving" && this.worldSavesInFlight === 0) {
        this.setWorldView(current, { save: this.settledSave() });
      }
    }
    this.syncUnsaved();
  };

  dispose(): void {
    this.disposed = true;
    this.pictures.dispose();
    this.stopUndoHistoryRetry();
    for (const release of this.pendingEditWaits) release();
    this.stopHearingEditorEdits();
    this.stopHearingPlanEdits();
    this.stopRetryingSave();
    this.stopHearingDeletes();
    this.stopWatchingStoredCopy();
    this.releaseLease();
    this.stopFollowingSaves();
    this.stopFollowingSaves = NOT_FOLLOWING;
    this.deletions.close?.();
    this.saves.close?.();
  }

  private deletedElsewhere(id: string): void {
    if (this.current?.id === id || !this.state.worlds.some((world) => world.id === id)) return;
    this.update({ worlds: this.state.worlds.filter((world) => world.id !== id) });
  }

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
    if (moved !== null) reasons.push(moved);
    if (unloaded !== null) {
      reasons.push(unloaded.reason);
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
    this.onceOpen(action, object, () => {
      const { changes, reasons, noted } = this.openedReport(base);
      this.reportDone(action, object, changes, reasons, noted ? "document" : quiet);
    });
  }

  private onceOpen(action: OutcomeAction, object: string, report: () => void): void {
    if (this.openingModels === null) report();
    else this.openedWhenIn = { action, object, report };
  }

  private openUnfinished(fileError: string): void {
    const waiting = this.openedWhenIn;
    this.openedWhenIn = null;
    this.update({ fileError });
    const action =
      waiting === null ? FILE_ACTIONS.open : { ...waiting.action, object: waiting.object };
    reportRefused(this.outcomes, action, failedBecause(fileError), "document");
  }

  private failed(action: FileActionName, fileError: string): void {
    this.update({ fileError });
    reportRefused(this.outcomes, FILE_ACTIONS[action], failedBecause(fileError), "document");
  }

  view(): WorldSessionView {
    return this.state;
  }

  modelFileName(sha256: string): string | null {
    return this.importedFiles.get(sha256)?.name ?? this.foundFileNames.get(sha256) ?? null;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private update(patch: Partial<WorldSessionView>): void {
    this.state = { ...this.state, ...patch };
    const refusal = this.current === null ? null : readOnlyText(this.current);
    if (refusal !== null) {
      this.state = {
        ...this.state,
        readOnly: true,
        fileError: this.state.fileError ?? refusal,
        storageWarnings: this.state.storageWarnings.includes(refusal)
          ? this.state.storageWarnings
          : [...this.state.storageWarnings, refusal],
      };
    }
    for (const listener of this.listeners) listener();
  }

  async start(edited: IEditedWorld, bundleVersion: string): Promise<void> {
    this.stopHearingEditorEdits();
    this.edited = edited;
    this.stopHearingEditorEdits =
      edited.onQueuedEdits?.(this.planEditsWaitingChanged) ?? (() => undefined);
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
    const { consists, groups, allowThirdParty, leftOut } = this.editedWorld().contents();
    const event = this.events.event();
    const {
      groups: _opened,
      allowThirdParty: _stored,
      leftOut: _openedLeftOut,
      contributors: _listed,
      ...document
    } = worldDocument(current.document);
    const contributors = this.roster.contributors();
    const models = [...this.keptModels].toSorted();
    return {
      name: current.name,
      bundleVersion: this.bundleVersion,
      view: this.camera.storedView(),
      disclaimer: this.disclaimer,
      ...(consists.length > 0 ? { consists: [...consists] } : {}),
      ...(models.length > 0 ? { models } : {}),
      ...withPlanState({ ...document, layers: [...this.layers.table().layers] }, this.plans),
      ...(event === null ? {} : { event }),
      ...(groups.groups.length > 0 ? { groups: [...groups.groups] } : {}),
      ...(contributors.length > 0 ? { contributors: [...contributors] } : {}),
      ...(allowThirdParty ? { allowThirdParty: true } : {}),
      ...(leftOut.length > 0 ? { leftOut: [...leftOut] } : {}),
    };
  }

  private sheetSetsLoaded(): Promise<void> {
    if (!this.sheetSets.loading()) return Promise.resolve();
    return new Promise((resolve) => {
      const stop = this.sheetSets.subscribe(() => {
        if (this.sheetSets.loading()) return;
        stop();
        resolve();
      });
    });
  }

  private exportedHeader(current: OpenWorld): WorldHeader {
    const sheets = this.plans.regions.flatMap((region, plan) => {
      const sets = this.sheetSets.records(region.id);
      return sets ? [{ plan, sets: [...sets] }] : [];
    });
    const { underlay, ...header } = this.header(current);
    return {
      ...header,
      ...(underlay === undefined || current.underlay === null ? {} : { underlay }),
      ...(sheets.length > 0 ? { sheets } : {}),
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

  undoHistoryEdited(): void {
    if (this.state.readOnly) return;
    this.undoHistoryDirty = true;
    this.scheduleSave();
  }

  documentEdited(): void {
    if (this.state.readOnly) return;
    this.documentDirty = true;
    this.scheduleSave();
  }

  underlay(): WorldUnderlay | null {
    return this.current?.underlay ?? null;
  }

  editUnderlay(
    change: (held: WorldUnderlay | null) => Promise<WorldUnderlay | null>,
  ): Promise<boolean> {
    return this.inFileQueue(async () => {
      const current = this.current;
      if (!current) return true;
      const next = await change(current.underlay);
      if (next === current.underlay) return true;
      if (worldReadOnly(this.state)) return false;
      if (next && next.file !== current.underlay?.file && this.state.storageError === null) {
        await this.withRoomToStore(async () =>
          this.repository.putImportedFiles([await this.storedUnderlayFile(next.file)]),
        );
      }
      const opened = this.current;
      if (opened?.id !== current.id) return false;
      this.current = {
        ...opened,
        document: next
          ? { ...opened.document, underlay: next.record }
          : withoutUnderlay(opened.document),
        underlay: next,
      };
      this.documentDirty = true;
      this.scheduleSave();
      this.update({});
      return true;
    });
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
      this.undoHistoryDirty ||
      this.dirty.size > 0 ||
      this.consistsDirty ||
      this.notesDirty ||
      this.documentDirty ||
      this.plansDirty
    );
  }

  private scheduleSave(): void {
    const current = this.current;
    if (
      current &&
      readOnlyText(current) === null &&
      this.unsavedContent() &&
      this.state.world?.save === "saved"
    ) {
      this.setWorldView(current, { save: "saving" });
    }
    this.syncUnsaved();
    if (current && readOnlyText(current) !== null) return;
    if (this.saveScheduled) return;
    this.saveScheduled = true;
    setTimeout(() => {
      this.saveScheduled = false;
      this.saveInTurn();
    }, 0);
  }

  private saveInTurn(): void {
    if (this.savesDuringAction === null) {
      void this.inFileQueue(() => this.saveNow());
    } else {
      this.savesDuringAction = this.savesDuringAction.then(() => this.saveNow());
    }
  }

  private async savingMeanwhile<T>(work: () => Promise<T>): Promise<T> {
    if (this.savesDuringAction !== null) return work();
    this.savesDuringAction = this.saveNow();
    try {
      return await work();
    } finally {
      const saves: Promise<void> = this.savesDuringAction;
      this.savesDuringAction = null;
      await saves;
    }
  }

  pollCamera(): void {
    if (this.camera.matchesView(this.lastView)) {
      if (this.cameraSaveTimer !== null && this.camera.isHeld()) this.postponeCameraSave();
      return;
    }
    this.camera.copyView(this.lastView);
    if (this.current !== null) this.cameraMoved();
  }

  private postponeCameraSave(): void {
    this.cameraSaveDueMs = performance.now() + CAMERA_SAVE_DELAY_MS;
  }

  private cameraMoved(): void {
    this.cameraDirty = true;
    this.postponeCameraSave();
    if (this.cameraSaveTimer === null) {
      this.cameraSaveTimer = setTimeout(this.saveSettledCamera, CAMERA_SAVE_DELAY_MS);
    }
  }

  private readonly saveSettledCamera = (): void => {
    if (this.camera.isHeld()) this.postponeCameraSave();
    const remainingMs = this.cameraSaveDueMs - performance.now();
    if (remainingMs > 0) {
      this.cameraSaveTimer = setTimeout(this.saveSettledCamera, remainingMs);
      return;
    }
    this.cameraSaveTimer = null;
    this.saveInTurn();
  };

  private async withRoomToStore<T>(store: () => Promise<T>): Promise<T> {
    try {
      return await store();
    } catch (error) {
      if (!storageIsFull(error)) throw error;
      assetCacheWrites.forget();
      await clearSavedCoverage();
      await Promise.all([
        ...[this.assets, this.bakes].map((cache) => cache.clear().catch(() => undefined)),
        releaseOfflineData(),
      ]);
      return store();
    }
  }

  private async keepUndoHistory(
    id: string,
    history: Promise<unknown> | null,
    opening: UndoHistoryOpening,
  ): Promise<void> {
    if (history === null) return;
    const revision = this.undoHistorySaving;
    try {
      const value = await history;
      if (opening.unread || (opening.pending && !opening.read) || opening.recovering) {
        opening.deferred = true;
        if (this.undoHistoryOpening === opening) this.undoHistoryKept = null;
        return;
      }
      await this.repository.putUndoHistory(id, value);
      if (this.undoHistoryOpening === opening) this.undoHistoryKept = revision;
    } catch {
      if (this.undoHistoryOpening === opening) this.undoHistoryKept = null;
      await this.repository.putUndoHistory(id, null).catch(() => undefined);
    }
  }

  private undoHistoryToKeep(): Promise<unknown> | null {
    const edited = this.editedWorld();
    const revision = edited.undoHistoryRevision();
    const opening = this.undoHistoryOpening;
    if (opening.unread || (opening.pending && !opening.read) || opening.recovering) {
      if (opening.unread || opening.recovering || opening.revision !== revision) {
        opening.deferred = true;
      }
      return null;
    }
    if (opening.pending && opening.revision === revision) return null;
    if (this.undoHistoryKept !== null && this.undoHistoryKept.revision === revision) return null;
    this.undoHistorySaving = { revision };
    return edited.undoHistory();
  }

  private awaitUndoHistory(): UndoHistoryOpening {
    const edited = this.editedWorld();
    const opening = this.undoHistoryOpening;
    opening.revision = edited.undoHistoryRevision();
    opening.history = edited.pendingUndoHistory();
    opening.pending = true;
    this.undoHistoryKept = { revision: opening.revision };
    return opening;
  }

  private isUndoHistoryOpening(opening: UndoHistoryOpening): boolean {
    return (
      this.undoHistoryOpening === opening &&
      opening.pending &&
      this.current?.id === opening.id &&
      this.editedWorld().contentsLoaded() === opening.contents
    );
  }

  private async restoreUndoHistory(id: string, opening = this.undoHistoryOpening): Promise<void> {
    const history = opening.history;
    if (opening.id !== id || history === null || !this.isUndoHistoryOpening(opening)) return;
    let kept: unknown;
    let failed = false;
    try {
      kept = await this.readUndoHistory(id, opening);
      opening.read = true;
    } catch {
      failed = true;
    }
    if (!this.isUndoHistoryOpening(opening)) return;
    const edited = this.editedWorld();
    const result = { restored: false, revision: edited.undoHistoryRevision(), changed: false };
    try {
      if (failed) {
        opening.unread = true;
        opening.recoveryHistory = history;
        edited.rememberUndoHistory?.();
        this.retryUndoHistory(opening);
      } else if (edited.undoHistoryRevision() === opening.revision) {
        result.restored = await edited.restoreUndoHistory(
          kept,
          (revision, changed) => {
            result.revision = revision;
            result.changed = changed;
          },
          history,
        );
      }
    } catch {
      result.restored = false;
    } finally {
      if (this.undoHistoryOpening === opening) {
        opening.pending = false;
        opening.history = null;
        if (
          this.current?.id === opening.id &&
          this.editedWorld().contentsLoaded() === opening.contents
        ) {
          this.undoHistoryKept =
            result.restored && !result.changed ? { revision: result.revision } : null;
          if (!failed) edited.forgetUndoHistory?.();
          const needsSave =
            !failed &&
            (result.restored
              ? result.changed || edited.undoHistoryRevision() !== result.revision
              : edited.undoHistoryRevision() !== opening.revision);
          if (needsSave) {
            this.undoHistoryDirty = true;
            this.scheduleSave();
          }
        }
      }
    }
  }

  private readUndoHistory(id: string, opening: UndoHistoryOpening): Promise<unknown> {
    return opening.owner === undefined
      ? this.repository.undoHistory(id)
      : this.repository.undoHistory(id, opening.owner);
  }

  private undoHistoryActive(opening: WorldSession["undoHistoryOpening"]): boolean {
    return (
      !this.disposed &&
      this.undoHistoryOpening === opening &&
      opening.id !== null &&
      this.current?.id === opening.id &&
      !this.deletedWorlds.has(opening.id)
    );
  }

  private retryUndoHistory(opening: WorldSession["undoHistoryOpening"]): void {
    if (!this.undoHistoryActive(opening) || !opening.unread) return;
    if (opening.retry) clearTimeout(opening.retry);
    const delay = opening.delay ?? 1000;
    opening.delay = Math.min(delay * 2, 5000);
    opening.retry = setTimeout(() => {
      opening.retry = null;
      if (!this.undoHistoryActive(opening)) return;
      void this.inFileQueue(() => this.recoverUndoHistory(opening)).catch(() => undefined);
    }, delay);
  }

  private stopUndoHistoryRetry(): void {
    const opening = this.undoHistoryOpening;
    if (opening.retry) clearTimeout(opening.retry);
    opening.retry = null;
  }

  private recoverUndoHistory(opening: WorldSession["undoHistoryOpening"]): Promise<void> {
    if (opening.recovering) return opening.recovering;
    if (!opening.unread || !this.undoHistoryActive(opening) || opening.id === null) {
      return Promise.resolve();
    }
    const id = opening.id;
    const edited = this.editedWorld();
    const recovery = (async () => {
      try {
        let kept: unknown;
        try {
          kept = await this.readUndoHistory(id, opening);
        } catch {
          this.retryUndoHistory(opening);
          return;
        }
        if (!this.undoHistoryActive(opening)) return;
        if (this.state.savedElsewhere) return;
        let restored = false;
        let restoredRevision: number | null = null;
        let fingerprintChanged = false;
        const merged = edited.undoHistoryRevision() !== opening.revision;
        if (kept !== undefined && kept !== null) {
          const revision = edited.undoHistoryRevision();
          const merge = merged;
          try {
            restored = await edited.restoreUndoHistory(
              kept,
              (value, changed) => {
                restoredRevision = value;
                fingerprintChanged = changed;
              },
              opening.recoveryHistory ?? undefined,
              merge,
            );
          } catch (error) {
            if (restoredRevision === null) throw error;
          }
          if (!this.undoHistoryActive(opening)) return;
          if (!restored && restoredRevision !== null) restored = true;
          if (!restored && edited.undoHistoryRevision() !== revision) {
            this.retryUndoHistory(opening);
            return;
          }
        }
        if (opening.retry) clearTimeout(opening.retry);
        opening.retry = null;
        opening.unread = false;
        opening.recoveryHistory = null;
        edited.forgetUndoHistory?.();
        this.undoHistoryKept =
          restored && !merged && !fingerprintChanged
            ? { revision: restoredRevision ?? edited.undoHistoryRevision() }
            : null;
        if (restored && !merged && fingerprintChanged) {
          this.undoHistoryDirty = true;
          this.scheduleSave();
        }
      } catch {
        if (opening.unread) this.retryUndoHistory(opening);
      } finally {
        opening.recovering = null;
      }
    })();
    opening.recovering = recovery;
    return recovery.then(() => {
      if (
        this.undoHistoryActive(opening) &&
        !opening.unread &&
        this.undoHistoryKept === null &&
        edited.undoHistoryRevision() !== opening.revision
      ) {
        return this.writeRecoveredUndoHistory(opening);
      }
      return undefined;
    });
  }

  private async writeRecoveredUndoHistory(
    opening: WorldSession["undoHistoryOpening"],
  ): Promise<void> {
    if (!this.undoHistoryActive(opening) || opening.id === null || !this.canSave()) return;
    if (this.unsavedContent() || this.contentSaving || this.worldSavesInFlight > 0) {
      this.scheduleSave();
      return;
    }
    if ((opening.pending && !opening.read) || opening.unread || opening.recovering) return;
    opening.deferred = false;
    await this.keepUndoHistory(opening.id, this.undoHistoryToKeep(), opening);
  }

  private expectNoStoredFiles(): void {
    for (const sha256 of this.importedFiles.keys()) this.unstoredFiles.add(sha256);
  }

  private async storeModelFiles(files: ReadonlyArray<StoredImport>): Promise<void> {
    await this.withRoomToStore(() => this.repository.putImportedFiles(files));
    for (const { sha256 } of files) {
      this.unstoredFiles.delete(sha256);
      this.refusedStorage.delete(sha256);
    }
  }

  private async storeUsedFiles(): Promise<ReadonlyArray<string>> {
    if (this.unstoredFiles.size === 0) return [];
    const used = [...new Set([...this.keptModels, ...this.editedWorld().placedImports()])];
    const files = used.flatMap((sha256) =>
      this.unstoredFiles.has(sha256) ? (this.importedFiles.get(sha256) ?? []) : [],
    );
    if (files.length === 0) return [];
    const unreported = files.filter(({ sha256 }) => !this.refusedStorage.has(sha256));
    try {
      await this.storeModelFiles(files);
      return [];
    } catch (error) {
      if (unreported.length > 0) {
        const names = unreported.map(({ name }) => name).join(", ");
        this.warnWhileOpen(importedFileStoreFailure(names, error));
      }
      const unstored = files.map(({ sha256 }) => sha256);
      for (const sha256 of unstored) this.refusedStorage.add(sha256);
      return unstored;
    }
  }

  private carriedFiles(
    files: ReadonlyArray<ImportedFile>,
  ): (sha256: string) => Promise<ImportedFile | undefined> {
    const carried = new Map(files.map((file) => [file.sha256, file]));
    for (const sha256 of carried.keys()) {
      if (!this.importedFiles.has(sha256)) this.unstoredFiles.add(sha256);
    }
    return async (sha256) => carried.get(sha256);
  }

  private canSave(): boolean {
    return (
      this.lease !== null &&
      this.lease.exclusive &&
      this.current !== null &&
      this.current.id !== null &&
      this.state.storageError === null &&
      !this.state.readOnly &&
      this.state.opening === null &&
      !this.openBrokeOff()
    );
  }

  private openBrokeOff(): boolean {
    return this.contentsOpen !== this.editedWorld().contentsLoaded();
  }

  private async saveNow(): Promise<void> {
    if (!this.discarding && this.planEditsWaiting() && !this.pendingEditsStopped()) {
      await this.waitForPendingEdits();
    }
    const current = this.current;
    if (!current || current.id === null || !this.canSave()) return;
    if (!this.unsavedContent() && !this.cameraDirty) return;
    if (this.documentDirty) this.dirty.forgetStored();
    this.touchConvertedTrains();
    const conversions = this.editedWorld().loadReport().converted ?? null;
    this.contentSaving = this.unsavedContent();
    const mended = this.contentSaving ? this.ungrouped : [];
    this.dirty.touchShards(mended);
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
    const header = this.header(current);
    const cameraWasDirty = this.cameraDirty;
    const consistsWereDirty = this.consistsDirty;
    const documentWasDirty = this.documentDirty;
    const plansWereDirty = this.plansDirty;
    this.cameraDirty = false;
    this.consistsDirty = false;
    this.notesDirty = false;
    this.documentDirty = false;
    this.plansDirty = false;
    const undoOpening = this.undoHistoryOpening;
    const undoWasDirty = this.undoHistoryDirty;
    this.undoHistoryDirty = false;
    if (
      this.contentSaving &&
      (!undoOpening.pending || undoOpening.revision !== this.editedWorld().undoHistoryRevision())
    ) {
      this.undoHistoryKept = null;
    }
    const undoHistory = this.undoHistoryToKeep();
    const carriedUndo =
      this.contentSaving &&
      undoOpening.history !== null &&
      this.isUndoHistoryOpening(undoOpening) &&
      undoOpening.revision === this.editedWorld().undoHistoryRevision()
        ? undoOpening.history.carry(this.repository.undoHistory(current.id)).catch(() => null)
        : null;
    this.setWorldView(current, { save: "saving" });
    let landed: "stored" | "restored" | null = null;
    let versionsGone = false;
    let restoredNote: string | null = null;
    let unstored: ReadonlyArray<string> = [];
    this.worldSavesInFlight += 1;
    try {
      unstored = await this.storeUsedFiles();
      let restored = false;
      const { id } = current;
      const unreadUndo =
        undoOpening.unread ||
        (undoOpening.pending && !undoOpening.read) ||
        Boolean(undoOpening.recovering);
      const markUndoStale =
        this.contentSaving &&
        undoOpening.id === id &&
        undoOpening.revision !== this.editedWorld().undoHistoryRevision() &&
        unreadUndo;
      if (markUndoStale) undoOpening.owner ??= crypto.randomUUID();
      const worldChange: WorldChange = {
        header,
        put: change.put,
        drop: change.drop,
        putNotes: noteChange.put,
        dropNotes: noteChange.drop,
        stations: this.keptStations(contents),
        ...(markUndoStale && undoOpening.owner !== undefined
          ? { undoHistoryOwner: undoOpening.owner }
          : {}),
      };
      const summary = await this.withRoomToStore(() => this.repository.save(id, worldChange)).catch(
        async (error: unknown) => {
          if (!(error instanceof WorldNotStored)) throw error;
          restored = true;
          this.copyLost = true;
          const kept = await this.restoreClearedWorld(current, id);
          versionsGone = await this.versionsCleared(id);
          return kept;
        },
      );
      this.dirty.accept(change);
      if (this.current?.id === current.id) this.storedConversions = conversions;
      if (!restored) this.savedNotes.accept(noteChange);
      if (this.ungrouped === mended) this.ungrouped = [];
      const sameUndoOpening =
        this.undoHistoryOpening === undoOpening &&
        this.current?.id === current.id &&
        !this.openBrokeOff();
      if (restored && sameUndoOpening) this.undoHistoryKept = null;
      if (markUndoStale && sameUndoOpening) this.undoHistoryKept = null;
      const carried = carriedUndo === null ? null : await carriedUndo;
      if (carried !== null) {
        if (carried.changed || restored) {
          try {
            await this.repository.putUndoHistory(id, carried.value);
          } catch {
            if (sameUndoOpening) this.undoHistoryKept = null;
          }
        }
        if (sameUndoOpening && !undoOpening.pending && this.undoHistoryKept === null) {
          await this.keepUndoHistory(id, this.undoHistoryToKeep(), undoOpening);
        }
      } else if (undoHistory !== null || sameUndoOpening) {
        await this.keepUndoHistory(id, undoHistory ?? this.undoHistoryToKeep(), undoOpening);
      }
      this.contentSaving = false;
      void this.checkStorageKept();
      const rewritten =
        change.put.length + change.drop.length + noteChange.put.length + noteChange.drop.length;
      if (restored || rewritten > 0 || consistsWereDirty || documentWasDirty || plansWereDirty) {
        this.saves.announce(current.id);
      }
      this.current = { ...current, pinnedBundleVersion: this.bundleVersion };
      if (restored) this.copyLost = false;
      else if (this.placesAny(unstored)) this.copyLacksModels(unstored);
      this.setWorldView(this.current, {
        save: this.settledSave(),
        placements: summary.placements,
        track: summary.track,
        shards: summary.shards,
      });
      restoredNote = restored ? this.restoredText(current.name, versionsGone) : null;
      const before = this.state.worlds.find((item) => item.id === summary.id);
      const layoutKept =
        !restored &&
        change.put.length + change.drop.length === 0 &&
        !consistsWereDirty &&
        (!documentWasDirty || this.renamingOnly);
      this.renamingOnly = false;
      this.update({
        worlds: this.state.worlds.map((item) => (item.id === summary.id ? summary : item)),
        ...(this.saveFailed && !this.copyLost ? { fileError: null } : {}),
        ...(restoredNote === null ? {} : { fileError: restoredNote }),
      });
      this.clearSaveFailure();
      this.syncUnsaved();
      landed = restored ? "restored" : "stored";
      this.keepPicture(summary, layoutKept && before ? before.savedAt : null);
    } catch (error) {
      this.contentSaving = false;
      if (this.undoHistoryOpening === undoOpening) this.undoHistoryDirty ||= undoWasDirty;
      if (error instanceof WorldSavedElsewhere) {
        this.dirty.restore(change);
        this.cameraDirty ||= cameraWasDirty;
        this.consistsDirty ||= consistsWereDirty;
        this.notesDirty ||= notesWereDirty;
        this.documentDirty ||= documentWasDirty;
        this.plansDirty ||= plansWereDirty;
        await this.meetNewerSave(current);
        return;
      }
      this.dirty.restore(change);
      this.cameraDirty ||= cameraWasDirty;
      this.consistsDirty ||= consistsWereDirty;
      this.notesDirty ||= notesWereDirty;
      this.documentDirty ||= documentWasDirty;
      this.plansDirty ||= plansWereDirty;
      this.saveFailed = true;
      const reason = saveErrorText(error);
      this.lastSaveError = reason;
      this.saveRetryable = !storageIsFull(error);
      this.syncUnsaved();
      this.setWorldView(current, { save: "failed" });
      const fileError =
        error instanceof WorldDeleted
          ? error.message
          : error instanceof StoredByNewerVersion
            ? `saving failed: ${reason}.`
            : `saving failed: ${reason}. ${keptText(reason, EDITS_KEPT)}`;
      this.update({ fileError });
      this.reportSavePending(error, saveRefusal(error, fileError));
    } finally {
      this.worldSavesInFlight -= 1;
    }
    if (landed === "restored" && restoredNote !== null) {
      this.reportRestored(current.name, restoredNote);
    } else if (landed === "stored") {
      if (this.copyLost && unstored.length === 0) await this.keepStoredCopy();
      this.reportSavedOnceStored();
    }
    if (landed !== null && this.unstoredSheetSets !== null) this.retrySaveLater();
    if (landed !== null && undoOpening.unread) await this.recoverUndoHistory(undoOpening);
  }

  private placesAny(files: ReadonlyArray<string>): boolean {
    if (files.length === 0) return false;
    const placed = new Set(this.editedWorld().placedImports());
    return files.some((sha256) => placed.has(sha256));
  }

  private copyLacksModels(unstored: ReadonlyArray<string>): void {
    this.copyLost = true;
    this.unstoredModels = unstored;
    this.savePending = true;
  }

  private settledSave(): SaveState {
    if (this.inputWaiting() && this.pendingEditsStopped()) return "failed";
    if (this.unsavedContent() || this.cameraDirty || this.inputWaiting()) return "saving";
    return this.copyLost || this.unstoredSheetSets !== null ? "failed" : "saved";
  }

  private clearSaveFailure(): void {
    this.saveFailed = false;
    this.lastSaveError = null;
    this.saveRetryable = false;
  }

  private syncUnsaved(): void {
    if (!this.failedSaveToRetry()) this.stopRetryingSave();
    const unsavedEdits =
      !this.openWorldDeleted() &&
      (this.unsavedContent() ||
        this.contentSaving ||
        this.inputWaiting() ||
        this.unstoredContent() ||
        this.sheetSetsUnsaved() ||
        this.copyLost);
    if (unsavedEdits !== this.state.unsavedEdits) this.update({ unsavedEdits });
  }

  private readOnlyRefusal(): string {
    return this.current?.partUnread === undefined
      ? "this world is open in another tab, so it's read-only here"
      : "part of this world can't be read, so it's read-only here";
  }

  takeEditing(): Promise<boolean> {
    const id = this.current?.id;
    const lease = this.lease;
    if (id === undefined || id === null || lease === null) return Promise.resolve(false);
    if (!this.state.readOnly) return Promise.resolve(true);
    if (
      !lease.canHandOver ||
      this.state.savedElsewhere ||
      (this.current !== null && readOnlyText(this.current) !== null)
    ) {
      return Promise.resolve(false);
    }
    if (this.taking !== null) return this.taking;
    this.tookOver = true;
    const ask = (): void => this.saves.tell(id, "edit-wanted", this.tab);
    ask();
    const again = setInterval(ask, TAKE_RETRY_MS);
    const taking = new Promise<boolean>((resolve) => {
      const deadline = performance.now() + TAKE_DEADLINE_MS;
      const poll = (): void => {
        if (this.lease !== lease) {
          done(false);
          return;
        }
        if (!this.state.readOnly) {
          done(true);
          return;
        }
        if (performance.now() > deadline) {
          done(false);
          return;
        }
        setTimeout(poll, TAKE_POLL_MS);
      };
      const done = (taken: boolean): void => {
        clearInterval(again);
        this.taking = null;
        if (!taken) {
          this.tookOver = false;
          reportRefused(this.outcomes, SAVE, reasonFor(REASON.otherTabKeptEditing), "document");
        }
        resolve(taken);
      };
      poll();
    });
    this.taking = taking;
    return taking;
  }

  retrySave(): Promise<void> {
    return this.inFileQueue(async () => {
      const reported = this.savedReports;
      await this.keepStoredCopy();
      await this.saveNow();
      await this.storeUnstoredSheetSets();
      if (this.allStored() && this.savedReports === reported) this.reportSaved();
    });
  }

  saveAgainIfFailed(): Promise<void> {
    return this.inFileQueue(async () => {
      if (!this.failedSaveToRetry()) return;
      this.errorsBeingRetried = [
        this.lastSaveError,
        this.copyCheckError,
        this.unstoredSheetSets?.reason,
      ];
      this.retryFailed = false;
      try {
        if (this.copyLost || this.unstoredSheetSets !== null) await this.keepStoredCopy();
        if (this.openWorldDeleted()) return;
        await this.saveNow();
        if (this.canSave()) await this.storeUnstoredSheetSets();
      } finally {
        this.errorsBeingRetried = [];
        if (this.retryFailed) this.scheduleSaveRetry();
      }
    });
  }

  private failedSaveToRetry(): boolean {
    return (this.saveFailed || this.unstoredSheetSets !== null) && !this.openWorldDeleted();
  }

  private retrySaveLater(): void {
    if (this.saveRetryTimer !== null || !this.failedSaveToRetry()) return;
    this.saveRetryTimer = setTimeout(() => {
      this.saveRetryTimer = null;
      this.saveRetryDelayMs = Math.min(this.saveRetryDelayMs * 2, SAVE_RETRY_LONGEST_MS);
      void this.saveAgainIfFailed();
    }, this.saveRetryDelayMs);
  }

  private stopRetryingSave(): void {
    if (this.saveRetryTimer !== null) clearTimeout(this.saveRetryTimer);
    this.saveRetryTimer = null;
    this.saveRetryDelayMs = SAVE_RETRY_FIRST_MS;
  }

  private allStored(): boolean {
    return (
      !this.saveFailed &&
      !this.copyLost &&
      this.worldSavesInFlight === 0 &&
      !this.unsavedContent() &&
      this.unstoredSheetSets === null &&
      this.sheetSetWritesInFlight === 0
    );
  }

  private async storeUnstoredSheetSets(): Promise<void> {
    const newest = this.newestSheetSets;
    const unstored = this.unstoredSheetSets;
    if (
      unstored !== null &&
      newest?.worldId === unstored.worldId &&
      newest.store === this.openSheetSets
    ) {
      await this.storeSheetSets(newest.worldId, newest.record);
    }
    await this.lastSheetSetWrite;
  }

  saveWorld(): Promise<boolean> {
    return this.inFileQueue(async () => {
      if (this.state.storageError !== null) {
        reportRefused(this.outcomes, SAVE, reasonFor(REASON.storageUnavailable), "document");
        return false;
      }
      if (this.state.readOnly) {
        reportRefused(this.outcomes, SAVE, reasonFor(readOnlyReason(this.state)), "document");
        return false;
      }
      const reported = this.savedReports;
      await this.keepStoredCopy();
      await this.savePendingEditsNow();
      if (this.saveFailed || this.copyLost || this.planEditsWaiting()) return false;
      await this.storeUnstoredSheetSets();
      if (this.unstoredSheetSets !== null) return false;
      if (this.savedReports === reported) this.reportSaved();
      return true;
    });
  }

  private reportSavePending(error: unknown, cause: Reason): void {
    this.savePending = true;
    if (!this.errorsBeingRetried.includes(saveErrorText(error))) {
      reportRefused(this.outcomes, SAVE, cause, "document");
    }
    if (this.errorsBeingRetried.length > 0) this.retryFailed = true;
    else this.scheduleSaveRetry();
  }

  private scheduleSaveRetry(): void {
    const retryable = this.saveFailed
      ? this.saveRetryable
      : this.unstoredSheetSets?.retryable === true;
    if (retryable) this.retrySaveLater();
    else this.stopRetryingSave();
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

  private reportRestored(name: string, note: string): void {
    this.savePending = false;
    this.reportDone(
      SAVE,
      `${quotedName(name)} in this browser again`,
      [this.worldSubject()],
      [{ code: REASON.copyCleared, subjects: [], detail: note }],
    );
  }

  private keptReasons(kept: string | null): ReadonlyArray<Reason> {
    return kept === null ? [] : [{ code: REASON.copyCleared, subjects: [], detail: kept }];
  }

  keepStoredWorld(): Promise<void> {
    return this.inFileQueue(async () => {
      await this.retryReopen();
      await this.keepStoredCopy();
      await this.refreshKits().catch(() => undefined);
      const id = this.current?.id ?? null;
      if (id !== null && !this.copyLost) await this.listVersions(id);
    });
  }

  private async refreshKits(): Promise<void> {
    if (this.state.storageError !== null) return;
    this.update({ kits: await this.repository.kits() });
  }

  private watchStoredCopy(): void {
    this.unwatchStoredCopy();
    this.unwatchStoredCopy = NOT_WATCHING;
    const id = this.current?.id;
    if (id === undefined || id === null || !this.canSave()) return;
    this.unwatchStoredCopy = this.repository.watchStored(id, () => {
      this.unwatchStoredCopy = NOT_WATCHING;
      if (this.current?.id !== id || this.watchedChecksLeft === 0) return;
      this.watchedChecksLeft -= 1;
      void this.inFileQueue(async () => {
        await this.keepStoredCopy(true);
      });
    });
  }

  private stopWatchingStoredCopy(): void {
    this.unwatchStoredCopy();
    this.unwatchStoredCopy = NOT_WATCHING;
  }

  private async keepStoredCopy(watched = false): Promise<string | null> {
    if (!watched) this.watchedChecksLeft = WATCHED_CHECKS;
    this.unstoredModels = [];
    const current = this.current;
    if (!current || current.id === null || !this.canSave()) return null;
    const { id } = current;
    let failureText = unconfirmedWorldText;
    let unstoredModels: ReadonlyArray<string> = [];
    try {
      const check = await this.repository.checkStored(id, this.heldModels());
      this.copyCheckError = null;
      if (check.savedElsewhere === true) {
        await this.meetNewerSave(current);
        return null;
      }
      const cleared = !check.listed || !check.manifest;
      if (cleared && (await this.deletedWorld(id))) {
        this.stopWatchingStoredCopy();
        this.unlistWorld(id);
        this.copyLost = false;
        this.syncUnsaved();
        const deleted = this.deletedWorldError(id, current.name).message;
        this.update({ fileError: deleted });
        reportRefused(this.outcomes, SAVE, failedBecause(deleted), "document");
        return null;
      }
      const missing = check.missingImports.filter((sha256) => this.heldFile(sha256) !== undefined);
      if (!cleared && missing.length === 0) {
        this.watchStoredCopy();
        this.copyFound(current);
        if (watched) await this.relistOtherWorlds(id).catch(() => undefined);
        return null;
      }
      failureText = cleared ? unrestoredWorldText : unstoredModelsText;
      this.expectNoStoredFiles();
      this.copyLost = true;
      this.syncUnsaved();
      this.setWorldView(current, { save: "saving" });
      if (!cleared) unstoredModels = missing;
      for (const sha256 of missing) {
        const file = this.heldFile(sha256);
        if (file) await this.storeModelFiles([file]);
      }
      unstoredModels = [];
      if (watched || !check.listed) await this.relistUnlisted();
      const summary = check.manifest
        ? await this.withRoomToStore(() => this.repository.relist(id))
        : await this.storeWholeWorld(current, id);
      if (!check.manifest) {
        this.sheetSets.storeAgain();
        await this.lastSheetSetWrite;
      }
      const versionsGone = cleared && (await this.versionsCleared(id));
      this.watchStoredCopy();
      this.copyLost = false;
      const note = this.restoredText(current.name, versionsGone);
      if (!this.unsavedContent()) this.clearSaveFailure();
      this.setWorldView(current, {
        save: this.settledSave(),
        ...(summary === null
          ? {}
          : { placements: summary.placements, track: summary.track, shards: summary.shards }),
      });
      this.update({ fileError: note });
      this.reportRestored(current.name, note);
      await this.refreshWorlds();
      this.syncUnsaved();
      return note;
    } catch (error) {
      if (error instanceof WorldSavedElsewhere) {
        await this.meetNewerSave(current);
        return null;
      }
      this.copyLost = true;
      this.unstoredModels = unstoredModels;
      this.saveFailed = true;
      const reason = saveErrorText(error);
      this.lastSaveError = reason;
      this.saveRetryable = !storageIsFull(error);
      this.syncUnsaved();
      this.setWorldView(current, { save: "failed" });
      const fileError = storageLinkLost(reason)
        ? `${current.name} isn't being saved: ${reason}. ${EXPORT_THEN_RELOAD}`
        : failureText(current.name, error);
      this.copyLostText = fileError;
      this.copyCheckError = reason;
      this.update({ fileError });
      this.reportSavePending(error, saveRefusal(error, fileError));
      this.watchStoredCopy();
      return null;
    }
  }

  private async relistUnlisted(): Promise<void> {
    await this.withRoomToStore(() => this.repository.relistStored()).catch(() => undefined);
  }

  private async relistOtherWorlds(id: string): Promise<void> {
    await this.relistUnlisted();
    await this.repository.relist(id);
    await this.refreshWorlds();
  }

  private copyFound(current: OpenWorld): void {
    const settles = this.copyLost && !this.unsavedContent();
    this.copyLost = false;
    if (this.state.fileError === this.copyLostText) this.update({ fileError: null });
    if (settles) {
      this.clearSaveFailure();
      this.setWorldView(current, { save: this.settledSave() });
      this.reportSavedOnceStored();
    }
    this.syncUnsaved();
  }

  private heldFile(sha256: string): StoredImport | undefined {
    const underlay = this.current?.underlay?.file;
    return (
      this.importedFiles.get(sha256) ??
      this.unlistedFiles.get(sha256) ??
      (underlay?.sha256 === sha256 ? underlay : undefined)
    );
  }

  private heldModels(): ReadonlySet<string> {
    const { unresolved, consists } = this.editedWorld().contents();
    const own = new Set(
      [
        ...this.keptModels,
        ...this.editedWorld().placedImports(),
        ...referencedImports(worldShards(unresolved, []), consists),
      ].filter((sha256) => this.importedFiles.has(sha256) || this.unlistedFiles.has(sha256)),
    );
    const underlay = this.current?.underlay;
    if (underlay) own.add(underlay.file.sha256);
    return own;
  }

  private async keepOpenWorld(): Promise<string | null> {
    const kept = await this.keepStoredCopy();
    if (this.copyLost && !this.unstoredModelsExported()) {
      throw new Error(
        `"${this.current?.name ?? ""}" isn't saved in this browser any more, and leaving it would lose it. Export a .brr.zip first`,
      );
    }
    if (this.heldEditsUnsaved()) throw new Error(savedElsewhereText(this.current?.name ?? ""));
    if (this.openingModels === null) {
      this.keepOpenPicture(this.current?.id ?? null, true, true);
      this.pictures.flush();
    }
    return kept;
  }

  private unstoredModelsExported(): boolean {
    const exported = this.exportedModels.get(this.current?.id ?? "");
    return (
      exported !== undefined &&
      this.unstoredModels.length > 0 &&
      this.unstoredModels.every((sha256) => exported.has(sha256))
    );
  }

  private noteKept(kept: string | null): void {
    if (kept !== null) this.update({ fileError: kept });
  }

  private async standingOf(id: string, name: string | undefined): Promise<StoredStanding> {
    const { listed, manifest } = await this.repository.checkStored(id, []);
    if (listed && manifest) return STORED;
    const lease = await this.locks.hold(id);
    try {
      if (!lease.exclusive) throw new Error(OPEN_IN_ANOTHER_TAB);
      if (await this.deletedForGood(id)) {
        await this.repository.remove(id).catch(() => undefined);
        this.unlistWorld(id);
        return GONE;
      }
      if (manifest) {
        if ((await this.withRoomToStore(() => this.repository.relist(id))) !== null) return STORED;
        throw new Error("its saved copy can't be read by this copy of the app");
      }
      const version = await this.restoreFromVersions(id, name);
      if (version !== null) {
        return { stored: true, broughtBack: broughtBackText(name ?? "", version.name) };
      }
      await this.repository.remove(id);
    } finally {
      lease.release();
    }
    return GONE;
  }

  private async restoreFromVersions(
    id: string,
    name: string | undefined,
  ): Promise<WorldVersionEntry | null> {
    const versions = await this.repository.versions(id);
    for (const version of versions.toReversed()) {
      const read = await this.repository.readVersion(id, version.version);
      if (!read.ok) continue;
      const { manifest, shards, notes } = read.value;
      const header = { ...worldHeader(manifest), name: name ?? manifest.name };
      await this.withRoomToStore(() =>
        this.repository.restore(id, header, shards, notes, read.value.stations ?? null),
      );
      return version;
    }
    if (versions.length > 0) throw new Error("its saved versions can't be read");
    return null;
  }

  discardUnsavedEdits(): Promise<boolean> {
    const action = "discarding the unsaved edits";
    return this.fileAction(
      action,
      async () => {
        const id = this.current?.id ?? null;
        if (id !== null && this.openWorldDeleted()) {
          throw this.deletedWorldError(id, this.current?.name ?? "");
        }
        if (id === null || this.state.storageError !== null) {
          throw new Error("this world isn't stored on this device, so it has no saved copy");
        }
        if (this.copyLost) {
          throw new Error(
            "this browser cleared the world's saved copy, so there's no last save to go back to. Export a .brr.zip to keep it",
          );
        }
        const wasStale = this.state.savedElsewhere;
        this.discarding = true;
        try {
          await this.loadWorld(id);
        } finally {
          this.discarding = false;
        }
        if (wasStale) this.update({ readOnly: !this.lease?.exclusive });
        await this.refreshWorlds();
        this.reportOpened(
          FILE_ACTIONS["discarding the unsaved edits"],
          quotedName(this.current?.name ?? ""),
          [],
        );
      },
      true,
      false,
      (error) =>
        error instanceof WorldDeleted ? error.message : `${action} failed: ${errorText(error)}`,
    );
  }

  private unstoredContent(): boolean {
    if (this.state.storageError === null) return false;
    const { world, track, notes, stations } = this.editedWorld().contents();
    return (
      world.size > 0 ||
      track.length > 0 ||
      notes.length > 0 ||
      stations.length > 0 ||
      this.plans.regions.length > 0 ||
      (this.current?.underlay ?? null) !== null
    );
  }

  private setWorldView(current: OpenWorld, patch: Partial<WorldFileView>): void {
    const previous = this.state.world?.id === current.id ? this.state.world : null;
    const world = {
      id: current.id,
      name: current.name,
      placements: previous?.placements ?? 0,
      track: previous?.track ?? 0,
      shards: previous?.shards ?? 0,
      save: previous?.save ?? "saved",
      pinnedBundleVersion: current.pinnedBundleVersion,
      openMs: current.openMs,
      newerStations: current.newerStations !== null,
      ...(current.partUnread === undefined ? {} : { partUnread: true }),
      ...patch,
    };
    this.update({
      world:
        current.id !== null &&
        this.deletedWorlds.has(current.id) &&
        !this.state.worlds.some((listed) => listed.id === current.id)
          ? { ...world, save: "deleted" }
          : world,
    });
  }

  private async refreshWorlds(): Promise<void> {
    if (this.state.storageError !== null) return;
    const id = this.current?.id ?? null;
    const read = this.readSinceListed;
    const worlds = await this.repository.list();
    const kits = await this.readableKits();
    this.savedVersions = id === null ? [] : await this.readableVersions(id);
    this.dropDeletedComparison();
    this.update({ worlds, kits });
    if (read === null || read !== this.readSinceListed) return;
    this.readSinceListed = null;
    this.keepOpenPicture(read.id, true);
  }

  private async readableKits(): Promise<ReadonlyArray<KitIndexEntry>> {
    try {
      return await this.repository.kits();
    } catch (error) {
      this.warnWhileOpen(unlistedKitsText(error));
      return this.state.kits;
    }
  }

  private async readableVersions(id: string): Promise<ReadonlyArray<WorldVersionEntry>> {
    try {
      return await this.repository.versions(id);
    } catch (error) {
      if (this.current?.id !== id) return [];
      this.warnWhileOpen(unlistedVersionsText(this.current.name, error));
      return this.savedVersions;
    }
  }

  private async openFirstWorld(): Promise<void> {
    let worlds: ReadonlyArray<WorldIndexEntry>;
    try {
      worlds = await this.repository.list();
      if (worlds.length === 0) {
        await this.relistUnlisted();
        worlds = await this.repository.list();
      }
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
    this.onceOpen(FILE_ACTIONS.reopen, quotedName(latest?.name ?? ""), () => {
      const reopened = this.openedReport([]);
      if (latest && (latest.placements + latest.track > 0 || reopened.noted)) {
        this.reportDone(
          FILE_ACTIONS.reopen,
          quotedName(latest.name),
          reopened.changes,
          reopened.reasons,
          reopened.noted ? "document" : "canvas",
        );
      }
    });
    await this.refreshWorlds();
  }

  private async startWithoutStorage(reason: string): Promise<void> {
    this.keptModels = new Set();
    const current: OpenWorld = {
      id: null,
      name: FIRST_WORLD_NAME,
      pinnedBundleVersion: this.bundleVersion,
      openMs: 0,
      document: DEFAULT_WORLD_DOCUMENT,
      newerStations: null,
      underlay: null,
    };
    await this.loadEditedWorld(current.name, NOTHING_STORED, "opened");
    this.restoreView(null);
    this.finishOpen(current, [], null, NOTHING_STORED.plans, null);
    this.setWorldView(current, { placements: 0, shards: 0, save: "off" });
    this.update({ storageError: reason, worlds: [] });
  }

  private followSaves(id: string, next: NextLease): () => void {
    if (next.lease.exclusive) return NOT_FOLLOWING;
    return this.saves.listen(id, () => {
      if (this.lease === next.lease) this.otherTabSaved(id, next.lease);
      else next.savedWhileOpening = true;
    });
  }

  private holdOpen(id: string, next: NextLease): void {
    const { lease } = next;
    this.releaseLease();
    this.stopFollowingSaves();
    this.stopFollowingSaves = next.stopFollowing;
    const mayEdit = lease.exclusive && !next.heldElsewhere;
    this.lease = lease;
    this.update({ readOnly: !mayEdit });
    this.stopHearing = this.saves.hear(id, (notice, tab) => this.heard(id, lease, notice, tab));
    if (mayEdit) {
      this.watchLoss(id, lease);
      return;
    }
    if (next.savedWhileOpening && !lease.exclusive) this.otherTabSaved(id, lease);
    this.awaitTurn(id, lease, false);
  }

  private releaseLease(): void {
    this.openSheetSets = null;
    if (this.grantTimer !== null) clearTimeout(this.grantTimer);
    this.grantTimer = null;
    this.stopHearing();
    this.stopHearing = NOT_FOLLOWING;
    this.lease?.release();
    this.lease = null;
  }

  private heard(id: string, lease: WorldLease, notice: WorldNotice, tab: string): void {
    if (this.lease !== lease) return;
    if (notice === "edit-returned") {
      if (this.state.readOnly && this.handedTo === tab) void this.takeEditing();
      return;
    }
    if (notice === "edit-wanted") {
      if (tab === this.tab || !lease.exclusive || !lease.canHandOver) return;
      if (!this.state.readOnly) void this.yieldEditing(id, lease, tab);
      else if (this.grantedTab === tab) this.saves.tell(id, "edit-granted", tab);
      return;
    }
    if (notice === "edit-ready") {
      if (lease.exclusive && this.grantedTab === tab) {
        this.grantedTab = null;
        if (this.grantTimer !== null) clearTimeout(this.grantTimer);
        this.grantTimer = setTimeout(() => {
          this.grantTimer = null;
          if (this.lease === lease && lease.exclusive && this.state.readOnly) lease.handBack();
        }, HANDOFF_RELEASE_MS);
      }
      return;
    }
    if (tab === this.tab) {
      if (this.taking === null) return;
      this.intended = null;
      this.saves.tell(id, "edit-ready", tab);
      return;
    }
    this.intended = { tab, until: performance.now() + HANDOFF_PASS_MS };
  }

  private watchLoss(id: string, lease: WorldLease): void {
    void lease.whenLost.then(() => {
      if (this.lease !== lease || lease.exclusive) return;
      if (this.grantTimer !== null) clearTimeout(this.grantTimer);
      this.grantTimer = null;
      this.stopWatchingStoredCopy();
      this.update({ readOnly: true });
      this.stopFollowingSaves();
      this.stopFollowingSaves = this.saves.listen(id, () => {
        if (this.lease === lease) this.otherTabSaved(id, lease);
      });
      this.awaitTurn(id, lease, true);
    });
  }

  private async yieldEditing(id: string, lease: WorldLease, tab: string): Promise<void> {
    await this.inFileQueue(async () => {
      if (this.lease !== lease || this.state.readOnly || !lease.canHandOver) return;
      if (!(await this.editedWorld().settleGesture())) return;
      await this.savePendingEditsNow();
      await this.storeUnstoredSheetSets();
      if (!this.safelyStored()) return;
      this.stopWatchingStoredCopy();
      this.update({ readOnly: true });
      this.stopFollowingSaves();
      this.stopFollowingSaves = this.saves.listen(id, () => {
        if (this.lease === lease) this.otherTabSaved(id, lease);
      });
      this.grantedTab = tab;
      this.handedTo = tab;
      this.intended = { tab, until: performance.now() + HANDOFF_PASS_MS };
      this.saves.tell(id, "edit-granted", tab);
      this.grantTimer = setTimeout(() => {
        if (this.grantedTab !== tab) return;
        this.grantedTab = null;
        this.intended = null;
        if (this.lease === lease && lease.exclusive && this.state.readOnly) {
          this.saves.tell(id, "edit-granted", this.tab);
          this.update({ readOnly: false });
          this.stopFollowingSaves();
          this.stopFollowingSaves = NOT_FOLLOWING;
          this.watchStoredCopy();
        }
      }, GRANT_WAIT_MS);
    });
  }

  private safelyStored(): boolean {
    return (
      this.canSave() &&
      this.allStored() &&
      !this.planEditsWaiting() &&
      !this.unsavedContent() &&
      !this.contentSaving &&
      !this.unstoredContent() &&
      !this.sheetSetsUnsaved() &&
      !this.copyLost
    );
  }

  giveBackEditing(): void {
    const id = this.current?.id;
    if (id === undefined || id === null || this.state.readOnly) return;
    this.saves.tell(id, "edit-returned", this.tab);
  }

  private awaitTurn(id: string, lease: WorldLease, quiet: boolean): void {
    void lease.whenExclusive.then(() => {
      const intended = this.intended;
      if (intended !== null && intended.tab !== this.tab && performance.now() < intended.until) {
        lease.handBack();
        this.awaitTurn(id, lease, quiet);
        return;
      }
      this.intended = null;
      void this.backgroundFileAction("reopen", async () => {
        if (this.lease !== lease || !lease.exclusive) return;
        if (this.grantTimer !== null) clearTimeout(this.grantTimer);
        this.grantTimer = null;
        this.watchLoss(id, lease);
        this.stopFollowingSaves();
        this.stopFollowingSaves = NOT_FOLLOWING;
        try {
          await this.loadWorld(id, "reloaded");
          if (!lease.exclusive) return;
          this.update({ readOnly: false });
          this.watchStoredCopy();
          if (!quiet && !this.tookOver) {
            this.reportOpened(
              FILE_ACTIONS.reopen,
              quotedName(this.current?.name ?? ""),
              [reasonFor(REASON.otherTabLetGo)],
              "canvas",
            );
          }
          this.tookOver = false;
        } catch (error) {
          const name = this.current?.name ?? "";
          this.releaseLease();
          if (await this.deletedForGood(id)) {
            this.update({ readOnly: false });
            this.stopWatchingStoredCopy();
            await this.leaveDeleted(id, name).then(
              () => this.refreshWorlds(),
              (failure: unknown) => this.failed("reopen", toldAsIs(failure, errorText(failure))),
            );
            return;
          }
          await this.openLatestOrNew();
          this.failed(
            "reopen",
            `"${name}" can't be reopened after the other tab let it go: ${errorText(error)}`,
          );
        }
        await this.refreshWorlds();
      });
    });
  }

  private async openHolding(id: string, open: (next: NextLease) => Promise<void>): Promise<void> {
    const next = new NextLease(await this.locks.hold(id));
    next.stopFollowing = this.followSaves(id, next);
    try {
      await open(next);
    } catch (error) {
      if (this.lease !== next.lease) {
        next.stopFollowing();
        next.lease.release();
      }
      await this.showAgain();
      throw error;
    }
  }

  private async showAgain(): Promise<void> {
    const left = this.current;
    if (left === null || left.id === null || !this.openBrokeOff()) return;
    try {
      await this.loadWorld(left.id, "opened", null, left.partUnread !== undefined);
    } catch (error) {
      this.update({ readOnly: true });
      this.warnWhileOpen(brokenOffText(left.name, error));
    }
  }

  private otherTabSaved(id: string, lease: WorldLease): void {
    if (this.reloadsQueued.has(lease)) return;
    this.reloadsQueued.add(lease);
    void this.fileAction(
      "reopen",
      async () => {
        this.reloadsQueued.delete(lease);
        if (this.lease !== lease || !this.state.readOnly) return;
        await this.loadWorld(id, "reloaded");
        await this.listVersions(id);
      },
      true,
      false,
    );
  }

  private async retryReopen(): Promise<void> {
    const id = this.current?.id ?? null;
    if (id === null || this.lease !== null || !this.state.readOnly || this.openWorldDeleted()) {
      return;
    }
    await this.openStored(id).catch(() => undefined);
    if (this.lease === null) return;
    await this.refreshWorlds().catch(() => undefined);
    this.reportOpened(
      FILE_ACTIONS.reopen,
      quotedName(this.current?.name ?? ""),
      this.state.readOnly ? [] : [reasonFor(REASON.otherTabLetGo)],
    );
  }

  private async openLatestOrNew(): Promise<void> {
    const [next] = await this.repository.list();
    if (next) await this.openStored(next.id);
    else await this.createWorld(FIRST_WORLD_NAME);
  }

  private async deletedForGood(id: string): Promise<boolean> {
    if (await this.ownCopyStored(id).catch(() => true)) return false;
    if (!(await this.repository.tombstoned(id).catch(() => this.deletedWorlds.has(id)))) {
      return false;
    }
    this.deletedWorlds.add(id);
    return true;
  }

  private unlistWorld(id: string): void {
    this.update({ worlds: this.state.worlds.filter((world) => world.id !== id) });
    if (this.current?.id === id) this.setWorldView(this.current, {});
  }

  private async leaveDeleted(id: string, name: string): Promise<void> {
    this.unlistWorld(id);
    this.copyLost = false;
    this.releaseLease();
    this.syncUnsaved();
    try {
      await this.openLatestOrNew();
    } catch (error) {
      await this.refreshWorlds().catch(() => undefined);
      throw new NextWorldUnopened(name, error);
    }
  }

  private openStored(id: string): Promise<void> {
    this.deletedWorlds.delete(id);
    this.deletedHere.delete(id);
    return this.openHolding(id, (next) => this.loadWorld(id, "opened", next));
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
    held: NextLease | null,
  ): void {
    const sameWorld = current.id !== null && this.current?.id === current.id;
    this.events.restore(event);
    this.current = current;
    this.contentsOpen = this.editedWorld().contentsLoaded();
    this.worldOpenings++;
    this.undoHistoryKept = null;
    this.stopUndoHistoryRetry();
    this.undoHistoryOpening = {
      id: current.id,
      revision: this.editedWorld().undoHistoryRevision(),
      contents: this.editedWorld().contentsLoaded(),
      history: null,
      pending: false,
    };
    this.undoHistoryDirty = false;
    this.plans = plans;
    if (held !== null && current.id !== null) this.holdOpen(current.id, held);
    this.openSheetSets = current.id === null ? null : this.sheetSetStore(current.id);
    this.sheetSets.showWorld(this.openSheetSets);
    this.dirty.clear();
    this.storedConversions = null;
    this.savedNotes.reset(notes);
    this.cameraDirty = false;
    this.consistsDirty = false;
    this.notesDirty = false;
    this.documentDirty = false;
    this.plansDirty = false;
    this.clearSaveFailure();
    this.copyCheckError = null;
    this.refusedStorage.clear();
    this.newestSheetSets = null;
    this.unstoredSheetSets = null;
    this.savePending = false;
    this.copyLost = false;
    this.openingModels = null;
    this.libraryModels = null;
    this.openedWhenIn = null;
    if (!sameWorld) {
      this.savedVersions = [];
      this.comparedVersion = null;
      void this.editedWorld().compareWith(null);
    }
    this.update({
      fileError: null,
      opening: null,
      loadingLibrary: null,
      storageWarnings: [],
      savedElsewhere: false,
    });
    const refusal = readOnlyText(current);
    if (refusal !== null) {
      this.update({ readOnly: true, fileError: refusal });
      this.warnWhileOpen(refusal);
    }
    this.syncUnsaved();
    this.watchStoredCopy();
  }

  private async meetNewerSave(current: OpenWorld): Promise<void> {
    const { id } = current;
    if (id === null || this.current?.id !== id) return;
    await this.landWaitingEdits();
    if (this.current?.id !== id) return;
    if (!this.unsavedContent() && !this.sheetSetsUnsaved() && !this.saveFailed) {
      this.update({ readOnly: true });
      const reloaded = await this.loadWorld(id, "reloaded").then(
        () => true,
        () => false,
      );
      if (this.current?.id !== id) return;
      if (reloaded) {
        await this.refreshWorlds().catch(() => undefined);
        if (this.current?.id !== id) return;
        this.update({ readOnly: !this.lease?.exclusive });
      } else {
        this.holdNewerSave(current);
      }
      return;
    }
    this.holdNewerSave(current);
  }

  private async landWaitingEdits(): Promise<void> {
    await this.editedWorld().settleGesture();
    await this.waitForPendingEdits();
  }

  private holdNewerSave(current: OpenWorld): void {
    const fileError = savedElsewhereText(current.name);
    this.saveFailed = true;
    this.lastSaveError = fileError;
    this.saveRetryable = false;
    this.setWorldView(current, { save: "failed" });
    this.update({ savedElsewhere: true, readOnly: true, fileError });
    this.syncUnsaved();
    reportRefused(this.outcomes, SAVE, reasonFor(REASON.savedElsewhere), "document");
  }

  private warnWhileOpen(warning: string): void {
    if (this.state.storageWarnings.includes(warning)) return;
    this.update({ storageWarnings: [...this.state.storageWarnings, warning] });
  }

  private sheetSetStore(id: string): SheetSetStore {
    const store: SheetSetStore = {
      load: () => this.repository.sheetSets(id),
      save: (record) => {
        if (this.state.readOnly || this.openSheetSets !== store) return;
        this.newestSheetSets = { worldId: id, record, store };
        void (this.restoringWorld === id
          ? this.writeSheetSets(id, record)
          : this.storeSheetSets(id, record));
      },
      refused: (unreadable) => {
        if (this.current?.id !== id) return;
        const refusal = unreadableSheetSetsText(unreadable);
        this.update({ fileError: refusal });
        if (this.state.storageWarnings.includes(refusal)) return;
        this.warnWhileOpen(refusal);
        reportRefused(
          this.outcomes,
          SAVE,
          { code: REASON.explained, subjects: [], detail: refusal },
          "document",
        );
      },
    };
    return store;
  }

  private async storeSheetSets(worldId: string, record: StoredSheetSets): Promise<void> {
    if (await this.writeSheetSets(worldId, record)) this.saves.announce(worldId);
  }

  private async writeSheetSets(worldId: string, record: StoredSheetSets): Promise<boolean> {
    const put = (): Promise<void> =>
      this.withRoomToStore(() => this.repository.putSheetSets(worldId, record));
    const write = this.sheetSetWritesInFlight === 0 ? put() : this.lastSheetSetWrite.then(put);
    this.lastSheetSetWrite = write.catch(() => undefined);
    this.sheetSetWritesInFlight += 1;
    this.syncUnsaved();
    try {
      await write;
      if (this.unstoredSheetSets?.worldId === worldId) this.sheetSetsStored(this.unstoredSheetSets);
      return true;
    } catch (error) {
      const current = this.current;
      if (error instanceof WorldSavedElsewhere && current?.id === worldId) {
        const fileError = savedElsewhereText(current.name);
        const refused = {
          worldId,
          reason: errorText(error),
          retryable: false,
          fileError,
          fileErrorOnceStored: null,
        };
        this.unstoredSheetSets = refused;
        await this.landWaitingEdits();
        if (
          this.current?.id === worldId &&
          this.unstoredSheetSets === refused &&
          !this.state.savedElsewhere
        ) {
          this.holdNewerSave(this.current);
        }
        return false;
      }
      if (this.current?.id === worldId) this.sheetSetsUnstored(worldId, error);
      return false;
    } finally {
      this.sheetSetWritesInFlight -= 1;
      this.syncUnsaved();
      this.reportSavedOnceStored();
    }
  }

  private sheetSetsUnstored(worldId: string, error: unknown): void {
    const reason = saveErrorText(error);
    const previous = this.unstoredSheetSets;
    const notice = previous?.worldId === worldId ? previous.fileErrorOnceStored : null;
    const fileError =
      notice === null ? sheetSetSaveFailure(reason) : noticeWithSheetSetFailure(notice, reason);
    this.unstoredSheetSets = {
      worldId,
      reason,
      retryable: !storageIsFull(error),
      fileError,
      fileErrorOnceStored: notice,
    };
    if (this.current) this.setWorldView(this.current, { save: "failed" });
    this.update({ fileError });
    this.reportSavePending(error, failedBecause(fileError));
  }

  private async versionsCleared(id: string): Promise<boolean> {
    if (this.savedVersions.length === 0 || (await this.mayHaveVersions(id))) return false;
    this.savedVersions = [];
    return true;
  }

  private restoredText(name: string, versionsGone: boolean): string {
    const restored = restoredWorldText(name, versionsGone);
    const unstored = this.unstoredSheetSets;
    if (unstored === null) return restored;
    const fileError = noticeWithSheetSetFailure(restored, unstored.reason);
    this.unstoredSheetSets = { ...unstored, fileError, fileErrorOnceStored: restored };
    return fileError;
  }

  private sheetSetsStored(unstored: UnstoredSheetSets): void {
    this.unstoredSheetSets = null;
    if (this.state.fileError === unstored.fileError) {
      this.update({ fileError: unstored.fileErrorOnceStored });
    }
    if (this.current && !this.saveFailed && this.state.world?.save === "failed") {
      this.setWorldView(this.current, { save: this.settledSave() });
    }
  }

  private sheetSetsUnsaved(): boolean {
    return this.sheetSetWritesInFlight > 0 || this.unstoredSheetSets !== null;
  }

  private async createWorld(name: string): Promise<void> {
    const started = performance.now();
    const summary = await this.withRoomToStore(() =>
      this.repository.create(this.newWorldHeader(name), [], []),
    );
    await this.openHolding(summary.id, async (next) => {
      const current: OpenWorld = {
        id: summary.id,
        name,
        pinnedBundleVersion: this.bundleVersion,
        openMs: performance.now() - started,
        document: DEFAULT_WORLD_DOCUMENT,
        newerStations: null,
        underlay: null,
      };
      await this.loadEditedWorld(name, NOTHING_STORED, "opened", summary.id);
      this.keptModels = new Set();
      this.restoreView(null);
      this.finishOpen(current, [], null, NOTHING_STORED.plans, next);
      this.setWorldView(current, { placements: 0, shards: 0, save: "saved" });
    });
  }

  private heldEditsUnsaved(): boolean {
    return (
      this.state.savedElsewhere &&
      (this.unsavedContent() || this.sheetSetsUnsaved()) &&
      !this.discarding &&
      !this.openWorldDeleted()
    );
  }

  private lateEditsRefused(next: string): Error {
    const left = this.current?.name ?? "";
    const why = this.planEditsWaiting()
      ? this.pendingEditsDetail()
      : (this.lastSaveError ?? this.unstoredSheetSets?.reason ?? "");
    return new Error(
      `"${left}" was edited while "${next}" was opening, and those edits couldn't be saved (${why}), so "${left}" stays open`,
    );
  }

  private async storeLateEdits(next: string): Promise<void> {
    if (this.heldEditsUnsaved()) throw this.lateEditsRefused(next);
    while (
      (this.unsavedContent() || this.sheetSetsUnsaved() || this.planEditsWaiting()) &&
      this.canSave() &&
      !this.discarding &&
      !this.openWorldDeleted()
    ) {
      await this.savePendingEditsNow();
      await this.storeUnstoredSheetSets();
      if (this.openWorldDeleted()) return;
      const contentRefused = (this.saveFailed && this.unsavedContent()) || this.planEditsWaiting();
      if (!contentRefused && this.unstoredSheetSets === null) {
        this.lateEditsStoredIn = this.current?.id ?? null;
        continue;
      }
      throw this.lateEditsRefused(next);
    }
  }

  private async loadEditedWorld(
    name: string,
    stored: StoredContents,
    opening: WorldOpening,
    worldId: string | null = null,
  ): Promise<void> {
    const edited = this.editedWorld();
    const issues = await (opening === "opened"
      ? edited.load(stored, name, () => this.storeLateEdits(name), worldId)
      : edited.reload(stored));
    if (issues.length > 0) {
      throw new Error(`world "${name}" can't be opened: ${issueText(issues)}`);
    }
    this.layers.reset(openedLayers(stored.document));
    this.roster.restore(stored.document.contributors ?? []);
    this.ungrouped = [];
  }

  private async loadShards(
    id: string | null,
    stored: Omit<WorldFiles, "imports">,
    contents: StoredContents,
    started: number,
    opening: WorldOpening,
    held: NextLease | null,
    underlay: WorldUnderlay | null,
    partUnread: string | null = null,
  ): Promise<void> {
    const { manifest, notes } = stored;
    await this.loadEditedWorld(manifest.name, contents, opening, id);
    const opened: OpenWorld = {
      id,
      name: manifest.name,
      pinnedBundleVersion: manifest.bundleVersion,
      openMs: performance.now() - started,
      document: documentTables(worldDocument(manifest)),
      newerStations: contents.newerStations,
      ...(partUnread === null ? {} : { partUnread }),
      underlay,
    };
    this.ungrouped = id === null ? [] : (stored.ungrouped ?? []);
    if (opening === "opened") this.restoreView(manifest.view);
    this.finishOpen(opened, notes, manifest.event ?? null, contents.plans, held);
    if (id !== null && partUnread === null) {
      this.awaitUndoHistory();
      this.editedWorld().watchUndoHistory?.();
    }
    this.setWorldView(opened, {
      placements: manifest.placements + rollingStockCount(manifest.consists),
      track: manifest.track,
      shards: manifest.shards.length,
      save: id === null ? "off" : "saved",
    });
    if (this.canSave() && this.editedWorld().openedWithOlderNumbers()) {
      this.dirty.touchShards(manifest.shards.map((entry) => entry.superChunk));
      this.consistsDirty = true;
      this.scheduleSave();
    }
    if (this.canSave() && this.touchConvertedTrains()) this.scheduleSave();
  }

  private storedConversions: ReadonlyArray<{ readonly x: number; readonly z: number }> | null =
    null;

  private touchConvertedTrains(): boolean {
    const converted = this.editedWorld().loadReport().converted;
    if (converted === undefined || converted.length === 0 || converted === this.storedConversions)
      return false;
    for (const { x, z } of converted) this.dirty.touch(x, z);
    this.consistsDirty = true;
    return true;
  }

  private async readToOpen(
    id: string,
    openPart: boolean,
  ): Promise<{ readonly stored: StoredWorld; readonly partUnread: string | null }> {
    const whole = await this.repository.read(id);
    if (whole.ok) return { stored: whole.value, partUnread: null };
    const part = openPart ? await this.repository.readReadablePart(id) : null;
    if (part === null) throw new Error(`world ${id} can't be read: ${issueText(whole.issues)}`);
    return { stored: part.world, partUnread: partlyReadText(part) };
  }

  private async loadWorld(
    id: string,
    opening: WorldOpening = "opened",
    held: NextLease | null = null,
    openPart = held !== null,
  ): Promise<void> {
    const started = performance.now();
    this.pictureHeld = false;
    const { stored, partUnread } = await this.readToOpen(id, openPart);
    const { manifest, shards, notes, stations } = stored;
    const contents = openable(manifest, shards, notes, stations ?? null);
    const fileOf = (sha256: string): Promise<StoredImport | undefined> =>
      this.repository.importedFile(sha256);
    const heldUnderlay = this.current?.underlay;
    let missingUnderlay: string | null = null;
    const underlay = await underlayOf(manifest, async (sha256) =>
      heldUnderlay?.file.sha256 === sha256 ? heldUnderlay.file : fileOf(sha256),
    ).catch((error: unknown) => {
      missingUnderlay = unshownUnderlayText(manifest.name, error);
      return null;
    });
    const kept = new Set<string>(contents.models);
    const placed = { shards: contents.shards, consists: contents.consists };
    const placedImports = referencedImports(placed.shards, placed.consists);
    const placedWaiting = [...placedImports].filter((sha256) => !this.importedFiles.has(sha256));
    const keptWaiting = contents.models.filter(
      (sha256) => !placedImports.has(sha256) && !this.importedFiles.has(sha256),
    );
    const opened = new OpeningModels(new Set(placedWaiting));
    const unread = new Map<string, string>();
    const settle = (sha256: string, refusal: string | null): void => {
      const said = unread.get(sha256) ?? refusal;
      if (opened.settle(sha256, said) && this.openingModels === opened) {
        this.update({ opening: opened.view() });
      }
    };
    const failed: string[] = [];
    const unreadKept: string[] = [];
    const readable = (sha256: string): Promise<StoredImport | undefined> =>
      fileOf(sha256).catch((error: unknown) => {
        const message = unreadModelText(sha256, error);
        unread.set(sha256, `${message} (tried again the next time it opens)`);
        (placedImports.has(sha256) ? failed : unreadKept).push(message);
        return undefined;
      });
    if (opening === "reloaded") {
      const unlisted: string[] = [];
      const settleReread = (sha256: string, refusal: string | null): void => {
        if (placedImports.has(sha256)) settle(sha256, refusal);
        else if (refusal !== null) unlisted.push(refusal);
      };
      await this.ensureImports(contents, readable, kept, settleReread, NO_SOURCES, failed);
      for (const sha256 of contents.models) if (unread.has(sha256)) kept.add(sha256);
      await this.loadShards(id, stored, contents, started, opening, held, underlay);
      if (missingUnderlay !== null) this.warnWhileOpen(missingUnderlay);
      this.keptModels = kept;
      this.reportSkippedModels(manifest.name, opened.refusals, failed);
      if (unreadKept.length > 0) this.warnWhileOpen(unreadLibraryText(manifest.name, unreadKept));
      if (unlisted.length > 0) this.warnWhileOpen(unlistedModelsText(manifest.name, unlisted));
      void this.warnOfUnreadConnectors(kept);
      this.readSinceListed = { id };
      await this.restoreUndoHistory(id);
      return;
    }
    const listedAlready = contents.models.filter((sha256) => this.importedFiles.has(sha256));
    const importing = this.ensureImports(
      { ...placed, models: listedAlready },
      readable,
      kept,
      settle,
      contents.models,
      failed,
    );
    const imported = importing.then(
      () => true,
      () => false,
    );
    const inTime = await (placedWaiting.length === 0
      ? imported
      : Promise.race([
          imported,
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), MODELS_GRACE_MS)),
        ]));
    const complete = inTime && keptWaiting.length === 0;
    this.pictureHeld = !complete;
    await this.loadShards(id, stored, contents, started, opening, held, underlay, partUnread);
    if (missingUnderlay !== null) this.warnWhileOpen(missingUnderlay);
    this.keptModels = kept;
    if (complete) {
      this.reportSkippedModels(manifest.name, opened.refusals, failed);
      void this.warnOfUnreadConnectors(kept);
      await this.storeNumbers(await importing, manifest.name);
      this.readSinceListed = { id };
      await this.restoreUndoHistory(id);
      return;
    }
    this.openingModels = opened;
    this.update({ opening: opened.view() });
    this.modelsIn = this.inFileQueue(() =>
      this.finishOpening(opened, manifest, importing, !inTime, failed, async () => {
        const library = await this.holdLibrary(keptWaiting, kept, fileOf);
        if (this.openingModels !== opened) return library.numbered;
        if (library.unread.length > 0) {
          this.warnWhileOpen(unreadLibraryText(manifest.name, library.unread));
        }
        const lost = keptWaiting.filter((sha256) => !kept.has(sha256)).length;
        if (lost > 0) this.warnWhileOpen(lostModelsText(manifest.name, lost));
        const undoOpening = this.undoHistoryOpening;
        if (!inTime && undoOpening.history !== null) {
          undoOpening.history = this.editedWorld().pendingUndoHistory(undoOpening.history);
        }
        void this.loadLibrary(manifest.name, library.files).finally(() =>
          this.restoreUndoHistory(id, undoOpening),
        );
        return library.numbered;
      }).catch((error: unknown) => {
        if (this.openingModels === opened) {
          this.openUnfinished(unfinishedOpenText(manifest.name, error));
        }
      }),
    );
  }

  private async finishOpening(
    opened: OpeningModels,
    manifest: WorldManifestV2,
    importing: Promise<ReadonlyArray<LibraryImport>>,
    placedLate: boolean,
    failed: ReadonlyArray<string>,
    importKept: () => Promise<ReadonlyArray<LibraryImport>>,
  ): Promise<void> {
    const numbered = await importing;
    if (this.openingModels !== opened) return;
    if (placedLate) {
      const issues = await this.editedWorld().addArrived(manifest.name);
      if (issues.length > 0) throw new Error(issueText(issues));
      if (this.current?.partUnread === undefined) this.touchConvertedTrains();
    }
    const keptNumbered = await importKept();
    if (this.openingModels !== opened) return;
    this.openingModels = null;
    this.pictureHeld = false;
    this.keepOpenPicture(this.current?.id ?? null, true);
    this.update({ opening: null });
    this.reportSkippedModels(manifest.name, opened.refusals, failed);
    void this.warnOfUnreadConnectors(this.keptModels);
    const waiting = this.openedWhenIn;
    this.openedWhenIn = null;
    waiting?.report();
    this.syncUnsaved();
    if (this.unsavedContent() || this.cameraDirty) this.scheduleSave();
    await this.storeNumbers([...numbered, ...keptNumbered], manifest.name);
  }

  private reportSkippedModels(
    name: string,
    refusals: ReadonlyArray<string>,
    failed: ReadonlyArray<string> = [],
  ): void {
    if (refusals.length > 0) this.update({ fileError: skippedModelsText(name, refusals) });
    if (failed.length > 0) this.warnWhileOpen(failedModelsText(name, failed));
  }

  private async warnOfUnreadConnectors(models: ReadonlySet<string>): Promise<void> {
    const unread = await this.editedWorld().connectorsUnreadIn(models);
    if (unread.length === 0 || this.keptModels !== models) return;
    const warning = reasonText({ code: REASON.connectorsUnreadHere, subjects: [...unread] });
    const previous = this.unreadConnectorsWarning;
    this.unreadConnectorsWarning = warning;
    if (previous !== null && this.state.storageWarnings.includes(previous)) {
      this.update({
        storageWarnings: this.state.storageWarnings.map((shown) =>
          shown === previous ? warning : shown,
        ),
      });
    } else {
      this.warnWhileOpen(warning);
    }
  }

  private async ensureImports(
    stored: Pick<StoredContents, "shards" | "consists"> & Partial<Pick<StoredContents, "models">>,
    fileOf: (sha256: string) => Promise<StoredImport | undefined>,
    kept: Set<string> | null,
    settledEach?: (sha256: string, refusal: string | null) => void,
    sources: ReadonlyArray<string> = NO_SOURCES,
    failed: string[] | null = null,
    notice: ModelImportNotice = kept === this.keptModels ? "quiet" : "list",
  ): Promise<ReadonlyArray<LibraryImport>> {
    const placed = referencedImports(stored.shards, stored.consists);
    const found: StoredImport[] = [];
    for (const sha256 of placed) {
      const file = this.importedFiles.get(sha256) ?? (await fileOf(sha256));
      if (file) {
        found.push(file);
        this.foundFileNames.set(sha256, file.name);
        continue;
      }
      const unstored = `it places an imported file (sha256 ${sha256}) that isn't stored here`;
      if (!settledEach) throw new Error(unstored);
      settledEach(sha256, unstored);
    }
    const unplaced: StoredImport[] = [];
    for (const sha256 of stored.models ?? []) {
      if (placed.has(sha256)) continue;
      const file = this.importedFiles.get(sha256) ?? (await fileOf(sha256));
      if (file) {
        unplaced.push(file);
        continue;
      }
      kept?.delete(sha256);
      settledEach?.(sha256, null);
    }
    const pulled = await this.variantSources([...found, ...unplaced], sources, fileOf);
    const storedNumbers = await this.storedNumbers([...pulled, ...found, ...unplaced]);
    const queue = sourcesFirst([
      ...found.map((file) => ({ file, forPlacement: true })),
      ...pulled.map((file) => ({ file, forPlacement: false })),
      ...unplaced.map((file) => ({ file, forPlacement: false })),
    ]);
    const adding = () => this.addQueued(queue, storedNumbers, kept, settledEach, failed, notice);
    if (queue.length < 2) return adding();
    const stopReadingAhead = this.editedWorld().prefetchImportedModels(
      queue.map(({ file }) => ({ ...file, name: this.importName(file, storedNumbers) })),
    );
    return adding().finally(stopReadingAhead);
  }

  private async addQueued(
    queue: ReadonlyArray<{ readonly file: StoredImport; readonly forPlacement: boolean }>,
    storedNumbers: StoredNames,
    kept: Set<string> | null,
    settledEach: ((sha256: string, refusal: string | null) => void) | undefined,
    failed: string[] | null,
    notice: ModelImportNotice,
  ): Promise<ReadonlyArray<LibraryImport>> {
    const numbered: LibraryImport[] = [];
    for (const { file: each, forPlacement } of queue) {
      const file = this.numberedImport(each, storedNumbers);
      const refusal = await this.addWorldModel(
        file,
        notice,
        forPlacement && notice !== "offer",
      ).then(
        ({ kind }) =>
          kind === "refused" ? `the imported file ${file.name} can't be placed any more` : null,
        (error: unknown) => {
          if (failed === null) throw error;
          if (!forPlacement) return errorText(error);
          failed.push(errorText(error));
          return `${errorText(error)} (tried again the next time it opens)`;
        },
      );
      if (refusal !== null) {
        if (!settledEach && forPlacement) throw new Error(refusal);
        this.unlistedFiles.set(file.sha256, file);
        if (!forPlacement) kept?.add(file.sha256);
        if (!settledEach) continue;
        settledEach(file.sha256, refusal);
        continue;
      }
      this.importedFiles.set(file.sha256, file);
      kept?.add(file.sha256);
      if (each.number === undefined) numbered.push(file);
      settledEach?.(file.sha256, null);
    }
    return numbered;
  }

  private async holdLibrary(
    models: ReadonlyArray<string>,
    kept: Set<string>,
    fileOf: (sha256: string) => Promise<StoredImport | undefined>,
  ): Promise<HeldLibrary> {
    const waiting = models.filter((sha256) => !this.importedFiles.has(sha256));
    const unread = new Map<string, string>();
    const found = await Promise.all(
      waiting.map(
        (sha256) =>
          this.unlistedFiles.get(sha256) ??
          fileOf(sha256).catch((error: unknown) => {
            unread.set(sha256, unreadModelText(sha256, error));
            return undefined;
          }),
      ),
    );
    const stored = found.filter((file) => file !== undefined);
    const storedNumbers = await this.storedNumbers(stored);
    const files: LibraryImport[] = [];
    const numbered: LibraryImport[] = [];
    for (const { file: each } of sourcesFirst(stored.map((file) => ({ file })))) {
      const file = this.numberedImport(each, storedNumbers);
      this.unlistedFiles.set(file.sha256, file);
      files.push(file);
      if (each.number === undefined) numbered.push(file);
    }
    for (const sha256 of waiting) {
      if (!this.unlistedFiles.has(sha256) && !unread.has(sha256)) kept.delete(sha256);
    }
    return { files, numbered, unread: [...unread.values()] };
  }

  private async loadLibrary(world: string, files: ReadonlyArray<LibraryImport>): Promise<void> {
    if (files.length === 0) return;
    const edited = this.editedWorld();
    const loading = new OpeningModels(new Set(files.map(({ sha256 }) => sha256)));
    this.libraryModels = loading;
    const stopReadingAhead = edited.prefetchImportedModels(files);
    await this.addLibrary(world, files, loading).finally(stopReadingAhead);
  }

  private async addLibrary(
    world: string,
    files: ReadonlyArray<LibraryImport>,
    loading: OpeningModels,
  ): Promise<void> {
    const edited = this.editedWorld();
    const queue = [...files];
    for (const file of queue) {
      this.update({ loadingLibrary: loading.view() });
      const failure = await edited.addImportedModel(file, "offer", false).then(
        (outcome) => (outcome.kind === "refused" ? outcome.reason : null),
        (error: unknown) => (error instanceof ImportCancelled ? error : errorText(error)),
      );
      if (this.libraryModels !== loading) return;
      if (failure instanceof ImportCancelled) {
        queue.push(file);
        continue;
      }
      if (failure === null) {
        this.importedFiles.set(file.sha256, file);
        this.unlistedFiles.delete(file.sha256);
        void edited.addImportedModel(file, "quiet", false);
      }
      loading.settle(file.sha256, failure === null ? null : `${file.name}: ${failure}`);
    }
    this.libraryModels = null;
    this.update({ loadingLibrary: null });
    void this.warnOfUnreadConnectors(this.keptModels);
    if (loading.refusals.length > 0)
      this.warnWhileOpen(unlistedModelsText(world, loading.refusals));
  }

  private async variantSources(
    files: ReadonlyArray<StoredImport>,
    sources: ReadonlyArray<string>,
    fileOf: (sha256: string) => Promise<StoredImport | undefined>,
  ): Promise<StoredImport[]> {
    const have = new Set(files.map((file) => file.sha256));
    const pulled: StoredImport[] = [];
    const tags = files.flatMap((file) => variantTagOf(file) ?? []);
    for (let tag = tags.pop(); tag !== undefined; tag = tags.pop()) {
      const wanted = tag;
      const sha256 = sources.find(
        (each) => each.startsWith(wanted) && !have.has(each) && !this.importedFiles.has(each),
      );
      if (sha256 === undefined) continue;
      have.add(sha256);
      const file = await fileOf(sha256);
      if (!file) continue;
      pulled.push(file);
      const next = variantTagOf(file);
      if (next !== null) tags.push(next);
    }
    return pulled;
  }

  private addWorldModel(
    file: LibraryImport,
    notice: ModelImportNotice,
    forPlacement: boolean,
  ): Promise<ModelFileOutcome> {
    const openingFile = this.state.openingFile;
    if (openingFile !== null && !openingFile.starter) {
      this.update({ openingFile: { ...openingFile, model: file.name } });
    }
    return this.editedWorld()
      .addImportedModel(file, notice, forPlacement)
      .catch((error: unknown) => {
        throw new ImportedModelFailure(file.name, error);
      });
  }

  private storedNumbers(files: ReadonlyArray<StoredImport>): Promise<StoredNames> {
    const unnamed = files.filter(
      (file) => file.number === undefined && !this.importedFiles.has(file.sha256),
    );
    if (unnamed.length === 0 || this.state.storageError !== null) {
      return Promise.resolve(NO_STORED_NAMES);
    }
    return this.repository.importNames(unnamed.map(({ sha256, name }) => ({ sha256, name })));
  }

  private importName(file: StoredImport, storedNumbers: StoredNames): string {
    const known = this.importedFiles.get(file.sha256) ?? this.unlistedFiles.get(file.sha256);
    if (known) return known.name;
    if (file.number !== undefined) return file.name;
    return storedNumbers.stored.get(file.sha256)?.name ?? file.name;
  }

  private numberedImport(file: StoredImport, storedNumbers: StoredNames): LibraryImport {
    const known = this.importedFiles.get(file.sha256) ?? this.unlistedFiles.get(file.sha256);
    if (known) return known;
    const { sha256 } = file;
    const bytes = ownBuffer(file.bytes);
    const name = this.importName(file, storedNumbers);
    if (file.number !== undefined) return { sha256, name, bytes, number: file.number };
    const stored = storedNumbers.stored.get(sha256);
    if (stored?.number !== undefined) return { sha256, name, bytes, number: stored.number };
    const taken = new Set(storedNumbers.taken.get(name));
    for (const other of [...this.importedFiles.values(), ...this.unlistedFiles.values()]) {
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
      await this.storeModelFiles(numbered);
    } catch (error) {
      const fileError = `"${opened}" opened, but the names of its model files couldn't be stored on this device (${errorText(error)})`;
      this.update({ fileError });
      this.warnWhileOpen(fileError);
      reportRefused(this.outcomes, SAVE, failedBecause(fileError), "document");
    }
  }

  private keptStations(contents: WorldContents): StoredStations | null {
    return (
      this.current?.newerStations ??
      stationsFile(
        contents.stations,
        contents.stationRoutes,
        contents.stationNextId,
        contents.signals,
      )
    );
  }

  private wholeWorld() {
    const contents = this.editedWorld().contents();
    return {
      shards: worldShards(
        [...worldPlacements(contents.world, contents.refs), ...contents.unresolved],
        contents.track,
      ),
      notes: noteShards(contents.notes),
      consists: contents.consists,
      stations: this.keptStations(contents),
    };
  }

  private async restoreClearedWorld(current: OpenWorld, id: string) {
    this.dirty.forgetStored();
    if (await this.deletedWorld(id)) {
      this.unlistWorld(id);
      throw this.deletedWorldError(id, current.name);
    }
    this.expectNoStoredFiles();
    const whole = this.wholeWorld();
    const header = this.header(current);
    await this.storeModelFiles(
      [...referencedImports(whole.shards, whole.consists, [...this.keptModels])].flatMap(
        (sha256) => this.heldFile(sha256) ?? [],
      ),
    );
    if (current.underlay) {
      await this.storeModelFiles([await this.storedUnderlayFile(current.underlay.file)]);
    }
    const summary = await this.withRoomToStore(() =>
      this.repository.restore(id, header, whole.shards, whole.notes, whole.stations),
    );
    this.savedNotes.reset(whole.notes);
    this.restoringWorld = id;
    try {
      this.sheetSets.storeAgain();
    } finally {
      this.restoringWorld = null;
    }
    await this.lastSheetSetWrite;
    return summary;
  }

  private async storeWholeWorld(current: OpenWorld, id: string) {
    this.dirty.forgetStored();
    const contents = this.editedWorld().contents();
    const whole = this.wholeWorld();
    const header = this.header(current);
    const pending = this.dirty.take(
      contents.world,
      contents.refs,
      contents.track,
      contents.unresolved,
    );
    const flags = {
      notes: this.notesDirty,
      consists: this.consistsDirty,
      document: this.documentDirty,
      plans: this.plansDirty,
      camera: this.cameraDirty,
    };
    this.notesDirty = false;
    this.consistsDirty = false;
    this.documentDirty = false;
    this.plansDirty = false;
    this.cameraDirty = false;
    try {
      const summary = await this.withRoomToStore(() =>
        this.repository.restore(id, header, whole.shards, whole.notes, whole.stations),
      );
      this.savedNotes.reset(whole.notes);
      this.dirty.accept(pending);
      return summary;
    } catch (error) {
      this.dirty.restore(pending);
      this.notesDirty ||= flags.notes;
      this.consistsDirty ||= flags.consists;
      this.documentDirty ||= flags.document;
      this.plansDirty ||= flags.plans;
      this.cameraDirty ||= flags.camera;
      throw error;
    }
  }

  private async storedUnderlayFile(file: ImportedFile): Promise<StoredImport> {
    const known = await this.repository.importedFile(file.sha256);
    return known ?? { sha256: file.sha256, name: file.name, bytes: file.bytes };
  }

  private libraryImport(file: ImportedFile): LibraryImport {
    const listed = this.importedFiles.get(file.sha256);
    if (!listed) throw new Error(`the imported file ${file.name} wasn't added to the library`);
    return listed;
  }

  private unsavedRefusal(action: FileActionName): Reason | null {
    if (this.openWorldDeleted() || this.state.storageError !== null) return null;
    const sheetSets = action === "saving the version" ? null : this.unstoredSheetSets;
    if (!this.unsavedContent() && sheetSets === null) return null;
    const detail = this.lastSaveError ?? sheetSets?.reason;
    return {
      code: REASON.unsavedEdits,
      subjects: [this.worldSubjectOf()],
      ...(detail === undefined ? {} : { detail }),
      remedies: [
        { code: REMEDY.retrySave, subjects: [] },
        { code: REMEDY.exportWorld, subjects: [] },
        ...(this.copyLost ? [] : [{ code: REMEDY.discardUnsaved, subjects: [] }]),
      ],
    };
  }

  private worldSubjectOf(): Subject {
    return {
      kind: SUBJECT.world,
      id: this.current?.id ?? "unsaved",
      name: this.current?.name ?? "",
    };
  }

  private async fileAction(...action: Parameters<WorldSession["fileOutcome"]>): Promise<boolean> {
    return (await this.fileOutcome(...action)) === "done";
  }

  private fileOutcome(
    action: FileActionName,
    task: () => Promise<void>,
    keepsCurrentEdits = false,
    savesFirst = true,
    failureText: (error: unknown) => string = (error) => {
      const reason = reasonOfError(error);
      return toldAsIs(
        error,
        reason === null
          ? `${action} failed: ${errorText(error)}`
          : `${FILE_ACTIONS[action].name}: ${reasonText(reason)}`,
      );
    },
    failureKey: string = action,
    outcomeAction: OutcomeAction = FILE_ACTIONS[action],
    outcomeReason: (error: unknown) => Reason = (error) => failureReason(error, failureText(error)),
  ): Promise<FileActionOutcome> {
    const afterTheLastNote = async (): Promise<void> => {
      this.update({ fileNote: null });
      await task();
    };
    return this.backgroundFileAction(
      action,
      afterTheLastNote,
      keepsCurrentEdits,
      savesFirst,
      failureText,
      failureKey,
      outcomeAction,
      outcomeReason,
    );
  }

  private backgroundFileAction(
    action: FileActionName,
    task: () => Promise<void>,
    keepsCurrentEdits = false,
    savesFirst = true,
    failureText: (error: unknown) => string = (error) => `${action} failed: ${errorText(error)}`,
    failureKey: string = action,
    outcomeAction: OutcomeAction = FILE_ACTIONS[action],
    outcomeReason: (error: unknown) => Reason = (error) => failureReason(error, failureText(error)),
  ): Promise<FileActionOutcome> {
    const leavesWorld = WORLD_REPLACING_ACTIONS.has(action);
    if (leavesWorld) this.edited?.cancelKitReads?.();
    return this.inFileQueue(async () => {
      if (leavesWorld) this.edited?.cancelKitReads?.();
      if (savesFirst) await this.savePendingEditsNow();
      if (!keepsCurrentEdits) await this.storeUnstoredSheetSets();
      const refusal =
        savesFirst && this.planEditsWaiting()
          ? {
              code: REASON.unsavedEdits,
              subjects: [this.worldSubjectOf()],
              detail: this.pendingEditsDetail(),
              remedies:
                this.copyLost || this.pendingEditsStopped()
                  ? []
                  : [{ code: REMEDY.discardUnsaved, subjects: [] }],
            }
          : keepsCurrentEdits
            ? null
            : this.unsavedRefusal(action);
      if (refusal !== null) {
        this.update({ fileError: unsavedRefusalText(action, refusal) });
        reportRefused(this.outcomes, outcomeAction, refusal, "document");
        return "refusedUnsaved";
      }
      try {
        await task();
        this.clearOwnFailure(failureKey);
        return "done";
      } catch (error) {
        const fileError = failureText(error);
        this.actionFailure = { key: failureKey, fileError };
        this.update({ fileError });
        reportRefused(this.outcomes, outcomeAction, outcomeReason(error), "document");
        return "failed";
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
      const kept = await this.keepOpenWorld();
      const created = newWorldName(name, await this.repository.list());
      await this.createWorld(created);
      await this.refreshWorlds();
      this.noteKept(kept);
      this.reportDone(
        FILE_ACTIONS["new world"],
        quotedName(created),
        [this.worldSubject()],
        this.keptReasons(kept),
      );
    });
  }

  async openWorld(id: string): Promise<boolean> {
    const opened = await this.fileAction(
      "open",
      async () => {
        if (this.state.storageError !== null || this.current?.id === id) return;
        const name = this.state.worlds.find((world) => world.id === id)?.name;
        const keptOpen = await this.keepOpenWorld();
        const { stored, broughtBack } = await this.standingOf(id, name);
        if (!stored) {
          await this.refreshWorlds();
          throw new WorldGone(name, keptOpen);
        }
        const kept = joinedNotes(keptOpen, broughtBack);
        await this.openStored(id);
        await this.refreshWorlds();
        this.noteKept(kept);
        this.reportOpened(
          FILE_ACTIONS.open,
          quotedName(this.current?.name ?? ""),
          this.keptReasons(kept),
        );
      },
      false,
      true,
    );
    await this.modelsIn;
    return opened;
  }

  worldRenameIssue(id: string, name: string): string | null {
    const trimmed = name.trim();
    if (trimmed === "") return "is empty";
    const issue = this.worldNameIssue(trimmed);
    if (issue !== null) return issue;
    return this.state.worlds.some((world) => world.id !== id && world.name === trimmed)
      ? "is already used by another world"
      : null;
  }

  renameWorld(id: string, name: string): Promise<boolean> {
    return this.fileAction("rename", async () => {
      if (this.state.storageError !== null) throw new Error("storage is unavailable");
      await this.refreshWorlds();
      const issue = this.worldRenameIssue(id, name);
      if (issue !== null) throw new Error(`the name ${issue}`);
      const renamed = name.trim();
      const current = this.current;
      if (current?.id === id) {
        if (current.partUnread !== undefined) throw new Error(this.readOnlyRefusal());
        if (!this.canSave()) throw new Error(OPEN_IN_ANOTHER_TAB);
        if (current.name === renamed) return;
        this.current = { ...current, name: renamed };
        this.setWorldView(this.current, { save: "saving" });
        this.renamingOnly = !this.documentDirty;
        this.documentDirty = true;
        await this.saveNow();
        this.renamingOnly = false;
        if (this.saveFailed) {
          this.current = { ...this.current, name: current.name };
          this.setWorldView(this.current, {});
          throw new Error(this.lastSaveError ?? "the new name couldn't be saved");
        }
      } else {
        await this.renameUnopened(id, renamed);
      }
      await this.refreshWorlds();
    });
  }

  private async renameUnopened(id: string, name: string): Promise<void> {
    const lease = await this.locks.hold(id);
    try {
      if (!lease.exclusive) throw new Error(OPEN_IN_ANOTHER_TAB);
      const stored = await this.repository.read(id);
      if (!stored.ok) throw new WorldGone(undefined, null);
      const header = worldHeader(stored.value.manifest);
      if (header.name === name) return;
      const before = (await this.repository.list()).find((world) => world.id === id);
      const after = await this.repository.save(id, {
        header: { ...header, name },
        put: [],
        drop: [],
        putNotes: [],
        dropNotes: [],
      });
      if (before) this.pictures.carry(id, before.savedAt, after.savedAt);
      this.saves.announce(id);
    } finally {
      lease.release();
    }
  }

  private keepPicture(saved: WorldIndexEntry, keptFrom: number | null): void {
    if (keptFrom !== null) this.pictures.carry(saved.id, keptFrom, saved.savedAt);
    this.keepOpenPicture(saved.id, keptFrom !== null);
  }

  private keepOpenPicture(id: string | null, unlessKept: boolean, now = false): void {
    if (id === null || this.pictureHeld || this.current?.partUnread !== undefined) return;
    const members = (): ReadonlyArray<GhostMember> | null =>
      this.current?.id === id &&
      this.lease?.exclusive !== false &&
      this.openingModels === null &&
      !this.pictureHeld &&
      !this.unsavedContent()
        ? this.editedWorld().pictureMembers()
        : null;
    const capture = (): void => {
      if (this.current?.id !== id || this.openingModels !== null || this.pictureHeld) return;
      if (this.lease?.exclusive === false) return;
      const entry = this.state.worlds.find((world) => world.id === id);
      if (!entry) {
        if (!now) {
          void this.refreshWorlds().then(
            () => {
              if (this.state.worlds.some((world) => world.id === id)) capture();
            },
            () => undefined,
          );
        }
        return;
      }
      if (this.unsavedContent()) return;
      const source = { savedAt: entry.savedAt, missing: this.itemsNotShown() };
      if (unlessKept) this.pictures.keepUnlessKept(id, source, members, now);
      else this.pictures.keep(id, source, members);
    };
    if (this.openingModels === null) capture();
    else void this.modelsIn.then(capture);
  }

  private itemsNotShown(): number {
    const counts = this.editedWorld().loadReport().unloaded?.counts;
    return counts ? counts.placements + counts.trackPieces + counts.trains : 0;
  }

  watchWorldPictures(listener: (id: string) => void): () => void {
    return this.pictures.subscribe(listener);
  }

  async worldPicture(id: string): Promise<string | null> {
    if (this.state.storageError !== null) return null;
    return this.state.worlds.some((world) => world.id === id) ? this.pictures.picture(id) : null;
  }

  async versionCount(id: string): Promise<number | null> {
    try {
      return (await this.repository.versions(id)).length;
    } catch {
      return null;
    }
  }

  deleteWorld(id: string): Promise<boolean> {
    return this.fileAction(
      "delete",
      async () => {
        if (this.state.storageError !== null) throw new Error("storage is unavailable");
        await this.lastSheetSetWrite;
        const current = this.current?.id === id;
        const name =
          (current ? this.current?.name : undefined) ??
          this.state.worlds.find((world) => world.id === id)?.name ??
          "";
        if (current) {
          const lease = this.lease;
          const unheld =
            (this.state.readOnly && this.current?.partUnread === undefined) || !lease?.exclusive;
          if (unheld && !(await this.deletedForGood(id))) throw new Error(OPEN_IN_ANOTHER_TAB);
          this.stopWatchingStoredCopy();
          try {
            if (!unheld) await this.forgetWorld(id);
            else if (!(await this.removeUnopened(id))) throw this.deletedWorldError(id, name);
          } catch (error) {
            const open = this.current;
            if (error instanceof WorldSavedElsewhere && open?.id === id) {
              await this.meetNewerSave(open);
              throw new Error(savedElsewhereText(open.name), { cause: error });
            }
            if (!this.deletedWorlds.has(id)) this.watchStoredCopy();
            this.syncUnsaved();
            throw error;
          }
          this.deletions.announce(id);
          await this.leaveDeleted(id, name);
        } else if (await this.removeUnopened(id, () => this.newestGoes(id))) {
          this.deletions.announce(id);
        } else {
          throw new Error(OPEN_IN_ANOTHER_TAB);
        }
        await this.refreshWorlds();
        const removed: Change = { kind: "removed", subject: { kind: SUBJECT.world, id, name } };
        if (!current) {
          this.reportDone(FILE_ACTIONS.delete, quotedName(name), [removed]);
          return;
        }
        const object = `${quotedName(name)} and opened ${quotedName(this.current?.name ?? "")}`;
        this.onceOpen(FILE_ACTIONS.delete, object, () => {
          const next = this.openedReport();
          this.reportDone(FILE_ACTIONS.delete, object, [removed, ...next.changes], next.reasons);
        });
      },
      true,
    );
  }

  private async forgetWorld(id: string): Promise<void> {
    await this.withRoomToStore(() => this.repository.tombstone(id));
    this.pictures.forget(id);
    this.deletedWorlds.add(id);
    this.deletedHere.add(id);
    if (this.undoHistoryOpening.id === id) this.stopUndoHistoryRetry();
    try {
      await this.repository.remove(id);
      this.unlistWorld(id);
    } catch (error) {
      if (
        (await this.ownCopyStored(id).catch(() => false)) &&
        (await this.repository.untombstone(id).then(
          () => true,
          () => false,
        ))
      ) {
        this.deletedWorlds.delete(id);
        this.deletedHere.delete(id);
        if (this.undoHistoryOpening.id === id) this.retryUndoHistory(this.undoHistoryOpening);
      } else if (await this.deletedForGood(id)) {
        const listed = this.state.worlds.find((world) => world.id === id)?.name;
        this.unlistWorld(id);
        if (this.current?.id === id) throw this.deletedWorldError(id, this.current.name);
        throw new UnopenedWorldDeleted(listed ?? "That world");
      }
      throw error;
    }
  }

  private async ownCopyStored(id: string): Promise<boolean> {
    return (await this.repository.checkStored(id, [])).manifest;
  }

  private deletedWorldError(id: string, name: string): WorldDeleted {
    return new WorldDeleted(name, this.deletedHere.has(id));
  }

  private openWorldDeleted(): boolean {
    const id = this.current?.id;
    return id !== null && id !== undefined && this.deletedWorlds.has(id);
  }

  private async deletedWorld(id: string): Promise<boolean> {
    if (this.deletedWorlds.has(id)) return true;
    if (!(await this.repository.tombstoned(id).catch(() => false))) return false;
    this.deletedWorlds.add(id);
    return true;
  }

  deleteBlank(id: string, name: string, mapModels: ReadonlySet<string>): Promise<boolean> {
    return this.fileAction(
      "delete",
      async () => {
        if (this.current?.id === id) return;
        const blank = (): Promise<boolean> => this.storedBlank(id, name, mapModels);
        if (!(await this.removeUnopened(id, blank))) return;
        this.deletions.announce(id);
        await this.refreshWorlds();
        this.reportDone(FILE_ACTIONS.delete, quotedName(name), [
          { kind: "removed", subject: { kind: SUBJECT.world, id, name } },
        ]);
      },
      true,
    );
  }

  private async newestGoes(id: string): Promise<boolean> {
    await this.repository.forgetRead(id);
    return true;
  }

  private async removeUnopened(
    id: string,
    goes: () => Promise<boolean> = async () => true,
  ): Promise<boolean> {
    const lease = await this.locks.hold(id);
    try {
      if (!lease.exclusive || !(await goes())) return false;
      await this.forgetWorld(id);
      return true;
    } finally {
      lease.release();
    }
  }

  private async listVersions(id: string): Promise<void> {
    if (this.state.storageError !== null) return;
    const versions = await this.readableVersions(id);
    if (this.current?.id !== id) return;
    this.savedVersions = versions;
    this.dropDeletedComparison();
    this.update({});
  }

  private dropDeletedComparison(): void {
    const compared = this.comparedVersion;
    if (compared !== null && !this.savedVersions.some((saved) => saved.version === compared)) {
      this.comparedVersion = null;
      void this.editedWorld().compareWith(null);
    }
  }

  saveVersion(name: string): Promise<boolean> {
    return this.fileAction("saving the version", async () => {
      const id = this.current?.id ?? null;
      if (id === null || this.state.storageError !== null) {
        throw new Error("storage is unavailable");
      }
      if (worldReadOnly(this.state)) {
        throw new Error("this world is read-only here");
      }
      const issue = this.worldNameIssue(name);
      if (issue !== null) throw new Error(`the name ${issue}`);
      const trimmed = name.trim();
      const saved = await this.withRoomToStore(() =>
        this.repository.saveVersion(
          id,
          trimmed === "" ? unusedVersionName(this.savedVersions) : trimmed,
        ),
      );
      await this.listVersions(id);
      this.reportDone(
        FILE_ACTIONS["saving the version"],
        quotedName(saved.name),
        [
          {
            kind: "extension",
            code: CHANGE.saved,
            subjects: [{ kind: SUBJECT.world, id, name: saved.name }],
          },
        ],
        [],
        "canvas",
      );
    });
  }

  removeVersion(world: string, version: number): Promise<boolean> {
    return this.fileAction(
      "deleting the version",
      async () => {
        const id = this.current?.id ?? null;
        if (id === null || this.state.storageError !== null) {
          throw new Error("storage is unavailable");
        }
        if (id !== world) throw new Error("another world opened meanwhile, so it was kept");
        if (worldReadOnly(this.state)) throw new Error("this world is read-only here");
        await this.repository.removeVersion(id, version);
        if (this.comparedVersion === version) {
          this.comparedVersion = null;
          await this.editedWorld().compareWith(null);
        }
        await this.listVersions(id);
      },
      true,
      false,
    );
  }

  async openVersion(version: number): Promise<boolean> {
    const opened = await this.fileAction("opening the version", async () => {
      const current = this.current;
      const entry = this.savedVersions.find((saved) => saved.version === version);
      if (current === null || current.id === null || !entry) {
        throw new Error(`version ${version} isn't saved`);
      }
      const read = await this.repository.readVersion(current.id, entry.version);
      if (!read.ok) throw new Error(issueText(read.issues));
      const { manifest, shards, notes } = read.value;
      const kept = await this.keepOpenWorld();
      const name = unusedWorldName(
        versionWorldName(current.name, entry.name),
        await this.repository.list(),
      );
      const summary = await this.withRoomToStore(() =>
        this.repository.create(
          { ...worldHeader(manifest), name },
          shards,
          notes,
          read.value.stations ?? null,
        ),
      );
      await this.openStored(summary.id);
      await this.refreshWorlds();
      this.noteKept(kept);
      this.reportOpened(
        FILE_ACTIONS["opening the version"],
        `${quotedName(entry.name)} as ${quotedName(name)}`,
        this.keptReasons(kept),
      );
    });
    await this.modelsIn;
    return opened;
  }

  compareWithVersion(version: number | null): Promise<boolean> {
    return this.fileAction(
      "comparing versions",
      async () => {
        if (version === null) {
          this.comparedVersion = null;
          await this.editedWorld().compareWith(null);
          return;
        }
        const id = this.current?.id ?? null;
        const entry = this.savedVersions.find((saved) => saved.version === version);
        if (id === null || !entry) throw new Error(`version ${version} isn't saved`);
        await this.savingMeanwhile(async () => {
          const read = await this.repository.readVersion(id, entry.version);
          if (!read.ok) throw new Error(issueText(read.issues));
          const stored = storedContents(
            read.value.manifest,
            read.value.shards,
            read.value.notes,
            read.value.stations ?? null,
          );
          if (!stored.ok) throw new Error(issueText(stored.issues));
          await this.ensureImports(
            stored.value,
            (sha256) => this.repository.importedFile(sha256),
            null,
            LEAVES_REFUSED_OUT,
            NO_SOURCES,
            null,
            "offer",
          );
          await this.editedWorld().compareWith({
            version: entry.version,
            name: entry.name,
            stored: stored.value,
          });
        });
        this.comparedVersion = entry.version;
      },
      true,
    );
  }

  async exportWorld(): Promise<ReportedWorldExport> {
    try {
      const { missing, lacksLastEdits, ...packed } = await this.packWorld();
      const name = this.current?.name ?? "";
      const id = this.current?.id ?? null;
      const count = id === null ? 0 : await this.versionCount(id);
      const staying: Reason[] =
        count === 0
          ? []
          : [
              {
                code: REASON.versionsStay,
                subjects: [],
                ...(count === null ? {} : { count }),
              },
            ];
      return {
        ...packed,
        delivered: () => {
          packed.delivered();
          this.reportDone(
            EXPORT,
            `${quotedName(name)} to ${packed.fileName}`,
            [
              { kind: "added", subject: { kind: SUBJECT.file, id: packed.fileName } },
              ...modelFilesSkipped(missing),
            ],
            [...modelFilesMissing(missing), ...lastEditsMissing(lacksLastEdits), ...staying],
          );
        },
        undelivered: (error) => {
          reportRefused(
            this.outcomes,
            EXPORT,
            failedBecause(`the download of ${packed.fileName} failed: ${errorText(error)}`),
            "document",
          );
        },
      };
    } catch (error) {
      reportRefused(this.outcomes, EXPORT, failedBecause(errorText(error)), "document");
      throw error;
    }
  }

  private currentArchive(): WorldArchive {
    const current = this.current;
    if (!current) throw new Error("no world is open");
    const { contents, shards, notes, manifest } = this.persisted(current);
    const imports: ImportedFile[] = [
      ...referencedImports(shards, contents.consists, manifest.models ?? []),
    ].flatMap((sha256) => {
      const file = this.importedFiles.get(sha256) ?? this.unlistedFiles.get(sha256);
      return file ? [file] : [];
    });
    const underlay = current.underlay?.file;
    if (underlay && !imports.some((file) => file.sha256 === underlay.sha256))
      imports.push(underlay);
    const stations = this.keptStations(contents);
    return {
      manifest,
      shards,
      notes,
      ...(stations ? { stations } : {}),
      credits: "",
      imports,
    };
  }

  private async currentArchiveWithFiles(): Promise<WorldArchive> {
    const archive = this.currentArchive();
    const { files, missing } = await this.filesToExport(
      archive.shards,
      archive.manifest.consists ?? [],
      archive.manifest.models ?? [],
    );
    if (missing.length > 0) {
      throw new Error(`the imported file with sha256 ${missing[0]} isn't loaded`);
    }
    const underlay = this.current?.underlay?.file;
    const imports =
      underlay && !files.some((file) => file.sha256 === underlay.sha256)
        ? [...files, underlay]
        : files;
    return { ...archive, imports };
  }

  private async builderCredits(archive: WorldArchive, view: CreditsView): Promise<string> {
    const consists = archive.manifest.consists ?? [];
    const records = [
      ...archive.shards.flatMap((shard) => shard.placements),
      ...consists.flatMap((consist) => [consist, ...(consist.coupled ?? [])]),
    ];
    return this.credits.exportText(
      creditsForExport(
        view,
        this.editedWorld().creditsFor(records),
        await this.packedModelCredits(archive.imports, view),
      ),
    );
  }

  async exportBuilder(
    builderId: number,
    format: BuilderFormat,
    returning = false,
  ): Promise<ExportedWorld | null> {
    let exported: ExportedWorld | null = null;
    await this.fileAction(
      "exporting a builder",
      async () => {
        await this.editedWorld().settleGesture();
        await this.sheetSetsLoaded();
        const view = await this.loadCredits();
        if (this.current !== null && this.openBrokeOff()) {
          throw new Error("the open world isn't shown whole; reload the page to open it again");
        }
        const contribution = builderArchive(
          await this.currentArchiveWithFiles(),
          builderId,
          returning,
        );
        const archive = { ...contribution, credits: await this.builderCredits(contribution, view) };
        const bytes = this.repository.packArchive(archive);
        const checked = await this.repository.readArchive(bytes);
        if (!checked.ok) throw issuesError(checked.issues);
        const { manifest, shards } = archive;
        if (format === "kit") {
          if (manifest.placements + manifest.track === 0) {
            throw new Error("a kit needs models or track; export this contribution as a world");
          }
          if (this.state.storageError !== null) throw new Error("storage is unavailable");
          const parts = await this.editedWorld().partsIn(shards);
          const listed = await this.storeKit(manifest, "club", bytes, parts);
          exported = { fileName: exportFileName(listed, ["kit"], WORLD_ARCHIVE_EXTENSION), bytes };
        } else {
          exported = {
            fileName: exportFileName(
              manifest.name,
              returning ? ["returned"] : [],
              WORLD_ARCHIVE_EXTENSION,
            ),
            bytes,
          };
        }
        this.reportDone(EXPORT, `${quotedName(manifest.name)} to ${exported.fileName}`, [
          { kind: "added", subject: { kind: SUBJECT.file, id: exported.fileName } },
        ]);
      },
      true,
    );
    return exported;
  }

  returnBuilder(builderId: number, { bytes }: ModelFileInput): Promise<boolean> {
    return this.fileAction("returning a builder's work", async () => {
      const current = this.current;
      if (!current || current.id === null || this.state.storageError !== null) {
        throw new Error("storage is unavailable");
      }
      if (worldReadOnly(this.state) || !this.canSave()) {
        throw new Error("this world is read-only here");
      }
      const edited = this.editedWorld();
      await edited.settleGesture();
      await this.saveNow();
      if (this.unsavedContent() || this.saveFailed) {
        throw new Error("save this world before returning a builder's work");
      }
      const id = current.id;
      const returned = await this.repository.readArchive(bytes);
      if (!returned.ok) throw issuesError(returned.issues);
      const before = await this.currentArchiveWithFiles();
      const merged = returnBuilderArchive(before, returned.value, builderId);
      const decoded = storedContents(
        merged.manifest,
        merged.shards,
        merged.notes,
        merged.stations ?? null,
      );
      if (!decoded.ok) throw issuesError(decoded.issues);
      const incoming = returned.value.imports.filter(
        (file) => file.sha256 !== returned.value.manifest.underlay?.image,
      );
      await this.ensureImports(
        { shards: returned.value.shards, consists: returned.value.manifest.consists ?? [] },
        this.carriedFiles(incoming),
        null,
      );
      const issues = edited.validate(decoded.value);
      if (issues.length > 0) throw new Error(issueText(issues));
      const packed = this.repository.packArchive(merged);
      const checked = await this.repository.readArchive(packed);
      if (!checked.ok) throw issuesError(checked.issues);
      await this.storeModelFiles(
        incoming.map(
          (file) =>
            this.importedFiles.get(file.sha256) ?? this.unlistedFiles.get(file.sha256) ?? file,
        ),
      );
      const ensureUnchanged = (): void => {
        const now = this.currentArchive();
        if (
          this.current?.id !== id ||
          !this.canSave() ||
          this.planEditsWaiting() ||
          canonicalJson(persistedApartFromCamera(now.manifest)) !==
            canonicalJson(persistedApartFromCamera(before.manifest)) ||
          canonicalJson(now.shards) !== canonicalJson(before.shards) ||
          canonicalJson(now.notes) !== canonicalJson(before.notes) ||
          canonicalJson(now.stations ?? null) !== canonicalJson(before.stations ?? null)
        ) {
          throw new Error("this world changed while the returned file was read; return it again");
        }
      };
      ensureUnchanged();
      const builder = this.roster.contributors().find((entry) => entry.id === builderId);
      const stored = await this.repository.read(id);
      if (!stored.ok) throw issuesError(stored.issues);
      await this.sheetSetsLoaded();
      const backupName = unusedWorldName(
        `${current.name} (before ${builder?.name ?? "builder"} returned work)`
          .slice(0, WORLD_NAME_MAX_LENGTH)
          .trim(),
        await this.repository.list(),
      );
      const { sheets: _backupSheets, ...backupHeader } = worldHeader(stored.value.manifest);
      const sheets = await this.repository.sheetSets(id);
      const backup = await this.withRoomToStore(() =>
        this.repository.create(
          { ...backupHeader, name: backupName },
          stored.value.shards,
          stored.value.notes,
          stored.value.stations ?? null,
        ),
      );
      if (sheets !== undefined) {
        try {
          await this.repository.putSheetSets(backup.id, sheets);
        } catch (error) {
          await this.repository.remove(backup.id).catch(() => undefined);
          throw error;
        }
      }
      try {
        ensureUnchanged();
      } catch (error) {
        await this.repository.remove(backup.id).catch(() => undefined);
        throw error;
      }
      const shardNames = new Set(merged.shards.map((shard) => shardName(shard.superChunk)));
      const noteNames = new Set(merged.notes.map((shard) => shardName(shard.superChunk)));
      const { sheets: _sheets, ...header } = worldHeader(merged.manifest);
      await this.withRoomToStore(() =>
        this.repository.save(id, {
          header: {
            ...header,
            ...(current.underlay === null && this.header(current).underlay !== undefined
              ? { underlay: this.header(current).underlay }
              : {}),
          },
          put: merged.shards,
          drop: stored.value.shards
            .map((shard) => shard.superChunk)
            .filter((chunk) => !shardNames.has(shardName(chunk))),
          putNotes: merged.notes,
          dropNotes: stored.value.notes
            .map((shard) => shard.superChunk)
            .filter((chunk) => !noteNames.has(shardName(chunk))),
          stations: merged.stations ?? null,
        }),
      );
      await this.repository.putUndoHistory(id, null);
      this.saves.announce(id);
      await this.loadWorld(id);
      await this.refreshWorlds();
      const name = builder?.name ?? "the builder";
      const note = `${name}'s returned work replaced their previous contribution. The previous world is saved as "${backup.name}"; open it with File > Open a world….`;
      this.update({ fileNote: note });
      this.reportDone(
        FILE_ACTIONS["returning a builder's work"],
        quotedName(name),
        [{ kind: "added", subject: { kind: SUBJECT.world, id, name: current.name } }],
        [{ code: REASON.explained, subjects: [], detail: note }],
      );
    });
  }

  async openKit(id: string): Promise<boolean> {
    const stored = await this.storedKit(id).catch((error: unknown) => {
      this.update({ fileError: errorText(error) });
      return null;
    });
    if (!stored) return false;
    return this.importWorld(
      stored.bytes,
      exportFileName(stored.kit.name, [], WORLD_ARCHIVE_EXTENSION),
    );
  }

  async ldrawExportHeader(recapture?: () => void): Promise<LdrawExportHeader> {
    const current = this.current;
    if (!current) throw new Error("no world is open");
    const worldName = current.name;
    const edited = this.editedWorld();
    let placed = edited.placedCredits();
    let importedModels = edited.importedCredits([]);
    const pending = this.planEditsWaiting();
    return this.inFileQueue(async () => {
      if (pending || this.planEditsWaiting()) {
        if (this.current?.id !== current.id) {
          throw new Error("Can't export yet: another world is open");
        }
        await this.saveBeforeExport();
        placed = edited.placedCredits();
        importedModels = edited.importedCredits([]);
        recapture?.();
      }
      const loadedCredits = await this.loadCredits();
      const imported = await this.importedModelCredits(importedModels, loadedCredits);
      const credits = this.credits.exportText(creditsForExport(loadedCredits, placed, imported));
      return { worldName, disclaimer: this.disclaimer, credits };
    });
  }

  ldrawExported(outcome: LdrawExportOutcome): void {
    const { fileName } = outcome;
    if (outcome.failure !== null) {
      reportRefused(this.outcomes, EXPORT_LDRAW, failedBecause(outcome.failure), "document");
      return;
    }
    this.reportDone(
      EXPORT_LDRAW,
      `${quotedName(outcome.worldName)} to ${fileName}`,
      [{ kind: "added", subject: { kind: SUBJECT.file, id: fileName } }],
      lastEditsMissing(this.pendingEditsStopped() && this.planEditsWaiting()),
    );
  }

  private packWorld(): Promise<PackedWorld> {
    return this.inFileQueue(async () => {
      await this.saveBeforeExport();
      void this.checkStorageKept();
      const current = this.current;
      if (!current) throw new Error("no world is open");
      const edited = this.editedWorld();
      const loadedCredits = await this.loadCredits();
      await this.sheetSetsLoaded();
      if (this.planEditsWaiting()) await this.saveBeforeExport();
      const { contents, shards, notes, manifest } = this.persisted(current);
      const placed = edited.placedCredits();
      const { files: models, missing } = await this.filesToExport(
        shards,
        contents.consists,
        manifest.models ?? [],
      );
      const imported = await this.packedModelCredits(models, loadedCredits);
      const credits = this.credits.exportText(creditsForExport(loadedCredits, placed, imported));
      const underlay = current.underlay?.file;
      const imports =
        underlay && !models.some((file) => file.sha256 === underlay.sha256)
          ? [...models, underlay]
          : models;
      const stations = this.keptStations(contents);
      const bytes = this.repository.packArchive({
        manifest,
        shards,
        notes,
        ...(stations ? { stations } : {}),
        credits,
        imports,
      });
      const reopened = await this.repository.readArchive(bytes);
      if (!reopened.ok) throw new Error(unopenableText(reopened.issues));
      const worldId = current.id;
      return {
        fileName: exportFileName(
          exportOwnerName(current.name, manifest.event?.title),
          [],
          WORLD_ARCHIVE_EXTENSION,
        ),
        bytes,
        missing,
        lacksLastEdits: this.planEditsWaiting(),
        delivered: () => {
          if (worldId !== null) this.modelsExported(worldId, imports);
        },
      };
    });
  }

  private modelsExported(worldId: string, imports: ReadonlyArray<ImportedFile>): void {
    const exported = this.exportedModels.get(worldId) ?? new Set<string>();
    for (const { sha256 } of imports) exported.add(sha256);
    this.exportedModels.set(worldId, exported);
  }

  private persisted(current: OpenWorld) {
    const contents = this.editedWorld().contents();
    const shards = worldShards(
      [...worldPlacements(contents.world, contents.refs), ...contents.unresolved],
      contents.track,
    );
    const notes = noteShards(contents.notes);
    const manifest = worldManifest(
      this.exportedHeader(current),
      shards.map(shardEntry),
      notes.map(noteShardEntry),
    );
    return { contents, shards, notes, manifest };
  }

  private async storedFile(sha256: string): Promise<StoredImport | undefined> {
    if (this.state.storageError !== null) return undefined;
    return this.repository.importedFile(sha256).catch(() => undefined);
  }

  private async filesToExport(
    shards: ReadonlyArray<WorldShardV2>,
    consists: ReadonlyArray<ConsistRecordV1>,
    kept: ReadonlyArray<string>,
  ): Promise<{
    readonly files: ReadonlyArray<ImportedFile>;
    readonly missing: ReadonlyArray<string>;
  }> {
    const files: ImportedFile[] = [];
    const missing: string[] = [];
    for (const sha256 of referencedImports(shards, consists, kept)) {
      const file =
        this.importedFiles.get(sha256) ??
        this.unlistedFiles.get(sha256) ??
        (await this.storedFile(sha256));
      if (file) files.push(file);
      else missing.push(sha256);
    }
    return { files, missing };
  }

  private loadedImports(
    shards: ReadonlyArray<WorldShardV2>,
    consists: ReadonlyArray<ConsistRecordV1>,
  ): LibraryImport[] {
    return [...referencedImports(shards, consists)].map((sha256) => {
      const file = this.importedFiles.get(sha256);
      if (!file) throw new Error(`the imported file with sha256 ${sha256} isn't loaded`);
      return file;
    });
  }

  private loadedImport(sha256: string): ImportedFile {
    const file = this.importedFiles.get(sha256);
    if (!file) throw new Error(`the imported file with sha256 ${sha256} isn't loaded`);
    return file;
  }

  private async packedModelCredits(
    files: ReadonlyArray<ImportedFile>,
    credits: Pick<CreditsView, "pinnedOmrErrata">,
  ): Promise<ReadonlyArray<ImportedModelCredit>> {
    const packed = new Set(files.map(({ sha256 }) => sha256));
    const loaded = this.editedWorld()
      .importedCredits([...packed])
      .filter(({ sha256 }) => packed.has(sha256) && this.importedFiles.has(sha256));
    const credited = new Set(loaded.map(({ sha256 }) => sha256));
    const unloaded = files.filter(({ sha256 }) => !credited.has(sha256));
    const [full, partial] = await Promise.all([
      this.importedModelCredits(loaded, credits),
      Promise.all(unloaded.map((file) => unloadedModelCredit(file, credits))),
    ]);
    return bySha256([...full, ...partial]);
  }

  private importedModelCredits(
    models: ReadonlyArray<WorldImportCredit>,
    credits: Pick<CreditsView, "pinnedOmrErrata">,
  ): Promise<ReadonlyArray<ImportedModelCredit>> {
    const unique = new Map(bySha256(models).map((model) => [model.sha256, model]));
    return Promise.all(
      [...unique.values()].map(async (model) => ({
        name: this.loadedImport(model.sha256).name,
        sha256: model.sha256,
        authors: [...new Set(model.credit.sections.map((section) => section.author))],
        licenses: [...new Set(model.credit.sections.flatMap((section) => section.license ?? []))],
        loaded: true,
        errata: await omrErrataOf(this.loadedImport(model.sha256), credits.pinnedOmrErrata),
        parts:
          model.parts === null
            ? null
            : {
                custom: byReference(model.parts.custom),
                library: byReference(model.parts.library),
              },
      })),
    );
  }

  async importWorld(bytes: Uint8Array, fileName: string = WORLD_FILE): Promise<boolean> {
    const outcome = await this.importArchive(
      () => this.repository.readArchive(bytes),
      fileName,
      REPLACES_UNTOUCHED_FIRST_WORLD,
    );
    return outcome === "done";
  }

  importWorldFiles(
    files: ReadonlyMap<string, Uint8Array>,
    name: string,
  ): Promise<FileActionOutcome> {
    return this.importArchive(
      () => this.repository.readWorldFiles(files),
      quotedName(name),
      REPLACES_UNTOUCHED_FIRST_WORLD,
      STARTER_ACTION,
    );
  }

  async retryWorldImport(): Promise<boolean> {
    const retry = this.retryOpening;
    if (retry === null) return false;
    this.retryOpening = null;
    this.update({ worldRetry: null });
    return (await retry()) === "done";
  }

  inOpenWorld<T>(read: () => Promise<T>): Promise<T> {
    return this.inFileQueue(() => this.savingMeanwhile(read));
  }

  async exportPlan(planId: string): Promise<ExportedWorld | null> {
    let followed: string | null = planId;
    let name = this.planService.plans().find((plan) => plan.id === planId)?.name ?? planId;
    const unfollow = this.planService.onRenamed((renames) => {
      if (followed === null) return;
      name = renames.dropped.get(followed)?.name ?? name;
      followed = followedPlanId(followed, renames);
    });
    const currentPlanId = (): string => {
      if (followed === null) throw planClosed(planId, name);
      return followed;
    };
    let exported: ExportedWorld | null = null;
    try {
      await this.fileAction(
        "saving the plan",
        async () => {
          const packed = await this.packPlan(currentPlanId);
          const savedId = currentPlanId();
          exported = packed.exported;
          this.update({
            fileError: null,
            fileNote: trainsLeftNote(packed.trainsLeft, PLAN_LEAVES),
          });
          this.reportPlanSaved(savedId, packed);
        },
        true,
      );
    } finally {
      unfollow();
    }
    return exported;
  }

  private reportPlanSaved(planId: string, packed: PackedPlan): void {
    const { trainsLeft, missing, labelsLeft, exported } = packed;
    const plan = this.plans.regions.find((region) => region.id === planId);
    const tableTypes = this.plans.tableTypes.length;
    const leftOut = [
      ...(trainsLeft.length > 0 ? [trainsNamed(trainsLeft)] : []),
      ...(tableTypes > 0 ? [`${tableTypes} table ${tableTypes === 1 ? "type" : "types"}`] : []),
      ...venueBuildersNamed(plan),
      ...labelsNamed(labelsLeft),
      ...(this.underlay() === null ? [] : ["the floor plan underlay"]),
    ];
    const skipped: Change[] = [
      ...trainsSkipped(trainsLeft),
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
    const reasons: Reason[] = [
      ...(missing === null
        ? []
        : [
            {
              code: REASON.planFileMissingPieces,
              subjects: [],
              detail: listedNames(missingNamed(missing)),
            },
          ]),
      ...(leftOut.length === 0
        ? []
        : [
            {
              code: REASON.planFileLeavesOut,
              subjects: [],
              detail: `it leaves out ${listedNames(leftOut)}`,
            },
          ]),
    ];
    this.reportDone(
      FILE_ACTIONS["saving the plan"],
      `${quotedName(plan?.name ?? "")} to ${exported.fileName}`,
      [{ kind: "added", subject: { kind: SUBJECT.file, id: exported.fileName } }, ...skipped],
      reasons,
    );
  }

  private async planOutputs(currentPlanId: () => string): Promise<PlanOutputs> {
    const edited = this.editedWorld();
    const partsList = await this.boms.billOfMaterials(edited, {
      kind: "plan",
      planId: currentPlanId(),
    });
    const { files } = partsList;
    return {
      [PLAN_SHEET_FILE]: await this.planService.settle(() => {
        edited.settlePlanChecks();
        const planId = currentPlanId();
        const scope = { kind: "plan", planId } as const;
        return this.sheets.printable(edited, planId, { ...partsList, scope });
      }),
      [PARTS_CSV_FILE]: files.plainCsv,
      [BRICKLINK_XML_FILE]: files.brickLinkXml,
      [REBRICKABLE_CSV_FILE]: files.rebrickableCsv,
    };
  }

  private async packPlan(currentPlanId: () => string): Promise<PackedPlan> {
    const edited = this.editedWorld();
    await edited.trackSupportLoaded();
    await this.sheetSetsLoaded();
    const { read, sheets } = await this.planService.settle(() => {
      const planId = currentPlanId();
      return { read: edited.planContents(planId), sheets: this.sheetSets.records(planId) };
    });
    if (!read.ok) throw new Error(issueText(read.issues));
    const [loadedCredits, outputs] = await this.savingMeanwhile(() =>
      Promise.all([this.loadCredits(), this.planOutputs(currentPlanId)]),
    );
    const { region, placements, track, placed, imported, trainImports } = read.value;
    const { trainsLeft, missing, labelsLeft } = read.value;
    const files = bySha256(imported).map((model) => this.loadedImport(model.sha256));
    const credited = await this.importedModelCredits([...imported, ...trainImports], loadedCredits);
    const credits = this.credits.exportText(creditsForExport(loadedCredits, placed, credited));
    const shards = planShards(placements, track);
    const event = this.events.event();
    const manifest = planManifest(
      {
        bundleVersion: this.bundleVersion,
        plan: planRecord(region),
        disclaimer: this.disclaimer,
        ...(event === null ? {} : { event }),
        ...(sheets === null ? {} : { sheets }),
        ...(missing === null ? {} : { missing }),
      },
      shards.map(shardEntry),
    );
    const fileName = exportFileName(
      exportOwnerName(this.current?.name ?? "", event?.title),
      [region.name],
      PLAN_ARCHIVE_EXTENSION,
    );
    return {
      trainsLeft,
      missing,
      labelsLeft,
      exported: {
        fileName,
        bytes: this.repository.packPlanArchive({
          manifest,
          shards,
          credits,
          outputs,
          imports: files,
        }),
      },
    };
  }

  private reportPlanOver(
    plan: Subject,
    over: ReadonlyArray<Subject>,
    placesParts: boolean,
    unstored: Reason | null,
  ): void {
    this.reportDone(
      FILE_ACTIONS["opening the plan"],
      quotedName(plan.name ?? plan.id),
      [{ kind: "extension", code: CHANGE.opened, subjects: [plan] }],
      [
        {
          code: REASON.planOverPlan,
          subjects: [...over],
          ...(placesParts && {
            remedies: [{ code: REMEDY.undoAndAddToThisWorld, subjects: [] }],
          }),
        },
        ...(unstored === null ? [] : [unstored]),
      ],
    );
  }

  openPlan(file: ModelFileInput): Promise<boolean> {
    return this.fileAction(
      "opening the plan",
      this.whileReading(file.name, async () => {
        const archive = await this.repository.readPlanArchive(file.bytes);
        if (!archive.ok) throw issuesError(archive.issues);
        const { manifest, imports } = archive.value;
        const shards = archive.value.shards.map(worldShardOfPlan);
        const placesParts = shards.some(
          ({ placements, track }) => placements.length + track.length > 0,
        );
        let reportStoring = (unstored: Reason | null): void => this.reportUnstored(unstored);
        const unstored = await this.placeThenStore(
          manifest.bundleVersion,
          shards,
          imports,
          "the plan opened",
          async () => {
            const opening = await this.editedWorld().addPlan({
              plan: manifest.plan,
              shards,
              ...(manifest.missing ? { missing: manifest.missing } : {}),
              ...(manifest.event ? { event: manifest.event } : {}),
            });
            switch (opening.kind) {
              case "opened":
                if (manifest.sheets) this.sheetSets.restore(opening.plan.id, manifest.sheets);
                if (opening.over.length > 0) {
                  reportStoring = (failed) =>
                    this.reportPlanOver(opening.plan, opening.over, placesParts, failed);
                }
                return [];
              case "refused":
                return opening.issues.map((issue) =>
                  issue.path === manifest.plan.name ? { ...issue, path: file.name } : issue,
                );
              case "overlaps":
                throw planFileOverlaps(file.name, opening.reason);
              case "blocked":
                throw new Error(`${file.name}: ${opening.reason}`);
              case "present":
                throw new Error(
                  `everything ${manifest.plan.name} places is already placed in this world, at the same places, so opening it would place it twice. Open it in an empty world`,
                );
              default: {
                const unhandled: never = opening;
                throw new Error(`unhandled plan opening ${String(unhandled)}`);
              }
            }
          },
        );
        reportStoring(unstored);
      }),
      true,
    );
  }

  addToWorld(file: ModelFileInput): Promise<boolean> {
    return this.oneMemberFileAtATime(() => this.addMemberFile(file));
  }

  reviewMemberWorld(
    file: ModelFileInput,
    review: (review: MemberReview) => Promise<void>,
  ): Promise<boolean> {
    return this.oneMemberFileAtATime(() => this.reviewMemberFile(file, review));
  }

  fileOnItsWay(): boolean {
    return (
      this.addingToWorld ||
      this.state.openingFile !== null ||
      (this.edited?.memberHoldWaits?.() ?? false)
    );
  }

  private async oneMemberFileAtATime(add: () => Promise<boolean>): Promise<boolean> {
    if (this.fileOnItsWay()) return this.refusedWhileReading("adding to this world");
    this.addingToWorld = true;
    try {
      return await add();
    } finally {
      this.addingToWorld = false;
    }
  }

  private refusedWhileReading(action: FileActionName): false {
    reportRefused(this.outcomes, FILE_ACTIONS[action], reasonFor(REASON.importRunning), "document");
    return false;
  }

  private addMemberFile({ name, bytes }: ModelFileInput): Promise<boolean> {
    const claim = this.editedWorld().claimHand();
    return this.fileAction(
      "adding to this world",
      this.whileReading(name, async () => {
        const member = await this.memberFile(name, bytes);
        let unloaded = NOTHING_UNLOADED;
        const notice = onceHeld(() => this.noteMemberHeld(member, unloaded));
        await this.placeCarried(
          member.bundleVersion,
          member.shards,
          member.imports,
          `${member.name} is held`,
          async () => {
            const { issues, ...left } = await this.editedWorld().holdMemberFile(
              member.name,
              member,
              claim,
              "hold",
              notice.held,
            );
            unloaded = left;
            return issues;
          },
          this.leavingRefusedOut(),
        );
        notice.opened();
      }),
      true,
    );
  }

  private async reviewMemberFile(
    { name, bytes }: ModelFileInput,
    review: (review: MemberReview) => Promise<void>,
  ): Promise<boolean> {
    const prepared: { review: MemberReview | null } = { review: null };
    let applied = false;
    let applying: Promise<boolean> = Promise.resolve(false);
    const opened = this.worldOpenings;
    const read = await this.fileAction(
      "adding to this world",
      this.whileReading(name, async () => {
        if (this.state.readOnly) throw new Error(this.readOnlyRefusal());
        const member = await this.memberFile(name, bytes);
        const refusedFiles = new Map<string, string>();
        await this.ensureImports(
          { shards: member.shards, consists: [] },
          this.carriedFiles(member.imports),
          null,
          (sha256, refusal) => {
            if (refusal !== null) refusedFiles.set(sha256, refusal);
          },
        );
        const preview = await this.editedWorld().previewMemberFile({
          shards: member.shards,
          groups: member.innerGroups,
          builders: member.builders,
          files: new Map(member.imports.map((file) => [file.sha256, file.name])),
          refusedFiles,
        });
        const trains = this.memberTrains(member);
        const leftBehind = leftBehindText(member, trains, NOTHING_UNLOADED, "will be added");
        const available = new Set(
          preview.contributions.filter((item) => item.unavailable === null).map((item) => item.id),
        );
        const initialCheck = await preview.check([...available]);
        prepared.review = {
          name: member.name,
          destination: this.current?.name ?? "",
          contributions: preview.contributions,
          leftBehind,
          initialCheck,
          check: preview.check,
          apply: async (choice) => {
            const claim = this.editedWorld().claimHand();
            const selected = new Set(choice.selected.filter((id) => available.has(id)));
            if (selected.size === 0) return "Choose at least one model or track piece.";
            const shards = selectedMemberShards(member.shards, selected, member.innerGroups);
            const used = referencedImports(shards, member.trains);
            const everything = memberEntries(member.shards).every((entry) =>
              selected.has(entry.id),
            );
            const imports = everything
              ? member.imports
              : member.imports.filter((file) => used.has(file.sha256));
            applying = this.fileAction(
              "adding to this world",
              async () => {
                if (opened !== this.worldOpenings) {
                  throw new Error(
                    "another world is now open. Close this preview and add the file again",
                  );
                }
                let unloaded = NOTHING_UNLOADED;
                const saved = choice.placement === "saved";
                const notice = onceHeld(() =>
                  this.noteMemberHeld(member, unloaded, saved ? "was added" : "is held"),
                );
                if (saved) notice.held();
                await this.placeCarried(
                  member.bundleVersion,
                  shards,
                  imports,
                  choice.placement === "saved"
                    ? `${member.name} was added`
                    : `${member.name} is held`,
                  async () => {
                    const { issues, ...left } = await this.editedWorld().holdMemberFile(
                      member.name,
                      { ...member, shards },
                      claim,
                      choice.placement,
                      notice.held,
                    );
                    unloaded = left;
                    return issues;
                  },
                  this.leavingRefusedOut(),
                );
                notice.opened();
              },
              true,
            );
            if (await applying) {
              applied = true;
              return null;
            }
            return this.state.fileError ?? "The selected contributions couldn't be added.";
          },
        };
      }),
      true,
    );
    if (!read || prepared.review === null) return false;
    try {
      await review(prepared.review);
    } finally {
      await applying.catch(() => false);
    }
    return applied;
  }

  private leavingRefusedOut(): typeof LEAVES_REFUSED_OUT {
    const kept = new Set(this.keptModels);
    return (sha256, refusal) => {
      if (refusal !== null && !kept.has(sha256)) this.keptModels.delete(sha256);
    };
  }

  private memberTrains(member: MemberFile): ReadonlyArray<MemberTrain> {
    const labels = this.editedWorld().trainLabels(member.trains, member.imports);
    return member.trains.map((train, index) => ({
      label: labels[index] ?? train.ref,
      loaded: [...referencedImports([], [train])].every((file) => this.importedFiles.has(file)),
    }));
  }

  private noteMemberHeld(member: MemberFile, unloaded: LeftUnloaded, state = "is held"): void {
    const note = leftBehindText(member, this.memberTrains(member), unloaded, state);
    this.update({ fileNote: note });
    if (note !== null) this.reportHeldWithout(member.name, note);
  }

  private reportHeldWithout(
    name: string,
    leftBehind: string,
    action: FileActionName = "adding to this world",
    kind: Subject["kind"] = SUBJECT.world,
  ): void {
    this.reportDone(
      FILE_ACTIONS[action],
      quotedName(name),
      [{ kind: "extension", code: CHANGE.held, subjects: [{ kind, id: name, name }] }],
      [{ code: REASON.explained, subjects: [], detail: leftBehind }],
    );
  }

  private async memberFile(fileName: string, bytes: Uint8Array): Promise<MemberFile> {
    const world = await this.repository.readArchive(bytes);
    if (world.ok) return memberWorld(world.value);
    const plan = await this.repository.readPlanArchive(bytes);
    if (plan.ok) {
      const { manifest, imports } = plan.value;
      return {
        name: planFileName(fileName, manifest.plan),
        bundleVersion: manifest.bundleVersion,
        shards: plan.value.shards.map(worldShardOfPlan),
        innerGroups: [],
        imports,
        leftOut: [],
        trains: [],
        builders: [],
        notes: 0,
        stationsLeft: [],
        layers: 0,
        plans: [{ name: manifest.plan.name, tables: manifest.plan.footprint.tables.length }],
        ...(manifest.missing ? { missing: manifest.missing } : {}),
      };
    }
    const claimsPlan = !plan.issues.some((issue) => issue.path === NOT_A_PLAN);
    throw issuesError(claimsPlan ? plan.issues : world.issues);
  }

  private adoptWorldSheets(sheets: ReadonlyArray<PlanSheetsV2>): void {
    for (const { plan, sets } of sheets) {
      const region = this.plans.regions[plan];
      if (region) this.sheetSets.restore(region.id, sets);
    }
  }

  private whileReading<T>(file: string, work: () => Promise<T>): () => Promise<T> {
    return async () => {
      this.update({ openingFile: { file, model: null } });
      try {
        return await work();
      } finally {
        this.update({ openingFile: null });
      }
    };
  }

  private async placeCarried(
    ...carried: Parameters<WorldSession["placeThenStore"]>
  ): Promise<void> {
    this.reportUnstored(await this.placeThenStore(...carried));
  }

  private reportUnstored(unstored: Reason | null): void {
    if (unstored !== null) reportRefused(this.outcomes, SAVE, unstored, "document");
  }

  private async placeThenStore(
    bundleVersion: string,
    shards: ReadonlyArray<WorldShardV2>,
    imports: ReadonlyArray<ImportedFile>,
    opened: string,
    place: () => Promise<ReadonlyArray<Issue>>,
    settledEach?: (sha256: string, refusal: string | null) => void,
  ): Promise<Reason | null> {
    if (this.state.readOnly) throw new Error(this.readOnlyRefusal());
    const carried = this.carriedFiles(imports);
    const issues = await this.savingMeanwhile(async () => {
      const models = imports.map(({ sha256 }) => sha256);
      const stored = { shards, consists: [], models };
      await this.ensureImports(stored, carried, this.keptModels, settledEach);
      this.update({ fileError: null });
      return place();
    });
    if (issues.length > 0) {
      const pinned =
        bundleVersion === this.bundleVersion
          ? ""
          : ` (saved with bundle ${bundleVersion}; this app has bundle ${this.bundleVersion})`;
      throw new Error(`${issueText(issues)}${pinned}`);
    }
    return this.storeOpenedImports(
      settledEach ? imports.filter((file) => this.importedFiles.has(file.sha256)) : imports,
      opened,
    );
  }

  private async storeOpenedImports(
    imports: ReadonlyArray<ImportedFile>,
    opened: string,
  ): Promise<Reason | null> {
    if (this.state.storageError !== null) return null;
    try {
      await this.storeModelFiles(imports.map((file) => this.libraryImport(file)));
      return null;
    } catch (error) {
      const unstored: Reason = {
        code: REASON.importsNotStored,
        subjects: [this.worldSubjectOf()],
        detail: errorText(error),
        remedies: [{ code: REMEDY.exportWorld, subjects: [] }],
      };
      const fileError = `${opened}, but ${reasonText(unstored)}`;
      this.update({ fileError });
      this.warnWhileOpen(fileError);
      for (const { sha256 } of imports) this.refusedStorage.add(sha256);
      return unstored;
    }
  }

  async saveKit(name: string, library: KitLibrary): Promise<ExportedWorld | null> {
    let saved: ExportedWorld | null = null;
    let source = this.edited;
    let world = source?.contentsLoaded();
    const checkWorld = (): void => {
      if (source !== null && (this.edited !== source || source.contentsLoaded() !== world)) {
        throw new Error("another world was opened, so the kit wasn't saved");
      }
    };
    const contents = source?.kitSelectionContents();
    void contents?.catch(() => undefined);
    await this.fileAction(
      "saving the kit",
      async () => {
        if (this.state.storageError !== null) throw new Error("storage is unavailable");
        const kitName = decode(WorldName, name.trim(), "kit name");
        if (!kitName.ok) throw new Error(issueText(kitName.issues));
        if (source === null) {
          source = this.editedWorld();
          world = source.contentsLoaded();
        }
        const read = await (contents ?? source.kitSelectionContents());
        if (!read.ok) throw new Error(issueText(read.issues));
        checkWorld();
        const { placements, track, placed, laysThirdParty, imported, trainsLeft } = read.value;
        const shards = worldShards(placements, track);
        const manifest = worldManifest(
          {
            ...this.freshHeader(kitName.value),
            ...(laysThirdParty ? { allowThirdParty: true } : {}),
          },
          shards.map(shardEntry),
        );
        const loadedCredits = await this.loadCredits();
        const credits = this.credits.exportText(
          creditsForExport(
            loadedCredits,
            placed,
            await this.importedModelCredits(imported, loadedCredits),
          ),
        );
        checkWorld();
        const imports = this.loadedImports(shards, []);
        const bytes = this.repository.packArchive({
          manifest,
          shards,
          notes: [],
          credits,
          imports,
        });
        const parts = await this.editedWorld().partsIn(shards);
        checkWorld();
        const listed = await this.storeKit(manifest, library, bytes, parts, checkWorld);
        const fileName = exportFileName(listed, [], WORLD_ARCHIVE_EXTENSION);
        saved = { fileName, bytes };
        this.update({ fileNote: trainsLeftNote(trainsLeft, KIT_LEAVES) });
        const shelf =
          library === "club" ? `${KIT_SHELVES.club} as ${fileName}` : KIT_SHELVES[library];
        this.reportDone(
          FILE_ACTIONS["saving the kit"],
          `${quotedName(listed)} to ${shelf}`,
          [
            { kind: "added", subject: { kind: SUBJECT.kit, id: listed, name: listed } },
            ...trainsSkipped(trainsLeft),
          ],
          [
            ...this.kitNumbered(manifest.name, listed, library),
            ...(trainsLeft.length === 0
              ? []
              : [
                  {
                    code: REASON.kitLeavesOut,
                    subjects: [],
                    detail: `it leaves out ${trainsNamed(trainsLeft)}`,
                  },
                ]),
          ],
        );
      },
      true,
    );
    return saved;
  }

  async placeKit(id: string): Promise<boolean> {
    if (this.fileOnItsWay()) return this.refusedWhileReading("placing the kit");
    const claim = this.editedWorld().claimHand();
    return this.fileAction(
      "placing the kit",
      async () => {
        const { kit, bytes } = await this.storedKit(id);
        const archive = await this.repository.readArchive(bytes);
        if (!archive.ok) throw issuesError(archive.issues);
        const { manifest, shards, imports, notes } = archive.value;
        if (
          (manifest.contributors?.length ?? 0) > 0 &&
          (notes.length > 0 ||
            (manifest.consists?.length ?? 0) > 0 ||
            archive.value.stations !== undefined)
        ) {
          throw new Error(
            `${kit.name} carries notes, trains or stations; choose Open to edit it as a world`,
          );
        }
        const placed = referencedImports(shards, []);
        const models = imports.filter((file) => placed.has(file.sha256));
        const without = alreadyLeftOut(manifest.leftOut ?? []);
        const onHeld = (): void => {
          if (without.length === 0) return;
          const leftBehind = `${kit.name} is held without ${joinedList(without)}.`;
          this.update({ fileNote: leftBehind });
          this.reportHeldWithout(kit.name, leftBehind, "placing the kit", SUBJECT.kit);
        };
        await this.placeCarried(manifest.bundleVersion, shards, models, "the kit is held", () =>
          this.editedWorld().holdKit(kit.name, carriedShards(manifest, shards), claim, onHeld),
        );
      },
      true,
    );
  }

  async addKitFiles(files: ReadonlyArray<ChosenFile>): Promise<boolean> {
    const kits = new Map<string, Subject>();
    const finished = await this.fileAction(
      "adding the kit",
      async () => {
        if (this.state.storageError !== null) throw new Error("storage is unavailable");
        const skipped: Change[] = [];
        const reasons: Reason[] = [];
        for (const file of files) {
          const scoped = files.length === 1 ? [] : [namedFile(file.name)];
          try {
            const shelve = this.whileReading(file.name, () => this.shelveKitFile(file));
            const { name, listed, without } = await shelve();
            kits.set(listed, { kind: SUBJECT.kit, id: listed, name: listed });
            if (without.length > 0) {
              const detail = `it comes without ${joinedList(without)}`;
              reasons.push({ code: REASON.explained, subjects: scoped, detail });
            }
            reasons.push(...this.kitNumbered(name, listed, "club", scoped));
          } catch (error) {
            if (files.length === 1) throw error;
            const why = failureReason(error, errorText(error));
            const reason = reasons.push({ ...why, subjects: [...scoped, ...why.subjects] }) - 1;
            skipped.push({ kind: "skipped", subject: namedFile(file.name), count: 1, reason });
          }
        }
        const added = [...kits.values()];
        const [only] = added;
        const single = added.length === 1 && only !== undefined;
        this.reportDone(
          single ? FILE_ACTIONS["adding the kit"] : ADD_KIT_FILES,
          `${single ? quotedName(only.id) : subjectsText(added)} to ${KIT_SHELVES.club}`,
          [...added.map((subject): Change => ({ kind: "added", subject })), ...skipped],
          reasons,
        );
      },
      true,
    );
    return finished && kits.size > 0;
  }

  private async shelveKitFile(file: ChosenFile): Promise<{
    readonly name: string;
    readonly listed: string;
    readonly without: ReadonlyArray<string>;
  }> {
    const bytes = await file.read();
    const archive = await this.repository.readArchive(bytes);
    if (!archive.ok) throw issuesError(archive.issues);
    const { manifest, notes, shards, imports } = archive.value;
    const consists = manifest.consists ?? [];
    if (manifest.placements + manifest.track === 0) {
      throw new Error("the file holds no parts or track");
    }
    const stations = archive.value.stations ?? null;
    const holdsStations =
      isNewerStations(stations) ||
      (stations?.stations.length ?? 0) > 0 ||
      (stations?.signals?.length ?? 0) > 0;
    const builderKit = (manifest.contributors?.length ?? 0) > 0;
    if (!builderKit && (consists.length > 0 || notes.length > 0 || holdsStations)) {
      const trains = this.editedWorld().trainLabels(consists, imports);
      throw new Error(
        `a kit holds parts and track only, and the file also holds ${extrasText(trains, notes.length > 0, holdsStations)}`,
      );
    }
    expectCarried(referencedImports(shards, []), imports);
    const carried = this.carriedFiles(imports);
    const parts = await this.savingMeanwhile(async () => {
      await this.ensureImports({ shards, consists: [] }, carried, null);
      return this.editedWorld().partsIn(shards);
    });
    return {
      name: manifest.name,
      listed: await this.storeKit(manifest, "club", bytes, parts),
      without: alreadyLeftOut(manifest.leftOut ?? []),
    };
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
    checkWorld?: () => void,
  ): Promise<string> {
    const { placements, track } = manifest;
    const sha256 = await contentSha256(bytes);
    const stored = await this.repository.kits();
    const shelved = stored.filter((kit) => kit.library === library);
    const shelfId = `${sha256}-${library}`;
    const held = shelved.find((kit) => kit.id === sha256 || kit.id === shelfId);
    const id = held?.id ?? (stored.some((kit) => kit.id === sha256) ? shelfId : sha256);
    const name = held?.name ?? unusedWorldName(manifest.name, shelved);
    const counted = parts === null ? {} : { parts };
    await this.withRoomToStore(() => {
      checkWorld?.();
      return this.repository.putKit({ id, name, library, placements, track, ...counted }, bytes);
    });
    this.update({ kits: await this.repository.kits(), fileError: null });
    return name;
  }

  private kitNumbered(
    name: string,
    listed: string,
    library: KitLibrary,
    files: ReadonlyArray<Subject> = [],
  ): Reason[] {
    const namesake = this.state.kits.some((kit) => kit.library === library && kit.name === name);
    if (listed === name || !namesake) return [];
    const why = `${KIT_SHELVES[library]} already has a different kit named ${quotedName(name)}`;
    const detail = files.length === 0 ? why : `listed as ${quotedName(listed)}, because ${why}`;
    return [{ code: REASON.kitNumbered, subjects: [...files], detail }];
  }

  private async storedKit(id: string): Promise<{ kit: KitIndexEntry; bytes: Uint8Array }> {
    const kit = this.state.kits.find((entry) => entry.id === id);
    const bytes = kit && (await this.repository.kitArchive(id));
    if (!kit || !bytes) throw new Error("that kit is no longer stored here");
    return { kit, bytes };
  }

  private loadCredits(): Promise<CreditsView> {
    this.creditsView ??= this.credits.loadReachable();
    const loading = this.creditsView;
    return this.savingMeanwhile(() => this.creditsReached(loading));
  }

  private async creditsReached(loading: Promise<CreditsView>): Promise<CreditsView> {
    const telling = setTimeout(
      () => this.update({ creditsAwaited: true }),
      CREDITS_AWAITED_NOTICE_MS,
    );
    try {
      const view = await loading;
      if (view.missing.length > 0) this.forgetCredits(loading);
      return view;
    } catch (error) {
      this.forgetCredits(loading);
      throw error;
    } finally {
      clearTimeout(telling);
      if (this.state.creditsAwaited) this.update({ creditsAwaited: false });
    }
  }

  private forgetCredits(loading: Promise<CreditsView>): void {
    if (this.creditsView === loading) this.creditsView = null;
  }

  private async importArchive(
    read: () => Promise<Decoded<WorldFiles>>,
    file: string,
    replacesUntouchedFirstWorld: boolean,
    action: FileActionName = "import",
  ): Promise<FileActionOutcome> {
    this.retryOpening = null;
    const opened = async (): Promise<void> => {
      const starter = action === STARTER_ACTION ? { starter: true as const } : {};
      this.update({ openingFile: { file, model: null, ...starter }, worldRetry: null });
      try {
        await this.importArchiveNow(read, replacesUntouchedFirstWorld, action);
      } catch (error) {
        if (libraryFailureOf(error) !== null) {
          this.retryOpening = () =>
            this.importArchive(read, file, replacesUntouchedFirstWorld, action);
        }
        throw error;
      } finally {
        this.update({ openingFile: null });
      }
    };
    const outcome =
      action === "import"
        ? await this.fileOutcome(
            action,
            opened,
            false,
            true,
            worldImportFailure(file),
            action,
            worldImportAction(file),
            worldImportReason,
          )
        : await this.fileOutcome(action, opened);
    if (outcome === "failed" && this.retryOpening !== null) {
      this.update({ worldRetry: { file, outcome: this.outcomes.latest()?.serial ?? null } });
    }
    return outcome;
  }

  private async importArchiveNow(
    read: () => Promise<Decoded<WorldFiles>>,
    replacesUntouchedFirstWorld: boolean,
    action: FileActionName,
  ): Promise<void> {
    const started = performance.now();
    const kept = await this.keepOpenWorld();
    const archive = await this.savingMeanwhile(read);
    if (!archive.ok) throw issuesError(archive.issues);
    const { manifest, shards, notes, imports } = archive.value;
    const decoded = storedContents(manifest, shards, notes, archive.value.stations ?? null);
    if (!decoded.ok) throw issuesError(decoded.issues);
    const stored = decoded.value;
    const carried = this.carriedFiles(imports);
    const carriedOrStored = async (sha256: string): Promise<StoredImport | undefined> =>
      (await carried(sha256)) ?? (await this.storedFile(sha256));
    const underlay = await underlayOf(manifest, carried);
    const refused = new Map<string, string>();
    const keptHere = new Set<string>();
    await this.savingMeanwhile(() =>
      this.ensureImports(
        stored,
        carriedOrStored,
        this.state.storageError !== null ? keptHere : null,
        (sha256, refusal) => {
          if (refusal !== null) refused.set(sha256, refusal);
        },
      ),
    );
    if (this.state.storageError === null) {
      const models = imports.filter(
        (file) => file.sha256 !== underlay?.file.sha256 || this.importedFiles.has(file.sha256),
      );
      await this.storeModelFiles([
        ...models.map((file) => this.unlistedFiles.get(file.sha256) ?? this.libraryImport(file)),
        ...(underlay && !this.importedFiles.has(underlay.file.sha256)
          ? [await this.storedUnderlayFile(underlay.file)]
          : []),
      ]);
    }
    const issues = this.editedWorld().validate(stored);
    if (issues.length > 0) throw new Error(issueText(issues));
    if (this.heldEditsUnsaved()) throw this.lateEditsRefused(manifest.name);
    if (this.state.storageError !== null) {
      await this.loadShards(null, archive.value, stored, started, "opened", null, underlay);
      this.keptModels = keptHere;
      this.adoptWorldSheets(stored.sheets);
      this.reportSkippedModels(manifest.name, [...refused.values()]);
      void this.warnOfUnreadConnectors(this.keptModels);
      this.warnOfLostGroups(archive.value);
      this.reportOpened(FILE_ACTIONS[action], quotedName(manifest.name), []);
      return;
    }
    const replaced = replacesUntouchedFirstWorld ? await this.untouchedFirstWorld() : null;
    const listed = await this.repository.list();
    const { sheets: _keptBesideTheWorld, ...header } = worldHeader(manifest);
    const summary = await this.withRoomToStore(() =>
      this.repository.create(
        { ...header, name: unusedWorldName(header.name, listed) },
        shards,
        notes,
        archive.value.stations ?? null,
      ),
    );
    this.lateEditsStoredIn = null;
    await this.openStored(summary.id);
    this.adoptWorldSheets(stored.sheets);
    let firstWorldNote: string | null = null;
    if (replaced !== null && this.lateEditsStoredIn !== replaced) {
      const others = listed.filter((world) => world.id !== replaced);
      firstWorldNote = await this.replaceFirstWorld(replaced, unusedWorldName(header.name, others));
    }
    this.warnOfLostGroups(archive.value);
    await this.refreshWorlds();
    this.noteKept(kept);
    this.reportOpened(FILE_ACTIONS[action], quotedName(this.current?.name ?? summary.name), [
      ...this.keptReasons(kept),
      ...(firstWorldNote === null
        ? []
        : [{ code: REASON.explained, subjects: [], detail: firstWorldNote }]),
    ]);
  }

  private warnOfLostGroups({ manifest, ungrouped = [] }: WorldFiles): void {
    if (ungrouped.length > 0) this.warnWhileOpen(lostGroupsText(manifest.name));
  }

  private async untouchedFirstWorld(): Promise<string | null> {
    const current = this.current;
    if (!current?.id || this.state.readOnly) return null;
    const stored = await this.repository.list();
    if (stored.length !== 1 || stored[0]?.id !== current.id) return null;
    if (await this.mayHaveVersions(current.id)) return null;
    await this.sheetSetsLoaded();
    const saved = this.persisted(current).manifest;
    return this.savesAsNew(saved, FIRST_WORLD_NAME) ? current.id : null;
  }

  async blank(name: string, mapModels: ReadonlySet<string>): Promise<boolean> {
    const current = this.current;
    if (current === null) return false;
    if (current.id !== null && (await this.mayHaveVersions(current.id))) return false;
    if (this.current === null || this.current.id !== current.id) return false;
    return this.holdsOnlyMapModels(this.persisted(this.current).manifest, name, mapModels);
  }

  private async storedBlank(
    id: string,
    name: string,
    mapModels: ReadonlySet<string>,
  ): Promise<boolean> {
    if (await this.mayHaveVersions(id)) return false;
    const stored = await this.repository.read(id);
    return stored.ok && this.holdsOnlyMapModels(stored.value.manifest, name, mapModels);
  }

  private holdsOnlyMapModels(
    { models = [], ...saved }: WorldManifestV2,
    name: string,
    mapModels: ReadonlySet<string>,
  ): boolean {
    return (
      models.every((model) => mapModels.has(`${IMPORT_REF_PREFIX}${model}`)) &&
      this.savesAsNew(saved, name)
    );
  }

  private savesAsNew(saved: WorldManifestV2, name: string): boolean {
    const fresh = worldManifest(this.newWorldHeader(name), []);
    return persistedApartFromCamera(saved) === persistedApartFromCamera(fresh);
  }

  private mayHaveVersions(id: string): Promise<boolean> {
    return this.repository.versions(id).then(
      (versions) => versions.length > 0,
      () => true,
    );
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
    if (this.touchConvertedTrains()) await this.saveNow();
    try {
      await this.repository.save(current.id, {
        header: { ...this.header(current), name },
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

  async addModelFile(
    input: ModelFileInput,
    notice: ModelImportNotice,
    filesCountedIn?: ImportProgressWatcher,
    refusal?: () => string | null,
  ): Promise<ModelFileOutcome> {
    let outcome: ModelFileOutcome | null = null;
    let retryable: ModelFileOutcome | null = null;
    const failureKey = modelImportFailureKey(input.name);
    await this.fileAction(
      "model import",
      async () => {
        const reason = refusal?.() ?? null;
        if (reason !== null) {
          outcome = { kind: "refused", reason };
          return;
        }
        try {
          outcome = await this.addModelBytes(input, notice, filesCountedIn);
        } catch (error) {
          const refused = {
            kind: "refused" as const,
            reason: modelImportFailure(error),
            ...importRetry(error),
            ...importCause(error),
          };
          if (notice === "announce") {
            outcome = refused;
            return;
          }
          if (refused.retry !== undefined) retryable = refused;
          throw error;
        }
      },
      true,
      false,
      (error) => modelImportFailureSentence(input.name, error),
      failureKey,
      fileImportAction(input.name),
      (error) => failureReason(error, modelImportFailure(error)),
    );
    return (
      outcome ??
      retryable ?? { kind: "refused", reason: this.state.fileError ?? "the import failed" }
    );
  }

  private async addModelBytes(
    input: ModelFileInput,
    notice: ModelImportNotice,
    filesCountedIn: ImportProgressWatcher | undefined,
  ): Promise<ModelFileOutcome> {
    const sha256 = await contentSha256(input.bytes);
    const known = this.importedFiles.get(sha256);
    const stored =
      known === undefined && this.state.storageError === null
        ? await this.repository.importedFile(sha256)
        : undefined;
    const standsFor =
      input.standsInFor === undefined ? undefined : this.releaseOffer(input.standsInFor);
    const candidate = stored ?? {
      sha256,
      name: input.name,
      bytes: input.bytes.slice(),
      ...(standsFor === undefined ? {} : { number: standsFor }),
    };
    const file = known ?? this.numberedImport(candidate, await this.storedNumbers([candidate]));
    const chosen = known === undefined ? file : { ...known, name: input.name };
    const placed = await this.savingMeanwhile(() =>
      this.editedWorld().addImportedModel(chosen, notice, true, filesCountedIn),
    );
    if (placed.kind === "added" && notice !== "offer") this.keepModel(sha256);
    if (placed.kind === "added" && !known) {
      this.importedFiles.set(sha256, file);
      if (stored === undefined) this.unstoredFiles.add(sha256);
      if (this.state.storageError === null && stored?.number === undefined) {
        if (notice === "offer") this.unstoredOffers.add(sha256);
        else this.storeImportedFile(file, input.name);
      }
    }
    return placed;
  }

  private releaseOffer(item: string): number | undefined {
    const sha256 = item.startsWith(IMPORT_REF_PREFIX) ? item.slice(IMPORT_REF_PREFIX.length) : null;
    if (sha256 === null || !this.unstoredOffers.delete(sha256)) return undefined;
    const replaced = this.importedFiles.get(sha256);
    this.importedFiles.delete(sha256);
    if (replaced) this.releasedOffers.set(sha256, replaced);
    return replaced?.number;
  }

  keepModelFile(item: string, inOpenWorld = true): void {
    if (!item.startsWith(IMPORT_REF_PREFIX)) return;
    const sha256 = item.slice(IMPORT_REF_PREFIX.length);
    const released = this.releasedOffers.get(sha256);
    if (released && !this.importedFiles.has(sha256)) {
      this.importedFiles.set(sha256, released);
      this.unstoredOffers.add(sha256);
    }
    this.releasedOffers.delete(sha256);
    const file = this.importedFiles.get(sha256);
    if (!file) return;
    if (this.unstoredOffers.delete(sha256)) this.storeImportedFile(file, file.name);
    if (inOpenWorld) this.keepModel(sha256);
  }

  forgetModelFiles(items: ReadonlyArray<string>): void {
    const forgotten = items.filter((item) =>
      this.keptModels.delete(item.slice(IMPORT_REF_PREFIX.length)),
    );
    if (forgotten.length > 0) this.documentEdited();
  }

  modelNumber(item: string): number | null {
    return this.importOf(item)?.number ?? null;
  }

  swapModelNumbers(one: string, other: string): ReadonlyMap<string, number> {
    const first = this.importOf(one);
    const second = this.importOf(other);
    if (!first || !second || first.name !== second.name) return new Map();
    const swapped = [
      { ...first, number: second.number },
      { ...second, number: first.number },
    ];
    for (const file of swapped) this.importedFiles.set(file.sha256, file);
    const stored = swapped.filter((file) => !this.unstoredOffers.has(file.sha256));
    if (this.state.storageError === null) {
      this.storeImportedFiles(stored, first.name, swappedNamesStoreFailure);
    }
    return new Map(swapped.map((file) => [`${IMPORT_REF_PREFIX}${file.sha256}`, file.number]));
  }

  private importOf(item: string): LibraryImport | undefined {
    return item.startsWith(IMPORT_REF_PREFIX)
      ? this.importedFiles.get(item.slice(IMPORT_REF_PREFIX.length))
      : undefined;
  }

  private keepModel(sha256: string): void {
    if (this.keptModels.has(sha256)) return;
    this.keptModels.add(sha256);
    this.documentEdited();
  }

  private storeImportedFile(file: LibraryImport, name: string): void {
    this.storeImportedFiles([file], name);
  }

  private storeImportedFiles(
    files: ReadonlyArray<LibraryImport>,
    name: string,
    failureText: (name: string, error: unknown) => string = importedFileStoreFailure,
  ): void {
    void this.backgroundFileAction(
      "model import",
      async () => {
        try {
          await this.storeModelFiles(files);
        } catch (error) {
          this.warnWhileOpen(failureText(name, error));
          for (const file of files) this.refusedStorage.add(file.sha256);
          throw error;
        }
      },
      true,
      false,
      (error) => failureText(name, error),
      modelImportFailureKey(name),
      SAVE,
    );
  }

  async addFrameVariant(
    item: string,
    offsetSixteenths: ArrayLike<number>,
    copyOf: string | null,
  ): Promise<ModelFileOutcome> {
    const source = item.startsWith(IMPORT_REF_PREFIX)
      ? this.importedFiles.get(item.slice(IMPORT_REF_PREFIX.length))
      : undefined;
    if (!source) return { kind: "refused", reason: `${item} is not an imported file` };
    let frame: FrameSource;
    try {
      frame = await this.editedWorld().frameSource(source, copyOf);
    } catch (error) {
      return { kind: "refused", reason: errorText(error) };
    }
    const notice = this.unstoredOffers.has(source.sha256) ? "offer" : "quiet";
    return this.addModelFile(frameVariantFile(source, frame, offsetSixteenths), notice);
  }

  async addTippedVariant(item: string, orientation: number): Promise<ModelFileOutcome> {
    const source = item.startsWith(IMPORT_REF_PREFIX)
      ? this.importedFiles.get(item.slice(IMPORT_REF_PREFIX.length))
      : undefined;
    if (!source) return { kind: "refused", reason: `${item} is not an imported file` };
    let frame: FrameSource;
    try {
      frame = await this.editedWorld().frameSource(source, null);
    } catch (error) {
      return { kind: "refused", reason: errorText(error) };
    }
    return this.addModelFile(tippedVariantFile(source, frame, orientation), "offer");
  }

  async addTurnedFrameVariant(
    item: string,
    turned: FrameTurn,
    copyOf: string | null,
  ): Promise<ModelFileOutcome> {
    const source = item.startsWith(IMPORT_REF_PREFIX)
      ? this.importedFiles.get(item.slice(IMPORT_REF_PREFIX.length))
      : undefined;
    if (!source) return { kind: "refused", reason: `${item} is not an imported file` };
    let frame: FrameSource;
    try {
      frame = await this.editedWorld().frameSource(source, copyOf);
    } catch (error) {
      return { kind: "refused", reason: errorText(error) };
    }
    const notice = this.unstoredOffers.has(source.sha256) ? "offer" : "quiet";
    return this.addModelFile(turnedFrameVariantFile(source, frame, turned), notice);
  }

  async prepareModelFile(input: ModelFileInput): Promise<void> {
    const sha256 = await contentSha256(input.bytes);
    if (this.importedFiles.has(sha256) || this.edited === null) return;
    this.edited.prepareImportedModel({ sha256, name: input.name, bytes: input.bytes.slice() });
  }
}
