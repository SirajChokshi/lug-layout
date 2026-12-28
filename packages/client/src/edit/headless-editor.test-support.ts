import { INHERIT_COLOR, type IAssetFetcher, type PartAsset, type PartMesh } from "@brr/catalog";
import type {
  BackendInfo,
  EdgeMarker,
  BufferMemory,
  ChunkInstances,
  EnvelopeShape,
  FarModelPlacement,
  GhostGlyphs,
  GhostSideMarks,
  GhostVerdict,
  GroundSettings,
  ISceneBackend,
  LdrawColor,
  PaletteColors,
  PartMeshUpdate,
  PartPalette,
  RebaseEvent,
  TrackEndMarker,
  TrackJoinMarker,
  WorldBox,
} from "@brr/render";
import { RAY_NDC_X, RAY_NDC_Y } from "@brr/render";
import { readFile } from "node:fs/promises";
import type { ViewCamera } from "../camera/view-camera.ts";
import { ldrawColorOf } from "../scene/viewer-scene.ts";
import { NO_LOOK } from "./aimed-backend.test-support.ts";
import { copiedChunk } from "./copied-chunk.test-support.ts";

export { NO_LOOK };

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
export const RAY_HEIGHT_LDU = 10_000;
export const NDC_SPAN_LDU = 4_000;

export class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

export interface AimedBackend {
  aim(x: number, z: number, slope?: number): void;
}

