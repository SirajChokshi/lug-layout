import { connectorRecordIssues } from "@brr/catalog/connector-license";
import {
  partConnectors,
  type ConnectorLoad,
  type PartConnectors,
} from "@brr/catalog/connector-records";
import type {
  BakedModel,
  BakeOutcome,
  BakeInputs,
  BakePhases,
  BakeRequest,
  BrickCompiler,
  CompileLod,
  Failure,
  FailureKind,
  InlineOutcome,
  InlinePart,
  LdrawHeader,
  LibraryFiles,
  LooseGeometry,
  ModelLsynth,
  ModelRead,
  PartOutcome,
  PlacementBakeRequest,
  RecordFiles,
  VisibilityBakeRequest,
} from "./brick-compiler.ts";
import {
  customClosure,
  mpdSections,
  normalizeReference,
  renameReferences,
  withoutReservedPaths,
  type CustomClosure,
  type CustomCycle,
  type CustomSource,
} from "./custom-parts.ts";
import {
  definedCodes,
  definitionText,
  ownColors,
  ownSections,
  placingOwnColors,
  type OwnColors,
} from "./own-part-colors.ts";
import { isDirectColor, MAIN_COLOR } from "@brr/catalog/colors";
import { parseGlb } from "@brr/catalog/glb";
import {
  CONNECTIVITY_LICENSE,
  CONNECTOR_SOURCE,
  CONNECTOR_STATUS,
  submodelTreeFits,
  type CompilerColor,
  type CompilerFlexibleDonors,
  type CompilerVehicles,
  type FileColor,
  type InferredConnectorRecords,
  type KeptAuthored,
  type LibraryBakePart,
  type MalformedFinding,
  type ModelErratum,
  type PierScreen,
  type PinnedOmrErrataFile,
  type PrimitiveConnectorTable,
  type RecordedIdentification,
  type SectionVocabulary,
  type ShadowPatchManifest,
} from "@brr/schema/bundle";
import { COMPILER_WIRE } from "@brr/schema/compiler-wire";
import type { PieceSeat } from "@brr/schema/world";
import { MODEL_ROOT, type SubmodelInstances } from "@brr/domain";
import { CORE_REASON, reasonFor, type Reason } from "@brr/schema/outcome";
import type { IPartRecords } from "./library-bake-store.ts";
import type { LdrawMirror, MirrorSource, MirrorStats, Probe } from "./ldraw-mirror.ts";
import type { BakeCache, CachedBake } from "./bake-cache.ts";
import type { CachedGlyph, PlanGlyphCache } from "./plan-glyph-cache.ts";
import { isShadowLibraryPath, type IShadowLibrary } from "./shadow-mirror.ts";
import type { StudioReport } from "./studio-import.ts";
import { TimeSpent } from "./time-spent.ts";
import { bakeFaces, type BakeFaces } from "./bake-faces.ts";
import {
  importedTrack,
  libraryReference,
  pairedRailsOf,
  type PairedRails,
  NO_IMPORTED_TRACK,
  placedLibraryReport,
  trackReport,
  withoutExtension,
  type ImportedTrack,
  type ImportTrackInputs,
  type PoolWheelset,
  type TrackPartReport,
} from "./import-track.ts";
import { sha256Hex, type RecordStats } from "./verified-files.ts";
import {
  importedPierCourses,
  libraryPartReference,
  NO_PIER_COURSES,
  type ImportedPierCourses,
  type PierCandidate,
} from "./import-piers.ts";
import { correctedPinnedOmr, withoutByteOrderMark } from "./omr-errata.ts";

export interface ImportJob {
  readonly fileName: string;
  readonly text: string;
  readonly lod: CompileLod;
  readonly source: MirrorSource;
  readonly studPrimitives: ReadonlyArray<string>;
  readonly unofficialAllowlist: ReadonlyArray<string>;
  readonly primitives: PrimitiveConnectorTable | null;
  readonly sectionVocabulary: SectionVocabulary;
  readonly flexibleDonors?: CompilerFlexibleDonors | null;
  readonly cavityProbe: string;
  readonly axleProbe?: string;
  readonly bundlePartIds: ReadonlyArray<string>;
  readonly ldconfigCodes: ReadonlyArray<number>;
  readonly colors: ReadonlyArray<CompilerColor>;
  readonly tableDepthLdu: number;
  readonly vehicles: CompilerVehicles | null;
  readonly track: ImportTrackInputs | null;
  readonly piece?: ModelPiece;
  readonly recordedIdentification?: RecordedIdentification;
  readonly omrErrata?: PinnedOmrErrataFile | null;
  readonly sourceSha256?: string;
}

function recordedOf({ recordedIdentification }: Pick<ImportJob, "recordedIdentification">): {
  readonly recordedIdentification?: RecordedIdentification;
} {
  return recordedIdentification === undefined ? {} : { recordedIdentification };
}

function recordedInBakeSource(
  { recordedIdentification }: Pick<ImportJob, "recordedIdentification">,
  renames: ReadonlyMap<string, string>,
): { readonly recordedIdentification?: RecordedIdentification } {
  if (recordedIdentification === undefined) return {};
  const undrawnSections = recordedIdentification.undrawnSections.map(
    (section) => renames.get(normalizeReference(section)) ?? section,
  );
  return { recordedIdentification: { ...recordedIdentification, undrawnSections } };
}

export interface ModelPiece {
  readonly instances: ReadonlyArray<number>;
  readonly drawn: number;
  readonly seat?: PieceSeat;
}

interface Counted {
  readonly reference: string;
  readonly official: string;
  readonly instances: number;
}

type CustomOrigin = "mpd" | "inlineDiffers" | "studio";

interface InlineDifference {
  readonly colorsMatch: boolean;
  readonly inlineColors: ReadonlyArray<number>;
  readonly officialColors: ReadonlyArray<number>;
  readonly maxMeasuredDistanceLdu: number;
  readonly surfaceWithinWeld: boolean;
  readonly weldEpsilonLdu: number;
}

type ConnectorSourceName = keyof typeof CONNECTOR_SOURCE;

interface CustomConnectorCounts {
  readonly total: number;
  readonly bySource: Readonly<Record<ConnectorSourceName, number>>;
  readonly unverified: number;
}

export type PartResolution =
  | (Counted & { readonly kind: "bundle"; readonly partId: string })
  | (Counted & {
      readonly kind: "custom";
      readonly partId: string;
      readonly origin: CustomOrigin;
      readonly file: string;
      readonly header: LdrawHeader;
      readonly sourceFiles: number;
      readonly connectors: CustomConnectorCounts | null;
      readonly difference: InlineDifference | null;
      readonly unknownColors: ReadonlyArray<number>;
    })
  | (Counted & {
      readonly kind: "customRefused";
      readonly origin: CustomOrigin;
      readonly gate: FailureKind | "empty";
      readonly path: string;
      readonly message: string;
      readonly difference: InlineDifference | null;
    })
  | (Counted & {
      readonly kind: "compiled";
      readonly partId: string;
      readonly file: string;
      readonly header: LdrawHeader;
      readonly sourceFiles: number;
    })
  | (Counted & { readonly kind: "notInLibrary"; readonly definedInline: boolean })
  | (Counted & { readonly kind: "missingSubfile"; readonly missing: string; readonly from: string })
  | (Counted & {
      readonly kind: "rejected";
      readonly gate: "unofficial";
      readonly path: string;
      readonly message: string;
    })
  | (Counted & InlineDifference & { readonly kind: "inlineDiffers" })
  | (Counted & {
      readonly kind: "malformed";
      readonly findings: ReadonlyArray<MalformedFinding>;
      readonly message: string;
    })
  | (Counted & {
      readonly kind: "tooLarge";
      readonly cause: "beyondAddressSpace" | "memoryUnavailable";
      readonly message: string;
    })
  | (Counted & { readonly kind: "failed"; readonly message: string });

export interface ColorIssue {
  readonly code: number;
  readonly instances: number;
}

export interface MainColorPart {
  readonly part: string;
  readonly instances: number;
}

export interface ImportTimings {
  readonly readMs: number;
  readonly resolveMs: number;
  readonly bakeMs: number;
  readonly totalMs: number;
  readonly placementMs: number;
  readonly recordFetchMs: number;
  readonly compileMs: number;
  readonly ldrawFetchMs: number;
  readonly shadowFetchMs: number;
  readonly trackMs: number;
  readonly bakePhases: BakePhases | null;
  readonly coverPhases: BakePhases | null;
}

export interface ImportReport {
  readonly fileName: string;
  readonly mirror: MirrorSource;
  readonly lod: CompileLod;
  readonly sections: ReadonlyArray<LdrawHeader>;
  readonly instanceCount: number;
  readonly drawnInstanceCount: number;
  readonly parts: ReadonlyArray<PartResolution>;
  readonly inlineParts: ReadonlyArray<InlinePart>;
  readonly looseGeometry: ReadonlyArray<LooseGeometry>;
  readonly damagedLines: ReadonlyArray<number>;
  readonly flexiblePaths: ReadonlyArray<FlexiblePathReport>;
  readonly fileColors: ReadonlyArray<FileColor>;
  readonly unknownColors: ReadonlyArray<ColorIssue>;
  readonly directColors: ReadonlyArray<number>;
  readonly mainColorParts: ReadonlyArray<MainColorPart>;
  readonly compileRounds: number;
  readonly withoutConnectorRecords: ReadonlyArray<string>;
  readonly refusedConnectorRecords: ReadonlyArray<RefusedConnectorRecord>;
  readonly bakeRounds: number;
  readonly bakeIssue: Reason | null;
  readonly vehicleIssue: string | null;
  readonly omrErrata?: ReadonlyArray<ModelErratum>;
  readonly vehicleRuns?: boolean;
  readonly bakeHelpersFailed: number;
  readonly bakeShards: number;
  readonly bakeShardsFromCache: number;
  readonly glyphFromCache: boolean;
  readonly fetched: MirrorStats;
  readonly records: RecordReport | null;
  readonly shadowLibrary: RecordStats | null;
  readonly timings: ImportTimings;
  readonly track: ReadonlyArray<TrackPartReport>;
}

export interface RecordReport {
  readonly pinnedParts: number;
  readonly bakedFromRecords: number;
  readonly fetched: number;
  readonly cached: number;
  readonly bytes: number;
}

interface ImportedSubmodels extends SubmodelInstances {
  readonly parent: Int32Array;
  readonly ofPart: Int32Array;
  readonly names: ReadonlyArray<string>;
}

export type CompiledSource = "library-bake" | "import";

export interface CompiledGlb {
  readonly partId: string;
  readonly glb: Uint8Array;
  readonly source: CompiledSource;
}

export type ModelBake = Omit<
  BakedModel,
  "status" | "recordedParts" | "resumedParts" | "phases" | "keptAuthored"
>;

export type PlacementBake = Omit<ModelBake, "studCover" | "glyph" | "glyphIssue">;

export interface PlacedImport extends Omit<ImportResult, "bake" | "report" | "studio" | "track"> {
  readonly sections: ReadonlyArray<LdrawHeader>;
  readonly fileInstanceCount: number;
  readonly refusedConnectorRecords: ReadonlyArray<RefusedConnectorRecord>;
  readonly bake: PlacementBake;
}

export type PlacementListener = (placed: PlacedImport) => void;

export const IGNORE_PLACEMENT: PlacementListener = () => undefined;

export type BundlePartsListener = (partIds: ReadonlyArray<string>) => void;

export const IGNORE_BUNDLE_PARTS: BundlePartsListener = () => undefined;

