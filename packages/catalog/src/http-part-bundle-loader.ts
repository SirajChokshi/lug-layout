import { AssetResponseError } from "./asset-response-error.ts";
import { retryAfterMs } from "./asset-retry.ts";
import { BundlePartUnloaded } from "./part-library-failures.ts";
import {
  ConnectorRecords,
  packedConnectorJson,
  type ConnectorIndexPaths,
  type ConnectorLoad,
  type PackageAttribution,
  type PartConnectors,
  type ReadJson,
} from "./connector-records.ts";
import {
  BundleIndex,
  CreditTableFile,
  CrosswalkFile,
  decodeCatalogPack,
  ElementExistenceFile,
  PinnedOmrErrataFile,
  LibraryPartsFile,
  OmrSetsFile,
  RealSetInputsFile,
  ModelFile,
  type ModelFileUndrawn,
  PartShape,
  PartTableFile,
  RollingDiagnosticsFile,
  CompilerFlexibleDonors,
  SectionVocabularyFile,
  type BundleCredit,
  type BundleLod,
  type BundleManifest,
  type CatalogPackFiles,
  type CatalogPart,
  type HashedFileRef,
  type LibraryFilesRef,
  type ManifestPart,
  type StudRecord,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { inject, injectable } from "inversify";
import type * as v from "valibot";
import { crosswalkMaps } from "./crosswalk.ts";
import { importTrackContext } from "./import-track-context.ts";
import { NO_SEAT_OFFSET } from "./part-bundle.ts";
import { modelPartCells, packedSurfaces } from "./model-part-cells.ts";
import { PartBundleUnreachable } from "./part-bundle-unreachable.ts";
import {
  parseFarMeshGlb,
  parseGlb,
  parseMeshGlb,
  readInheritColorMesh,
  readPartMesh,
  readUint32Array,
} from "./glb.ts";
import type {
  BricklinkPartCandidates,
  CompiledPartGlb,
  CatalogCrosswalk,
  FetchPriority,
  IAssetFetcher,
  ImportContext,
  IPartBundleLoader,
  ModelBundle,
  ModelCells,
  PartModel,
  PartModelLattice,
  ModelFarMesh,
  ModelRecord,
  UndrawnParts,
  PartAsset,
  PartMesh,
  PartShapeRecord,
  PartBundle,
  PartFilter,
  PinnedSectionVocabulary,
  StudPrimitiveAsset,
} from "./part-bundle.ts";
import { FetchPool, type FetchLane, type FetchPoolPolicy } from "./fetch-pool.ts";
import { MeshPacks } from "./mesh-packs.ts";
import type { ILinkProgress } from "./link-progress/link-progress.ts";
import { markedBody, silenceBounded } from "./link-progress/silence-watch.ts";
import {
  ASSET_FETCHER,
  BUNDLE_BASE_URL,
  BUNDLE_MANIFEST_FILE,
  FETCH_POOL_POLICY,
  LINK_PROGRESS,
} from "./tokens.ts";

const MATRIX_FLOATS = 12;
const COMPILED_PART_ROLE = "model";
const HEX_RADIX = 16;
const BYTE_HEX_DIGITS = 2;

interface PinnedSectionVocabularyFile {
  readonly sha256: string;
  readonly file: SectionVocabularyFile;
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...digest]
    .map((byte) => byte.toString(HEX_RADIX).padStart(BYTE_HEX_DIGITS, "0"))
    .join("");
}
const FAR_LOD: BundleLod = "far";

function modelLattice(lattice: ModelFile["lattice"]): PartModelLattice | null {
  if (lattice === null) return null;
  const [phaseX, phaseZ] = lattice.phase;
  return {
    phaseX,
    phaseZ,
    aabbMin: lattice.aabb.min,
    aabbMax: lattice.aabb.max,
    framed: lattice.framed === true,
    seatOffset: lattice.seatOffset ?? NO_SEAT_OFFSET,
  };
}

function modelCells(cells: ModelFile["cover"]["cells"], label: string): ModelCells | null {
  if (cells === null) return null;
  const [originX, originZ] = cells.origin;
  const [width, depth] = cells.size;
  return {
    originX,
    originZ,
    width,
    depth,
    restY: cells.bottomY,
    footprint: Uint32Array.from(cells.footprint),
    flat: Uint32Array.from(cells.flat),
    unenclosed: Uint32Array.from(cells.unenclosed),
    columnBottom: Int16Array.from(cells.columnBottom),
    columnTop: Int16Array.from(cells.columnTop),
    footing: {
      instance: Uint32Array.from(cells.footing.instance),
      cell: Uint32Array.from(cells.footing.cell),
    },
    partCells: cells.partCells
      ? modelPartCells(
          cells.partCells.cell,
          cells.partCells.instance,
          cells.partCells.boxes,
          width * depth,
          label,
          packedSurfaces(cells.partCells, width),
          cells.partCells.aims ?? [],
        )
      : null,
    fieldStuds: cells.fieldStuds,
    ...(cells.unseatable === undefined ? {} : { unseatable: cells.unseatable }),
  };
}

