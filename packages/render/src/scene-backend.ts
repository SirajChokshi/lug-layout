import type { PartAsset, PartMesh, StudPrimitiveAsset } from "@brr/catalog";
import type { ColorFinish } from "@brr/schema/bundle";
import { CHUNK_STUDS } from "@brr/math";

export type GraphicsApi = "webgpu" | "webgl2";

const GUIDE_LINES_PER_CHUNK = 4;
export const GUIDE_GRID_STUDS = CHUNK_STUDS / GUIDE_LINES_PER_CHUNK;

export const LOOK_FEATURES = ["plastic", "gtao", "outlines", "bevel", "shadows", "oit"] as const;

export type LookFeature = (typeof LOOK_FEATURES)[number];

export const DEFAULT_LOOK_FEATURES: ReadonlyArray<LookFeature> = [
  "plastic",
  "outlines",
  "bevel",
  "shadows",
];

export type LookSettings = Readonly<Record<LookFeature, boolean>>;

export interface SceneBackendConfig {
  readonly canvas: HTMLCanvasElement;
  readonly api: GraphicsApi;
  readonly pixelRatio: number;
  readonly antialias: boolean;
  readonly look: LookSettings;
}

export interface BackendInfo {
  readonly requestedApi: GraphicsApi;
  readonly activeApi: GraphicsApi;
  readonly adapter: string;
  readonly backgroundSrgb: number;
  readonly look: LookSettings;
  readonly shadows: boolean;
  readonly webGpuFailure?: string;
}

export interface GeometrySet {
  readonly parts: ReadonlyArray<PartAsset>;
  readonly studPrimitives: ReadonlyArray<StudPrimitiveAsset>;
}

export type PaletteFinish = ColorFinish | "plastic" | "fabric";

export const PALETTE_FINISHES: ReadonlyArray<PaletteFinish> = [
  "plastic",
  "chrome",
  "metal",
  "matteMetallic",
  "pearlescent",
  "rubber",
  "fabric",
];

export function finishIndexOf(finish: PaletteFinish | undefined): number {
  return PALETTE_FINISHES.indexOf(finish ?? "plastic");
}

export interface PaletteColors {
  readonly srgb: Uint8Array;
  readonly alpha: Uint8Array;
  readonly edgeSrgb: Uint8Array;
  readonly finish: Uint8Array;
  readonly luminance: Uint8Array;
  readonly grainSrgb: Uint8Array;
  readonly grainFraction: Float32Array;
}

export interface PartPalette {
  readonly detailed: GeometrySet;
  readonly colors: PaletteColors;
  readonly ldrawColors: ReadonlyMap<number, LdrawColor>;
}

export type PaletteLevel = "detailed" | "far";

export interface NeededMeshListener {
  hold(detailedIndices: Uint32Array, farIndices: Uint32Array): void;
  release(detailedIndices: Uint32Array, farIndices: Uint32Array): void;
  setWaiting?(waiting: boolean): void;
}

export const STUD_OF_UNOWNED_PART = 0x80000000;

export interface PartMeshUpdate {
  readonly index: number;
  readonly level: PaletteLevel;
  readonly part: PartAsset;
}

export interface LdrawColor {
  readonly srgb: number;
  readonly alpha: number;
}

export interface StudInstances {
  readonly count: number;
  readonly primitiveIndex: Uint8Array;
  readonly colorIndex: Uint16Array;
  readonly matrices: Float32Array;
  readonly part?: Uint32Array;
}

export interface FarModelPlacement {
  readonly modelIndex: number;
  readonly originX: number;
  readonly originZ: number;
  readonly matrix: Float32Array;
  readonly chunkKeys: ReadonlyArray<number>;
}

const CROSSING_RAMP_PREVIEW_BASE = -(2 ** 48);

export function crossingRampPreviewChunk(chunk: number): number {
  return CROSSING_RAMP_PREVIEW_BASE - chunk;
}

export function isCrossingRampPreviewChunk(key: number): boolean {
  return key <= CROSSING_RAMP_PREVIEW_BASE;
}

export interface ChunkInstances {
  readonly originX: number;
  readonly originZ: number;
  readonly count: number;
  readonly partIndex: Uint16Array;
  readonly colorIndex: Uint16Array;
  readonly matrices: Float32Array;
  readonly studs: StudInstances;
  readonly voxelized?: Uint8Array;
  readonly owners?: Uint32Array;
  readonly studOwners?: Uint32Array;
}

export type ChunkTier = "near" | "mid" | "far";

export interface FrameStats {
  drawCalls: number;
  triangles: number;
  nearChunks: number;
  midChunks: number;
  farChunks: number;
  nearestStudPitchPx: number;
  renderOriginChunkX: number;
  renderOriginChunkZ: number;
  rebaseCount: number;
}