export interface IBakeHelper {
  bake(
    request: BakeRequest,
    library: LibraryFiles,
    records: RecordFiles | null,
  ): Promise<CachedBake>;
  useFlexibleDonors?(donors: CompilerFlexibleDonors | null): void;
}

export interface ImportResult {
  readonly report: ImportReport;
  readonly partIds: ReadonlyArray<string>;
  readonly instanceCount: number;
  readonly partIndex: Uint32Array;
  readonly instanceReference: Uint32Array;
  readonly ldrawColor: Uint32Array;
  readonly fileColors: ReadonlyArray<FileColor>;
  readonly matrices: Float32Array;
  readonly partTransforms: Float64Array;
  readonly shape: string | null;
  readonly submodels: ImportedSubmodels;
  readonly compiled: ReadonlyArray<CompiledGlb>;
  readonly connectors: ReadonlyArray<PartConnectors | null>;
  readonly bake: ModelBake | null;
  readonly track: ImportedTrack;
  readonly pierCourses?: ImportedPierCourses;
  readonly lsynth: ReadonlyArray<LsynthElementLine>;
  readonly studio?: StudioReport;
}

export interface PartConnectorSource {
  read(partId: string): Promise<ConnectorLoad>;
}

export interface RefusedConnectorRecord {
  readonly partId: string;
  readonly reason: string;
  readonly unread?: true;
}

const MAX_COMPILE_ROUNDS = 64;

function refusedRecords(
  partIds: ReadonlyArray<string>,
  loads: ReadonlyArray<ConnectorLoad>,
): ReadonlyArray<RefusedConnectorRecord> {
  return partIds.flatMap((partId, index) => {
    const load = loads[index];
    if (load?.kind !== "refused") return [];
    const { reason, unread } = load;
    return [{ partId, reason, ...(unread === undefined ? {} : { unread }) }];
  });
}

function loadedConnectors(loads: ReadonlyArray<ConnectorLoad>): Array<PartConnectors | null> {
  return loads.map((load) => (load.kind === "loaded" ? load.connectors : null));
}

function pierScreen({
  count,
  gender,
  caps,
  slide,
  group,
  origin,
  axis,
  sectionStart,
  sectionCount,
  sectionCode,
  sectionSize,
  sectionLength,
  unreadable,
}: PartConnectors): PierScreen {
  return {
    unreadable: unreadable.length > 0,
    faces: Array.from({ length: count }, (_, face) => {
      const along = axis[face] ?? FREE_AXIS;
      const start = sectionStart[face] ?? 0;
      return {
        gender: gender[face] ?? 0,
        origin:
          along === FREE_AXIS
            ? null
            : [
                origin[face * VECTOR_FLOATS] ?? 0,
                origin[face * VECTOR_FLOATS + 1] ?? 0,
                origin[face * VECTOR_FLOATS + 2] ?? 0,
              ],
        direction: along === FREE_AXIS ? null : along,
        caps: caps[face] ?? 0,
        slide: (slide[face] ?? 0) !== 0,
        group: (group[face] ?? "") === "" ? null : (group[face] ?? null),
        sections: Array.from(
          { length: sectionCount[face] ?? 0 },
          (_unused, section): [number, number, number] => [
            sectionCode[start + section] ?? 0,
            sectionSize[start + section] ?? 0,
            sectionLength[start + section] ?? 0,
          ],
        ),
      };
    }),
  };
}
const NOTHING_INFERRED: ReadonlyArray<string> = [];
const RESOLVER_DIRECTORIES: ReadonlyArray<string> = ["p/8/", "parts/", "p/"];
const NOTHING_PROBED: Probe = { found: new Map(), absent: [] };
export const RECORDED_LOD: CompileLod = "standard";
const PRIMARY_SLICES = 1;
const HELPER_SLICES = 2;
const HELPER_DEADLINE_PER_PRIMARY_MS = 4;
const HELPER_DEADLINE_SLACK_MS = 5_000;
export const FETCH_CONCURRENCY = 16;
const MATRIX_FLOATS = 12;
const VECTOR_FLOATS = 3;
const FREE_AXIS = COMPILER_WIRE.free.axis;
const MATRIX_TRANSLATION_X = 3;
const MATRIX_TRANSLATION_Z = 11;
const UNCACHED_GLYPH: CachedGlyph = { glyph: null, keep: async () => undefined };

