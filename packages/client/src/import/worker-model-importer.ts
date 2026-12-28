import {
  BUNDLE_BASE_URL,
  PART_BUNDLE_LOADER,
  type ImportContext,
  type IPartBundleLoader,
} from "@brr/catalog";
import type {
  AssembledFileText,
  BundleLod,
  ChosenFileText,
  RecordedIdentification,
} from "@brr/schema/bundle";
import { contentSha256 } from "@brr/storage";
import type {
  BlueBrickBundle,
  BlueBrickLayout,
  BlueBrickPartPlacements,
  BlueBrickPartTarget,
  BundlePartsListener,
  ImportInput,
  ImportJob,
  ImportSources,
  ImportResult,
  ImportProgressListener,
  LayoutFileInput,
  LayoutFramePiece,
  LayoutFrames,
  LayoutPart,
  ModelPiece,
  LibraryFilesSource,
  PartReach,
  PlacementListener,
  RollingDiagnosticsRows,
  StudioSource,
} from "@brr/import";
import { ldrawFileText } from "@brr/catalog/ldraw-file-text";
import { inject, injectable } from "inversify";
import {
  IMPORT_WORKER_POOL,
  LDRAW_LIBRARY_BASE_URL,
  LIBRARY_BAKE_BASE_URL,
  LIBRARY_CONNECTORS_BASE_URL,
  SHADOW_LIBRARY_BASE_URL,
} from "../tokens.ts";
import { ImportCancelled } from "./import-cancelled.ts";
import type { IImportWorkerPool } from "./import-worker-pool.ts";
import { LearnedPierRequests } from "./learned-pier-requests.ts";

export interface ModelFile {
  readonly name: string;
  readonly bytes: Uint8Array;
}

export interface IModelImporter {
  importText(
    fileName: string,
    text: string,
    lod?: BundleLod,
    onPlaced?: PlacementListener,
    onProgress?: ImportProgressListener,
    onBundleParts?: BundlePartsListener,
    sourceSha256?: string,
  ): Promise<ImportResult>;
  importStudio(
    fileName: string,
    bytes: Uint8Array,
    lod?: BundleLod,
    onPlaced?: PlacementListener,
    onProgress?: ImportProgressListener,
    onBundleParts?: BundlePartsListener,
  ): Promise<ImportResult>;
  importPiece(
    fileName: string,
    bytes: Uint8Array,
    piece: ModelPiece,
    lod?: BundleLod,
    recorded?: RecordedIdentification,
  ): Promise<ImportResult>;
  rollingDiagnostics(
    partIds: ReadonlyArray<string>,
    lod?: BundleLod,
  ): Promise<RollingDiagnosticsRows>;
  assemblePartFiles(
    files: ReadonlyArray<ChosenFileText>,
  ): Promise<ReadonlyArray<AssembledFileText>>;
  layoutParts(
    fileName: string,
    text: string,
    sourceSha256?: string,
  ): Promise<ReadonlyArray<LayoutPart>>;
  layoutFrames(pieces: ReadonlyArray<LayoutFramePiece>): Promise<LayoutFrames>;
  studioSource(fileName: string, bytes: Uint8Array, lod?: BundleLod): Promise<StudioSource>;
  blueBrickLayout(bytes: Uint8Array): Promise<BlueBrickLayout>;
  writeLayout(layout: LayoutFileInput): Promise<string>;
  blueBrickParts(
    bytes: Uint8Array,
    targets: ReadonlyArray<BlueBrickPartTarget>,
  ): Promise<BlueBrickPartPlacements>;
  warmCompiler(reach: PartReach): Promise<void>;
  compilerIdentity?(): Promise<string | null>;
  prefetchRecords(files: ReadonlyArray<ModelFile>, lod?: BundleLod): Promise<void>;
  batchImports?(models: number): () => void;
  importLanes?(): number;
  cancelImports(): void;
}

const STUDIO_FILE = /\.io$/iu;

function recordedJob(recorded: RecordedIdentification | undefined): {
  readonly recordedIdentification?: RecordedIdentification;
} {
  return recorded === undefined ? {} : { recordedIdentification: recorded };
}

const BLUEBRICK_LOD: BundleLod = "standard";

