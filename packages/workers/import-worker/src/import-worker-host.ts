import {
  LayoutModuleTables,
  blueBrickParts,
  correctedPinnedOmr,
  framedLayoutParts,
  withoutByteOrderMark,
  layoutParts,
  transferablesOf,
  type BlueBrickLayoutRequest,
  type BlueBrickPartsRequest,
  type FlushBakesRequest,
  type ImportWorkerPlaced,
  type ImportWorkerBundleParts,
  type ImportWorkerFlushed,
  type ImportWorkerProgress,
  type ImportWorkerStarted,
  type ImportWorkerRequest,
  type ImportProgressListener,
  type ImportWorkerResponse,
  type AssemblePartFilesRequest,
  type LayoutPartsRequest,
  type ModelTableRequest,
  type ModelTableResponse,
  type OpenRecordsRequest,
  type PrefetchRecordsRequest,
  type RollingDiagnosticsRequest,
  type StudioSourceRequest,
  type ThumbnailRequest,
  type UseCompilerRequest,
  type UseLayoutModuleRequest,
  type WriteLayoutRequest,
} from "@brr/import";
import { PartLibraryUnanswered, PartLibraryUnserved } from "@brr/catalog/part-library-failures";
import { ReasonError } from "@brr/schema/outcome";
import { IMPORT_PROTOCOL, RpcEndpoint, type BakeHelperHandoff, type RpcPort } from "@brr/rpc";
import { inject, injectable } from "inversify";
import { serveBakes } from "./bake-helper-host.ts";
import type { IBakeHelperRegistry } from "./bake-helper-registry.ts";
import type { ICompilerLoader } from "./compiler-loader.ts";
import type { IHeldWrites } from "./held-writes.ts";
import type { IImportWorkerService } from "./import-worker-service.ts";
import { thumbnailDataUrl } from "./thumbnail-png.ts";
import {
  BAKE_HELPER_REGISTRY,
  BAKE_WRITES,
  COMPILER_LOADER,
  IMPORT_PORT,
  IMPORT_WORKER_SERVICE,
} from "./tokens.ts";

const PROGRESS_POST_INTERVAL_MS = 100;

type FailedReply = Extract<ImportWorkerResponse, { readonly kind: "failed" }>;

const NO_LAYOUT_MODULE = "the import worker was never given the layout module";

function failureOf(error: unknown): FailedReply {
  if (error instanceof PartLibraryUnanswered) {
    return {
      kind: "failed",
      message: error.message,
      libraryFailure: { kind: "unanswered", part: error.part },
    };
  }
  if (error instanceof PartLibraryUnserved) {
    const status = error.status === null ? {} : { status: error.status };
    return {
      kind: "failed",
      message: error.message,
      libraryFailure: { kind: "unserved", part: error.part, ...status },
    };
  }
  if (error instanceof ReasonError) {
    return { kind: "failed", message: error.message, reason: error.reason };
  }
  return { kind: "failed", message: error instanceof Error ? error.message : String(error) };
}

@injectable()
export class ImportWorkerHost {
  private modelTables: LayoutModuleTables | null = null;
  private readonly endpoint: RpcEndpoint<
    | ImportWorkerResponse
    | ImportWorkerPlaced
    | ImportWorkerProgress
    | ImportWorkerStarted
    | ImportWorkerBundleParts
    | ImportWorkerFlushed
    | ModelTableResponse,
    | ImportWorkerRequest
    | RollingDiagnosticsRequest
    | LayoutPartsRequest
    | AssemblePartFilesRequest
    | WriteLayoutRequest
    | StudioSourceRequest
    | BlueBrickLayoutRequest
    | BlueBrickPartsRequest
    | ThumbnailRequest
    | UseCompilerRequest
    | UseLayoutModuleRequest
    | ModelTableRequest
    | FlushBakesRequest
    | OpenRecordsRequest
    | PrefetchRecordsRequest
    | BakeHelperHandoff
  >;

  constructor(
    @inject(IMPORT_PORT) port: RpcPort,
    @inject(IMPORT_WORKER_SERVICE) private readonly service: IImportWorkerService,
    @inject(BAKE_HELPER_REGISTRY) private readonly bakeHelpers: IBakeHelperRegistry,
    @inject(COMPILER_LOADER) private readonly compilers: ICompilerLoader,
    @inject(BAKE_WRITES) private readonly bakeWrites: IHeldWrites,
  ) {
    this.endpoint = new RpcEndpoint(port, IMPORT_PROTOCOL);
  }

