import type { ModelPartCells } from "./model-part-cells.ts";
import type {
  ConnectorIndexPaths,
  ConnectorLoad,
  PackageAttribution,
  PartConnectors,
} from "./connector-records.ts";
import {
  BundleLod,
  type UnseatableConnectors,
  type BundleIndex,
  type BundleManifest,
  type AuthoredIdentification,
  type BundleModelEntry,
  type CatalogPart,
  type CompilerColor,
  type BundleSource,
  type CompilerFlexibleDonors,
  type CompilerVehicles,
  type ElementExistenceFile,
  type PinnedOmrErrataFile,
  type LibraryBakeIndexRef,
  type LibraryConnectorsIndexRef,
  type LibraryFilesRef,
  type LibraryPartsFile,
  type OmrSetsFile,
  type RealSetInputsFile,
  type ShadowLibraryIndexRef,
  type ManifestPart,
  type ModelSection,
  type ModelVehicle,
  type MeasuredPierCourse,
  type PartRole,
  type PartRolling,
  type PartTechnic,
  type PartTopSurface,
  type PlacedCatalogTrack,
  type PlanOutline,
  type ProducedColors,
  type PrimitiveConnectorTable,
  type RollingDiagnosticsFile,
  type SectionVocabulary,
  type TrackInterlock,
  type OffGridInstance,
  type Vec3,
} from "@brr/schema/bundle";

export const BUNDLE_LODS: ReadonlyArray<BundleLod> = BundleLod.options;
export const DEFAULT_BUNDLE_MANIFEST_FILE = "manifest.json";

export interface MeshArrays {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
}

export const INHERIT_COLOR = 16;

export interface ColorGroup {
  readonly ldrawColor: number;
  readonly indices: Uint32Array;
}

export interface PartMesh {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly groups: ReadonlyArray<ColorGroup>;
}

export interface PartShapeAsset {
  readonly id: string;
  readonly title: string;
  readonly role: PartRole;
  readonly boundsMin: Vec3;
  readonly boundsMax: Vec3;
  readonly producedColor: number | undefined;
  readonly producedColors: ProducedColors | undefined;
  readonly studPrimitiveIndex: Uint8Array;
  readonly studColors: Uint32Array;
  readonly studMatrices: Float32Array;
  readonly technic: PartTechnic | null;
  readonly rolling: PartRolling | null;
  readonly topSurface: PartTopSurface | null;
  readonly outline: PlanOutline | null;
  readonly glyph?: Uint8Array;
  readonly cells?: ModelCells;
  readonly movedFrom?: ReadonlyArray<string>;
}

export interface PartAsset extends PartShapeAsset {
  readonly mesh: PartMesh;
}

export interface PartShapeRecord extends PartShapeAsset {
  readonly meshFile: string;
}

export interface ModelRecord {
  readonly entry: BundleModelEntry;
  readonly model: PartModel;
  readonly parts: ReadonlyArray<PartShapeRecord>;
  readonly identification: AuthoredIdentification | null;
  readonly undrawnSource: string | null;
  readonly undrawn: UndrawnParts | null;
}

export interface UndrawnParts {
  readonly sections: string;
  readonly names: ReadonlyArray<string>;
  readonly at: Uint32Array;
  readonly part: Uint16Array;
  readonly ldrawColor: Uint32Array;
  readonly matrices: Float32Array;
  readonly partTransforms: Float64Array;
  readonly submodel: Int32Array;
  readonly rest: ReadonlyArray<UndrawnRest>;
  readonly lattice: PartModelLattice | null;
  readonly studCover: ModelStudCover;
  readonly cells: ModelCells | null;
}

export interface UndrawnRest {
  readonly boundsMin: Vec3;
  readonly boundsMax: Vec3;
  readonly studMatrices: Float32Array;
}

export type FetchPriority = "high" | "low";

export interface StudPrimitiveAsset {
  readonly mesh: MeshArrays;
}

interface ModelVoxels {
  readonly origin: Vec3;
  readonly cellLdu: Vec3;
  readonly dims: Vec3;
  readonly cellIndex: Uint32Array;
  readonly ldrawColor: Uint32Array;
}

export interface ModelFarMesh {
  readonly mesh: PartMesh;
  readonly voxels: ModelVoxels;
}

export interface PartModelLattice {
  readonly phaseX: number;
  readonly phaseZ: number;
  readonly aabbMin: Vec3;
  readonly aabbMax: Vec3;
  readonly framed: boolean;
  readonly seatOffset: readonly [number, number];
}

export const NO_SEAT_OFFSET: readonly [number, number] = [0, 0];

export { EMPTY_COLUMN, type UnseatableConnectors } from "@brr/schema/bundle";

export type { ModelPartCells } from "./model-part-cells.ts";

