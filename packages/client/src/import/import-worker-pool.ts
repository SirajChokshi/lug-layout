import type {
  ImportResult,
  ImportProgressListener,
  ImportWorkerPlaced,
  ImportWorkerProgress,
  ImportWorkerRequest,
  ImportWorkerResponse,
  LayoutPart,
  LayoutPartsRequest,
  LibraryBakeSource,
  PlacementListener,
  PostedCompiler,
  RollingDiagnosticsRequest,
  RollingDiagnosticsRows,
  StudioSource,
  StudioSourceRequest,
  ThumbnailRequest,
  UseCompilerRequest,
} from "@brr/import";
import { PartLibraryUnanswered, PartLibraryUnserved } from "@brr/catalog/part-library-failures";
import { IMPORT_PROTOCOL, RpcEndpoint, type BakeHelperHandoff } from "@brr/rpc";
import { inject, injectable } from "inversify";
import type {
  EngineModuleSource,
  EngineModuleSources,
  IEngineModules,
} from "../engine/engine-modules.ts";
import {
  ENGINE_MODULE_SOURCES,
  ENGINE_MODULES,
  IMPORT_BAKE_HELPERS,
  IMPORT_WORKER_FACTORY,
} from "../tokens.ts";

export type ImportWorkerFactory = () => Worker;

type FailedReply = Extract<ImportWorkerResponse, { readonly kind: "failed" }>;

function failureFrom({ message, libraryFailure }: FailedReply): Error {
  if (libraryFailure === undefined) return new Error(message);
  switch (libraryFailure.kind) {
    case "unanswered":
      return new PartLibraryUnanswered(libraryFailure.part);
    case "unserved":
      return new PartLibraryUnserved(libraryFailure.part);
    default: {
      const unhandled: never = libraryFailure.kind;
      throw new Error(`unhandled part library failure ${String(unhandled)}`);
    }
  }
}

export type ImportRun = Omit<ImportWorkerRequest, "kind" | "ticket">;

export interface IImportWorkerPool {
  run(
    request: ImportRun,
    transfer: Transferable[],
    onPlaced?: PlacementListener,
    onProgress?: ImportProgressListener,
  ): Promise<ImportResult>;
  rollingDiagnostics(
    libraryBake: LibraryBakeSource,
    partIds: ReadonlyArray<string>,
  ): Promise<RollingDiagnosticsRows>;
  layoutParts(request: Omit<LayoutPartsRequest, "kind">): Promise<ReadonlyArray<LayoutPart>>;
  studioSource(request: Omit<StudioSourceRequest, "kind">): Promise<StudioSource>;
  thumbnail(request: Omit<ThumbnailRequest, "kind">, transfer: Transferable[]): Promise<string>;
  warmCompiler(): void;
}

interface Primary {
  readonly worker: Worker;
  readonly endpoint: RpcEndpoint<
    | ImportWorkerRequest
    | RollingDiagnosticsRequest
    | LayoutPartsRequest
    | StudioSourceRequest
    | ThumbnailRequest
    | UseCompilerRequest
    | BakeHelperHandoff,
    ImportWorkerResponse | ImportWorkerPlaced | ImportWorkerProgress
  >;
  readonly crashed: Promise<never>;
  compilerKey: string | null;
}

interface Listening {
  readonly ticket: number;
  readonly onPlaced: PlacementListener | undefined;
  readonly onProgress: ImportProgressListener | undefined;
}

const IDLE_HELPERS_RELEASED_AFTER_MS = 60_000;
const NO_COMPILER = "Can't import models: this build of the app has no model compiler.";

