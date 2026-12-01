import { STUD_LDU } from "@brr/math";
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  Vector2,
  type Node,
  type UniformNode,
} from "three/webgpu";
import {
  attribute,
  float,
  max,
  mix,
  normalize,
  positionGeometry,
  texture,
  uniform,
  varying,
  vec2,
  vec3,
} from "three/tsl";
import type { PlanSprite } from "../plan-scene.ts";
import { SIDE_MARK_PIN, type GhostSideMarks, type GhostTone } from "../scene-backend.ts";
import type { AtlasPage, AtlasSlot } from "./glyph-atlas.ts";
import {
  HELD_GLYPH_RENDER_ORDER,
  HELD_HALO_RENDER_ORDER,
  HELD_INK_RENDER_ORDER,
  HELD_SIDE_HALO_RENDER_ORDER,
  HELD_SIDE_INK_RENDER_ORDER,
} from "./render-orders.ts";

const HALO_SRGB = 0xffffff;
const INK_SRGB = 0x1e1e1e;
const REFUSED_SRGB = 0xc42b2b;
const INK_HALF_WIDTH_PX = 1;
const HALO_HALF_WIDTH_PX = 2.5;
const SIDE_SRGB = 0x1d63c9;
const SIDE_INK_HALF_WIDTH_PX = 1.5;
const SIDE_HALO_HALF_WIDTH_PX = 3.5;
const SEGMENT_FLOATS = 4;
const VEC4 = 4;
const HELD_GLYPH_OPACITY = 0.85;
const REFUSED_GLYPH_TINT = 0.45;
const ALPHA_FLOOR = 1 / 255;
const QUARTER_TURN = Math.PI / 2;
const QUAD_INDEX = [0, 1, 2, 0, 2, 3];
const SEGMENT_CORNERS = [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1];
const VERTEX_FLOATS = 3;
const TEXEL_FLOATS = 2;
const PIN_LENGTH_PX = 12;
const HOLE_HALF_WIDTH_PX = 6;
const HOLE_DEPTH_PX = 8;
const STROKE_FLOATS = 4;
const PIN_STROKES = Float32Array.of(0, 0, 0, PIN_LENGTH_PX);
const HOLE_STROKES = Float32Array.of(
  -HOLE_HALF_WIDTH_PX,
  0,
  -HOLE_HALF_WIDTH_PX,
  -HOLE_DEPTH_PX,
  -HOLE_HALF_WIDTH_PX,
  -HOLE_DEPTH_PX,
  HOLE_HALF_WIDTH_PX,
  -HOLE_DEPTH_PX,
  HOLE_HALF_WIDTH_PX,
  -HOLE_DEPTH_PX,
  HOLE_HALF_WIDTH_PX,
  0,
);

const TONE_INK: Readonly<Record<GhostTone, number>> = {
  fits: INK_SRGB,
  mates: INK_SRGB,
  refused: REFUSED_SRGB,
};

function loopArea(vertices: Uint16Array, start: number, end: number): number {
  let twice = 0;
  for (let k = start; k < end; k++) {
    const next = k + 1 === end ? start : k + 1;
    twice +=
      (vertices[2 * k] ?? 0) * (vertices[2 * next + 1] ?? 0) -
      (vertices[2 * next] ?? 0) * (vertices[2 * k + 1] ?? 0);
  }
  return twice;
}

export function heldOutline(sprite: PlanSprite): Float32Array {
  const { glyph } = sprite;
  const { loopStarts, vertices } = glyph;
  const sampleLdu = STUD_LDU / (glyph.pixelsPerStud * glyph.samplesPerPixelSide);
  const baseX = glyph.originX * glyph.samplesPerPixelSide * sampleLdu + sprite.shiftX;
  const baseZ = glyph.originZ * glyph.samplesPerPixelSide * sampleLdu + sprite.shiftZ;
  let count = 0;
  for (let loop = 0; loop + 1 < loopStarts.length; loop++) {
    const start = loopStarts[loop] ?? 0;
    const end = loopStarts[loop + 1] ?? 0;
    if (loopArea(vertices, start, end) > 0) count += end - start;
  }
  const out = new Float32Array(count * SEGMENT_FLOATS);
  let at = 0;
  for (let loop = 0; loop + 1 < loopStarts.length; loop++) {
    const start = loopStarts[loop] ?? 0;
    const end = loopStarts[loop + 1] ?? 0;
    if (loopArea(vertices, start, end) <= 0) continue;
    for (let k = start; k < end; k++) {
      const next = k + 1 === end ? start : k + 1;
      out[at] = baseX + (vertices[2 * k] ?? 0) * sampleLdu;
      out[at + 1] = baseZ + (vertices[2 * k + 1] ?? 0) * sampleLdu;
      out[at + 2] = baseX + (vertices[2 * next] ?? 0) * sampleLdu;
      out[at + 3] = baseZ + (vertices[2 * next + 1] ?? 0) * sampleLdu;
      at += SEGMENT_FLOATS;
    }
  }
  return out;
}