function connectorIndexPaths(
  lod: BundleLod,
  index: Pick<BundleIndex, "connectors" | "connectivity">,
): ConnectorIndexPaths {
  return {
    connectivity: `${lod}/${index.connectivity.file}`,
    connectors: `${lod}/${index.connectors.file}`,
  };
}

function connectorPackPaths(
  lod: BundleLod,
  { connectorPacks }: Pick<BundleIndex, "connectorPacks">,
): ConnectorIndexPaths | null {
  return connectorPacks === undefined
    ? null
    : {
        connectivity: `${lod}/${connectorPacks.connectivity.file}`,
        connectors: `${lod}/${connectorPacks.connectors.file}`,
      };
}

const utf8 = new TextDecoder();

async function gunzipped(bytes: ArrayBuffer, path: string): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  try {
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch (error) {
    throw new Error(`${path} isn't a whole gzip-compressed catalog pack`, { cause: error });
  }
}

function joined(chunks: ReadonlyArray<Uint8Array>, length: number): ArrayBuffer {
  const only = chunks.length === 1 ? chunks[0] : undefined;
  if (
    only?.buffer instanceof ArrayBuffer &&
    only.byteOffset === 0 &&
    only.byteLength === only.buffer.byteLength
  ) {
    return only.buffer;
  }
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body.buffer;
}

async function download(
  url: string,
  signal: AbortSignal,
  link: ILinkProgress,
): Promise<ArrayBuffer> {
  const response = await fetch(url, { signal });
  link.markProgress();
  if (!response.ok) {
    throw new AssetResponseError(url, response.status, retryAfterMs(response.headers));
  }
  if (response.body === null) return new ArrayBuffer(0);
  const { chunks, length } = await markedBody(response.body, link);
  return joined(chunks, length);
}

@injectable()
export class HttpAssetFetcher implements IAssetFetcher {
  constructor(
    @inject(BUNDLE_BASE_URL) private readonly baseUrl: string,
    @inject(LINK_PROGRESS) private readonly link: ILinkProgress,
  ) {}

  bytes(path: string): Promise<ArrayBuffer> {
    return this.get(path);
  }

  async text(path: string): Promise<string> {
    return utf8.decode(await this.get(path));
  }

  private get(path: string): Promise<ArrayBuffer> {
    const url = `${this.baseUrl.replace(/\/$/u, "")}/${path}`;
    return silenceBounded(url, this.link, (signal) => download(url, signal, this.link));
  }
}

function bundleRelative(lod: BundleLod, ref: LibraryFilesRef | undefined): LibraryFilesRef | null {
  return ref === undefined ? null : { file: `${lod}/${ref.file}`, sha256: ref.sha256 };
}

async function reaching<T>(path: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    throw new PartBundleUnreachable(`The part bundle is unreachable: ${path} failed: ${cause}`, {
      cause: error,
    });
  }
}

async function unpackedFiles(packed: ArrayBuffer, path: string): Promise<CatalogPackFiles> {
  return decodedOrThrow(decodeCatalogPack(await gunzipped(packed, path)), path);
}

@injectable()
export class HttpPartBundleLoader implements IPartBundleLoader {
  private readonly indices = new Map<BundleLod, Promise<BundleIndex>>();
  private readonly manifests = new Map<BundleLod, Promise<BundleManifest>>();
  private readonly meshes = new Map<string, Promise<PartMesh>>();
  private readonly meshPacks = new Map<BundleLod, MeshPacks>();
  private readonly unpackingPriorities = new Map<string, FetchPriority>();
  private readonly partAssets = new Map<string, Promise<PartAsset>>();
  private readonly studPrimitiveAssets = new Map<
    BundleLod,
    Promise<ReadonlyArray<StudPrimitiveAsset>>
  >();
  private readonly crosswalks = new Map<BundleLod, Promise<CrosswalkFile>>();
  private readonly crosswalkMaps = new Map<BundleLod, Promise<CatalogCrosswalk>>();
  private readonly omrSetFiles = new Map<BundleLod, Promise<OmrSetsFile | null>>();
  private readonly realSetInputFiles = new Map<BundleLod, Promise<RealSetInputsFile | null>>();
  private readonly omrErrataFiles = new Map<BundleLod, Promise<PinnedOmrErrataFile | null>>();
  private readonly elementExistenceFiles = new Map<
    BundleLod,
    Promise<ElementExistenceFile | null>
  >();
  private readonly rollingDiagnosticsFiles = new Map<
    BundleLod,
    Promise<RollingDiagnosticsFile | null>
  >();
  private readonly connectorRecords = new Map<BundleLod, Promise<ConnectorRecords>>();
  private readonly partConnectorReads = new Map<string, Promise<ConnectorLoad>>();
  private readonly sectionVocabularies = new Map<
    BundleLod,
    Promise<PinnedSectionVocabularyFile | null>
  >();
  private readonly flexibleDonorTables = new Map<
    BundleLod,
    Promise<CompilerFlexibleDonors | null>
  >();
  private readonly pool: FetchPool;

