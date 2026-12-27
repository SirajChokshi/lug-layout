import {
  BundleIndex,
  ConnectorIndexFile,
  ConnectorRecordFile,
  type ConnectorPackage,
  type ConnectorPackFile,
  type ConnectorPacks,
  CreditTableFile,
  CrosswalkFile,
  decodePlanGlyph,
  ElementExistenceFile,
  encodeCatalogPack,
  FarMeshGltfDocument,
  GltfDocument,
  type HashedFileRef,
  LibraryBakePin,
  LibraryConnectorsPin,
  LibraryFilesFile,
  type LibraryFilesRef,
  ShadowLibraryPin,
  LibraryPartsFile,
  type MeshPackRef,
  ModelFile,
  type ModelErratum,
  type OmrErrata,
  OmrSetsFile,
  PinnedOmrErrataFile,
  RealSetInputsFile,
  PartShape,
  PartTableFile,
  RollingDiagnosticsFile,
  rollingDiagnosticsFit,
  type RollingDiagnosticsRef,
  SectionVocabularyFile,
  CompilerFlexibleDonors,
  type SectionVocabularyRef,
} from "@brr/schema/bundle";
import { THUMBNAIL_PX } from "@brr/catalog/thumbnail";
import { decode, decodedOrThrow, issueText } from "@brr/schema/decode";
import { createHash } from "node:crypto";
import { readFile, readdir, rename, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative, sep } from "node:path";
import { constants as zlib, gzipSync } from "node:zlib";
import * as v from "valibot";
import { connectorPackageIssues, sectionVocabularyIssues } from "./connector-license.ts";
import { CONTENT_HASH_HEX_DIGITS } from "./content-hash.ts";
import { meshPacks } from "./mesh-packs.ts";
import { readPngHeader } from "./thumbnails/png.ts";

export const MANIFEST_FILE = "manifest.json";
const CROSSWALK_FILE = "crosswalk.json";
const LIBRARY_PARTS_FILE = "library-parts.json";
const OMR_SETS_FILE = "omr-sets.json";
const OMR_ERRATA_FILE = "omr-errata.json";
const REAL_SET_INPUTS_FILE = "real-set-inputs.json";
export const SECTION_VOCABULARY_FILE = "section-vocabulary.json";
export const FLEXIBLE_DONORS_BUNDLE_FILE = "flexible-donors.json";
export const ROLLING_DIAGNOSTICS_FILE = "rolling-diagnostics.json";
const LIBRARY_FILES_FILE = "library-files.json";
const ELEMENT_EXISTENCE_FILE = "element-existence.json";

const CATALOG_PACK_FILE = "catalog-pack.bin";
const GLB_MAGIC = 0x46546c67;
const GLB_JSON_LENGTH_OFFSET = 12;
const GLB_JSON_OFFSET = 20;

const CompiledIndex = v.omit(BundleIndex, ["bundleVersion", "inputs"]);

export interface PublishedBundle {
  readonly bundleVersion: string;
  readonly files: number;
}

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function glbJson(bytes: Buffer, label: string): unknown {
  if (bytes.readUInt32LE(0) !== GLB_MAGIC) throw new Error(`${label} is not a GLB file`);
  const length = bytes.readUInt32LE(GLB_JSON_LENGTH_OFFSET);
  return JSON.parse(bytes.subarray(GLB_JSON_OFFSET, GLB_JSON_OFFSET + length).toString("utf8"));
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function undeclaredKeys(raw: unknown, decoded: unknown, path: string): ReadonlyArray<string> {
  if (Array.isArray(raw) && Array.isArray(decoded)) {
    return raw.flatMap((item, index) => undeclaredKeys(item, decoded[index], `${path}[]`));
  }
  if (!isRecord(raw) || !isRecord(decoded)) return [];
  return Object.entries(raw).flatMap(([key, value]) =>
    key in decoded ? undeclaredKeys(value, decoded[key], `${path}.${key}`) : [`${path}.${key}`],
  );
}

function decodeDeclared<const TSchema extends v.GenericSchema>(
  schema: TSchema,
  raw: unknown,
  label: string,
): v.InferOutput<TSchema> {
  const value = decodedOrThrow(decode(schema, raw), label);
  const undeclared = [...new Set(undeclaredKeys(raw, value, "$"))];
  if (undeclared.length > 0) {
    throw new Error(`${label}: no schema declares ${undeclared.join(", ")}`);
  }
  return value;
}

export async function bundleFiles(directory: string): Promise<ReadonlyArray<string>> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .toSorted();
}