export async function blueBrickBundle(loader: IPartBundleLoader): Promise<BlueBrickBundle> {
  const [index, bricklinkParts, aliases] = await Promise.all([
    loader.loadIndex(BLUEBRICK_LOD),
    loader.loadBricklinkParts(BLUEBRICK_LOD),
    loader.loadBlueBrickParts(BLUEBRICK_LOD),
  ]);
  return {
    source: index.source,
    colors: index.colors.map((color) => color.code),
    omrModels: index.models.filter((model) => model.origin === "omr").map((model) => model.name),
    bricklinkParts,
    aliases,
    track: { trackCatalog: index.trackCatalog, trackShapes: index.trackShapes },
  };
}

@injectable()
export class WorkerModelImporter implements IModelImporter {
  private readonly piers = new LearnedPierRequests();
  private queued: Promise<unknown> = Promise.resolve();
  private cancels = 0;
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    @inject(IMPORT_WORKER_POOL) private readonly workers: IImportWorkerPool,
    @inject(PART_BUNDLE_LOADER) private readonly loader: IPartBundleLoader,
    @inject(BUNDLE_BASE_URL) private readonly bundleBaseUrl: string,
    @inject(LDRAW_LIBRARY_BASE_URL) private readonly ldrawLibraryBaseUrl: string | null,
    @inject(LIBRARY_BAKE_BASE_URL) private readonly libraryBakeBaseUrl: string | null,
    @inject(LIBRARY_CONNECTORS_BASE_URL) private readonly libraryConnectorsBaseUrl: string | null,
    @inject(SHADOW_LIBRARY_BASE_URL) private readonly shadowLibraryBaseUrl: string | null,
  ) {}

  async importText(
    fileName: string,
    text: string,
    lod: BundleLod = "standard",
    onPlaced?: PlacementListener,
    onProgress?: ImportProgressListener,
    onBundleParts?: BundlePartsListener,
    sourceSha256?: string,
  ): Promise<ImportResult> {
    const job = {
      ...(await this.job(fileName, lod)),
      text,
      ...(sourceSha256 === undefined ? {} : { sourceSha256 }),
    };
    return this.request(lod, { kind: "ldraw", job }, [], onPlaced, onProgress, onBundleParts);
  }

  async importPiece(
    fileName: string,
    bytes: Uint8Array,
    piece: ModelPiece,
    lod: BundleLod = "standard",
    recorded?: RecordedIdentification,
  ): Promise<ImportResult> {
    if (STUDIO_FILE.test(fileName)) {
      const [job, bricklinkParts] = await Promise.all([
        this.job(fileName, lod),
        this.loader.loadBricklinkParts(lod),
      ]);
      const input = { kind: "studio", job: { ...job, piece }, bytes, bricklinkParts } as const;
      return this.request(lod, input, [bytes.buffer], undefined);
    }
    const job = {
      ...(await this.job(fileName, lod)),
      text: ldrawFileText(bytes),
      sourceSha256: await contentSha256(bytes),
      piece,
      ...recordedJob(recorded),
    };
    return this.request(lod, { kind: "ldraw", job }, [], undefined);
  }

  async importStudio(
    fileName: string,
    bytes: Uint8Array,
    lod: BundleLod = "standard",
    onPlaced?: PlacementListener,
    onProgress?: ImportProgressListener,
    onBundleParts?: BundlePartsListener,
  ): Promise<ImportResult> {
    const [job, bricklinkParts] = await Promise.all([
      this.job(fileName, lod),
      this.loader.loadBricklinkParts(lod),
    ]);
    const input = { kind: "studio", job, bytes, bricklinkParts } as const;
    return this.request(lod, input, [bytes.buffer], onPlaced, onProgress, onBundleParts);
  }

  async rollingDiagnostics(
    partIds: ReadonlyArray<string>,
    lod: BundleLod = "standard",
  ): Promise<RollingDiagnosticsRows> {
    const context = await this.loader.importContext(lod);
    if (this.libraryBakeBaseUrl === null || context.libraryBake === null) return {};
    return this.workers.rollingDiagnostics(
      { url: this.libraryBakeBaseUrl, pin: context.libraryBake },
      partIds,
    );
  }

  assemblePartFiles(
    files: ReadonlyArray<ChosenFileText>,
  ): Promise<ReadonlyArray<AssembledFileText>> {
    return this.workers.assemblePartFiles({ files });
  }

  async layoutParts(
    fileName: string,
    text: string,
    sourceSha256?: string,
  ): Promise<ReadonlyArray<LayoutPart>> {
    const context = await this.loader.importContext(BLUEBRICK_LOD);
    return this.workers.layoutParts({
      fileName,
      text,
      omrErrata: context.omrErrata,
      ...(sourceSha256 === undefined ? {} : { sourceSha256 }),
    });
  }

  layoutFrames(pieces: ReadonlyArray<LayoutFramePiece>): Promise<LayoutFrames> {
    return this.workers.layoutFrames(pieces);
  }

  async studioSource(
    fileName: string,
    bytes: Uint8Array,
    lod: BundleLod = "standard",
  ): Promise<StudioSource> {
    const [context, job, bricklinkParts] = await Promise.all([
      this.loader.importContext(lod),
      this.job(fileName, lod),
      this.loader.loadBricklinkParts(lod),
    ]);
    return this.workers.studioSource({
      ...(this.ldrawLibraryBaseUrl === null ? {} : { ldrawLibraryUrl: this.ldrawLibraryBaseUrl }),
      ...this.libraryFiles(context),
      input: { kind: "studio", job, bytes, bricklinkParts },
    });
  }

  writeLayout(layout: LayoutFileInput): Promise<string> {
    return this.workers.writeLayout({ layout });
  }

  async blueBrickLayout(bytes: Uint8Array): Promise<BlueBrickLayout> {
    const [context, bundle] = await Promise.all([
      this.loader.importContext(BLUEBRICK_LOD),
      blueBrickBundle(this.loader),
    ]);
    return this.workers.blueBrickLayout({
      ...(this.ldrawLibraryBaseUrl === null ? {} : { ldrawLibraryUrl: this.ldrawLibraryBaseUrl }),
      ...this.libraryFiles(context),
      bytes,
      bundle,
    });
  }

  blueBrickParts(
    bytes: Uint8Array,
    targets: ReadonlyArray<BlueBrickPartTarget>,
  ): Promise<BlueBrickPartPlacements> {
    return this.workers.blueBrickParts({ bytes, targets });
  }

  cancelImports(): void {
    this.cancels += 1;
    this.workers.cancelImports();
  }

  batchImports(models: number): () => void {
    return this.workers.batchImports?.(models) ?? (() => undefined);
  }

  importLanes(): number {
    return this.workers.importLanes?.() ?? 1;
  }

  private admit(): void {
    while (this.waiting.length > 0 && this.running < this.importLanes()) {
      this.running++;
      this.waiting.shift()?.();
    }
  }

  async warmCompiler(reach: PartReach): Promise<void> {
    this.workers.warmCompiler();
    await this.prefetch([], "standard", reach);
  }

  async prefetchRecords(
    files: ReadonlyArray<ModelFile>,
    lod: BundleLod = "standard",
  ): Promise<void> {
    const readable = files.filter(({ name }) => !STUDIO_FILE.test(name));
    if (readable.length === 0) return;
    const texts = readable.map(({ bytes }) => new TextDecoder().decode(bytes));
    await this.prefetch(texts, lod, "packed");
  }

  private async prefetch(
    texts: ReadonlyArray<string>,
    lod: BundleLod,
    reach: PartReach,
  ): Promise<void> {
    const context = await this.loader.importContext(lod);
    const { fileName: _, ...job } = await this.job("", lod);
    const sources = this.sources(context);
    this.workers.openRecords({ ...sources, job, reach });
    await this.workers.prefetchRecords({ ...sources, job, texts });
  }

  compilerIdentity(): Promise<string | null> {
    return this.workers.compilerIdentity();
  }

  private libraryFiles(context: ImportContext): { readonly libraryFiles?: LibraryFilesSource } {
    return context.libraryFiles === null
      ? {}
      : { libraryFiles: { url: this.bundleBase().href, pin: context.libraryFiles } };
  }

  private sources(context: ImportContext): ImportSources {
    return {
      bundleBaseUrl: this.bundleBase().href,
      connectorIndexes: context.connectorIndexes,
      ...(context.connectorPacks === null ? {} : { connectorPacks: context.connectorPacks }),
      connectorVocabulary: context.sectionVocabulary.sha256,
      ...(this.ldrawLibraryBaseUrl === null ? {} : { ldrawLibraryUrl: this.ldrawLibraryBaseUrl }),
      ...(this.libraryBakeBaseUrl === null || context.libraryBake === null
        ? {}
        : { libraryBake: { url: this.libraryBakeBaseUrl, pin: context.libraryBake } }),
      ...(this.libraryConnectorsBaseUrl === null || context.libraryConnectors === null
        ? {}
        : {
            libraryConnectors: {
              url: this.libraryConnectorsBaseUrl,
              pin: context.libraryConnectors,
            },
          }),
      ...(this.shadowLibraryBaseUrl === null || context.shadowLibrary === null
        ? {}
        : { shadowLibrary: { url: this.shadowLibraryBaseUrl, pin: context.shadowLibrary } }),
      ...this.libraryFiles(context),
    };
  }

  private bundleBase(): URL {
    return new URL(this.bundleBaseUrl.replace(/\/?$/u, "/"));
  }

  private async job(fileName: string, lod: BundleLod): Promise<Omit<ImportJob, "text">> {
    const context = await this.loader.importContext(lod);
    return {
      fileName,
      lod,
      source: context.source,
      studPrimitives: context.studPrimitiveNames,
      unofficialAllowlist: context.unofficialAllowlist,
      primitives: context.primitives,
      sectionVocabulary: context.sectionVocabulary.vocabulary,
      flexibleDonors: context.flexibleDonors,
      cavityProbe: context.cavityProbe,
      ...(context.axleProbe !== undefined ? { axleProbe: context.axleProbe } : {}),
      bundlePartIds: context.partIds,
      ldconfigCodes: context.ldconfigCodes,
      colors: context.compilerColors,
      tableDepthLdu: context.tableDepthLdu,
      vehicles: context.vehicles,
      track: this.piers.track(context.track),
      omrErrata: context.omrErrata,
    };
  }

  private async request(
    lod: BundleLod,
    input: ImportInput,
    transfer: Transferable[],
    onPlaced: PlacementListener | undefined,
    onProgress?: ImportProgressListener,
    onBundleParts?: BundlePartsListener,
  ): Promise<ImportResult> {
    const cancels = this.cancels;
    const context = await this.loader.importContext(lod);
    const earlier = this.queued;
    let earlierDone = false;
    void earlier.then(() => {
      earlierDone = true;
    });
    const turn = (async () => {
      if (this.importLanes() === 1) await earlier;
      const { result, learned, spare } = await this.admitted(async () => {
        if (cancels !== this.cancels) throw new ImportCancelled();
        const known = this.piers.learned;
        const kept =
          input.kind === "studio" && !earlierDone && input.job.track?.pierCourses !== undefined
            ? input.bytes.slice()
            : null;
        const sent = await this.send(context, input, transfer, onPlaced, onProgress, onBundleParts);
        return { result: sent, learned: known, spare: kept };
      });
      await earlier;
      const stale =
        this.piers.learned !== learned &&
        cancels === this.cancels &&
        input.job.track?.pierCourses !== undefined &&
        (input.kind !== "studio" || spare !== null);
      if (!stale) {
        this.piers.learn(result.pierCourses);
        return result;
      }
      const again: ImportInput =
        input.kind === "studio" && spare !== null ? { ...input, bytes: spare } : input;
      const redone = await this.admitted(() => {
        if (cancels !== this.cancels) throw new ImportCancelled();
        return this.send(
          context,
          again,
          spare === null ? [] : [spare.buffer],
          undefined,
          undefined,
          undefined,
        );
      }).catch(() => result);
      this.piers.learn(redone.pierCourses);
      return redone;
    })();
    this.queued = earlier.then(() => turn).catch(() => undefined);
    return turn;
  }

  private async admitted<T>(work: () => Promise<T>): Promise<T> {
    await new Promise<void>((resolve) => {
      this.waiting.push(resolve);
      this.admit();
    });
    try {
      return await work();
    } finally {
      this.running--;
      this.admit();
    }
  }

  private async send(
    context: ImportContext,
    input: ImportInput,
    transfer: Transferable[],
    onPlaced: PlacementListener | undefined,
    onProgress: ImportProgressListener | undefined,
    onBundleParts: BundlePartsListener | undefined,
  ): Promise<ImportResult> {
    const track = this.piers.track(input.job.track);
    const result = await this.workers.run(
      {
        ...this.sources(context),
        input:
          input.kind === "ldraw"
            ? { ...input, job: { ...input.job, track } }
            : { ...input, job: { ...input.job, track } },
      },
      transfer,
      onPlaced &&
        ((placed) => {
          this.piers.learn(placed.pierCourses);
          onPlaced(placed);
        }),
      onProgress,
      onBundleParts,
    );
    return result;
  }
}