function segmentMaterial(
  halfWidthPx: number,
  color: UniformNode<"color", Color>,
  lduPerPx: Node<"float">,
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: DoubleSide,
  });
  const corner = positionGeometry.xz;
  const from = attribute("heldFrom", "vec4");
  const to = attribute("heldTo", "vec4");
  const a = from.xy.add(from.zw.mul(lduPerPx));
  const b = to.xy.add(to.zw.mul(lduPerPx));
  const along = normalize(b.sub(a));
  const across = vec2(along.y.negate(), along.x);
  const half = lduPerPx.mul(halfWidthPx);
  const point = mix(a.sub(along.mul(half)), b.add(along.mul(half)), corner.x).add(
    across.mul(half).mul(corner.y.mul(2).sub(1)),
  );
  material.positionNode = vec3(point.x, 0, point.y);
  material.colorNode = color;
  return material;
}

function glyphMaterial(
  page: AtlasPage,
  tint: UniformNode<"color", Color>,
  tintAmount: Node<"float">,
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    premultipliedAlpha: true,
    depthTest: false,
    depthWrite: false,
    side: DoubleSide,
  });
  const sampled = texture(page.texture, varying(attribute("heldTexel", "vec2").div(page.size)));
  material.colorNode = mix(sampled.rgb.div(max(sampled.a, float(ALPHA_FLOOR))), tint, tintAmount);
  material.opacityNode = sampled.a.mul(HELD_GLYPH_OPACITY);
  return material;
}

function glyphQuad(slot: AtlasSlot): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setIndex(new BufferAttribute(Uint16Array.from(QUAD_INDEX), 1));
  const position = new Float32Array(4 * VERTEX_FLOATS);
  position.set([
    slot.minX,
    0,
    slot.minZ,
    slot.maxX,
    0,
    slot.minZ,
    slot.maxX,
    0,
    slot.maxZ,
    slot.minX,
    0,
    slot.maxZ,
  ]);
  const left = slot.texelX;
  const right = slot.texelX + slot.width;
  const top = slot.texelY;
  const bottom = slot.texelY + slot.depth;
  const texel = new Float32Array(4 * TEXEL_FLOATS);
  texel.set([left, top, right, top, right, bottom, left, bottom]);
  geometry.setAttribute("position", new BufferAttribute(position, VERTEX_FLOATS));
  geometry.setAttribute("heldTexel", new BufferAttribute(texel, TEXEL_FLOATS));
  return geometry;
}

function strokesOf(sides: GhostSideMarks, mark: number): Float32Array {
  return sides.kind[mark] === SIDE_MARK_PIN ? PIN_STROKES : HOLE_STROKES;
}

function markStrokes(sides: GhostSideMarks): number {
  let count = 0;
  for (let mark = 0; mark < sides.count; mark++) {
    count += strokesOf(sides, mark).length / STROKE_FLOATS;
  }
  return count;
}

function strokeGeometry(from: Float32Array, to: Float32Array): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(new BufferAttribute(Uint16Array.from(QUAD_INDEX), 1));
  geometry.setAttribute("position", new Float32BufferAttribute(SEGMENT_CORNERS, VERTEX_FLOATS));
  geometry.setAttribute("heldFrom", new InstancedBufferAttribute(from, VEC4));
  geometry.setAttribute("heldTo", new InstancedBufferAttribute(to, VEC4));
  geometry.instanceCount = from.length / VEC4;
  return geometry;
}

function outlineGeometry(outline: Float32Array): InstancedBufferGeometry {
  const count = outline.length / SEGMENT_FLOATS;
  const from = new Float32Array(count * VEC4);
  const to = new Float32Array(count * VEC4);
  for (let s = 0; s < count; s++) {
    from[s * VEC4] = outline[s * SEGMENT_FLOATS] ?? 0;
    from[s * VEC4 + 1] = outline[s * SEGMENT_FLOATS + 1] ?? 0;
    to[s * VEC4] = outline[s * SEGMENT_FLOATS + 2] ?? 0;
    to[s * VEC4 + 1] = outline[s * SEGMENT_FLOATS + 3] ?? 0;
  }
  return strokeGeometry(from, to);
}

function sideGeometry(sides: GhostSideMarks): InstancedBufferGeometry {
  const count = markStrokes(sides);
  const from = new Float32Array(count * VEC4);
  const to = new Float32Array(count * VEC4);
  let at = 0;
  for (let mark = 0; mark < sides.count; mark++) {
    const x = sides.x[mark] ?? 0;
    const z = sides.z[mark] ?? 0;
    const outX = sides.outwardX[mark] ?? 0;
    const outZ = sides.outwardZ[mark] ?? 0;
    const strokes = strokesOf(sides, mark);
    for (let k = 0; k < strokes.length; k += STROKE_FLOATS) {
      const acrossFrom = strokes[k] ?? 0;
      const outFrom = strokes[k + 1] ?? 0;
      const acrossTo = strokes[k + 2] ?? 0;
      const outTo = strokes[k + 3] ?? 0;
      from[at] = x;
      from[at + 1] = z;
      from[at + 2] = outX * outFrom - outZ * acrossFrom;
      from[at + 3] = outZ * outFrom + outX * acrossFrom;
      to[at] = x;
      to[at + 1] = z;
      to[at + 2] = outX * outTo - outZ * acrossTo;
      to[at + 3] = outZ * outTo + outX * acrossTo;
      at += VEC4;
    }
  }
  return strokeGeometry(from, to);
}

