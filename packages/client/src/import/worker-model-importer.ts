import {
  BUNDLE_BASE_URL,
  PART_BUNDLE_LOADER,
  type ImportContext,
  type IPartBundleLoader,
} from "@brr/catalog";
import type { BundleLod, RecordedIdentification } from "@brr/schema/bundle";
import type {
  BlueBrickBundle,
  BlueBrickLayout,
  BlueBrickPartPlacements,
  BlueBrickPartTarget,
  ImportInput,
  ImportJob,
  ImportResult,
  ImportProgressListener,
  LayoutFileInput,
  LayoutFramePiece,
  LayoutFrames,
  LayoutPart,
  ModelPiece,
  LibraryFilesSource,
  PlacementListener,
  RollingDiagnosticsRows,
  StudioSource,
} from "@brr/import";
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

export interface IModelImporter {
  importText(
    fileName: string,
    text: string,
    lod?: BundleLod,
    onPlaced?: PlacementListener,
    onProgress?: ImportProgressListener,
  ): Promise<ImportResult>;
  importStudio(
    fileName: string,
    bytes: Uint8Array,
    lod?: BundleLod,
    onPlaced?: PlacementListener,
    onProgress?: ImportProgressListener,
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
  layoutParts(fileName: string, text: string): Promise<ReadonlyArray<LayoutPart>>;
  layoutFrames(pieces: ReadonlyArray<LayoutFramePiece>): Promise<LayoutFrames>;
  studioSource(fileName: string, bytes: Uint8Array, lod?: BundleLod): Promise<StudioSource>;
  blueBrickLayout(bytes: Uint8Array): Promise<BlueBrickLayout>;
  writeLayout(layout: LayoutFileInput): Promise<string>;
  blueBrickParts(
    bytes: Uint8Array,
    targets: ReadonlyArray<BlueBrickPartTarget>,
  ): Promise<BlueBrickPartPlacements>;
  warmCompiler(): Promise<void>;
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
  ): Promise<ImportResult> {
    const job = { ...(await this.job(fileName, lod)), text };
    return this.request(lod, { kind: "ldraw", job }, [], onPlaced, onProgress);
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
      text: new TextDecoder().decode(bytes),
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
  ): Promise<ImportResult> {
    const [job, bricklinkParts] = await Promise.all([
      this.job(fileName, lod),
      this.loader.loadBricklinkParts(lod),
    ]);
    const input = { kind: "studio", job, bytes, bricklinkParts } as const;
    return this.request(lod, input, [bytes.buffer], onPlaced, onProgress);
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

  layoutParts(fileName: string, text: string): Promise<ReadonlyArray<LayoutPart>> {
    return this.workers.layoutParts({ fileName, text });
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

  async warmCompiler(): Promise<void> {
    this.workers.warmCompiler();
  }

  private libraryFiles(context: ImportContext): { readonly libraryFiles?: LibraryFilesSource } {
    return context.libraryFiles === null
      ? {}
      : { libraryFiles: { url: this.bundleBase().href, pin: context.libraryFiles } };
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
      bundlePartIds: context.partIds,
      ldconfigCodes: context.ldconfigCodes,
      colors: context.compilerColors,
      tableDepthLdu: context.tableDepthLdu,
      vehicles: context.vehicles,
      track: this.piers.track(context.track),
    };
  }

  private async request(
    lod: BundleLod,
    input: ImportInput,
    transfer: Transferable[],
    onPlaced: PlacementListener | undefined,
    onProgress?: ImportProgressListener,
  ): Promise<ImportResult> {
    const cancels = this.cancels;
    const context = await this.loader.importContext(lod);
    const turn = this.queued.then(() => {
      if (cancels !== this.cancels) throw new ImportCancelled();
      return this.send(context, input, transfer, onPlaced, onProgress);
    });
    this.queued = turn.catch(() => undefined);
    return turn;
  }

  private async send(
    context: ImportContext,
    input: ImportInput,
    transfer: Transferable[],
    onPlaced: PlacementListener | undefined,
    onProgress: ImportProgressListener | undefined,
  ): Promise<ImportResult> {
    const track = this.piers.track(input.job.track);
    const result = await this.workers.run(
      {
        bundleBaseUrl: this.bundleBase().href,
        connectorIndexes: context.connectorIndexes,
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
    );
    this.piers.learn(result.pierCourses);
    return result;
  }
}