export interface RebaseEvent {
  readonly frame: number;
  readonly chunkX: number;
  readonly chunkZ: number;
  readonly chunks: number;
  readonly ms: number;
}

export interface BufferMemory {
  readonly vertexIndexBytes: number;
  readonly otherBytes: number;
}

export interface WorldBox {
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
}

export type MarkerKind = "joined" | "open" | "flush" | "mismatch" | "ramp";

export interface EdgeMarker {
  readonly box: WorldBox;
  readonly kind: MarkerKind;
}

export type GhostTone = "fits" | "mates" | "warns" | "refused";

export const GHOST_PART_HIDDEN = 0;
export const GHOST_PART_PLAIN = 1;
export const GHOST_PART_REFUSED = 2;
export const GHOST_PART_WARNED = 3;
export const GHOST_PART_LIFTED = 4;

export interface GhostSprite {
  readonly sprite: number;
  readonly x: number;
  readonly z: number;
  readonly rot: number;
}

export interface GhostGlyphs {
  readonly sprites?: ReadonlyArray<GhostSprite>;
  readonly parts: Uint8Array | null;
  readonly studs: Uint8Array | null;
  readonly replaced?: EnvelopeShape;
  readonly partColors?: Uint16Array;
}

export const SIDE_MARK_PIN = 0;
export const SIDE_MARK_HOLE = 1;

export interface GhostStreetSide {
  readonly x: number;
  readonly yLdu: number;
  readonly z: number;
  readonly outwardX: number;
  readonly outwardZ: number;
  readonly halfLength: number;
}

export interface GhostSideMarks {
  readonly count: number;
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly outwardX: Int8Array;
  readonly outwardZ: Int8Array;
  readonly kind: Uint8Array;
  readonly streets?: ReadonlyArray<GhostStreetSide>;
}

export interface GhostVerdict {
  readonly tone: GhostTone | null;
  readonly hit: WorldBox | null;
  readonly blockers: ReadonlyArray<WorldBox>;
  readonly precise: boolean;
}

export interface FitGhostPose {
  readonly x: number;
  readonly yLdu: number;
  readonly z: number;
  readonly rot: number;
}

export type TrackEndKind = "open" | "gap" | "target" | "joinable";

export interface TrackEndMarker {
  readonly xLdu: number;
  readonly yLdu: number;
  readonly zLdu: number;
  readonly headingRadians: number;
  readonly kind: TrackEndKind;
  readonly widthLdu: number | null;
}

export type TrackJoinMarker = Omit<TrackEndMarker, "kind">;

export const RAY_FLOATS = 6;
export const RAY_NDC_X = 0;
export const RAY_NDC_Y = 1;
export const RAY_NDC_FLOATS = 2;
export const CAMERA_FOV_DEGREES = 40;
export const VIEW_EYE_X = 0;
export const VIEW_EYE_Y = 1;
export const VIEW_EYE_Z = 2;
export const VIEW_AT_X = 3;
export const VIEW_AT_Y = 4;
export const VIEW_AT_Z = 5;
export const VIEW_PLAN_HALF_HEIGHT = 6;
export const VIEW_FLOATS = 7;
export const PERSPECTIVE_VIEW = 0;

export function writePerspectiveView(
  out: Float64Array,
  eyeX: number,
  eyeY: number,
  eyeZ: number,
  atX: number,
  atY: number,
  atZ: number,
): Float64Array {
  out[VIEW_EYE_X] = eyeX;
  out[VIEW_EYE_Y] = eyeY;
  out[VIEW_EYE_Z] = eyeZ;
  out[VIEW_AT_X] = atX;
  out[VIEW_AT_Y] = atY;
  out[VIEW_AT_Z] = atZ;
  out[VIEW_PLAN_HALF_HEIGHT] = PERSPECTIVE_VIEW;
  return out;
}

export interface GroundRect {
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
}

export interface GroundUnderlay {
  readonly image: Blob;
  readonly cornerX: number;
  readonly cornerZ: number;
  readonly lduPerPixel: number;
  readonly opacity: number;
  readonly undrawn: () => void;
}

export interface GroundSettings {
  readonly topYLdu: number;
  readonly floorYLdu: number;
  readonly grid: boolean;
  readonly table: GroundRect | null;
  readonly skirtSrgb?: number;
  readonly underlay?: GroundUnderlay;
}

export type GuideKind = "ruler" | "axis" | "draft" | "refused" | "added" | "removed" | "moved";

export interface GuideSegment {
  readonly kind: GuideKind;
  readonly ax: number;
  readonly ay: number;
  readonly az: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
}

export interface NoteArea {
  readonly outline: Float64Array;
  readonly rgb: number;
}

export interface NotePath {
  readonly points: Float64Array;
  readonly closed: boolean;
  readonly rgb: number;
}

export interface EnvelopeShape {
  readonly y: number;
  readonly segments: Float64Array;
}