  constructor(
    @inject(ASSET_FETCHER) private readonly fetcher: IAssetFetcher,
    @inject(BUNDLE_MANIFEST_FILE) private readonly manifestFile: string,
    @inject(FETCH_POOL_POLICY) poolPolicy: FetchPoolPolicy,
  ) {
    this.pool = new FetchPool(poolPolicy);
  }

  loadManifestFile(): Promise<string> {
    return Promise.resolve(this.manifestFile);
  }

  private async manifestIndex(lod: BundleLod): Promise<v.InferOutput<typeof BundleIndex>> {
    const path = `${lod}/${this.manifestFile}`;
    return reaching(path, () => this.json(BundleIndex, path));
  }

  private startBytes(path: string): Promise<ArrayBuffer> {
    return reaching(path, () => this.bytes(path, "structural"));
  }

  private bytes(path: string, lane: FetchLane): Promise<ArrayBuffer> {
    return this.pool.run(path, () => this.fetcher.bytes(path), lane);
  }

  private text(path: string): Promise<string> {
    return this.pool.run(path, () => this.fetcher.text(path), "structural");
  }

  private async json<const TSchema extends v.GenericSchema>(
    schema: TSchema,
    path: string,
  ): Promise<v.InferOutput<TSchema>> {
    return decodedOrThrow(decode(schema, JSON.parse(await this.text(path))), path);
  }

  private cached<K, T>(cache: Map<K, Promise<T>>, key: K, load: () => Promise<T>): Promise<T> {
    const existing = cache.get(key);
    if (existing) return existing;
    const loading = load();
    cache.set(key, loading);
    loading.catch(() => {
      if (cache.get(key) === loading) cache.delete(key);
    });
    return loading;
  }

  loadIndex(lod: BundleLod): Promise<BundleIndex> {
    return this.cached(this.indices, lod, async () => {
      const index = await this.manifestIndex(lod);
      this.meshPacks.set(lod, this.meshPacksOf(lod, index));
      return index;
    });
  }

  private meshPacksOf(lod: BundleLod, { meshPacks }: BundleIndex): MeshPacks {
    return new MeshPacks(meshPacks ?? [], {
      fetch: (file, priority) => this.packedFiles(`${lod}/${file}`, priority),
      setPriority: (file, priority) => this.pool.setPriority(`${lod}/${file}`, priority),
    });
  }

  private async packedFiles(path: string, lane: FetchLane): Promise<CatalogPackFiles> {
    return unpackedFiles(await this.bytes(path, lane), path);
  }

  async loadStudPrimitives(lod: BundleLod): Promise<ReadonlyArray<StudPrimitiveAsset>> {
    return this.studPrimitives(lod, await this.loadIndex(lod));
  }

  async loadPartShapes(
    lod: BundleLod,
    parts: ReadonlyArray<CatalogPart>,
  ): Promise<ReadonlyArray<PartShapeRecord>> {
    const index = await this.loadIndex(lod);
    this.meshPacks.get(lod)?.openAtStart();
    const read = await this.catalogFiles(lod, index.catalogPack);
    const names = studPrimitiveNamesOf(index);
    return Promise.all(
      parts.map(async (part) => {
        const [shapeBytes, glyph] = await Promise.all([
          read(part.shape.file),
          part.glyph && read(part.glyph.file),
        ]);
        const path = `${lod}/${part.shape.file}`;
        const shape = decodedOrThrow(decode(PartShape, JSON.parse(utf8.decode(shapeBytes))), path);
        return {
          ...shapeRecord(shape, names),
          ...(glyph ? { glyph } : {}),
          ...(part.movedFrom ? { movedFrom: part.movedFrom } : {}),
        };
      }),
    );
  }

  private async catalogFiles(
    lod: BundleLod,
    pack: BundleIndex["catalogPack"],
  ): Promise<(file: string) => Promise<Uint8Array<ArrayBuffer>>> {
    if (pack === undefined) {
      return async (file) => new Uint8Array(await this.startBytes(`${lod}/${file}`));
    }
    const path = `${lod}/${pack.file}`;
    const files = await unpackedFiles(await this.startBytes(path), path);
    return async (file) => {
      const packed = files.get(file);
      if (packed === undefined) throw new Error(`${path} doesn't hold ${file}`);
      return packed.slice();
    };
  }