function bitCount(word: number): number {
  let bits = word - ((word >>> 1) & 0x55555555);
  bits = (bits & 0x33333333) + ((bits >>> 2) & 0x33333333);
  return (((bits + (bits >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function settledWithin<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    const settle = (value: T | null): void => {
      clearTimeout(timer);
      resolve(value);
    };
    promise.then(settle, () => settle(null));
  });
}

function recordedMs(shard: CachedBake | null): number {
  if (shard === null || !shard.cached || shard.outcome.status !== "baked") return 0;
  const { decodeMs, compileMs, latticeMs, coverMs, vehiclesMs } = shard.outcome.phases;
  return decodeMs + compileMs + latticeMs + coverMs + vehiclesMs;
}

function asksForHeldFiles(outcome: BakeOutcome, library: ImportLibrary): boolean {
  return (
    outcome.status === "need" &&
    outcome.paths.every((path) => library.files.has(path) || library.absent.has(path))
  );
}

function joinedShards(
  primary: BakedModel,
  others: ReadonlyArray<BakedModel>,
): Omit<ModelBake, "glyph" | "glyphIssue"> {
  const {
    status: _baked,
    recordedParts: _recorded,
    resumedParts: _resumed,
    phases: _phases,
    glyph: _glyph,
    glyphIssue: _glyphIssue,
    keptAuthored: _keptAuthored,
    ...bake
  } = primary;
  const { studs } = primary.studCover;
  const visibleBits = primary.studCover.visibleBits.slice();
  for (const other of others) {
    const bits = other.studCover.visibleBits;
    if (other.studCover.studs !== studs || bits.length !== visibleBits.length) {
      throw new Error(`a bake shard covers ${other.studCover.studs} studs, not ${studs}`);
    }
    for (let word = 0; word < visibleBits.length; word++) {
      visibleBits[word] = (visibleBits[word] ?? 0) & (bits[word] ?? 0);
    }
  }
  let visible = 0;
  for (let word = 0; word < visibleBits.length; word++) visible += bitCount(visibleBits[word] ?? 0);
  return {
    ...bake,
    studCover: { studs, covered: studs - visible, visibleBits },
  };
}

function withPartsByFileName(outcome: BakeOutcome): BakeOutcome {
  if (outcome.status !== "baked") return outcome;
  return {
    ...outcome,
    vehicleIssue: outcome.vehicleIssue === null ? null : withoutReservedPaths(outcome.vehicleIssue),
    ...(outcome.savedVehicleIssue == null
      ? {}
      : { savedVehicleIssue: withoutReservedPaths(outcome.savedVehicleIssue) }),
  };
}

function placementBake(baked: BakedModel): PlacementBake {
  return {
    lattice: baked.lattice,
    originFrame: baked.originFrame ?? null,
    latticeIssue: baked.latticeIssue,
    latticeReason: baked.latticeReason,
    seatRefusals: baked.seatRefusals,
    offGridInstances: baked.offGridInstances ?? [],
    cells: baked.cells,
    vehicles: baked.vehicles,
    vehicleIssue: baked.vehicleIssue,
    ...(baked.savedVehicles === undefined
      ? {}
      : {
          savedVehicles: baked.savedVehicles,
          savedVehicleIssue: baked.savedVehicleIssue ?? null,
        }),
  };
}

function trackPoseParts(track: ImportTrackInputs | null): ReadonlyArray<string> {
  if (track === null) return [];
  return [
    ...new Set([
      ...track.catalogParts,
      ...track.placedBy.map(({ part }) => libraryReference(part)),
    ]),
  ];
}

function ownTrackReferences(track: ImportedTrack, custom: CustomPass): ReadonlyArray<string> {
  const tracked = new Set([
    ...track.pieces.map(({ part }) => part),
    ...track.placed.map(({ partId }) => partId),
  ]);
  return custom.parts.flatMap((part) =>
    "partId" in part && tracked.has(part.partId)
      ? [part.reference, custom.renames.get(part.reference) ?? part.reference]
      : [],
  );
}

export function bundlePartId(reference: string): string {
  return `ldraw:${reference.replace(/(\.dat)+$/u, "").replaceAll("/", "-")}`;
}

interface Outcomes {
  readonly parts: Map<string, Exclude<PartOutcome, { status: "need" }>>;
  readonly inline: Map<string, Exclude<InlineOutcome, { status: "need" }>>;
  readonly rounds: number;
  readonly weldEpsilonLdu: number;
  readonly fromLibraryBake: ReadonlySet<string>;
}

interface ImportLibrary extends LibraryFiles {
  readonly files: Map<string, string>;
  readonly absent: Set<string>;
}

interface Assembled {
  readonly result: Omit<ImportResult, "bake" | "report" | "connectors" | "track" | "lsynth"> & {
    readonly report: Omit<
      ImportReport,
      | "bakeRounds"
      | "bakeIssue"
      | "vehicleIssue"
      | "bakeHelpersFailed"
      | "bakeShards"
      | "bakeShardsFromCache"
      | "glyphFromCache"
      | "fetched"
      | "records"
      | "shadowLibrary"
      | "timings"
      | "track"
      | "withoutConnectorRecords"
      | "refusedConnectorRecords"
    >;
  };
  readonly drawn: Uint8Array;
}

interface DrawnInstances {
  readonly mask: Uint8Array;
  readonly piece: Uint8Array | null;
  readonly faces: Promise<BakeFaces>;
}

function readInstancesInPiece(drawn: Uint8Array, piece: Uint8Array | null): Uint8Array | null {
  if (piece === null) return null;
  const inPiece = new Uint8Array(drawn.length);
  let at = 0;
  drawn.forEach((isDrawn, instance) => {
    if (isDrawn !== 1) return;
    inPiece[instance] = piece[at] ?? 0;
    at++;
  });
  return inPiece;
}

function pieceMask(job: ImportJob, drawn: number): Uint8Array | null {
  const { piece } = job;
  if (piece === undefined) return null;
  if (piece.drawn !== drawn) {
    throw new Error(
      `${job.fileName}: the piece names ${piece.drawn} drawn instances, but the file draws ${drawn}`,
    );
  }
  const mask = new Uint8Array(drawn);
  for (const instance of piece.instances) {
    if (!Number.isInteger(instance) || instance < 0 || instance >= drawn) {
      throw new RangeError(
        `${job.fileName}: piece instance ${instance} isn't one of the ${drawn} drawn`,
      );
    }
    mask[instance] = 1;
  }
  if (!mask.includes(1)) throw new Error(`${job.fileName}: the piece holds no instance`);
  return mask;
}

interface PieceBake {
  readonly mask: Uint8Array;
  readonly piece: Uint8Array | null;
  readonly instanceParts: Uint32Array;
}

function pieceBake(
  job: ImportJob,
  drawnMask: Uint8Array,
  instanceParts: Uint32Array,
  piece: Uint8Array | null,
): PieceBake {
  if (piece === null || job.piece?.seat !== "own") {
    return { mask: drawnMask, piece, instanceParts };
  }
  const mask = new Uint8Array(drawnMask.length);
  let drawn = 0;
  drawnMask.forEach((isDrawn, instance) => {
    if (isDrawn === 0) return;
    if (piece[drawn] === 1) mask[instance] = 1;
    drawn++;
  });
  return {
    mask,
    piece: null,
    instanceParts: instanceParts.filter((_, instance) => piece[instance] === 1),
  };
}

type InstanceArrays = Pick<
  ImportResult,
  | "instanceCount"
  | "partIndex"
  | "instanceReference"
  | "ldrawColor"
  | "matrices"
  | "partTransforms"
  | "submodels"
>;

function narrowed<T extends InstanceArrays>(result: T, piece: Uint8Array | null): T {
  if (piece === null) return result;
  const kept: number[] = [];
  piece.forEach((inPiece, instance) => {
    if (inPiece !== 0) kept.push(instance);
  });
  const rows = <A extends Float32Array | Float64Array>(from: A, to: A): A => {
    kept.forEach((instance, at) =>
      to.set(
        from.subarray(instance * MATRIX_FLOATS, (instance + 1) * MATRIX_FLOATS),
        at * MATRIX_FLOATS,
      ),
    );
    return to;
  };
  return {
    ...result,
    instanceCount: kept.length,
    partIndex: Uint32Array.from(kept, (instance) => result.partIndex[instance] ?? 0),
    instanceReference: Uint32Array.from(
      kept,
      (instance) => result.instanceReference[instance] ?? 0,
    ),
    ldrawColor: Uint32Array.from(kept, (instance) => result.ldrawColor[instance] ?? 0),
    matrices: rows(result.matrices, new Float32Array(kept.length * MATRIX_FLOATS)),
    partTransforms: rows(result.partTransforms, new Float64Array(kept.length * MATRIX_FLOATS)),
    submodels: {
      ...result.submodels,
      ofPart: Int32Array.from(kept, (instance) => result.submodels.ofPart[instance] ?? MODEL_ROOT),
    },
  };
}

interface BakeRounds {
  readonly bake: ModelBake | null;
  readonly issue: Reason | null;
  readonly rounds: number;
  readonly helpersFailed: number;
  readonly shards: number;
  readonly shardsFromCache: number;
  readonly glyphFromCache: boolean;
  readonly recordedParts: number;
  readonly phases: BakePhases | null;
  readonly coverPhases: BakePhases | null;
  readonly placedAt: number | null;
  readonly keptAuthored: KeptAuthored | null;
}

interface CustomCandidate {
  readonly index: number;
  readonly origin: CustomOrigin;
  readonly closure: CustomClosure;
}

interface CustomCompiled {
  readonly glb: Uint8Array;
  readonly connectors: ConnectorLoad;
}

interface CustomPass {
  readonly parts: ReadonlyArray<PartResolution>;
  readonly compiled: ReadonlyMap<string, CustomCompiled>;
  readonly paths: ReadonlyMap<string, string>;
  readonly closures: ReadonlyMap<string, CustomClosure>;
  readonly bakeSource: string;
  readonly renames: ReadonlyMap<string, string>;
  readonly unofficialAllowlist: ReadonlyArray<string>;
  readonly fileColors: ReadonlyArray<FileColor>;
  readonly rounds: number;
}

interface ClosureRequest {
  readonly parts: ReadonlyArray<string>;
  readonly inlineChecks: ReadonlyArray<InlinePart>;
  readonly unofficialAllowlist: ReadonlyArray<string>;
  readonly infer: ReadonlyArray<string>;
  readonly shadowPatchManifest: ShadowPatchManifest | null;
}

interface CompiledClosure {
  readonly parts: Map<string, Exclude<PartOutcome, { status: "need" }>>;
  readonly inline: Map<string, Exclude<InlineOutcome, { status: "need" }>>;
  readonly rounds: number;
  readonly weldEpsilonLdu: number;
}

type ConnectorInference =
  | { readonly kind: "inferred"; readonly manifest: ShadowPatchManifest }
  | { readonly kind: "notInferred"; readonly load: ConnectorLoad };

const NOT_INFERRED: ConnectorInference = { kind: "notInferred", load: { kind: "unlisted" } };

function customOrigin(
  part: PartResolution,
  studioFiles: ReadonlyMap<string, string>,
): CustomOrigin | null {
  if (studioFiles.has(normalizeReference(part.reference))) return "studio";
  if (part.kind === "inlineDiffers") return "inlineDiffers";
  return part.kind === "notInLibrary" && part.definedInline ? "mpd" : null;
}

function cyclicRefusal(
  part: PartResolution,
  origin: CustomOrigin,
  cycle: CustomCycle,
): PartResolution {
  return {
    kind: "customRefused",
    reference: part.reference,
    official: part.official,
    instances: part.instances,
    origin,
    gate: "tooDeep",
    path: cycle.through[0] ?? cycle.reference,
    message: `its own sub-files refer to each other in a loop: ${cycle.through.join(", ")}`,
    difference: inlineDifference(part),
  };
}

function inlineDifference(part: PartResolution): InlineDifference | null {
  if (part.kind !== "inlineDiffers") return null;
  const {
    colorsMatch,
    inlineColors,
    officialColors,
    maxMeasuredDistanceLdu,
    surfaceWithinWeld,
    weldEpsilonLdu,
  } = part;
  return {
    colorsMatch,
    inlineColors,
    officialColors,
    maxMeasuredDistanceLdu,
    surfaceWithinWeld,
    weldEpsilonLdu,
  };
}

function connectorCounts(load: ConnectorLoad): CustomConnectorCounts | null {
  if (load.kind !== "loaded") return null;
  const { connectors } = load;
  const faces = new Map<number, number>();
  let unverified = 0;
  for (let face = 0; face < connectors.count; face++) {
    const source = connectors.source[face] ?? 0;
    faces.set(source, (faces.get(source) ?? 0) + 1);
    if (connectors.status[face] === CONNECTOR_STATUS.unverified) unverified++;
  }
  const of = (source: number): number => faces.get(source) ?? 0;
  return {
    total: connectors.count,
    bySource: {
      shadow: of(CONNECTOR_SOURCE.shadow),
      patch: of(CONNECTOR_SOURCE.patch),
      primitive: of(CONNECTOR_SOURCE.primitive),
      inferred: of(CONNECTOR_SOURCE.inferred),
    },
    unverified,
  };
}

function inferredLoad(
  partId: string,
  inferred: InferredConnectorRecords | null,
  license: string,
): ConnectorLoad {
  if (inferred === null) return { kind: "unlisted" };
  const connectivity = inferred.connectivity && { ...inferred.connectivity, part: partId };
  const connectors = inferred.connectors && { ...inferred.connectors, part: partId };
  const issues = [
    ...(connectivity === null
      ? []
      : connectorRecordIssues("connectivity", [CONNECTIVITY_LICENSE], partId, connectivity, null)),
    ...(connectors === null
      ? []
      : connectorRecordIssues("connectors", [license], partId, connectors, null)),
  ];
  if (issues.length > 0) return { kind: "refused", reason: issues.join("; ") };
  const table = partConnectors([connectivity, connectors].filter((record) => record !== null));
  table.status.fill(CONNECTOR_STATUS.unverified);
  return { kind: "loaded", connectors: table };
}

export function libraryKey(source: MirrorSource): string {
  return `${source.repo}@${source.commit}/${source.root}`;
}

const LDCAD_META = /^\s*0\s+!LDCAD\s/iu;
const PATH_PART_ATTRIBUTE = /\[(donPart|part)=([^\]]+)\]/gu;
const PATH_PART_LINE = "1 16 0 0 0 1 0 0 0 1 0 0 0 1 ";

export function withPathPartLines(text: string): string {
  if (!text.includes("!LDCAD")) return text;
  return text
    .split("\n")
    .flatMap((line) => {
      if (!LDCAD_META.test(line)) return [line];
      const parts: string[] = [];
      const emptied = line.replace(PATH_PART_ATTRIBUTE, (_whole, key: string, name: string) => {
        parts.push(`${PATH_PART_LINE}${name.trim()}`);
        return `[${key}=]`;
      });
      return [emptied, ...parts];
    })
    .join("\n");
}

function withoutPathPartLines(text: string): string {
  if (!text.includes("!LDCAD")) return text;
  const lines = text.split("\n");
  const out: string[] = [];
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? "";
    if (!LDCAD_META.test(line)) {
      out.push(line);
      continue;
    }
    out.push(
      line.replace(/\[(donPart|part)=\]/gu, (_whole, key: string) => {
        const next = lines[at + 1] ?? "";
        at += 1;
        return `[${key}=${next.trim().split(/\s+/u).slice(14).join(" ")}]`;
      }),
    );
  }
  return out.join("\n");
}

export class CompiledWheelsets {
  private kept: {
    readonly key: string;
    readonly wheelsets: Promise<ReadonlyArray<PoolWheelset>>;
  } | null = null;

  once(
    key: string,
    compile: () => Promise<ReadonlyArray<PoolWheelset>>,
  ): Promise<ReadonlyArray<PoolWheelset>> {
    if (this.kept?.key === key) return this.kept.wheelsets;
    const kept = { key, wheelsets: compile() };
    this.kept = kept;
    kept.wheelsets.catch(() => {
      if (this.kept === kept) this.kept = null;
    });
    return kept.wheelsets;
  }
}

export class ModelImportEngine {
  constructor(
    private readonly compiler: BrickCompiler,
    private readonly mirror: LdrawMirror,
    private readonly connectors: PartConnectorSource,
    private readonly records: IPartRecords | null,
    private readonly now: () => number,
    private readonly helpers: ReadonlyArray<IBakeHelper>,
    private readonly shadowLibrary: IShadowLibrary | null,
    private readonly glyphs: PlanGlyphCache | null = null,
    private readonly bakes: BakeCache | null = null,
    private readonly wheelsets = new CompiledWheelsets(),
    private readonly localHelpers = 0,
  ) {}