function overlayMesh(
  geometry: BufferGeometry,
  material: MeshBasicNodeMaterial,
  renderOrder: number,
): Mesh {
  const mesh = new Mesh(geometry, material);
  mesh.matrixAutoUpdate = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = renderOrder;
  return mesh;
}

export class HeldGlyph {
  readonly group = new Group();
  private readonly lduPerPxAndTint = uniform(new Vector2(1, 0));
  private readonly ink = uniform(new Color(INK_SRGB));
  private readonly tint = uniform(new Color(REFUSED_SRGB));
  private readonly halo = segmentMaterial(
    HALO_HALF_WIDTH_PX,
    uniform(new Color(HALO_SRGB)),
    this.lduPerPxAndTint.x,
  );
  private readonly inked = segmentMaterial(INK_HALF_WIDTH_PX, this.ink, this.lduPerPxAndTint.x);
  private readonly sideHalo = segmentMaterial(
    SIDE_HALO_HALF_WIDTH_PX,
    uniform(new Color(HALO_SRGB)),
    this.lduPerPxAndTint.x,
  );
  private readonly sideInk = segmentMaterial(
    SIDE_INK_HALF_WIDTH_PX,
    uniform(new Color(SIDE_SRGB)),
    this.lduPerPxAndTint.x,
  );
  private readonly glyphMaterials: Array<MeshBasicNodeMaterial | undefined> = [];
  private readonly pose = new Float64Array(4);
  private posed = false;
  private originX = 0;
  private originZ = 0;

  constructor() {
    this.group.matrixAutoUpdate = false;
    this.group.visible = false;
  }

  get drawn(): boolean {
    return this.group.children.length > 0;
  }

  show(
    slot: AtlasSlot | null,
    page: AtlasPage | null,
    outline: Float32Array,
    sides: GhostSideMarks | null = null,
  ): void {
    this.disposeMeshes();
    if (slot && page) {
      let material = this.glyphMaterials[slot.page];
      if (!material) {
        material = glyphMaterial(page, this.tint, this.lduPerPxAndTint.y);
        this.glyphMaterials[slot.page] = material;
      }
      this.group.add(overlayMesh(glyphQuad(slot), material, HELD_GLYPH_RENDER_ORDER));
    }
    if (outline.length > 0) {
      const geometry = outlineGeometry(outline);
      this.group.add(overlayMesh(geometry, this.halo, HELD_HALO_RENDER_ORDER));
      this.group.add(overlayMesh(geometry, this.inked, HELD_INK_RENDER_ORDER));
      if (sides && sides.count > 0) {
        const marks = sideGeometry(sides);
        this.group.add(overlayMesh(marks, this.sideHalo, HELD_SIDE_HALO_RENDER_ORDER));
        this.group.add(overlayMesh(marks, this.sideInk, HELD_SIDE_INK_RENDER_ORDER));
      }
    }
    this.group.updateMatrixWorld(true);
    this.reveal();
  }

  clear(): void {
    this.disposeMeshes();
    this.reveal();
  }

  unpose(): void {
    this.posed = false;
    this.reveal();
  }

  private disposeMeshes(): void {
    for (const child of this.group.children) {
      if (child instanceof Mesh) child.geometry.dispose();
    }
    this.group.clear();
  }

  setTone(tone: GhostTone | null): void {
    this.ink.value.setHex(tone === null ? INK_SRGB : TONE_INK[tone]);
    this.lduPerPxAndTint.value.y = tone === "refused" ? REFUSED_GLYPH_TINT : 0;
  }

  setScale(lduPerPx: number): void {
    this.lduPerPxAndTint.value.x = lduPerPx;
  }

  place(x: number, yLdu: number, z: number, rot: number): boolean {
    const pose = this.pose;
    if (this.posed && pose[0] === x && pose[1] === yLdu && pose[2] === z && pose[3] === rot) {
      return false;
    }
    pose[0] = x;
    pose[1] = yLdu;
    pose[2] = z;
    pose[3] = rot;
    this.posed = true;
    this.position();
    this.reveal();
    return true;
  }

  rebase(originX: number, originZ: number): void {
    this.originX = originX;
    this.originZ = originZ;
    if (this.posed) this.position();
  }

  private position(): void {
    const pose = this.pose;
    this.group.position.set(
      (pose[0] ?? 0) - this.originX,
      pose[1] ?? 0,
      (pose[2] ?? 0) - this.originZ,
    );
    this.group.rotation.set(0, (pose[3] ?? 0) * QUARTER_TURN, 0);
    this.group.updateMatrix();
    this.group.updateMatrixWorld(true);
  }

  private reveal(): void {
    this.group.visible = this.posed && this.drawn;
  }
}
