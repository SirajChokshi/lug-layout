import { STUD_LDU } from "@brr/math";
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
import {
  GHOST_PART_PLAIN,
  GHOST_PART_REFUSED,
  GHOST_PART_WARNED,
  type GhostTone,
} from "../scene-backend.ts";
import type { AtlasPage, AtlasSlot } from "./glyph-atlas.ts";
import {
  HELD_GLYPH_RENDER_ORDER,
  HELD_HALO_RENDER_ORDER,
  HELD_INK_RENDER_ORDER,
} from "./render-orders.ts";

export const GLYPH_AFFINE_FLOATS = 6;
const AFFINE_XX = 0;
const AFFINE_XZ = 1;
const AFFINE_ZX = 2;
const AFFINE_ZZ = 3;
const AFFINE_TX = 4;
const AFFINE_TZ = 5;
const HALO_SRGB = 0xffffff;
const INK_SRGB = 0x1e1e1e;
const REFUSED_SRGB = 0xc42b2b;
const WARNED_WASH_SRGB = 0xf0b400;
const WARNED_INK_SRGB = 0x9a5b00;
const INK_HALF_WIDTH_PX = 1;
const HALO_HALF_WIDTH_PX = 2.5;
const SEGMENT_FLOATS = 4;
const VEC4 = 4;
const HELD_GLYPH_OPACITY = 0.85;
const REFUSED_GLYPH_TINT = 0.45;
const WARNED_GLYPH_TINT = 0.6;
const ALPHA_FLOOR = 1 / 255;
const QUARTER_TURN = Math.PI / 2;
const QUAD_INDEX = [0, 1, 2, 0, 2, 3];
const QUAD_CORNERS = [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1];
const VERTEX_FLOATS = 3;
const FIRST_CAPACITY = 16;
const GLYPH_ATTRIBUTES = ["ghostBox", "ghostAxes", "ghostAt", "ghostRect", "ghostTint"] as const;
const GLYPH_BOX = 0;
const GLYPH_AXES = 1;
const GLYPH_AT = 2;
const GLYPH_RECT = 3;
const GLYPH_TINT = 4;
const SEGMENT_ATTRIBUTES = ["heldSegment", "heldInk"] as const;
const SEGMENT_AT = 0;
const SEGMENT_INK = 1;

const TONE_INK: Readonly<Record<GhostTone, number>> = {
  fits: INK_SRGB,
  mates: INK_SRGB,
  refused: REFUSED_SRGB,
};

function markColors(
  plainAmount: number,
  refusedSrgb: number,
  refusedAmount: number,
  warnedSrgb: number,
  warnedAmount: number,
): Float32Array {
  const out = new Float32Array((GHOST_PART_WARNED + 1) * VEC4);
  const color = new Color();
  out[GHOST_PART_PLAIN * VEC4 + 3] = plainAmount;
  color.setHex(refusedSrgb).toArray(out, GHOST_PART_REFUSED * VEC4);
  out[GHOST_PART_REFUSED * VEC4 + 3] = refusedAmount;
  color.setHex(warnedSrgb).toArray(out, GHOST_PART_WARNED * VEC4);
  out[GHOST_PART_WARNED * VEC4 + 3] = warnedAmount;
  return out;
}

const MARK_TINTS = markColors(
  0,
  REFUSED_SRGB,
  REFUSED_GLYPH_TINT,
  WARNED_WASH_SRGB,
  WARNED_GLYPH_TINT,
);
const MARK_INKS = markColors(1, REFUSED_SRGB, 0, WARNED_INK_SRGB, 0);

export interface HeldMembers {
  readonly count: number;
  readonly slots: ReadonlyArray<AtlasSlot>;
  readonly outlines: ReadonlyArray<Float32Array>;
  readonly affines: Float32Array;
  readonly marks: Uint8Array;
}