  async importText(
    source: ImportJob,
    onPlaced: PlacementListener = IGNORE_PLACEMENT,
    customFiles: ReadonlyArray<CustomSource> = [],
    onBundleParts: BundlePartsListener = IGNORE_BUNDLE_PARTS,
  ): Promise<ImportResult> {
    const corrected = await correctedPinnedOmr(
      source.text,
      source.omrErrata ?? null,
      source.sourceSha256,
    );
    const job = { ...source, text: corrected?.text ?? withoutByteOrderMark(source.text) };
    const started = this.now();
    const spent = new TimeSpent(this.now);
    const donors = job.flexibleDonors ?? null;
    this.compiler.useFlexibleDonors(donors);
    for (const helper of this.helpers) helper.useFlexibleDonors?.(donors);
    const catalogTrack = trackPoseParts(job.track);
    const identifying = (authoredPoseParts: ReadonlyArray<string>) => ({
      omrAuthoringIdentification: true,
      authoredPoseParts,
      ...recordedOf(job),
    });
    const listed = this.compiler.readModel(job.text, identifying(catalogTrack));
    const readAt = this.now();
    const library: ImportLibrary = {
      key: libraryKey(job.source),
      files: new Map(),
      absent: new Set(),
    };
    const bundleIds = new Set(job.bundlePartIds);
    const officialOf = new Map(listed.inlineParts.map((part) => [part.inline, part.official]));
    const officials = new Set(listed.parts.map((key) => officialOf.get(key) ?? key));
    const officialIds = [...officials].map(bundlePartId);
    for (const id of officialIds) this.connectors.read(id).catch(() => undefined);
    const pinned = await spent.during("recordFetchMs", () => this.pinnedParts(job, officials));
    for (const { record } of pinned.values()) this.records?.bytes(record).catch(() => undefined);
    const outside = [...officials].filter((reference) => !bundleIds.has(bundlePartId(reference)));
    const outcomes = await this.resolveOutside(
      job,
      library,
      outside,
      listed.inlineParts,
      pinned,
      spent,
    );
    const resolvedAt = this.now();
    const counts = instanceCounts(listed);
    const resolved = listed.parts.map((key, index) => {
      const official = officialOf.get(key);
      const instances = counts[index] ?? 0;
      return official === undefined
        ? officialResolution({ reference: key, official: key, instances }, bundleIds, outcomes)
        : inlineResolution({ reference: key, official, instances }, bundleIds, outcomes);
    });
    const custom = await this.compileCustom(job, library, listed, resolved, customFiles, spent);
    const track = await this.deriveTrack(job, library, custom, spent);
    const ownTrack = ownTrackReferences(track, custom);
    const authoredPoseParts = [...catalogTrack, ...ownTrack];
    const identification = identifying(authoredPoseParts);
    const read = ownTrack.length === 0 ? listed : this.compiler.readModel(job.text, identification);
    const assembled = assemble(job, read, custom.parts, outcomes, custom);
    const piece = pieceMask(job, assembled.result.instanceCount);
    const baking = pieceBake(job, assembled.drawn, assembled.result.partIndex, piece);
    const inPiece = readInstancesInPiece(assembled.drawn, piece);
    const lsynth = lsynthElementLines(
      read.lsynth,
      (instance) =>
        inPiece === null || inPiece[instance] === 1
          ? drawnPartId(read, custom.parts, assembled.drawn, instance)
          : null,
      read.instanceColor,
    );
    const loading = Promise.all(
      assembled.result.partIds.map(
        (partId) => custom.compiled.get(partId)?.connectors ?? this.connectors.read(partId),
      ),
    );
    const faces = loading.then((loads) => bakeFaces(baking.instanceParts, loadedConnectors(loads)));
    faces.catch(() => undefined);
    const recordFiles = await spent.during("recordFetchMs", () =>
      this.recordFiles(read, assembled.drawn, officialOf, pinned),
    );
    onBundleParts(assembled.result.partIds.filter((id) => bundleIds.has(id)));
    const keptPositions = <
      Shape extends Pick<ImportResult, "matrices" | "partTransforms" | "submodels">,
    >(
      shape: Shape,
      keptAuthored: KeptAuthored | null,
    ): Shape =>
      !keepsAuthoredJoints(keptAuthored)
        ? shape
        : repositioned(
            shape,
            this.compiler.readModel(job.text, { ...identification, keptAuthored }),
            assembled.drawn,
          );
    const deriving: { piers: Promise<ImportedPierCourses> | null } = { piers: null };
    const pierPromise = () =>
      (deriving.piers ??= loading.then((loads) =>
        this.derivePiers(job, library, custom, assembled.result, loads, recordFiles, spent),
      ));
    const announce = async (placement: BakedModel): Promise<void> => {
      const loads = await loading.catch(() => null);
      if (loads === null) return;
      const { report, ...shape } = assembled.result;
      onPlaced({
        ...narrowed(seatedShape(keptPositions(shape, placement.keptAuthored), placement), piece),
        pierCourses: NO_PIER_COURSES,
        lsynth,
        sections: report.sections,
        fileInstanceCount: report.instanceCount,
        connectors: loadedConnectors(loads),
        refusedConnectorRecords: refusedRecords(shape.partIds, loads),
        bake: placementBake(placement),
      });
    };
    const baked = await this.bakeDrawn(
      job,
      library,
      { mask: baking.mask, piece: baking.piece, faces },
      recordFiles,
      { ...custom, authoredPoseParts },
      spent,
      announce,
    );
    const loads = await loading;
    const connectors = loadedConnectors(loads);
    const pierCourses = await pierPromise();
    const bakedAt = this.now();
    const placedAt = baked.placedAt ?? bakedAt;
    const seated = narrowed(
      seatedShape(keptPositions(assembled.result, baked.keptAuthored), baked.bake),
      piece,
    );
    const paired = await this.looseRailPairs(
      job,
      library,
      custom,
      track,
      seated,
      baked.bake?.lattice?.seatOffset ?? [0, 0],
      spent,
    );
    return {
      ...seated,
      connectors,
      bake: baked.bake,
      track: paired.length === 0 ? track : { ...track, paired },
      pierCourses,
      lsynth,
      report: {
        ...assembled.result.report,
        withoutConnectorRecords: assembled.result.partIds.filter(
          (_, index) => loads[index]?.kind === "unlisted",
        ),
        refusedConnectorRecords: refusedRecords(assembled.result.partIds, loads),
        bakeRounds: baked.rounds,
        bakeIssue: baked.issue,
        vehicleIssue: baked.bake?.vehicleIssue ?? null,
        ...(corrected === null ? {} : { omrErrata: corrected.errata }),
        ...(baked.bake?.vehicleIssue != null && (baked.bake.vehicles?.length ?? 0) > 0
          ? { vehicleRuns: true }
          : {}),
        bakeHelpersFailed: baked.helpersFailed,
        bakeShards: baked.shards,
        bakeShardsFromCache: baked.shardsFromCache,
        glyphFromCache: baked.glyphFromCache,
        fetched: this.mirror.stats(),
        records:
          this.records === null
            ? null
            : {
                pinnedParts: pinned.size,
                bakedFromRecords: baked.recordedParts,
                ...this.records.stats(),
              },
        shadowLibrary: this.shadowLibrary?.stats() ?? null,
        track: [
          ...placedLibraryReport(assembled.result.partIds, job.track),
          ...trackReport(track, withoutReservedPaths),
        ],
        timings: {
          readMs: readAt - started,
          resolveMs: resolvedAt - readAt,
          bakeMs: bakedAt - resolvedAt,
          totalMs: bakedAt - started,
          placementMs: placedAt - started,
          ...spent.spent(),
          bakePhases: baked.phases,
          coverPhases: baked.coverPhases,
        },
      },
    };
  }

  private async derivePiers(
    job: ImportJob,
    library: ImportLibrary,
    custom: CustomPass,
    shape: Pick<ImportResult, "partIds" | "partIndex" | "ldrawColor" | "instanceCount">,
    loads: ReadonlyArray<ConnectorLoad>,
    records: RecordFiles | null,
    spent: TimeSpent,
  ): Promise<ImportedPierCourses> {
    const known = job.track?.pierCourses;
    if (known === undefined || job.primitives === null) return NO_PIER_COURSES;
    const knownParts = new Set([...known.courses, ...known.caps].map((course) => course.part));
    const colors = new Map<string, Set<number>>();
    for (let i = 0; i < shape.instanceCount; i++) {
      const partId = shape.partIds[shape.partIndex[i] ?? -1];
      if (partId === undefined) continue;
      const used = colors.get(partId) ?? new Set<number>();
      const color = shape.ldrawColor[i] ?? 0;
      if (color !== MAIN_COLOR) used.add(color);
      colors.set(partId, used);
    }
    const candidates = new Map<string, PierCandidate>();
    for (const part of custom.parts) {
      if (part.kind !== "bundle" && part.kind !== "custom" && part.kind !== "compiled") continue;
      if (knownParts.has(part.partId)) continue;
      const used = colors.get(part.partId);
      if (used === undefined) continue;
      const reference =
        part.kind === "custom" ? custom.paths.get(part.partId) : libraryPartReference(part.partId);
      if (reference === undefined || reference === null) continue;
      const closure = part.kind === "custom" ? custom.closures.get(part.partId) : undefined;
      candidates.set(part.partId, {
        id: part.partId,
        reference,
        colors: [...used].toSorted((a, b) => a - b),
        embedded: closure ? [...closure.files].map(([name, text]) => ({ name, text })) : [],
      });
    }
    const bundled = new Set(job.bundlePartIds);
    const learnedKnown = [...known.courses, ...known.caps].filter(
      (course) => !bundled.has(course.part),
    ).length;
    if (candidates.size === 0 && learnedKnown < 2) return NO_PIER_COURSES;
    const screens = new Map<string, PierScreen>();
    shape.partIds.forEach((partId, index) => {
      const load = loads[index];
      if (load?.kind === "loaded" && candidates.has(partId)) {
        screens.set(partId, pierScreen(load.connectors));
      }
    });
    const unscreened = [...candidates.values()].filter((candidate) => !screens.has(candidate.id));
    const inference =
      unscreened.length === 0 ? NOT_INFERRED : await this.connectorInference(job, spent);
    if (inference.kind !== "inferred") {
      for (const candidate of unscreened) candidates.delete(candidate.id);
      if (candidates.size === 0 && learnedKnown < 2) return NO_PIER_COURSES;
    }
    const query = {
      op: "pier-courses" as const,
      parts: [...candidates.values()].map(({ id, reference }) => {
        const screen = screens.get(id);
        return screen === undefined ? { id, reference } : { id, reference, screen };
      }),
      known: { courses: [...known.courses], caps: [...known.caps] },
      studPrimitives: [...job.studPrimitives],
      unofficialAllowlist: [...custom.unofficialAllowlist],
      connectors: {
        primitives: job.primitives,
        sectionVocabulary: job.sectionVocabulary,
        cavityProbe: job.cavityProbe,
        ...(job.axleProbe !== undefined ? { axleProbe: job.axleProbe } : {}),
        infer:
          inference.kind === "inferred"
            ? unscreened.map((candidate) => candidate.reference)
            : [...NOTHING_INFERRED],
        shadowPatchManifest: inference.kind === "inferred" ? inference.manifest : null,
      },
    };
    for (let rounds = 1; rounds <= MAX_COMPILE_ROUNDS; rounds++) {
      const reply = spent.inside("trackMs", () =>
        this.compiler.trackGeometry(query, library, records),
      );
      if (reply.status === "geometry") {
        return importedPierCourses(reply.result, candidates);
      }
      await this.fetchNeeded(library, new Set(reply.paths), spent);
    }
    throw new Error(`pier course closure still growing after ${MAX_COMPILE_ROUNDS} rounds`);
  }

  private async deriveTrack(
    job: ImportJob,
    library: ImportLibrary,
    custom: CustomPass,
    spent: TimeSpent,
  ): Promise<ImportedTrack> {
    const inputs = job.track;
    if (inputs === null) return NO_IMPORTED_TRACK;
    const catalog = new Set(inputs.catalogParts.map((reference) => bundlePartId(reference)));
    const surveyed = new Set(inputs.endFaceParts);
    const placedBy = new Set(inputs.placedBy.map(({ part }) => part));
    const candidates = new Map<string, string>();
    for (const part of custom.parts) {
      if (part.kind === "custom") {
        const path = custom.paths.get(part.partId);
        if (path !== undefined) candidates.set(withoutExtension(path), part.partId);
      } else if (
        (part.kind === "bundle" || part.kind === "compiled") &&
        surveyed.has(part.partId) &&
        !catalog.has(part.partId) &&
        !placedBy.has(part.partId)
      ) {
        candidates.set(withoutExtension(part.official), part.partId);
      }
    }
    if (candidates.size === 0) return NO_IMPORTED_TRACK;
    const wheelsets = await this.poolWheelsets(job, library, inputs, spent);
    const query = {
      op: "import-pieces" as const,
      parts: [...candidates.keys()],
      subplacements: [...(inputs.subplacements ?? [])],
      catalogParts: inputs.catalogParts,
      contactColors: inputs.contactColors,
      rails: inputs.rails.map((rail) => ({
        part: rail.part,
        heads: rail.heads.map(([from, to]): [string, string] => [from, to]),
      })),
      wheelsets: wheelsets.map(({ surfaces, wheelset }) => ({ surfaces: [...surfaces], wheelset })),
      interlock: inputs.interlock,
    };
    for (let rounds = 1; rounds <= MAX_COMPILE_ROUNDS; rounds++) {
      const reply = spent.inside("trackMs", () => this.compiler.trackGeometry(query, library));
      if (reply.status === "geometry") return importedTrack(reply.result, candidates);
      await this.fetchNeeded(library, new Set(reply.paths), spent);
    }
    throw new Error(`track closure still growing after ${MAX_COMPILE_ROUNDS} rounds`);
  }

