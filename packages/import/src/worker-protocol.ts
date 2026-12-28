import type { BricklinkPartCandidates } from "@brr/catalog";
import type { StagedModelTable } from "@brr/domain";
import type {
  AssembledFileText,
  ChosenFileText,
  PinnedOmrErrataFile,
  UnreadBandDiagnostic,
} from "@brr/schema/bundle";
import type { Reason } from "@brr/schema/outcome";
import type { ConnectorIndexPaths, PartConnectors } from "@brr/catalog/connector-records";
import type { ThumbnailColor, ThumbnailScene } from "@brr/catalog/thumbnail";
import type { LibraryConnectorsIndexRef, ShadowLibraryIndexRef } from "@brr/schema/bundle";
import type {
  BlueBrickBundle,
  BlueBrickLayout,
  BlueBrickPartPlacements,
  BlueBrickPartTarget,
} from "./bluebrick-layout.ts";
import type { LayoutFileInput } from "./layout-file.ts";
import type { LayoutFramePiece, LayoutFrames } from "./layout-frames.ts";
import type { LayoutPart } from "./layout-parts.ts";
import type { LibraryFilesSource } from "./library-listing.ts";
import type { StudioSource } from "./studio-import.ts";
import type { PartReach, PrefetchJob } from "./record-prefetch.ts";
import type { PinnedRecords } from "./library-bake-store.ts";
import type { ImportResult, ImportJob, ModelBake, PlacedImport } from "./model-import.ts";

export interface LdrawTextInput {
  readonly kind: "ldraw";
  readonly job: ImportJob;
}

export interface StudioFileInput {
  readonly kind: "studio";
  readonly job: Omit<ImportJob, "text">;
  readonly bytes: Uint8Array;
  readonly bricklinkParts: BricklinkPartCandidates;
}

export type ImportInput = LdrawTextInput | StudioFileInput;

export interface LibraryBakeSource {
  readonly url: string;
  readonly pin: PinnedRecords;
}

export interface LibraryConnectorsSource {
  readonly url: string;
  readonly pin: LibraryConnectorsIndexRef;
}

export interface ShadowLibrarySource {
  readonly url: string;
  readonly pin: ShadowLibraryIndexRef;
}

export interface ImportSources {
  readonly bundleBaseUrl: string;
  readonly connectorIndexes: ConnectorIndexPaths;
  readonly connectorPacks?: ConnectorIndexPaths;
  readonly connectorVocabulary: string;
  readonly ldrawLibraryUrl?: string;
  readonly libraryBake?: LibraryBakeSource;
  readonly libraryConnectors?: LibraryConnectorsSource;
  readonly shadowLibrary?: ShadowLibrarySource;
  readonly libraryFiles?: LibraryFilesSource;
}

export interface ImportWorkerRequest extends ImportSources {
  readonly kind: "import";
  readonly ticket: number;
  readonly input: ImportInput;
  readonly localBakeHelpers?: number;
}

export interface OpenRecordsRequest extends ImportSources {
  readonly kind: "openRecords";
  readonly job: PrefetchJob;
  readonly reach: PartReach;
}

export interface PrefetchRecordsRequest extends ImportSources {
  readonly kind: "prefetchRecords";
  readonly job: PrefetchJob;
  readonly texts: ReadonlyArray<string>;
}

export interface RollingDiagnosticsRequest {
  readonly kind: "rollingDiagnostics";
  readonly libraryBake: LibraryBakeSource;
  readonly partIds: ReadonlyArray<string>;
}

export type RollingDiagnosticsRows = Readonly<Record<string, ReadonlyArray<UnreadBandDiagnostic>>>;

export interface LayoutPartsRequest {
  readonly kind: "layoutParts";
  readonly fileName: string;
  readonly text: string;
  readonly omrErrata?: PinnedOmrErrataFile | null;
  readonly sourceSha256?: string;
  readonly frames?: ReadonlyArray<LayoutFramePiece>;
}

export interface AssemblePartFilesRequest {
  readonly kind: "assemblePartFiles";
  readonly files: ReadonlyArray<ChosenFileText>;
}

export interface BlueBrickLayoutRequest {
  readonly kind: "blueBrickLayout";
  readonly ldrawLibraryUrl?: string;
  readonly libraryFiles?: LibraryFilesSource;
  readonly bytes: Uint8Array;
  readonly bundle: BlueBrickBundle;
}

export interface WriteLayoutRequest {
  readonly kind: "writeLayout";
  readonly layout: LayoutFileInput;
}

export interface BlueBrickPartsRequest {
  readonly kind: "blueBrickParts";
  readonly bytes: Uint8Array;
  readonly targets: ReadonlyArray<BlueBrickPartTarget>;
}

export interface StudioSourceRequest {
  readonly kind: "studioSource";
  readonly ldrawLibraryUrl?: string;
  readonly libraryFiles?: LibraryFilesSource;
  readonly input: StudioFileInput;
}

export interface PostedCompiler {
  readonly module: WebAssembly.Module;
  readonly key: string;
}

export interface UseCompilerRequest extends PostedCompiler {
  readonly kind: "useCompiler";
}

