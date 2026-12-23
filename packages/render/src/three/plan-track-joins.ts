import { CHUNK_LDU } from "@brr/math";
import {
  attribute,
  cos,
  max,
  mix,
  positionGeometry,
  select,
  sin,
  uniform,
  vec2,
  vec3,
} from "three/tsl";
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
import { CUE_JOINED_SRGB, CUE_SELECTION_HALO_SRGB } from "../design-tokens.ts";
import type { TrackJoinMarker } from "../scene-backend.ts";
import { PLAN_LDU_PER_PX } from "./plan-scale.ts";
import { PLAN_JOIN_CORE_RENDER_ORDER, PLAN_JOIN_HALO_RENDER_ORDER } from "./render-orders.ts";

const JOIN_CORE_HALF_PX = 1.5;
const JOIN_HALO_HALF_PX = 3;
const LEAST_JOIN_HALF_PX = 4;
const VEC4 = 4;
const INITIAL_JOINS = 16;
const QUAD_INDEX = [0, 1, 2, 0, 2, 3];
const QUAD_CORNERS = [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1];
const VERTEX_FLOATS = 3;
const JOIN_AT = "joinAt";
const JOIN_TURN = "joinTurn";

type OverlayMesh = Mesh<InstancedBufferGeometry, MeshBasicNodeMaterial>;

function linearRgb(srgb: number): Node<"vec3"> {
  const color = new Color(srgb);
  return vec3(color.r, color.g, color.b);
}

function joinMaterial(halfThickPx: number, srgb: number, lduPerPx: Node<"float">) {
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: DoubleSide,
  });
  const corner = positionGeometry.xz;
  const at = attribute(JOIN_AT, "vec4");
  const turn = attribute(JOIN_TURN, "vec4");
  const along = vec2(cos(at.w), sin(at.w));
  const across = vec2(along.y.negate(), along.x);
  const thick = lduPerPx.mul(halfThickPx);
  const halo = thick.sub(lduPerPx.mul(JOIN_CORE_HALF_PX));
  const halfWidth = max(turn.x, lduPerPx.mul(LEAST_JOIN_HALF_PX)).add(halo);
  const point = at.xy
    .add(across.mul(mix(halfWidth.negate(), halfWidth, corner.x)))
    .add(along.mul(select(corner.y.greaterThan(0.5), thick, thick.negate())));
  material.positionNode = vec3(point.x, at.z, point.y);
  material.colorNode = linearRgb(srgb);
  return material;
}

function instanced(count: number): InstancedBufferAttribute {
  const values = new InstancedBufferAttribute(new Float32Array(count * VEC4), VEC4);
  values.setUsage(DynamicDrawUsage);
  return values;
}

function quads(at: InstancedBufferAttribute, turn: InstancedBufferAttribute) {
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(new BufferAttribute(Uint16Array.from(QUAD_INDEX), 1));
  geometry.setAttribute("position", new Float32BufferAttribute(QUAD_CORNERS, VERTEX_FLOATS));
  geometry.setAttribute(JOIN_AT, at);
  geometry.setAttribute(JOIN_TURN, turn);
  geometry.instanceCount = 0;
  return geometry;
}

export class PlanTrackJoins {
  readonly group = new Group();
  private readonly lduPerPx = uniform(new Vector2(1, 0));
  private capacity = INITIAL_JOINS;
  private at = instanced(INITIAL_JOINS);
  private turn = instanced(INITIAL_JOINS);
  private readonly halo: OverlayMesh;
  private readonly core: OverlayMesh;
  private anchorX = 0;
  private anchorZ = 0;
  private renderOriginX = 0;
  private renderOriginZ = 0;

  constructor() {
    const geometry = quads(this.at, this.turn);
    this.halo = this.mesh(
      geometry,
      joinMaterial(JOIN_HALO_HALF_PX, CUE_SELECTION_HALO_SRGB, this.lduPerPx.x),
      PLAN_JOIN_HALO_RENDER_ORDER,
    );
    this.core = this.mesh(
      geometry,
      joinMaterial(JOIN_CORE_HALF_PX, CUE_JOINED_SRGB, this.lduPerPx.x),
      PLAN_JOIN_CORE_RENDER_ORDER,
    );
    this.group.matrixAutoUpdate = false;
    this.group.add(this.halo, this.core);
  }

  set(joins: ReadonlyArray<TrackJoinMarker>): void {
    const count = joins.length;
    const first = joins[0];
    this.halo.visible = first !== undefined;
    this.core.visible = first !== undefined;
    if (count > this.capacity) this.grow(count);
    this.halo.geometry.instanceCount = count;
    if (!first) return;
    this.anchorX = Math.floor(first.xLdu / CHUNK_LDU) * CHUNK_LDU;
    this.anchorZ = Math.floor(first.zLdu / CHUNK_LDU) * CHUNK_LDU;
    const at = this.at.array;
    const turn = this.turn.array;
    for (let j = 0; j < count; j++) {
      const join = joins[j];
      if (!join) continue;
      const o = j * VEC4;
      at[o] = join.xLdu - this.anchorX;
      at[o + 1] = join.zLdu - this.anchorZ;
      at[o + 2] = join.yLdu;
      at[o + 3] = join.headingRadians;
      turn[o] = (join.widthLdu ?? 0) / 2;
    }
    this.at.needsUpdate = true;
    this.turn.needsUpdate = true;
    this.place();
  }

  setScale(scale: Float64Array): void {
    this.lduPerPx.value.x = scale[PLAN_LDU_PER_PX] ?? 0;
  }

  rebase(renderOriginX: number, renderOriginZ: number): void {
    this.renderOriginX = renderOriginX;
    this.renderOriginZ = renderOriginZ;
    this.place();
  }

  private mesh(geometry: InstancedBufferGeometry, material: MeshBasicNodeMaterial, order: number) {
    const mesh = new Mesh(geometry, material);
    mesh.matrixAutoUpdate = false;
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    mesh.visible = false;
    return mesh;
  }

  private grow(count: number): void {
    let capacity = this.capacity;
    while (capacity < count) capacity *= 2;
    this.capacity = capacity;
    this.at = instanced(capacity);
    this.turn = instanced(capacity);
    const outgrown = this.halo.geometry;
    const geometry = quads(this.at, this.turn);
    this.halo.geometry = geometry;
    this.core.geometry = geometry;
    outgrown.dispose();
  }

  private place(): void {
    this.group.position.set(
      this.anchorX - this.renderOriginX,
      0,
      this.anchorZ - this.renderOriginZ,
    );
    this.group.updateMatrix();
    this.group.updateMatrixWorld(true);
  }
}
