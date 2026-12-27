import {
  InstancedBufferAttribute,
  Mesh,
  type BufferGeometry,
  type Camera,
  type Material,
  type Object3D,
  type Scene,
  type StandardDrawingPipeline,
} from "three/webgpu";
import { ChunkGroup } from "./chunk-culling.ts";
import { LIVE, LIVE_AND_CLEAR, type DrawnParts } from "./drawn-parts.ts";
import { edgeIdOf, edgeIdOfInstance } from "./edge-ids.ts";
import { STUD_EDGE_ID } from "./plastic-materials.ts";
import { StudMesh, studGeometry } from "./stud-mesh.ts";

const UNUSED_PASSES = 120;
const MIN_CAPACITY = 64;

interface RenderItem {
  object: Object3D;
  geometry: BufferGeometry;
  material: Material;
  groupOrder: number;
  renderOrder: number;
  group: unknown;
  clippingContext: unknown;
  id: number;
  z: number;
}

interface RenderList {
  readonly scene: Scene;
  readonly camera: Camera;
  readonly opaque: RenderItem[];
}

function isRenderList(value: unknown): value is RenderList {
  return (
    typeof value === "object" &&
    value !== null &&
    "scene" in value &&
    "camera" in value &&
    "opaque" in value &&
    Array.isArray(value.opaque)
  );
}

