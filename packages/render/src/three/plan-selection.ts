import { CHUNK_LDU } from "@brr/math";
import { attribute, mix, normalize, positionGeometry, uniform, vec2, vec3 } from "three/tsl";
import {
  BufferAttribute,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  type Node,
  Vector2,
} from "three/webgpu";
import { CUE_REFUSED_SRGB, CUE_SELECTION_HALO_SRGB, CUE_SELECTION_SRGB } from "../design-tokens.ts";
import type { WorldBox } from "../scene-backend.ts";
import { PLAN_LDU_PER_PX } from "./plan-scale.ts";
import {
  PLAN_BLOCKER_CORE_RENDER_ORDER,
  PLAN_BLOCKER_FILL_RENDER_ORDER,
  PLAN_BLOCKER_HALO_RENDER_ORDER,
  PLAN_SELECTION_CORE_RENDER_ORDER,
  PLAN_SELECTION_FILL_RENDER_ORDER,
  PLAN_SELECTION_HALO_RENDER_ORDER,
} from "./render-orders.ts";

export interface PlanHighlightStyle {
  readonly coreSrgb: number;
  readonly haloSrgb: number;
  readonly fillOrder: number;
  readonly haloOrder: number;
  readonly coreOrder: number;
}

export const PLAN_SELECTION_STYLE: PlanHighlightStyle = {
  coreSrgb: CUE_SELECTION_SRGB,
  haloSrgb: CUE_SELECTION_HALO_SRGB,
  fillOrder: PLAN_SELECTION_FILL_RENDER_ORDER,
  haloOrder: PLAN_SELECTION_HALO_RENDER_ORDER,
  coreOrder: PLAN_SELECTION_CORE_RENDER_ORDER,
};

export const PLAN_BLOCKER_STYLE: PlanHighlightStyle = {
  coreSrgb: CUE_REFUSED_SRGB,
  haloSrgb: CUE_SELECTION_HALO_SRGB,
  fillOrder: PLAN_BLOCKER_FILL_RENDER_ORDER,
  haloOrder: PLAN_BLOCKER_HALO_RENDER_ORDER,
  coreOrder: PLAN_BLOCKER_CORE_RENDER_ORDER,
};

const PLAN_SELECTION_FILL_OPACITY = 0.22;
const PLAN_SELECTION_HALO_HALF_PX = 2.5;
const PLAN_SELECTION_CORE_HALF_PX = 1.25;

const VEC4 = 4;
const INITIAL_BOXES = 16;
const EDGES_PER_BOX = 4;
const QUAD_INDEX = [0, 1, 2, 0, 2, 3];
const QUAD_CORNERS = [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1];
const VERTEX_FLOATS = 3;
const FILL_BOX = "selectionBox";
const EDGE = "selectionEdge";

function linearRgb(srgb: number): Node<"vec3"> {
  const color = new Color(srgb);
  return vec3(color.r, color.g, color.b);
}

function quads(name: string, values: InstancedBufferAttribute): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(new BufferAttribute(Uint16Array.from(QUAD_INDEX), 1));
  geometry.setAttribute("position", new Float32BufferAttribute(QUAD_CORNERS, VERTEX_FLOATS));
  geometry.setAttribute(name, values);
  geometry.instanceCount = 0;
  return geometry;
}

function instanced(floats: number): InstancedBufferAttribute {
  const values = new InstancedBufferAttribute(new Float32Array(floats), VEC4);
  values.setUsage(DynamicDrawUsage);
  return values;
}

function overlayMaterial(opacity = 1): MeshBasicNodeMaterial {
  return new MeshBasicNodeMaterial({
    transparent: true,
    opacity,
    depthTest: false,
    depthWrite: false,
    side: DoubleSide,
  });
}

function fillMaterial(srgb: number): MeshBasicNodeMaterial {
  const material = overlayMaterial(PLAN_SELECTION_FILL_OPACITY);
  const corner = positionGeometry.xz;
  const box = attribute(FILL_BOX, "vec4");
  material.positionNode = vec3(mix(box.x, box.z, corner.x), 0, mix(box.y, box.w, corner.y));
  material.colorNode = linearRgb(srgb);
  return material;
}

function strokeMaterial(halfWidthPx: number, srgb: number, lduPerPx: Node<"float">) {
  const material = overlayMaterial();
  const corner = positionGeometry.xz;
  const edge = attribute(EDGE, "vec4");
  const a = edge.xy;
  const b = edge.zw;
  const along = normalize(b.sub(a));
  const across = vec2(along.y.negate(), along.x);
  const half = lduPerPx.mul(halfWidthPx);
  const point = mix(a.sub(along.mul(half)), b.add(along.mul(half)), corner.x).add(
    across.mul(half).mul(corner.y.mul(2).sub(1)),
  );
  material.positionNode = vec3(point.x, 0, point.y);
  material.colorNode = linearRgb(srgb);
  return material;
}

type OverlayMesh = Mesh<InstancedBufferGeometry, MeshBasicNodeMaterial>;

function overlayMesh(
  geometry: InstancedBufferGeometry,
  material: MeshBasicNodeMaterial,
  renderOrder: number,
): OverlayMesh {
  const mesh = new Mesh(geometry, material);
  mesh.matrixAutoUpdate = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = renderOrder;
  mesh.visible = false;
  return mesh;
}