export class HeadlessBackend implements ISceneBackend {
  async init(): Promise<BackendInfo> {
    return {
      requestedApi: "webgl2",
      activeApi: "webgl2",
      adapter: "none",
      backgroundSrgb: 0,
      shadows: false,
      look: NO_LOOK,
    };
  }
  readonly partIds: string[] = [];
  readonly chunks = new Map<number, ChunkInstances>();
  readonly farModels = new Map<number, FarModelPlacement>();
  private readonly detailedMeshes: PartMesh[] = [];
  private readonly detailedFaces: ReadonlyArray<LdrawColor | null>[] = [];
  private colors: PaletteColors | null = null;
  private ldrawColors: ReadonlyMap<number, LdrawColor> = new Map();
  setPalette(palette: PartPalette): void {
    this.partIds.splice(0, this.partIds.length, ...palette.detailed.parts.map((part) => part.id));
    this.detailedMeshes.splice(
      0,
      this.detailedMeshes.length,
      ...palette.detailed.parts.map((part) => part.mesh),
    );
    this.setColors(palette.colors, palette.ldrawColors);
    this.detailedFaces.splice(
      0,
      this.detailedFaces.length,
      ...palette.detailed.parts.map((part) => this.facesOf(part)),
    );
  }
  private facesOf({ mesh }: PartAsset): ReadonlyArray<LdrawColor | null> {
    return mesh.groups.map(({ ldrawColor }) =>
      ldrawColor === INHERIT_COLOR ? null : ldrawColorOf(this.ldrawColors, ldrawColor),
    );
  }
  drawnFaces(partIndex: number): ReadonlyArray<LdrawColor | null> {
    return this.detailedFaces[partIndex] ?? [];
  }
  private drawnColors(): PaletteColors {
    if (this.colors === null) throw new Error("the backend has no colours yet");
    return this.colors;
  }
  drawnColor(index: number): {
    readonly srgb: number;
    readonly alpha: number;
    readonly edgeSrgb: number;
  } {
    const colors = this.drawnColors();
    const rgb = (channels: Uint8Array) =>
      ((channels[index * 3] ?? 0) << 16) |
      ((channels[index * 3 + 1] ?? 0) << 8) |
      (channels[index * 3 + 2] ?? 0);
    return {
      srgb: rgb(colors.srgb),
      alpha: colors.alpha[index] ?? 0,
      edgeSrgb: rgb(colors.edgeSrgb),
    };
  }
  drawnLook(index: number): { readonly finish: number; readonly luminance: number } {
    const colors = this.drawnColors();
    return { finish: colors.finish[index] ?? 0, luminance: colors.luminance[index] ?? 0 };
  }
  drawnGrain(index: number): { readonly srgb: number; readonly fraction: number } {
    const colors = this.drawnColors();
    const channel = (offset: number) => colors.grainSrgb[index * 3 + offset] ?? 0;
    return {
      srgb: (channel(0) << 16) | (channel(1) << 8) | channel(2),
      fraction: colors.grainFraction[index] ?? 0,
    };
  }
  addParts(parts: ReadonlyArray<PartAsset>): void {
    this.partIds.push(...parts.map((part) => part.id));
    this.detailedMeshes.push(...parts.map((part) => part.mesh));
    this.detailedFaces.push(...parts.map((part) => this.facesOf(part)));
  }
  setPartMeshes(updates: ReadonlyArray<PartMeshUpdate>): void {
    for (const { index, level, part } of updates) {
      if (level === "detailed") this.detailedMeshes[index] = part.mesh;
    }
  }
  trianglesOf(partId: string): number {
    const mesh = this.detailedMeshes[this.partIds.indexOf(partId)];
    return mesh?.groups.reduce((sum, group) => sum + group.indices.length / 3, 0) ?? 0;
  }
  setFarStuds(): void {}
  setFarModelMesh(): void {}
  setColors(colors: PaletteColors, ldrawColors: ReadonlyMap<number, LdrawColor>): void {
    this.colors = colors;
    this.ldrawColors = ldrawColors;
  }
  setChunk(key: number, chunk: ChunkInstances): void {
    this.chunks.set(key, copiedChunk(chunk));
  }
  deleteChunk(key: number): void {
    this.chunks.delete(key);
  }
  setNeededMeshListener(): void {}
  private ghostModel: ChunkInstances | null = null;
  ghostInstances = 0;
  ghostPlanSprite: number | null = null;
  ghostSides: GhostSideMarks | null = null;
  ghostColors: ReadonlyArray<number> = [];
  ghostParts: ReadonlyArray<string> = [];
  ghostMarks: ReadonlyArray<number> = [];
  ghostReplacedOutline: ReadonlyArray<number> = [];
  ghostStudMarks: ReadonlyArray<number> = [];
  ghostStudColors: ReadonlyArray<number> = [];
  ghost: { readonly x: number; readonly z: number; readonly rot: number } | null = null;
  readonly ghostPose: number[] = [];
  setGhost(
    model: ChunkInstances | null,
    planSprite?: number | null,
    glyphs?: GhostGlyphs | null,
    sides?: GhostSideMarks | null,
  ): void {
    if (model !== null && model === this.ghostModel) {
      if (!glyphs && sides) this.ghostSides = sides;
      return;
    }
    this.ghostModel = model;
    this.ghostInstances = model?.count ?? 0;
    this.ghostStudMarks = glyphs?.studs ? Array.from(glyphs.studs) : [];
    this.ghostStudColors = model
      ? Array.from(model.studs.colorIndex.subarray(0, model.studs.count))
      : [];
    this.ghostPlanSprite = planSprite ?? null;
    this.ghostSides = sides ?? null;
    this.ghostColors = model ? Array.from(model.colorIndex.subarray(0, model.count)) : [];
    this.ghostParts = model
      ? Array.from(model.partIndex.subarray(0, model.count), (part) => this.partIds[part] ?? "")
      : [];
    this.ghostMarks = glyphs?.parts
      ? Array.from(model ? glyphs.parts.subarray(0, model.count) : glyphs.parts)
      : [];
    this.ghostReplacedOutline = glyphs?.replaced ? Array.from(glyphs.replaced.segments) : [];
    this.ghost = null;
  }
  placeGhost(x: number, yLdu: number, z: number, rot: number): void {
    this.ghost = { x, z, rot };
    this.ghostPose.splice(0, this.ghostPose.length, x, yLdu, z, rot);
  }
  fitGhost: { x: number; yLdu: number; z: number; rot: number } | null = null;
  placeFitGhost(fit: { x: number; yLdu: number; z: number; rot: number } | null): void {
    this.fitGhost = fit ? { ...fit } : null;
  }
  selectionBoxes = 0;
  setSelectionBoxes(boxes: ReadonlyArray<unknown>): void {
    this.selectionBoxes = boxes.length;
  }
  hoverBoxes = 0;
  hoverOutline: ReadonlyArray<WorldBox> = [];
  setHoverBoxes(boxes: ReadonlyArray<WorldBox>): void {
    this.hoverBoxes = boxes.length;
    this.hoverOutline = boxes.map((box) => ({ ...box }));
  }
  verdict: GhostVerdict | null = null;
  setGhostVerdict(verdict: GhostVerdict | null): void {
    this.verdict = verdict;
  }
  planOverlays = 0;
  setPlanOverlays(overlays: ReadonlyArray<unknown>): void {
    this.planOverlays = overlays.length;
  }
  markers: ReadonlyArray<EdgeMarker> = [];
  setMarkers(markers: ReadonlyArray<EdgeMarker>): void {
    this.markers = markers;
  }
  trackEnds: ReadonlyArray<TrackEndMarker> = [];
  private heldTrackEnds: ReadonlyArray<TrackEndMarker> | null = null;
  trackJoins: ReadonlyArray<TrackJoinMarker> = [];
  setTrackEnds(
    markers: ReadonlyArray<TrackEndMarker>,
    joins: ReadonlyArray<TrackJoinMarker> = [],
  ): void {
    this.trackJoins = joins.map((join) => ({ ...join }));
    if (markers === this.heldTrackEnds) return;
    this.heldTrackEnds = markers;
    this.trackEnds = markers.map((marker) => ({ ...marker }));
  }
  setShadows(): void {}
  ground: GroundSettings | null = null;
  setGround(ground: GroundSettings | null): void {
    this.ground = ground;
  }
  readonly vehicles = new Map<number, ReadonlyArray<number>>();
  readonly vehicleModels = new Map<number, ChunkInstances>();
  setVehicle(vehicle: number, model: ChunkInstances): void {
    this.vehicles.set(vehicle, []);
    this.vehicleModels.set(vehicle, model);
  }
  setVehiclePose(vehicle: number, x: number, y: number, z: number, yaw: number): void {
    this.vehicles.set(vehicle, [x, y, z, yaw]);
  }
  deleteVehicle(vehicle: number): void {
    this.vehicles.delete(vehicle);
    this.vehicleModels.delete(vehicle);
  }
  issueBoxes = 0;
  setIssueBoxes(boxes: ReadonlyArray<unknown>): void {
    this.issueBoxes = boxes.length;
  }
  guides = 0;
  setGuides(guides: ReadonlyArray<unknown>): void {
    this.guides = guides.length;
  }
  setVersionGuides(): void {}
  setNoteShapes(): void {}
  envelope: EnvelopeShape | null = null;
  setEnvelope(shape: EnvelopeShape | null): void {
    this.envelope = shape;
  }
  projectToNdc(x: number, _y: number, z: number, out: Float64Array, offset: number): void {
    out[offset] = (x - this.aimX) / this.viewHalfWidthLdu;
    out[offset + 1] = (this.aimZ + this.aimSlope * RAY_HEIGHT_LDU - z) / NDC_SPAN_LDU;
  }
  private aimX = 0;
  private aimZ = 0;
  private aimSlope = 0;
  viewHalfWidthLdu = NDC_SPAN_LDU;
  aim(x: number, z: number, slope = 0): void {
    this.aimX = x;
    this.aimZ = z;
    this.aimSlope = slope;
  }
  camera: ViewCamera | null = null;
  rayThrough(ndcX: number, ndcY: number, out: Float64Array): void {
    if (this.camera) {
      this.camera.rayThrough(ndcX, ndcY, out);
      return;
    }
    const back = this.aimSlope * RAY_HEIGHT_LDU;
    out[0] = this.aimX + ndcX * this.viewHalfWidthLdu;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = this.aimZ - ndcY * NDC_SPAN_LDU + back;
    out[3] = 0;
    out[4] = -1;
    out[5] = -this.aimSlope;
  }
  rayThroughNdc(ndc: Float64Array, out: Float64Array): void {
    this.rayThrough(ndc[RAY_NDC_X] ?? 0, ndc[RAY_NDC_Y] ?? 0, out);
  }
  setView(): void {}
  resize(): void {}
  onRender: (() => void) | null = null;
  renderFrame(): void {
    this.onRender?.();
  }
  needsFrame(): boolean {
    return true;
  }
  async waitForGpu(): Promise<void> {}
  rebaseLog(): ReadonlyArray<RebaseEvent> {
    return [];
  }
  bufferMemory(): BufferMemory {
    return { vertexIndexBytes: 0, otherBytes: 0 };
  }
  forceTier(): void {}
  setFarModel(id: number, placement: FarModelPlacement | null): void {
    if (placement) this.farModels.set(id, placement);
    else this.farModels.delete(id);
  }
}
