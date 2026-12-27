import {
  Box3,
  Matrix4,
  Mesh,
  OrthographicCamera,
  Vector3,
  type BufferAttribute,
  type BufferGeometry,
  type Camera,
  type Material,
  type Scene,
  Sphere,
} from "three/webgpu";
import { edgeIdOf, edgeIdOfInstance } from "./edge-ids.ts";
import { BOX_FLOATS, GlassOrder } from "./glass-order.ts";
import {
  dropUploadedVertices,
  MergedVertices,
  type RowShape,
  type RowShapes,
} from "./merged-rows.ts";
import type { ColorIndexedMesh } from "./plastic-materials.ts";

const LEVEL_VIEW = 1e-6;
const VECTOR_FLOATS = 3;
const WITHIN_CHUNK = 1 / 64;

const toGlass = new Matrix4();
const eye = new Vector3();
const vertex = new Vector3();
const body = new Box3();

function placeEye(camera: Camera, mesh: Mesh): void {
  toGlass.copy(mesh.matrixWorld).invert();
  if (camera instanceof OrthographicCamera) {
    eye.setFromMatrixColumn(camera.matrixWorld, 2).transformDirection(toGlass);
    eye.set(infinitelyFar(eye.x), infinitelyFar(eye.y), infinitelyFar(eye.z));
  } else {
    eye.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(toGlass);
  }
}

function infinitelyFar(along: number): number {
  return Math.abs(along) < LEVEL_VIEW ? Number.NaN : along * Number.POSITIVE_INFINITY;
}

class GlassMesh extends Mesh {
  constructor(
    geometry: BufferGeometry,
    material: Material,
    readonly boundingSphere: Sphere,
    private readonly order: GlassOrder,
    private readonly index: BufferAttribute,
    private readonly firstCorners: Uint32Array,
  ) {
    super(geometry, material);
    this.corners = index.array.slice();
  }

  private readonly corners: ArrayLike<number>;

  sortFor(camera: Camera): void {
    placeEye(camera, this);
    if (this.order.seeFrom(eye.x, eye.y, eye.z)) this.writeCorners();
  }

  private writeCorners(): void {
    const { corners, firstCorners, index } = this;
    const { drawn } = this.order;
    const to = index.array;
    let at = 0;
    for (let slot = 0; slot < drawn.length; slot++) {
      const item = drawn[slot] ?? 0;
      const end = firstCorners[item + 1] ?? 0;
      for (let c = firstCorners[item] ?? 0; c < end; c++) to[at++] = corners[c] ?? 0;
    }
    index.needsUpdate = true;
  }
}

class JoinedRow {
  readonly geometry: BufferGeometry;
  readonly count: number;
  readonly edgeId: number;

  constructor(readonly row: ColorIndexedMesh) {
    this.geometry = row.geometry;
    this.count = row.count;
    this.edgeId = edgeIdOf(row);
  }

  isDrawnAsJoined(): boolean {
    const { row } = this;
    return (
      row.visible &&
      row.geometry === this.geometry &&
      row.count === this.count &&
      edgeIdOf(row) === this.edgeId
    );
  }

  addTo(merged: MergedVertices, shape: RowShape, boxes: Float32Array, first: number): void {
    const placed = this.row.transparentOrder?.placed();
    if (!placed) throw new Error("only see-through rows are joined as glass");
    const { matrices, colorIndices, from } = placed;
    for (let instance = 0; instance < this.count; instance++) {
      const vertices = merged.vertices;
      merged.add(
        shape,
        matrices,
        from + instance,
        colorIndices[from + instance] ?? 0,
        edgeIdOfInstance(this.edgeId, instance),
      );
      body.makeEmpty();
      for (let v = vertices; v < vertices + shape.bodyVertices; v++) {
        body.expandByPoint(vertex.fromArray(merged.positions, v * VECTOR_FLOATS));
      }
      body.min.toArray(boxes, (first + instance) * BOX_FLOATS);
      body.max.toArray(boxes, (first + instance) * BOX_FLOATS + VECTOR_FLOATS);
    }
  }
}

function sortedWithinChunk({ center, radius }: Sphere): Sphere {
  return new Sphere(center.clone().multiplyScalar(WITHIN_CHUNK), radius);
}

export class JoinedGlass {
  readonly mesh: GlassMesh;
  readonly bytes: number;
  private readonly rows: ReadonlyArray<JoinedRow>;

  constructor(
    rows: ReadonlyArray<ColorIndexedMesh>,
    shapes: RowShapes,
    private readonly materialAt: (tier: number) => Material,
    tier: number,
  ) {
    this.rows = rows.map((row) => new JoinedRow(row));
    let items = 0;
    let vertices = 0;
    let corners = 0;
    for (const { geometry, count } of this.rows) {
      const shape = shapes.of(geometry);
      items += count;
      vertices += count * shape.vertices.length;
      corners += count * shape.corners.length;
    }
    const merged = new MergedVertices(vertices, corners);
    const boxes = new Float32Array(items * BOX_FLOATS);
    const firstCorners = new Uint32Array(items + 1);
    let item = 0;
    for (const row of this.rows) {
      const shape = shapes.of(row.geometry);
      row.addTo(merged, shape, boxes, item);
      for (let instance = 0; instance < row.count; instance++, item++) {
        firstCorners[item + 1] = (firstCorners[item] ?? 0) + shape.corners.length;
      }
    }
    const geometry = merged.geometry();
    const { index } = geometry;
    if (!index) throw new Error("joined glass is drawn by its index");
    const sphere = merged.box.getBoundingSphere(new Sphere());
    geometry.boundingSphere = sortedWithinChunk(sphere);
    this.bytes = merged.bytes;
    const order = new GlassOrder(boxes, items);
    this.mesh = new GlassMesh(geometry, materialAt(tier), sphere, order, index, firstCorners);
    this.mesh.renderOrder = rows[0]?.renderOrder ?? 0;
    this.mesh.onBeforeRender = (_renderer, _scene, camera) => this.mesh.sortFor(camera);
    this.mesh.onAfterRender = (_renderer, scene: Scene) => {
      if (scene.overrideMaterial !== null) return;
      dropUploadedVertices(geometry);
      this.mesh.onAfterRender = Mesh.prototype.onAfterRender;
    };
  }

  joins(rows: ReadonlyArray<ColorIndexedMesh>): boolean {
    return this.rows.length === rows.length && this.rows.every(({ row }, i) => row === rows[i]);
  }

  standsInFor(mesh: ColorIndexedMesh): boolean {
    return this.mesh.visible && this.rows.some(({ row }) => row === mesh);
  }

  showAt(tier: number): void {
    const { mesh, rows } = this;
    mesh.visible = rows.every((row) => row.isDrawnAsJoined());
    if (!mesh.visible) return;
    mesh.material = this.materialAt(tier);
    for (const { row } of rows) row.visible = false;
  }

  giveBack(): void {
    if (this.mesh.visible) for (const { row } of this.rows) row.visible = true;
    this.mesh.geometry.dispose();
    this.mesh.dispose();
  }
}
