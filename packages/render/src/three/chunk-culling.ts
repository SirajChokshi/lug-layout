import {
  Box3,
  Frustum,
  Group,
  Light,
  Matrix4,
  Mesh,
  StandardDrawingPipeline,
  Vector3,
  type BufferGeometry,
  type Camera,
  type GeometryGroup,
  type Material,
  type Object3D,
} from "three/webgpu";
import {
  EVERYTHING,
  LIVE,
  LIVE_AND_CLEAR,
  STILL,
  STILL_OPAQUE,
  type DrawnParts,
} from "./drawn-parts.ts";
import { PLAN_VEHICLE_GLASS_RENDER_ORDER, PLAN_VEHICLE_RENDER_ORDER } from "./render-orders.ts";
import type { RowsInView } from "./rows-in-view.ts";

const OUTSIDE = 0;
const CROSSING = 1;
const INSIDE = 2;

export class ChunkGroup extends Group {
  readonly rowBox = new Box3();
  drawnWhereverItIs = false;

  override updateMatrixWorld(force?: boolean): void {
    if (this.matrixAutoUpdate) this.updateMatrix();
    if (!this.matrixWorldNeedsUpdate && force !== true) return;
    const parent = this.parent;
    if (parent) this.matrixWorld.multiplyMatrices(parent.matrixWorld, this.matrix);
    else this.matrixWorld.copy(this.matrix);
    this.matrixWorldNeedsUpdate = false;
  }

  drawUndrawnWhereverItIs(): void {
    this.drawnWhereverItIs = false;
    for (let c = 0; c < this.children.length; c++) {
      const child = this.children[c];
      if (child?.visible && !child.frustumCulled) this.drawnWhereverItIs = true;
    }
  }

  holdSphere(spheres: Float64Array, at: number): void {
    const x = spheres[at] ?? 0;
    const y = spheres[at + 1] ?? 0;
    const z = spheres[at + 2] ?? 0;
    const radius = spheres[at + 3] ?? 0;
    const { min, max } = this.rowBox;
    min.x = Math.min(min.x, x - radius);
    min.y = Math.min(min.y, y - radius);
    min.z = Math.min(min.z, z - radius);
    max.x = Math.max(max.x, x + radius);
    max.y = Math.max(max.y, y + radius);
    max.z = Math.max(max.z, z + radius);
  }
}

function translatedOnly({ elements: e }: Matrix4): boolean {
  return (
    e[0] === 1 &&
    e[1] === 0 &&
    e[2] === 0 &&
    e[4] === 0 &&
    e[5] === 1 &&
    e[6] === 0 &&
    e[8] === 0 &&
    e[9] === 0 &&
    e[10] === 1
  );
}

function placeInFrustum(frustum: Frustum, box: Box3): number {
  let inside = true;
  const { min, max } = box;
  const planes = frustum.planes;
  for (let i = 0; i < planes.length; i++) {
    const plane = planes[i];
    if (!plane) continue;
    const { x, y, z } = plane.normal;
    const farthest =
      x * (x > 0 ? max.x : min.x) +
      y * (y > 0 ? max.y : min.y) +
      z * (z > 0 ? max.z : min.z) +
      plane.constant;
    if (farthest < 0) return OUTSIDE;
    const nearest =
      x * (x > 0 ? min.x : max.x) +
      y * (y > 0 ? min.y : max.y) +
      z * (z > 0 ? min.z : max.z) +
      plane.constant;
    if (nearest <= 0) inside = false;
  }
  return inside ? INSIDE : CROSSING;
}

interface SortedItems {
  readonly opaque: unknown[];
  readonly transparent: unknown[];
}

function holdsSortedItems(list: unknown): list is SortedItems {
  return typeof list === "object" && list !== null && "opaque" in list && "transparent" in list;
}

type ClippingContext = Parameters<StandardDrawingPipeline["project"]>[4];

const placedBox = new Box3();
const offset = new Vector3();

export class ChunkCullingPipeline extends StandardDrawingPipeline {
  private insideChunks = 0;
  private insideLive = false;
  private insideViewEdge = false;
  private rows: RowsInView | null = null;
  private drawn = EVERYTHING;
  private parts: DrawnParts | undefined;
  private readonly partsByCamera: ReadonlyArray<DrawnParts>;
  private readonly frustum = new Frustum();
  private readonly viewProjection = new Matrix4();