export function contentAddressedName(file: string, digest: string): string {
  const extension = extname(file);
  return `${file.slice(0, -extension.length)}.${digest.slice(0, CONTENT_HASH_HEX_DIGITS)}${extension}`;
}

function connectorPackFile(pkg: ConnectorPackage): string {
  return `${pkg}-pack.json`;
}

function publishedName(renamed: ReadonlyMap<string, string>, file: string): string {
  const name = renamed.get(file);
  if (name === undefined) throw new Error(`${file} has not been published`);
  return name;
}

function requiredPack(packs: ReadonlyMap<ConnectorPackage, string>, pkg: ConnectorPackage): string {
  const pack = packs.get(pkg);
  if (pack === undefined) throw new Error(`the bundle published no ${pkg} pack`);
  return pack;
}

async function attachCompilerPin(
  directory: string,
  field: "libraryBake" | "libraryConnectors" | "shadowLibrary",
  index: { readonly file: string; readonly sha256: string },
): Promise<void> {
  const manifestPath = join(directory, MANIFEST_FILE);
  const compiled: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  if (!isRecord(compiled)) throw new Error(`${manifestPath} is not a compiled bundle`);
  const { compiler } = compiled;
  if (compiler === null) return;
  if (!isRecord(compiler)) throw new Error(`${manifestPath} has no compiler section`);
  await writeFile(
    manifestPath,
    `${JSON.stringify({ ...compiled, compiler: { ...compiler, [field]: index } }, null, 2)}\n`,
  );
}

export async function attachLibraryBake(directory: string, pinPath: string): Promise<void> {
  const pin = decodedOrThrow(
    decode(LibraryBakePin, JSON.parse(await readFile(pinPath, "utf8"))),
    pinPath,
  );
  await attachCompilerPin(directory, "libraryBake", pin.index);
}

export async function attachLibraryConnectors(directory: string, pinPath: string): Promise<void> {
  const pin = decodedOrThrow(
    decode(LibraryConnectorsPin, JSON.parse(await readFile(pinPath, "utf8"))),
    pinPath,
  );
  await attachCompilerPin(directory, "libraryConnectors", pin.index);
}

export async function attachShadowLibrary(directory: string, pinPath: string): Promise<void> {
  const pin = decodedOrThrow(
    decode(ShadowLibraryPin, JSON.parse(await readFile(pinPath, "utf8"))),
    pinPath,
  );
  await attachCompilerPin(directory, "shadowLibrary", pin.index);
}

export async function attachLibraryFiles(
  directory: string,
  listing: LibraryFilesFile,
): Promise<void> {
  const manifestPath = join(directory, MANIFEST_FILE);
  const compiled: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  if (!isRecord(compiled)) throw new Error(`${manifestPath} is not a compiled bundle`);
  const { compiler } = compiled;
  if (compiler === null) return;
  if (!isRecord(compiler)) throw new Error(`${manifestPath} has no compiler section`);
  const bytes = JSON.stringify(listing);
  await writeFile(join(directory, LIBRARY_FILES_FILE), bytes);
  const libraryFiles: LibraryFilesRef = { file: LIBRARY_FILES_FILE, sha256: sha256(bytes) };
  await writeFile(
    manifestPath,
    `${JSON.stringify({ ...compiled, compiler: { ...compiler, libraryFiles } }, null, 2)}\n`,
  );
}

export async function attachCrosswalk(directory: string, crosswalk: unknown): Promise<void> {
  const manifestPath = join(directory, MANIFEST_FILE);
  const compiled: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  if (typeof compiled !== "object" || compiled === null) {
    throw new Error(`${manifestPath} is not a compiled bundle`);
  }
  await writeFile(join(directory, CROSSWALK_FILE), JSON.stringify(crosswalk));
  await writeFile(
    manifestPath,
    `${JSON.stringify({ ...compiled, crosswalk: { file: CROSSWALK_FILE } }, null, 2)}\n`,
  );
}

