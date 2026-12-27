import type {
  AssemblePartFilesRequest,
  BlueBrickLayout,
  BlueBrickLayoutRequest,
  BlueBrickPartPlacements,
  BlueBrickPartsRequest,
  BundlePartsListener,
  FlushBakesRequest,
  ImportResult,
  ImportProgressListener,
  ImportWorkerPlaced,
  ImportWorkerBundleParts,
  ImportWorkerProgress,
  ImportWorkerStarted,
  ImportWorkerRequest,
  ImportWorkerResponse,
  LayoutFramePiece,
  LayoutFrames,
  LayoutPart,
  LayoutPartsRequest,
  LibraryBakeSource,
  WriteLayoutRequest,
  ModelTableRequest,
  ModelTableResponse,
  PlacementListener,
  PostedCompiler,
  OpenRecordsRequest,
  PrefetchRecordsRequest,
  RollingDiagnosticsRequest,
  RollingDiagnosticsRows,
  StudioSource,
  StudioSourceRequest,
  ThumbnailRequest,
  UseCompilerRequest,
  UseLayoutModuleRequest,
} from "@brr/import";
import type { StagedModelTable } from "@brr/domain";
import { LINK_SILENCE_LIMIT_MS } from "@brr/catalog/link-silence-limit";
import { PartLibraryUnanswered, PartLibraryUnserved } from "@brr/catalog/part-library-failures";
import type { AssembledFileText } from "@brr/schema/bundle";
import { ReasonError } from "@brr/schema/outcome";
import { IMPORT_PROTOCOL, RpcEndpoint, type BakeHelperHandoff } from "@brr/rpc";
import { inject, injectable } from "inversify";
import { EngineModuleUnreachable, type IEngineModules } from "../engine/engine-modules.ts";
import { ENGINE_MODULES, IMPORT_BAKE_HELPERS, IMPORT_WORKER_FACTORY } from "../tokens.ts";
import { ImportCancelled } from "./import-cancelled.ts";
import { ImporterSilent, ImporterUnloaded } from "./importer-unloaded.ts";

export type ImportWorkerFactory = () => Worker;

type FailedReply = Extract<ImportWorkerResponse, { readonly kind: "failed" }>;

function failureFrom({ message, libraryFailure, reason }: FailedReply): Error {
  if (libraryFailure === undefined) {
    return reason === undefined ? new Error(message) : new ReasonError(reason, message);
  }
  switch (libraryFailure.kind) {
    case "unanswered":
      return new PartLibraryUnanswered(libraryFailure.part);
    case "unserved":
      return new PartLibraryUnserved(libraryFailure.part, undefined, libraryFailure.status ?? null);
    default: {
      const unhandled: never = libraryFailure.kind;
      throw new Error(`unhandled part library failure ${String(unhandled)}`);
    }
  }
}

type LayoutReply = Extract<ImportWorkerResponse, { readonly kind: "layoutParts" }>;

export type ImportRun = Omit<ImportWorkerRequest, "kind" | "ticket">;

export interface IImportWorkerPool {
  run(
    request: ImportRun,
    transfer: Transferable[],
    onPlaced?: PlacementListener,
    onProgress?: ImportProgressListener,
    onBundleParts?: BundlePartsListener,
  ): Promise<ImportResult>;
  rollingDiagnostics(
    libraryBake: LibraryBakeSource,
    partIds: ReadonlyArray<string>,
  ): Promise<RollingDiagnosticsRows>;
  layoutParts(request: Omit<LayoutPartsRequest, "kind">): Promise<ReadonlyArray<LayoutPart>>;
  assemblePartFiles(
    request: Omit<AssemblePartFilesRequest, "kind">,
  ): Promise<ReadonlyArray<AssembledFileText>>;
  layoutFrames(pieces: ReadonlyArray<LayoutFramePiece>): Promise<LayoutFrames>;
  studioSource(request: Omit<StudioSourceRequest, "kind">): Promise<StudioSource>;
  blueBrickLayout(request: Omit<BlueBrickLayoutRequest, "kind">): Promise<BlueBrickLayout>;
  blueBrickParts(request: Omit<BlueBrickPartsRequest, "kind">): Promise<BlueBrickPartPlacements>;
  writeLayout(request: Omit<WriteLayoutRequest, "kind">): Promise<string>;
  thumbnail(request: Omit<ThumbnailRequest, "kind">, transfer: Transferable[]): Promise<string>;
  modelTable(staged: StagedModelTable): Promise<Uint32Array>;
  warmCompiler(): void;
  compilerIdentity(): Promise<string | null>;
  openRecords(request: Omit<OpenRecordsRequest, "kind">): void;
  prefetchRecords(request: Omit<PrefetchRecordsRequest, "kind">): Promise<void>;
  cancelImports(): void;
}

