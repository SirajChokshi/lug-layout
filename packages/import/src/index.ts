export { bakeFaces } from "./bake-faces.ts";
export {
  BrickCompiler,
  type BakeOutcome,
  type BakePhases,
  type BakeRequest,
  type CompileRequest,
  type LibraryFiles,
  type PartOutcome,
  type RecordFiles,
} from "./brick-compiler.ts";
export { type StudioPart } from "./studio-mapping.ts";
export {
  importStudioFile,
  studioSource,
  type StudioReport,
  type StudioSource,
} from "./studio-import.ts";
export { LdrawMirror, type FetchFunction, type MirrorSource } from "./ldraw-mirror.ts";
export { ShadowMirror, type IShadowLibrary } from "./shadow-mirror.ts";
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
  bundlePartId,
  ModelImportEngine,
  type IBakeHelper,
  type CompiledSource,
  type ImportResult,
  type ImportJob,
  type ImportReport,
  type ImportTimings,
  type ModelBake,
  type PlacedImport,
  type PlacementBake,
  type PlacementListener,
  IGNORE_PLACEMENT,
  type PartConnectorSource,
  type PartResolution,
  type RefusedConnectorRecord,
} from "./model-import.ts";
export { LibraryBakeStore, type IPartRecords } from "./library-bake-store.ts";
export { BundleThenLibraryConnectors, LibraryConnectorStore } from "./library-connector-store.ts";
export { NO_BYTE_CACHE, type IByteCache } from "./verified-files.ts";
export { type ImportedTrack } from "./import-track.ts";
export { PlanGlyphCache } from "./plan-glyph-cache.ts";
export {
  bakeTransferables,
  transferablesOf,
  type ImportInput,
  type ImportWorkerPlaced,
  type ImportWorkerRequest,
  type ImportWorkerResponse,
  type LayoutPartsRequest,
  type StudioSourceRequest,
  type PostedCompiler,
  type ThumbnailRequest,
  type UseCompilerRequest,
  type LibraryBakeSource,
  type ShadowLibrarySource,
  type RollingDiagnosticsRequest,
  type RollingDiagnosticsRows,
} from "./worker-protocol.ts";
export { type BlueBrickIdMapping, type BlueBrickOutcome } from "./bluebrick-mapping.ts";
export { type BlueBrickNoteIssue, type BlueBrickNotes } from "./bluebrick-notes.ts";