  private progressPoster(ticket: number): {
    readonly report: ImportProgressListener;
    readonly flush: () => void;
  } {
    let postedAt = Number.NEGATIVE_INFINITY;
    let latest: { readonly resolved: number; readonly total: number } | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const post = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (latest === null) return;
      postedAt = performance.now();
      this.endpoint.post({ kind: "progress", ticket, ...latest });
      latest = null;
    };
    return {
      report: (resolved, total) => {
        latest = { resolved, total };
        const wait = PROGRESS_POST_INTERVAL_MS - (performance.now() - postedAt);
        if (wait <= 0) post();
        else timer ??= setTimeout(post, wait);
      },
      flush: post,
    };
  }

  serve(): void {
    this.endpoint.listen((message, id) => {
      switch (message.kind) {
        case "import": {
          const progress = this.progressPoster(message.ticket);
          this.service
            .run(
              message,
              (placed) => this.endpoint.post({ kind: "placed", ticket: message.ticket, placed }),
              progress.report,
              (partIds) =>
                this.endpoint.post({ kind: "bundleParts", ticket: message.ticket, partIds }),
            )
            .then(
              (model) => {
                progress.flush();
                this.endpoint.reply(id, { kind: "imported", model }, transferablesOf(model));
              },
              (error: unknown) => {
                progress.flush();
                this.endpoint.reply(id, failureOf(error));
              },
            );
          return;
        }
        case "rollingDiagnostics":
          this.service.rollingDiagnostics(message).then(
            (rows) => this.endpoint.reply(id, { kind: "rollingDiagnostics", rows }),
            (error: unknown) => this.endpoint.reply(id, failureOf(error)),
          );
          return;
        case "layoutParts":
          this.compilers
            .load()
            .then(async ({ compiler }) =>
              message.frames === undefined
                ? {
                    parts: framedLayoutParts(
                      compiler,
                      layoutParts(
                        compiler,
                        message.fileName,
                        (
                          await correctedPinnedOmr(
                            message.text,
                            message.omrErrata ?? null,
                            message.sourceSha256,
                          )
                        )?.text ?? withoutByteOrderMark(message.text),
                      ),
                    ),
                  }
                : { parts: [], frames: compiler.layoutFrames(message.frames) },
            )
            .then(
              (reply) => this.endpoint.reply(id, { kind: "layoutParts", ...reply }),
              (error: unknown) => this.endpoint.reply(id, failureOf(error)),
            );
          return;
        case "writeLayout":
          this.compilers
            .load()
            .then(({ compiler }) => compiler.writeLayout(message.layout))
            .then(
              (text) => this.endpoint.reply(id, { kind: "writeLayout", text }),
              (error: unknown) => this.endpoint.reply(id, failureOf(error)),
            );
          return;
        case "assemblePartFiles":
          this.compilers
            .load()
            .then(({ compiler }) => compiler.assemblePartFiles(message.files))
            .then(
              (files) => this.endpoint.reply(id, { kind: "assemblePartFiles", files }),
              (error: unknown) => this.endpoint.reply(id, failureOf(error)),
            );
          return;
        case "blueBrickLayout":
          this.service.blueBrickLayout(message).then(
            (layout) => this.endpoint.reply(id, { kind: "blueBrickLayout", layout }),
            (error: unknown) => this.endpoint.reply(id, failureOf(error)),
          );
          return;
        case "blueBrickParts":
          this.compilers
            .load()
            .then(({ compiler }) => blueBrickParts(compiler, message.bytes, message.targets))
            .then(
              (placements) => this.endpoint.reply(id, { kind: "blueBrickParts", placements }),
              (error: unknown) => this.endpoint.reply(id, failureOf(error)),
            );
          return;
        case "studioSource":
          this.service.studioSource(message).then(
            (source) => this.endpoint.reply(id, { kind: "studioSource", source }),
            (error: unknown) => this.endpoint.reply(id, failureOf(error)),
          );
          return;
        case "thumbnail":
          thumbnailDataUrl(message).then(
            (url) => this.endpoint.reply(id, { kind: "thumbnail", url }),
            (error: unknown) => this.endpoint.reply(id, failureOf(error)),
          );
          return;
        case "useCompiler":
          this.compilers.use(message);
          return;
        case "useLayoutModule":
          this.modelTables = new LayoutModuleTables(message.module);
          return;
        case "modelTable":
          this.replyModelTable(id, message);
          return;
        case "useBakeHelpers":
          this.bakeHelpers.use(message.ports);
          return;
        case "serveBakes":
          serveBakes(message.port, () => this.compilers.load(), this.bakeWrites);
          return;
        case "openRecords":
          this.service.openRecords(message).catch(() => undefined);
          return;
        case "prefetchRecords":
          this.service.prefetchRecords(message).catch(() => undefined);
          return;
        case "flushBakes":
          if (message.acknowledge === true) {
            void this.bakeWrites
              .flush()
              .catch(() => undefined)
              .then(() => this.endpoint.post({ kind: "flushed" }));
          } else {
            void this.bakeWrites.flush();
          }
          return;
        default: {
          const unhandled: never = message;
          throw new Error(`unhandled import worker message ${String(unhandled)}`);
        }
      }
    });
    this.endpoint.post({ kind: "started" });
  }

  private replyModelTable(id: number, { staged }: ModelTableRequest): void {
    try {
      if (this.modelTables === null) throw new Error(NO_LAYOUT_MODULE);
      const out = this.modelTables.modelTable(staged);
      this.endpoint.reply(id, { kind: "modelTable", out }, [out.buffer]);
    } catch (error) {
      this.endpoint.reply(id, failureOf(error));
    }
  }
}