type ImportWorkerMessage =
  | ImportWorkerResponse
  | ImportWorkerPlaced
  | ImportWorkerProgress
  | ImportWorkerBundleParts;

interface RequestWorker {
  readonly worker: Worker;
  readonly endpoint: RpcEndpoint<
    | ImportWorkerRequest
    | RollingDiagnosticsRequest
    | LayoutPartsRequest
    | AssemblePartFilesRequest
    | StudioSourceRequest
    | BlueBrickLayoutRequest
    | BlueBrickPartsRequest
    | WriteLayoutRequest
    | ThumbnailRequest
    | UseCompilerRequest
    | FlushBakesRequest
    | OpenRecordsRequest
    | PrefetchRecordsRequest
    | BakeHelperHandoff,
    ImportWorkerMessage
  >;
  readonly lost: Promise<never>;
  lose(reason: Error): void;
  compilerKey: string | null;
}

type WorkerRequest =
  | ImportWorkerRequest
  | RollingDiagnosticsRequest
  | LayoutPartsRequest
  | AssemblePartFilesRequest
  | StudioSourceRequest
  | BlueBrickLayoutRequest
  | BlueBrickPartsRequest
  | WriteLayoutRequest
  | ThumbnailRequest;

interface TableWorker {
  readonly endpoint: RpcEndpoint<UseLayoutModuleRequest | ModelTableRequest, ModelTableResponse>;
  readonly lost: Promise<never>;
}

interface Listening {
  readonly ticket: number;
  readonly onPlaced: PlacementListener | undefined;
  readonly onProgress: ImportProgressListener | undefined;
  readonly onBundleParts: BundlePartsListener | undefined;
}

const IDLE_HELPERS_RELEASED_AFTER_MS = 60_000;
const UNLOADED_IMPORTER_REST_MS = 5_000;
const UNREADABLE_REPLY = "the import worker sent an unreadable message";
const NO_COMPILER = "Can't import models: this build of the app has no model compiler.";
const NO_LAYOUT_MODULE =
  "Can't read a model's connectors: this build of the app has no layout module.";

@injectable()
export class ImportWorkerPool implements IImportWorkerPool {
  private primary: RequestWorker | null = null;
  private artist: RequestWorker | null = null;
  private helpers: ReadonlyArray<Worker> = [];
  private helperFailed = false;
  private queue: Promise<unknown> = Promise.resolve();
  private cancelled = Promise.withResolvers<void>();
  private waiting = 0;
  private idleRelease: ReturnType<typeof setTimeout> | null = null;
  private nextTicket = 1;
  private listening: Listening | null = null;
  private placedTicket: number | null = null;
  private filesBeingRead = 0;
  private generation = 0;
  private compiler: Promise<PostedCompiler> | null = null;
  private tableWorker: Promise<TableWorker> | null = null;
  private silentAt = Number.NEGATIVE_INFINITY;

  constructor(
    @inject(IMPORT_WORKER_FACTORY) private readonly createWorker: ImportWorkerFactory,
    @inject(IMPORT_BAKE_HELPERS) private readonly helperCount: number,
    @inject(ENGINE_MODULES) private readonly engineModules: IEngineModules,
  ) {}

  run(
    request: ImportRun,
    transfer: Transferable[],
    onPlaced?: PlacementListener,
    onProgress?: ImportProgressListener,
    onBundleParts?: BundlePartsListener,
  ): Promise<ImportResult> {
    this.waiting++;
    const generation = this.generation;
    const turn = this.queue;
    const result = Promise.race([turn, this.cancelled.promise]).then(() =>
      generation === this.generation
        ? this.runAlone(request, transfer, { onPlaced, onProgress, onBundleParts })
        : Promise.reject(new ImportCancelled()),
    );
    this.queue = Promise.allSettled([turn, result]).then(() => this.importSettled());
    return result;
  }

  private importSettled(): void {
    this.waiting--;
    if (this.waiting > 0) return;
    this.cancelled = Promise.withResolvers<void>();
    this.primary?.endpoint.post({ kind: "flushBakes" }, []);
  }