async function compilerKey(source: EngineModuleSource): Promise<string | null> {
  if (source === null) return null;
  if ("url" in source) return source.url;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", source.bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

@injectable()
export class ImportWorkerPool implements IImportWorkerPool {
  private primary: Primary | null = null;
  private helpers: ReadonlyArray<Worker> = [];
  private helperFailed = false;
  private queue: Promise<unknown> = Promise.resolve();
  private idleRelease: ReturnType<typeof setTimeout> | null = null;
  private nextTicket = 1;
  private listening: Listening | null = null;
  private compiler: Promise<PostedCompiler> | null = null;

  constructor(
    @inject(IMPORT_WORKER_FACTORY) private readonly createWorker: ImportWorkerFactory,
    @inject(IMPORT_BAKE_HELPERS) private readonly helperCount: number,
    @inject(ENGINE_MODULES) private readonly engineModules: IEngineModules,
    @inject(ENGINE_MODULE_SOURCES) private readonly engineSources: EngineModuleSources,
  ) {}

  run(
    request: ImportRun,
    transfer: Transferable[],
    onPlaced?: PlacementListener,
    onProgress?: ImportProgressListener,
  ): Promise<ImportResult> {
    const result = this.queue.then(() =>
      this.runAlone(request, transfer, { onPlaced, onProgress }),
    );
    this.queue = result.catch(() => undefined);
    return result;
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
      const response = await Promise.race([
        primary.endpoint.request({ ...request, kind: "import", ticket }, transfer),
        primary.crashed,
      ]);
      switch (response.kind) {
        case "imported":
          if (response.model.report.bakeHelpersFailed > 0) this.releaseHelpers();
          return response.model;
        case "failed":
          throw failureFrom(response);
        case "placed":
        case "progress":
          throw new Error(
            `the import worker replied with a ${response.kind} notice instead of a result`,
          );
        case "rollingDiagnostics":
        case "layoutParts":
        case "studioSource":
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
    const response = await Promise.race([
      primary.endpoint.request({ kind: "rollingDiagnostics", libraryBake, partIds }, []),
      primary.crashed,
    ]);
    switch (response.kind) {
      case "rollingDiagnostics":
        return response.rows;
      case "failed":
        throw failureFrom(response);
      case "imported":
      case "placed":
      case "progress":
      case "layoutParts":
      case "studioSource":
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
    const response = await Promise.race([
      primary.endpoint.request({ ...request, kind: "layoutParts" }, []),
      primary.crashed,
    ]);
    switch (response.kind) {
      case "layoutParts":
        return response.parts;
      case "failed":
        throw failureFrom(response);
      case "imported":
      case "placed":
      case "progress":
      case "rollingDiagnostics":
      case "studioSource":
      case "thumbnail":
        throw new Error(`the import worker answered a layout request with ${response.kind}`);
      default: {
        const unhandled: never = response;
        throw new Error(`unhandled import worker response ${String(unhandled)}`);
      }
    }
  }

  async studioSource(request: Omit<StudioSourceRequest, "kind">): Promise<StudioSource> {
    const { primary } = await this.withCompiler();
    const response = await Promise.race([
      primary.endpoint.request({ ...request, kind: "studioSource" }, []),
      primary.crashed,
    ]);
    switch (response.kind) {
      case "studioSource":
        return response.source;
      case "failed":
        throw failureFrom(response);
      case "imported":
      case "placed":
      case "progress":
      case "rollingDiagnostics":
      case "layoutParts":
      case "thumbnail":
        throw new Error(`the import worker answered a Studio source request with ${response.kind}`);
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
    const primary = this.primary ?? this.startPrimary();
    const response = await Promise.race([
      primary.endpoint.request({ ...request, kind: "thumbnail" }, transfer),
      primary.crashed,
    ]);
    switch (response.kind) {
      case "thumbnail":
        return response.url;
      case "failed":
        throw new Error(response.message);
      case "imported":
      case "placed":
      case "progress":
      case "rollingDiagnostics":
      case "layoutParts":
      case "studioSource":
        throw new Error(`the import worker answered a thumbnail request with ${response.kind}`);
      default: {
        const unhandled: never = response;
        throw new Error(`unhandled import worker response ${String(unhandled)}`);
      }
    }
  }

  warmCompiler(): void {
    this.withCompiler().catch(() => undefined);
  }

  private async withCompiler(): Promise<{ primary: Primary; compiler: PostedCompiler }> {
    const compiler = await this.postedCompiler();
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
      compilerKey(this.engineSources.compiler),
    ]);
    if (module === null || key === null) throw new Error(NO_COMPILER);
    return { module, key };
  }

  private notified(
    message: ImportWorkerResponse | ImportWorkerPlaced | ImportWorkerProgress,
  ): void {
    const listening = this.listening;
    if (message.kind === "placed" && listening?.ticket === message.ticket) {
      listening.onPlaced?.(message.placed);
    }
    if (message.kind === "progress" && listening?.ticket === message.ticket) {
      listening.onProgress?.(message.resolved, message.total);
    }
  }

  private startPrimary(): Primary {
    const worker = this.createWorker();
    const crashed = new Promise<never>((_, reject) =>
      worker.addEventListener("error", (event) => {
        if (this.primary?.worker !== worker) return;
        worker.terminate();
        this.primary = null;
        this.releaseHelpers();
        reject(new Error(event.message));
      }),
    );
    crashed.catch(() => undefined);
    const primary: Primary = {
      worker,
      endpoint: new RpcEndpoint(worker, IMPORT_PROTOCOL),
      crashed,
      compilerKey: null,
    };
    primary.endpoint.listen((message) => this.notified(message));
    this.primary = primary;
    return primary;
  }

  private startHelpers(primary: Primary, compiler: PostedCompiler): void {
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