export interface NoteShapes {
  readonly y: number;
  readonly areas: ReadonlyArray<NoteArea>;
  readonly paths: ReadonlyArray<NotePath>;
}

export const PROJECTED_NDC_X = 0;
export const PROJECTED_NDC_Y = 1;
export const PROJECTED_IN_VIEW = 2;
export const PROJECTION_FLOATS = 3;

interface PlanTableOverlay extends WorldBox {
  readonly srgb: number | null;
}

interface PlanAisleOverlay extends WorldBox {
  readonly crew: boolean;
}

interface PlanReachOverlay {
  readonly y: number;
  readonly within: Float64Array;
  readonly beyond: Float64Array;
}

export interface PlanOverlay {
  readonly room: WorldBox;
  readonly floors: ReadonlyArray<WorldBox>;
  readonly tables: ReadonlyArray<PlanTableOverlay>;
  readonly obstacles: ReadonlyArray<WorldBox>;
  readonly markers: ReadonlyArray<WorldBox>;
  readonly aisles: ReadonlyArray<PlanAisleOverlay>;
  readonly reach?: PlanReachOverlay;
  readonly active: boolean;
}

export interface CapturedPicture {
  readonly canvas: OffscreenCanvas;
  readonly pixelsPerCssPx: number;
}

export interface IShowcaseRenderer {
  setOverlaysShown(shown: boolean): void;
  capturePicture(scale: number): CapturedPicture;
}

export interface ISceneBackend {
  init(config: SceneBackendConfig): Promise<BackendInfo>;
  setPalette(palette: PartPalette): void;
  addParts(parts: ReadonlyArray<PartAsset>): void;
  setPartMeshes(updates: ReadonlyArray<PartMeshUpdate>): void;
  settleMissingMesh?(index: number): void;
  expectMesh?(index: number): void;
  setFarStuds(studPrimitives: ReadonlyArray<StudPrimitiveAsset>): void;
  setFarModelMesh(modelIndex: number, mesh: PartMesh): void;
  setColors(colors: PaletteColors, ldrawColors: ReadonlyMap<number, LdrawColor>): void;
  setChunk(key: number, chunk: ChunkInstances): void;
  deleteChunk(key: number): void;
  releaseRetiredRows?(): void;
  setNeededMeshListener(listener: NeededMeshListener | null): void;
  setGhost(
    model: ChunkInstances | null,
    planSprite?: number | null,
    glyphs?: GhostGlyphs | null,
    sides?: GhostSideMarks | null,
  ): void;
  placeGhost(x: number, yLdu: number, z: number, rot: number): void;
  placeFitGhost(fit: FitGhostPose | null): void;
  setGhostVerdict(verdict: GhostVerdict | null): void;
  setSelectionBoxes(boxes: ReadonlyArray<WorldBox>): void;
  setHoverBoxes(boxes: ReadonlyArray<WorldBox>): void;
  setMarkers(markers: ReadonlyArray<EdgeMarker>): void;
  setTrackEnds(
    markers: ReadonlyArray<TrackEndMarker>,
    joins?: ReadonlyArray<TrackJoinMarker>,
  ): void;
  setGround(ground: GroundSettings | null): void;
  setShadows(on: boolean): void;
  setPlanOverlays(overlays: ReadonlyArray<PlanOverlay>): void;
  setIssueBoxes(boxes: ReadonlyArray<WorldBox>): void;
  setGuides(segments: ReadonlyArray<GuideSegment>): void;
  setVersionGuides(segments: Float64Array, count: number): void;
  setNoteShapes(shapes: NoteShapes): void;
  setEnvelope(shape: EnvelopeShape | null): void;
  rayThrough(ndcX: number, ndcY: number, out: Float64Array): void;
  rayThroughNdc(ndc: Float64Array, out: Float64Array): void;
  projectToNdc(x: number, y: number, z: number, out: Float64Array, offset: number): void;
  setVehicle(vehicle: number, model: ChunkInstances): void;
  setVehiclePose(
    vehicle: number,
    x: number,
    y: number,
    z: number,
    yaw: number,
    pitch?: number,
    roll?: number,
  ): void;
  deleteVehicle(vehicle: number): void;
  setView(view: Float64Array): void;
  resize(width: number, height: number, pixelRatio?: number): void;
  renderFrame(out: FrameStats): void;
  needsFrame(): boolean;
  deferredRenderPending?(): boolean;
  needsFrameAfterMerging?(): boolean;
  holdIdleWork?(busy: () => boolean): void;
  prepareAtRest?(): void;
  waitForGpu(): Promise<void>;
  bufferMemory(): BufferMemory;
  rebaseLog(): ReadonlyArray<RebaseEvent>;
  forceTier(tier: ChunkTier | null): void;
  setFarModel(id: number, placement: FarModelPlacement | null): void;
}

export const INSTANCE_MATRIX_FLOATS = 12;
export const COLOR_CHANNELS = 3;
