import { ConnectorRecords, packedConnectorJson } from "@brr/catalog/connector-records";
import {
  BakeCache,
  CompiledWheelsets,
  BundleThenLibraryConnectors,
  countingFetch,
  IGNORE_PLACEMENT,
  importStudioFile,
  LibraryBakeStore,
  LibraryConnectorStore,
  UNCOUNTED_FILES,
  PartFileCount,
  VerifiedFiles,
  LibraryListing,
  RecordPrefetch,
  PlanGlyphCache,
  ShadowMirror,
  blueBrickLayout,
  studioSource,
  type BlueBrickLayout,
  type BlueBrickLayoutRequest,
  type BrickCompiler,
  type FetchFunction,
  type IBakeHelper,
  type ImportProgressListener,
  type ImportResult,
  type PlacementListener,
  type BundlePartsListener,
  type ImportSources,
  type ImportWorkerRequest,
  type IPartRecords,
  type IShadowLibrary,
  type LdrawMirror,
  type LibraryFilesSource,
  type LibraryBakeSource,
  type MirrorSource,
  type ModelImportEngine,
  type PartConnectorSource,
  openRecordIndexes,
  type OpenRecordsRequest,
  type PrefetchRecordsRequest,
  type RollingDiagnosticsRequest,
  type RollingDiagnosticsRows,
  type ShadowLibrarySource,
  type StudioSource,
  type StudioSourceRequest,
} from "@brr/import";
import { ASSET_CACHE, type IAssetCache } from "@brr/storage";
import { inject, injectable } from "inversify";
import type { IBakeHelperRegistry } from "./bake-helper-registry.ts";
import { BATCH_HELD_BYTES_LIMIT, HELD_BYTES_LIMIT, type IHeldWrites } from "./held-writes.ts";
import type { ICompilerLoader } from "./compiler-loader.ts";
import { BUNDLE_CONNECTORS_KEY, keptFetch } from "./kept-library-fetch.ts";
import {
  BAKE_HELPER_REGISTRY,
  BAKE_WRITES,
  COMPILER_LOADER,
  IMPORT_FETCH,
  LDRAW_MIRROR_FACTORY,
  MODEL_IMPORT_ENGINE_FACTORY,
} from "./tokens.ts";

const utf8 = new TextDecoder();

export interface IImportWorkerService {
  run(
    request: ImportWorkerRequest,
    onPlaced?: PlacementListener,
    onProgress?: ImportProgressListener,
    onBundleParts?: BundlePartsListener,
  ): Promise<ImportResult>;
  openRecords(request: OpenRecordsRequest): Promise<void>;
  prefetchRecords(request: PrefetchRecordsRequest): Promise<void>;
  rollingDiagnostics(request: RollingDiagnosticsRequest): Promise<RollingDiagnosticsRows>;
  studioSource(request: StudioSourceRequest): Promise<StudioSource>;
  blueBrickLayout(request: BlueBrickLayoutRequest): Promise<BlueBrickLayout>;
}

export type LdrawMirrorFactory = (
  source: MirrorSource,
  baseUrl: string | undefined,
  listing: LibraryListing | null,
) => LdrawMirror;

export type ModelImportEngineFactory = (
  compiler: BrickCompiler,
  mirror: LdrawMirror,
  connectors: PartConnectorSource,
  records: IPartRecords | null,
  helpers: ReadonlyArray<IBakeHelper>,
  shadowLibrary: IShadowLibrary | null,
  glyphs: PlanGlyphCache,
  bakes: BakeCache,
  wheelsets: CompiledWheelsets,
  localHelpers?: number,
) => ModelImportEngine;

