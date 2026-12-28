import { decode, decodedOrThrow, type Decoded, type Issue } from "@brr/schema/decode";
import { planArchiveFiles, readPlanFiles, type PlanArchive } from "@brr/schema/plan";
import {
  IMPORT_DIRECTORY,
  STATIONS_FILE,
  KitIndexEntry,
  MANIFEST_FILE,
  NoteShardV2,
  WORLD_FILE_REASON,
  WorldDocumentIndex,
  WorldHeader,
  WorldIndexEntry,
  WorldVersionEntry,
  WorldShardV2,
  canonicalJson,
  compareSuperChunks,
  decodeWorldManifest,
  decodeWorldShard,
  importPath,
  manifestToV3,
  noteShardEntry,
  noteShardReferenceIssues,
  parseImportPath,
  parseJsonText,
  isNewerStations,
  readStationsFile,
  stationsText,
  type StoredStations,
  readWorldArchive,
  readWorldFiles,
  referencedImports,
  rollingStockCount,
  shardEntry,
  shardName,
  shardReferenceIssues,
  withoutLostGroups,
  shardToV3,
  worldArchiveFiles,
  worldManifest,
  type ConsistRecordV1,
  type ImportedFile,
  type NoteShardEntryV2,
  type PlacedRefs,
  type ShardEntryV1,
  type SuperChunk,
  type WorldArchive,
  type WorldFiles,
  type WorldManifestV2,
} from "@brr/schema/world";
import { inject, injectable } from "inversify";
import {
  deleteDatabase,
  openDatabase,
  openExistingDatabase,
  requestResult,
  transactionDone,
  type StoreSpec,
} from "./indexed-db.ts";
import type { PersistentStorage } from "./persistent-storage.ts";
import { INDEXED_DB, PERSISTENCE_REQUESTS } from "./tokens.ts";
import { readZip, writeStoredZip } from "./zip.ts";

export const WORLD_INDEX_DATABASE = "brr-worlds";
export const WORLD_DATABASE_PREFIX = "brr-world-";
export const IMPORT_DATABASE = "brr-imports";
const IMPORT_DATABASE_VERSION = 2;
export const KIT_DATABASE = "brr-kits";
export const DELETED_WORLDS_DATABASE = "brr-deleted-worlds";
const DELETED_WORLDS_STORE = "deleted";
export const IMPORT_STORE = "files";
const IMPORT_NAME_INDEX = "name";
const IMPORT_TRANSACTION_BYTES = 1_048_576;
const KIT_STORE = "kits";
const KIT_ARCHIVE_STORE = "archives";
const WORLD_INDEX_STORE = "worlds";
const MANIFEST_STORE = "manifest";
const SHARD_STORE = "shards";
const MANIFEST_KEY = "manifest";
const REMOVING_KEY = "removing";
const SHEET_SET_STORE = "sheet-sets";
const SHEET_SET_KEY = "plans";
const PICTURE_KEY = "picture";
const UNDO_HISTORY_KEY = "undo-history";
const UNDO_HISTORY_STALE_KEY = "undo-history-stale";
export const WORLD_DATABASE_VERSION = 2;
const WORLD_STORES: ReadonlyArray<StoreSpec> = [
  { name: MANIFEST_STORE },
  { name: SHARD_STORE },
  { name: SHEET_SET_STORE },
];
const NOTE_SHARD_KEY_PREFIX = "notes/";
const VERSIONS_KEY = "versions";
const VERSION_KEY = /^versions\/(?<version>[1-9][0-9]*)$/u;
const VERSIONS_STORE = "versions";
export const VERSIONS_DATABASE_PREFIX = "brr-versions-";
const VERSIONS_STORES: ReadonlyArray<StoreSpec> = [{ name: VERSIONS_STORE }];

export interface ShardFile {
  readonly name: string;
  readonly placements: number;
  readonly track: number;
  readonly bytes: number;
}

export interface StoredWorld {
  readonly id: string;
  readonly manifest: WorldManifestV2;
  readonly shards: ReadonlyArray<WorldShardV2>;
  readonly notes: ReadonlyArray<NoteShardV2>;
  readonly stations?: StoredStations;
  readonly ungrouped?: ReadonlyArray<SuperChunk>;
}

export interface PartlyReadWorld {
  readonly world: StoredWorld;
  readonly areas: number;
  readonly unreadAreas: number;
  readonly notesUnread: boolean;
  readonly stationsUnread: boolean;
}

export interface LibraryImport extends ImportedFile {
  readonly number: number;
}

export interface StoredImport extends ImportedFile {
  readonly number?: number;
}

export type ImportName = Pick<ImportedFile, "sha256" | "name">;

export type StoredName = Pick<StoredImport, "name" | "number">;

export interface StoredNames {
  readonly stored: ReadonlyMap<string, StoredName>;
  readonly taken: ReadonlyMap<string, ReadonlyArray<number>>;
}

export interface WorldChange {
  readonly header: WorldHeader;
  readonly put: ReadonlyArray<WorldShardV2>;
  readonly drop: ReadonlyArray<SuperChunk>;
  readonly putNotes: ReadonlyArray<NoteShardV2>;
  readonly dropNotes: ReadonlyArray<SuperChunk>;
  readonly stations?: StoredStations | null;
  readonly undoHistoryOwner?: string;
}

export class WorldNotStored extends Error {
  constructor(readonly worldId: string) {
    super(`the stored copy of world ${worldId} is gone`);
  }
}

export class WorldSavedElsewhere extends Error {
  constructor(readonly worldId: string) {
    super(`another tab saved world ${worldId} since this tab read it`);
  }
}

interface SavedCopy {
  readonly manifest: string;
  readonly sheets: string;
  readonly sheetRecord: unknown;
  readonly stations: unknown;
  readonly content: ReadonlyMap<string, unknown>;
}

function contentOf(shards: ReadonlyMap<string, unknown>): ReadonlyMap<string, unknown> {
  const content = new Map(shards);
  content.delete(STATIONS_FILE);
  return content;
}

async function contentIn(transaction: IDBTransaction): Promise<ReadonlyMap<string, unknown>> {
  const store = transaction.objectStore(SHARD_STORE);
  const [keys, values] = await Promise.all([
    requestResult(store.getAllKeys()),
    requestResult(store.getAll()),
  ]);
  const content = new Map<string, unknown>();
  keys.forEach((key, i) => {
    if (key !== STATIONS_FILE) content.set(String(key), values[i]);
  });
  return content;
}

function savedCopy(
  manifest: unknown,
  sheetRecord: unknown,
  content: ReadonlyMap<string, unknown>,
  stations?: unknown,
): SavedCopy | null {
  if (typeof manifest !== "string") return null;
  return {
    manifest,
    sheets: sheetRecord === undefined ? "" : JSON.stringify(sheetRecord),
    sheetRecord,
    stations,
    content,
  };
}

function withoutView(manifest: string): string | null {
  const parsed = parseJsonText(manifest, "manifest");
  if (!parsed.ok) return null;
  const value = parsed.value;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return JSON.stringify(
    Object.fromEntries(Object.entries(value).filter(([key]) => key !== "view")),
  );
}

function movedSince(base: SavedCopy | undefined, stored: SavedCopy | null): boolean {
  if (base === undefined || stored === null) return false;
  if (base.sheets !== stored.sheets || base.content.size !== stored.content.size) return true;
  for (const [key, value] of base.content) {
    if (!stored.content.has(key) || stored.content.get(key) !== value) return true;
  }
  if (base.manifest === stored.manifest) return false;
  const before = withoutView(base.manifest);
  return before === null || before !== withoutView(stored.manifest);
}

function sheetRecordIn(transaction: IDBTransaction): Promise<unknown> {
  if (!transaction.objectStoreNames.contains(SHEET_SET_STORE)) return Promise.resolve(undefined);
  return requestResult(transaction.objectStore(SHEET_SET_STORE).get(SHEET_SET_KEY));
}

function withSheetStore(db: IDBDatabase, stores: ReadonlyArray<string>): string[] {
  return db.objectStoreNames.contains(SHEET_SET_STORE) ? [...stores, SHEET_SET_STORE] : [...stores];
}