export class PlanSelection {
  readonly group = new Group();
  private readonly lduPerPx = uniform(new Vector2(1, 0));
  private capacity = INITIAL_BOXES;
  private rects = instanced(INITIAL_BOXES * VEC4);
  private edges = instanced(INITIAL_BOXES * EDGES_PER_BOX * VEC4);
  private readonly fill: OverlayMesh;
  private readonly halo: OverlayMesh;
  private readonly core: OverlayMesh;
  private boxes: ReadonlyArray<WorldBox> = [];
  private stale = false;
  private anchorX = 0;
  private anchorZ = 0;
  private topY = 0;
  private renderOriginX = 0;
  private renderOriginZ = 0;

  constructor(style: PlanHighlightStyle) {
    this.fill = overlayMesh(
      quads(FILL_BOX, this.rects),
      fillMaterial(style.coreSrgb),
      style.fillOrder,
    );
    this.halo = overlayMesh(
      quads(EDGE, this.edges),
      strokeMaterial(PLAN_SELECTION_HALO_HALF_PX, style.haloSrgb, this.lduPerPx.x),
      style.haloOrder,
    );
    this.core = overlayMesh(
      this.halo.geometry,
      strokeMaterial(PLAN_SELECTION_CORE_HALF_PX, style.coreSrgb, this.lduPerPx.x),
      style.coreOrder,
    );
    this.group.matrixAutoUpdate = false;
    this.group.visible = false;
    this.group.add(this.fill, this.halo, this.core);
  }

  get selectedCount(): number {
    return this.fill.visible ? this.fill.geometry.instanceCount : 0;
  }

  set(boxes: ReadonlyArray<WorldBox>): void {
    this.boxes = boxes;
    this.stale = true;
    if (this.group.visible) this.refresh();
  }

  show(shown: boolean): void {
    this.group.visible = shown;
    if (shown && this.stale) this.refresh();
  }

  setScale(scale: Float64Array): void {
    this.lduPerPx.value.x = scale[PLAN_LDU_PER_PX] ?? 0;
  }

  rebase(renderOriginX: number, renderOriginZ: number): void {
    this.renderOriginX = renderOriginX;
    this.renderOriginZ = renderOriginZ;
    this.place();
  }

  private refresh(): void {
    this.stale = false;
    const boxes = this.boxes;
    const count = boxes.length;
    const first = boxes[0];
    const shown = first !== undefined;
    this.fill.visible = shown;
    this.halo.visible = shown;
    this.core.visible = shown;
    if (count > this.capacity) this.grow(count);
    this.fill.geometry.instanceCount = count;
    this.halo.geometry.instanceCount = count * EDGES_PER_BOX;
    if (!first) return;
    const anchorX = Math.floor(first.minX / CHUNK_LDU) * CHUNK_LDU;
    const anchorZ = Math.floor(first.minZ / CHUNK_LDU) * CHUNK_LDU;
    this.anchorX = anchorX;
    this.anchorZ = anchorZ;
    const rects = this.rects.array;
    const edges = this.edges.array;
    let top = Number.NEGATIVE_INFINITY;
    for (let b = 0; b < count; b++) {
      const box = boxes[b];
      if (!box) continue;
      const minX = box.minX - anchorX;
      const minZ = box.minZ - anchorZ;
      const maxX = box.maxX - anchorX;
      const maxZ = box.maxZ - anchorZ;
      const rect = b * VEC4;
      rects[rect] = minX;
      rects[rect + 1] = minZ;
      rects[rect + 2] = maxX;
      rects[rect + 3] = maxZ;
      const edge = b * EDGES_PER_BOX * VEC4;
      edges[edge] = minX;
      edges[edge + 1] = minZ;
      edges[edge + 2] = maxX;
      edges[edge + 3] = minZ;
      edges[edge + 4] = maxX;
      edges[edge + 5] = minZ;
      edges[edge + 6] = maxX;
      edges[edge + 7] = maxZ;
      edges[edge + 8] = maxX;
      edges[edge + 9] = maxZ;
      edges[edge + 10] = minX;
      edges[edge + 11] = maxZ;
      edges[edge + 12] = minX;
      edges[edge + 13] = maxZ;
      edges[edge + 14] = minX;
      edges[edge + 15] = minZ;
      top = Math.max(top, box.maxY);
    }
    this.rects.needsUpdate = true;
    this.edges.needsUpdate = true;
    this.topY = top;
    this.place();
  }

  private grow(count: number): void {
    let capacity = this.capacity;
    while (capacity < count) capacity *= 2;
    this.capacity = capacity;
    this.rects = instanced(capacity * VEC4);
    this.edges = instanced(capacity * EDGES_PER_BOX * VEC4);
    const outgrownFill = this.fill.geometry;
    const outgrownStrokes = this.halo.geometry;
    this.fill.geometry = quads(FILL_BOX, this.rects);
    const strokes = quads(EDGE, this.edges);
    this.halo.geometry = strokes;
    this.core.geometry = strokes;
    outgrownFill.dispose();
    outgrownStrokes.dispose();
  }

  private place(): void {
    const position = this.group.position;
    position.x = this.anchorX - this.renderOriginX;
    position.y = this.topY;
    position.z = this.anchorZ - this.renderOriginZ;
    this.group.updateMatrix();
    this.group.updateMatrixWorld(true);
  }
}