async function attachSearchFile(
  directory: string,
  entry: "libraryParts" | "omrSets" | "realSetInputs",
  file: string,
  contents: unknown,
): Promise<void> {
  const manifestPath = join(directory, MANIFEST_FILE);
  const compiled: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  if (!isRecord(compiled)) throw new Error(`${manifestPath} is not a compiled bundle`);
  await writeFile(join(directory, file), JSON.stringify(contents));
  await writeFile(manifestPath, `${JSON.stringify({ ...compiled, [entry]: { file } }, null, 2)}\n`);
}

export function attachLibraryParts(directory: string, libraryParts: unknown): Promise<void> {
  return attachSearchFile(directory, "libraryParts", LIBRARY_PARTS_FILE, libraryParts);
}

export function attachOmrSets(directory: string, omrSets: unknown): Promise<void> {
  return attachSearchFile(directory, "omrSets", OMR_SETS_FILE, omrSets);
}

export function attachRealSetInputs(directory: string, realSetInputs: unknown): Promise<void> {
  return attachSearchFile(directory, "realSetInputs", REAL_SET_INPUTS_FILE, realSetInputs);
}

export async function attachOmrErrata(directory: string, errata: OmrErrata): Promise<void> {
  const files: Record<string, ModelErratum[]> = {};
  const models: Record<string, string> = {};
  for (const { sha256: pinned, model, line, from, to, evidence } of errata.errata) {
    (files[pinned] ??= []).push({ line, from, to, summary: evidence.summary });
    models[pinned] = model;
  }
  const pinnedFiles: v.InferOutput<typeof PinnedOmrErrataFile> = { files, models };
  const manifestPath = join(directory, MANIFEST_FILE);
  const compiled: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  if (!isRecord(compiled)) throw new Error(`${manifestPath} is not a compiled bundle`);
  const bytes = JSON.stringify(pinnedFiles);
  await writeFile(join(directory, OMR_ERRATA_FILE), bytes);
  const ref: HashedFileRef = { file: OMR_ERRATA_FILE, sha256: sha256(bytes) };
  await writeFile(manifestPath, `${JSON.stringify({ ...compiled, omrErrata: ref }, null, 2)}\n`);
}

export async function attachElementExistence(
  directory: string,
  elementExistence: unknown,
): Promise<void> {
  const manifestPath = join(directory, MANIFEST_FILE);
  const compiled: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  if (!isRecord(compiled)) throw new Error(`${manifestPath} is not a compiled bundle`);
  const bytes = JSON.stringify(elementExistence);
  await writeFile(join(directory, ELEMENT_EXISTENCE_FILE), bytes);
  const ref: HashedFileRef = { file: ELEMENT_EXISTENCE_FILE, sha256: sha256(bytes) };
  await writeFile(
    manifestPath,
    `${JSON.stringify({ ...compiled, elementExistence: ref }, null, 2)}\n`,
  );
}

async function publishHashedJson(
  directory: string,
  schema: v.GenericSchema,
  ref: HashedFileRef,
  publish: (file: string) => Promise<Buffer>,
): Promise<void> {
  const bytes = await readFile(join(directory, ref.file));
  const digest = sha256(bytes);
  if (digest !== ref.sha256) {
    throw new Error(
      `${ref.file}: its SHA-256 is ${digest}, but the manifest references ${ref.sha256}`,
    );
  }
  decodeDeclared(schema, JSON.parse(bytes.toString("utf8")), ref.file);
  await publish(ref.file);
}

function addressedFiles(raw: unknown, renamed: ReadonlyMap<string, string>): unknown {
  return JSON.parse(
    JSON.stringify(raw, (key, value: unknown) =>
      key === "file" && typeof value === "string" ? (renamed.get(value) ?? value) : value,
    ),
  );
}

async function stampedJson(path: string, sectionVocabulary: string): Promise<unknown> {
  const raw: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!isRecord(raw)) throw new Error(`${path} is not a JSON object`);
  return { ...raw, sectionVocabulary };
}

