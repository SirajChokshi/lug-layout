import { decode, type Decoded, type Issue } from "../decode/index.ts";
import { WorldDocumentIndex } from "./document.ts";
import {
  CREDITS_FILE,
  IMPORT_DIRECTORY,
  IMPORT_REF_PREFIX,
  MANIFEST_FILE,
  PLAN_FORMAT,
  STATIONS_FILE,
  WORLD_FORMAT,
  canonicalJson,
  compareSuperChunks,
  decodeWorldSchemaVersion,
  noteShardPath,
  parseJsonText,
  shardPath,
  statedFormat,
  unexpectedFiles,
  type ArchiveText,
  type SuperChunk,
} from "./fields.ts";
import { WORLD_FILE_REASON } from "./file-reasons.ts";
import { NoteShardV2, worldNotes, type NoteShardEntryV2 } from "./notes.ts";
import { readStationsFile, stationsText, type StoredStations } from "./stations.ts";
import { WorldManifestV1, WorldShardV1, type ConsistRecordV1, type ShardEntryV1 } from "./v1.ts";
import { decodeWorldManifestV3, decodeWorldShardV3, manifestToV3, shardToV3 } from "./v3.ts";
import {
  WorldManifestV2,
  WorldShardV2,
  migrateWorldV1,
  noteShardReferenceIssues,
  shardReferenceIssues,
  withoutLostGroups,
  worldTrack,
  type WorldContentsV2,
} from "./v2.ts";

export interface ImportedFile {
  readonly sha256: string;
  readonly name: string;
  readonly bytes: Uint8Array;
}

export type WorldFiles = WorldContentsV2 & {
  readonly imports: ReadonlyArray<ImportedFile>;
};

export type WorldArchive = WorldFiles & {
  readonly credits: string;
};