  cancelImports(): void {
    this.generation += 1;
    this.cancelled.resolve();
    this.cancelled = Promise.withResolvers<void>();
    const primary = this.primary;
    if (primary === null || (this.listening === null && this.filesBeingRead === 0)) return;
    if (this.listening !== null && this.listening.ticket === this.placedTicket) return;
    this.retire(primary, new ImportCancelled());
  }

  private retire(primary: RequestWorker, reason: Error): void {
    if (this.primary === primary) this.primary = null;
    primary.worker.terminate();
    this.releaseHelpers();
    primary.lose(reason);
  }

  private ask(
    worker: RequestWorker,
    request: WorkerRequest,
    transfer: Transferable[],
  ): Promise<ImportWorkerMessage> {
    return Promise.race([worker.endpoint.request(request, transfer), worker.lost]);
  }

  private async askToRead(
    primary: RequestWorker,
    request: WorkerRequest,
  ): Promise<ImportWorkerMessage> {
    this.filesBeingRead++;
    try {
      return await this.ask(primary, request, []);
    } finally {
      this.filesBeingRead--;
    }
  }

  private async runAlone(
    request: ImportRun,
    transfer: Transferable[],
    listeners: Omit<Listening, "ticket">,
  ): Promise<ImportResult> {
    this.cancelIdleRelease();
    const { primary, compiler } = await this.withCompiler();
    if (this.helperFailed) this.releaseHelpers();
    if (this.helpers.length < this.helperCount) this.startHelpers(primary, compiler);
    const ticket = this.nextTicket++;
    this.listening = { ticket, ...listeners };
    try {
      const response = await this.ask(primary, { ...request, kind: "import", ticket }, transfer);
      switch (response.kind) {
        case "imported":
          if (response.model.report.bakeHelpersFailed > 0) this.releaseHelpers();
          return response.model;
        case "failed":
          throw failureFrom(response);
        case "placed":
        case "progress":
        case "bundleParts":
          throw new Error(
            `the import worker replied with a ${response.kind} notice instead of a result`,
          );
        case "rollingDiagnostics":
        case "layoutParts":
        case "assemblePartFiles":
        case "studioSource":
        case "blueBrickLayout":
        case "blueBrickParts":
        case "writeLayout":
        case "thumbnail":
          throw new Error(`the import worker answered an import with ${response.kind}`);
        default: {
          const unhandled: never = response;
          throw new Error(`unhandled import worker response ${String(unhandled)}`);
        }
      }
    } finally {
      this.listening = null;
      this.scheduleIdleRelease();
    }
  }

  async rollingDiagnostics(
    libraryBake: LibraryBakeSource,
    partIds: ReadonlyArray<string>,
  ): Promise<RollingDiagnosticsRows> {
    const primary = this.primary ?? this.startPrimary();
    const response = await this.ask(
      primary,
      { kind: "rollingDiagnostics", libraryBake, partIds },
      [],
    );
    switch (response.kind) {
      case "rollingDiagnostics":
        return response.rows;
      case "failed":
        throw failureFrom(response);
      case "imported":
      case "placed":
      case "progress":
      case "bundleParts":
      case "layoutParts":
      case "assemblePartFiles":
      case "studioSource":
      case "blueBrickLayout":
      case "blueBrickParts":
      case "writeLayout":
      case "thumbnail":
        throw new Error(
          `the import worker answered a rolling diagnostics request with ${response.kind}`,
        );
      default: {
        const unhandled: never = response;
        throw new Error(`unhandled import worker response ${String(unhandled)}`);
      }
    }
  }

  async layoutParts(request: Omit<LayoutPartsRequest, "kind">): Promise<ReadonlyArray<LayoutPart>> {
    const { primary } = await this.withCompiler();
    return (await this.askLayout(primary, request)).parts;
  }

  async layoutFrames(pieces: ReadonlyArray<LayoutFramePiece>): Promise<LayoutFrames> {
    const { primary } = await this.withCompiler();
    const { frames } = await this.askLayout(primary, { fileName: "", text: "", frames: pieces });
    if (frames === undefined) throw new Error("the import worker answered no layout frames");
    return frames;
  }

