import {
  BufferGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Mesh,
  MeshBasicNodeMaterial,
} from "three/webgpu";
import { ACCENT_SRGB } from "../design-tokens.ts";
import type { GhostStreetSide } from "../scene-backend.ts";
import { GHOST_STREET_RENDER_ORDER } from "./render-orders.ts";

const BAR_HALF_WIDTH_LDU = 6;
const SMALLEST_REACH_LDU = 80;
const SHAFT_HALF_WIDTH_SHARE = 0.08;
const SHAFT_LENGTH_SHARE = 0.3;
const HEAD_HALF_WIDTH_SHARE = 0.25;
const HEAD_LENGTH_SHARE = 0.3;
const LIFT_LDU = 1;
const XYZ = 3;
const QUAD_TRIANGLES = 2;
const TRIANGLE_VERTICES = 3;
const ARROW_TRIANGLES = QUAD_TRIANGLES + QUAD_TRIANGLES + 1;
const STREET_ARROW_OPACITY = 0.9;

class FlatWriter {
  private at = 0;

  constructor(
    readonly positions: Float32Array,
    private readonly y: number,
  ) {}

  point(x: number, z: number): void {
    this.positions[this.at] = x;
    this.positions[this.at + 1] = this.y;
    this.positions[this.at + 2] = z;
    this.at += XYZ;
  }

  quad(
    ax: number,
    az: number,
    bx: number,
    bz: number,
    cx: number,
    cz: number,
    dx: number,
    dz: number,
  ) {
    this.point(ax, az);
    this.point(bx, bz);
    this.point(cx, cz);
    this.point(ax, az);
    this.point(cx, cz);
    this.point(dx, dz);
  }
}

function writeArrow(positions: Float32Array, offset: number, street: GhostStreetSide): void {
  const writer = new FlatWriter(positions.subarray(offset), street.yLdu + LIFT_LDU);
  const { x, z, outwardX: ox, outwardZ: oz, halfLength } = street;
  const reach = Math.max(halfLength, SMALLEST_REACH_LDU);
  const shaftHalfWidth = reach * SHAFT_HALF_WIDTH_SHARE;
  const shaftLength = reach * SHAFT_LENGTH_SHARE;
  const headHalfWidth = reach * HEAD_HALF_WIDTH_SHARE;
  const headLength = reach * HEAD_LENGTH_SHARE;
  const ax = -oz;
  const az = ox;
  const edge = (along: number, out: number): readonly [number, number] => [
    x + ax * along + ox * out,
    z + az * along + oz * out,
  ];
  writer.quad(
    ...edge(-halfLength, -BAR_HALF_WIDTH_LDU),
    ...edge(halfLength, -BAR_HALF_WIDTH_LDU),
    ...edge(halfLength, BAR_HALF_WIDTH_LDU),
    ...edge(-halfLength, BAR_HALF_WIDTH_LDU),
  );
  writer.quad(
    ...edge(-shaftHalfWidth, 0),
    ...edge(shaftHalfWidth, 0),
    ...edge(shaftHalfWidth, shaftLength),
    ...edge(-shaftHalfWidth, shaftLength),
  );
  writer.point(...edge(-headHalfWidth, shaftLength));
  writer.point(...edge(headHalfWidth, shaftLength));
  writer.point(...edge(0, shaftLength + headLength));
}

export function streetArrowPositions(streets: ReadonlyArray<GhostStreetSide>): Float32Array {
  const perArrow = ARROW_TRIANGLES * TRIANGLE_VERTICES * XYZ;
  const positions = new Float32Array(streets.length * perArrow);
  streets.forEach((street, k) => writeArrow(positions, k * perArrow, street));
  return positions;
}

export function streetArrowMaterial(): MeshBasicNodeMaterial {
  return new MeshBasicNodeMaterial({
    color: ACCENT_SRGB,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    opacity: STREET_ARROW_OPACITY,
    side: DoubleSide,
  });
}

export function streetArrowMesh(
  streets: ReadonlyArray<GhostStreetSide>,
  material: MeshBasicNodeMaterial,
): Mesh | null {
  if (streets.length === 0) return null;
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(streetArrowPositions(streets), XYZ));
  const mesh = new Mesh(geometry, material);
  mesh.matrixAutoUpdate = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = GHOST_STREET_RENDER_ORDER;
  return mesh;
}