  constructor(...partsByCamera: ReadonlyArray<DrawnParts>) {
    super();
    this.partsByCamera = partsByCamera;
  }

  drawOnlyInView(rows: RowsInView): void {
    this.rows = rows;
  }

  override begin(camera: Camera, renderContext: unknown): void {
    super.begin(camera, renderContext);
    this.chooseParts(camera);
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(
      this.viewProjection,
      camera.coordinateSystem,
      camera.reversedDepth,
    );
    if (this.rows?.camera === camera) this.rows.begin(this.frustum);
  }

  private chooseParts(camera: Camera): void {
    this.drawn = EVERYTHING;
    for (let i = 0; i < this.partsByCamera.length; i++) {
      const parts = this.partsByCamera[i];
      const drawn = parts?.drawnFor(camera) ?? EVERYTHING;
      if (drawn === EVERYTHING) continue;
      this.parts = parts;
      this.drawn = drawn;
    }
  }

  override isCulled(object: Object3D, camera: Camera): boolean {
    return this.insideChunks === 0 && super.isCulled(object, camera);
  }

  override project(
    object: Object3D,
    camera: Camera,
    groupOrder: number,
    renderList: unknown,
    clippingContext: ClippingContext,
  ): void {
    if (this.leavesOut(object)) return;
    const live = this.drawn !== EVERYTHING && this.parts?.isLive(object) === true;
    if (live) this.insideLive = true;
    const where = object instanceof ChunkGroup ? this.placeOf(object, camera) : CROSSING;
    if (where === OUTSIDE) return;
    const onViewEdge =
      where === CROSSING && object instanceof ChunkGroup && this.rows?.camera === camera;
    if (where === INSIDE) this.insideChunks++;
    if (onViewEdge) this.insideViewEdge = true;
    super.project(object, camera, groupOrder, renderList, clippingContext);
    if (onViewEdge) this.insideViewEdge = false;
    if (where === INSIDE) this.insideChunks--;
    if (live) this.insideLive = false;
  }

  override pushRenderItem(
    renderList: unknown,
    object: Object3D,
    geometry: BufferGeometry,
    material: Material,
    groupOrder: number,
    z: number,
    group: GeometryGroup | null,
    clippingContext: ClippingContext,
  ): void {
    if (!this.insideLive && this.leavesOutMaterial(material)) return;
    const shown = this.insideViewEdge && this.rows ? this.rows.shown(object) : object;
    if (!shown) return;
    super.pushRenderItem(
      renderList,
      shown,
      shown !== object && shown instanceof Mesh ? shown.geometry : geometry,
      material,
      groupOrder,
      z,
      group,
      clippingContext,
    );
    const { renderOrder } = object;
    if (
      (renderOrder === PLAN_VEHICLE_RENDER_ORDER ||
        renderOrder === PLAN_VEHICLE_GLASS_RENDER_ORDER) &&
      !material.transparent
    ) {
      if (!holdsSortedItems(renderList)) {
        throw new Error("this three.js render list keeps no opaque items");
      }
      const item = renderList.opaque.pop();
      if (item !== undefined) renderList.transparent.push(item);
    }
  }

  private leavesOutMaterial(material: Material): boolean {
    if (this.drawn === STILL_OPAQUE) return material.transparent;
    return this.drawn === LIVE_AND_CLEAR && !material.transparent;
  }

  private leavesOut(object: Object3D): boolean {
    const { parts } = this;
    if (this.drawn === EVERYTHING || !parts) return false;
    if (this.drawn === STILL || this.drawn === STILL_OPAQUE) return parts.isLive(object);
    if (this.drawn !== LIVE || this.insideLive) return false;
    return !(object instanceof Light) && !parts.leadsToLive(object);
  }

  private placeOf(group: ChunkGroup, camera: Camera): number {
    const box = group.rowBox;
    if (box.isEmpty() || "isArrayCamera" in camera || !translatedOnly(group.matrixWorld)) {
      return CROSSING;
    }
    offset.setFromMatrixPosition(group.matrixWorld);
    placedBox.min.addVectors(box.min, offset);
    placedBox.max.addVectors(box.max, offset);
    const where = placeInFrustum(this.frustum, placedBox);
    return where === OUTSIDE && group.drawnWhereverItIs ? CROSSING : where;
  }
}