export function quarterTurnAffine(
  x: number,
  z: number,
  rot: number,
  out: Float32Array,
  at: number,
): void {
  const c = Math.round(Math.cos(rot * QUARTER_TURN));
  const s = Math.round(Math.sin(rot * QUARTER_TURN));
  out[at + AFFINE_XX] = c;
  out[at + AFFINE_XZ] = s;
  out[at + AFFINE_ZX] = -s;
  out[at + AFFINE_ZZ] = c;
  out[at + AFFINE_TX] = x;
  out[at + AFFINE_TZ] = z;
}

function linearRgb(srgb: number): Node<"vec3"> {
  const color = new Color(srgb);
  return vec3(color.r, color.g, color.b);
}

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

class InstanceBuffers {
  geometry = new InstancedBufferGeometry();
  readonly data: Float32Array[] = [];
  private capacity = 0;

  constructor(private readonly names: ReadonlyArray<string>) {}

  reserve(count: number): boolean {
    if (count <= this.capacity) return false;
    this.capacity = Math.max(count, 2 * this.capacity, FIRST_CAPACITY);
    this.geometry.dispose();
    const geometry = new InstancedBufferGeometry();
    geometry.setIndex(new BufferAttribute(Uint16Array.from(QUAD_INDEX), 1));
    geometry.setAttribute("position", new Float32BufferAttribute(QUAD_CORNERS, VERTEX_FLOATS));
    this.data.length = 0;
    for (const name of this.names) {
      const values = new Float32Array(this.capacity * VEC4);
      this.data.push(values);
      geometry.setAttribute(name, new InstancedBufferAttribute(values, VEC4));
    }
    this.geometry = geometry;
    return true;
  }

  commit(count: number): void {
    this.geometry.instanceCount = count;
    for (let k = 0; k < this.names.length; k++) {
      const values = this.geometry.getAttribute(this.names[k] ?? "");
      if (values instanceof InstancedBufferAttribute) values.needsUpdate = true;
    }
  }

  dispose(): void {
    this.geometry.dispose();
  }
}

function segmentMaterial(
  halfWidthPx: number,
  color: Node<"vec3">,
  lduPerPx: Node<"float">,
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: DoubleSide,
  });
  const corner = positionGeometry.xz;
  const segment = attribute("heldSegment", "vec4");
  const a = segment.xy;
  const b = segment.zw;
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
  refused: UniformNode<"color", Color>,
  refusedAmount: Node<"float">,
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    premultipliedAlpha: true,
    depthTest: false,
    depthWrite: false,
    side: DoubleSide,
  });
  const corner = positionGeometry.xz;
  const box = attribute("ghostBox", "vec4");
  const axes = attribute("ghostAxes", "vec4");
  const at = attribute("ghostAt", "vec4");
  const rect = attribute("ghostRect", "vec4");
  const tint = varying(attribute("ghostTint", "vec4"));
  const local = mix(box.xy, box.zw, corner);
  material.positionNode = vec3(
    axes.x.mul(local.x).add(axes.y.mul(local.y)).add(at.x),
    0,
    axes.z.mul(local.x).add(axes.w.mul(local.y)).add(at.y),
  );
  const sampled = texture(page.texture, varying(rect.xy.add(corner.mul(rect.zw)).div(page.size)));
  const marked = mix(sampled.rgb.div(max(sampled.a, float(ALPHA_FLOOR))), tint.rgb, tint.a);
  material.colorNode = mix(marked, refused, refusedAmount);
  material.opacityNode = sampled.a.mul(HELD_GLYPH_OPACITY);
  return material;
}

function overlayMesh(
  geometry: InstancedBufferGeometry,
  material: MeshBasicNodeMaterial,
  renderOrder: number,
): Mesh {
  const mesh = new Mesh(geometry, material);
  mesh.matrixAutoUpdate = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = renderOrder;
  mesh.visible = false;
  return mesh;
}

interface PageGlyphs {
  readonly buffers: InstanceBuffers;
  readonly mesh: Mesh;
}