@injectable()
export class ImportWorkerService implements IImportWorkerService {
  private readonly connectorStores = new Map<string, ConnectorRecords>();
  private readonly libraryConnectorStores = new Map<string, LibraryConnectorStore>();
  private readonly recordStores = new Map<string, IPartRecords>();
  private readonly shadowMirrors = new Map<string, ShadowMirror>();
  private files: PartFileCount = UNCOUNTED_FILES;
  private readonly countedFetch = countingFetch(
    (url) => this.fetchUrl(url),
    () => this.files,
  );
  private readonly listings = new Map<string, LibraryListing>();
  private readonly wheelsets = new CompiledWheelsets();

  constructor(
    @inject(COMPILER_LOADER) private readonly compilers: ICompilerLoader,
    @inject(BAKE_HELPER_REGISTRY) private readonly bakeHelpers: IBakeHelperRegistry,
    @inject(LDRAW_MIRROR_FACTORY) private readonly createMirror: LdrawMirrorFactory,
    @inject(MODEL_IMPORT_ENGINE_FACTORY) private readonly createEngine: ModelImportEngineFactory,
    @inject(IMPORT_FETCH) private readonly fetchUrl: FetchFunction,
    @inject(ASSET_CACHE) private readonly assetCache: IAssetCache,
    @inject(BAKE_WRITES) private readonly bakeWrites: IHeldWrites,
  ) {}

  private connectorRecords(request: ImportSources): ConnectorRecords {
    const base = new URL(request.bundleBaseUrl.replace(/\/?$/u, "/"));
    const { connectorPacks } = request;
    const key = JSON.stringify([
      base.href,
      request.connectorIndexes,
      request.connectorVocabulary,
      connectorPacks,
    ]);
    let records = this.connectorStores.get(key);
    if (records === undefined) {
      const files = new VerifiedFiles(
        base.href,
        keptFetch(this.countedFetch, this.assetCache, BUNDLE_CONNECTORS_KEY),
        this.assetCache,
      );
      const read = async (path: string): Promise<unknown> =>
        JSON.parse(utf8.decode(await files.kept(path)));
      records = new ConnectorRecords(
        connectorPacks === undefined ? read : packedConnectorJson(read, connectorPacks),
        request.connectorIndexes,
        request.connectorVocabulary,
      );
      this.connectorStores.set(key, records);
    }
    return records;
  }

  private partConnectors(request: ImportSources, ldraw: MirrorSource): PartConnectorSource {
    const bundle = this.connectorRecords(request);
    const source = request.libraryConnectors;
    if (source === undefined) return bundle;
    const key = `${source.url} ${source.pin.sha256}`;
    let store = this.libraryConnectorStores.get(key);
    if (store === undefined) {
      store = new LibraryConnectorStore(source.url, source.pin, this.countedFetch, this.assetCache);
      this.libraryConnectorStores.set(key, store);
    }
    const library = store.source({
      source: ldraw,
      sectionVocabulary: request.connectorVocabulary,
    });
    return new BundleThenLibraryConnectors(bundle, library);
  }

  private partRecords(source: LibraryBakeSource | undefined): IPartRecords | null {
    if (source === undefined) return null;
    const key = `${source.url} ${source.pin.sha256}`;
    let store = this.recordStores.get(key);
    if (store === undefined) {
      store = new LibraryBakeStore(source.url, source.pin, this.countedFetch, this.assetCache);
      this.recordStores.set(key, store);
    }
    return store;
  }

  private shadowLibrary(source: ShadowLibrarySource | undefined): IShadowLibrary | null {
    if (source === undefined) return null;
    const key = `${source.url} ${source.pin.sha256}`;
    let mirror = this.shadowMirrors.get(key);
    if (mirror === undefined) {
      mirror = new ShadowMirror(source.url, source.pin, this.countedFetch, this.assetCache);
      this.shadowMirrors.set(key, mirror);
    }
    return mirror;
  }

  private libraryListing(source: LibraryFilesSource | undefined): LibraryListing | null {
    if (source === undefined) return null;
    const key = `${source.url} ${source.pin.sha256}`;
    let listing = this.listings.get(key);
    if (listing === undefined) {
      listing = new LibraryListing(source.pin, source.url, this.countedFetch, this.assetCache);
      this.listings.set(key, listing);
    }
    return listing;
  }