export interface ModelCells {
  readonly originX: number;
  readonly originZ: number;
  readonly width: number;
  readonly depth: number;
  readonly restY: number;
  readonly footprint: Uint32Array;
  readonly flat: Uint32Array;
  readonly unenclosed: Uint32Array;
  readonly columnBottom: Int16Array;
  readonly columnTop: Int16Array;
  readonly footing: InstanceFooting;
  readonly partCells: ModelPartCells | null;
  readonly fieldStuds: readonly [number, number] | null;
  readonly unseatable?: UnseatableConnectors;
}

export interface InstanceFooting {
  readonly instance: Uint32Array;
  readonly cell: Uint32Array;
}

export interface ModelStudCover {
  readonly studs: number;
  readonly covered: number;
  readonly visibleBits: Uint32Array;
}

interface PartModelSubmodels {
  readonly count: number;
  readonly parent: Int32Array;
  readonly matrices: Float64Array;
  readonly ofPart: Int32Array;
  readonly names: ReadonlyArray<string>;
}

export interface PartModelLsynth {
  readonly label: string;
  readonly color: number;
  readonly unverified: boolean;
  readonly provenance: ReadonlyArray<string>;
  readonly instances: ReadonlyArray<number>;
}

export interface PartModel {
  readonly sections: ReadonlyArray<ModelSection>;
  readonly lattice: PartModelLattice | null;
  readonly studCover: ModelStudCover;
  readonly cells: ModelCells | null;
  readonly instanceCount: number;
  readonly partIndex: Uint16Array;
  readonly ldrawColor: Uint32Array;
  readonly matrices: Float32Array;
  readonly partTransforms: Float64Array;
  readonly offGridInstances?: ReadonlyArray<OffGridInstance>;
  readonly submodels: PartModelSubmodels;
  readonly vehicles: ReadonlyArray<PartVehicle>;
  readonly vehicleIssue?: string;
  readonly lsynth?: ReadonlyArray<PartModelLsynth>;
  readonly glyph?: Uint8Array;
}

export type PartVehicle = Omit<ModelVehicle, "body" | "bogies"> & {
  readonly body: Uint32Array;
  readonly bogies: ReadonlyArray<
    Omit<ModelVehicle["bogies"][number], "instances"> & { readonly instances: Uint32Array }
  >;
};

export type PartBundle = Pick<
  BundleManifest,
  | "bundleVersion"
  | "colors"
  | "credits"
  | "models"
  | "trackCatalog"
  | "trackBrushes"
  | "trackShapes"
  | "tablePlane"
> & {
  readonly parts: ReadonlyArray<PartAsset>;
  readonly studPrimitives: ReadonlyArray<StudPrimitiveAsset>;
};

type FilterablePart = Pick<ManifestPart, "id" | "role" | "displayColor">;

export type PartFilter = (part: FilterablePart) => boolean;

export interface ModelBundle {
  readonly bundle: PartBundle;
  readonly entry: BundleModelEntry;
  readonly model: PartModel;
  readonly farMesh: ModelFarMesh | undefined;
}

export interface PinnedSectionVocabulary {
  readonly sha256: string;
  readonly vocabulary: SectionVocabulary;
}

export interface ImportTrackRail {
  readonly part: string;
  readonly heads: ReadonlyArray<readonly [string, string]>;
}

export interface ImportPierCourses {
  readonly courses: ReadonlyArray<MeasuredPierCourse>;
  readonly caps: ReadonlyArray<MeasuredPierCourse>;
}

export interface ImportTrackCarrier {
  readonly part: string;
  readonly kind: string;
  readonly radiusStuds: number | null;
  readonly turnSteps: number | null;
  readonly straightStuds: number | null;
  readonly railColors: ReadonlyArray<number | null>;
  readonly railJoint?: true;
}

export interface ImportTrackContext {
  readonly catalogParts: ReadonlyArray<string>;
  readonly catalogCarriers: ReadonlyArray<ImportTrackCarrier>;
  readonly contactColors: ReadonlyArray<number>;
  readonly rails: ReadonlyArray<ImportTrackRail>;
  readonly railwayWheelsets: ReadonlyArray<{
    readonly reference: string;
    readonly wheelset: number;
  }>;
  readonly interlock: TrackInterlock;
  readonly endFaceParts: ReadonlyArray<string>;
  readonly placedBy: ReadonlyArray<PlacedCatalogTrack>;
  readonly pierCourses?: ImportPierCourses;
  readonly subplacements: ReadonlyArray<unknown>;
  readonly looseRails: ReadonlyArray<string>;
}