export class HeldGlyph {
  readonly group = new Group();
  private readonly lduPerPxAndTint = uniform(new Vector2(1, 0));
  private readonly ink = uniform(new Color(INK_SRGB));
  private readonly refused = uniform(new Color(REFUSED_SRGB));
  private readonly segments = new InstanceBuffers(SEGMENT_ATTRIBUTES);
  private readonly halo = overlayMesh(
    this.segments.geometry,
    segmentMaterial(HALO_HALF_WIDTH_PX, linearRgb(HALO_SRGB), this.lduPerPxAndTint.x),
    HELD_HALO_RENDER_ORDER,
  );
  private readonly inked = overlayMesh(
    this.segments.geometry,
    segmentMaterial(
      INK_HALF_WIDTH_PX,
      mix(
        varying(attribute("heldInk", "vec4").xyz),
        this.ink,
        varying(attribute("heldInk", "vec4").w),
      ),
      this.lduPerPxAndTint.x,
    ),
    HELD_INK_RENDER_ORDER,
  );
  private readonly pages: Array<PageGlyphs | undefined> = [];
  private perPage = new Uint32Array(1);
  private readonly pose = new Float64Array(4);
  private posed = false;
  private shown = false;
  private originX = 0;
  private originZ = 0;

  constructor() {
    this.group.matrixAutoUpdate = false;
    this.group.visible = false;
  }

  get drawn(): boolean {
    return this.shown;
  }

  show(members: HeldMembers, atlasPages: ReadonlyArray<AtlasPage>): void {
    this.showGlyphs(members, atlasPages);
    this.showOutlines(members);
    this.shown = members.count > 0;
    this.group.updateMatrixWorld(true);
    this.reveal();
  }

  clear(): void {
    for (const page of this.pages) if (page) page.mesh.visible = false;
    this.halo.visible = false;
    this.inked.visible = false;
    this.shown = false;
    this.reveal();
  }