export interface StoredWorldCheck {
  readonly listed: boolean;
  readonly manifest: boolean;
  readonly missingImports: ReadonlyArray<string>;
  readonly savedElsewhere?: boolean;
}

export interface IWorldRepository {
  list(): Promise<ReadonlyArray<WorldIndexEntry>>;
  peek(id: string): Promise<Decoded<StoredWorld>>;
  checkStored(id: string, imports: Iterable<string>): Promise<StoredWorldCheck>;
  relist(id: string): Promise<WorldIndexEntry | null>;
  relistStored(): Promise<void>;
  watchStored(id: string, lost: () => void): () => void;
  create(
    header: WorldHeader,
    shards: ReadonlyArray<WorldShardV2>,
    notes: ReadonlyArray<NoteShardV2>,
    stations?: StoredStations | null,
  ): Promise<WorldIndexEntry>;
  read(id: string): Promise<Decoded<StoredWorld>>;
  readReadablePart(id: string): Promise<PartlyReadWorld | null>;
  forgetRead(id: string): Promise<void>;
  save(id: string, change: WorldChange): Promise<WorldIndexEntry>;
  restore(
    id: string,
    header: WorldHeader,
    shards: ReadonlyArray<WorldShardV2>,
    notes: ReadonlyArray<NoteShardV2>,
    stations?: StoredStations | null,
  ): Promise<WorldIndexEntry>;
  saveVersion(id: string, name: string): Promise<WorldVersionEntry>;
  versions(id: string): Promise<ReadonlyArray<WorldVersionEntry>>;
  readVersion(id: string, version: number): Promise<Decoded<StoredWorld>>;
  removeVersion(id: string, version: number): Promise<void>;
  remove(id: string): Promise<void>;
  tombstone(id: string): Promise<void>;
  tombstoned(id: string): Promise<boolean>;
  untombstone(id: string): Promise<void>;
  shardFiles(id: string): Promise<ReadonlyArray<ShardFile>>;
  packArchive(archive: WorldArchive): Uint8Array;
  readArchive(bytes: Uint8Array): Promise<Decoded<WorldArchive>>;
  readWorldFiles(files: ReadonlyMap<string, Uint8Array>): Promise<Decoded<WorldFiles>>;
  packPlanArchive(archive: PlanArchive): Uint8Array;
  readPlanArchive(bytes: Uint8Array): Promise<Decoded<PlanArchive>>;
  sheetSets(id: string): Promise<unknown>;
  putSheetSets(id: string, sets: unknown): Promise<void>;
  picture(id: string): Promise<unknown>;
  putPicture(id: string, picture: unknown): Promise<void>;
  undoHistory(id: string, owner?: string): Promise<unknown>;
  putUndoHistory(id: string, history: unknown): Promise<void>;
  putImportedFiles(files: ReadonlyArray<StoredImport>): Promise<void>;
  importedFile(sha256: string): Promise<StoredImport | undefined>;
  importNames(files: ReadonlyArray<ImportName>): Promise<StoredNames>;
  kits(): Promise<ReadonlyArray<KitIndexEntry>>;
  kitArchive(id: string): Promise<Uint8Array | undefined>;
  putKit(kit: KitIndexEntry, archive: Uint8Array): Promise<void>;
  removeKit(id: string): Promise<void>;
}

const HEX_RADIX = 16;
const HEX_BYTE_DIGITS = 2;

function openImportDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return openDatabase(
    factory,
    IMPORT_DATABASE,
    [{ name: IMPORT_STORE, keyPath: "sha256", indexes: [IMPORT_NAME_INDEX] }],
    IMPORT_DATABASE_VERSION,
  );
}

export async function withImportDatabase<T>(
  factory: IDBFactory,
  use: (db: IDBDatabase) => Promise<T>,
): Promise<T> {
  const db = await openImportDatabase(factory);
  try {
    return await use(db);
  } finally {
    db.close();
  }
}

export async function contentSha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice()));
  return Array.from(digest, (byte) => byte.toString(HEX_RADIX).padStart(HEX_BYTE_DIGITS, "0")).join(
    "",
  );
}

function isImportedFile(value: unknown): value is ImportedFile {
  return (
    typeof value === "object" &&
    value !== null &&
    "sha256" in value &&
    typeof value.sha256 === "string" &&
    "name" in value &&
    typeof value.name === "string" &&
    "bytes" in value &&
    value.bytes instanceof Uint8Array
  );
}

function storedNumber(value: object): number | null {
  if (!("number" in value)) return null;
  const { number } = value;
  return typeof number === "number" && Number.isSafeInteger(number) && number > 0 ? number : null;
}