  private async askLayout(
    primary: Parameters<ImportWorkerPool["ask"]>[0],
    request: Omit<LayoutPartsRequest, "kind">,
  ): Promise<LayoutReply> {
    const response = await this.askToRead(primary, { ...request, kind: "layoutParts" });
    switch (response.kind) {
      case "layoutParts":
        return response;
      case "failed":
        throw failureFrom(response);
      case "imported":
      case "placed":
      case "progress":
      case "bundleParts":
      case "rollingDiagnostics":
      case "assemblePartFiles":
      case "studioSource":
      case "blueBrickLayout":
      case "blueBrickParts":
      case "writeLayout":
      case "thumbnail":
        throw new Error(`the import worker answered a layout request with ${response.kind}`);
      default: {
        const unhandled: never = response;
        throw new Error(`unhandled import worker response ${String(unhandled)}`);
      }
    }
  }

  async assemblePartFiles(
    request: Omit<AssemblePartFilesRequest, "kind">,
  ): Promise<ReadonlyArray<AssembledFileText>> {
    const { primary } = await this.withCompiler();
    const response = await this.askToRead(primary, { ...request, kind: "assemblePartFiles" });
    switch (response.kind) {
      case "assemblePartFiles":
        return response.files;
      case "failed":
        throw failureFrom(response);
      case "imported":
      case "placed":
      case "progress":
      case "rollingDiagnostics":
      case "layoutParts":
      case "studioSource":
      case "blueBrickLayout":
      case "blueBrickParts":
      case "bundleParts":
      case "writeLayout":
      case "thumbnail":
        throw new Error(`the import worker answered a part file request with ${response.kind}`);
      default: {
        const unhandled: never = response;
        throw new Error(`unhandled import worker response ${String(unhandled)}`);
      }
    }
  }

  async studioSource(request: Omit<StudioSourceRequest, "kind">): Promise<StudioSource> {
    const { primary } = await this.withCompiler();
    const response = await this.askToRead(primary, { ...request, kind: "studioSource" });
    switch (response.kind) {
      case "studioSource":
        return response.source;
      case "failed":
        throw failureFrom(response);
      case "imported":
      case "placed":
      case "progress":
      case "bundleParts":
      case "rollingDiagnostics":
      case "layoutParts":
      case "assemblePartFiles":
      case "blueBrickLayout":
      case "blueBrickParts":
      case "writeLayout":
      case "thumbnail":
        throw new Error(`the import worker answered a Studio source request with ${response.kind}`);
      default: {
        const unhandled: never = response;
        throw new Error(`unhandled import worker response ${String(unhandled)}`);
      }
    }
  }

  async blueBrickLayout(request: Omit<BlueBrickLayoutRequest, "kind">): Promise<BlueBrickLayout> {
    const { primary } = await this.withCompiler();
    const response = await this.askToRead(primary, { ...request, kind: "blueBrickLayout" });
    switch (response.kind) {
      case "blueBrickLayout":
        return response.layout;
      case "failed":
        throw failureFrom(response);
      case "imported":
      case "placed":
      case "progress":
      case "bundleParts":
      case "rollingDiagnostics":
      case "layoutParts":
      case "assemblePartFiles":
      case "studioSource":
      case "blueBrickParts":
      case "writeLayout":
      case "thumbnail":
        throw new Error(
          `the import worker answered a BlueBrick layout request with ${response.kind}`,
        );
      default: {
        const unhandled: never = response;
        throw new Error(`unhandled import worker response ${String(unhandled)}`);
      }
    }
  }

  async writeLayout(request: Omit<WriteLayoutRequest, "kind">): Promise<string> {
    const { primary } = await this.withCompiler();
    const response = await this.ask(primary, { ...request, kind: "writeLayout" }, []);
    switch (response.kind) {
      case "writeLayout":
        return response.text;
      case "failed":
        throw failureFrom(response);
      case "imported":
      case "placed":
      case "progress":
      case "rollingDiagnostics":
      case "layoutParts":
      case "studioSource":
      case "bundleParts":
      case "blueBrickLayout":
      case "blueBrickParts":
      case "assemblePartFiles":
      case "thumbnail":
        throw new Error(`the import worker answered a layout export with ${response.kind}`);
      default: {
        const unhandled: never = response;
        throw new Error(`unhandled import worker response ${String(unhandled)}`);
      }
    }
  }