  private async looseRailPairs(
    job: ImportJob,
    library: ImportLibrary,
    custom: CustomPass,
    track: ImportedTrack,
    model: Pick<ImportResult, "instanceCount" | "partTransforms" | "partIds" | "partIndex">,
    seat: readonly [number, number],
    spent: TimeSpent,
  ): Promise<ReadonlyArray<PairedRails>> {
    const inputs = job.track;
    if (inputs === null || model.instanceCount === 0) return [];
    if (!holdsLooseRail(inputs, custom, track, model)) return [];
    const instances = importedInstances(model, custom, seat);
    const digest = await sha256Hex(new TextEncoder().encode(instances));
    const name = `brr-model-track-${digest}`;
    const modelPath = `parts/${name}${PART_EXTENSION}`;
    library.files.set(modelPath, instances);
    const query = {
      op: "import-pieces" as const,
      parts: [name],
      subplacements: [...(inputs.subplacements ?? [])],
      catalogParts: inputs.catalogParts,
      catalogCarriers: inputs.catalogCarriers.map((carrier) => ({
        ...carrier,
        railColors: [...carrier.railColors],
      })),
      contactColors: inputs.contactColors,
      rails: inputs.rails.map((rail) => ({
        part: rail.part,
        heads: rail.heads.map(([from, to]): [string, string] => [from, to]),
      })),
      wheelsets: [],
      interlock: inputs.interlock,
    };
    try {
      for (let rounds = 1; rounds <= MAX_COMPILE_ROUNDS; rounds++) {
        const reply = spent.inside("trackMs", () => this.compiler.trackGeometry(query, library));
        if (reply.status === "geometry") return pairedRailsOf(reply.result, name, seat);
        const needed = new Set(reply.paths);
        for (const carrier of inputs.catalogParts) {
          const reference = withoutExtension(libraryReference(bundlePartId(carrier)));
          if (
            !query.parts.includes(reference) &&
            [...needed].some((path) => path.endsWith(`${reference}${PART_EXTENSION}`))
          ) {
            query.parts.push(reference);
            needed.add(`parts/${reference}${PART_EXTENSION}`);
          }
        }
        await this.fetchNeeded(library, needed, spent);
      }
      return [];
    } finally {
      library.files.delete(modelPath);
    }
  }

  private async poolWheelsets(
    job: ImportJob,
    library: ImportLibrary,
    inputs: ImportTrackInputs,
    spent: TimeSpent,
  ): Promise<ReadonlyArray<PoolWheelset>> {
    const key = JSON.stringify([
      libraryKey(job.source),
      job.studPrimitives,
      job.unofficialAllowlist,
      inputs.railwayWheelsets,
    ]);
    return this.wheelsets.once(key, () => this.compileWheelsets(job, library, inputs, spent));
  }

  private async compileWheelsets(
    job: ImportJob,
    library: ImportLibrary,
    inputs: ImportTrackInputs,
    spent: TimeSpent,
  ): Promise<ReadonlyArray<PoolWheelset>> {
    const references = [
      ...new Set(inputs.railwayWheelsets.map(({ reference }) => `${reference}${PART_EXTENSION}`)),
    ];
    const closure = await this.compileClosure(
      { ...job, lod: RECORDED_LOD },
      library,
      {
        parts: references,
        inlineChecks: [],
        unofficialAllowlist: job.unofficialAllowlist,
        infer: NOTHING_INFERRED,
        shadowPatchManifest: null,
      },
      spent,
    );
    const surfaces = new Map(
      references.map(
        (reference) =>
          [withoutExtension(reference), rollingSurfaces(closure.parts.get(reference))] as const,
      ),
    );
    return inputs.railwayWheelsets.flatMap(({ reference, wheelset }) => {
      const found = surfaces.get(reference);
      return found ? [{ surfaces: found, wheelset }] : [];
    });
  }

  private async fetchNeeded(
    library: ImportLibrary,
    needed: ReadonlySet<string>,
    spent: TimeSpent,
    optional: ReadonlySet<string> = new Set(),
  ): Promise<ReadonlyArray<string>> {
    const unknown = [...needed].filter(
      (path) => !library.files.has(path) && !library.absent.has(path),
    );
    if (needed.size > 0 && unknown.length === 0) {
      throw new Error(`compiler keeps asking for files it already has: ${[...needed]}`);
    }
    const shadowPaths = unknown.filter(isShadowLibraryPath);
    const ldrawPaths = unknown.filter((path) => !isShadowLibraryPath(path));
    const probes = await Promise.all([
      spent.during("ldrawFetchMs", () =>
        this.mirror.probe(ldrawPaths, FETCH_CONCURRENCY, optional),
      ),
      shadowPaths.length === 0
        ? NOTHING_PROBED
        : spent.during("shadowFetchMs", () =>
            this.requireShadowLibrary().probe(shadowPaths, FETCH_CONCURRENCY),
          ),
    ]);
    for (const probe of probes) {
      for (const [path, text] of probe.found) library.files.set(path, text);
      for (const path of probe.absent) library.absent.add(path);
    }
    return probes.flatMap((probe) => probe.failed ?? []);
  }

  private async settleNestedPaths(library: ImportLibrary): Promise<void> {
    const nested = [...library.files.keys()]
      .filter((path) => !isShadowLibraryPath(path))
      .flatMap((path) => RESOLVER_DIRECTORIES.map((directory) => `${directory}${path}`))
      .filter((path) => !library.files.has(path) && !library.absent.has(path));
    const unlisted = await this.mirror.unlisted(nested).catch(() => []);
    for (const path of unlisted) library.absent.add(path);
  }

  private requireShadowLibrary(): IShadowLibrary {
    if (this.shadowLibrary === null) {
      throw new Error("the compiler asked for shadow library files, but this import has none");
    }
    return this.shadowLibrary;
  }

  private async connectorInference(job: ImportJob, spent: TimeSpent): Promise<ConnectorInference> {
    const shadow = this.shadowLibrary;
    if (shadow === null || job.primitives === null) return NOT_INFERRED;
    try {
      return {
        kind: "inferred",
        manifest: await spent.during("shadowFetchMs", () => shadow.manifest()),
      };
    } catch (error) {
      const reason = `the pinned shadow library could not be read: ${error instanceof Error ? error.message : String(error)}`;
      return { kind: "notInferred", load: { kind: "refused", reason, unread: true } };
    }
  }

  private async compileCustom(
    job: ImportJob,
    library: ImportLibrary,
    read: ModelRead,
    parts: ReadonlyArray<PartResolution>,
    customFiles: ReadonlyArray<CustomSource>,
    spent: TimeSpent,
  ): Promise<CustomPass> {
    const studioFiles = new Map(
      customFiles.map((file) => [normalizeReference(file.name), file.text] as const),
    );
    const origins = parts.map((part) => customOrigin(part, studioFiles));
    if (origins.every((origin) => origin === null)) {
      return {
        parts,
        compiled: new Map(),
        paths: new Map(),
        closures: new Map(),
        bakeSource: job.text,
        renames: new Map(),
        unofficialAllowlist: job.unofficialAllowlist,
        fileColors: [],
        rounds: 0,
      };
    }
    const written = new Map(
      [...mpdSections(job.text), ...studioFiles].map(([name, text]) => [
        name,
        withPathPartLines(text),
      ]),
    );
    const own = ownSections(
      written,
      await this.ownColors(job, read, written),
      new Set(job.ldconfigCodes),
    );
    const sources = new Map([...own].map(([name, { text }]) => [name, text] as const));
    const closures = await Promise.all(
      parts.map((part, index) => {
        const origin = origins[index] ?? null;
        return origin === null ? null : customClosure(part.reference, sources);
      }),
    );
    for (const [index, closure] of closures.entries()) {
      if (closure === null || closure.kind === "cycle") continue;
      closures[index] = {
        ...closure,
        files: new Map(
          [...closure.files].map(([path, text]) => [path, withoutPathPartLines(text)]),
        ),
      };
    }
    const resolved = [...parts];
    const candidates: CustomCandidate[] = [];
    for (const [index, closure] of closures.entries()) {
      const part = parts[index];
      const origin = origins[index] ?? null;
      if (closure === null || part === undefined || origin === null) continue;
      if (closure.kind === "cycle") resolved[index] = cyclicRefusal(part, origin, closure);
      else candidates.push({ index, origin, closure });
    }
    for (const { closure } of candidates) {
      for (const [path, text] of closure.files) {
        library.files.set(path, text);
        for (const directory of RESOLVER_DIRECTORIES) library.absent.add(`${directory}${path}`);
      }
    }
    const references = candidates.map((candidate) => candidate.closure.path);
    const usersOwnFiles = candidates.flatMap((candidate) => [...candidate.closure.files.keys()]);
    const unofficialAllowlist = [...job.unofficialAllowlist, ...usersOwnFiles];
    const inference =
      references.length === 0 ? NOT_INFERRED : await this.connectorInference(job, spent);
    const outcomes = await this.compileClosure(
      job,
      library,
      {
        parts: references,
        inlineChecks: [],
        unofficialAllowlist,
        infer: inference.kind === "inferred" ? references : NOTHING_INFERRED,
        shadowPatchManifest: inference.kind === "inferred" ? inference.manifest : null,
      },
      spent,
    );
    const compiled = new Map<string, CustomCompiled>();
    const paths = new Map<string, string>();
    const closuresByPart = new Map<string, CustomClosure>();
    const renames = new Map<string, string>();
    const fileColors = new Map<FileColor, number>();
    for (const { index, origin, closure: custom } of candidates) {
      const part = parts[index];
      const outcome = outcomes.parts.get(custom.path);
      if (part === undefined || outcome === undefined) continue;
      const counted = {
        reference: part.reference,
        official: part.official,
        instances: part.instances,
      };
      if (outcome.status === "failed") {
        resolved[index] = {
          kind: "customRefused",
          ...counted,
          origin,
          gate: outcome.kind,
          path: withoutReservedPaths(outcome.path ?? custom.reference),
          message: withoutReservedPaths(outcome.message),
          difference: inlineDifference(part),
        };
        continue;
      }
      if (drawsNothing(outcome.glb, part.reference)) {
        resolved[index] = {
          kind: "customRefused",
          ...counted,
          origin,
          gate: "empty",
          path: custom.reference,
          message: NOTHING_DRAWN,
          difference: inlineDifference(part),
        };
        continue;
      }
      const connectors =
        inference.kind === "inferred"
          ? inferredLoad(custom.partId, outcome.connectors, outcome.header.license ?? "")
          : inference.load;
      compiled.set(custom.partId, { glb: outcome.glb, connectors });
      paths.set(custom.partId, custom.path);
      closuresByPart.set(custom.partId, custom);
      renames.set(part.reference, custom.path);
      const sections = [...custom.files.keys()].flatMap(
        (path) => own.get(withoutReservedPaths(path)) ?? [],
      );
      for (const color of new Set(sections.flatMap((section) => [...section.fileColors]))) {
        fileColors.set(color, (fileColors.get(color) ?? 0) + part.instances);
      }
      resolved[index] = {
        kind: "custom",
        ...counted,
        partId: custom.partId,
        origin,
        file: outcome.file,
        header: outcome.header,
        sourceFiles: outcome.files,
        connectors: connectorCounts(connectors),
        difference: inlineDifference(part),
        unknownColors: [...new Set(sections.flatMap((section) => [...section.unknownColors]))],
      };
    }
    return {
      parts: resolved,
      compiled,
      paths,
      closures: closuresByPart,
      bakeSource: withoutPathPartLines(renameReferences(withPathPartLines(job.text), renames)),
      renames,
      unofficialAllowlist,
      fileColors: [...fileColors].map(([color, instances]) => ({ ...color, instances })),
      rounds: outcomes.rounds,
    };
  }

