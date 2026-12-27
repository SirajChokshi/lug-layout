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
  GHOST_PART_LIFTED,
  GHOST_PART_PLAIN,
  GHOST_PART_REFUSED,
  GHOST_PART_WARNED,
  SIDE_MARK_PIN,
  type GhostSideMarks,
  type GhostStreetSide,
  type GhostTone,
} from "../scene-backend.ts";
import {
  ACCENT_SRGB,
  type ContrastColors,
  CUE_INK_SRGB,
  CUE_REFUSED_SRGB,
  CUE_SELECTION_HALO_SRGB,
  CUE_WARNS_SRGB,
} from "../design-tokens.ts";
import type { AtlasPage, AtlasSlot } from "./glyph-atlas.ts";
import { HATCHED, SOLID, hatchKept } from "./hatch.ts";
import { linearColor } from "./plan-decks.ts";
import { PLAN_LDU_PER_PX } from "./plan-scale.ts";
import { QUARTER_TURN_RADIANS, setQuarterTurns } from "./quarter-turn.ts";
import {
  HELD_GLYPH_RENDER_ORDER,
  HELD_HALO_RENDER_ORDER,
  HELD_INK_RENDER_ORDER,
  HELD_SIDE_HALO_RENDER_ORDER,
  HELD_SIDE_INK_RENDER_ORDER,
} from "./render-orders.ts";

export const GLYPH_AFFINE_FLOATS = 6;
const AFFINE_XX = 0;
const AFFINE_XZ = 1;
const AFFINE_ZX = 2;
const AFFINE_ZZ = 3;
const AFFINE_TX = 4;
const AFFINE_TZ = 5;
const WARNED_WASH_SRGB = 0xf0b400;
export const LIFTED_SRGB = 0x901f76;
const INK_HALF_WIDTH_PX = 1;
const HALO_HALF_WIDTH_PX = 2.5;
const SIDE_INK_HALF_WIDTH_PX = 1.5;
const SIDE_HALO_HALF_WIDTH_PX = 3.5;
const PIN_LENGTH_PX = 12;
const HOLE_HALF_WIDTH_PX = 6;
const HOLE_DEPTH_PX = 8;
const STROKE_FLOATS = 4;
const STREET_SHAFT_PX = 18;
const STREET_HEAD_PX = 10;
const STREET_HEAD_HALF_WIDTH_PX = 8;
const STREET_TIP_PX = STREET_SHAFT_PX + STREET_HEAD_PX;
const NO_STREETS: ReadonlyArray<GhostStreetSide> = [];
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
const STREET_ARROW_STROKES = Float32Array.of(
  0,
  0,
  0,
  STREET_TIP_PX,
  STREET_HEAD_HALF_WIDTH_PX,
  STREET_SHAFT_PX,
  0,
  STREET_TIP_PX,
  -STREET_HEAD_HALF_WIDTH_PX,
  STREET_SHAFT_PX,
  0,
  STREET_TIP_PX,
);
const STREET_STROKES_PER_SIDE = STREET_ARROW_STROKES.length / STROKE_FLOATS + 1;
const SEGMENT_FLOATS = 4;
const VEC4 = 4;
const HELD_GLYPH_OPACITY = 0.85;
const REFUSED_GLYPH_TINT = 0.45;
const WARNED_GLYPH_TINT = 0.6;
const LIFTED_GLYPH_TINT = 0.55;
const ALPHA_FLOOR = 1 / 255;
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
const SIDE_ATTRIBUTES = ["sideFrom", "sideTo"] as const;
const SIDE_FROM = 0;
const SIDE_TO = 1;

const UNTONED_INK = new Color(CUE_INK_SRGB);
interface MarkColor {
  readonly mark: number;
  readonly srgb: number;
  readonly amount: number;
}

function markColors(colors: ReadonlyArray<MarkColor>): Float32Array {
  const out = new Float32Array((GHOST_PART_LIFTED + 1) * VEC4);
  const color = new Color();
  for (const { mark, srgb, amount } of colors) {
    color.setHex(srgb).toArray(out, mark * VEC4);
    out[mark * VEC4 + 3] = amount;
  }
  return out;
}