const SHA256_HEX = /^[0-9a-f]{64}$/u;
const PIECE_TOKEN = /^[a-z][a-z0-9]*$/u;
const PIECE_SPEC_SEPARATOR = "-";
const PIECE_SEGMENT_SEPARATOR = ".";
const OWN_SEAT = "own";
const COPY_OF = "of";
const COPIED_SET_NAME = /^[A-Za-z0-9_-]+$/u;
export const PIECE_REF_PREFIX = "piece:";
export const WHOLE_FILE_PIECE = "w";
const UNSAFE_FILE_NAME_CHARACTERS = /[\p{Cc}\\/:*?"<>|]/gu;
const READING_ORDER_MARKS = /\p{Bidi_Control}/gu;
const FILE_NAME_END = /[\s.]+$/u;
const FILE_NAME_START = /^[\s.]+/u;
const FILE_EXTENSION = /\.[A-Za-z0-9]{1,8}$/u;
const MAX_FILE_NAME_BYTES = 255;
const IMPORT_PATH = /^imports\/(?<sha256>[0-9a-f]{64})\/(?<name>[^/]+)$/u;
const NOT_PART_OF_A_WORLD = "is not part of a world";

export function importRef(sha256: string): string {
  return `${IMPORT_REF_PREFIX}${sha256}`;
}

export type PieceSeat = "set" | "own";

export interface PieceSpec {
  readonly keep: string;
  readonly without: ReadonlyArray<string>;
  readonly seat?: PieceSeat;
}

export interface PieceOfFile extends PieceSpec {
  readonly sha256: string;
  readonly seat: PieceSeat;
  readonly copyOf: string | null;
}

function pieceSpecText({ keep, without }: PieceSpec): string {
  const dropped = [...without];
  dropped.sort();
  const tokens = [keep, ...dropped];
  if (!tokens.every((token) => PIECE_TOKEN.test(token))) {
    throw new RangeError(`${tokens.join(", ")} are not all piece tokens`);
  }
  return tokens.join(PIECE_SPEC_SEPARATOR);
}

export function pieceRef(sha256: string, spec: PieceSpec, copyOf: string | null = null): string {
  if (!SHA256_HEX.test(sha256)) throw new RangeError(`${sha256} is not a SHA-256`);
  if (copyOf !== null && !COPIED_SET_NAME.test(copyOf)) {
    throw new RangeError(`${copyOf} can't name the set a piece is copied from`);
  }
  const copy = copyOf === null ? [] : [COPY_OF, copyOf];
  const seat = spec.seat === "own" ? [OWN_SEAT] : [];
  const segments = [pieceSpecText(spec), ...copy, ...seat, sha256];
  return `${PIECE_REF_PREFIX}${segments.join(PIECE_SEGMENT_SEPARATOR)}`;
}

export function setCopyRef(sha256: string, copyOf: string): string {
  return pieceRef(sha256, { keep: WHOLE_FILE_PIECE, without: [] }, copyOf);
}

interface PieceMarkers {
  readonly copyOf: string | null;
  readonly seat: PieceSeat;
}

function pieceMarkers(markers: ReadonlyArray<string>): PieceMarkers | null {
  const [marker, set] = markers;
  const copied = marker === COPY_OF;
  if (copied && (set === undefined || !COPIED_SET_NAME.test(set))) return null;
  const seats = copied ? markers.slice(2) : markers;
  if (seats.length > 1 || seats.some((seat) => seat !== OWN_SEAT)) return null;
  return { copyOf: copied ? (set ?? null) : null, seat: seats.length === 1 ? "own" : "set" };
}

export function pieceOfRef(ref: string): PieceOfFile | null {
  if (!ref.startsWith(PIECE_REF_PREFIX)) return null;
  const [spec = "", ...rest] = ref.slice(PIECE_REF_PREFIX.length).split(PIECE_SEGMENT_SEPARATOR);
  const sha256 = rest.at(-1) ?? "";
  const markers = pieceMarkers(rest.slice(0, -1));
  const [keep = "", ...without] = spec.split(PIECE_SPEC_SEPARATOR);
  const valid =
    markers !== null &&
    SHA256_HEX.test(sha256) &&
    [keep, ...without].every((token) => PIECE_TOKEN.test(token));
  return valid ? { sha256, keep, without, ...markers } : null;
}

export function importedSha256(ref: string): string | null {
  const piece = pieceOfRef(ref);
  if (piece !== null) return piece.sha256;
  if (!ref.startsWith(IMPORT_REF_PREFIX)) return null;
  const sha256 = ref.slice(IMPORT_REF_PREFIX.length);
  return SHA256_HEX.test(sha256) ? sha256 : null;
}

function utf8Bytes(character: string): number {
  const code = character.codePointAt(0) ?? 0;
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  return code < 0x10000 ? 3 : 4;
}

function firstBytes(text: string, limit: number): string {
  let bytes = 0;
  let kept = "";
  for (const character of text) {
    bytes += utf8Bytes(character);
    if (bytes > limit) return kept;
    kept += character;
  }
  return kept;
}

export function importPath(file: Pick<ImportedFile, "sha256" | "name">): string {
  const name = file.name
    .normalize("NFC")
    .replace(READING_ORDER_MARKS, "")
    .replace(UNSAFE_FILE_NAME_CHARACTERS, "_")
    .replace(FILE_NAME_END, "");
  const extension = FILE_EXTENSION.exec(name)?.[0] ?? "";
  const stem = name.slice(0, name.length - extension.length).replace(FILE_NAME_START, "");
  const kept = firstBytes(stem, MAX_FILE_NAME_BYTES - extension.length).replace(FILE_NAME_END, "");
  return `${IMPORT_DIRECTORY}${file.sha256}/${kept || file.sha256}${extension}`;
}

export function parseImportPath(path: string): Pick<ImportedFile, "sha256" | "name"> | null {
  const match = IMPORT_PATH.exec(path)?.groups;
  const sha256 = match?.["sha256"];
  const name = match?.["name"];
  return sha256 === undefined || name === undefined ? null : { sha256, name };
}

export interface PlacedRefs {
  readonly placements: ReadonlyArray<{ readonly ref: string }>;
}

export function referencedImports(
  shards: ReadonlyArray<PlacedRefs>,
  consists: ReadonlyArray<ConsistRecordV1>,
  kept: ReadonlyArray<string> = [],
): ReadonlySet<string> {
  const referenced = new Set<string>(kept);
  const refs = [
    ...shards.flatMap((shard) => shard.placements.map((placement) => placement.ref)),
    ...consists.flatMap((consist) => [
      consist.ref,
      ...(consist.coupled ?? []).map((vehicle) => vehicle.ref),
    ]),
  ];
  for (const ref of refs) {
    const sha256 = importedSha256(ref);
    if (sha256 !== null) referenced.add(sha256);
  }
  return referenced;
}

function bySuperChunk<T extends { readonly superChunk: SuperChunk }>(
  shards: ReadonlyArray<T>,
): T[] {
  const sorted = [...shards];
  sorted.sort((a, b) => compareSuperChunks(a.superChunk, b.superChunk));
  return sorted;
}

export function worldArchiveFiles(archive: Omit<WorldArchive, "imports">): ArchiveText[] {
  return [
    { name: MANIFEST_FILE, text: canonicalJson(manifestToV3(archive.manifest)) },
    ...bySuperChunk(archive.shards).map((shard) => ({
      name: shardPath(shard.superChunk),
      text: canonicalJson(shardToV3(shard)),
    })),
    ...bySuperChunk(archive.notes).map((shard) => ({
      name: noteShardPath(shard.superChunk),
      text: canonicalJson(shard),
    })),
    ...(archive.stations ? [{ name: STATIONS_FILE, text: stationsText(archive.stations) }] : []),
    { name: CREDITS_FILE, text: archive.credits },
  ];
}

export function readWorldArchive(
  files: ReadonlyMap<string, string>,
): Decoded<Omit<WorldArchive, "imports">> {
  const credits = files.get(CREDITS_FILE);
  const world = readWorldFiles(new Map([...files].filter(([name]) => name !== CREDITS_FILE)));
  if (world.ok && credits !== undefined) return { ok: true, value: { ...world.value, credits } };
  const missingCredits: Issue[] =
    credits === undefined ? [{ path: CREDITS_FILE, message: "is missing" }] : [];
  return { ok: false, issues: [...missingCredits, ...(world.ok ? [] : world.issues)] };
}

export function manifestJson(files: ReadonlyMap<string, string>): Decoded<unknown> {
  const manifestText = files.get(MANIFEST_FILE);
  if (manifestText === undefined) {
    return { ok: false, issues: [{ path: MANIFEST_FILE, message: "is missing from the archive" }] };
  }
  return parseJsonText(manifestText, MANIFEST_FILE);
}

export interface StoredShard {
  readonly superChunk: SuperChunk;
  readonly placements: ReadonlyArray<unknown>;
  readonly track: ReadonlyArray<{ readonly index: number }>;
}

export interface ShardFiles<Shard> {
  readonly shards: ReadonlyArray<Shard>;
  readonly paths: ReadonlyArray<string>;
  readonly issues: ReadonlyArray<Issue>;
}

export type ShardDecoder<Shard> = (value: unknown, path: string) => Decoded<Shard>;

export const decodeShardV1: ShardDecoder<WorldShardV1> = (value, path) =>
  decode(WorldShardV1, value, path);

export const decodeShardV2: ShardDecoder<WorldShardV2> = (value, path) =>
  decode(WorldShardV2, value, path);

const decodeShardV3: ShardDecoder<WorldShardV2> = decodeWorldShardV3;

function readJsonFile<Shard>(
  files: ReadonlyMap<string, string>,
  path: string,
  decodeShard: ShardDecoder<Shard>,
): Decoded<Shard> {
  const text = files.get(path);
  if (text === undefined) {
    return { ok: false, issues: [{ path, message: "is listed in the manifest but missing" }] };
  }
  const json = parseJsonText(text, path);
  return json.ok ? decodeShard(json.value, path) : json;
}

export function readShardFiles<Shard extends StoredShard>(
  files: ReadonlyMap<string, string>,
  entries: ReadonlyArray<ShardEntryV1>,
  decodeShard: ShardDecoder<Shard>,
): ShardFiles<Shard> {
  const issues: Issue[] = [];
  const paths: string[] = [];
  const shards: Shard[] = [];
  for (const entry of entries) {
    const path = shardPath(entry.superChunk);
    paths.push(path);
    const shard = readJsonFile(files, path, decodeShard);
    if (!shard.ok) {
      for (const issue of shard.issues) issues.push(issue);
      continue;
    }
    if (compareSuperChunks(shard.value.superChunk, entry.superChunk) !== 0) {
      issues.push({ path, message: "holds a different super-chunk than its name" });
    }
    if (shard.value.placements.length !== entry.placements) {
      issues.push({
        path,
        message: `holds ${shard.value.placements.length} placements, the manifest says ${entry.placements}`,
      });
    }
    if (shard.value.track.length !== entry.track) {
      issues.push({
        path,
        message: `holds ${shard.value.track.length} track pieces, the manifest says ${entry.track}`,
      });
    }
    shards.push(shard.value);
  }
  const everyShardRead = shards.length === entries.length;
  if (everyShardRead && worldTrack(shards).some((piece, position) => piece.index !== position)) {
    issues.push({
      path: MANIFEST_FILE,
      message: "the shards' track indices must run 0, 1, 2, … once each",
    });
  }
  return { shards, paths, issues };
}

const decodeNoteShard: ShardDecoder<NoteShardV2> = (value, path) =>
  decode(NoteShardV2, value, path);

function readNoteShardFiles(
  files: ReadonlyMap<string, string>,
  entries: ReadonlyArray<NoteShardEntryV2>,
): ShardFiles<NoteShardV2> {
  const issues: Issue[] = [];
  const paths: string[] = [];
  const shards: NoteShardV2[] = [];
  for (const entry of entries) {
    const path = noteShardPath(entry.superChunk);
    paths.push(path);
    const shard = readJsonFile(files, path, decodeNoteShard);
    if (!shard.ok) {
      for (const issue of shard.issues) issues.push(issue);
      continue;
    }
    if (compareSuperChunks(shard.value.superChunk, entry.superChunk) !== 0) {
      issues.push({ path, message: "holds a different super-chunk than its name" });
    }
    if (shard.value.notes.length !== entry.notes) {
      issues.push({
        path,
        message: `holds ${shard.value.notes.length} notes, the manifest says ${entry.notes}`,
      });
    }
    shards.push(shard.value);
  }
  if (
    shards.length === entries.length &&
    worldNotes(shards).some((note, position) => note.index !== position)
  ) {
    issues.push({
      path: MANIFEST_FILE,
      message: "the note shards' note indices must run 0, 1, 2, … once each",
    });
  }
  return { shards, paths, issues };
}

function readStations(files: ReadonlyMap<string, string>): {
  readonly file: StoredStations | null;
  readonly issues: ReadonlyArray<Issue>;
} {
  const text = files.get(STATIONS_FILE);
  if (text === undefined) return { file: null, issues: [] };
  const json = parseJsonText(text, STATIONS_FILE);
  if (!json.ok) return { file: null, issues: json.issues };
  const read = readStationsFile(json.value, STATIONS_FILE, text);
  return read.ok ? { file: read.value, issues: [] } : { file: null, issues: read.issues };
}

function readWorldFilesV1(
  files: ReadonlyMap<string, string>,
  value: unknown,
): Decoded<WorldContentsV2> {
  const manifest = decode(WorldManifestV1, value, MANIFEST_FILE);
  if (!manifest.ok) return manifest;
  const read = readShardFiles(files, manifest.value.shards, decodeShardV1);
  const issues = [
    ...read.issues,
    ...unexpectedFiles(files, new Set([MANIFEST_FILE, ...read.paths]), NOT_PART_OF_A_WORLD),
  ];
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, value: migrateWorldV1({ manifest: manifest.value, shards: read.shards }) };
}