  private async ownColors(
    job: ImportJob,
    read: ModelRead,
    sources: ReadonlyMap<string, string>,
  ): Promise<OwnColors> {
    const codes = new Set(definedCodes([job.text, ...sources.values()]));
    for (const contact of job.track?.contactColors ?? []) codes.delete(contact);
    if (codes.size === 0) return new Map();
    const closures = await Promise.all(read.parts.map((name) => customClosure(name, sources)));
    const looping = closures.flatMap((own) => (own?.kind === "cycle" ? [own.reference] : []));
    const placed = placingOwnColors(job.text, sources, new Set(looping), codes);
    return ownColors(this.compiler.readModel(placed), read.instanceColor);
  }

  private async pinnedParts(
    job: ImportJob,
    officials: ReadonlySet<string>,
  ): Promise<ReadonlyMap<string, LibraryBakePart>> {
    if (this.records === null) return new Map();
    const references = new Map(
      [...officials].map((reference) => [bundlePartId(reference), reference]),
    );
    const found = await this.records
      .lookup([...references.keys()], {
        source: job.source,
        studPrimitives: job.studPrimitives,
        unofficialAllowlist: job.unofficialAllowlist,
        primitives: job.primitives,
      })
      .catch(() => new Map<string, LibraryBakePart>());
    const pinned = new Map<string, LibraryBakePart>();
    for (const [id, part] of found) {
      const reference = references.get(id);
      if (reference !== undefined) pinned.set(reference, part);
    }
    return pinned;
  }

  private async recordFiles(
    read: ModelRead,
    drawn: Uint8Array,
    officialOf: ReadonlyMap<string, string>,
    pinned: ReadonlyMap<string, LibraryBakePart>,
  ): Promise<RecordFiles | null> {
    const records = this.records;
    if (records === null || pinned.size === 0) return null;
    const wanted = new Set<string>();
    for (const [i, isDrawn] of drawn.entries()) {
      if (isDrawn === 0) continue;
      const key = read.parts[read.instancePart[i] ?? 0] ?? "";
      const official = officialOf.get(key) ?? key;
      if (pinned.has(official)) wanted.add(official);
    }
    const fetched = await Promise.all(
      [...wanted].map(async (reference): Promise<readonly [string, Uint8Array] | null> => {
        const part = pinned.get(reference);
        if (part === undefined) return null;
        return records.bytes(part.record).then(
          (bytes) => [reference, bytes] as const,
          () => null,
        );
      }),
    );
    const files = new Map(fetched.filter((entry) => entry !== null));
    return { key: records.key, files };
  }

  private async bakeDrawn(
    job: ImportJob,
    library: ImportLibrary,
    drawn: DrawnInstances,
    records: RecordFiles | null,
    {
      bakeSource,
      renames,
      unofficialAllowlist,
      fileColors,
      authoredPoseParts,
    }: Pick<CustomPass, "bakeSource" | "renames" | "unofficialAllowlist" | "fileColors"> & {
      readonly authoredPoseParts: ReadonlyArray<string>;
    },
    spent: TimeSpent,
    announce: (placement: BakedModel) => Promise<void>,
  ): Promise<BakeRounds> {
    if (!drawn.mask.includes(1)) {
      return {
        bake: null,
        issue: reasonFor(CORE_REASON.nothingDrawn),
        rounds: 0,
        helpersFailed: 0,
        shards: 0,
        shardsFromCache: 0,
        glyphFromCache: false,
        recordedParts: 0,
        phases: null,
        coverPhases: null,
        placedAt: null,
        keptAuthored: null,
      };
    }
    const inputs: BakeInputs = {
      source: bakeSource,
      drawn: drawn.mask,
      ...(drawn.piece === null ? {} : { piece: drawn.piece }),
      ...recordedInBakeSource(job, renames),
      studPrimitives: job.studPrimitives,
      unofficialAllowlist,
      colors: [
        ...job.colors,
        ...fileColors
          .filter(({ drawnAs }) => !isDirectColor(drawnAs))
          .map(({ drawnAs, value, alpha }) => ({ code: drawnAs, rgb: value, alpha })),
      ],
      tableDepthLdu: job.tableDepthLdu,
      vehicles: job.vehicles,
      omrAuthoringIdentification: true,
      authoredPoseParts,
    };
    let cached = UNCACHED_GLYPH;
    const local = this.helpers.length === 0 && this.localHelpers > 0;
    const helperCount = local ? this.localHelpers : this.helpers.length;
    const split = HELPER_SLICES * helperCount + PRIMARY_SLICES;
    let of = split;
    const visibility = (from: number, slices: number): VisibilityBakeRequest => ({
      ...inputs,
      shard: { from, to: from + slices, of, visibilityOnly: true },
    });
    const helped = Array.from({ length: helperCount }, (_, index) => ({
      helper: this.helpers[index],
      request: visibility(PRIMARY_SLICES + HELPER_SLICES * index, HELPER_SLICES),
    }));
    let helpersFailed = 0;
    const faces = await drawn.faces;
    const deferred = new Set<string>();
    for (let rounds = 1; rounds <= MAX_COMPILE_ROUNDS; rounds++) {
      const needs = this.compiler.bakeNeeds({ ...inputs, faces }, library, records);
      if (needs.status === "need") {
        const optional = new Set(needs.optional);
        const paths = new Set(
          needs.paths.filter((path) => !deferred.has(path) || !optional.has(path)),
        );
        if (paths.size > 0 || needs.paths.length === 0) {
          for (const path of await this.fetchNeeded(library, paths, spent, optional)) {
            deferred.add(path);
          }
          continue;
        }
      }
      await this.settleNestedPaths(library);
      const placementFor = (slices: number): PlacementBakeRequest => ({
        ...inputs,
        faces,
        shard: { from: 0, to: 0, of: slices, visibilityOnly: false },
        keepParts: true,
      });
      const primaryStarted = this.now();
      of = split;
      let placement: CachedBake;
      if (helperCount > 0 && this.bakes !== null) {
        const splitRequest = placementFor(split);
        const splitBake = await this.bakes.lookUp(this.compiler, splitRequest, library, records);
        let chosen = splitBake;
        let request = splitRequest;
        if (splitBake.kept === null) {
          const wholeRequest = placementFor(PRIMARY_SLICES);
          const wholeBake = await this.bakes.lookUp(this.compiler, wholeRequest, library, records);
          if (wholeBake.kept !== null || local) {
            of = PRIMARY_SLICES;
            chosen = wholeBake;
            request = wholeRequest;
          }
        }
        const baked = this.bakes.bakeLookedUp(chosen, this.compiler, request, library, records);
        placement = { ...baked, outcome: withPartsByFileName(baked.outcome) };
      } else {
        placement = await this.bake(placementFor(of), library, records);
      }
      const placed = placement.outcome;
      if (placed.status === "need") {
        await this.fetchNeeded(library, new Set(placed.paths), spent);
        continue;
      }
      const seat = placed.status === "baked" ? placementCarry(placed) : {};
      const assisted = (of === split ? helped : []).map(({ helper, request }) => {
        const seated = { ...request, ...seat };
        if (helper === undefined) return { request: seated, outcome: null };
        const outcome = helper.bake(seated, library, records);
        outcome.catch(() => undefined);
        return { request: seated, outcome };
      });
      if (placed.status === "baked") await announce(placed);
      const placedAt = this.now();
      cached =
        placed.status === "baked"
          ? ((await this.glyphs?.entry(library.key, { ...inputs, ...seat })) ?? UNCACHED_GLYPH)
          : UNCACHED_GLYPH;
      const primaryCover =
        placed.status === "baked"
          ? await this.bake(
              {
                ...visibility(0, PRIMARY_SLICES),
                glyph: this.bakes !== null || cached.glyph === null,
                ...seat,
              },
              library,
              records,
            )
          : null;
      const primaryMs =
        this.now() - primaryStarted + recordedMs(placement) + recordedMs(primaryCover);
      const deadlineMs = HELPER_DEADLINE_PER_PRIMARY_MS * primaryMs + HELPER_DEADLINE_SLACK_MS;
      const answered = await Promise.all(
        assisted.map(async ({ request, outcome }) => ({
          request,
          local: outcome === null,
          outcome: outcome === null ? null : await settledWithin(outcome, deadlineMs),
        })),
      );
      const shards = primaryCover === null ? [placement] : [placement, primaryCover];
      for (const { request, outcome, local: here } of answered) {
        if (here) {
          shards.push(await this.bake(request, library, records));
          continue;
        }
        if (outcome !== null && !asksForHeldFiles(outcome.outcome, library)) {
          shards.push(outcome);
          continue;
        }
        helpersFailed++;
        shards.push(await this.bake(request, library, records));
      }
      for (const { fresh } of shards) if (fresh !== null) await this.bakes?.keep(fresh);
      const outcomes = shards.map((shard) => shard.outcome);
      const needed = new Set(
        outcomes.flatMap((outcome) => (outcome.status === "need" ? outcome.paths : [])),
      );
      if (needed.size > 0) {
        await this.fetchNeeded(library, needed, spent);
        continue;
      }
      const baked: BakedModel[] = [];
      for (const outcome of outcomes) {
        switch (outcome.status) {
          case "baked":
            baked.push(outcome);
            break;
          case "failed":
            return {
              bake: null,
              issue: {
                code: CORE_REASON.bakeFailed,
                subjects: [],
                detail: withoutReservedPaths(outcome.message),
              },
              rounds,
              helpersFailed,
              shards: shards.length,
              shardsFromCache: shards.filter((shard) => shard.cached).length,
              glyphFromCache: false,
              recordedParts: 0,
              phases: null,
              coverPhases: null,
              placedAt: null,
              keptAuthored: null,
            };
          case "need":
            throw new Error("a bake shard asked for files after the round that fetched them");
          default: {
            const unhandled: never = outcome;
            throw new Error(`unhandled bake outcome ${String(unhandled)}`);
          }
        }
      }
      const [first, ...others] = baked;
      if (!first) throw new Error("the bake round returned no shard");
      const cover = primaryCover?.outcome.status === "baked" ? primaryCover.outcome : null;
      if (cached.glyph === null && cover?.glyph) await cached.keep(cover.glyph);
      return {
        bake: {
          ...joinedShards(first, others),
          glyph: cached.glyph ?? cover?.glyph ?? null,
          glyphIssue: cover?.glyphIssue ?? null,
        },
        issue: null,
        rounds,
        helpersFailed,
        shards: shards.length,
        shardsFromCache: shards.filter((shard) => shard.cached).length,
        glyphFromCache: cached.glyph !== null,
        recordedParts: first.recordedParts,
        phases: first.phases,
        coverPhases: cover?.phases ?? null,
        placedAt,
        keptAuthored: first.keptAuthored,
      };
    }
    throw new Error(`bake closure still growing after ${MAX_COMPILE_ROUNDS} rounds`);
  }

  private async bake(
    request: BakeRequest,
    library: LibraryFiles,
    records: RecordFiles | null,
  ): Promise<CachedBake> {
    const baked =
      this.bakes === null
        ? { outcome: this.compiler.bake(request, library, records), cached: false, fresh: null }
        : await this.bakes.bake(this.compiler, request, library, records);
    return { ...baked, outcome: withPartsByFileName(baked.outcome) };
  }