export interface UseLayoutModuleRequest {
  readonly kind: "useLayoutModule";
  readonly module: WebAssembly.Module;
}

export interface ModelTableRequest {
  readonly kind: "modelTable";
  readonly staged: StagedModelTable;
}

export type ModelTableResponse =
  | { readonly kind: "modelTable"; readonly out: Uint32Array }
  | { readonly kind: "failed"; readonly message: string };

export interface FlushBakesRequest {
  readonly kind: "flushBakes";
  readonly acknowledge?: true;
}

export interface ImportWorkerFlushed {
  readonly kind: "flushed";
}

export interface ThumbnailRequest {
  readonly kind: "thumbnail";
  readonly scene: ThumbnailScene;
  readonly colors: ReadonlyArray<ThumbnailColor>;
}

export type ImportWorkerResponse =
  | { readonly kind: "imported"; readonly model: ImportResult }
  | { readonly kind: "rollingDiagnostics"; readonly rows: RollingDiagnosticsRows }
  | { readonly kind: "assemblePartFiles"; readonly files: ReadonlyArray<AssembledFileText> }
  | {
      readonly kind: "layoutParts";
      readonly parts: ReadonlyArray<LayoutPart>;
      readonly frames?: LayoutFrames;
    }
  | { readonly kind: "blueBrickLayout"; readonly layout: BlueBrickLayout }
  | { readonly kind: "blueBrickParts"; readonly placements: BlueBrickPartPlacements }
  | { readonly kind: "writeLayout"; readonly text: string }
  | { readonly kind: "studioSource"; readonly source: StudioSource }
  | { readonly kind: "thumbnail"; readonly url: string }
  | {
      readonly kind: "failed";
      readonly message: string;
      readonly libraryFailure?: PartLibraryFailure;
      readonly reason?: Reason;
    };

export interface PartLibraryFailure {
  readonly kind: "unanswered" | "unserved";
  readonly part: string;
  readonly status?: number;
}

export interface ImportWorkerPlaced {
  readonly kind: "placed";
  readonly ticket: number;
  readonly placed: PlacedImport;
}

export interface ImportWorkerBundleParts {
  readonly kind: "bundleParts";
  readonly ticket: number;
  readonly partIds: ReadonlyArray<string>;
}

export interface ImportWorkerStarted {
  readonly kind: "started";
}

export interface ImportWorkerProgress {
  readonly kind: "progress";
  readonly ticket: number;
  readonly resolved: number;
  readonly total: number;
}

export function bakeTransferables(bake: ModelBake): Transferable[] {
  return [
    bake.studCover.visibleBits.buffer,
    ...(bake.glyph ? [bake.glyph.buffer] : []),
    ...(bake.cells
      ? [
          bake.cells.footprint.buffer,
          bake.cells.flat.buffer,
          bake.cells.columnBottom.buffer,
          bake.cells.columnTop.buffer,
          bake.cells.footing.instance.buffer,
          bake.cells.footing.cell.buffer,
          ...(bake.cells.partCells
            ? [
                bake.cells.partCells.start.buffer,
                bake.cells.partCells.instance.buffer,
                bake.cells.partCells.cellBox.buffer,
                bake.cells.partCells.heightBox.buffer,
                ...[
                  bake.cells.partCells.surfaces?.vertices.buffer,
                  bake.cells.partCells.surfaces?.indices.buffer,
                  bake.cells.partCells.surfaces?.meshes.buffer,
                  bake.cells.partCells.surfaces?.instanceMesh.buffer,
                  bake.cells.partCells.surfaces?.instanceMatrix.buffer,
                  bake.cells.partCells.aims?.buffer,
                ].filter((buffer): buffer is ArrayBuffer => buffer !== undefined),
              ]
            : []),
        ]
      : []),
    ...[...bake.vehicles, ...(bake.savedVehicles ?? [])].flatMap((vehicle) => [
      vehicle.body.buffer,
      ...vehicle.bogies.map((bogie) => bogie.instances.buffer),
    ]),
  ];
}

function connectorBuffers(connectors: PartConnectors): ArrayBufferLike[] {
  return [
    connectors.gender,
    connectors.source,
    connectors.status,
    connectors.caps,
    connectors.slide,
    connectors.origin,
    connectors.axis,
    connectors.sectionStart,
    connectors.sectionCount,
    connectors.sectionCode,
    connectors.sectionSize,
    connectors.sectionLength,
    connectors.piece,
    connectors.freeFace,
    connectors.freeOrigin,
    connectors.freeAxis,
  ].map((array) => array.buffer);
}

export function transferablesOf(model: ImportResult): Transferable[] {
  return [
    model.partIndex.buffer,
    model.instanceReference.buffer,
    model.ldrawColor.buffer,
    model.matrices.buffer,
    model.partTransforms.buffer,
    model.submodels.parent.buffer,
    model.submodels.matrices.buffer,
    model.submodels.ofPart.buffer,
    ...model.compiled.map((part) => part.glb.buffer),
    ...model.connectors.flatMap((connectors) => (connectors ? connectorBuffers(connectors) : [])),
    ...(model.bake ? bakeTransferables(model.bake) : []),
  ];
}
