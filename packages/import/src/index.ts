export { BakeCache, type CachedBake, type FreshBake } from "./bake-cache.ts";
export type {
  LayoutColourInput,
  LayoutFieldPose,
  LayoutFileInput,
  LayoutGroupInput,
  LayoutModelInput,
  LayoutPlacementInput,
  LayoutPoseInput,
  LayoutTargetInput,
} from "./layout-file.ts";
export { bakeFaces, type BakeFaces } from "./bake-faces.ts";
export {
  BrickCompiler,
  type BakedModel,
  type OriginFrame,
  type BakeOutcome,
  type BakeInputs,
  type BakePhases,
  type BakeRequest,
  type CompileLod,
  type CompileOutput,
  type CompileRequest,
  type InlinePart,
  type LdrawHeader,
  type LibraryFiles,
  type ModelRead,
  type PartOutcome,
  type PlacementBakeRequest,
  type RecordFiles,
  type VisibilityBakeRequest,
} from "./brick-compiler.ts";
export {
  BricklinkPartsCrosswalk,
  mapStudioParts,
  type BricklinkIdSource,
  type BricklinkToLdraw,
  type LdrawPartExists,
  type StudioColor,
  type StudioMapping,
  type StudioPart,
  type StudioPartOutcome,
} from "./studio-mapping.ts";
export {
  BlueBrickPartMapper,
  MirrorPartResolver,
  type BlueBrickIdMapping,
  type BlueBrickOutcome,
  type BlueBrickPartVia,
  type LdrawPartResolver,
  type ResolvedPart,
} from "./bluebrick-mapping.ts";
export { blueBrickNotes, type BlueBrickNoteIssue, type BlueBrickNotes } from "./bluebrick-notes.ts";
export {
  importStudioFile,
  MirrorPartExists,
  prepareStudioImport,
  studioSource,
  type StudioPrepared,
  type StudioReport,
  type StudioSource,
} from "./studio-import.ts";
export {
  LdrawMirror,
  type FetchFunction,
  type MirrorSource,
  type MirrorStats,
} from "./ldraw-mirror.ts";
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
export { framedLayoutParts } from "./layout-frame-lift.ts";
export {
  type LayoutFrameMember,
  type LayoutFramePiece,
  type LayoutFrames,
} from "./layout-frames.ts";
export {
  layoutParts,
  type AuthoredPlacement,
  type AuthoredTurn,
  type LayoutPart,
} from "./layout-parts.ts";
export { correctedPinnedOmr, withoutByteOrderMark, type CorrectedOmrFile } from "./omr-errata.ts";
export {
  blueBrickLayout,
  blueBrickParts,
  type BlueBrickBundle,
  type BlueBrickLaidPiece,
  type BlueBrickLayout,
  type BlueBrickPartBrick,
  type BlueBrickPartPlacement,
  type BlueBrickPartPlacements,
  type BlueBrickPartTarget,
  type BlueBrickPlan,
  type BlueBrickTrackComponent,
} from "./bluebrick-layout.ts";
export {
  bundlePartId,
  CompiledWheelsets,
  ModelImportEngine,
  type IBakeHelper,
  type ColorIssue,
  type CompiledGlb,
  type CompiledSource,
  type ImportResult,
  type ImportJob,
  type ModelPiece,
  type ImportReport,
  type ImportTimings,
  type LsynthElementLine,
  type LsynthSegment,
  type ModelBake,
  type PlacedImport,
  type PlacementBake,
  type PlacementListener,
  IGNORE_PLACEMENT,
  type BundlePartsListener,
  type PartConnectorSource,
  type PartResolution,
  type RecordReport,
  type RefusedConnectorRecord,
} from "./model-import.ts";
export {
  LibraryBakeStore,
  type IPartRecords,
  type PinnedRecords,
  type RecordOptions,
} from "./library-bake-store.ts";
export {
  BundleThenLibraryConnectors,
  LibraryConnectorStore,
  type LibraryConnectorOptions,
} from "./library-connector-store.ts";
export {
  openRecordIndexes,
  RecordPrefetch,
  type PartReach,
  type PrefetchJob,
} from "./record-prefetch.ts";
export {
  NO_BYTE_CACHE,
  VerifiedFiles,
  type IByteCache,
  type RecordStats,
} from "./verified-files.ts";
export {
  NO_IMPORTED_TRACK,
  type ImportedTrack,
  type DerivedTrackPiece,
  type ImportTrackInputs,
  type PlacedTrackPart,
  type TrackPartOutcome,
  type TrackPartReport,
} from "./import-track.ts";
export type { EmbeddedFile, ImportedPierCourse, ImportedPierCourses } from "./import-piers.ts";
export { PlanGlyphCache } from "./plan-glyph-cache.ts";
export { LayoutModuleTables } from "./layout-module-tables.ts";
export {
  bakeTransferables,
  transferablesOf,
  type FlushBakesRequest,
  type ImportInput,
  type ImportWorkerPlaced,
  type ImportWorkerBundleParts,
  type ImportWorkerFlushed,
  type ImportWorkerProgress,
  type ImportWorkerStarted,
  type ImportSources,
  type ImportWorkerRequest,
  type ImportWorkerResponse,
  type BlueBrickLayoutRequest,
  type BlueBrickPartsRequest,
  type LayoutPartsRequest,
  type AssemblePartFilesRequest,
  type WriteLayoutRequest,
  type ModelTableRequest,
  type ModelTableResponse,
  type StudioSourceRequest,
  type PostedCompiler,
  type OpenRecordsRequest,
  type PrefetchRecordsRequest,
  type ThumbnailRequest,
  type UseCompilerRequest,
  type UseLayoutModuleRequest,
  type LdrawTextInput,
  type LibraryBakeSource,
  type LibraryConnectorsSource,
  type PartLibraryFailure,
  type ShadowLibrarySource,
  type RollingDiagnosticsRequest,
  type RollingDiagnosticsRows,
  type StudioFileInput,
} from "./worker-protocol.ts";
export type { LooseGeometry } from "./brick-compiler.ts";
