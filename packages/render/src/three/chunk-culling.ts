import {
  Box3,
  Frustum,
  InstancedBufferGeometry,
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
import { ChunkGroup } from "./chunk-group.ts";
import { ColorIndexedMesh } from "./plastic-materials.ts";

const OUTSIDE = 0;
const CROSSING = 1;
const INSIDE = 2;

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

type ClippingContext = Parameters<StandardDrawingPipeline["project"]>[4];

interface PushedBundle {
  readonly bundleGroup: Object3D;
}

function pushedBundles(renderList: unknown): PushedBundle[] {
  if (typeof renderList === "object" && renderList !== null && "bundles" in renderList) {
    if (Array.isArray(renderList.bundles)) return renderList.bundles;
  }
  throw new Error("this three.js render list keeps no bundles to order");
}

function eyeDistanceSqOf({ bundleGroup }: PushedBundle): number {
  return bundleGroup instanceof ChunkGroup ? bundleGroup.eyeDistanceSq : 0;
}

function nearestFirst(a: PushedBundle, b: PushedBundle): number {
  return eyeDistanceSqOf(a) - eyeDistanceSqOf(b);
}

function drawsPerView(row: Object3D): boolean {
  if (row instanceof ColorIndexedMesh && row.transparentOrder !== null) return true;
  return row instanceof Mesh && !Array.isArray(row.material) && row.material.transparent === true;
}

function instancesOf(row: Mesh): number {
  const { geometry } = row;
  if (geometry instanceof InstancedBufferGeometry) return geometry.instanceCount;
  return row.count ?? 1;
}

function indicesOf(geometry: BufferGeometry): number {
  return geometry.index?.count ?? geometry.getAttribute("position").count;
}

export interface ChunkBundling {
  readonly shadowCamera: Camera;
}

const placedBox = new Box3();
const offset = new Vector3();
const boxCentre = new Vector3();
const eye = new Vector3();

export class ChunkCullingPipeline extends StandardDrawingPipeline {
  private insideChunks = 0;
  private insideBundle = false;
  private recordingRows = false;
  private readonly frustum = new Frustum();
  private readonly viewProjection = new Matrix4();
  private readonly contexts = new WeakMap<Camera, unknown>();

  constructor(private readonly bundling: ChunkBundling | null = null) {
    super();
  }

  contextOf(camera: Camera): unknown {
    return this.contexts.get(camera);
  }

  override begin(camera: Camera, renderContext: unknown): void {
    super.begin(camera, renderContext);
    this.contexts.set(camera, renderContext);
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(
      this.viewProjection,
      camera.coordinateSystem,
      camera.reversedDepth,
    );
  }

  override finishRenderList(renderList: unknown): void {
    super.finishRenderList(renderList);
    if (this.bundling) pushedBundles(renderList).sort(nearestFirst);
  }

  override isCulled(object: Object3D, camera: Camera): boolean {
    if (this.insideBundle) {
      this.recordingRows = true;
      return drawsPerView(object);
    }
    return this.insideChunks === 0 && super.isCulled(object, camera);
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
    const depth = this.insideBundle ? 0 : z;
    super.pushRenderItem(
      renderList,
      object,
      geometry,
      material,
      groupOrder,
      depth,
      group,
      clippingContext,
    );
  }

  override project(
    object: Object3D,
    camera: Camera,
    groupOrder: number,
    renderList: unknown,
    clippingContext: ClippingContext,
  ): void {
    if (!(object instanceof ChunkGroup)) {
      super.project(object, camera, groupOrder, renderList, clippingContext);
      return;
    }
    if (!object.visible) return;
    const where = this.placeOf(object, camera);
    if (where === OUTSIDE) return;
    if (where === INSIDE) this.insideChunks++;
    const bundled = this.bundling !== null && object.keepsStill;
    if (bundled) this.projectBundle(object, camera, groupOrder, renderList, clippingContext);
    const rows = object.children;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row || (bundled && !drawsPerView(row))) continue;
      super.project(row, camera, object.renderOrder, renderList, clippingContext);
    }
    if (where === INSIDE) this.insideChunks--;
  }

  private projectBundle(
    group: ChunkGroup,
    camera: Camera,
    groupOrder: number,
    renderList: unknown,
    clippingContext: ClippingContext,
  ): void {
    this.measureEyeDistance(group, camera);
    this.recordingRows = false;
    this.insideBundle = true;
    super.project(group, camera, groupOrder, renderList, clippingContext);
    this.insideBundle = false;
    if (this.recordingRows) group.uniformsChanged();
    else if (this.renderer?.opaque) this.countReplayed(group, camera);
  }

  private countReplayed(group: ChunkGroup, camera: Camera): void {
    const info = this.renderer?.info;
    const shadowsOnly = camera === this.bundling?.shadowCamera;
    const rows = group.children;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!(row instanceof Mesh) || !row.visible || drawsPerView(row)) continue;
      if (shadowsOnly && !row.castShadow) continue;
      const instances = instancesOf(row);
      if (instances > 0) info?.update(row, indicesOf(row.geometry), instances);
    }
  }

  private measureEyeDistance(group: ChunkGroup, camera: Camera): void {
    offset.setFromMatrixPosition(group.matrixWorld);
    if (group.rowBox.isEmpty()) boxCentre.copy(offset);
    else group.rowBox.getCenter(boxCentre).add(offset);
    group.eyeDistanceSq = boxCentre.distanceToSquared(
      eye.setFromMatrixPosition(camera.matrixWorld),
    );
  }

  private placeOf(group: ChunkGroup, camera: Camera): number {
    const box = group.rowBox;
    if (box.isEmpty() || "isArrayCamera" in camera || !translatedOnly(group.matrixWorld)) {
      return CROSSING;
    }
    offset.setFromMatrixPosition(group.matrixWorld);
    placedBox.min.addVectors(box.min, offset);
    placedBox.max.addVectors(box.max, offset);
    return placeInFrustum(this.frustum, placedBox);
  }
}