function readWorldFilesV2(
  files: ReadonlyMap<string, string>,
  value: unknown,
  decodeManifest: ShardDecoder<WorldManifestV2> = (json, path) =>
    decode(WorldManifestV2, json, path),
  decodeShard: ShardDecoder<WorldShardV2> = decodeShardV2,
): Decoded<WorldContentsV2> {
  const manifest = decodeManifest(value, MANIFEST_FILE);
  if (!manifest.ok) return manifest;
  const read = readShardFiles(files, manifest.value.shards, decodeShard);
  const notes = readNoteShardFiles(files, manifest.value.noteShards);
  const stations = readStations(files);
  const index = new WorldDocumentIndex(manifest.value);
  const mended = withoutLostGroups(index, read.shards);
  const issues = [
    ...read.issues,
    ...notes.issues,
    ...stations.issues,
    ...mended.shards.flatMap((shard) =>
      shardReferenceIssues(index, shard, shardPath(shard.superChunk)),
    ),
    ...notes.shards.flatMap((shard) =>
      noteShardReferenceIssues(index, shard, noteShardPath(shard.superChunk)),
    ),
    ...unexpectedFiles(
      files,
      new Set([MANIFEST_FILE, ...read.paths, ...notes.paths, STATIONS_FILE]),
      NOT_PART_OF_A_WORLD,
    ),
  ];
  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    value: {
      manifest: manifest.value,
      ...mended,
      notes: notes.shards,
      ...(stations.file ? { stations: stations.file } : {}),
    },
  };
}

