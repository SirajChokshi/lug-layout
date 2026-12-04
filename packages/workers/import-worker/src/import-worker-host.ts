import {
  blueBrickParts,
  layoutParts,
  transferablesOf,
  type BlueBrickLayoutRequest,
  type BlueBrickPartsRequest,
  type ImportWorkerPlaced,
  type ImportWorkerRequest,
  type ImportWorkerResponse,
  type LayoutPartsRequest,
  type RollingDiagnosticsRequest,
  type StudioSourceRequest,
  type UseCompilerRequest,
} from "@brr/import";
import { PartLibraryUnanswered, PartLibraryUnserved } from "@brr/catalog/part-library-failures";
import { IMPORT_PROTOCOL, RpcEndpoint, type BakeHelperHandoff, type RpcPort } from "@brr/rpc";
import { inject, injectable } from "inversify";
import { serveBakes } from "./bake-helper-host.ts";
import type { IBakeHelperRegistry } from "./bake-helper-registry.ts";
import type { ICompilerLoader } from "./compiler-loader.ts";
import type { IImportWorkerService } from "./import-worker-service.ts";
import {
  BAKE_HELPER_REGISTRY,
  COMPILER_LOADER,
  IMPORT_PORT,
  IMPORT_WORKER_SERVICE,
} from "./tokens.ts";

type FailedReply = Extract<ImportWorkerResponse, { readonly kind: "failed" }>;

function failureOf(error: unknown): FailedReply {
  if (error instanceof PartLibraryUnanswered) {
    return {
      kind: "failed",
      message: error.message,
      libraryFailure: { kind: "unanswered", part: error.part },
    };
  }
  if (error instanceof PartLibraryUnserved) {
    return {
      kind: "failed",
      message: error.message,
      libraryFailure: { kind: "unserved", part: error.part },
    };
  }
  return { kind: "failed", message: error instanceof Error ? error.message : String(error) };
}

@injectable()
export class ImportWorkerHost {
  private readonly endpoint: RpcEndpoint<
    ImportWorkerResponse | ImportWorkerPlaced,
    | ImportWorkerRequest
    | RollingDiagnosticsRequest
    | LayoutPartsRequest
    | StudioSourceRequest
    | BlueBrickLayoutRequest
    | BlueBrickPartsRequest
    | UseCompilerRequest
    | BakeHelperHandoff
  >;

  constructor(
    @inject(IMPORT_PORT) port: RpcPort,
    @inject(IMPORT_WORKER_SERVICE) private readonly service: IImportWorkerService,
    @inject(BAKE_HELPER_REGISTRY) private readonly bakeHelpers: IBakeHelperRegistry,
    @inject(COMPILER_LOADER) private readonly compilers: ICompilerLoader,
  ) {
    this.endpoint = new RpcEndpoint(port, IMPORT_PROTOCOL);
  }

  serve(): void {
    this.endpoint.listen((message, id) => {
      switch (message.kind) {
        case "import":
          this.service
            .run(message, (placed) =>
              this.endpoint.post({ kind: "placed", ticket: message.ticket, placed }),
            )
            .then(
              (model) =>
                this.endpoint.reply(id, { kind: "imported", model }, transferablesOf(model)),
              (error: unknown) => this.endpoint.reply(id, failureOf(error)),
            );
          return;
        case "rollingDiagnostics":
          this.service.rollingDiagnostics(message).then(
            (rows) => this.endpoint.reply(id, { kind: "rollingDiagnostics", rows }),
            (error: unknown) => this.endpoint.reply(id, failureOf(error)),
          );
          return;
        case "layoutParts":
          this.compilers
            .load()
            .then(({ compiler }) => layoutParts(compiler, message.fileName, message.text))
            .then(
              (parts) => this.endpoint.reply(id, { kind: "layoutParts", parts }),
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
        case "useCompiler":
          this.compilers.use(message);
          return;
        case "useBakeHelpers":
          this.bakeHelpers.use(message.ports);
          return;
        case "serveBakes":
          serveBakes(message.port, () => this.compilers.load().then(({ compiler }) => compiler));
          return;
        default: {
          const unhandled: never = message;
          throw new Error(`unhandled import worker message ${String(unhandled)}`);
        }
      }
    });
  }
}