  async loadModelRecord(lod: BundleLod, name: string): Promise<ModelRecord> {
    const index = await this.loadIndex(lod);
    const entry = index.models.find((model) => model.name === name);
    if (!entry) throw new Error(`model "${name}" is not in the bundle`);
    const [file, glyph] = await Promise.all([
      this.json(ModelFile, `${lod}/${entry.file}`),
      this.glyph(lod, entry.glyph),
    ]);
    const names = studPrimitiveNamesOf(index);
    return {
      entry,
      model: { ...partModel(file), ...glyph },
      parts: file.shapes.map((shape) => shapeRecord(shape, names)),
      identification: file.authoredIdentification ?? null,
      undrawnSource: file.undrawnSource ?? null,
      undrawn: file.undrawn === undefined ? null : undrawnParts(file.undrawn, file.name),
    };
  }

  private async glyph(
    lod: BundleLod,
    ref: { readonly file: string } | undefined,
  ): Promise<{ readonly glyph?: Uint8Array }> {
    if (ref === undefined) return {};
    return { glyph: new Uint8Array(await this.bytes(`${lod}/${ref.file}`, "structural")) };
  }

  loadPartMesh(lod: BundleLod, file: string, priority: FetchPriority): Promise<PartMesh> {
    const path = `${lod}/${file}`;
    return this.cached(this.meshes, path, async () => {
      const packs = this.meshPacks.get(lod);
      this.unpackingPriorities.set(path, priority);
      const packed = packs === undefined ? null : await packs.mesh(file, priority);
      const latestPriority = this.unpackingPriorities.get(path) ?? priority;
      this.unpackingPriorities.delete(path);
      if (packed !== null) return readPartMesh(parseMeshGlb(packed.buffer, file), file);
      return readPartMesh(parseGlb(await this.bytes(path, latestPriority), file), file);
    });
  }

  setPartMeshPriority(lod: BundleLod, file: string, priority: FetchPriority): void {
    const path = `${lod}/${file}`;
    if (this.unpackingPriorities.has(path)) this.unpackingPriorities.set(path, priority);
    this.pool.setPriority(path, priority);
    this.meshPacks.get(lod)?.setPriority(file, priority);
  }

  async loadFarModelMesh(name: string, priority: FetchPriority): Promise<PartMesh | null> {
    const index = await this.loadIndex(FAR_LOD);
    const farMesh = index.models.find((model) => model.name === name)?.farMesh;
    if (!farMesh) return null;
    return (await this.farMesh(`${FAR_LOD}/${farMesh.file}`, priority)).mesh;
  }

  async loadPartFiles(lod: BundleLod): Promise<ReadonlyMap<string, string>> {
    const index = await this.loadIndex(lod);
    this.meshPacks.get(lod)?.openAtStart();
    const { parts } = await this.json(PartTableFile, `${lod}/${index.partTable.file}`);
    return new Map(parts.map((part) => [part.id, part.file]));
  }

  private async manifest(lod: BundleLod): Promise<BundleManifest> {
    const index = await this.loadIndex(lod);
    const [{ parts }, { credits }] = await Promise.all([
      this.json(PartTableFile, `${lod}/${index.partTable.file}`),
      this.json(CreditTableFile, `${lod}/${index.creditTable.file}`),
    ]);
    return { ...index, parts, credits };
  }

  loadManifest(lod: BundleLod): Promise<BundleManifest> {
    return this.cached(this.manifests, lod, () => this.manifest(lod));
  }

  private studPrimitives(
    lod: BundleLod,
    manifest: Pick<BundleIndex, "studPrimitives">,
  ): Promise<ReadonlyArray<StudPrimitiveAsset>> {
    const cached = this.studPrimitiveAssets.get(lod);
    if (cached) return cached;
    const loading = Promise.all(
      manifest.studPrimitives.map(async (primitive): Promise<StudPrimitiveAsset> => {
        const glb = parseGlb(await this.startBytes(`${lod}/${primitive.file}`), primitive.file);
        return { mesh: readInheritColorMesh(glb, primitive.name) };
      }),
    );
    this.studPrimitiveAssets.set(lod, loading);
    loading.catch(() => this.studPrimitiveAssets.delete(lod));
    return loading;
  }

  private partAsset(
    lod: BundleLod,
    part: ManifestPart,
    studPrimitiveNames: ReadonlyArray<string>,
  ): Promise<PartAsset> {
    const key = `${lod}/${part.file}`;
    const cached = this.partAssets.get(key);
    if (cached) return cached;
    const loading = this.bytes(key, "high").then(
      (bytes) => toPartAsset(part, bytes, studPrimitiveNames),
      (cause: unknown) => {
        throw new BundlePartUnloaded(part.id, part.title, cause);
      },
    );
    this.partAssets.set(key, loading);
    loading.catch(() => this.partAssets.delete(key));
    return loading;
  }

  private async bundle(
    lod: BundleLod,
    manifest: BundleManifest,
    parts: ReadonlyArray<ManifestPart>,
  ): Promise<PartBundle> {
    const studPrimitiveNames = manifest.studPrimitives.map((primitive) => primitive.name);
    const [studPrimitives, assets] = await Promise.all([
      this.studPrimitives(lod, manifest),
      Promise.all(parts.map((part) => this.partAsset(lod, part, studPrimitiveNames))),
    ]);
    return {
      bundleVersion: manifest.bundleVersion,
      parts: assets,
      studPrimitives,
      colors: manifest.colors,
      credits: manifest.credits,
      models: manifest.models,
      trackCatalog: manifest.trackCatalog,
      trackBrushes: manifest.trackBrushes,
      trackShapes: manifest.trackShapes,
      tablePlane: manifest.tablePlane,
    };
  }