function transactionBatches(
  files: ReadonlyArray<StoredImport>,
): ReadonlyArray<ReadonlyArray<StoredImport>> {
  const batches: StoredImport[][] = [];
  let batch: StoredImport[] = [];
  let bytes = 0;
  for (const file of files) {
    if (batch.length > 0 && bytes + file.bytes.byteLength > IMPORT_TRANSACTION_BYTES) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(file);
    bytes += file.bytes.byteLength;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

export function storedImport(value: unknown): StoredImport | null {
  if (!isImportedFile(value)) return null;
  const { sha256, name, bytes } = value;
  const number = storedNumber(value);
  return number === null ? { sha256, name, bytes } : { sha256, name, bytes, number };
}

function storedName({ name, number }: StoredImport): StoredName {
  return number === undefined ? { name } : { name, number };
}

function storedNumbers(values: ReadonlyArray<unknown>): ReadonlyArray<number> {
  return values.flatMap((value) => {
    const number = storedImport(value)?.number;
    return number === undefined ? [] : [number];
  });
}

export function worldDatabaseName(id: string): string {
  return `${WORLD_DATABASE_PREFIX}${id}`;
}

export function versionsDatabaseName(id: string): string {
  return `${VERSIONS_DATABASE_PREFIX}${id}`;
}

function noteShardKey(superChunk: SuperChunk): string {
  return `${NOTE_SHARD_KEY_PREFIX}${shardName(superChunk)}`;
}

const utf8 = new TextEncoder();

interface StoredEntries {
  readonly shards: ReadonlyArray<ShardEntryV1>;
  readonly noteShards: ReadonlyArray<NoteShardEntryV2>;
}

type StoredCopy = "stored" | "fresh";

function keepsNewerStations(text: unknown): boolean {
  if (typeof text !== "string") return false;
  const json = parseJsonText(text, STATIONS_FILE);
  if (!json.ok) return false;
  const read = readStationsFile(json.value, STATIONS_FILE, text);
  return read.ok && isNewerStations(read.value);
}

function wholeWorld(
  header: WorldHeader,
  shards: ReadonlyArray<WorldShardV2>,
  notes: ReadonlyArray<NoteShardV2>,
  stations: StoredStations | null,
): WorldChange {
  return { header, put: shards, drop: [], putNotes: notes, dropNotes: [], stations };
}

function storedEntries(text: unknown): StoredEntries {
  if (typeof text !== "string") return { shards: [], noteShards: [] };
  const json = parseJsonText(text, "manifest");
  const manifest = json.ok ? decodeWorldManifest(json.value, "manifest") : json;
  return decodedOrThrow(manifest, "the stored manifest is invalid");
}

function entriesBySuperChunk<Entry extends { readonly superChunk: SuperChunk }>(
  entries: ReadonlyArray<Entry>,
): Map<string, Entry> {
  return new Map(entries.map((entry) => [shardName(entry.superChunk), entry]));
}

const NOT_SAVED = "the world wasn't saved";
const VERSION_NOT_SAVED = "the version wasn't saved";
export const MOST_VERSIONS = 20;

function changedManifest(change: WorldChange, storedManifest: unknown): WorldManifestV2 {
  const stored = storedEntries(storedManifest);
  const entries = entriesBySuperChunk(stored.shards);
  const noteEntries = entriesBySuperChunk(stored.noteShards);
  for (const superChunk of change.drop) entries.delete(shardName(superChunk));
  for (const shard of change.put) entries.set(shardName(shard.superChunk), shardEntry(shard));
  for (const superChunk of change.dropNotes) noteEntries.delete(shardName(superChunk));
  for (const shard of change.putNotes) {
    noteEntries.set(shardName(shard.superChunk), noteShardEntry(shard));
  }
  const next = worldManifest(change.header, [...entries.values()], [...noteEntries.values()]);
  return decodedOrThrow(decodeWorldManifest(next, "manifest"), NOT_SAVED);
}

function manifestTextOf(manifest: WorldManifestV2): string {
  return canonicalJson(manifestToV3(manifest));
}

function manifestMarker(manifest: unknown): string {
  return typeof manifest === "string" ? (/[ \t]+$/u.exec(manifest)?.[0] ?? "") : "";
}

function storedManifestText(
  manifest: WorldManifestV2,
  previous: unknown,
  changed: boolean,
): string {
  const before = manifestMarker(previous);
  let marker = before;
  if (changed) {
    do {
      marker = Array.from(crypto.getRandomValues(new Uint32Array(2)), (value) =>
        value.toString(2).padStart(32, "0"),
      )
        .join("")
        .replaceAll("0", " ")
        .replaceAll("1", "\t");
    } while (marker === before);
  }
  return manifestTextOf(manifest) + marker;
}

function storedStationsText(stations: StoredStations | null): string | undefined {
  return stations === null ? undefined : stationsText(stations);
}

function shardTexts(change: WorldChange): ReadonlyMap<string, string> {
  return new Map([
    ...change.put.map(
      (shard) => [shardName(shard.superChunk), canonicalJson(shardToV3(shard))] as const,
    ),
    ...change.putNotes.map(
      (shard) => [noteShardKey(shard.superChunk), canonicalJson(shard)] as const,
    ),
  ]);
}

function decodeNoteShard(value: unknown, path: string): Decoded<NoteShardV2> {
  return decode(NoteShardV2, value, path);
}

function storedText<T>(
  texts: ReadonlyMap<string, unknown>,
  key: string,
  path: string,
  decodeStored: (value: unknown, path: string) => Decoded<T>,
): Decoded<T> {
  const text = texts.get(key);
  if (typeof text !== "string") {
    const message = texts.has(key) ? "can't be read" : "is in the manifest but not stored";
    return { ok: false, issues: [{ path, message }] };
  }
  const json = parseJsonText(text, path);
  return json.ok ? decodeStored(json.value, path) : json;
}

function nextSavedAt(listed: ReadonlyArray<WorldIndexEntry>, now: number): number {
  return listed.reduce((latest, entry) => Math.max(latest, entry.savedAt + 1), now);
}

function indexEntries(values: ReadonlyArray<unknown>): WorldIndexEntry[] {
  return values.flatMap((value) => {
    const entry = decode(WorldIndexEntry, value);
    return entry.ok ? [entry.value] : [];
  });
}

interface ArchiveTexts {
  readonly manifest: {
    readonly shards: ReadonlyArray<ShardEntryV1>;
    readonly consists?: ReadonlyArray<ConsistRecordV1>;
    readonly models?: ReadonlyArray<string>;
    readonly underlay?: { readonly image: string };
  };
  readonly shards: ReadonlyArray<PlacedRefs>;
}

function changesContent(change: WorldChange): boolean {
  return (
    change.put.length > 0 ||
    change.drop.length > 0 ||
    change.putNotes.length > 0 ||
    change.dropNotes.length > 0
  );
}

function changesStations(change: WorldChange, base: SavedCopy | undefined): boolean {
  if (change.stations === undefined) return false;
  const text = change.stations === null ? undefined : stationsText(change.stations);
  return text !== base?.stations;
}

function checkedForSave<T>(decoded: Decoded<T>, references: (value: T) => Issue[]): T {
  const value = decodedOrThrow(decoded, NOT_SAVED);
  const issues = references(value);
  if (issues.length > 0) decodedOrThrow({ ok: false, issues }, NOT_SAVED);
  return value;
}

function savedArchive(
  zip: Decoded<ReadonlyMap<string, Uint8Array>>,
): Decoded<ReadonlyMap<string, Uint8Array>> {
  if (!zip.ok || zip.value.has(MANIFEST_FILE)) return zip;
  return {
    ok: false,
    issues: [
      {
        path: "archive",
        message: `is a ZIP file with no ${MANIFEST_FILE}`,
        code: WORLD_FILE_REASON.notSaved,
      },
    ],
  };
}

interface StoredTexts {
  readonly manifest: unknown;
  readonly shards: ReadonlyMap<string, unknown>;
}

function versionKey(version: number): string {
  return `${VERSIONS_KEY}/${version}`;
}

function listedVersions(text: unknown): ReadonlyArray<unknown> {
  if (typeof text !== "string") return [];
  const json = parseJsonText(text, VERSIONS_KEY);
  return json.ok && Array.isArray(json.value) ? json.value : [];
}

function versionEntry(listed: unknown): WorldVersionEntry | null {
  const entry = decode(WorldVersionEntry, listed);
  return entry.ok ? entry.value : null;
}

function versionEntries(text: unknown): WorldVersionEntry[] {
  return listedVersions(text).flatMap((listed) => versionEntry(listed) ?? []);
}

function newestVersion(
  versions: ReadonlyArray<WorldVersionEntry>,
  keys: ReadonlyArray<IDBValidKey>,
): number {
  const copies = keys.flatMap((key) => {
    const copy = VERSION_KEY.exec(String(key))?.groups?.["version"];
    return copy === undefined ? [] : [Number(copy)];
  });
  return [...versions.map(({ version }) => version), ...copies].reduce(
    (newest, version) => Math.max(newest, version),
    0,
  );
}

function versionTexts(value: unknown): StoredTexts | null {
  if (typeof value !== "object" || value === null) return null;
  if (!("manifest" in value) || !("shards" in value)) return null;
  const { manifest, shards } = value;
  if (typeof shards !== "object" || shards === null) return null;
  return { manifest, shards: new Map(Object.entries(shards)) };
}

function storedWorld(id: string, texts: StoredTexts): Decoded<StoredWorld> {
  if (typeof texts.manifest !== "string") {
    return { ok: false, issues: [{ path: `world ${id}`, message: "has no manifest" }] };
  }
  const manifestJson = parseJsonText(texts.manifest, "manifest");
  const manifest = manifestJson.ok
    ? decodeWorldManifest(manifestJson.value, "manifest")
    : manifestJson;
  if (!manifest.ok) return manifest;
  const index = new WorldDocumentIndex(manifest.value);
  const issues: Issue[] = [];
  const shards: WorldShardV2[] = [];
  for (const entry of manifest.value.shards) {
    const path = `shard ${shardName(entry.superChunk)}`;
    const shard = storedText(texts.shards, shardName(entry.superChunk), path, decodeWorldShard);
    if (shard.ok) {
      shards.push(shard.value);
    } else {
      issues.push(...shard.issues);
    }
  }
  const mended = withoutLostGroups(index, shards);
  for (const shard of mended.shards) {
    const path = `shard ${shardName(shard.superChunk)}`;
    issues.push(...shardReferenceIssues(index, shard, path));
  }
  const notes: NoteShardV2[] = [];
  for (const entry of manifest.value.noteShards) {
    const path = `note shard ${shardName(entry.superChunk)}`;
    const shard = storedText(texts.shards, noteShardKey(entry.superChunk), path, decodeNoteShard);
    if (shard.ok) {
      notes.push(shard.value);
      issues.push(...noteShardReferenceIssues(index, shard.value, path));
    } else {
      issues.push(...shard.issues);
    }
  }
  let stations: StoredStations | null = null;
  if (texts.shards.has(STATIONS_FILE)) {
    const text = texts.shards.get(STATIONS_FILE);
    const read = storedText(texts.shards, STATIONS_FILE, STATIONS_FILE, (value, path) =>
      readStationsFile(value, path, typeof text === "string" ? text : undefined),
    );
    if (read.ok) stations = read.value;
    else issues.push(...read.issues);
  }
  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    value: { id, manifest: manifest.value, ...mended, notes, ...(stations ? { stations } : {}) },
  };
}

function readablePart(id: string, texts: StoredTexts): PartlyReadWorld | null {
  if (typeof texts.manifest !== "string") return null;
  const json = parseJsonText(texts.manifest, "manifest");
  const manifest = json.ok ? decodeWorldManifest(json.value, "manifest") : json;
  if (!manifest.ok) return null;
  const { shards: areas, noteShards } = manifest.value;
  const withoutStations = new Map(texts.shards);
  withoutStations.delete(STATIONS_FILE);
  const only = (
    shards: ReadonlyArray<ShardEntryV1>,
    notes: ReadonlyArray<NoteShardEntryV2>,
    stations: boolean,
  ): Decoded<StoredWorld> =>
    storedWorld(id, {
      manifest: canonicalJson(worldManifest(manifest.value, shards, notes)),
      shards: stations ? texts.shards : withoutStations,
    });
  const readAreas = areas.filter((area) => only([area], [], false).ok);
  const readNotes = noteShards.filter((entry) => only([], [entry], false).ok);
  const stationsRead = only([], [], true).ok;
  const unreadAreas = areas.length - readAreas.length;
  const notesUnread = readNotes.length < noteShards.length;
  if (unreadAreas === 0 && !notesUnread && stationsRead) return null;
  const world = only(readAreas, readNotes, stationsRead);
  if (!world.ok) return null;
  return {
    world: world.value,
    areas: areas.length,
    unreadAreas,
    notesUnread,
    stationsUnread: !stationsRead,
  };
}

async function allTexts(db: IDBDatabase): Promise<StoredTexts & { readonly sheetRecord: unknown }> {
  const transaction = db.transaction(withSheetStore(db, [MANIFEST_STORE, SHARD_STORE]));
  const store = transaction.objectStore(SHARD_STORE);
  const [manifest, sheetRecord, keys, values] = await Promise.all([
    requestResult(transaction.objectStore(MANIFEST_STORE).get(MANIFEST_KEY)),
    sheetRecordIn(transaction),
    requestResult(store.getAllKeys()),
    requestResult(store.getAll()),
  ]);
  const shards = new Map<string, unknown>();
  keys.forEach((key, i) => shards.set(String(key), values[i]));
  return { manifest, sheetRecord, shards };
}

async function textsOneByOne(
  db: IDBDatabase,
): Promise<StoredTexts & { readonly sheetRecord: unknown }> {
  const opened = db.transaction(withSheetStore(db, [MANIFEST_STORE, SHARD_STORE]));
  const [manifest, sheetRecord, keys] = await Promise.all([
    requestResult(opened.objectStore(MANIFEST_STORE).get(MANIFEST_KEY)),
    sheetRecordIn(opened),
    requestResult(opened.objectStore(SHARD_STORE).getAllKeys()),
  ]);
  const shards = new Map<string, unknown>();
  for (const key of keys) {
    const text = await readText(db, key).catch(() => undefined);
    shards.set(String(key), text);
  }
  return { manifest, sheetRecord, shards };
}

async function readText(db: IDBDatabase, key: IDBValidKey): Promise<unknown> {
  return requestResult(db.transaction(SHARD_STORE).objectStore(SHARD_STORE).get(key));
}

@injectable()
export class IndexedDbWorldRepository implements IWorldRepository {
  private persistenceRequested = false;
  private readonly bases = new Map<string, SavedCopy>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly deleting = new Set<string>();

  private inTurn<T>(id: string, task: () => Promise<T>): Promise<T> {
    const before = this.queues.get(id) ?? Promise.resolve();
    const turn = before.then(task, task);
    this.queues.set(
      id,
      turn.catch(() => undefined),
    );
    return turn;
  }

  constructor(
    @inject(INDEXED_DB) private readonly factory: IDBFactory,
    @inject(PERSISTENCE_REQUESTS) private readonly storage: Pick<
      PersistentStorage,
      "persist"
    > | null,
  ) {}

  private requestPersistenceOnce(): void {
    if (this.persistenceRequested || this.storage === null) return;
    this.persistenceRequested = true;
    this.storage.persist().catch(() => false);
  }

  private openIndex(): Promise<IDBDatabase> {
    return openDatabase(this.factory, WORLD_INDEX_DATABASE, [
      { name: WORLD_INDEX_STORE, keyPath: "id" },
    ]);
  }

  private openWorld(id: string): Promise<IDBDatabase> {
    return openDatabase(this.factory, worldDatabaseName(id), WORLD_STORES, WORLD_DATABASE_VERSION);
  }

  private openExistingWorld(id: string): Promise<IDBDatabase | null> {
    return openExistingDatabase(
      this.factory,
      worldDatabaseName(id),
      WORLD_STORES,
      WORLD_DATABASE_VERSION,
    );
  }

  sheetSets(id: string): Promise<unknown> {
    return this.inTurn(id, async () => {
      const base = this.bases.get(id);
      if (base !== undefined) return base.sheetRecord;
      if (!(await this.listed(id))) return undefined;
      return this.withExistingWorld(id, (db) =>
        requestResult(
          db.transaction(SHEET_SET_STORE).objectStore(SHEET_SET_STORE).get(SHEET_SET_KEY),
        ),
      );
    });
  }

  putSheetSets(id: string, sets: unknown): Promise<void> {
    return this.inTurn(id, async () => {
      if (!(await this.listed(id))) return;
      const deleting = this.deleting.has(id) || (await this.tombstoned(id).catch(() => false));
      const written = await this.withExistingWorld(id, async (db) => {
        const transaction = db.transaction(
          [MANIFEST_STORE, SHARD_STORE, SHEET_SET_STORE],
          "readwrite",
          {
            durability: "strict",
          },
        );
        const done = transactionDone(transaction);
        const sheets = transaction.objectStore(SHEET_SET_STORE);
        const manifest = requestResult(transaction.objectStore(MANIFEST_STORE).get(MANIFEST_KEY));
        const sheetRecord = requestResult(sheets.get(SHEET_SET_KEY));
        const removing = requestResult(transaction.objectStore(MANIFEST_STORE).get(REMOVING_KEY));
        const content = await contentIn(transaction);
        const stored = savedCopy(await manifest, await sheetRecord, content);
        const leftRemoval = (await removing) !== undefined;
        if ((leftRemoval && deleting) || movedSince(this.bases.get(id), stored)) {
          done.catch(() => undefined);
          transaction.abort();
          throw new WorldSavedElsewhere(id);
        }
        if (leftRemoval) transaction.objectStore(MANIFEST_STORE).delete(REMOVING_KEY);
        sheets.put(sets, SHEET_SET_KEY);
        await done;
        const manifestText = stored?.manifest ?? this.bases.get(id)?.manifest;
        return manifestText === undefined
          ? null
          : savedCopy(manifestText, sets, content, this.bases.get(id)?.stations);
      });
      if (written !== undefined && written !== null) this.bases.set(id, written);
    });
  }

  picture(id: string): Promise<unknown> {
    return this.keptRecord(id, PICTURE_KEY);
  }

  putPicture(id: string, picture: unknown): Promise<void> {
    return this.keepRecord(id, PICTURE_KEY, picture);
  }

  undoHistory(id: string, owner?: string): Promise<unknown> {
    return this.inTurn(id, async () => {
      if (!(await this.listed(id))) return undefined;
      return this.withExistingWorld(id, async (db) => {
        const sheets = db.transaction(SHEET_SET_STORE).objectStore(SHEET_SET_STORE);
        const history = requestResult(sheets.get(UNDO_HISTORY_KEY));
        const stale = requestResult(sheets.get(UNDO_HISTORY_STALE_KEY));
        const [value, marker] = await Promise.all([history, stale]);
        return marker !== undefined && marker !== owner ? null : value;
      });
    });
  }

  putUndoHistory(id: string, history: unknown): Promise<void> {
    return this.keepRecord(id, UNDO_HISTORY_KEY, history);
  }

  private keptRecord(id: string, key: string): Promise<unknown> {
    return this.inTurn(id, async () => {
      if (!(await this.listed(id))) return undefined;
      return this.withExistingWorld(id, (db) =>
        requestResult(db.transaction(SHEET_SET_STORE).objectStore(SHEET_SET_STORE).get(key)),
      );
    });
  }

  private keepRecord(id: string, key: string, value: unknown): Promise<void> {
    return this.inTurn(id, async () => {
      if (!(await this.listed(id))) return;
      const deleting = this.deleting.has(id) || (await this.tombstoned(id).catch(() => false));
      await this.withExistingWorld(id, async (db) => {
        const transaction = db.transaction(
          [MANIFEST_STORE, SHARD_STORE, SHEET_SET_STORE],
          "readwrite",
        );
        const done = transactionDone(transaction);
        const sheets = transaction.objectStore(SHEET_SET_STORE);
        const manifest = requestResult(transaction.objectStore(MANIFEST_STORE).get(MANIFEST_KEY));
        const sheetRecord = requestResult(sheets.get(SHEET_SET_KEY));
        const removing = requestResult(transaction.objectStore(MANIFEST_STORE).get(REMOVING_KEY));
        const content = await contentIn(transaction);
        const stored = savedCopy(await manifest, await sheetRecord, content);
        if (deleting || (await removing) !== undefined || movedSince(this.bases.get(id), stored)) {
          done.catch(() => undefined);
          transaction.abort();
          return;
        }
        sheets.put(value, key);
        if (key === UNDO_HISTORY_KEY) sheets.delete(UNDO_HISTORY_STALE_KEY);
        await done;
      });
    });
  }

  private async withExistingWorld<T>(
    id: string,
    use: (db: IDBDatabase) => Promise<T>,
  ): Promise<T | undefined> {
    const db = await this.openExistingWorld(id);
    if (db === null) return undefined;
    try {
      return await use(db);
    } finally {
      db.close();
    }
  }

  private async withIndex<T>(use: (db: IDBDatabase) => Promise<T>): Promise<T> {
    const db = await this.openIndex();
    try {
      return await use(db);
    } finally {
      db.close();
    }
  }

  private async withWorldCopy<T>(
    id: string,
    expected: StoredCopy,
    use: (db: IDBDatabase) => Promise<T>,
  ): Promise<T> {
    if (expected === "fresh") return this.withWorld(id, use);
    const stored = await this.withExistingWorld(id, use);
    if (stored === undefined) throw new WorldNotStored(id);
    return stored;
  }

  private async withWorld<T>(id: string, use: (db: IDBDatabase) => Promise<T>): Promise<T> {
    const db = await this.openWorld(id);
    try {
      return await use(db);
    } finally {
      db.close();
    }
  }

  async list(): Promise<ReadonlyArray<WorldIndexEntry>> {
    const values = await this.withIndex((db) =>
      requestResult(db.transaction(WORLD_INDEX_STORE).objectStore(WORLD_INDEX_STORE).getAll()),
    );
    const listed = indexEntries(values).toSorted((a, b) => b.savedAt - a.savedAt);
    const tombstoned = await this.tombstonedIds().catch(() => new Set<string>());
    const leftovers = new Set<string>();
    for (const world of listed) {
      if (tombstoned.has(world.id) && !(await this.copyStored(world.id).catch(() => true))) {
        leftovers.add(world.id);
      }
    }
    return leftovers.size === 0 ? listed : listed.filter((world) => !leftovers.has(world.id));
  }

  private async tombstonedIds(): Promise<Set<string>> {
    const db = await openExistingDatabase(
      this.factory,
      DELETED_WORLDS_DATABASE,
      [{ name: DELETED_WORLDS_STORE, keyPath: "id" }],
      1,
    );
    if (db === null) return new Set();
    try {
      const keys = await requestResult(
        db.transaction(DELETED_WORLDS_STORE).objectStore(DELETED_WORLDS_STORE).getAllKeys(),
      );
      return new Set(keys.map(String));
    } finally {
      db.close();
    }
  }

  private async copyStored(id: string): Promise<boolean> {
    return (
      (await this.withExistingWorld(
        id,
        async (db) =>
          (await requestResult(
            db.transaction(MANIFEST_STORE).objectStore(MANIFEST_STORE).count(MANIFEST_KEY),
          )) > 0,
      )) ?? false
    );
  }

  async checkStored(id: string, imports: Iterable<string>): Promise<StoredWorldCheck> {
    const listed = await this.listed(id);
    const stored = await this.inTurn(id, () => this.storedCopy(id));
    const manifest = stored.present;
    const wanted = [...new Set(imports)];
    const missingImports =
      wanted.length === 0
        ? []
        : await this.withImports(async (db) => {
            const store = db.transaction(IMPORT_STORE).objectStore(IMPORT_STORE);
            const counts = await Promise.all(
              wanted.map((sha256) => requestResult(store.count(sha256))),
            );
            return wanted.filter((_, i) => counts[i] === 0);
          });
    return {
      listed,
      manifest,
      missingImports,
      ...(stored.moved ? { savedElsewhere: true } : {}),
    };
  }

  async relist(id: string): Promise<WorldIndexEntry | null> {
    const { manifest: text } = await this.readTexts(id);
    if (typeof text !== "string") return null;
    const json = parseJsonText(text, "manifest");
    const manifest = json.ok ? decodeWorldManifest(json.value, "manifest") : json;
    return manifest.ok ? this.writeSummary(id, manifest.value) : null;
  }

  async relistStored(): Promise<void> {
    if (typeof this.factory.databases !== "function") return;
    const deleted = await this.tombstonedIds().catch(() => new Set<string>());
    const listed = new Set((await this.list()).map(({ id }) => id));
    const full: Error[] = [];
    for (const { name } of await this.factory.databases()) {
      if (!name?.startsWith(WORLD_DATABASE_PREFIX)) continue;
      const id = name.slice(WORLD_DATABASE_PREFIX.length);
      if (deleted.has(id) || listed.has(id)) continue;
      await this.relist(id).catch((error: unknown) => {
        if (error instanceof Error && error.name === "QuotaExceededError") full.push(error);
      });
    }
    if (full[0] !== undefined) throw full[0];
  }

  watchStored(id: string, lost: () => void): () => void {
    const held: IDBDatabase[] = [];
    let watching = true;
    const stop = (): void => {
      watching = false;
      for (const db of held.splice(0)) db.close();
    };
    const gone = (): void => {
      if (!watching) return;
      stop();
      lost();
    };
    const hold = (db: IDBDatabase | null): void => {
      if (db === null) {
        gone();
        return;
      }
      if (!watching) {
        db.close();
        return;
      }
      held.push(db);
      db.addEventListener("close", gone);
      db.addEventListener("versionchange", gone);
    };
    for (const opening of [
      this.openIndex(),
      this.openExistingWorld(id),
      openImportDatabase(this.factory),
    ]) {
      void opening.then(hold, stop);
    }
    return stop;
  }

  private writeSummary(id: string, manifest: WorldManifestV2): Promise<WorldIndexEntry> {
    const unstamped = {
      id,
      name: manifest.name,
      placements: manifest.placements + rollingStockCount(manifest.consists),
      track: manifest.track,
      shards: manifest.shards.length,
    };
    return this.withIndex(async (db) => {
      const transaction = db.transaction(WORLD_INDEX_STORE, "readwrite");
      const store = transaction.objectStore(WORLD_INDEX_STORE);
      const stamped = new Promise<WorldIndexEntry>((resolve) => {
        const listed = store.getAll();
        listed.addEventListener("success", () => {
          const summary: WorldIndexEntry = {
            ...unstamped,
            savedAt: nextSavedAt(indexEntries(listed.result), Date.now()),
          };
          store.put(summary);
          resolve(summary);
        });
      });
      await transactionDone(transaction);
      return stamped;
    });
  }

  async create(
    header: WorldHeader,
    shards: ReadonlyArray<WorldShardV2>,
    notes: ReadonlyArray<NoteShardV2>,
    stations: StoredStations | null = null,
  ): Promise<WorldIndexEntry> {
    const id = crypto.randomUUID();
    try {
      return await this.inTurn(id, () =>
        this.write(id, wholeWorld(header, shards, notes, stations), "fresh"),
      );
    } catch (error) {
      await this.remove(id).catch(() => undefined);
      throw error;
    }
  }

  async restore(
    id: string,
    header: WorldHeader,
    shards: ReadonlyArray<WorldShardV2>,
    notes: ReadonlyArray<NoteShardV2>,
    stations: StoredStations | null = null,
  ): Promise<WorldIndexEntry> {
    const whole = wholeWorld(header, shards, notes, stations);
    const summary = await this.inTurn(id, async () =>
      (await this.holdsExactly(id, whole))
        ? await this.relist(id)
        : await this.write(id, whole, "fresh"),
    );
    if (summary === null) throw new WorldNotStored(id);
    await this.untombstone(id).catch(() => undefined);
    return summary;
  }

  async save(id: string, change: WorldChange): Promise<WorldIndexEntry> {
    const summary = await this.inTurn(id, () => this.write(id, change, "stored"));
    if (changesContent(change)) this.requestPersistenceOnce();
    return summary;
  }

  private async holdsExactly(id: string, whole: WorldChange): Promise<boolean> {
    const { manifest, shards } = await this.readTexts(id);
    if (typeof manifest !== "string") return false;
    const texts = shardTexts(whole);
    const stations = shards.get(STATIONS_FILE);
    return (
      manifest.slice(0, manifest.length - manifestMarker(manifest).length) ===
        manifestTextOf(changedManifest(whole, undefined)) &&
      shards.size === texts.size + (stations === undefined ? 0 : 1) &&
      [...texts].every(([key, text]) => shards.get(key) === text) &&
      (whole.stations === undefined || stations === storedStationsText(whole.stations))
    );
  }

  private async write(
    id: string,
    change: WorldChange,
    expected: StoredCopy,
  ): Promise<WorldIndexEntry> {
    const header = decodedOrThrow(decode(WorldHeader, change.header, "world header"), NOT_SAVED);
    const index = new WorldDocumentIndex(header);
    for (const shard of change.put) {
      const path = `shard ${shardName(shard.superChunk)}`;
      checkedForSave(decode(WorldShardV2, shard, path), (value) =>
        shardReferenceIssues(index, value, path),
      );
    }
    for (const shard of change.putNotes) {
      const path = `note shard ${shardName(shard.superChunk)}`;
      checkedForSave(decode(NoteShardV2, shard, path), (value) =>
        noteShardReferenceIssues(index, value, path),
      );
    }
    if (change.stations && !isNewerStations(change.stations)) {
      checkedForSave(readStationsFile(change.stations, STATIONS_FILE), () => []);
    }
    const base = this.bases.get(id);
    const deleting = this.deleting.has(id) || (await this.tombstoned(id).catch(() => false));
    const written = await this.withWorldCopy(id, expected, async (db) => {
      const transaction = db.transaction(
        withSheetStore(db, [MANIFEST_STORE, SHARD_STORE]),
        "readwrite",
        {
          durability:
            changesContent(change) || changesStations(change, base) || expected === "fresh"
              ? "strict"
              : "relaxed",
        },
      );
      const done = transactionDone(transaction);
      const manifests = transaction.objectStore(MANIFEST_STORE);
      const manifestRead = requestResult(manifests.get(MANIFEST_KEY));
      const removingRead = requestResult(manifests.get(REMOVING_KEY));
      const sheetRead = sheetRecordIn(transaction);
      const content = await contentIn(transaction);
      const manifestText = await manifestRead;
      const sheetRecord = await sheetRead;
      if ((await removingRead) !== undefined) {
        if (deleting) {
          done.catch(() => undefined);
          transaction.abort();
          throw new WorldSavedElsewhere(id);
        }
        manifests.delete(REMOVING_KEY);
      }
      const found: StoredCopy = manifestText === undefined ? "fresh" : "stored";
      if (found !== expected) {
        done.catch(() => undefined);
        transaction.abort();
        throw found === "fresh" ? new WorldNotStored(id) : new WorldSavedElsewhere(id);
      }
      if (
        expected === "stored" &&
        movedSince(base, savedCopy(manifestText, sheetRecord, content))
      ) {
        done.catch(() => undefined);
        transaction.abort();
        throw new WorldSavedElsewhere(id);
      }
      const next = changedManifest(change, manifestText);
      const shards = transaction.objectStore(SHARD_STORE);
      for (const superChunk of change.drop) shards.delete(shardName(superChunk));
      for (const superChunk of change.dropNotes) shards.delete(noteShardKey(superChunk));
      for (const [key, text] of shardTexts(change)) shards.put(text, key);
      let stationsAfter = base?.stations;
      if (change.stations !== undefined) {
        const storedStations = await requestResult(shards.get(STATIONS_FILE));
        if (expected === "stored" && base !== undefined && storedStations !== base.stations) {
          done.catch(() => undefined);
          transaction.abort();
          throw new WorldSavedElsewhere(id);
        }
        stationsAfter = storedStations;
        if (!keepsNewerStations(storedStations)) {
          stationsAfter = change.stations === null ? undefined : stationsText(change.stations);
          if (stationsAfter === undefined) shards.delete(STATIONS_FILE);
          else shards.put(stationsAfter, STATIONS_FILE);
        }
      }
      const nextText = storedManifestText(
        next,
        manifestText,
        expected === "fresh" || changesContent(change),
      );
      let contentAfter = content;
      if (changesContent(change)) {
        const updated = new Map(content);
        for (const superChunk of change.drop) updated.delete(shardName(superChunk));
        for (const superChunk of change.dropNotes) updated.delete(noteShardKey(superChunk));
        for (const [key, text] of shardTexts(change)) updated.set(key, text);
        contentAfter = updated;
      }
      if (
        change.undoHistoryOwner !== undefined &&
        transaction.objectStoreNames.contains(SHEET_SET_STORE)
      ) {
        const sheets = transaction.objectStore(SHEET_SET_STORE);
        const previous = await requestResult(sheets.get(UNDO_HISTORY_STALE_KEY));
        if (previous === undefined) sheets.put(change.undoHistoryOwner, UNDO_HISTORY_STALE_KEY);
      }
      manifests.put(nextText, MANIFEST_KEY);
      await done;
      return { next, copy: savedCopy(nextText, sheetRecord, contentAfter, stationsAfter) };
    });
    if (written.copy !== null) this.bases.set(id, written.copy);
    return this.writeSummary(id, written.next);
  }

  private async readTexts(id: string): Promise<StoredTexts & { readonly sheetRecord: unknown }> {
    const texts = await this.withExistingWorld(id, (db) =>
      allTexts(db).catch(() => textsOneByOne(db)),
    );
    return texts ?? { manifest: undefined, sheetRecord: undefined, shards: new Map() };
  }

  private async listed(id: string): Promise<boolean> {
    const entry = await this.withIndex((db) =>
      requestResult(db.transaction(WORLD_INDEX_STORE).objectStore(WORLD_INDEX_STORE).get(id)),
    );
    return entry !== undefined;
  }

  read(id: string): Promise<Decoded<StoredWorld>> {
    return this.inTurn(id, () => this.readCopy(id));
  }

  peek(id: string): Promise<Decoded<StoredWorld>> {
    return this.inTurn(id, async () => {
      if (!(await this.listed(id))) {
        return { ok: false, issues: [{ path: "world list", message: "no longer has this world" }] };
      }
      return storedWorld(id, await this.readTexts(id));
    });
  }

  readReadablePart(id: string): Promise<PartlyReadWorld | null> {
    return this.inTurn(id, async () =>
      (await this.listed(id)) ? readablePart(id, await this.readTexts(id)) : null,
    );
  }

  forgetRead(id: string): Promise<void> {
    return this.inTurn(id, async () => void this.bases.delete(id));
  }

  private async settleLeftRemoval(id: string): Promise<void> {
    const removing = await this.withExistingWorld(id, (db) =>
      requestResult(db.transaction(MANIFEST_STORE).objectStore(MANIFEST_STORE).count(REMOVING_KEY)),
    ).catch(() => 0);
    if (!removing) return;
    const tombstoned = await this.tombstoned(id).catch(() => false);
    if (tombstoned) {
      await this.removeNow(id).catch(() => undefined);
    } else {
      await this.writeRemoving(id, false).catch(() => undefined);
    }
  }

  private async readCopy(id: string): Promise<Decoded<StoredWorld>> {
    await this.settleLeftRemoval(id);
    if (!(await this.listed(id))) {
      return {
        ok: false,
        issues: [{ path: "world list", message: "no longer has this world" }],
      };
    }
    const texts = await this.readTexts(id);
    const world = storedWorld(id, texts);
    if (!world.ok) return world;
    const copy = savedCopy(
      texts.manifest,
      texts.sheetRecord,
      contentOf(texts.shards),
      texts.shards.get(STATIONS_FILE),
    );
    if (copy !== null) this.bases.set(id, copy);
    return world;
  }

  private async withVersions<T>(
    id: string,
    create: boolean,
    use: (store: IDBObjectStore, transaction: IDBTransaction) => Promise<T>,
  ): Promise<T | undefined> {
    const name = versionsDatabaseName(id);
    const db = create
      ? await openDatabase(this.factory, name, VERSIONS_STORES)
      : await openExistingDatabase(this.factory, name, VERSIONS_STORES, 1);
    if (db === null) return undefined;
    try {
      const transaction = db.transaction(VERSIONS_STORE, create ? "readwrite" : "readonly", {
        durability: create ? "strict" : "default",
      });
      const result = await use(transaction.objectStore(VERSIONS_STORE), transaction);
      return result;
    } finally {
      db.close();
    }
  }

  async saveVersion(id: string, name: string): Promise<WorldVersionEntry> {
    const texts = await this.readTexts(id);
    decodedOrThrow(storedWorld(id, texts), VERSION_NOT_SAVED);
    const entry = await this.withVersions(id, true, async (store, transaction) => {
      const done = transactionDone(transaction);
      const list: unknown = await requestResult(store.get(VERSIONS_KEY));
      const versions = versionEntries(list);
      if (versions.length >= MOST_VERSIONS) {
        done.catch(() => undefined);
        transaction.abort();
        throw new Error(`this world keeps ${MOST_VERSIONS} versions; delete one to save another`);
      }
      const newest = newestVersion(versions, await requestResult(store.getAllKeys()));
      const saved = decodedOrThrow(
        decode(WorldVersionEntry, { version: newest + 1, name, savedAt: Date.now() }, "version"),
        VERSION_NOT_SAVED,
      );
      store.add(
        { manifest: texts.manifest, shards: Object.fromEntries(texts.shards) },
        versionKey(saved.version),
      );
      store.put(canonicalJson([...listedVersions(list), saved]), VERSIONS_KEY);
      await done;
      return saved;
    });
    if (entry === undefined) throw new WorldNotStored(id);
    return entry;
  }

  async versions(id: string): Promise<ReadonlyArray<WorldVersionEntry>> {
    const list: unknown = await this.withVersions(id, false, (store) =>
      requestResult(store.get(VERSIONS_KEY)),
    );
    return versionEntries(list);
  }

  async readVersion(id: string, version: number): Promise<Decoded<StoredWorld>> {
    const stored: unknown = await this.withVersions(id, false, (store) =>
      requestResult(store.get(versionKey(version))),
    );
    const texts = versionTexts(stored);
    if (texts === null) {
      return { ok: false, issues: [{ path: `version ${version}`, message: "is not stored" }] };
    }
    return storedWorld(id, texts);
  }

  async removeVersion(id: string, version: number): Promise<void> {
    await this.withVersions(id, true, async (store, transaction) => {
      const done = transactionDone(transaction);
      const listed = listedVersions(await requestResult(store.get(VERSIONS_KEY)));
      store.delete(versionKey(version));
      store.put(
        canonicalJson(listed.filter((saved) => versionEntry(saved)?.version !== version)),
        VERSIONS_KEY,
      );
      await done;
    });
  }

  async remove(id: string): Promise<void> {
    await this.markRemoving(id, true);
    await this.removeNow(id);
  }

  private async removeNow(id: string): Promise<void> {
    try {
      await deleteDatabase(this.factory, worldDatabaseName(id));
      await this.withIndex(async (db) => {
        const transaction = db.transaction(WORLD_INDEX_STORE, "readwrite");
        transaction.objectStore(WORLD_INDEX_STORE).delete(id);
        await transactionDone(transaction);
      });
      await deleteDatabase(this.factory, versionsDatabaseName(id)).catch(() => undefined);
    } catch (error) {
      await this.writeRemoving(id, false).catch(() => undefined);
      this.deleting.delete(id);
      throw error;
    }
    this.deleting.delete(id);
    this.bases.delete(id);
  }

  private markRemoving(id: string, removing: boolean): Promise<void> {
    return this.inTurn(id, async () => {
      await this.writeRemoving(id, removing);
      if (removing) this.deleting.add(id);
      else this.deleting.delete(id);
    });
  }

  private async writeRemoving(id: string, removing: boolean): Promise<void> {
    await this.withExistingWorld(id, async (db) => {
      const transaction = db.transaction(
        withSheetStore(db, [MANIFEST_STORE, SHARD_STORE]),
        "readwrite",
      );
      const done = transactionDone(transaction);
      const manifests = transaction.objectStore(MANIFEST_STORE);
      const manifest = requestResult(manifests.get(MANIFEST_KEY));
      const sheetRecord = sheetRecordIn(transaction);
      const base = removing ? this.bases.get(id) : undefined;
      const content =
        base === undefined ? new Map<string, unknown>() : await contentIn(transaction);
      const stored = savedCopy(await manifest, await sheetRecord, content);
      if (!removing) {
        manifests.delete(REMOVING_KEY);
      } else if (movedSince(base, stored)) {
        done.catch(() => undefined);
        transaction.abort();
        throw new WorldSavedElsewhere(id);
      } else if (stored !== null) {
        manifests.put(true, REMOVING_KEY);
      }
      await done;
    });
  }

  private async storedCopy(
    id: string,
  ): Promise<{ readonly present: boolean; readonly moved: boolean }> {
    const found = await this.withExistingWorld(id, async (db) => {
      const { manifest, sheetRecord, shards } = await allTexts(db).catch(() => textsOneByOne(db));
      return {
        present: manifest !== undefined,
        copy: savedCopy(manifest, sheetRecord, contentOf(shards)),
      };
    });
    return {
      present: found?.present ?? false,
      moved: movedSince(this.bases.get(id), found?.copy ?? null),
    };
  }

  async tombstone(id: string): Promise<void> {
    await this.markRemoving(id, true);
    try {
      await this.writeTombstone(id);
    } catch (error) {
      await this.markRemoving(id, false).catch(() => undefined);
      throw error;
    }
  }

  private async writeTombstone(id: string): Promise<void> {
    await this.withDeletedWorlds(async (db) => {
      const transaction = db.transaction(DELETED_WORLDS_STORE, "readwrite");
      transaction.objectStore(DELETED_WORLDS_STORE).put({ id });
      await transactionDone(transaction);
    });
  }

  tombstoned(id: string): Promise<boolean> {
    return this.withDeletedWorlds(
      async (db) =>
        (await requestResult(
          db.transaction(DELETED_WORLDS_STORE).objectStore(DELETED_WORLDS_STORE).count(id),
        )) > 0,
    );
  }

  async untombstone(id: string): Promise<void> {
    await this.markRemoving(id, false).catch(() => undefined);
    await this.withDeletedWorlds(async (db) => {
      const transaction = db.transaction(DELETED_WORLDS_STORE, "readwrite");
      transaction.objectStore(DELETED_WORLDS_STORE).delete(id);
      await transactionDone(transaction);
    });
  }

  private async withDeletedWorlds<T>(use: (db: IDBDatabase) => Promise<T>): Promise<T> {
    const db = await openDatabase(this.factory, DELETED_WORLDS_DATABASE, [
      { name: DELETED_WORLDS_STORE, keyPath: "id" },
    ]);
    try {
      return await use(db);
    } finally {
      db.close();
    }
  }

  async shardFiles(id: string): Promise<ReadonlyArray<ShardFile>> {
    const stored = await this.read(id);
    if (!stored.ok) return [];
    return stored.value.shards
      .toSorted((a, b) => compareSuperChunks(a.superChunk, b.superChunk))
      .map((shard) => ({
        name: shardName(shard.superChunk),
        placements: shard.placements.length,
        track: shard.track.length,
        bytes: utf8.encode(canonicalJson(shardToV3(shard))).length,
      }));
  }

  packArchive(archive: WorldArchive): Uint8Array {
    return writeStoredZip([
      ...worldArchiveFiles(archive).map((file) => ({
        name: file.name,
        bytes: utf8.encode(file.text),
      })),
      ...archive.imports.map((file) => ({ name: importPath(file), bytes: file.bytes })),
    ]);
  }

  async readArchive(bytes: Uint8Array): Promise<Decoded<WorldArchive>> {
    const zip = savedArchive(await readZip(bytes));
    return zip.ok ? this.readFiles(zip.value, readWorldArchive, "kept") : zip;
  }

  readWorldFiles(files: ReadonlyMap<string, Uint8Array>): Promise<Decoded<WorldFiles>> {
    return this.readFiles(files, readWorldFiles, "kept");
  }

  packPlanArchive(archive: PlanArchive): Uint8Array {
    const imports = [...archive.imports];
    imports.sort((a, b) => (a.sha256 < b.sha256 ? -1 : a.sha256 > b.sha256 ? 1 : 0));
    return writeStoredZip([
      ...planArchiveFiles(archive).map((file) => ({
        name: file.name,
        bytes: utf8.encode(file.text),
      })),
      ...imports.map((file) => ({ name: importPath(file), bytes: file.bytes })),
    ]);
  }

  async readPlanArchive(bytes: Uint8Array): Promise<Decoded<PlanArchive>> {
    const zip = savedArchive(await readZip(bytes));
    return zip.ok ? this.readFiles(zip.value, readPlanFiles, "refused") : zip;
  }

  private async readFiles<T extends ArchiveTexts>(
    files: ReadonlyMap<string, Uint8Array>,
    readTexts: (texts: ReadonlyMap<string, string>) => Decoded<T>,
    missingModels: "kept" | "refused",
  ): Promise<Decoded<T & { readonly imports: ReadonlyArray<ImportedFile> }>> {
    const texts = new Map<string, string>();
    const imports: ImportedFile[] = [];
    const issues: Issue[] = [];
    const decoder = new TextDecoder("utf-8", { fatal: true });
    for (const [name, data] of files) {
      if (name.startsWith(IMPORT_DIRECTORY)) {
        const path = parseImportPath(name);
        if (path === null) {
          issues.push({ path: name, message: "is not imports/<sha256>/<file name>" });
        } else if ((await contentSha256(data)) !== path.sha256) {
          issues.push({ path: name, message: "does not hash to the SHA-256 in its path" });
        } else {
          imports.push({ ...path, bytes: data });
        }
        continue;
      }
      try {
        texts.set(name, decoder.decode(data));
      } catch {
        return { ok: false, issues: [{ path: name, message: "is not UTF-8 text" }] };
      }
    }
    const archive = readTexts(texts);
    if (!archive.ok) return { ok: false, issues: [...issues, ...archive.issues] };
    const { manifest } = archive.value;
    const referenced = referencedImports(
      archive.value.shards,
      manifest.consists ?? [],
      manifest.models ?? [],
    );
    const carried = new Set(imports.map((file) => file.sha256));
    for (const sha256 of referenced) {
      if (!carried.has(sha256) && missingModels === "refused") {
        issues.push({
          path: `${IMPORT_DIRECTORY}${sha256}`,
          message: "is used by a placement but missing",
        });
      }
    }
    const underlay = manifest.underlay?.image;
    if (underlay !== undefined && !carried.has(underlay)) {
      issues.push({
        path: `${IMPORT_DIRECTORY}${underlay}`,
        message: "is the floor-plan underlay but missing",
      });
    }
    for (const file of imports) {
      if (!referenced.has(file.sha256) && file.sha256 !== underlay) {
        issues.push({ path: importPath(file), message: "is not used by any placement" });
      }
    }
    if (issues.length > 0) return { ok: false, issues };
    return { ok: true, value: { ...archive.value, imports } };
  }

  private withImports<T>(use: (db: IDBDatabase) => Promise<T>): Promise<T> {
    return withImportDatabase(this.factory, use);
  }

  async putImportedFiles(files: ReadonlyArray<StoredImport>): Promise<void> {
    if (files.length === 0) return;
    await this.withImports(async (db) => {
      for (const batch of transactionBatches(files)) {
        const transaction = db.transaction(IMPORT_STORE, "readwrite", { durability: "strict" });
        const store = transaction.objectStore(IMPORT_STORE);
        for (const { sha256, name, bytes, number } of batch) {
          store.put({ sha256, name, bytes: bytes.slice(), number });
        }
        await transactionDone(transaction);
      }
    });
  }

  async importedFile(sha256: string): Promise<StoredImport | undefined> {
    const value: unknown = await this.withImports((db) =>
      requestResult(db.transaction(IMPORT_STORE).objectStore(IMPORT_STORE).get(sha256)),
    );
    const stored = storedImport(value);
    return stored?.sha256 === sha256 ? stored : undefined;
  }

  async importNames(files: ReadonlyArray<ImportName>): Promise<StoredNames> {
    if (files.length === 0) return { stored: new Map(), taken: new Map() };
    return this.withImports(async (db) => {
      const stored = new Map<string, StoredName>();
      const records = await Promise.all(
        files.map(({ sha256 }) =>
          requestResult(db.transaction(IMPORT_STORE).objectStore(IMPORT_STORE).get(sha256)),
        ),
      );
      for (const record of records) {
        const file = storedImport(record);
        if (file) stored.set(file.sha256, storedName(file));
      }
      const names = [
        ...new Set([
          ...files.map(({ name }) => name),
          ...[...stored.values()].map(({ name }) => name),
        ]),
      ];
      const byName = db
        .transaction(IMPORT_STORE)
        .objectStore(IMPORT_STORE)
        .index(IMPORT_NAME_INDEX);
      const sameName = await Promise.all(names.map((name) => requestResult(byName.getAll(name))));
      const taken = new Map(names.map((name, i) => [name, storedNumbers(sameName[i] ?? [])]));
      return { stored, taken };
    });
  }

  private async withKits<T>(use: (db: IDBDatabase) => Promise<T>): Promise<T> {
    const db = await openDatabase(this.factory, KIT_DATABASE, [
      { name: KIT_STORE, keyPath: "id" },
      { name: KIT_ARCHIVE_STORE },
    ]);
    try {
      return await use(db);
    } finally {
      db.close();
    }
  }

  async kits(): Promise<ReadonlyArray<KitIndexEntry>> {
    const values = await this.withKits((db) =>
      requestResult(db.transaction(KIT_STORE).objectStore(KIT_STORE).getAll()),
    );
    return values
      .flatMap((value) => {
        const entry = decode(KitIndexEntry, value);
        return entry.ok ? [entry.value] : [];
      })
      .toSorted((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
  }

  async kitArchive(id: string): Promise<Uint8Array | undefined> {
    const value: unknown = await this.withKits((db) =>
      requestResult(db.transaction(KIT_ARCHIVE_STORE).objectStore(KIT_ARCHIVE_STORE).get(id)),
    );
    return value instanceof Uint8Array ? value : undefined;
  }

  async putKit(kit: KitIndexEntry, archive: Uint8Array): Promise<void> {
    const entry = decodedOrThrow(decode(KitIndexEntry, kit, "kit"), "the kit wasn't saved");
    await this.withKits(async (db) => {
      const transaction = db.transaction([KIT_STORE, KIT_ARCHIVE_STORE], "readwrite");
      transaction.objectStore(KIT_STORE).put(entry);
      transaction.objectStore(KIT_ARCHIVE_STORE).put(archive.slice(), entry.id);
      await transactionDone(transaction);
    });
    this.requestPersistenceOnce();
  }

  removeKit(id: string): Promise<void> {
    return this.withKits(async (db) => {
      const transaction = db.transaction([KIT_STORE, KIT_ARCHIVE_STORE], "readwrite");
      transaction.objectStore(KIT_STORE).delete(id);
      transaction.objectStore(KIT_ARCHIVE_STORE).delete(id);
      await transactionDone(transaction);
    });
  }
}