  openRecords(request: OpenRecordsRequest): Promise<void> {
    return openRecordIndexes(
      this.partRecords(request.libraryBake),
      this.partConnectors(request, request.job.source),
      request.job,
      request.reach,
    );
  }

  async prefetchRecords(request: PrefetchRecordsRequest): Promise<void> {
    const { compiler } = await this.compilers.load();
    const prefetch = new RecordPrefetch(
      compiler,
      this.createMirror(
        request.job.source,
        request.ldrawLibraryUrl,
        this.libraryListing(request.libraryFiles),
      ),
      this.partRecords(request.libraryBake),
      this.partConnectors(request, request.job.source),
      request.job,
      () => new Promise((resolve) => setTimeout(resolve, 0)),
    );
    await Promise.allSettled([prefetch.studs(), prefetch.models(request.texts)]);
  }

  async rollingDiagnostics(request: RollingDiagnosticsRequest): Promise<RollingDiagnosticsRows> {
    const records = this.partRecords(request.libraryBake);
    if (records === null) return {};
    return Object.fromEntries(await records.rollingDiagnostics(request.partIds));
  }

  async studioSource(request: StudioSourceRequest): Promise<StudioSource> {
    const { compiler } = await this.compilers.load();
    const mirror = this.createMirror(
      request.input.job.source,
      request.ldrawLibraryUrl,
      this.libraryListing(request.libraryFiles),
    );
    return studioSource(compiler, mirror, request.input);
  }

  async blueBrickLayout(request: BlueBrickLayoutRequest): Promise<BlueBrickLayout> {
    const { compiler } = await this.compilers.load();
    const mirror = this.createMirror(
      request.bundle.source,
      request.ldrawLibraryUrl,
      this.libraryListing(request.libraryFiles),
    );
    return blueBrickLayout(compiler, mirror, request.bytes, request.bundle);
  }

  async run(
    request: ImportWorkerRequest,
    onPlaced: PlacementListener = IGNORE_PLACEMENT,
    onProgress?: ImportProgressListener,
    onBundleParts?: BundlePartsListener,
  ): Promise<ImportResult> {
    const { compiler, key } = await this.compilers.load();
    const localHelpers = request.localBakeHelpers ?? 0;
    const helpers = localHelpers > 0 ? [] : this.bakeHelpers.helpers();
    this.bakeWrites.limit?.(localHelpers > 0 ? BATCH_HELD_BYTES_LIMIT : HELD_BYTES_LIMIT);
    const connectors = this.partConnectors(request, request.input.job.source);
    const records = this.partRecords(request.libraryBake);
    const { input } = request;
    const mirror = this.createMirror(
      input.job.source,
      request.ldrawLibraryUrl,
      this.libraryListing(request.libraryFiles),
    );
    const shadow = this.shadowLibrary(request.shadowLibrary);
    const engine = this.createEngine(
      compiler,
      mirror,
      connectors,
      records,
      helpers,
      shadow,
      new PlanGlyphCache(key, this.assetCache),
      new BakeCache(key, this.bakeWrites),
      this.wheelsets,
      localHelpers,
    );
    const files = new PartFileCount(onProgress);
    this.files = files;
    mirror.countFilesIn(files);
    try {
      switch (input.kind) {
        case "ldraw":
          return await engine.importText(input.job, onPlaced, [], onBundleParts);
        case "studio":
          return await importStudioFile(engine, compiler, mirror, input, onPlaced, onBundleParts);
        default: {
          const unhandled: never = input;
          throw new Error(`unhandled import input ${JSON.stringify(unhandled)}`);
        }
      }
    } finally {
      if (this.files === files) this.files = UNCOUNTED_FILES;
      mirror.countFilesIn(UNCOUNTED_FILES);
    }
  }
}
