import type { PartAsset } from "@brr/catalog";
import {
  RAY_NDC_X,
  RAY_NDC_Y,
  type BackendInfo,
  type BufferMemory,
  type ChunkInstances,
  type ChunkTier,
  type FrameStats,
  type GroundSettings,
  type ISceneBackend,
  type LookSettings,
  type PartPalette,
  type RebaseEvent,
} from "@brr/render";

const NDC_SPAN_LDU = 4000;
const RAY_HEIGHT_LDU = 10_000;

export const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};

export class AimedBackend implements ISceneBackend {
  protected aimX = 0;
  protected aimZ = 0;
  private readonly ndc = new Float64Array(2);
  async init(): Promise<BackendInfo> {
    return {
      requestedApi: "webgl2",
      activeApi: "webgl2",
      adapter: "none",
      backgroundSrgb: 0,
      look: NO_LOOK,
      shadows: false,
    };
  }
  setPalette(_palette: PartPalette): void {}
  addParts(_parts: ReadonlyArray<PartAsset>): void {}
  setPartMeshes(): void {}
  setFarStuds(): void {}
  setFarModelMesh(): void {}
  setColors(): void {}
  setChunk(_key: number, _chunk: ChunkInstances): void {}
  deleteChunk(_key: number): void {}
  setNeededMeshListener(): void {}
  setGhost(): void {}
  placeGhost(): void {}
  setGhostVerdict(): void {}
  setSelectionBoxes(): void {}
  setHoverBoxes(): void {}
  setPlanOverlays(): void {}
  setMarkers(): void {}
  setTrackEnds(): void {}
  setShadows(): void {}
  setGround(_ground: GroundSettings | null): void {}
  setVehicle(_vehicle: number, _model: ChunkInstances): void {}
  setVehiclePose(
    _vehicle: number,
    _x: number,
    _y: number,
    _z: number,
    _yaw: number,
    _pitch?: number,
    _roll?: number,
  ): void {}
  deleteVehicle(_vehicle: number): void {}
  setIssueBoxes(): void {}
  setGuides(): void {}
  setNoteShapes(): void {}
  setEnvelope(): void {}
  projectToNdc(): void {}
  aim(x: number, z: number): void {
    this.aimX = x;
    this.aimZ = z;
  }
  rayThrough(ndcX: number, ndcY: number, out: Float64Array): void {
    this.ndc[RAY_NDC_X] = ndcX;
    this.ndc[RAY_NDC_Y] = ndcY;
    this.rayThroughNdc(this.ndc, out);
  }
  rayThroughNdc(ndc: Float64Array, out: Float64Array): void {
    out[0] = this.aimX + (ndc[RAY_NDC_X] ?? 0) * NDC_SPAN_LDU;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = this.aimZ - (ndc[RAY_NDC_Y] ?? 0) * NDC_SPAN_LDU;
    out[3] = 0;
    out[4] = -1;
    out[5] = 0;
  }
  setView(_view: Float64Array): void {}
  resize(_width: number, _height: number): void {}
  renderFrame(_out: FrameStats): void {}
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
  forceTier(_tier: ChunkTier | null): void {}
  setFarModel(): void {}
}

export class StraightDownBackend extends AimedBackend {
  override rayThrough(_ndcX: number, _ndcY: number, out: Float64Array): void {
    out[0] = this.aimX;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = this.aimZ;
    out[3] = 0;
    out[4] = -1;
    out[5] = 0;
  }
  override rayThroughNdc(_ndc: Float64Array, out: Float64Array): void {
    this.rayThrough(0, 0, out);
  }
}