  private sectionVocabularyFile(lod: BundleLod): Promise<PinnedSectionVocabularyFile | null> {
    return this.cached(this.sectionVocabularies, lod, async () => {
      const { compiler } = await this.loadIndex(lod);
      if (!compiler) return null;
      const { file, sha256 } = compiler.sectionVocabulary;
      const path = `${lod}/${file}`;
      const bytes = await this.bytes(path, "structural");
      const digest = await sha256Hex(bytes);
      if (digest !== sha256) {
        throw new Error(`${path} has SHA-256 ${digest}, but the manifest references ${sha256}`);
      }
      const text = new TextDecoder().decode(bytes);
      return {
        sha256,
        file: decodedOrThrow(decode(SectionVocabularyFile, JSON.parse(text)), path),
      };
    });
  }

  private flexibleDonorsFile(lod: BundleLod): Promise<CompilerFlexibleDonors | null> {
    let pinned = this.flexibleDonorTables.get(lod);
    if (pinned === undefined) {
      pinned = this.loadIndex(lod).then(async ({ compiler }) => {
        if (!compiler?.flexibleDonors) return null;
        const { file, sha256 } = compiler.flexibleDonors;
        const path = `${lod}/${file}`;
        const bytes = await this.bytes(path, "structural");
        const digest = await sha256Hex(bytes);
        if (digest !== sha256) {
          throw new Error(`${path} has SHA-256 ${digest}, but the manifest references ${sha256}`);
        }
        return decodedOrThrow(
          decode(CompilerFlexibleDonors, JSON.parse(new TextDecoder().decode(bytes))),
          path,
        );
      });
      this.flexibleDonorTables.set(lod, pinned);
    }
    return pinned;
  }

  async loadSectionVocabularyAttribution(lod: BundleLod): Promise<PackageAttribution | null> {
    const pinned = await this.sectionVocabularyFile(lod);
    return pinned && { licenses: [pinned.file.license], attribution: pinned.file.attribution };
  }

  private async pinnedSectionVocabulary(lod: BundleLod): Promise<PinnedSectionVocabulary> {
    const pinned = await this.sectionVocabularyFile(lod);
    if (!pinned) throw new Error(`the ${lod} bundle ships no compiler, so no section vocabulary`);
    const { sizes, lengths } = pinned.file;
    return { sha256: pinned.sha256, vocabulary: { sizes, lengths } };
  }

  async importContext(lod: BundleLod): Promise<ImportContext> {
    const manifest = await this.loadManifest(lod);
    if (!manifest.compiler) throw new Error(`bundle ${manifest.bundleVersion} ships no compiler`);
    const [sectionVocabulary, omrErrata] = await Promise.all([
      this.pinnedSectionVocabulary(lod),
      this.loadOmrErrata(lod),
    ]);
    const flexibleDonors = await this.flexibleDonorsFile(lod);
    return {
      bundleVersion: manifest.bundleVersion,
      source: manifest.source,
      connectorIndexes: connectorIndexPaths(lod, manifest),
      connectorPacks: connectorPackPaths(lod, manifest),
      unofficialAllowlist: manifest.compiler.unofficialAllowlist,
      studPrimitiveNames: manifest.studPrimitives.map((primitive) => primitive.name),
      primitives: manifest.compiler.primitives ?? null,
      sectionVocabulary,
      flexibleDonors,
      cavityProbe: manifest.compiler.cavityProbe,
      partIds: manifest.parts.map((part) => part.id),
      ldconfigCodes: manifest.colors.map((color) => color.code),
      compilerColors: manifest.colors.map(({ code, rgb, alpha }) => ({ code, rgb, alpha })),
      tableDepthLdu: manifest.tablePlane.depthBelowTopLdu,
      vehicles: manifest.compiler.vehicles ?? null,
      track: importTrackContext(manifest),
      libraryBake: manifest.compiler.libraryBake ?? null,
      libraryConnectors: manifest.compiler.libraryConnectors ?? null,
      shadowLibrary: manifest.compiler.shadowLibrary ?? null,
      libraryFiles: bundleRelative(lod, manifest.compiler.libraryFiles),
      omrErrata,
    };
  }

  private records(lod: BundleLod): Promise<ConnectorRecords> {
    return this.cached(this.connectorRecords, lod, async () => {
      const index = await this.loadIndex(lod);
      return new ConnectorRecords(
        this.connectorJson(connectorPackPaths(lod, index)),
        connectorIndexPaths(lod, index),
        index.compiler?.sectionVocabulary.sha256 ?? null,
      );
    });
  }