const MARK_TINTS = markColors([
  { mark: GHOST_PART_PLAIN, srgb: 0, amount: 0 },
  { mark: GHOST_PART_REFUSED, srgb: CUE_REFUSED_SRGB, amount: REFUSED_GLYPH_TINT },
  { mark: GHOST_PART_WARNED, srgb: WARNED_WASH_SRGB, amount: WARNED_GLYPH_TINT },
  { mark: GHOST_PART_LIFTED, srgb: LIFTED_SRGB, amount: LIFTED_GLYPH_TINT },
]);
const MARK_INKS = markColors([
  { mark: GHOST_PART_PLAIN, srgb: 0, amount: 1 },
  { mark: GHOST_PART_REFUSED, srgb: CUE_REFUSED_SRGB, amount: 0 },
  { mark: GHOST_PART_WARNED, srgb: CUE_WARNS_SRGB, amount: 0 },
  { mark: GHOST_PART_LIFTED, srgb: LIFTED_SRGB, amount: 1 },
]);

function recolor(
  buffers: InstanceBuffers,
  index: number,
  previous: Float32Array,
  next: Float32Array,
): void {
  const values = buffers.data[index];
  if (!values) return;
  const count = buffers.geometry.instanceCount;
  for (let i = 0; i < count; i++) {
    const at = i * VEC4;
    for (const mark of [GHOST_PART_REFUSED, GHOST_PART_WARNED]) {
      const from = mark * VEC4;
      if (
        values[at] === previous[from] &&
        values[at + 1] === previous[from + 1] &&
        values[at + 2] === previous[from + 2]
      ) {
        values[at] = next[from] ?? 0;
        values[at + 1] = next[from + 1] ?? 0;
        values[at + 2] = next[from + 2] ?? 0;
        break;
      }
    }
  }
  buffers.commit(count);
}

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
  const c = Math.round(Math.cos(rot * QUARTER_TURN_RADIANS));
  const s = Math.round(Math.sin(rot * QUARTER_TURN_RADIANS));
  out[at + AFFINE_XX] = c;
  out[at + AFFINE_XZ] = s;
  out[at + AFFINE_ZX] = -s;
  out[at + AFFINE_ZZ] = c;
  out[at + AFFINE_TX] = x;
  out[at + AFFINE_TZ] = z;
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

function strokeMaterial(
  a: Node<"vec2">,
  b: Node<"vec2">,
  halfWidthPx: number,
  color: Node<"vec3"> | UniformNode<"color", Color>,
  lduPerPx: Node<"float">,
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: DoubleSide,
  });
  const corner = positionGeometry.xz;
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

function segmentMaterial(
  halfWidthPx: number,
  color: Node<"vec3">,
  lduPerPx: Node<"float">,
): MeshBasicNodeMaterial {
  const segment = attribute("heldSegment", "vec4");
  return strokeMaterial(segment.xy, segment.zw, halfWidthPx, color, lduPerPx);
}

function sideMaterial(
  halfWidthPx: number,
  color: Node<"vec3"> | UniformNode<"color", Color>,
  lduPerPx: Node<"float">,
): MeshBasicNodeMaterial {
  const from = attribute("sideFrom", "vec4");
  const to = attribute("sideTo", "vec4");
  return strokeMaterial(
    from.xy.add(from.zw.mul(lduPerPx)),
    to.xy.add(to.zw.mul(lduPerPx)),
    halfWidthPx,
    color,
    lduPerPx,
  );
}

function strokesOf(sides: GhostSideMarks, mark: number): Float32Array {
  return sides.kind[mark] === SIDE_MARK_PIN ? PIN_STROKES : HOLE_STROKES;
}

function sideStrokes(sides: GhostSideMarks | null): number {
  if (!sides) return 0;
  let count = (sides.streets ?? NO_STREETS).length * STREET_STROKES_PER_SIDE;
  for (let mark = 0; mark < sides.count; mark++) {
    count += strokesOf(sides, mark).length / STROKE_FLOATS;
  }
  return count;
}