  async blueBrickParts(
    request: Omit<BlueBrickPartsRequest, "kind">,
  ): Promise<BlueBrickPartPlacements> {
    const { primary } = await this.withCompiler();
    const response = await this.askToRead(primary, { ...request, kind: "blueBrickParts" });
    switch (response.kind) {
      case "blueBrickParts":
        return response.placements;
      case "writeLayout":
        throw new Error(
          `the import worker answered a BlueBrick parts request with ${response.kind}`,
        );
      case "failed":
        throw failureFrom(response);
      case "imported":
      case "placed":
      case "progress":
      case "bundleParts":
      case "rollingDiagnostics":
      case "layoutParts":
      case "assemblePartFiles":
      case "studioSource":
      case "blueBrickLayout":
      case "thumbnail":
        throw new Error(
          `the import worker answered a BlueBrick parts request with ${response.kind}`,
        );
      default: {
        const unhandled: never = response;
        throw new Error(`unhandled import worker response ${String(unhandled)}`);
      }
    }
  }

  async thumbnail(
    request: Omit<ThumbnailRequest, "kind">,
    transfer: Transferable[],
  ): Promise<string> {
    const artist = this.artist ?? this.startArtist();
    const response = await this.ask(artist, { ...request, kind: "thumbnail" }, transfer);
    switch (response.kind) {
      case "thumbnail":
        return response.url;
      case "failed":
        throw new Error(response.message);
      case "imported":
      case "placed":
      case "progress":
      case "bundleParts":
      case "rollingDiagnostics":
      case "layoutParts":
      case "assemblePartFiles":
      case "studioSource":
      case "blueBrickLayout":
      case "blueBrickParts":
      case "writeLayout":
        throw new Error(`the import worker answered a thumbnail request with ${response.kind}`);
      default: {
        const unhandled: never = response;
        throw new Error(`unhandled import worker response ${String(unhandled)}`);
      }
    }
  }

  async modelTable(staged: StagedModelTable): Promise<Uint32Array> {
    const { endpoint, lost } = await this.startedTableWorker();
    const transfer = [staged.words.buffer, staged.floats.buffer];
    for (const job of staged.jobs ?? []) transfer.push(job.words.buffer, job.floats.buffer);
    const response = await Promise.race([
      endpoint.request({ kind: "modelTable", staged }, transfer),
      lost,
    ]);
    switch (response.kind) {
      case "modelTable":
        return response.out;
      case "failed":
        throw new Error(response.message);
      default: {
        const unhandled: never = response;
        throw new Error(`unhandled model table response ${String(unhandled)}`);
      }
    }
  }

  warmCompiler(): void {
    this.withCompiler().catch(() => undefined);
  }

  private startedTableWorker(): Promise<TableWorker> {
    const known = this.tableWorker;
    if (known !== null) return known;
    const starting = this.startTableWorker();
    const forget = (): void => {
      if (this.tableWorker === starting) this.tableWorker = null;
    };
    this.tableWorker = starting;
    starting.then((started) => started.lost.catch(forget), forget);
    return starting;
  }

  private async startTableWorker(): Promise<TableWorker> {
    const module = await this.engineModules.module("layout");
    if (module === null) throw new Error(NO_LAYOUT_MODULE);
    const worker = this.createWorker();
    const endpoint = new RpcEndpoint<
      UseLayoutModuleRequest | ModelTableRequest,
      ModelTableResponse
    >(worker, IMPORT_PROTOCOL);
    const { promise: lost, reject: lose } = Promise.withResolvers<never>();
    lost.catch(() => undefined);
    worker.addEventListener("error", (event) => {
      worker.terminate();
      lose(new Error(event.message));
    });
    endpoint.post({ kind: "useLayoutModule", module });
    return { endpoint, lost };
  }

  compilerIdentity(): Promise<string | null> {
    return this.engineModules.digest("compiler");
  }

  openRecords(request: Omit<OpenRecordsRequest, "kind">): void {
    const primary = this.primary ?? this.startPrimary();
    primary.endpoint.post({ ...request, kind: "openRecords" }, []);
  }

  async prefetchRecords(request: Omit<PrefetchRecordsRequest, "kind">): Promise<void> {
    const { primary } = await this.withCompiler();
    primary.endpoint.post({ ...request, kind: "prefetchRecords" }, []);
  }

  private async withCompiler(): Promise<{ primary: RequestWorker; compiler: PostedCompiler }> {
    const generation = this.generation;
    const compiler = await this.postedCompiler();
    if (generation !== this.generation) throw new ImportCancelled();
    if (this.primary === null && performance.now() - this.silentAt < UNLOADED_IMPORTER_REST_MS) {
      throw new ImporterUnloaded();
    }
    const primary = this.primary ?? this.startPrimary();
    if (primary.compilerKey !== compiler.key) {
      primary.endpoint.post({ kind: "useCompiler", ...compiler }, []);
      primary.compilerKey = compiler.key;
    }
    return { primary, compiler };
  }