  unpose(): void {
    this.posed = false;
    this.reveal();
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

  private pageGlyphs(page: number, atlasPage: AtlasPage): PageGlyphs {
    const known = this.pages[page];
    if (known) return known;
    const buffers = new InstanceBuffers(GLYPH_ATTRIBUTES);
    buffers.reserve(FIRST_CAPACITY);
    const mesh = overlayMesh(
      buffers.geometry,
      glyphMaterial(atlasPage, this.refused, this.lduPerPxAndTint.y),
      HELD_GLYPH_RENDER_ORDER,
    );
    this.group.add(mesh);
    const made = { buffers, mesh };
    this.pages[page] = made;
    return made;
  }

  private showGlyphs(members: HeldMembers, atlasPages: ReadonlyArray<AtlasPage>): void {
    const { count, slots, affines, marks } = members;
    if (this.perPage.length < atlasPages.length) this.perPage = new Uint32Array(atlasPages.length);
    const perPage = this.perPage;
    perPage.fill(0);
    for (let m = 0; m < count; m++) {
      const slot = slots[m];
      if (slot) perPage[slot.page] = (perPage[slot.page] ?? 0) + 1;
    }
    for (let page = 0; page < atlasPages.length; page++) {
      const atlasPage = atlasPages[page];
      const wanted = perPage[page] ?? 0;
      const known = this.pages[page];
      if (wanted === 0 || !atlasPage) {
        if (known) known.mesh.visible = false;
        continue;
      }
      const { buffers, mesh } = this.pageGlyphs(page, atlasPage);
      if (buffers.reserve(wanted)) mesh.geometry = buffers.geometry;
      perPage[page] = 0;
      mesh.visible = true;
    }
    for (let m = 0; m < count; m++) {
      const slot = slots[m];
      const glyphs = slot ? this.pages[slot.page] : undefined;
      if (!slot || !glyphs) continue;
      const i = perPage[slot.page] ?? 0;
      perPage[slot.page] = i + 1;
      const { data } = glyphs.buffers;
      const box = data[GLYPH_BOX];
      const axes = data[GLYPH_AXES];
      const at = data[GLYPH_AT];
      const rect = data[GLYPH_RECT];
      const tint = data[GLYPH_TINT];
      if (!box || !axes || !at || !rect || !tint) continue;
      const o = i * VEC4;
      const a = m * GLYPH_AFFINE_FLOATS;
      box[o] = slot.minX;
      box[o + 1] = slot.minZ;
      box[o + 2] = slot.maxX;
      box[o + 3] = slot.maxZ;
      axes[o] = affines[a + AFFINE_XX] ?? 0;
      axes[o + 1] = affines[a + AFFINE_XZ] ?? 0;
      axes[o + 2] = affines[a + AFFINE_ZX] ?? 0;
      axes[o + 3] = affines[a + AFFINE_ZZ] ?? 0;
      at[o] = affines[a + AFFINE_TX] ?? 0;
      at[o + 1] = affines[a + AFFINE_TZ] ?? 0;
      rect[o] = slot.texelX;
      rect[o + 1] = slot.texelY;
      rect[o + 2] = slot.width;
      rect[o + 3] = slot.depth;
      const mark = (marks[m] ?? 0) * VEC4;
      for (let k = 0; k < VEC4; k++) tint[o + k] = MARK_TINTS[mark + k] ?? 0;
    }
    for (let page = 0; page < atlasPages.length; page++) {
      const glyphs = this.pages[page];
      if (glyphs?.mesh.visible) glyphs.buffers.commit(perPage[page] ?? 0);
    }
  }

  private showOutlines(members: HeldMembers): void {
    const { count, outlines, affines, marks } = members;
    let total = 0;
    for (let m = 0; m < count; m++) total += (outlines[m]?.length ?? 0) / SEGMENT_FLOATS;
    if (total === 0) {
      this.halo.visible = false;
      this.inked.visible = false;
      return;
    }
    if (this.segments.reserve(total)) {
      this.halo.geometry = this.segments.geometry;
      this.inked.geometry = this.segments.geometry;
    }
    if (!this.halo.parent) this.group.add(this.halo, this.inked);
    const segment = this.segments.data[SEGMENT_AT];
    const ink = this.segments.data[SEGMENT_INK];
    if (!segment || !ink) return;
    let at = 0;
    for (let m = 0; m < count; m++) {
      const outline = outlines[m];
      if (!outline) continue;
      const a = m * GLYPH_AFFINE_FLOATS;
      const xx = affines[a + AFFINE_XX] ?? 0;
      const xz = affines[a + AFFINE_XZ] ?? 0;
      const zx = affines[a + AFFINE_ZX] ?? 0;
      const zz = affines[a + AFFINE_ZZ] ?? 0;
      const tx = affines[a + AFFINE_TX] ?? 0;
      const tz = affines[a + AFFINE_TZ] ?? 0;
      const mark = (marks[m] ?? 0) * VEC4;
      for (let s = 0; s < outline.length; s += SEGMENT_FLOATS) {
        const ax = outline[s] ?? 0;
        const az = outline[s + 1] ?? 0;
        const bx = outline[s + 2] ?? 0;
        const bz = outline[s + 3] ?? 0;
        segment[at] = xx * ax + xz * az + tx;
        segment[at + 1] = zx * ax + zz * az + tz;
        segment[at + 2] = xx * bx + xz * bz + tx;
        segment[at + 3] = zx * bx + zz * bz + tz;
        for (let k = 0; k < VEC4; k++) ink[at + k] = MARK_INKS[mark + k] ?? 0;
        at += SEGMENT_FLOATS;
      }
    }
    this.segments.commit(total);
    this.halo.visible = true;
    this.inked.visible = true;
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
    this.group.visible = this.posed && this.shown;
  }
}
