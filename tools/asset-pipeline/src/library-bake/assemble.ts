import { parseGlb } from "@brr/catalog/glb";
import {
  encodeCatalogPack,
  LIBRARY_BAKE_BUCKETS,
  LIBRARY_BAKE_FORMAT,
  LIBRARY_BAKE_PACK_LISTING,
  libraryBakeBucket,
  ROLLING_STEPS_PER_LDU,
  rollingDiagnosticsFit,
  UnreadBandDiagnostic,
  type GithubMirror,
  type LibraryBakeBucket,
  type LibraryBakeIndex,
  type LibraryBakeOptions,
  type LibraryBakePack,
  type LibraryBakePart,
  type LibraryBakePin,
  type RollingDiagnosticsFile,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as v from "valibot";
import { replaceDirectory } from "../catalog/run-directory.ts";
import { contentAddressedName } from "../publish.ts";
import { writeRecordPacks, type RecordPackGroups } from "./record-packs.ts";

export const LIBRARY_BAKE_INDEX = "library-bake.json";
export const LIBRARY_BAKE_PIN = "tools/asset-pipeline/library-bake.json";
const LISTING = /^shard-\d+-of-\d+\.json$/u;
const BUCKET_FOLDER = "buckets";
const DIAGNOSTICS_FOLDER = "rolling-diagnostics";
const BUCKET_DIGITS = 3;

const CompiledListing = v.strictObject({
  id: v.string(),
  part: v.string(),
  record: v.string(),
  glb: v.string(),
  glyph: v.optional(v.string()),
  glyphIssue: v.optional(v.string()),
  licenses: v.array(v.string()),
  rollingDiagnostics: v.optional(v.pipe(v.array(UnreadBandDiagnostic), v.minLength(1))),
});
const FailedListing = v.strictObject({ id: v.string(), part: v.string(), failed: v.string() });
const ShardListing = v.array(v.union([CompiledListing, FailedListing]));
type PartListing = v.InferOutput<typeof ShardListing>[number];

export interface LibraryBakeInputs {
  readonly build: string;
  readonly out: string;
  readonly source: GithubMirror;
  readonly options: LibraryBakeOptions;
  readonly packs: RecordPackGroups;
}

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function listings(build: string): Promise<PartListing[]> {
  const files = (await readdir(build)).filter((name) => LISTING.test(name)).toSorted();
  if (files.length === 0) throw new Error(`${build} has no shard listings`);
  const parts: PartListing[] = [];
  for (const file of files) {
    const raw: unknown = JSON.parse(await readFile(join(build, file), "utf8"));
    parts.push(...decodedOrThrow(decode(ShardListing, raw), file));
  }
  const seen = new Set<string>();
  for (const { id } of parts) {
    if (seen.has(id)) throw new Error(`${id} is listed by more than one shard`);
    seen.add(id);
  }
  return parts.toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

const ASSEMBLY_CONCURRENCY = 16;

type Directories = Map<string, Promise<string | undefined>>;

async function moveAddressed(
  build: string,
  out: string,
  file: string,
  directories: Directories,
): Promise<{ name: string; bytes: Buffer }> {
  const bytes = await readFile(join(build, file));
  const name = contentAddressedName(file, sha256(bytes));
  const directory = dirname(join(out, name));
  let created = directories.get(directory);
  if (created === undefined) {
    created = mkdir(directory, { recursive: true });
    directories.set(directory, created);
  }
  await created;
  await rename(join(build, file), join(out, name));
  return { name, bytes };
}

async function writeAddressed(out: string, file: string, text: string): Promise<string> {
  const name = contentAddressedName(file, sha256(text));
  await writeFile(join(out, name), text);
  return name;
}

type DiagnosticsRows = RollingDiagnosticsFile["parts"];

function servedRowsFit(
  bytes: Buffer,
  glb: string,
  rows: DiagnosticsRows[string] | undefined,
): boolean {
  const buffer = (
    bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? bytes.buffer
      : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  ) as ArrayBuffer;
  const bands = parseGlb(buffer, glb).document.extras.rolling?.unread ?? [];
  return rows === undefined ? bands.length === 0 : rollingDiagnosticsFit(bands, rows);
}

async function writeBuckets(
  out: string,
  parts: Readonly<Record<string, LibraryBakePart>>,
  diagnostics: Readonly<DiagnosticsRows>,
): Promise<string[]> {
  const buckets: Array<Record<string, LibraryBakePart>> = Array.from(
    { length: LIBRARY_BAKE_BUCKETS },
    () => ({}),
  );
  for (const [id, part] of Object.entries(parts)) {
    const bucket = buckets[libraryBakeBucket(id)];
    if (bucket !== undefined) bucket[id] = part;
  }
  await mkdir(join(out, BUCKET_FOLDER), { recursive: true });
  await mkdir(join(out, DIAGNOSTICS_FOLDER), { recursive: true });
  const files: string[] = [];
  for (const [bucket, bucketParts] of buckets.entries()) {
    const stem = String(bucket).padStart(BUCKET_DIGITS, "0");
    const rows: DiagnosticsRows = {};
    for (const id of Object.keys(bucketParts)) {
      const partRows = diagnostics[id];
      if (partRows !== undefined) rows[id] = partRows;
    }
    const value: LibraryBakeBucket = { bucket, parts: bucketParts };
    if (Object.keys(rows).length > 0) {
      const file: RollingDiagnosticsFile = { stepsPerLdu: ROLLING_STEPS_PER_LDU, parts: rows };
      const text = JSON.stringify(file);
      value.rollingDiagnostics = {
        file: await writeAddressed(out, `${DIAGNOSTICS_FOLDER}/${stem}.json`, text),
        sha256: sha256(text),
      };
    }
    files.push(await writeAddressed(out, `${BUCKET_FOLDER}/${stem}.json`, JSON.stringify(value)));
  }
  return files;
}

function writePacks(
  out: string,
  groups: RecordPackGroups,
  parts: Readonly<Record<string, LibraryBakePart>>,
): Promise<Pick<LibraryBakeIndex, "packs">> {
  const outside = new Set(Object.values(groups).flatMap(({ outsideBundle }) => outsideBundle));
  const packed = async (ids: ReadonlyArray<string>): Promise<Uint8Array> => {
    const listing: LibraryBakePack = { parts: {} };
    const files = new Map<string, Uint8Array>();
    for (const id of ids) {
      const part = parts[id];
      if (part === undefined) continue;
      listing.parts[id] = part;
      for (const file of outside.has(id) ? [part.record, part.glb] : [part.record]) {
        files.set(file, await readFile(join(out, file)));
      }
    }
    const listed = new TextEncoder().encode(JSON.stringify(listing));
    return encodeCatalogPack([[LIBRARY_BAKE_PACK_LISTING, listed], ...files]);
  };
  const compiled = Object.entries(groups).map(
    ([name, group]) => [name, group.parts.filter((id) => Object.hasOwn(parts, id))] as const,
  );
  return writeRecordPacks(out, ".pack", compiled, packed);
}

export async function assembleLibraryBake(inputs: LibraryBakeInputs): Promise<LibraryBakePin> {
  return replaceDirectory(inputs.out, (staging) => assembleInto(staging, inputs));
}

async function assembleInto(out: string, inputs: LibraryBakeInputs): Promise<LibraryBakePin> {
  const { build, source, options, packs } = inputs;
  const parts: Record<string, LibraryBakePart> = {};
  const diagnostics: DiagnosticsRows = {};
  const failed: Record<string, string> = {};
  const licenses = new Set<string>();
  const listed = await listings(build);
  const directories: Directories = new Map();
  const assemblePart = async (
    listing: Exclude<PartListing, { failed: string }>,
  ): Promise<LibraryBakePart> => {
    const record = await moveAddressed(build, out, listing.record, directories);
    const glb = await moveAddressed(build, out, listing.glb, directories);
    const glyph =
      listing.glyph === undefined
        ? undefined
        : await moveAddressed(build, out, listing.glyph, directories);
    if (!servedRowsFit(glb.bytes, glb.name, listing.rollingDiagnostics)) {
      throw new Error(
        `${listing.id}: its rolling diagnostics rows don't match its GLB's unread bands index by index`,
      );
    }
    return {
      record: record.name,
      glb: glb.name,
      ...(glyph === undefined ? {} : { glyph: glyph.name }),
      ...(listing.glyphIssue === undefined ? {} : { glyphIssue: listing.glyphIssue }),
    };
  };
  for (let start = 0; start < listed.length; start += ASSEMBLY_CONCURRENCY) {
    const batch = listed.slice(start, start + ASSEMBLY_CONCURRENCY);
    const results = await Promise.allSettled(
      batch.map((listing) => ("failed" in listing ? undefined : assemblePart(listing))),
    );
    for (const [offset, listing] of batch.entries()) {
      if ("failed" in listing) {
        failed[listing.id] = listing.failed;
        continue;
      }
      const result = results[offset];
      if (result === undefined) throw new Error(`${listing.id}: assembly result is missing`);
      if (result.status === "rejected") throw result.reason;
      if (result.value === undefined) throw new Error(`${listing.id}: assembly result is missing`);
      for (const license of listing.licenses) licenses.add(license);
      parts[listing.id] = result.value;
      if (listing.rollingDiagnostics !== undefined)
        diagnostics[listing.id] = listing.rollingDiagnostics;
    }
  }
  const index: LibraryBakeIndex = {
    format: LIBRARY_BAKE_FORMAT,
    source,
    options,
    licenses: [...licenses].toSorted(),
    buckets: await writeBuckets(out, parts, diagnostics),
    failed,
    ...(await writePacks(out, packs, parts)),
  };
  const text = JSON.stringify(index);
  await writeFile(join(out, LIBRARY_BAKE_INDEX), text);
  await writeFile(join(out, contentAddressedName(LIBRARY_BAKE_INDEX, sha256(text))), text);
  return {
    index: { file: LIBRARY_BAKE_INDEX, sha256: sha256(text) },
    parts: listed.length,
    records: Object.keys(parts).length,
    failed: Object.keys(failed).length,
  };
}