  private async fromRecords(
    job: ImportJob,
    outside: ReadonlyArray<string>,
    pinned: ReadonlyMap<string, LibraryBakePart>,
  ): Promise<ReadonlyArray<Extract<PartOutcome, { status: "compiled" }>>> {
    const records = this.records;
    if (records === null || job.lod !== RECORDED_LOD) return [];
    const outcomes = await Promise.all(
      outside.map(async (reference) => {
        const part = pinned.get(reference);
        if (part === undefined) return null;
        return records.bytes(part.glb).then(
          (glb) => compiledFromGlb(reference, glb),
          () => null,
        );
      }),
    );
    return outcomes.filter((outcome) => outcome !== null);
  }

  private async resolveOutside(
    job: ImportJob,
    library: ImportLibrary,
    outside: ReadonlyArray<string>,
    inlineParts: ReadonlyArray<InlinePart>,
    pinned: ReadonlyMap<string, LibraryBakePart>,
    spent: TimeSpent,
  ): Promise<Outcomes> {
    const parts = new Map<string, Exclude<PartOutcome, { status: "need" }>>();
    const recordable = this.records !== null && job.lod === RECORDED_LOD;
    const compiles = (references: ReadonlyArray<string>, inlineChecks: ReadonlyArray<InlinePart>) =>
      this.compileClosure(
        job,
        library,
        {
          parts: references,
          inlineChecks,
          unofficialAllowlist: job.unofficialAllowlist,
          infer: NOTHING_INFERRED,
          shadowPatchManifest: null,
        },
        spent,
      );
    const [recorded, unrecorded] = await Promise.all([
      spent.during("recordFetchMs", () => this.fromRecords(job, outside, pinned)),
      compiles(
        outside.filter((reference) => !recordable || !pinned.has(reference)),
        inlineParts,
      ),
    ]);
    const fromLibraryBake = new Set<string>();
    for (const outcome of recorded) {
      parts.set(outcome.reference, outcome);
      fromLibraryBake.add(outcome.reference);
    }
    for (const [reference, outcome] of unrecorded.parts) parts.set(reference, outcome);
    const unread = await compiles(
      outside.filter((reference) => !parts.has(reference)),
      [],
    );
    for (const [reference, outcome] of unread.parts) parts.set(reference, outcome);
    return {
      parts,
      inline: unrecorded.inline,
      rounds: unrecorded.rounds + unread.rounds,
      weldEpsilonLdu: Math.max(unrecorded.weldEpsilonLdu, unread.weldEpsilonLdu),
      fromLibraryBake,
    };
  }

  private async compileClosure(
    job: ImportJob,
    library: ImportLibrary,
    request: ClosureRequest,
    spent: TimeSpent,
  ): Promise<CompiledClosure> {
    const parts = new Map<string, Exclude<PartOutcome, { status: "need" }>>();
    const inline = new Map<string, Exclude<InlineOutcome, { status: "need" }>>();
    let pendingParts = [...request.parts];
    let pendingChecks = [...request.inlineChecks];
    let weldEpsilonLdu = 0;
    let rounds = 0;
    while (pendingParts.length > 0 || pendingChecks.length > 0) {
      if (rounds === MAX_COMPILE_ROUNDS) {
        throw new Error(`part closure still growing after ${MAX_COMPILE_ROUNDS} rounds`);
      }
      rounds++;
      const compileRequest = {
        lod: job.lod,
        studPrimitives: job.studPrimitives,
        unofficialAllowlist: request.unofficialAllowlist,
        connectors: {
          primitives: job.primitives,
          sectionVocabulary: job.sectionVocabulary,
          cavityProbe: job.cavityProbe,
          ...(job.axleProbe !== undefined ? { axleProbe: job.axleProbe } : {}),
          infer: request.infer,
          shadowPatchManifest: request.shadowPatchManifest,
        },
        parts: pendingParts,
        model: job.text,
        inlineChecks: pendingChecks,
      };
      const output = spent.inside("compileMs", () =>
        this.compiler.compile(compileRequest, library),
      );
      weldEpsilonLdu = output.weldEpsilonLdu;
      const needed = new Set<string>();
      pendingParts = [];
      for (const outcome of output.parts) {
        if (outcome.status === "need") {
          outcome.paths.forEach((path) => needed.add(path));
          pendingParts.push(outcome.reference);
        } else {
          parts.set(outcome.reference, outcome);
        }
      }
      pendingChecks = [];
      for (const outcome of output.inline) {
        if (outcome.status === "need") {
          outcome.paths.forEach((path) => needed.add(path));
          pendingChecks.push({ inline: outcome.inline, official: outcome.official });
        } else {
          inline.set(outcome.inline, outcome);
        }
      }
      await this.fetchNeeded(library, needed, spent);
    }
    return { parts, inline, rounds, weldEpsilonLdu };
  }
}

const PART_EXTENSION = ".dat";

function holdsLooseRail(
  inputs: ImportTrackInputs,
  custom: Pick<CustomPass, "paths">,
  track: ImportedTrack,
  model: Pick<ImportResult, "instanceCount" | "partIds" | "partIndex">,
): boolean {
  const loose = new Set(inputs.looseRails ?? []);
  for (const row of track.parts) {
    if (row.looseRail === true && custom.paths.has(row.partId)) loose.add(row.partId);
  }
  const seen = new Set<string>();
  for (let i = 0; i < model.instanceCount; i++) {
    const partId = model.partIds[model.partIndex[i] ?? 0] ?? "";
    if (seen.has(partId)) continue;
    seen.add(partId);
    if (loose.has(partId)) return true;
  }
  return false;
}

function importedInstances(
  model: Pick<ImportResult, "instanceCount" | "partTransforms" | "partIds" | "partIndex">,
  custom: Pick<CustomPass, "paths">,
  [seatX, seatZ]: readonly [number, number],
): string {
  const lines = ["0 Imported instances"];
  const m = model.partTransforms;
  for (let i = 0; i < model.instanceCount; i++) {
    const partId = model.partIds[model.partIndex[i] ?? 0] ?? "";
    const reference = custom.paths.get(partId) ?? libraryReference(partId);
    const o = i * MATRIX_FLOATS;
    const at = (k: number) => m[o + k] ?? 0;
    const ldraw = [
      at(3) - seatX,
      -at(7),
      -(at(11) - seatZ),
      at(0),
      at(1),
      -at(2),
      at(4),
      at(5),
      -at(6),
      -at(8),
      -at(9),
      at(10),
    ];
    const file = reference.endsWith(PART_EXTENSION) ? reference : `${reference}${PART_EXTENSION}`;
    lines.push(`1 16 ${ldraw.join(" ")} ${file}`);
  }
  return `${lines.join("\n")}\n`;
}
function rollingSurfaces(
  outcome: Exclude<PartOutcome, { status: "need" }> | undefined,
): PoolWheelset["surfaces"] | null {
  if (outcome?.status !== "compiled") return null;
  const glb = outcome.glb;
  const bytes = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength);
  return (
    parseGlb(bytes as ArrayBuffer, outcome.reference).document.extras.rolling?.surfaces ?? null
  );
}

const NOTHING_DRAWN = "it has no faces and no studs";

function drawsNothing(glb: Uint8Array, reference: string): boolean {
  const bytes = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength);
  const { meshes, extras } = parseGlb(bytes as ArrayBuffer, reference).document;
  return extras.studs.length === 0 && meshes.every(({ primitives }) => primitives.length === 0);
}

function compiledFromGlb(
  reference: string,
  glb: Uint8Array,
): Extract<PartOutcome, { status: "compiled" }> | null {
  try {
    const bytes = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength);
    const { ldraw, sources } = parseGlb(bytes as ArrayBuffer, reference).document.extras;
    return {
      status: "compiled",
      reference,
      glb,
      record: null,
      glyph: null,
      file: ldraw.file,
      header: {
        name: ldraw.name,
        title: ldraw.title,
        author: ldraw.author,
        license: ldraw.license,
        ldrawOrg: ldraw.ldrawOrg,
      },
      files: sources.length,
      connectors: null,
    };
  } catch {
    return null;
  }
}

function instanceCounts(read: ModelRead): Uint32Array {
  const counts = new Uint32Array(read.parts.length);
  for (const part of read.instancePart) counts[part] = (counts[part] ?? 0) + 1;
  return counts;
}

function failureResolution(
  counted: Counted,
  failure: Failure,
  definedInline: boolean,
): PartResolution {
  switch (failure.kind) {
    case "unresolved":
      if (failure.from === "" || failure.from === undefined) {
        return { kind: "notInLibrary", ...counted, definedInline };
      }
      return {
        kind: "missingSubfile",
        ...counted,
        missing: failure.missing ?? "",
        from: failure.from,
      };
    case "unofficial":
      return {
        kind: "rejected",
        ...counted,
        gate: failure.kind,
        path: failure.path ?? counted.official,
        message: failure.message,
      };
    case "malformed":
      return {
        kind: "malformed",
        ...counted,
        findings: failure.findings ?? [],
        message: failure.message,
      };
    case "tooLarge":
      if (failure.cause === undefined) {
        throw new Error(`${counted.official}: a tooLarge failure arrived without its cause`);
      }
      return { kind: "tooLarge", ...counted, cause: failure.cause, message: failure.message };
    case "tooDeep":
    case "noStudRing":
      return { kind: "failed", ...counted, message: failure.message };
    default: {
      const unhandled: never = failure.kind;
      throw new Error(`unhandled failure ${String(unhandled)}`);
    }
  }
}

function officialResolution(
  counted: Counted,
  bundleIds: ReadonlySet<string>,
  outcomes: Outcomes,
): PartResolution {
  const partId = bundlePartId(counted.official);
  if (bundleIds.has(partId)) return { kind: "bundle", ...counted, partId };
  const outcome = outcomes.parts.get(counted.official);
  if (!outcome) throw new Error(`no compile outcome for ${counted.official}`);
  switch (outcome.status) {
    case "compiled":
      if (drawsNothing(outcome.glb, counted.reference)) {
        return { kind: "failed", ...counted, message: NOTHING_DRAWN };
      }
      return {
        kind: "compiled",
        ...counted,
        partId,
        file: outcome.file,
        header: outcome.header,
        sourceFiles: outcome.files,
      };
    case "failed":
      return failureResolution(counted, outcome, counted.reference !== counted.official);
    default: {
      const unhandled: never = outcome;
      throw new Error(`unhandled outcome ${String(unhandled)}`);
    }
  }
}

function inlineResolution(
  counted: Counted,
  bundleIds: ReadonlySet<string>,
  outcomes: Outcomes,
): PartResolution {
  const check = outcomes.inline.get(counted.reference);
  if (!check) throw new Error(`no inline comparison for ${counted.reference}`);
  switch (check.status) {
    case "measured":
      if (check.withinWeld) return officialResolution(counted, bundleIds, outcomes);
      return {
        kind: "inlineDiffers",
        ...counted,
        colorsMatch: check.colorsMatch,
        inlineColors: check.inlineColors,
        officialColors: check.officialColors,
        maxMeasuredDistanceLdu: check.maxMeasuredDistanceLdu,
        surfaceWithinWeld: check.surfaceWithinWeld,
        weldEpsilonLdu: outcomes.weldEpsilonLdu,
      };
    case "failed":
      return failureResolution(counted, check, true);
    default: {
      const unhandled: never = check;
      throw new Error(`unhandled inline outcome ${String(unhandled)}`);
    }
  }
}

function isDrawable(
  part: PartResolution,
): part is Extract<PartResolution, { kind: "bundle" | "compiled" | "custom" }> {
  return part.kind === "bundle" || part.kind === "compiled" || part.kind === "custom";
}

