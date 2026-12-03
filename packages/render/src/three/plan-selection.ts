import { CHUNK_LDU, chunkOf } from "@brr/math";
import { attribute, mix, normalize, positionGeometry, uniform, vec2, vec3 } from "three/tsl";
import {
  BufferAttribute,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  type Node,
} from "three/webgpu";
import { CUE_SELECTION_HALO_SRGB, CUE_SELECTION_SRGB } from "../design-tokens.ts";
import type { WorldBox } from "../scene-backend.ts";
import {
  PLAN_SELECTION_CORE_RENDER_ORDER,
  PLAN_SELECTION_FILL_RENDER_ORDER,
  PLAN_SELECTION_HALO_RENDER_ORDER,
} from "./render-orders.ts";

export const PLAN_SELECTION_FILL_OPACITY = 0.22;
export const PLAN_SELECTION_HALO_HALF_PX = 2.5;
export const PLAN_SELECTION_CORE_HALF_PX = 1.25;

const VEC4 = 4;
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

function quads(name: string, values: Float32Array, count: number): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(new BufferAttribute(Uint16Array.from(QUAD_INDEX), 1));
  geometry.setAttribute("position", new Float32BufferAttribute(QUAD_CORNERS, VERTEX_FLOATS));
  geometry.setAttribute(name, new InstancedBufferAttribute(values, VEC4));
  geometry.instanceCount = count;
  return geometry;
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

function fillMaterial(): MeshBasicNodeMaterial {
  const material = overlayMaterial(PLAN_SELECTION_FILL_OPACITY);
  const corner = positionGeometry.xz;
  const box = attribute(FILL_BOX, "vec4");
  material.positionNode = vec3(mix(box.x, box.z, corner.x), 0, mix(box.y, box.w, corner.y));
  material.colorNode = linearRgb(CUE_SELECTION_SRGB);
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

function overlayMesh(material: MeshBasicNodeMaterial, renderOrder: number): OverlayMesh {
  const mesh = new Mesh(new InstancedBufferGeometry(), material);
  mesh.matrixAutoUpdate = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = renderOrder;
  mesh.visible = false;
  return mesh;
}

export class PlanSelection {
  readonly group = new Group();
  private readonly lduPerPx = uniform(1);
  private readonly fill = overlayMesh(fillMaterial(), PLAN_SELECTION_FILL_RENDER_ORDER);
  private readonly halo = overlayMesh(
    strokeMaterial(PLAN_SELECTION_HALO_HALF_PX, CUE_SELECTION_HALO_SRGB, this.lduPerPx),
    PLAN_SELECTION_HALO_RENDER_ORDER,
  );
  private readonly core = overlayMesh(
    strokeMaterial(PLAN_SELECTION_CORE_HALF_PX, CUE_SELECTION_SRGB, this.lduPerPx),
    PLAN_SELECTION_CORE_RENDER_ORDER,
  );
  private anchorX = 0;
  private anchorZ = 0;
  private topY = 0;
  private renderOriginX = 0;
  private renderOriginZ = 0;

  constructor() {
    this.group.matrixAutoUpdate = false;
    this.group.add(this.fill, this.halo, this.core);
  }

  get selectedCount(): number {
    return this.fill.visible ? this.fill.geometry.instanceCount : 0;
  }

  set(boxes: ReadonlyArray<WorldBox>): void {
    const first = boxes[0];
    const shown = first !== undefined;
    for (const mesh of [this.fill, this.halo, this.core]) mesh.visible = shown;
    if (!first) return;
    this.anchorX = chunkOf(first.minX) * CHUNK_LDU;
    this.anchorZ = chunkOf(first.minZ) * CHUNK_LDU;
    const rects = new Float32Array(boxes.length * VEC4);
    const edges = new Float32Array(boxes.length * EDGES_PER_BOX * VEC4);
    let top = Number.NEGATIVE_INFINITY;
    boxes.forEach((box, b) => {
      const minX = box.minX - this.anchorX;
      const minZ = box.minZ - this.anchorZ;
      const maxX = box.maxX - this.anchorX;
      const maxZ = box.maxZ - this.anchorZ;
      rects.set([minX, minZ, maxX, maxZ], b * VEC4);
      edges.set(
        [
          minX,
          minZ,
          maxX,
          minZ,
          maxX,
          minZ,
          maxX,
          maxZ,
          maxX,
          maxZ,
          minX,
          maxZ,
          minX,
          maxZ,
          minX,
          minZ,
        ],
        b * EDGES_PER_BOX * VEC4,
      );
      top = Math.max(top, box.maxY);
    });
    this.topY = top;
    this.replace(this.fill, quads(FILL_BOX, rects, boxes.length));
    const strokes = quads(EDGE, edges, boxes.length * EDGES_PER_BOX);
    this.replace(this.halo, strokes);
    this.core.geometry = strokes;
    this.place();
  }

  setScale(lduPerPx: number): void {
    this.lduPerPx.value = lduPerPx;
  }

  rebase(renderOriginX: number, renderOriginZ: number): void {
    this.renderOriginX = renderOriginX;
    this.renderOriginZ = renderOriginZ;
    this.place();
  }

  private replace(mesh: OverlayMesh, geometry: InstancedBufferGeometry): void {
    const previous = mesh.geometry;
    mesh.geometry = geometry;
    if (previous !== geometry) previous.dispose();
  }

  private place(): void {
    this.group.position.set(
      this.anchorX - this.renderOriginX,
      this.topY,
      this.anchorZ - this.renderOriginZ,
    );
    this.group.updateMatrix();
    this.group.updateMatrixWorld(true);
  }
}
