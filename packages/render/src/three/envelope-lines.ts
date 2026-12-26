import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Mesh,
  MeshBasicNodeMaterial,
} from "three/webgpu";
import type { EnvelopeShape } from "../scene-backend.ts";
import { ENVELOPE_RENDER_ORDER } from "./render-orders.ts";

const ENVELOPE_COLOR = 0xe08a00;
const ENVELOPE_OPACITY = 0.9;
const RIBBON_HALF_WIDTH_LDU = 2;
const FLOATS_PER_VERTEX = 3;
const SEGMENT_FLOATS = 4;
const VERTICES_PER_SEGMENT = 4;
const INDICES_PER_SEGMENT = 6;

export class EnvelopeLines {
  readonly ribbons: Mesh;
  private anchorX = 0;
  private anchorZ = 0;
  private filled = false;
  private readonly halfWidth: number;

  constructor(
    color = ENVELOPE_COLOR,
    halfWidth = RIBBON_HALF_WIDTH_LDU,
    renderOrder = ENVELOPE_RENDER_ORDER,
  ) {
    this.halfWidth = halfWidth;
    this.ribbons = new Mesh(
      new BufferGeometry(),
      new MeshBasicNodeMaterial({
        color,
        transparent: true,
        opacity: ENVELOPE_OPACITY,
        depthTest: false,
        depthWrite: false,
        side: DoubleSide,
      }),
    );
    this.ribbons.matrixAutoUpdate = false;
    this.ribbons.frustumCulled = false;
    this.ribbons.renderOrder = renderOrder;
    this.ribbons.visible = false;
  }

  set(shape: EnvelopeShape | null): void {
    const segments = shape?.segments ?? new Float64Array(0);
    const count = Math.floor(segments.length / SEGMENT_FLOATS);
    this.anchorX = segments[0] ?? 0;
    this.anchorZ = segments[1] ?? 0;
    const y = shape?.y ?? 0;
    const positions = new Float32Array(count * VERTICES_PER_SEGMENT * FLOATS_PER_VERTEX);
    const indices = new Uint32Array(count * INDICES_PER_SEGMENT);
    for (let k = 0; k < count; k++) {
      const at = k * SEGMENT_FLOATS;
      const ax = (segments[at] ?? 0) - this.anchorX;
      const az = (segments[at + 1] ?? 0) - this.anchorZ;
      const bx = (segments[at + 2] ?? 0) - this.anchorX;
      const bz = (segments[at + 3] ?? 0) - this.anchorZ;
      const length = Math.hypot(bx - ax, bz - az) || 1;
      const nx = (-(bz - az) / length) * this.halfWidth;
      const nz = ((bx - ax) / length) * this.halfWidth;
      const corners = [ax + nx, az + nz, ax - nx, az - nz, bx - nx, bz - nz, bx + nx, bz + nz];
      const base = k * VERTICES_PER_SEGMENT;
      for (let c = 0; c < VERTICES_PER_SEGMENT; c++) {
        const o = (base + c) * FLOATS_PER_VERTEX;
        positions[o] = corners[2 * c] ?? 0;
        positions[o + 1] = y;
        positions[o + 2] = corners[2 * c + 1] ?? 0;
      }
      indices.set([base, base + 1, base + 2, base, base + 2, base + 3], k * INDICES_PER_SEGMENT);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, FLOATS_PER_VERTEX));
    geometry.setIndex(new BufferAttribute(indices, 1));
    this.ribbons.geometry.dispose();
    this.ribbons.geometry = geometry;
    this.filled = count > 0;
  }

  show(shown: boolean): void {
    this.ribbons.visible = shown && this.filled;
  }

  place(renderOriginX: number, renderOriginZ: number): void {
    this.ribbons.position.set(this.anchorX - renderOriginX, 0, this.anchorZ - renderOriginZ);
    this.ribbons.updateMatrix();
    this.ribbons.updateMatrixWorld(true);
  }
}