export interface ImportContext {
  readonly bundleVersion: string;
  readonly source: BundleSource;
  readonly connectorIndexes: ConnectorIndexPaths;
  readonly connectorPacks: ConnectorIndexPaths | null;
  readonly unofficialAllowlist: ReadonlyArray<string>;
  readonly studPrimitiveNames: ReadonlyArray<string>;
  readonly primitives: PrimitiveConnectorTable | null;
  readonly sectionVocabulary: PinnedSectionVocabulary;
  readonly flexibleDonors: CompilerFlexibleDonors | null;
  readonly cavityProbe: string;
  readonly partIds: ReadonlyArray<string>;
  readonly ldconfigCodes: ReadonlyArray<number>;
  readonly compilerColors: ReadonlyArray<CompilerColor>;
  readonly tableDepthLdu: number;
  readonly vehicles: CompilerVehicles | null;
  readonly track: ImportTrackContext | null;
  readonly libraryBake: LibraryBakeIndexRef | null;
  readonly libraryConnectors: LibraryConnectorsIndexRef | null;
  readonly shadowLibrary: ShadowLibraryIndexRef | null;
  readonly libraryFiles: LibraryFilesRef | null;
  readonly omrErrata: PinnedOmrErrataFile | null;
}

export interface CompiledPartGlb {
  readonly partId: string;
  readonly glb: Uint8Array;
}

interface CatalogPartComponent {
  readonly part: string;
  readonly color: number;
}

interface CatalogPartIds {
  readonly rebrickable: string | null;
  readonly bricklink: string | null;
  readonly bricklinkFromKeywordOnly?: boolean;
  readonly components?: ReadonlyArray<CatalogPartComponent>;
  readonly stickerSheet?: boolean;
  readonly notSoldAlone?: boolean;
  readonly pieceOfPart?: boolean;
  readonly assembledAs?: ReadonlyArray<{
    readonly assembly: string;
    readonly with: ReadonlyArray<CatalogPartComponent & { readonly quantity: number }>;
  }>;
}

interface CatalogColorIds {
  readonly rebrickable: number | null;
  readonly bricklink: number | null;
}

export interface CatalogCrosswalk {
  readonly parts: ReadonlyMap<string, CatalogPartIds>;
  readonly colors: ReadonlyMap<number, CatalogColorIds>;
  readonly thirdParty: ReadonlyMap<string, string>;
  readonly stickerSheetColor?: CatalogColorIds;
}

export type BricklinkPartCandidates = Readonly<Record<string, ReadonlyArray<string>>>;

export interface IPartBundleLoader {
  loadManifestFile(): Promise<string>;
  loadIndex(lod: BundleLod): Promise<BundleIndex>;
  loadStudPrimitives(lod: BundleLod): Promise<ReadonlyArray<StudPrimitiveAsset>>;
  loadPartShapes(
    lod: BundleLod,
    parts: ReadonlyArray<CatalogPart>,
  ): Promise<ReadonlyArray<PartShapeRecord>>;
  loadModelRecord(lod: BundleLod, name: string): Promise<ModelRecord>;
  loadPartMesh(lod: BundleLod, file: string, priority: FetchPriority): Promise<PartMesh>;
  setPartMeshPriority(lod: BundleLod, file: string, priority: FetchPriority): void;
  loadFarModelMesh(name: string, priority: FetchPriority): Promise<PartMesh | null>;
  loadPartFiles(lod: BundleLod): Promise<ReadonlyMap<string, string>>;
  loadManifest(lod: BundleLod): Promise<BundleManifest>;
  load(lod: BundleLod, include: PartFilter): Promise<PartBundle>;
  loadModel(lod: BundleLod, name: string): Promise<ModelBundle>;
  importContext(lod: BundleLod): Promise<ImportContext>;
  loadPartConnectors(lod: BundleLod, partId: string): Promise<PartConnectors | null>;
  readPartConnectors(lod: BundleLod, partId: string): Promise<ConnectorLoad>;
  prefetchPartConnectors(lod: BundleLod): Promise<void>;
  loadConnectivityAttribution(lod: BundleLod): Promise<PackageAttribution>;
  loadSectionVocabularyAttribution(lod: BundleLod): Promise<PackageAttribution | null>;
  loadPartSet(
    lod: BundleLod,
    partIds: ReadonlyArray<string>,
    compiled: ReadonlyArray<CompiledPartGlb>,
  ): Promise<PartBundle>;
  loadCrosswalk(lod: BundleLod): Promise<CatalogCrosswalk>;
  loadBricklinkParts(lod: BundleLod): Promise<BricklinkPartCandidates>;
  loadBlueBrickParts(lod: BundleLod): Promise<Readonly<Record<string, string>>>;
  loadRollingDiagnostics(lod: BundleLod): Promise<RollingDiagnosticsFile | null>;
  loadLibraryParts(lod: BundleLod): Promise<LibraryPartsFile | null>;
  loadOmrSets(lod: BundleLod): Promise<OmrSetsFile | null>;
  loadRealSetInputs(lod: BundleLod): Promise<RealSetInputsFile | null>;
  loadElementExistence(lod: BundleLod): Promise<ElementExistenceFile | null>;
}

export interface IAssetFetcher {
  bytes(path: string): Promise<ArrayBuffer>;
  text(path: string): Promise<string>;
}