function writeStrokes(
  from: Float32Array,
  to: Float32Array,
  start: number,
  x: number,
  z: number,
  outX: number,
  outZ: number,
  strokes: Float32Array,
): number {
  let at = start;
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
  return at;
}

function glyphMaterial(
  page: AtlasPage,
  refused: UniformNode<"color", Color>,
  refusedAmount: Node<"float">,
  hatch: Node<"float">,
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
  material.opacityNode = sampled.a.mul(HELD_GLYPH_OPACITY).mul(hatchKept(hatch));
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

function sampleOf(mesh: OverlayMesh, names: ReadonlyArray<string>): Mesh {
  const buffers = new InstanceBuffers(names);
  buffers.reserve(1);
  buffers.commit(1);
  return new Mesh(buffers.geometry, mesh.material);
}

interface PageGlyphs {
  readonly buffers: InstanceBuffers;
  readonly mesh: OverlayMesh;
}

export class HeldGlyph {
  readonly group = new Group();
  private readonly lduPerPxAndTint = uniform(new Vector2(1, 0));
  private readonly ink = uniform(new Color(CUE_INK_SRGB));
  private readonly refused = uniform(new Color(CUE_REFUSED_SRGB));
  private readonly sideColor = uniform(new Color(ACCENT_SRGB));
  private readonly toneInk: Readonly<Record<GhostTone, Color>> = {
    fits: UNTONED_INK,
    mates: UNTONED_INK,
    warns: new Color(CUE_WARNS_SRGB),
    refused: this.refused.value,
  };
  private readonly markTints = MARK_TINTS.slice();
  private readonly markInks = MARK_INKS.slice();
  private tone: GhostTone | null = null;
  private readonly hatch = uniform(SOLID);
  private readonly segments = new InstanceBuffers(SEGMENT_ATTRIBUTES);
  private readonly halo = overlayMesh(
    this.segments.geometry,
    segmentMaterial(
      HALO_HALF_WIDTH_PX,
      linearColor(CUE_SELECTION_HALO_SRGB),
      this.lduPerPxAndTint.x,
    ),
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
  private readonly sides = new InstanceBuffers(SIDE_ATTRIBUTES);
  private readonly sideHalo = overlayMesh(
    this.sides.geometry,
    sideMaterial(
      SIDE_HALO_HALF_WIDTH_PX,
      linearColor(CUE_SELECTION_HALO_SRGB),
      this.lduPerPxAndTint.x,
    ),
    HELD_SIDE_HALO_RENDER_ORDER,
  );
  private readonly sideInk = overlayMesh(
    this.sides.geometry,
    sideMaterial(SIDE_INK_HALF_WIDTH_PX, this.sideColor, this.lduPerPxAndTint.x),
    HELD_SIDE_INK_RENDER_ORDER,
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

  strokeSamples(): ReadonlyArray<Mesh> {
    return [
      sampleOf(this.halo, SEGMENT_ATTRIBUTES),
      sampleOf(this.inked, SEGMENT_ATTRIBUTES),
      sampleOf(this.sideHalo, SIDE_ATTRIBUTES),
      sampleOf(this.sideInk, SIDE_ATTRIBUTES),
    ];
  }

  glyphSample(atlasPage: AtlasPage): Mesh {
    return sampleOf(this.pageGlyphs(0, atlasPage).mesh, GLYPH_ATTRIBUTES);
  }

  get drawn(): boolean {
    return this.shown;
  }

  show(
    members: HeldMembers,
    atlasPages: ReadonlyArray<AtlasPage>,
    sides: GhostSideMarks | null = null,
  ): void {
    this.showGlyphs(members, atlasPages);
    this.showOutlines(members);
    this.showSides(sides);
    this.shown = members.count > 0;
    this.group.updateMatrixWorld(true);
    this.reveal();
  }

  clear(): void {
    for (const page of this.pages) if (page) page.mesh.visible = false;
    this.halo.visible = false;
    this.inked.visible = false;
    this.sideHalo.visible = false;
    this.sideInk.visible = false;
    this.shown = false;
    this.reveal();
  }

  unpose(): void {
    this.posed = false;
    this.reveal();
  }

  setTone(tone: GhostTone | null): void {
    this.tone = tone;
    this.ink.value.copy(tone === null ? UNTONED_INK : this.toneInk[tone]);
    this.lduPerPxAndTint.value.y = tone === "refused" ? REFUSED_GLYPH_TINT : 0;
    this.hatch.value = tone === "refused" ? HATCHED : SOLID;
  }

  setContrastColors(colors: ContrastColors): void {
    const previousTints = this.markTints.slice();
    const previousInks = this.markInks.slice();
    this.sideColor.value.setHex(colors.accent);
    this.refused.value.setHex(colors.refused);
    this.toneInk.warns.setHex(colors.warns);
    this.refused.value.toArray(this.markTints, GHOST_PART_REFUSED * VEC4);
    this.refused.value.toArray(this.markInks, GHOST_PART_REFUSED * VEC4);
    this.toneInk.warns.toArray(this.markInks, GHOST_PART_WARNED * VEC4);
    for (const page of this.pages) {
      if (page) recolor(page.buffers, GLYPH_TINT, previousTints, this.markTints);
    }
    recolor(this.segments, SEGMENT_INK, previousInks, this.markInks);
    this.setTone(this.tone);
  }

  setScale(scale: Float64Array): void {
    this.lduPerPxAndTint.value.x = scale[PLAN_LDU_PER_PX] ?? 0;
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
      glyphMaterial(atlasPage, this.refused, this.lduPerPxAndTint.y, this.hatch),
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
      for (let k = 0; k < VEC4; k++) tint[o + k] = this.markTints[mark + k] ?? 0;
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
        for (let k = 0; k < VEC4; k++) ink[at + k] = this.markInks[mark + k] ?? 0;
        at += SEGMENT_FLOATS;
      }
    }
    this.segments.commit(total);
    this.halo.visible = true;
    this.inked.visible = true;
  }

  private showSides(sides: GhostSideMarks | null): void {
    const total = sideStrokes(sides);
    if (!sides || total === 0) {
      this.sideHalo.visible = false;
      this.sideInk.visible = false;
      return;
    }
    if (this.sides.reserve(total)) {
      this.sideHalo.geometry = this.sides.geometry;
      this.sideInk.geometry = this.sides.geometry;
    }
    if (!this.sideHalo.parent) this.group.add(this.sideHalo, this.sideInk);
    const from = this.sides.data[SIDE_FROM];
    const to = this.sides.data[SIDE_TO];
    if (!from || !to) return;
    let at = 0;
    for (let mark = 0; mark < sides.count; mark++) {
      at = writeStrokes(
        from,
        to,
        at,
        sides.x[mark] ?? 0,
        sides.z[mark] ?? 0,
        sides.outwardX[mark] ?? 0,
        sides.outwardZ[mark] ?? 0,
        strokesOf(sides, mark),
      );
    }
    for (const street of sides.streets ?? NO_STREETS) {
      const { x, z, outwardX, outwardZ, halfLength } = street;
      from[at] = x + outwardZ * halfLength;
      from[at + 1] = z - outwardX * halfLength;
      from[at + 2] = 0;
      from[at + 3] = 0;
      to[at] = x - outwardZ * halfLength;
      to[at + 1] = z + outwardX * halfLength;
      to[at + 2] = 0;
      to[at + 3] = 0;
      at = writeStrokes(from, to, at + VEC4, x, z, outwardX, outwardZ, STREET_ARROW_STROKES);
    }
    this.sides.commit(total);
    this.sideHalo.visible = true;
    this.sideInk.visible = true;
  }

  private position(): void {
    const pose = this.pose;
    this.group.position.set(
      (pose[0] ?? 0) - this.originX,
      pose[1] ?? 0,
      (pose[2] ?? 0) - this.originZ,
    );
    setQuarterTurns(this.group, pose[3] ?? 0);
    this.group.updateMatrix();
    this.group.updateMatrixWorld(true);
  }

  private reveal(): void {
    this.group.visible = this.posed && this.shown;
  }
}