  private connectorJson(packs: ConnectorIndexPaths | null): ReadJson {
    const read: ReadJson = async (path) => JSON.parse(await this.text(path));
    return packs === null ? read : packedConnectorJson(read, packs);
  }

  async prefetchPartConnectors(lod: BundleLod): Promise<void> {
    await (await this.records(lod)).prepare();
  }

  async loadPartConnectors(lod: BundleLod, partId: string): Promise<PartConnectors | null> {
    return (await this.records(lod)).load(partId);
  }

  readPartConnectors(lod: BundleLod, partId: string): Promise<ConnectorLoad> {
    return this.cached(this.partConnectorReads, `${lod}/${partId}`, async () =>
      (await this.records(lod)).read(partId),
    );
  }

  async loadConnectivityAttribution(lod: BundleLod): Promise<PackageAttribution> {
    return (await this.records(lod)).connectivityAttribution();
  }

  async loadPartSet(
    lod: BundleLod,
    partIds: ReadonlyArray<string>,
    compiled: ReadonlyArray<CompiledPartGlb>,
  ): Promise<PartBundle> {
    const manifest = await this.loadManifest(lod);
    const manifestParts = new Map(manifest.parts.map((part) => [part.id, part]));
    const compiledParts = new Map(compiled.map((part) => [part.partId, part.glb]));
    const studPrimitiveNames = manifest.studPrimitives.map((primitive) => primitive.name);
    const compiledCredits: BundleCredit[] = [];
    const [studPrimitives, assets] = await Promise.all([
      this.studPrimitives(lod, manifest),
      Promise.all(
        partIds.map(async (id): Promise<PartAsset> => {
          const glb = compiledParts.get(id);
          if (glb) {
            const asset = compiledPartAsset(id, glb, studPrimitiveNames);
            compiledCredits.push(...asset.credits);
            return asset.part;
          }
          const part = manifestParts.get(id);
          if (!part) throw new Error(`part ${id} is neither in the bundle nor compiled`);
          return this.partAsset(lod, part, studPrimitiveNames);
        }),
      ),
    ]);
    return {
      bundleVersion: manifest.bundleVersion,
      parts: assets,
      studPrimitives,
      colors: manifest.colors,
      credits: [...manifest.credits, ...compiledCredits],
      models: manifest.models,
      trackCatalog: manifest.trackCatalog,
      trackBrushes: manifest.trackBrushes,
      trackShapes: manifest.trackShapes,
      tablePlane: manifest.tablePlane,
    };
  }

  async load(lod: BundleLod, include: PartFilter): Promise<PartBundle> {
    const manifest = await this.loadManifest(lod);
    return this.bundle(lod, manifest, manifest.parts.filter(include));
  }

  private crosswalkFile(lod: BundleLod): Promise<CrosswalkFile> {
    const cached = this.crosswalks.get(lod);
    if (cached) return cached;
    const loading = this.loadManifest(lod).then(async ({ crosswalk }) =>
      decodedOrThrow(
        decode(CrosswalkFile, JSON.parse(await this.text(`${lod}/${crosswalk.file}`))),
        `${lod}/${crosswalk.file}`,
      ),
    );
    this.crosswalks.set(lod, loading);
    loading.catch(() => this.crosswalks.delete(lod));
    return loading;
  }

  async loadLibraryParts(lod: BundleLod): Promise<LibraryPartsFile | null> {
    const { libraryParts } = await this.loadIndex(lod);
    if (libraryParts === undefined) return null;
    return this.json(LibraryPartsFile, `${lod}/${libraryParts.file}`);
  }

  loadOmrSets(lod: BundleLod): Promise<OmrSetsFile | null> {
    return this.cached(this.omrSetFiles, lod, async () => {
      const { omrSets } = await this.loadIndex(lod);
      if (omrSets === undefined) return null;
      return this.json(OmrSetsFile, `${lod}/${omrSets.file}`);
    });
  }

  loadRealSetInputs(lod: BundleLod): Promise<RealSetInputsFile | null> {
    return this.cached(this.realSetInputFiles, lod, async () => {
      const { realSetInputs } = await this.loadIndex(lod);
      if (realSetInputs === undefined) return null;
      return this.json(RealSetInputsFile, `${lod}/${realSetInputs.file}`);
    });
  }

  loadRollingDiagnostics(lod: BundleLod): Promise<RollingDiagnosticsFile | null> {
    return this.cached(this.rollingDiagnosticsFiles, lod, async () => {
      const { rollingDiagnostics } = await this.loadIndex(lod);
      if (rollingDiagnostics === undefined) return null;
      return this.hashedJson(RollingDiagnosticsFile, lod, rollingDiagnostics);
    });
  }

  loadElementExistence(lod: BundleLod): Promise<ElementExistenceFile | null> {
    return this.cached(this.elementExistenceFiles, lod, async () => {
      const { elementExistence } = await this.loadIndex(lod);
      if (elementExistence === undefined) return null;
      return this.hashedJson(ElementExistenceFile, lod, elementExistence);
    });
  }