async function stampSectionVocabulary(
  directory: string,
  indexFile: string,
  sectionVocabulary: string,
): Promise<void> {
  const indexPath = join(directory, indexFile);
  const index = decodedOrThrow(
    decode(ConnectorIndexFile, await stampedJson(indexPath, sectionVocabulary)),
    indexPath,
  );
  await writeFile(indexPath, JSON.stringify(index));
  for (const record of Object.values(index.parts)) {
    if (record === null) continue;
    const recordPath = join(dirname(indexPath), record.file);
    await writeFile(recordPath, JSON.stringify(await stampedJson(recordPath, sectionVocabulary)));
  }
}

export async function attachSectionVocabulary(
  directory: string,
  vocabularyPath: string,
): Promise<void> {
  const manifestPath = join(directory, MANIFEST_FILE);
  const compiled: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  if (!isRecord(compiled)) throw new Error(`${manifestPath} is not a compiled bundle`);
  const { compiler } = compiled;
  if (compiler === null) return;
  if (!isRecord(compiler)) throw new Error(`${manifestPath} has no compiler section`);
  const bytes = await readFile(vocabularyPath);
  await writeFile(join(directory, SECTION_VOCABULARY_FILE), bytes);
  const sectionVocabulary: SectionVocabularyRef = {
    file: SECTION_VOCABULARY_FILE,
    sha256: sha256(bytes),
  };
  const connectors = compiled["connectors"];
  if (!isRecord(connectors) || typeof connectors["file"] !== "string") {
    throw new Error(`${manifestPath} names no connectors package`);
  }
  await stampSectionVocabulary(directory, connectors["file"], sectionVocabulary.sha256);
  await writeFile(
    manifestPath,
    `${JSON.stringify({ ...compiled, compiler: { ...compiler, sectionVocabulary } }, null, 2)}\n`,
  );
}

export async function attachFlexibleDonors(directory: string, donorsPath: string): Promise<void> {
  const manifestPath = join(directory, MANIFEST_FILE);
  const compiled: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  if (!isRecord(compiled)) throw new Error(`${manifestPath} is not a compiled bundle`);
  const { compiler } = compiled;
  if (compiler === null) return;
  if (!isRecord(compiler)) throw new Error(`${manifestPath} has no compiler section`);
  const bytes = await readFile(donorsPath);
  decodedOrThrow(decode(CompilerFlexibleDonors, JSON.parse(bytes.toString("utf8"))), donorsPath);
  await writeFile(join(directory, FLEXIBLE_DONORS_BUNDLE_FILE), bytes);
  const flexibleDonors: SectionVocabularyRef = {
    file: FLEXIBLE_DONORS_BUNDLE_FILE,
    sha256: sha256(bytes),
  };
  await writeFile(
    manifestPath,
    `${JSON.stringify({ ...compiled, compiler: { ...compiler, flexibleDonors } }, null, 2)}\n`,
  );
}

export async function attachRollingDiagnostics(directory: string): Promise<void> {
  const manifestPath = join(directory, MANIFEST_FILE);
  const compiled: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  if (!isRecord(compiled)) throw new Error(`${manifestPath} is not a compiled bundle`);
  const rollingDiagnostics: RollingDiagnosticsRef = {
    file: ROLLING_DIAGNOSTICS_FILE,
    sha256: sha256(await readFile(join(directory, ROLLING_DIAGNOSTICS_FILE))),
  };
  await writeFile(
    manifestPath,
    `${JSON.stringify({ ...compiled, rollingDiagnostics }, null, 2)}\n`,
  );
}

function rollingDiagnosticsIssues(
  diagnostics: RollingDiagnosticsFile,
  served: ReadonlyMap<string, v.InferOutput<typeof GltfDocument>>,
): ReadonlyArray<string> {
  const issues: string[] = [];
  for (const [partId, document] of served) {
    const bands = document.extras.rolling?.unread ?? [];
    const rows = diagnostics.parts[partId];
    if (rows === undefined) {
      if (bands.length > 0)
        issues.push(`${partId} serves ${bands.length} unread bands but has no rows`);
    } else if (!rollingDiagnosticsFit(bands, rows)) {
      issues.push(
        `${partId}'s ${rows.length} rows don't match its ${bands.length} served unread bands index by index`,
      );
    }
  }
  for (const partId of Object.keys(diagnostics.parts)) {
    if (!served.has(partId)) issues.push(`${partId} has rows but the bundle has no such part`);
  }
  return issues;
}

