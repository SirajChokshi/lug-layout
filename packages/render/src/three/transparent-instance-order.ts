import {
  InstancedBufferAttribute,
  Matrix4,
  Sphere,
  type BufferGeometry,
  type Camera,
  type InstancedMesh,
} from "three/webgpu";
import { COLOR_CHANNELS } from "../scene-backend.ts";
import { MATRIX4_FLOATS } from "./instance-page.ts";
import { ProjectedTransparentOrder } from "./projected-transparent-order.ts";

const VIEW_KEY_FLOATS = 3 * MATRIX4_FLOATS;
const PROJECTION_KEY_OFFSET = MATRIX4_FLOATS;
const PARENT_KEY_OFFSET = 2 * MATRIX4_FLOATS;
const NO_ITEM = -1;
const NO_FLOATS = new Float32Array(0);
const NO_INDICES = new Uint32Array(0);

export interface PlacedInstances {
  readonly matrices: Float32Array;
  readonly colorIndices: Uint32Array;
  readonly from: number;
}

export class TransparentInstanceOrder {
  readonly matrices: InstancedBufferAttribute;
  readonly colors: InstancedBufferAttribute | undefined;
  readonly colorIndices: InstancedBufferAttribute;
  private readonly projection = new ProjectedTransparentOrder();
  private readonly instanceMatrix = new Matrix4();
  private readonly worldMatrix = new Matrix4();
  private readonly partSpheres: readonly [Sphere] = [new Sphere()];
  private readonly drawn: Uint8Array;
  private readonly worlds: Float64Array;
  private readonly slotItems: Int32Array;
  private readonly viewKey = new Float64Array(VIEW_KEY_FLOATS);
  private sourceMatrices: Float32Array = NO_FLOATS;
  private sourceColors: Float32Array | undefined;
  private sourceColorIndices: Uint32Array = NO_INDICES;
  private sourceFrom = 0;
  private orderedGeometry: BufferGeometry | null = null;
  private orderedCount = -1;
  private changed = false;

  constructor(
    readonly capacity: number,
    colored: boolean,
  ) {
    this.matrices = new InstancedBufferAttribute(
      new Float32Array(capacity * MATRIX4_FLOATS),
      MATRIX4_FLOATS,
    );
    this.colors = colored
      ? new InstancedBufferAttribute(new Float32Array(capacity * COLOR_CHANNELS), COLOR_CHANNELS)
      : undefined;
    this.colorIndices = new InstancedBufferAttribute(new Uint32Array(capacity), 1);
    this.drawn = new Uint8Array(capacity);
    this.slotItems = new Int32Array(capacity).fill(NO_ITEM);
    this.worlds = new Float64Array(capacity * MATRIX4_FLOATS);
    this.projection.reserve(capacity);
  }

  bind(
    sourceMatrices: Float32Array,
    sourceColors: Float32Array | undefined,
    sourceColorIndices: Uint32Array,
    from: number,
    count: number,
  ): void {
    if (count > this.capacity) {
      throw new Error(`${count} transparent instances can't fit an order of ${this.capacity}`);
    }
    this.sourceMatrices = sourceMatrices;
    this.sourceColors = sourceColors;
    this.sourceColorIndices = sourceColorIndices;
    this.sourceFrom = from;
    this.orderedGeometry = null;
    this.orderedCount = -1;
    this.viewKey.fill(Number.NaN);
    for (let item = 0; item < count; item++) this.copyInstance(item, item);
    this.slotItems.fill(NO_ITEM);
    this.matrices.needsUpdate = true;
    if (this.colors) this.colors.needsUpdate = true;
    this.colorIndices.needsUpdate = true;
  }

  placed(): PlacedInstances {
    return {
      matrices: this.sourceMatrices,
      colorIndices: this.sourceColorIndices,
      from: this.sourceFrom,
    };
  }

  order(camera: Camera, mesh: InstancedMesh): void {
    const material = mesh.material;
    if (Array.isArray(material) || !material.transparent) return;
    const geometry = mesh.geometry;
    const count = mesh.count;
    const viewChanged = this.viewChanged(camera, mesh);
    const reshaped = geometry !== this.orderedGeometry || count !== this.orderedCount;
    if (!viewChanged && !reshaped) return;
    if (reshaped) this.slotItems.fill(NO_ITEM);
    this.orderedGeometry = geometry;
    this.orderedCount = count;
    const sphere = geometry.boundingSphere;
    if (!sphere) throw new Error("a transparent part geometry has no bounding sphere");
    this.partSpheres[0].copy(sphere);
    this.writeWorlds(mesh, count);
    const visible = this.projection.project(camera, this.worlds, this.partSpheres, count);
    this.drawn.fill(0, 0, count);
    const order = this.projection.visibleItems;
    this.changed = false;
    let slot = 0;
    for (; slot < visible; slot++) {
      const item = order[slot] ?? 0;
      this.drawn[item] = 1;
      this.place(item, slot);
    }
    for (let item = 0; item < count; item++) {
      if (this.drawn[item] === 0) this.place(item, slot++);
    }
    if (!this.changed) return;
    this.matrices.needsUpdate = true;
    if (this.colors) this.colors.needsUpdate = true;
    this.colorIndices.needsUpdate = true;
  }

  private place(item: number, slot: number): void {
    if (this.slotItems[slot] === item) return;
    this.slotItems[slot] = item;
    this.copyInstance(item, slot);
    this.changed = true;
  }

  private viewChanged(camera: Camera, mesh: InstancedMesh): boolean {
    const key = this.viewKey;
    const view = camera.matrixWorld.elements;
    const projection = camera.projectionMatrix.elements;
    const parent = mesh.matrixWorld.elements;
    let changed = false;
    for (let f = 0; f < MATRIX4_FLOATS; f++) {
      const v = view[f] ?? 0;
      const p = projection[f] ?? 0;
      const w = parent[f] ?? 0;
      if (
        key[f] !== v ||
        key[PROJECTION_KEY_OFFSET + f] !== p ||
        key[PARENT_KEY_OFFSET + f] !== w
      ) {
        changed = true;
      }
      key[f] = v;
      key[PROJECTION_KEY_OFFSET + f] = p;
      key[PARENT_KEY_OFFSET + f] = w;
    }
    return changed;
  }

  private writeWorlds(mesh: InstancedMesh, count: number): void {
    for (let item = 0; item < count; item++) {
      this.instanceMatrix.fromArray(this.sourceMatrices, (this.sourceFrom + item) * MATRIX4_FLOATS);
      this.worldMatrix.multiplyMatrices(mesh.matrixWorld, this.instanceMatrix);
      const elements = this.worldMatrix.elements;
      for (let f = 0; f < MATRIX4_FLOATS; f++) {
        this.worlds[item * MATRIX4_FLOATS + f] = elements[f] ?? 0;
      }
    }
  }

  private copyInstance(item: number, to: number): void {
    const from = this.sourceFrom + item;
    const matrices = this.matrices.array;
    const m = from * MATRIX4_FLOATS;
    const n = to * MATRIX4_FLOATS;
    for (let f = 0; f < MATRIX4_FLOATS; f++) matrices[n + f] = this.sourceMatrices[m + f] ?? 0;
    this.colorIndices.array[to] = this.sourceColorIndices[from] ?? 0;
    const sourceColors = this.sourceColors;
    if (!sourceColors || !this.colors) return;
    const colors = this.colors.array;
    const c = from * COLOR_CHANNELS;
    const d = to * COLOR_CHANNELS;
    for (let k = 0; k < COLOR_CHANNELS; k++) colors[d + k] = sourceColors[c + k] ?? 0;
  }
}