  private loadOmrErrata(lod: BundleLod): Promise<PinnedOmrErrataFile | null> {
    return this.cached(this.omrErrataFiles, lod, async () => {
      const { omrErrata } = await this.loadIndex(lod);
      if (omrErrata === undefined) return null;
      return this.hashedJson(PinnedOmrErrataFile, lod, omrErrata);
    });
  }

  private async hashedJson<const TSchema extends v.GenericSchema>(
    schema: TSchema,
    lod: BundleLod,
    ref: HashedFileRef,
  ): Promise<v.InferOutput<TSchema>> {
    const path = `${lod}/${ref.file}`;
    const bytes = await this.bytes(path, "structural");
    if ((await sha256Hex(bytes)) !== ref.sha256) {
      throw new Error(`${path} differs from the SHA-256 the manifest names`);
    }
    return decodedOrThrow(decode(schema, JSON.parse(new TextDecoder().decode(bytes))), path);
  }

  loadCrosswalk(lod: BundleLod): Promise<CatalogCrosswalk> {
    const cached = this.crosswalkMaps.get(lod);
    if (cached) return cached;
    const loading = Promise.all([this.crosswalkFile(lod), this.loadManifest(lod)]).then(
      ([file, manifest]) => crosswalkMaps(file, manifest.parts),
    );
    this.crosswalkMaps.set(lod, loading);
    loading.catch(() => this.crosswalkMaps.delete(lod));
    return loading;
  }

  async loadBricklinkParts(lod: BundleLod): Promise<BricklinkPartCandidates> {
    return (await this.crosswalkFile(lod)).bricklinkParts;
  }

  async loadBlueBrickParts(lod: BundleLod): Promise<Readonly<Record<string, string>>> {
    return (await this.crosswalkFile(lod)).bluebrickParts ?? {};
  }

  async loadModel(lod: BundleLod, name: string): Promise<ModelBundle> {
    const manifest = await this.loadManifest(lod);
    const entry = manifest.models.find((model) => model.name === name);
    if (!entry) {
      const available = manifest.models.map((model) => model.name).join(", ");
      throw new Error(`model "${name}" is not in the bundle (available: ${available})`);
    }
    const file = decodedOrThrow(
      decode(ModelFile, JSON.parse(await this.text(`${lod}/${entry.file}`))),
      entry.file,
    );
    const manifestParts = new Map(manifest.parts.map((part) => [part.id, part]));
    const parts = file.parts.map((id) => {
      const part = manifestParts.get(id);
      if (!part) throw new Error(`${entry.file}: part ${id} is not in the manifest`);
      return part;
    });
    const [bundle, farMesh] = await Promise.all([
      this.bundle(lod, manifest, parts),
      entry.farMesh ? this.farMesh(`${lod}/${entry.farMesh.file}`, "high") : undefined,
    ]);
    return { bundle, farMesh, entry, model: partModel(file) };
  }

  private async farMesh(path: string, priority: FetchPriority): Promise<ModelFarMesh> {
    const glb = parseFarMeshGlb(await this.bytes(path, priority), path);
    const { extras } = glb.document;
    const cellIndex = readUint32Array(glb, extras.arrays.voxelCells);
    const ldrawColor = readUint32Array(glb, extras.arrays.voxelColors);
    if (cellIndex.length !== extras.voxels.count || ldrawColor.length !== extras.voxels.count) {
      throw new Error(`${path}: voxel arrays do not hold ${extras.voxels.count} cells`);
    }
    return {
      mesh: readPartMesh(glb, path),
      voxels: {
        origin: extras.voxels.origin,
        cellLdu: extras.voxels.cellLdu,
        dims: extras.voxels.dims,
        cellIndex,
        ldrawColor,
      },
    };
  }
}

function compiledPartAsset(
  id: string,
  glb: Uint8Array,
  studPrimitiveNames: ReadonlyArray<string>,
): { part: PartAsset; credits: ReadonlyArray<BundleCredit> } {
  const bytes = glb.slice().buffer;
  const { extras } = parseGlb(bytes, id).document;
  const part = {
    id,
    title: extras.ldraw.title,
    role: COMPILED_PART_ROLE,
    bounds: extras.bounds,
  } as const;
  return {
    part: toPartAsset(part, bytes, studPrimitiveNames),
    credits: extras.sources.map((source) => ({
      path: source.path,
      title: "",
      author: source.author,
      license: source.license,
    })),
  };
}

interface StudArrays {
  readonly studPrimitiveIndex: Uint8Array;
  readonly studColors: Uint16Array;
  readonly studMatrices: Float32Array;
}