function notAWorld(format: string): Issue {
  return {
    path: `${MANIFEST_FILE}.format`,
    message: `is "${format}", not "${WORLD_FORMAT}": this isn't a Brick Railroad world file this app reads`,
    ...(format === PLAN_FORMAT ? { code: WORLD_FILE_REASON.plan } : {}),
  };
}

export function readWorldFiles(
  files: ReadonlyMap<string, string>,
): Decoded<Omit<WorldFiles, "imports">> {
  const json = manifestJson(files);
  if (!json.ok) return json;
  const format = statedFormat(json.value);
  if (format === PLAN_FORMAT) return { ok: false, issues: [notAWorld(format)] };
  const version = decodeWorldSchemaVersion(json.value, MANIFEST_FILE);
  if (!version.ok) {
    return format === null || format === WORLD_FORMAT
      ? version
      : { ok: false, issues: [notAWorld(format)] };
  }
  switch (version.value) {
    case 1:
      return readWorldFilesV1(files, json.value);
    case 2:
      return readWorldFilesV2(files, json.value);
    case 3:
      return readWorldFilesV2(files, json.value, decodeWorldManifestV3, decodeShardV3);
    default: {
      const unhandled: never = version.value;
      throw new Error(`unhandled world schema version ${String(unhandled)}`);
    }
  }
}