function translatedOnly(object: Object3D): boolean {
  const e = object.matrixWorld.elements;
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

export class StudBatch {
  alive = true;
  readonly current: Array<StudMesh | undefined> = [];
  currentCount = 0;

  resetCurrent(): void {
    for (let i = 0; i < this.currentCount; i++) this.current[i] = undefined;
    this.currentCount = 0;
  }
  private cached: StudMesh[] = [];
  private geometries: BufferGeometry[] = [];
  private translations: InstancedBufferAttribute[] = [];
  private bases: InstancedBufferAttribute[] = [];
  private versions = new Float64Array(0);
  private offsets = new Float64Array(0);
  private counts = new Uint32Array(0);
  private edges = new Float64Array(0);
  mesh: StudMesh | null = null;
  private edgeIds: InstancedBufferAttribute | null = null;
  valid = false;
  lastUsed = 0;

  constructor(
    readonly source: BufferGeometry,
    readonly material: Material,
    readonly batchedMaterial: Material,
    readonly groupOrder: number,
    readonly renderOrder: number,
    readonly clippingContext: unknown,
    readonly receiveShadow: boolean,
  ) {}

  accepts(item: RenderItem, mesh: StudMesh): boolean {
    const g = item.geometry;
    return (
      item.material === this.material &&
      g.index === this.source.index &&
      g.getAttribute("position") === this.source.getAttribute("position") &&
      g.getAttribute("normal") === this.source.getAttribute("normal") &&
      item.groupOrder === this.groupOrder &&
      item.renderOrder === this.renderOrder &&
      item.clippingContext === this.clippingContext &&
      mesh.receiveShadow === this.receiveShadow
    );
  }

  update(): StudMesh | null {
    if (this.currentCount < 2) return null;
    if (this.valid && this.matches()) return this.mesh;
    this.rebuild();
    return this.mesh;
  }

  private matches(): boolean {
    const current = this.current;
    if (this.currentCount !== this.cached.length) return false;
    for (let i = 0; i < this.currentCount; i++) {
      const mesh = current[i];
      if (!mesh || mesh.batch !== this) return false;
      const s = mesh.batchSlot;
      if (this.cached[s] !== mesh) return false;
      const g = mesh.geometry;
      const t = mesh.studTranslations;
      const b = mesh.studBasisAndColorIndex;
      const e = mesh.matrixWorld.elements;
      if (
        this.geometries[s] !== g ||
        this.translations[s] !== t ||
        this.bases[s] !== b ||
        this.versions[s * 2] !== t?.version ||
        this.versions[s * 2 + 1] !== b?.version ||
        this.counts[s] !== mesh.geometry.instanceCount ||
        this.offsets[s * 3] !== e[12] ||
        this.offsets[s * 3 + 1] !== e[13] ||
        this.offsets[s * 3 + 2] !== e[14] ||
        this.edges[s] !== edgeIdOf(mesh)
      )
        return false;
    }
    return true;
  }

  private rebuild(): void {
    const current = this.current;
    const first = current[0];
    if (!first) return;
    let count = 0;
    for (let i = 0; i < this.currentCount; i++) count += current[i]?.geometry.instanceCount ?? 0;

    if (!this.mesh || this.mesh.capacity < count) {
      this.releaseMesh();
      const previous = this.cached.length;
      let capacity = Math.max(MIN_CAPACITY, count);
      if (previous > 0) capacity = Math.max(capacity, Math.ceil(count * 1.5));
      const translations = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
      const bases = new InstancedBufferAttribute(new Uint32Array(capacity), 1);
      const edges = new InstancedBufferAttribute(new Uint32Array(capacity), 1);
      const geometry = studGeometry(this.source, translations, bases, count);
      geometry.setAttribute(STUD_EDGE_ID, edges);
      const mesh = new StudMesh(geometry, this.batchedMaterial, translations, bases, first.bases);
      mesh.matrixAutoUpdate = false;
      mesh.matrixWorldAutoUpdate = false;
      mesh.frustumCulled = false;
      mesh.receiveShadow = this.receiveShadow;
      mesh.castShadow = false;
      mesh.renderOrder = this.renderOrder;
      this.mesh = mesh;
      this.edgeIds = edges;
    }

    const mesh = this.mesh;
    const edgeIds = this.edgeIds;
    if (!mesh || !edgeIds) return;
    const outT = mesh.studTranslations.array;
    const outB = mesh.studBasisAndColorIndex.array;
    const outE = edgeIds.array;

    for (let i = 0; i < this.cached.length; i++) {
      const old = this.cached[i];
      if (old && old.batch === this) {
        old.batch = null;
        old.batchSlot = -1;
      }
    }
    const n = this.currentCount;
    if (this.counts.length < n) {
      const size = Math.max(n, this.counts.length * 2);
      this.versions = new Float64Array(size * 2);
      this.offsets = new Float64Array(size * 3);
      this.counts = new Uint32Array(size);
      this.edges = new Float64Array(size);
    }

    let at = 0;
    for (let i = 0; i < n; i++) {
      const source = current[i];
      if (!source) continue;
      const g = source.geometry;
      const t = source.studTranslations;
      const b = source.studBasisAndColorIndex;
      const e = source.matrixWorld.elements;
      const x = e[12] ?? 0;
      const y = e[13] ?? 0;
      const z = e[14] ?? 0;
      const edge = edgeIdOf(source);
      const instances = g.instanceCount;
      if (t && b) {
        const ta = t.array;
        const ba = b.array;
        for (let j = 0; j < instances; j++) {
          outT[(at + j) * 3] = (ta[j * 3] ?? 0) + x;
          outT[(at + j) * 3 + 1] = (ta[j * 3 + 1] ?? 0) + y;
          outT[(at + j) * 3 + 2] = (ta[j * 3 + 2] ?? 0) + z;
          outB[at + j] = ba[j] ?? 0;
          outE[at + j] = edgeIdOfInstance(edge, j);
        }
      }
      at += instances;
      this.cached[i] = source;
      this.geometries[i] = g;
      this.translations[i] = t;
      this.bases[i] = b;
      this.versions[i * 2] = t?.version ?? 0;
      this.versions[i * 2 + 1] = b?.version ?? 0;
      this.counts[i] = instances;
      this.offsets[i * 3] = x;
      this.offsets[i * 3 + 1] = y;
      this.offsets[i * 3 + 2] = z;
      this.edges[i] = edge;
      source.batch = this;
      source.batchSlot = i;
    }
    this.cached.length = n;
    this.geometries.length = n;
    this.translations.length = n;
    this.bases.length = n;
    mesh.setInstanceCount(count);
    mesh.studTranslations.needsUpdate = true;
    mesh.studBasisAndColorIndex.needsUpdate = true;
    edgeIds.needsUpdate = true;
    this.valid = true;
  }

  private releaseMesh(): void {
    if (this.mesh) {
      this.mesh.dispose();
      this.mesh = null;
    }
    this.edgeIds?.dispose();
    this.edgeIds = null;
  }

  dispose(): void {
    this.alive = false;
    for (let i = 0; i < this.cached.length; i++) {
      const old = this.cached[i];
      if (old && old.batch === this) {
        old.batch = null;
        old.batchSlot = -1;
      }
    }
    this.cached.length = 0;
    this.geometries.length = 0;
    this.translations.length = 0;
    this.bases.length = 0;
    this.resetCurrent();
    this.releaseMesh();
    this.valid = false;
  }
}

export class StudBatches {
  private readonly batches: StudBatch[] = [];
  private readonly assigned: Array<StudBatch | undefined> = [];
  private pass = 0;

  constructor(
    private readonly scene: Scene,
    private readonly camera: Camera,
    private readonly materialFor: (material: Material) => Material | undefined,
    private readonly parts: DrawnParts,
  ) {}

  clear(): void {
    for (let i = 0; i < this.batches.length; i++) this.batches[i]?.dispose();
    this.batches.length = 0;
  }

  attach(pipeline: StandardDrawingPipeline): void {
    const original = pipeline.finishRenderList.bind(pipeline);
    pipeline.finishRenderList = (renderList: unknown): void => {
      original(renderList);
      if (
        isRenderList(renderList) &&
        renderList.scene === this.scene &&
        renderList.camera === this.camera &&
        this.scene.overrideMaterial === null &&
        this.parts.drawn !== LIVE &&
        this.parts.drawn !== LIVE_AND_CLEAR
      ) {
        this.combine(renderList.opaque);
      }
    };
  }

  private batchFor(item: RenderItem, mesh: StudMesh): StudBatch | undefined {
    const previous = mesh.batch;
    if (previous && previous.alive && previous.accepts(item, mesh)) return previous;
    const batches = this.batches;
    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      if (batch && batch.accepts(item, mesh)) return batch;
    }
    const material = this.materialFor(item.material);
    if (!material) return undefined;
    const batch = new StudBatch(
      item.geometry,
      item.material,
      material,
      item.groupOrder,
      item.renderOrder,
      item.clippingContext,
      mesh.receiveShadow,
    );
    batches.push(batch);
    return batch;
  }

  private eligible(item: RenderItem): item is RenderItem & { object: StudMesh } {
    const mesh = item.object;
    if (!(mesh instanceof StudMesh) || !(mesh.parent instanceof ChunkGroup)) return false;
    const g = item.geometry;
    return (
      !item.material.transparent &&
      item.group === null &&
      g === mesh.geometry &&
      g.drawRange.start === 0 &&
      g.drawRange.count === Infinity &&
      Number.isFinite(mesh.geometry.instanceCount) &&
      mesh.onBeforeRender === Mesh.prototype.onBeforeRender &&
      mesh.onAfterRender === Mesh.prototype.onAfterRender &&
      translatedOnly(mesh)
    );
  }

  private combine(list: RenderItem[]): void {
    const pass = ++this.pass;
    const batches = this.batches;
    const assigned = this.assigned;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      let batch: StudBatch | undefined;
      if (item && this.eligible(item)) {
        batch = this.batchFor(item, item.object);
        if (batch) {
          batch.current[batch.currentCount++] = item.object;
          batch.lastUsed = pass;
        }
      }
      assigned[i] = batch;
    }

    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      if (batch && batch.currentCount > 1) batch.update();
    }

    let kept = 0;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item) continue;
      const batch = assigned[i];
      if (batch && batch.currentCount > 1 && batch.mesh) {
        if (batch.current[0] !== item.object) continue;
        const mesh = batch.mesh;
        item.id = mesh.id;
        item.object = mesh;
        item.geometry = mesh.geometry;
        item.material = mesh.material;
      }
      list[kept++] = item;
    }
    list.length = kept;

    let active = 0;
    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      if (!batch) continue;
      batch.resetCurrent();
      if (pass - batch.lastUsed > UNUSED_PASSES) batch.dispose();
      else batches[active++] = batch;
    }
    batches.length = active;
    for (let i = 0; i < assigned.length; i++) {
      if (assigned[i] !== undefined) assigned[i] = undefined;
    }
  }
}