  private postedCompiler(): Promise<PostedCompiler> {
    if (this.compiler === null) {
      const loading = this.loadCompiler();
      this.compiler = loading;
      loading.catch(() => {
        if (this.compiler === loading) this.compiler = null;
      });
    }
    return this.compiler;
  }

  private async loadCompiler(): Promise<PostedCompiler> {
    const [module, key] = await Promise.all([
      this.engineModules.module("compiler"),
      this.engineModules.digest("compiler"),
    ]).catch((error: unknown) => {
      throw error instanceof EngineModuleUnreachable ? new ImporterUnloaded(error) : error;
    });
    if (module === null || key === null) throw new Error(NO_COMPILER);
    return { module, key };
  }

  private notified(message: ImportWorkerMessage | ImportWorkerStarted): void {
    const listening = this.listening;
    if (message.kind === "placed" && listening?.ticket === message.ticket) {
      this.placedTicket = message.ticket;
      listening.onPlaced?.(message.placed);
    }
    if (message.kind === "progress" && listening?.ticket === message.ticket) {
      listening.onProgress?.(message.resolved, message.total);
    }
    if (message.kind === "bundleParts" && listening?.ticket === message.ticket) {
      listening.onBundleParts?.(message.partIds);
    }
  }

  private startPrimary(): RequestWorker {
    const primary = this.start((reason) => {
      if (this.primary !== primary) return;
      if (reason instanceof ImporterSilent) this.silentAt = performance.now();
      this.retire(primary, reason);
    });
    this.primary = primary;
    return primary;
  }

  private startArtist(): RequestWorker {
    const artist = this.start((reason) => {
      if (this.artist === artist) this.artist = null;
      artist.worker.terminate();
      artist.lose(reason);
    });
    this.artist = artist;
    return artist;
  }

  private start(onCrash: (reason: Error) => void): RequestWorker {
    const worker = this.createWorker();
    const { promise: lost, reject: lose } = Promise.withResolvers<never>();
    const silence = setTimeout(() => onCrash(new ImporterSilent()), LINK_SILENCE_LIMIT_MS);
    const heard = (): void => clearTimeout(silence);
    worker.addEventListener("message", heard, { once: true });
    lost.catch(heard);
    const started: RequestWorker = {
      worker,
      endpoint: new RpcEndpoint(worker, IMPORT_PROTOCOL),
      lost,
      lose,
      compilerKey: null,
    };
    worker.addEventListener("error", (event) =>
      onCrash(event.message ? new Error(event.message) : new ImporterUnloaded()),
    );
    worker.addEventListener("messageerror", () => onCrash(new Error(UNREADABLE_REPLY)));
    started.endpoint.listen((message) => this.notified(message));
    return started;
  }

  private startHelpers(primary: RequestWorker, compiler: PostedCompiler): void {
    this.releaseHelpers();
    const helpers = Array.from({ length: this.helperCount }, () => this.createWorker());
    const ports = helpers.map((helper) => {
      const channel = new MessageChannel();
      const handoff = new RpcEndpoint<UseCompilerRequest | BakeHelperHandoff, never>(
        helper,
        IMPORT_PROTOCOL,
      );
      handoff.post({ kind: "useCompiler", ...compiler }, []);
      handoff.post({ kind: "serveBakes", port: channel.port2 }, [channel.port2]);
      helper.addEventListener("error", () => {
        if (this.helpers === helpers) this.helperFailed = true;
      });
      return channel.port1;
    });
    primary.endpoint.post({ kind: "useBakeHelpers", ports }, ports);
    this.helpers = helpers;
  }

  private releaseHelpers(): void {
    for (const helper of this.helpers) helper.terminate();
    this.helpers = [];
    this.helperFailed = false;
  }

  private cancelIdleRelease(): void {
    if (this.idleRelease !== null) clearTimeout(this.idleRelease);
    this.idleRelease = null;
  }

  private scheduleIdleRelease(): void {
    if (this.helpers.length === 0) return;
    this.idleRelease = setTimeout(() => {
      this.idleRelease = null;
      this.releaseHelpers();
    }, IDLE_HELPERS_RELEASED_AFTER_MS);
  }
}
