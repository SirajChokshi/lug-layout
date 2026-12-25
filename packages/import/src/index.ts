export { BakeCache, type CachedBake, type FreshBake } from "./bake-cache.ts";
export { bakeFaces } from "./bake-faces.ts";
export {
  BrickCompiler,
  type BakeOutcome,
  type BakePhases,
  type BakeRequest,
  type CompileRequest,
  type LdrawHeader,
  type LibraryFiles,
  type PartOutcome,
  type RecordFiles,
} from "./brick-compiler.ts";
export type { StudioPart } from "./studio-mapping.ts";
export type { BlueBrickIdMapping, BlueBrickOutcome } from "./bluebrick-mapping.ts";
export type { BlueBrickNoteIssue, BlueBrickNotes } from "./bluebrick-notes.ts";
export {
  importStudioFile,
  studioSource,
  type StudioReport,
  type StudioSource,
} from "./studio-import.ts";
export { LdrawMirror, type FetchFunction, type MirrorSource } from "./ldraw-mirror.ts";
export { ShadowMirror, type IShadowLibrary } from "./shadow-mirror.ts";
export {
  countingFetch,
  PartFileCount,
  UNCOUNTED_FILES,
  type ImportProgressListener,
} from "./import-progress.ts";
export {
  LibraryListing,
  type ILibraryListing,
  type LibraryFilesSource,
  type ListedFiles,
} from "./library-listing.ts";
export {
  layoutParts,
  type AuthoredPlacement,
  type AuthoredTurn,
  type LayoutPart,
} from "./layout-parts.ts";
export {
  blueBrickLayout,
  blueBrickParts,
  type BlueBrickBundle,
  type BlueBrickLayout,
  type BlueBrickPartPlacement,
  type BlueBrickPartPlacements,
  type BlueBrickPartTarget,
  type BlueBrickPlan,
} from "./bluebrick-layout.ts";
export {
  bundlePartId,
  CompiledWheelsets,
  ModelImportEngine,
  type IBakeHelper,
  type CompiledSource,
  type ImportResult,
  type ImportJob,
  type ModelPiece,
  type ImportReport,
  type ImportTimings,
  type LsynthElementLine,
  type ModelBake,
  type PlacedImport,
  type PlacementBake,
  type PlacementListener,
  IGNORE_PLACEMENT,
  type BundlePartsListener,
  type PartConnectorSource,
  type PartResolution,
  type RefusedConnectorRecord,
} from "./model-import.ts";
export { LibraryBakeStore, type IPartRecords } from "./library-bake-store.ts";
export { BundleThenLibraryConnectors, LibraryConnectorStore } from "./library-connector-store.ts";
export { RecordPrefetch, type PrefetchJob } from "./record-prefetch.ts";
export { NO_BYTE_CACHE, type IByteCache } from "./verified-files.ts";
export type { ImportedTrack } from "./import-track.ts";
export { PlanGlyphCache } from "./plan-glyph-cache.ts";
export {
  bakeTransferables,
  transferablesOf,
  type FlushBakesRequest,
  type ImportInput,
  type ImportWorkerPlaced,
  type ImportWorkerBundleParts,
  type ImportWorkerProgress,
  type ImportSources,
  type ImportWorkerRequest,
  type ImportWorkerResponse,
  type BlueBrickLayoutRequest,
  type BlueBrickPartsRequest,
  type LayoutPartsRequest,
  type StudioSourceRequest,
  type PostedCompiler,
  type PrefetchRecordsRequest,
  type ThumbnailRequest,
  type UseCompilerRequest,
  type LibraryBakeSource,
  type ShadowLibrarySource,
  type RollingDiagnosticsRequest,
  type RollingDiagnosticsRows,
} from "./worker-protocol.ts";