async function publishMeshPacks(
  directory: string,
  manifest: v.InferOutput<typeof CompiledIndex>,
  partTable: PartTableFile,
  renamed: ReadonlyMap<string, string>,
  publish: (file: string) => Promise<Buffer>,
): Promise<ReadonlyArray<MeshPackRef>> {
  const partFiles = new Map(partTable.parts.map(({ id, file }) => [id, file]));
  const partFile = (id: string): string => {
    const file = partFiles.get(id);
    if (file === undefined) throw new Error(`${id} has no mesh in the part table`);
    return publishedName(renamed, file);
  };
  const models = await Promise.all(
    manifest.models.map(async ({ name, file }) => {
      const path = join(directory, publishedName(renamed, file));
      const { parts } = decodedOrThrow(
        decode(ModelFile, JSON.parse(await readFile(path, "utf8"))),
        file,
      );
      return { name: `model-${name}`, files: [...new Set(parts.map(partFile))] };
    }),
  );
  const packs = await meshPacks({
    catalog: manifest.catalogParts.map(({ id }) => ({
      name: `part-${id.replaceAll(/[^\w.-]/gu, "_")}`,
      files: [partFile(id)],
    })),
    models,
    read: (file) => readFile(join(directory, file)),
  });
  const refs: MeshPackRef[] = [];
  for (const { name, bytes, meshes, atStart } of packs) {
    await writeFile(join(directory, name), bytes);
    await publish(name);
    refs.push({
      file: publishedName(renamed, name),
      meshes: [...meshes],
      ...(atStart ? { atStart } : {}),
    });
  }
  return refs;
}