function studArrays(
  partId: string,
  studs: ReadonlyArray<StudRecord>,
  studPrimitiveNames: ReadonlyArray<string>,
): StudArrays {
  const studCount = studs.length;
  const studPrimitiveIndex = new Uint8Array(studCount);
  const studColors = new Uint16Array(studCount);
  const studMatrices = new Float32Array(studCount * MATRIX_FLOATS);
  for (let i = 0; i < studCount; i++) {
    const stud = studs[i];
    if (!stud) continue;
    const primitive = studPrimitiveNames.indexOf(stud.primitive);
    if (primitive < 0) throw new Error(`${partId}: unknown stud primitive ${stud.primitive}`);
    studPrimitiveIndex[i] = primitive;
    studColors[i] = stud.color;
    studMatrices.set(stud.matrix, i * MATRIX_FLOATS);
  }
  return { studPrimitiveIndex, studColors, studMatrices };
}

function studPrimitiveNamesOf(index: Pick<BundleIndex, "studPrimitives">): ReadonlyArray<string> {
  return index.studPrimitives.map((primitive) => primitive.name);
}

function shapeRecord(shape: PartShape, studPrimitiveNames: ReadonlyArray<string>): PartShapeRecord {
  const cells = shape.cells ? modelCells(shape.cells, shape.id) : null;
  return {
    id: shape.id,
    title: shape.title,
    role: shape.role,
    boundsMin: shape.bounds.min,
    boundsMax: shape.bounds.max,
    producedColor: shape.displayColor?.ldraw,
    producedColors: shape.producedColors,
    meshFile: shape.file,
    ...studArrays(shape.id, shape.studs, studPrimitiveNames),
    technic: shape.technic ?? null,
    rolling: shape.rolling ?? null,
    topSurface: shape.topSurface ?? null,
    outline: shape.outline ?? null,
    ...(cells ? { cells } : {}),
  };
}

function undrawnParts(undrawn: ModelFileUndrawn, label: string): UndrawnParts {
  return {
    sections: undrawn.sections,
    names: undrawn.names,
    at: Uint32Array.from(undrawn.at),
    part: Uint16Array.from(undrawn.part),
    ldrawColor: Uint32Array.from(undrawn.color),
    matrices: Float32Array.from(undrawn.matrix),
    partTransforms: Float64Array.from(undrawn.transform),
    submodel: Int32Array.from(undrawn.submodel),
    rest: undrawn.rest.map((shape) => ({
      boundsMin: shape.bounds.min,
      boundsMax: shape.bounds.max,
      studMatrices: Float32Array.from(shape.studs),
    })),
    lattice: modelLattice(undrawn.lattice),
    studCover: {
      studs: undrawn.cover.studs,
      covered: undrawn.cover.coveredStuds,
      visibleBits: Uint32Array.from(undrawn.cover.visibleBits),
    },
    cells: modelCells(undrawn.cover.cells, label),
  };
}

function partModel(file: ModelFile): PartModel {
  const { cover } = file;
  return {
    sections: file.sections,
    lattice: modelLattice(file.lattice),
    studCover: {
      studs: cover.studs,
      covered: cover.coveredStuds,
      visibleBits: Uint32Array.from(cover.visibleBits),
    },
    cells: modelCells(cover.cells, file.name),
    instanceCount: file.instances.part.length,
    partIndex: Uint16Array.from(file.instances.part),
    ldrawColor: Uint32Array.from(file.instances.color),
    matrices: Float32Array.from(file.instances.matrix),
    partTransforms: Float64Array.from(file.partTransforms),
    offGridInstances: file.offGridInstances ?? [],
    submodels: {
      count: file.submodels.parent.length,
      parent: Int32Array.from(file.submodels.parent),
      matrices: Float64Array.from(file.submodels.matrices),
      ofPart: Int32Array.from(file.submodels.ofPart),
      names: file.submodels.names,
    },
    vehicles: file.vehicles.map((vehicle) => ({
      ...vehicle,
      body: Uint32Array.from(vehicle.body),
      bogies: vehicle.bogies.map((bogie) => ({
        ...bogie,
        instances: Uint32Array.from(bogie.instances),
      })),
    })),
    ...(file.vehicleIssue === undefined ? {} : { vehicleIssue: file.vehicleIssue }),
    ...(file.lsynth === undefined ? {} : { lsynth: file.lsynth }),
  };
}

function toPartAsset(
  part: Pick<ManifestPart, "id" | "title" | "role" | "bounds" | "displayColor" | "producedColors">,
  bytes: ArrayBuffer,
  studPrimitiveNames: ReadonlyArray<string>,
): PartAsset {
  const glb = parseGlb(bytes, part.id);
  return {
    id: part.id,
    title: part.title,
    role: part.role,
    boundsMin: part.bounds.min,
    producedColor: part.displayColor?.ldraw,
    producedColors: part.producedColors,
    boundsMax: part.bounds.max,
    mesh: readPartMesh(glb, part.id),
    ...studArrays(part.id, glb.document.extras.studs, studPrimitiveNames),
    technic: glb.document.extras.technic ?? null,
    rolling: glb.document.extras.rolling ?? null,
    topSurface: glb.document.extras.topSurface ?? null,
    outline: null,
  };
}