export interface LsynthSegment {
  readonly partId: string;
  readonly ldrawColor: number;
  readonly instances: number;
}

export interface LsynthElementLine {
  readonly label: string;
  readonly ldrawColor: number;
  readonly count: number;
  readonly segments: ReadonlyArray<LsynthSegment>;
  readonly unverified?: boolean;
  readonly provenance?: ReadonlyArray<string>;
}

export interface FlexiblePathReport {
  readonly label: string;
  readonly unverified: boolean;
  readonly provenance: ReadonlyArray<string>;
}

const NO_LSYNTH_ELEMENT = -1;
const INHERIT_COLOR = 16;

function lsynthElementLines(
  read: ModelLsynth,
  partIdOf: (instance: number) => string | null,
  colors: ArrayLike<number>,
): ReadonlyArray<LsynthElementLine> {
  const segments = read.labels.map(() => new Map<string, LsynthSegment>());
  read.instanceElement.forEach((element, instance) => {
    const partId = element === NO_LSYNTH_ELEMENT ? null : partIdOf(instance);
    const tally = segments[element];
    if (partId === null || tally === undefined) return;
    const ldrawColor = colors[instance] ?? INHERIT_COLOR;
    const key = `${partId}\u0000${ldrawColor}`;
    tally.set(key, { partId, ldrawColor, instances: (tally.get(key)?.instances ?? 0) + 1 });
  });
  const lines = new Map<string, LsynthElementLine>();
  read.labels.forEach((label, element) => {
    const drawn = [...(segments[element]?.values() ?? [])];
    const ldrawColor = read.colors[element] ?? INHERIT_COLOR;
    if (drawn.length === 0) return;
    const key = `${label}\u0000${ldrawColor}`;
    const merged = new Map(
      (lines.get(key)?.segments ?? []).map((segment) => [
        `${segment.partId}\u0000${segment.ldrawColor}`,
        segment,
      ]),
    );
    for (const segment of drawn) {
      const at = `${segment.partId}\u0000${segment.ldrawColor}`;
      const before = merged.get(at)?.instances ?? 0;
      merged.set(at, { ...segment, instances: before + segment.instances });
    }
    const unverified = (lines.get(key)?.unverified ?? false) || (read.unverified[element] ?? false);
    const provenance = [
      ...new Set([...(lines.get(key)?.provenance ?? []), ...(read.provenance[element] ?? [])]),
    ];
    lines.set(key, {
      label,
      ldrawColor,
      count: (lines.get(key)?.count ?? 0) + 1,
      segments: [...merged.values()],
      ...(unverified ? { unverified } : {}),
      ...(provenance.length > 0 ? { provenance } : {}),
    });
  });
  return [...lines.values()];
}

function drawnPartId(
  read: Pick<ModelRead, "instancePart">,
  parts: ReadonlyArray<PartResolution>,
  drawn: Uint8Array,
  instance: number,
): string | null {
  const resolved = parts[read.instancePart[instance] ?? -1];
  return drawn[instance] === 1 && resolved !== undefined && isDrawable(resolved)
    ? resolved.partId
    : null;
}

function listedFileColors(
  onInstances: ReadonlyArray<FileColor>,
  inOwnParts: ReadonlyArray<FileColor>,
): ReadonlyArray<FileColor> {
  const listed = new Set(onInstances.map(definitionText));
  return [...onInstances, ...inOwnParts.filter((color) => !listed.has(definitionText(color)))];
}

function assemble(
  job: ImportJob,
  read: ModelRead,
  parts: ReadonlyArray<PartResolution>,
  outcomes: Outcomes,
  custom: CustomPass,
): Assembled {
  const ldconfig = new Set(job.ldconfigCodes);
  const fileColorCodes = new Set(
    read.fileColors.map((fileColor) => fileColor.drawnAs).filter((code) => !isDirectColor(code)),
  );
  const unknownColors = new Map<number, number>();
  const directColors = new Set<number>();
  const mainColorParts = new Map<string, number>();
  const localIndex = new Map<string, number>();
  const partIds: string[] = [];
  const part = read.instancePart;
  const color = read.instanceColor;
  const transform = read.instanceTransform;
  const submodel = read.instanceSubmodel;
  const total = part.length;
  const partIndex = new Uint32Array(total);
  const instanceReference = new Uint32Array(total);
  const ldrawColor = new Uint32Array(total);
  const matrices = new Float32Array(total * MATRIX_FLOATS);
  const partTransforms = new Float64Array(total * MATRIX_FLOATS);
  const ofPart = new Int32Array(total);
  const drawnMask = new Uint8Array(total);
  let drawn = 0;
  for (let i = 0; i < total; i++) {
    const source = part[i] ?? 0;
    const code = color[i] ?? 0;
    const resolved = parts[source];
    if (!resolved || !isDrawable(resolved)) continue;
    if (isDirectColor(code)) {
      directColors.add(code);
    } else if (!fileColorCodes.has(code) && !ldconfig.has(code)) {
      unknownColors.set(code, (unknownColors.get(code) ?? 0) + 1);
      continue;
    }
    let local = localIndex.get(resolved.partId);
    if (local === undefined) {
      local = partIds.length;
      localIndex.set(resolved.partId, local);
      partIds.push(resolved.partId);
    }
    if (code === MAIN_COLOR) {
      const reference = read.parts[source] ?? resolved.partId;
      mainColorParts.set(reference, (mainColorParts.get(reference) ?? 0) + 1);
    }
    partIndex[drawn] = local;
    instanceReference[drawn] = source;
    ldrawColor[drawn] = code;
    const row = transform.subarray(i * MATRIX_FLOATS, (i + 1) * MATRIX_FLOATS);
    partTransforms.set(row, drawn * MATRIX_FLOATS);
    matrices.set(row, drawn * MATRIX_FLOATS);
    ofPart[drawn] = submodel[i] ?? MODEL_ROOT;
    drawnMask[i] = 1;
    drawn++;
  }
  const submodels: ImportedSubmodels = {
    count: read.submodelParent.length,
    parent: read.submodelParent,
    matrices: read.submodelMatrix,
    ofPart: ofPart.slice(0, drawn),
    names: read.submodelNames,
  };
  if (!submodelTreeFits(submodels, drawn)) {
    throw new Error(`${job.fileName}: the bake returned an inconsistent sub-model tree`);
  }
  const compiled: CompiledGlb[] = [];
  const compiledIds = new Set<string>();
  for (const resolved of parts) {
    if (resolved.kind !== "compiled" && resolved.kind !== "custom") continue;
    if (compiledIds.has(resolved.partId) || !localIndex.has(resolved.partId)) continue;
    const glb =
      resolved.kind === "custom"
        ? custom.compiled.get(resolved.partId)?.glb
        : compiledGlb(outcomes.parts.get(resolved.official));
    if (glb === undefined) continue;
    compiledIds.add(resolved.partId);
    compiled.push({
      partId: resolved.partId,
      glb,
      source:
        resolved.kind === "compiled" && outcomes.fromLibraryBake.has(resolved.official)
          ? "library-bake"
          : "import",
    });
  }
  return {
    drawn: drawnMask,
    result: {
      report: {
        fileName: job.fileName,
        mirror: job.source,
        lod: job.lod,
        sections: read.sections,
        instanceCount: total,
        drawnInstanceCount: drawn,
        parts,
        inlineParts: read.inlineParts,
        looseGeometry: read.looseGeometry,
        damagedLines: read.damagedLines,
        flexiblePaths: read.lsynth.labels.flatMap((label, at) => {
          const unverified = read.lsynth.unverified[at] ?? false;
          const provenance = read.lsynth.provenance[at] ?? [];
          return unverified || provenance.length > 0 ? [{ label, unverified, provenance }] : [];
        }),
        fileColors: listedFileColors(read.fileColors, custom.fileColors),
        unknownColors: [...unknownColors].map(([code, instances]) => ({ code, instances })),
        directColors: [...directColors],
        mainColorParts: [...mainColorParts].map(([reference, instances]) => ({
          part: reference,
          instances,
        })),
        compileRounds: outcomes.rounds + custom.rounds,
      },
      partIds,
      instanceCount: drawn,
      partIndex: partIndex.slice(0, drawn),
      instanceReference: instanceReference.slice(0, drawn),
      ldrawColor: ldrawColor.slice(0, drawn),
      fileColors: [...read.fileColors, ...custom.fileColors],
      matrices: matrices.slice(0, drawn * MATRIX_FLOATS),
      partTransforms: partTransforms.slice(0, drawn * MATRIX_FLOATS),
      shape: job.piece === undefined ? read.shape : null,
      submodels,
      compiled,
    },
  };
}

function translatedRows<Rows extends Float32Array | Float64Array>(
  rows: Rows,
  [x, z]: readonly [number, number],
): Rows {
  const moved = rows.slice() as Rows;
  for (let o = 0; o < moved.length; o += MATRIX_FLOATS) {
    moved[o + MATRIX_TRANSLATION_X] = (moved[o + MATRIX_TRANSLATION_X] ?? 0) + x;
    moved[o + MATRIX_TRANSLATION_Z] = (moved[o + MATRIX_TRANSLATION_Z] ?? 0) + z;
  }
  return moved;
}

function seatedShape<Shape extends Pick<ImportResult, "matrices" | "partTransforms" | "submodels">>(
  shape: Shape,
  bake: { readonly lattice: { readonly seatOffset: readonly [number, number] } | null } | null,
): Shape {
  const offset = bake?.lattice?.seatOffset;
  if (offset === undefined || (offset[0] === 0 && offset[1] === 0)) return shape;
  return {
    ...shape,
    matrices: translatedRows(shape.matrices, offset),
    partTransforms: translatedRows(shape.partTransforms, offset),
    submodels: { ...shape.submodels, matrices: translatedRows(shape.submodels.matrices, offset) },
  };
}

function placementCarry(baked: BakedModel): Pick<BakeInputs, "seatOffset" | "keptAuthored"> {
  const offset = baked.lattice?.seatOffset;
  const kept = baked.keptAuthored;
  return {
    ...(offset === undefined || (offset[0] === 0 && offset[1] === 0) ? {} : { seatOffset: offset }),
    ...(keepsAuthoredJoints(kept) ? { keptAuthored: kept } : {}),
  };
}

function keepsAuthoredJoints(kept: KeptAuthored | null): kept is KeptAuthored {
  return kept !== null && (kept.line.length > 0 || kept.carried.part.length > 0);
}

function repositioned<
  Shape extends Pick<ImportResult, "matrices" | "partTransforms" | "submodels">,
>(
  shape: Shape,
  read: Pick<ModelRead, "instanceTransform" | "submodelMatrix">,
  drawnMask: Uint8Array,
): Shape {
  const matrices = new Float32Array(shape.matrices.length);
  const partTransforms = new Float64Array(shape.partTransforms.length);
  let drawn = 0;
  for (let i = 0; i < drawnMask.length; i++) {
    if (drawnMask[i] !== 1) continue;
    const row = read.instanceTransform.subarray(i * MATRIX_FLOATS, (i + 1) * MATRIX_FLOATS);
    partTransforms.set(row, drawn * MATRIX_FLOATS);
    matrices.set(row, drawn * MATRIX_FLOATS);
    drawn++;
  }
  return {
    ...shape,
    matrices,
    partTransforms,
    submodels: { ...shape.submodels, matrices: read.submodelMatrix },
  };
}

function compiledGlb(
  outcome: Exclude<PartOutcome, { status: "need" }> | undefined,
): Uint8Array | undefined {
  return outcome?.status === "compiled" ? outcome.glb : undefined;
}
