import type {
  BlueBrickLayout,
  BlueBrickPartPlacements,
  BlueBrickPartTarget,
  ImportProgressListener,
  ImportResult,
  LayoutFileInput,
  LayoutFramePiece,
  LayoutFrames,
  LayoutPart,
  ModelPiece,
  PlacementListener,
  RollingDiagnosticsRows,
  StudioSource,
} from "@brr/import";
import type { BundleLod, RecordedIdentification } from "@brr/schema/bundle";
import type { IModelImporter, ModelFile } from "./worker-model-importer.ts";

export class ForwardingImporter implements IModelImporter {
  constructor(protected readonly inner: IModelImporter) {}

  importText(
    fileName: string,
    text: string,
    lod?: BundleLod,
    onPlaced?: PlacementListener,
    onProgress?: ImportProgressListener,
  ): Promise<ImportResult> {
    return this.inner.importText(fileName, text, lod, onPlaced, onProgress);
  }

  importStudio(
    fileName: string,
    bytes: Uint8Array,
    lod?: BundleLod,
    onPlaced?: PlacementListener,
    onProgress?: ImportProgressListener,
  ): Promise<ImportResult> {
    return this.inner.importStudio(fileName, bytes, lod, onPlaced, onProgress);
  }

  importPiece(
    fileName: string,
    bytes: Uint8Array,
    piece: ModelPiece,
    lod?: BundleLod,
    recorded?: RecordedIdentification,
  ): Promise<ImportResult> {
    return this.inner.importPiece(fileName, bytes, piece, lod, recorded);
  }

  rollingDiagnostics(
    partIds: ReadonlyArray<string>,
    lod?: BundleLod,
  ): Promise<RollingDiagnosticsRows> {
    return this.inner.rollingDiagnostics(partIds, lod);
  }

  layoutParts(fileName: string, text: string): Promise<ReadonlyArray<LayoutPart>> {
    return this.inner.layoutParts(fileName, text);
  }

  layoutFrames(pieces: ReadonlyArray<LayoutFramePiece>): Promise<LayoutFrames> {
    return this.inner.layoutFrames(pieces);
  }

  writeLayout(layout: LayoutFileInput): Promise<string> {
    return this.inner.writeLayout(layout);
  }

  studioSource(fileName: string, bytes: Uint8Array, lod?: BundleLod): Promise<StudioSource> {
    return this.inner.studioSource(fileName, bytes, lod);
  }

  blueBrickLayout(bytes: Uint8Array): Promise<BlueBrickLayout> {
    return this.inner.blueBrickLayout(bytes);
  }

  blueBrickParts(
    bytes: Uint8Array,
    targets: ReadonlyArray<BlueBrickPartTarget>,
  ): Promise<BlueBrickPartPlacements> {
    return this.inner.blueBrickParts(bytes, targets);
  }

  warmCompiler(): Promise<void> {
    return this.inner.warmCompiler();
  }

  prefetchRecords(files: ReadonlyArray<ModelFile>, lod?: BundleLod): Promise<void> {
    return this.inner.prefetchRecords(files, lod);
  }

  cancelImports(): void {
    this.inner.cancelImports();
  }
}