export async function publishBundle(
  directory: string,
  inputs: v.InferInput<typeof BundleIndex>["inputs"],
): Promise<PublishedBundle> {
  const manifestPath = join(directory, MANIFEST_FILE);
  const compiled: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  const manifest = decodeDeclared(CompiledIndex, compiled, manifestPath);
  const renamed = new Map<string, string>();
  const publish = async (file: string): Promise<Buffer> => {
    const bytes = await readFile(join(directory, file));
    const name = contentAddressedName(file, sha256(bytes));
    await rename(join(directory, file), join(directory, name));
    renamed.set(file, name);
    return bytes;
  };
  const readJson = async <const TSchema extends v.GenericSchema>(
    schema: TSchema,
    file: string,
  ): Promise<{ readonly raw: unknown; readonly value: v.InferOutput<TSchema> }> => {
    const raw: unknown = JSON.parse(await readFile(join(directory, file), "utf8"));
    return { raw, value: decodeDeclared(schema, raw, file) };
  };
  const publishJson = async (schema: v.GenericSchema, file: string): Promise<void> => {
    const { raw } = await readJson(schema, file);
    await writeFile(join(directory, file), JSON.stringify(addressedFiles(raw, renamed)));
    await publish(file);
  };
  const { value: partTable } = await readJson(PartTableFile, manifest.partTable.file);
  for (const { file } of manifest.studPrimitives) {
    decodeDeclared(GltfDocument, glbJson(await publish(file), file), file);
  }
  const servedParts = new Map<string, v.InferOutput<typeof GltfDocument>>();
  for (const { id, file } of partTable.parts) {
    servedParts.set(id, decodeDeclared(GltfDocument, glbJson(await publish(file), file), file));
  }
  for (const { glyph } of [...partTable.parts, ...manifest.models]) {
    if (glyph === undefined) continue;
    const decoded = decodePlanGlyph(await publish(glyph.file));
    if (!decoded.ok) throw new Error(`${glyph.file}: ${issueText(decoded.issues)}`);
  }
  const diagnosticsRef = manifest.rollingDiagnostics;
  if (diagnosticsRef === undefined) throw new Error(`${manifestPath} names no rolling diagnostics`);
  const diagnosticsBytes = await readFile(join(directory, diagnosticsRef.file));
  const diagnosticsIssues: string[] = [];
  if (sha256(diagnosticsBytes) !== diagnosticsRef.sha256) {
    diagnosticsIssues.push(
      `its SHA-256 is ${sha256(diagnosticsBytes)}, but the manifest references ${diagnosticsRef.sha256}`,
    );
  }
  diagnosticsIssues.push(
    ...rollingDiagnosticsIssues(
      decodeDeclared(
        RollingDiagnosticsFile,
        JSON.parse(diagnosticsBytes.toString("utf8")),
        diagnosticsRef.file,
      ),
      servedParts,
    ),
  );
  if (diagnosticsIssues.length > 0) {
    throw new Error(`${diagnosticsRef.file}: ${diagnosticsIssues.join("; ")}`);
  }
  await publish(diagnosticsRef.file);
  for (const { file } of manifest.thumbnails) {
    const { width, height } = readPngHeader(await publish(file), file);
    if (width !== THUMBNAIL_PX || height !== THUMBNAIL_PX) {
      throw new Error(`${file} is ${width}×${height}, not ${THUMBNAIL_PX}×${THUMBNAIL_PX}`);
    }
  }
  await publishJson(PartTableFile, manifest.partTable.file);
  for (const { file } of manifest.models) await publishJson(ModelFile, file);
  for (const { farMesh } of manifest.models) {
    if (farMesh) {
      decodeDeclared(
        FarMeshGltfDocument,
        glbJson(await publish(farMesh.file), farMesh.file),
        farMesh.file,
      );
    }
  }
  const listingRef = manifest.compiler?.libraryFiles;
  if (listingRef !== undefined) {
    const bytes = await readFile(join(directory, listingRef.file));
    const digest = sha256(bytes);
    if (digest !== listingRef.sha256) {
      throw new Error(
        `${listingRef.file}: its SHA-256 is ${digest}, but the manifest references ${listingRef.sha256}`,
      );
    }
    const listing = decodeDeclared(
      LibraryFilesFile,
      JSON.parse(bytes.toString("utf8")),
      listingRef.file,
    );
    const { source } = manifest;
    const listed = listing.source;
    if (
      listed.repo !== source.repo ||
      listed.commit !== source.commit ||
      listed.root !== source.root
    ) {
      throw new Error(`${listingRef.file} lists another library than the bundle's source`);
    }
    await publish(listingRef.file);
  }
  const publishSectionVocabulary = async (
    ref: SectionVocabularyRef,
    connectivity: v.InferOutput<typeof ConnectorIndexFile>,
  ): Promise<void> => {
    const bytes = await readFile(join(directory, ref.file));
    const digest = sha256(bytes);
    const vocabulary = decodedOrThrow(
      decode(SectionVocabularyFile, JSON.parse(bytes.toString("utf8"))),
      ref.file,
    );
    const issues = sectionVocabularyIssues(vocabulary, connectivity);
    if (digest !== ref.sha256) {
      issues.push(`its SHA-256 is ${digest}, but the manifest references ${ref.sha256}`);
    }
    if (issues.length > 0) throw new Error(`${ref.file}: ${issues.join("; ")}`);
    await publish(ref.file);
  };
  decodeDeclared(
    CrosswalkFile,
    JSON.parse((await publish(manifest.crosswalk.file)).toString("utf8")),
    manifest.crosswalk.file,
  );
  const searchFiles = [
    [LibraryPartsFile, manifest.libraryParts],
    [OmrSetsFile, manifest.omrSets],
    [RealSetInputsFile, manifest.realSetInputs],
  ] as const;
  for (const [schema, ref] of searchFiles) {
    if (ref === undefined) continue;
    decodeDeclared(schema, JSON.parse((await publish(ref.file)).toString("utf8")), ref.file);
  }
  if (manifest.elementExistence !== undefined) {
    await publishHashedJson(directory, ElementExistenceFile, manifest.elementExistence, publish);
  }
  if (manifest.omrErrata !== undefined) {
    await publishHashedJson(directory, PinnedOmrErrataFile, manifest.omrErrata, publish);
  }
  for (const { shape } of manifest.catalogParts) await publishJson(PartShape, shape.file);
  const catalogContents = await Promise.all(
    manifest.catalogParts
      .flatMap(({ shape, glyph }) => (glyph === undefined ? [shape] : [shape, glyph]))
      .map(async ({ file }) => {
        const name = publishedName(renamed, file);
        return [name, await readFile(join(directory, name))] as const;
      }),
  );
  await writeFile(
    join(directory, CATALOG_PACK_FILE),
    gzipSync(encodeCatalogPack(catalogContents), { level: zlib.Z_BEST_COMPRESSION }),
  );
  await publish(CATALOG_PACK_FILE);
  const meshPackRefs = await publishMeshPacks(directory, manifest, partTable, renamed, publish);
  const packages: ReadonlyArray<readonly [ConnectorPackage, string]> = [
    ["connectors", manifest.connectors.file],
    ["connectivity", manifest.connectivity.file],
  ];
  const indexes = new Map<ConnectorPackage, v.InferOutput<typeof ConnectorIndexFile>>();
  const packs = new Map<ConnectorPackage, string>();
  for (const [expected, file] of packages) {
    const { raw: rawIndex, value: index } = await readJson(ConnectorIndexFile, file);
    indexes.set(expected, index);
    const records = new Map<string, v.InferOutput<typeof ConnectorRecordFile>>();
    const packed = new Map<string, unknown>();
    for (const [partId, record] of Object.entries(index.parts)) {
      if (record === null) continue;
      const { raw, value } = await readJson(ConnectorRecordFile, record.file);
      records.set(partId, value);
      await publish(record.file);
      packed.set(publishedName(renamed, record.file), raw);
    }
    const issues = connectorPackageIssues(
      expected,
      index,
      records,
      manifest.compiler?.sectionVocabulary.sha256 ?? null,
    );
    if (issues.length > 0) throw new Error(`${file}: ${issues.join("; ")}`);
    await publishJson(ConnectorIndexFile, file);
    packed.set(publishedName(renamed, file), addressedFiles(rawIndex, renamed));
    const pack = connectorPackFile(expected);
    const contents: ConnectorPackFile = { package: expected, files: Object.fromEntries(packed) };
    await writeFile(join(directory, pack), JSON.stringify(contents));
    await publish(pack);
    packs.set(expected, publishedName(renamed, pack));
  }
  const connectivity = indexes.get("connectivity");
  if (manifest.compiler !== null && connectivity !== undefined) {
    await publishSectionVocabulary(manifest.compiler.sectionVocabulary, connectivity);
  }
  if (manifest.compiler?.flexibleDonors !== undefined) {
    const ref = manifest.compiler.flexibleDonors;
    const bytes = await readFile(join(directory, ref.file));
    decodedOrThrow(decode(CompilerFlexibleDonors, JSON.parse(bytes.toString("utf8"))), ref.file);
    const digest = sha256(bytes);
    if (digest !== ref.sha256) {
      throw new Error(
        `${ref.file}: its SHA-256 is ${digest}, but the manifest references ${ref.sha256}`,
      );
    }
    await publish(ref.file);
  }
  await publishJson(CreditTableFile, manifest.creditTable.file);
  const published = new Set(renamed.values());
  const unreferenced = (await bundleFiles(directory)).filter(
    (name) => name !== MANIFEST_FILE && !published.has(name),
  );
  if (unreferenced.length > 0) {
    throw new Error(`${directory} has files the manifest does not reference: ${unreferenced}`);
  }
  const addressed = addressedFiles(compiled, renamed);
  if (!isRecord(addressed)) throw new Error(`${manifestPath} is not a bundle index`);
  const connectorPacks: ConnectorPacks = {
    connectivity: { file: requiredPack(packs, "connectivity") },
    connectors: { file: requiredPack(packs, "connectors") },
  };
  const catalogPack = { file: publishedName(renamed, CATALOG_PACK_FILE) };
  const body = { ...addressed, connectorPacks, catalogPack, meshPacks: meshPackRefs, inputs };
  const bundleVersion = sha256(JSON.stringify(body)).slice(0, CONTENT_HASH_HEX_DIGITS);
  const publishedManifest = { bundleVersion, ...body };
  decodeDeclared(BundleIndex, publishedManifest, manifestPath);
  await writeFile(manifestPath, `${JSON.stringify(publishedManifest, null, 2)}\n`);
  return { bundleVersion, files: published.size };
}
