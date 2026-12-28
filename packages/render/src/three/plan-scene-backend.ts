import { INHERIT_COLOR, type StudPrimitiveAsset } from "@brr/catalog";
import { CHUNK_LDU, STUD_LDU, chunkKey, chunkOf } from "@brr/math";
import { CUE_FITS_SRGB, type ContrastColors } from "../design-tokens.ts";
import { setQuarterTurns } from "./quarter-turn.ts";
import {
  AlwaysDepth,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  InstancedBufferGeometry,
  LineBasicNodeMaterial,
  LineSegments,
  Mesh,
  MeshBasicNodeMaterial,
  Sphere,
  Vector2,
  type Node,
} from "three/webgpu";
import {
  attribute,
  cos,
  float,
  fwidth,
  length,
  max,
  mix,
  positionGeometry,
  round,
  select,
  sin,
  smoothstep,
  uniform,
  varying,
  vec3,
} from "three/tsl";
import {
  PLAN_POSE_FLOATS,
  PLAN_POSE_ROT,
  PLAN_POSE_X,
  PLAN_POSE_Y,
  PLAN_POSE_Z,
  type IPlanSceneBackend,
  type PlanInstances,
  type PlanOwnerTints,
  type PlanPartLines,
  type PlanSprite,
} from "../plan-scene.ts";
import { CUE_INK_SRGB } from "../design-tokens.ts";
import {
  DIMMED_LEVEL_OPACITY,
  GROUND_CENTRELINE_SRGB,
  LevelBand,
  RAISED_TRACK_MIN_LDU,
} from "../plan-track-levels.ts";
import {
  COLOR_CHANNELS,
  GHOST_PART_HIDDEN,
  GHOST_PART_PLAIN,
  INSTANCE_MATRIX_FLOATS,
  type ChunkInstances,
  type EdgeMarker,
  type FitGhostPose,
  type GhostGlyphs,
  type GhostSideMarks,
  type GhostTone,
  type LdrawColor,
  type TrackJoinMarker,
} from "../scene-backend.ts";
import {
  EDGE_STROKES,
  MARKER_COLORS,
  STROKE_RHYTHMS,
  STROKE_SHOWN_THRESHOLD,
  writeStrokeRhythm,
} from "./cue-styles.ts";
import {
  type AtlasPage,
  type AtlasSlot,
  GlyphAtlas,
  reliefDepth,
  glyphSample,
  rimmedGlyphColor,
  type LdrawColorOf,
} from "./glyph-atlas.ts";
import { GLYPH_AFFINE_FLOATS, HeldGlyph, heldOutline, quarterTurnAffine } from "./held-glyph.ts";
import { lowestCorner, PlanLevelParts, type PlanPartMesh } from "./plan-level-parts.ts";
import {
  TrackLevelScale,
  deckFillMaterial,
  deckStrokeMaterial,
  linearColor,
} from "./plan-decks.ts";
import {
  MATRIX4_FLOATS,
  STUD_COLOR_INDEX_SHIFT,
  TRANSLATION_FLOATS,
  studBasisIndexOf,
  type InstancePage,
} from "./instance-page.ts";
import { strokeShown } from "./overlay-slots.ts";
import {
  PLAN_CENTRE_X,
  PLAN_CENTRE_Z,
  PLAN_LDU_PER_PX,
  PLAN_REACH,
  PLAN_STUD_PITCH_PX,
} from "./plan-scale.ts";
import { tintColor, tintedNode, writeTint } from "./plan-tint.ts";
import { PlanTrackJoins } from "./plan-track-joins.ts";
import {
  PLAN_DECK_FILL_RENDER_ORDER,
  PLAN_DECK_HALO_RENDER_ORDER,
  PLAN_DECK_INK_RENDER_ORDER,
  PLAN_MARKER_RENDER_ORDER,
  PLAN_TRACK_LINE_RENDER_ORDER,
} from "./render-orders.ts";
import { OPAQUE_ALPHA } from "./plastic-materials.ts";
import { STUD_BASIS_FLOATS, type StudBasisTable } from "./stud-basis-table.ts";

export interface PlanSceneSource {
  readonly ldrawColor: LdrawColorOf;
  paletteColor(index: number): LdrawColor;
  linearColors(): Float32Array;
  colorAlphas(): Uint8Array;
  studBases(): StudBasisTable;
  partMesh(part: number): PlanPartMesh | null;
  levelBandChanged(band: LevelBand): void;
  ownerWaits(owner: number, parts: Uint32Array, from: number, to: number): boolean;
  laidWaits(key: number, page: InstancePage, n: number): boolean;
  changed(): void;
  heldChanged(): void;
}

const DIMMED_RENDER_ORDER = 1.54;
const LOWER_DIMMED_RENDER_ORDER = -0.25;

const ACTIVE_LEVEL = 0;
const LOWER_LEVEL = 1;
const UPPER_LEVEL = 2;
type LevelPaint = typeof ACTIVE_LEVEL | typeof LOWER_LEVEL | typeof UPPER_LEVEL;
const LEVEL_PAINTS: ReadonlyArray<LevelPaint> = [ACTIVE_LEVEL, LOWER_LEVEL, UPPER_LEVEL];
const ONLY_ACTIVE_LEVEL: ReadonlyArray<LevelPaint> = [ACTIVE_LEVEL];

function dimmedOrder(paint: LevelPaint, activeOrder: number): number {
  switch (paint) {
    case ACTIVE_LEVEL:
      return activeOrder;
    case LOWER_LEVEL:
      return LOWER_DIMMED_RENDER_ORDER;
    case UPPER_LEVEL:
      return DIMMED_RENDER_ORDER;
    default: {
      const unhandled: never = paint;
      throw new Error(`unhandled level paint ${String(unhandled)}`);
    }
  }
}

const BATCH_CHUNKS = 8;
const BATCH_LDU = BATCH_CHUNKS * CHUNK_LDU;
const DOTS_OUTSIDE_BATCH_LDU = CHUNK_LDU;
const QUARTER_TURN = Math.PI / 2;
const QUAD_POSITIONS = [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1];
const QUAD_INDEX = [0, 1, 2, 0, 2, 3];
const VEC4 = 4;
const LINE_VERTEX_FLOATS = 3;
const ALPHA_FLOOR = 1 / 255;
const SOLID_ALPHA = 0.995;
const OUTLINE_MIN_PITCH_PX = 2;
const DETAIL_MIN_PITCH_PX = 6;
const NO_DETAIL = 0;
const OUTLINES = 1;
const FULL_DETAIL = 2;
const DOT_RING_INNER = 0.7;
const LEAST_MARKER_PX = 3;
const DOT_RING_SHADE = 0.6;
const SPRITE_RENDER_ORDER = 0;
const SOFT_GLYPH_RENDER_ORDER = 0.5;
const STAND_IN_FLAT_LDU = 8;
const STAND_IN_CLEARANCE_LDU = 4;
const DECK_OVER_STUDS_LDU = 4.5;
const DOT_RENDER_ORDER = 1;
const OUTLINE_COLOR = 0x262626;
const DECK_HALO_COLOR = 0xffffff;
const DECK_HALO_EXTRA_PX = 2;
const SEGMENT_FLOATS = 4;
const RGB = 3;
const COLUMN_Y_X = 4;
const COLUMN_Y_Y = 5;
const COLUMN_Y_Z = 6;
const NO_GHOST_SPRITES: NonNullable<GhostGlyphs["sprites"]> = [];
const MATRIX_XX = 0;
const MATRIX_XZ = 2;
const MATRIX_TX = 3;
const MATRIX_ZX = 8;
const MATRIX_ZZ = 10;
const MATRIX_TZ = 11;

interface StudShape {
  readonly top: number;
  readonly radius: number;
}

class Bounds {
  minX = Number.POSITIVE_INFINITY;
  minY = Number.POSITIVE_INFINITY;
  minZ = Number.POSITIVE_INFINITY;
  maxX = Number.NEGATIVE_INFINITY;
  maxY = Number.NEGATIVE_INFINITY;
  maxZ = Number.NEGATIVE_INFINITY;

  add(x: number, y: number, z: number): void {
    this.minX = Math.min(this.minX, x);
    this.minY = Math.min(this.minY, y);
    this.minZ = Math.min(this.minZ, z);
    this.maxX = Math.max(this.maxX, x);
    this.maxY = Math.max(this.maxY, y);
    this.maxZ = Math.max(this.maxZ, z);
  }

  addPoints(positions: Float32Array): void {
    for (let v = 0; v < positions.length; v += LINE_VERTEX_FLOATS) {
      this.add(positions[v] ?? 0, positions[v + 1] ?? 0, positions[v + 2] ?? 0);
    }
  }

  sphereOf(geometry: BufferGeometry): void {
    const sphere = (geometry.boundingSphere ??= new Sphere());
    sphere.center.set(
      (this.minX + this.maxX) / 2,
      (this.minY + this.maxY) / 2,
      (this.minZ + this.maxZ) / 2,
    );
    sphere.radius =
      Math.hypot(this.maxX - this.minX, this.maxY - this.minY, this.maxZ - this.minZ) / 2;
  }
}

function boundPoints(geometry: BufferGeometry, positions: Float32Array): void {
  const bounds = new Bounds();
  bounds.addPoints(positions);
  bounds.sphereOf(geometry);
}

function lineGeometry(positions: Float32Array, colors: Float32Array | null): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, LINE_VERTEX_FLOATS));
  if (colors) geometry.setAttribute("color", new BufferAttribute(colors, RGB));
  boundPoints(geometry, positions);
  return geometry;
}

function instancedQuad(
  count: number,
  attributes: Readonly<Record<string, Float32Array>>,
): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(new BufferAttribute(Uint16Array.from(QUAD_INDEX), 1));
  geometry.setAttribute("position", new Float32BufferAttribute(QUAD_POSITIONS, 3));
  for (const [name, values] of Object.entries(attributes)) {
    geometry.setAttribute(name, new InstancedBufferAttribute(values, VEC4));
  }
  geometry.instanceCount = count;
  return geometry;
}

type GlyphPass = "solid" | "soft" | "dimmed" | "flat";

function atlasGlyphMaterial(
  page: AtlasPage,
  rect: Node<"vec4">,
  paint: (fill: Node<"vec3">) => Node<"vec3">,
  upright: Node<"float">,
  pass: GlyphPass,
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: pass !== "dimmed",
    side: DoubleSide,
    forceSinglePass: true,
    alphaTest: ALPHA_FLOOR / 2,
  });
  const texel = varying(rect.xy.add(positionGeometry.xz.mul(rect.zw)).div(page.size));
  const sampled = glyphSample(page, texel, varying(rect));
  if (pass === "solid") material.maskNode = sampled.a.greaterThanEqual(SOLID_ALPHA);
  if (pass === "soft") material.maskNode = sampled.a.lessThan(SOLID_ALPHA);
  material.colorNode = rimmedGlyphColor(
    page,
    texel,
    paint(sampled.rgb.div(max(sampled.a, float(ALPHA_FLOOR)))),
    sampled.a,
    CUE_INK_SRGB,
  );
  material.opacityNode = pass === "dimmed" ? sampled.a.mul(DIMMED_LEVEL_OPACITY) : sampled.a;
  if (pass !== "flat") material.depthNode = reliefDepth(page, texel, upright);
  return material;
}

function spriteMaterial(page: AtlasPage, pass: GlyphPass): MeshBasicNodeMaterial {
  const tint = varying(attribute("spriteTint", "vec4"));
  const material = atlasGlyphMaterial(
    page,
    attribute("spriteRect", "vec4"),
    (fill) => tintedNode(fill, tint),
    float(1),
    pass,
  );
  const box = attribute("spriteBox", "vec4");
  const pose = attribute("spritePose", "vec4");
  const local = mix(box.xy, box.zw, positionGeometry.xz);
  const turn = pose.w.mul(QUARTER_TURN);
  const c = round(cos(turn));
  const s = round(sin(turn));
  material.positionNode = vec3(
    pose.x.add(c.mul(local.x)).add(s.mul(local.y)),
    pose.z,
    pose.y.sub(s.mul(local.x)).add(c.mul(local.y)),
  );
  return material;
}

function paintedSprite(sprite: PlanSprite): PlanSprite {
  const colors = new Uint32Array(sprite.glyph.colors.length).fill(INHERIT_COLOR);
  return { ...sprite, glyph: { ...sprite.glyph, colors } };
}

function partGlyphMaterial(page: AtlasPage, pass: GlyphPass): MeshBasicNodeMaterial {
  const at = attribute("partAt", "vec4");
  const material = atlasGlyphMaterial(
    page,
    attribute("partRect", "vec4"),
    (fill) => fill,
    varying(at.w),
    pass,
  );
  const box = attribute("partBox", "vec4");
  const axes = attribute("partAxes", "vec4");
  const local = mix(box.xy, box.zw, positionGeometry.xz);
  material.positionNode = vec3(
    axes.x.mul(local.x).add(axes.y.mul(local.y)).add(at.x),
    at.y,
    axes.z.mul(local.x).add(axes.w.mul(local.y)).add(at.z),
  );
  return material;
}

function dotMaterial(dimmed = false): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: BackSide,
    alphaTest: ALPHA_FLOOR / 2,
  });
  const corner = positionGeometry.xz;
  const centre = attribute("dotCentre", "vec4");
  const offset = corner.mul(2).sub(1);
  material.positionNode = vec3(
    centre.x.add(offset.x.mul(centre.w)),
    centre.y,
    centre.z.add(offset.y.mul(centre.w)),
  );
  const fromCentre = length(varying(offset));
  const edge = fwidth(fromCentre);
  const ring = smoothstep(float(DOT_RING_INNER).sub(edge), float(DOT_RING_INNER), fromCentre);
  const dot = varying(attribute("dotColor", "vec4"));
  const shade = dot.rgb;
  material.colorNode = mix(shade, shade.mul(DOT_RING_SHADE), ring);
  const shown = float(1)
    .sub(smoothstep(float(1).sub(edge), float(1), fromCentre))
    .mul(dot.a);
  material.opacityNode = dimmed ? shown.mul(DIMMED_LEVEL_OPACITY) : shown;
  return material;
}

function markerMaterial(lduPerPx: Node<"float">): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    side: BackSide,
    transparent: true,
    alphaTest: STROKE_SHOWN_THRESHOLD,
  });
  const corner = positionGeometry.xz;
  const box = attribute("markerBox", "vec4");
  const color = attribute("markerColor", "vec4");
  const rhythm = attribute("markerRhythm", "vec4");
  const leastHalf = lduPerPx.mul(LEAST_MARKER_PX / 2);
  const halfX = max(box.z.sub(box.x).mul(0.5), leastHalf);
  const halfZ = max(box.w.sub(box.y).mul(0.5), leastHalf);
  const centreX = box.x.add(box.z).mul(0.5);
  const centreZ = box.y.add(box.w).mul(0.5);
  const x = centreX.add(corner.x.mul(2).sub(1).mul(halfX));
  const z = centreZ.add(corner.y.mul(2).sub(1).mul(halfZ));
  material.positionNode = vec3(x, color.w, z);
  material.colorNode = varying(color.rgb);
  const lengthwise = select(box.z.sub(box.x).greaterThanEqual(box.w.sub(box.y)), x, z);
  material.opacityNode = strokeShown(varying(lengthwise), varying(rhythm));
  return material;
}

function detailAt(scale: Float64Array): number {
  const studPitchPx = scale[PLAN_STUD_PITCH_PX] ?? 0;
  if (studPitchPx >= DETAIL_MIN_PITCH_PX) return FULL_DETAIL;
  return studPitchPx >= OUTLINE_MIN_PITCH_PX ? OUTLINES : NO_DETAIL;
}

function studShapeOf(primitive: StudPrimitiveAsset): StudShape {
  const { positions } = primitive.mesh;
  let top = 0;
  let radius = 0;
  for (let v = 0; v < positions.length; v += 3) {
    top = Math.max(top, positions[v + 1] ?? 0);
    radius = Math.max(radius, Math.hypot(positions[v] ?? 0, positions[v + 2] ?? 0));
  }
  return { top, radius };
}

function uprightStud(page: InstancePage, stud: number, columns: Float32Array): boolean {
  const basis = studBasisIndexOf(page.studBasisAndColorIndex[stud] ?? 0) * STUD_BASIS_FLOATS;
  return (
    columns[basis + COLUMN_Y_X] === 0 &&
    columns[basis + COLUMN_Y_Z] === 0 &&
    (columns[basis + COLUMN_Y_Y] ?? 0) > 0
  );
}

function placeSegments(
  page: InstancePage,
  part: number,
  y: number,
  segments: Float32Array,
  batch: PlanBatch,
  out: Float32Array,
  at: number,
): number {
  const offsetX = page.originX - batch.originX;
  const offsetZ = page.originZ - batch.originZ;
  const m = part * MATRIX4_FLOATS;
  const e = page.matrices;
  for (let s = 0; s < segments.length; s += 2) {
    const x = segments[s] ?? 0;
    const z = segments[s + 1] ?? 0;
    out[at++] =
      offsetX + (e[m] ?? 0) * x + (e[m + 4] ?? 0) * y + (e[m + 8] ?? 0) * z + (e[m + 12] ?? 0);
    out[at++] = (e[m + 1] ?? 0) * x + (e[m + 5] ?? 0) * y + (e[m + 9] ?? 0) * z + (e[m + 13] ?? 0);
    out[at++] =
      offsetZ + (e[m + 2] ?? 0) * x + (e[m + 6] ?? 0) * y + (e[m + 10] ?? 0) * z + (e[m + 14] ?? 0);
  }
  return at;
}

function placedFloats(segments: Float32Array): number {
  return (segments.length / 2) * LINE_VERTEX_FLOATS;
}

function holdsOrigin(batch: PlanBatch, originX: number, originZ: number): boolean {
  return (
    originX >= batch.originX &&
    originX < batch.originX + BATCH_LDU &&
    originZ >= batch.originZ &&
    originZ < batch.originZ + BATCH_LDU
  );
}

function inView(batch: PlanBatch, scale: Float64Array): boolean {
  const x = (scale[PLAN_CENTRE_X] ?? 0) - batch.originX;
  const z = (scale[PLAN_CENTRE_Z] ?? 0) - batch.originZ;
  const outsideX = Math.max(-x, x - BATCH_LDU, 0);
  const outsideZ = Math.max(-z, z - BATCH_LDU, 0);
  const reach = (scale[PLAN_REACH] ?? 0) + DOTS_OUTSIDE_BATCH_LDU;
  return outsideX * outsideX + outsideZ * outsideZ <= reach * reach;
}

function bottomAt(page: InstancePage, part: number, bottomY: number, x: number, z: number): number {
  const m = part * MATRIX4_FLOATS;
  const e = page.matrices;
  return (e[m + 1] ?? 0) * x + (e[m + 5] ?? 0) * bottomY + (e[m + 9] ?? 0) * z + (e[m + 13] ?? 0);
}

function raisedPart(page: InstancePage, part: number, lines: PlanPartLines): boolean {
  const { centre, bottomY } = lines;
  for (let s = 0; s < centre.length; s += 2) {
    const height = bottomAt(page, part, bottomY, centre[s] ?? 0, centre[s + 1] ?? 0);
    if (height >= RAISED_TRACK_MIN_LDU) return true;
  }
  return false;
}

function mirrored(page: InstancePage, part: number): boolean {
  const m = part * MATRIX4_FLOATS;
  const e = page.matrices;
  return (e[m] ?? 0) * (e[m + 10] ?? 0) - (e[m + 8] ?? 0) * (e[m + 2] ?? 0) < 0;
}

function deckY({ topY, bottomY }: PlanPartLines): number {
  return Math.min(bottomY + DECK_OVER_STUDS_LDU, (topY + bottomY) / 2);
}

interface MarkerTile {
  readonly mesh: Mesh;
  readonly geometry: InstancedBufferGeometry;
  readonly bounds: Bounds;
  readonly markers: ReadonlyArray<EdgeMarker>;
}

function holdsMarkers(
  held: ReadonlyArray<EdgeMarker>,
  markers: ReadonlyArray<EdgeMarker>,
  tile: ReadonlyArray<number>,
): boolean {
  if (held.length !== tile.length) return false;
  for (let m = 0; m < tile.length; m++) {
    const a = held[m];
    const b = markers[tile[m] ?? -1];
    if (a === b) continue;
    if (
      !a ||
      !b ||
      a.kind !== b.kind ||
      a.box.minX !== b.box.minX ||
      a.box.minZ !== b.box.minZ ||
      a.box.maxX !== b.box.maxX ||
      a.box.maxY !== b.box.maxY ||
      a.box.maxZ !== b.box.maxZ
    )
      return false;
  }
  return true;
}

function padTile(tile: MarkerTile, margin: number): void {
  tile.bounds.sphereOf(tile.geometry);
  const sphere = tile.geometry.boundingSphere;
  if (sphere) sphere.radius += margin;
}

function disposeMesh(mesh: Mesh): void {
  mesh.geometry.dispose();
  mesh.dispose();
  mesh.removeFromParent();
}

class PlanBatch {
  readonly group = new Group();
  readonly standIn = new Group();
  readonly placements = new Map<number, PlanInstances>();
  readonly parts = new Map<number, InstancePage>();
  dirty = false;
  undotted = false;
  standInStale = true;
  standInWaits = false;
  standInShown = 0;
  readonly standInLayers: StandInLayer[] = [];
  indexedOwners: ReadonlyArray<number> = [];
  indexedParts: ReadonlyArray<number> = [];

  constructor(
    readonly key: number,
    readonly originX: number,
    readonly originZ: number,
  ) {
    this.group.matrixAutoUpdate = false;
    this.standIn.matrixAutoUpdate = false;
  }

  get empty(): boolean {
    return this.placements.size === 0 && this.parts.size === 0;
  }
}

function strokeMesh(
  geometry: InstancedBufferGeometry,
  material: MeshBasicNodeMaterial,
  renderOrder: number,
): Mesh {
  const mesh = new Mesh(geometry, material);
  mesh.matrixAutoUpdate = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = renderOrder;
  return mesh;
}

const NO_BATCHES: ReadonlySet<PlanBatch> = new Set();

interface StandInLayer {
  readonly mesh: Mesh;
  readonly box: BufferAttribute;
  readonly full: Float32Array;
  readonly count: number;
  readonly waits: (slot: number) => boolean;
}

function standInLayer(
  mesh: Mesh,
  name: string,
  full: Float32Array,
  count: number,
  waits: (slot: number) => boolean,
): StandInLayer {
  const box = mesh.geometry.getAttribute(name);
  if (!(box instanceof BufferAttribute)) throw new Error(`stand-in layer has no ${name}`);
  return { mesh, box, full: full.slice(), count, waits };
}

function disposeChildren(group: Group): void {
  for (const child of group.children) {
    if (child instanceof InstancedMesh) {
      child.dispose();
      continue;
    }
    if (child instanceof Mesh || child instanceof LineSegments) child.geometry.dispose();
    child.dispose();
  }
  group.clear();
}
const NO_PARTS: ReadonlyArray<number> = [];
const NO_OUTLINE = new Float32Array(0);
const SPAN_FLOATS = 6;
const STUD_REACH_LDU = 4;

function studCellKey(x: number, z: number): string {
  return `${x},${z}`;
}

function partSpan(
  e: Float32Array,
  m: number,
  mesh: PlanPartMesh,
  out: Float32Array,
  o: number,
): void {
  const xx = e[m] ?? 0;
  const xy = e[m + 4] ?? 0;
  const xz = e[m + 8] ?? 0;
  const zx = e[m + 2] ?? 0;
  const zy = e[m + 6] ?? 0;
  const zz = e[m + 10] ?? 0;
  const tx = e[m + 12] ?? 0;
  const tz = e[m + 14] ?? 0;
  out[o] =
    tx +
    xx * (xx < 0 ? mesh.maxX : mesh.minX) +
    xy * (xy < 0 ? mesh.maxY : mesh.minY) +
    xz * (xz < 0 ? mesh.maxZ : mesh.minZ);
  out[o + 3] =
    tx +
    xx * (xx < 0 ? mesh.minX : mesh.maxX) +
    xy * (xy < 0 ? mesh.minY : mesh.maxY) +
    xz * (xz < 0 ? mesh.minZ : mesh.maxZ);
  out[o + 1] =
    tz +
    zx * (zx < 0 ? mesh.maxX : mesh.minX) +
    zy * (zy < 0 ? mesh.maxY : mesh.minY) +
    zz * (zz < 0 ? mesh.maxZ : mesh.minZ);
  out[o + 4] =
    tz +
    zx * (zx < 0 ? mesh.minX : mesh.maxX) +
    zy * (zy < 0 ? mesh.minY : mesh.maxY) +
    zz * (zz < 0 ? mesh.minZ : mesh.maxZ);
  const low = lowestCorner(e, m, mesh);
  const ay = e[m + 5] ?? 0;
  const ax = e[m + 1] ?? 0;
  const az = e[m + 9] ?? 0;
  out[o + 2] = low;
  out[o + 5] =
    low +
    Math.abs(ax) * (mesh.maxX - mesh.minX) +
    Math.abs(ay) * (mesh.maxY - mesh.minY) +
    Math.abs(az) * (mesh.maxZ - mesh.minZ);
}

export class PlanSceneBackend implements IPlanSceneBackend {
  readonly root = new Group();
  readonly standIns = new Group();
  private readonly atlas = new GlyphAtlas();
  private readonly slots: Array<AtlasSlot | null | undefined> = [];
  private readonly unpacked: Array<readonly [number, PlanSprite]> = [];
  private readonly spriteMaterials: MeshBasicNodeMaterial[] = [];
  private readonly softSpriteMaterials: MeshBasicNodeMaterial[] = [];
  private readonly partGlyphMaterials: MeshBasicNodeMaterial[] = [];
  private readonly softPartGlyphMaterials: MeshBasicNodeMaterial[] = [];
  private readonly standInSpriteMaterials: MeshBasicNodeMaterial[] = [];
  private readonly standInPartMaterials: MeshBasicNodeMaterial[] = [];
  private readonly dots = dotMaterial();
  readonly dotSample = new Mesh(
    instancedQuad(1, { dotCentre: new Float32Array(VEC4), dotColor: new Float32Array(VEC4) }),
    this.dots,
  );
  private readonly dimmedDots = dotMaterial(true);
  private readonly outlines = new LineBasicNodeMaterial({
    color: OUTLINE_COLOR,
    transparent: true,
    depthWrite: false,
  });
  private readonly dimmedOutlines = new LineBasicNodeMaterial({
    color: OUTLINE_COLOR,
    transparent: true,
    opacity: DIMMED_LEVEL_OPACITY,
    depthWrite: false,
  });
  private readonly centrelines = new LineBasicNodeMaterial({
    color: GROUND_CENTRELINE_SRGB,
    transparent: true,
    depthFunc: AlwaysDepth,
  });
  private readonly dimmedCentrelines = new LineBasicNodeMaterial({
    color: GROUND_CENTRELINE_SRGB,
    transparent: true,
    opacity: DIMMED_LEVEL_OPACITY,
    depthFunc: AlwaysDepth,
  });
  private readonly raisedCentrelines = new LineBasicNodeMaterial({
    vertexColors: true,
    transparent: true,
    depthFunc: AlwaysDepth,
  });
  private readonly dimmedRaisedCentrelines = new LineBasicNodeMaterial({
    vertexColors: true,
    transparent: true,
    opacity: DIMMED_LEVEL_OPACITY,
    depthFunc: AlwaysDepth,
  });
  private readonly band = new LevelBand();
  private readonly studDimCache = new Map<InstancePage, Uint8Array | null>();
  private readonly levelGlyphs = new Map<number, PlanSprite>();
  private readonly levelParts = new PlanLevelParts();
  private readonly dimmedPartGlyphMaterials: MeshBasicNodeMaterial[] = [];
  private readonly lduPerPx = uniform(new Vector2(1, 0));
  private readonly levels = new TrackLevelScale();
  private ownerTints: PlanOwnerTints | null = null;
  private readonly deckFill = deckFillMaterial();
  private readonly dimmedDeckFill = deckFillMaterial(DIMMED_LEVEL_OPACITY);
  private readonly deckHalo = deckStrokeMaterial(
    DECK_HALO_EXTRA_PX,
    linearColor(DECK_HALO_COLOR),
    this.lduPerPx.x,
  );
  private readonly deckInk = deckStrokeMaterial(0, null, this.lduPerPx.x);
  private readonly dimmedDeckHalo = deckStrokeMaterial(
    DECK_HALO_EXTRA_PX,
    linearColor(DECK_HALO_COLOR),
    this.lduPerPx.x,
    DIMMED_LEVEL_OPACITY,
  );
  private readonly dimmedDeckInk = deckStrokeMaterial(
    0,
    null,
    this.lduPerPx.x,
    DIMMED_LEVEL_OPACITY,
  );
  private readonly partLines: Array<PlanPartLines | undefined> = [];
  private studShapes: ReadonlyArray<StudShape> = [];
  private readonly batches = new Map<number, PlanBatch>();
  private readonly openedOwners = new Map<number, number>();
  private readonly placementBatch = new Map<number, PlanBatch>();
  private readonly partBatch = new Map<number, PlanBatch>();
  private readonly dirty: PlanBatch[] = [];
  private readonly undotted: PlanBatch[] = [];
  private readonly waitingBatches: PlanBatch[] = [];
  private readonly ownerStandIns = new Map<number, PlanBatch>();
  private readonly partStandIns = new Map<number, Set<PlanBatch>>();
  private filling: Group | null = null;
  private readonly overlays = new Group();
  private readonly markerGroup = new Group();
  private readonly worldMarkerGroup = new Group();
  private markerTiles = new Map<number, MarkerTile>();
  private worldMarkers: MarkerTile | null = null;
  private worldMarkersStale = false;
  private markerPaddingScale = -1;
  private readonly trackJoins = new PlanTrackJoins();
  private readonly markerLduPerPx = uniform(new Vector2(1, 0));
  private readonly markerSurface = markerMaterial(this.markerLduPerPx.x);
  private markerAnchorX = 0;
  private markerAnchorZ = 0;
  private renderOriginX = 0;
  private renderOriginZ = 0;
  private detail = NO_DETAIL;
  private readonly dotColor = new Color();
  private readonly heldOutlines: Array<Float32Array | undefined> = [];
  private readonly partSlots: Array<AtlasSlot | null | undefined> = [];
  private readonly partSprites: Array<PlanSprite | undefined> = [];
  private readonly laidSlots: Array<Map<number, AtlasSlot | null> | undefined> = [];
  private readonly paintedLaidSlots: Array<Map<number, AtlasSlot | null> | undefined> = [];
  private paintColors: ReadonlySet<number> = new Set();
  private readonly partOutlines: Array<Float32Array | undefined> = [];
  private readonly unpackedParts: Array<readonly [number, PlanSprite, Float32Array]> = [];
  private readonly held = new HeldGlyph();
  private readonly fitHeld = fitHeldOutline();
  private heldSprite: number | null = null;
  private heldModel: ChunkInstances | null = null;
  private heldGlyphs: GhostGlyphs | null = null;
  private heldSides: GhostSideMarks | null = null;
  private heldStale = false;
  private heldComplete = false;
  private readonly memberSlots: AtlasSlot[] = [];
  private readonly memberOutlines: Float32Array[] = [];
  private memberAffines = new Float32Array(0);
  private memberMarks = new Uint8Array(0);
  private memberCount = 0;
  private membersComplete = true;

  constructor(private readonly source: PlanSceneSource) {
    this.root.matrixAutoUpdate = false;
    this.root.visible = false;
    this.standIns.matrixAutoUpdate = false;
    this.standIns.visible = false;
    this.markerGroup.matrixAutoUpdate = false;
    this.markerGroup.visible = false;
    this.worldMarkerGroup.matrixAutoUpdate = false;
    this.worldMarkerGroup.visible = false;
    this.overlays.matrixAutoUpdate = false;
    this.overlays.add(
      this.markerGroup,
      this.worldMarkerGroup,
      this.trackJoins.group,
      this.held.group,
      this.fitHeld,
    );
    this.root.add(this.overlays);
  }

  showOverlays(shown: boolean): void {
    if (shown === this.overlays.visible) return;
    this.overlays.visible = shown;
    this.source.changed();
  }

  hold(sprite: number | null, sides: GhostSideMarks | null = null): void {
    this.heldSprite = sprite;
    this.heldModel = null;
    this.heldGlyphs = null;
    this.heldSides = sides;
    this.restartHeld();
  }

  markHeld(sides: GhostSideMarks): void {
    this.heldSides = sides;
    this.heldStale = true;
    this.source.heldChanged();
  }

  holdGlyphs(model: ChunkInstances, glyphs: GhostGlyphs): void {
    this.heldSprite = null;
    this.heldModel = model;
    this.heldGlyphs = glyphs;
    this.heldSides = null;
    this.restartHeld();
  }

  private restartHeld(): void {
    this.held.unpose();
    this.heldStale = true;
    this.heldComplete = false;
    this.held.clear();
    this.source.heldChanged();
  }

  placeHeld(x: number, yLdu: number, z: number, rot: number): void {
    if (this.held.place(x, yLdu, z, rot)) this.source.heldChanged();
  }

  placeFitHeld(fit: FitGhostPose | null, bounds: Float64Array): void {
    const group = this.fitHeld;
    if (!fit) {
      if (group.visible) {
        group.visible = false;
        this.source.changed();
      }
      return;
    }
    const x0 = bounds[0] ?? 0;
    const z0 = bounds[2] ?? 0;
    const x1 = bounds[3] ?? 0;
    const z1 = bounds[5] ?? 0;
    const outline = group.children[0];
    if (outline) {
      outline.position.set((x0 + x1) / 2, 0, (z0 + z1) / 2);
      outline.scale.set(x1 - x0, 1, z1 - z0);
      outline.updateMatrix();
    }
    group.position.set(
      fit.x - this.renderOriginX,
      fit.yLdu + FIT_HELD_LIFT_LDU,
      fit.z - this.renderOriginZ,
    );
    setQuarterTurns(group, fit.rot);
    group.updateMatrix();
    group.updateMatrixWorld(true);
    group.visible = true;
    this.source.changed();
  }

  setContrastColors(colors: ContrastColors): void {
    this.held.setContrastColors(colors);
    const outline = this.fitHeld.children[0];
    if (outline instanceof LineSegments && outline.material instanceof LineBasicNodeMaterial) {
      outline.material.color.setHex(colors.fits);
    }
  }

  setHeldTone(tone: GhostTone | null): void {
    this.held.setTone(tone);
    this.source.heldChanged();
  }

  heldStrokeSamples(): ReadonlyArray<Mesh | LineSegments> {
    const fit = this.fitHeld.children[0];
    const strokes: Array<Mesh | LineSegments> = [...this.held.strokeSamples()];
    if (fit instanceof LineSegments) strokes.push(new LineSegments(fit.geometry, fit.material));
    return strokes;
  }

  heldGlyphSample(): Mesh | null {
    const page = this.atlas.pages[0];
    return page ? this.held.glyphSample(page) : null;
  }

  drawsHeld(): boolean {
    return this.heldComplete && this.held.drawn;
  }

  private edgeMarkers: ReadonlyArray<EdgeMarker> = [];

  setMarkers(shown: ReadonlyArray<EdgeMarker>): void {
    this.edgeMarkers = shown;
    const markers = this.band.active
      ? shown.filter((marker) => this.band.holds(marker.box.minY))
      : shown;
    this.source.changed();
    const tiles = new Map<number, number[]>();
    markers.forEach((marker, m) => {
      const key = chunkKey(chunkOf(marker.box.minX), chunkOf(marker.box.minZ));
      const tile = tiles.get(key);
      if (tile) tile.push(m);
      else tiles.set(key, [m]);
    });
    const kept = new Map<number, MarkerTile>();
    for (const [key, tile] of tiles) {
      const previous = this.markerTiles.get(key);
      if (previous && holdsMarkers(previous.markers, markers, tile)) {
        kept.set(key, previous);
        continue;
      }
      if (previous) disposeMesh(previous.mesh);
      kept.set(key, this.addMarkerTile(markers, tile));
    }
    for (const [key, previous] of this.markerTiles) {
      if (!kept.has(key)) disposeMesh(previous.mesh);
    }
    this.markerTiles = kept;
    const children = this.markerGroup.children;
    let at = 0;
    for (const tile of kept.values()) children[at++] = tile.mesh;
    this.markerAnchorX = 0;
    this.markerAnchorZ = 0;
    this.placeGroup(this.markerGroup, 0, 0);
    this.worldMarkersStale = true;
    this.padMarkerTiles();
  }

  private refreshWorldMarkers(): void {
    if (!this.worldMarkersStale) return;
    this.worldMarkersStale = false;
    const markers = [...this.markerTiles.values()].flatMap((tile) => tile.markers);
    const all = markers.map((_, m) => m);
    const held = this.worldMarkers;
    if (held && holdsMarkers(held.markers, markers, all)) return;
    if (held) disposeMesh(held.mesh);
    this.worldMarkers =
      all.length === 0 ? null : this.addMarkerTile(markers, all, this.worldMarkerGroup);
    this.padWorldMarkers();
  }

  private addMarkerTile(
    markers: ReadonlyArray<EdgeMarker>,
    tile: ReadonlyArray<number>,
    group: Group = this.markerGroup,
  ): MarkerTile {
    const head = markers[tile[0] ?? 0];
    if (!head) throw new Error("a marker tile holds no marker");
    const anchorX = chunkOf(head.box.minX) * CHUNK_LDU;
    const anchorZ = chunkOf(head.box.minZ) * CHUNK_LDU;
    const box = new Float32Array(tile.length * VEC4);
    const color = new Float32Array(tile.length * VEC4);
    const rhythm = new Float32Array(tile.length * VEC4);
    const bounds = new Bounds();
    tile.forEach((index, m) => {
      const marker = markers[index];
      if (!marker) return;
      const o = m * VEC4;
      box[o] = marker.box.minX - anchorX;
      box[o + 1] = marker.box.minZ - anchorZ;
      box[o + 2] = marker.box.maxX - anchorX;
      box[o + 3] = marker.box.maxZ - anchorZ;
      this.dotColor.setHex(MARKER_COLORS[marker.kind]);
      color[o] = this.dotColor.r;
      color[o + 1] = this.dotColor.g;
      color[o + 2] = this.dotColor.b;
      color[o + 3] = marker.box.maxY;
      writeStrokeRhythm(rhythm, o, STROKE_RHYTHMS[EDGE_STROKES[marker.kind]]);
      bounds.add(box[o] ?? 0, marker.box.maxY, box[o + 1] ?? 0);
      bounds.add(box[o + 2] ?? 0, marker.box.maxY, box[o + 3] ?? 0);
    });
    const geometry = instancedQuad(tile.length, {
      markerBox: box,
      markerColor: color,
      markerRhythm: rhythm,
    });
    bounds.sphereOf(geometry);
    const mesh = new Mesh(geometry, this.markerSurface);
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = PLAN_MARKER_RENDER_ORDER;
    mesh.position.set(anchorX, 0, anchorZ);
    mesh.updateMatrix();
    group.add(mesh);
    return {
      mesh,
      geometry,
      bounds,
      markers: tile.map((index) => markers[index] ?? head),
    };
  }

  private padMarkerTiles(): void {
    const margin = (LEAST_MARKER_PX * this.lduPerPx.value.x) / 2;
    for (const tile of this.markerTiles.values()) padTile(tile, margin);
    this.padWorldMarkers();
  }

  private padWorldMarkers(): void {
    if (this.worldMarkers)
      padTile(this.worldMarkers, (LEAST_MARKER_PX * this.lduPerPx.value.x) / 2);
  }

  setLevelBand(fromLdu: number, toLdu: number): void {
    if (!this.band.set(fromLdu, toLdu)) return;
    if (this.band.active) this.loadLevelGlyphs();
    for (const batch of this.batches.values()) this.markDirty(batch);
    this.setMarkers(this.edgeMarkers);
    this.source.levelBandChanged(this.band);
  }

  setLevelGlyph(partIndex: number, sprite: PlanSprite): void {
    this.levelGlyphs.set(partIndex, sprite);
    if (this.band.active) this.uploadLevelGlyph(partIndex, sprite);
  }

  private loadLevelGlyphs(): void {
    for (const [part, sprite] of this.levelGlyphs) this.uploadLevelGlyph(part, sprite);
  }

  private uploadLevelGlyph(part: number, sprite: PlanSprite): void {
    if (this.partSprites[part] !== undefined) return;
    this.unpackedParts.push([part, sprite, NO_OUTLINE]);
    this.partSprites[part] = sprite;
    this.laidSlots[part] = undefined;
    this.paintedLaidSlots[part] = undefined;
    for (const batch of this.batches.values()) this.markDirty(batch);
  }

  levelBand(): Readonly<LevelBand> {
    return this.band;
  }

  meshesChanged(): void {
    if (!this.band.active && this.openedOwners.size === 0) return;
    for (const batch of this.batches.values()) this.markDirty(batch);
  }

  setTrackJoins(joins: ReadonlyArray<TrackJoinMarker>): void {
    this.trackJoins.set(joins);
    this.source.changed();
  }

  setTrackLevels(heightsLdu: Float64Array): void {
    if (!this.levels.set(heightsLdu)) return;
    for (const batch of this.batches.values()) this.markDirty(batch);
  }

  setOwnerTints(tints: PlanOwnerTints | null): void {
    if (tints === null && this.ownerTints === null) return;
    this.ownerTints = tints;
    for (const batch of this.batches.values()) this.markDirty(batch);
  }

  private tintOf(owner: number): number | null {
    return this.filling || owner === 0 ? null : (this.ownerTints?.tintOf(owner) ?? null);
  }

  setSprite(id: number, sprite: PlanSprite): void {
    this.unpacked.push([id, sprite]);
    this.source.changed();
  }

  setPlacements(key: number, instances: PlanInstances): void {
    this.deletePlacements(key);
    if (instances.opened) {
      for (let i = 0; i < instances.count; i++) {
        if (instances.opened[i] === 1) this.openedOwners.set(instances.owner[i] ?? 0, key);
      }
      for (const batch of this.batches.values()) this.markDirty(batch);
    }
    const batch = this.batchAt(instances.originX, instances.originZ);
    batch.placements.set(key, instances);
    this.placementBatch.set(key, batch);
    this.markDirty(batch);
  }

  deletePlacements(key: number): void {
    const batch = this.placementBatch.get(key);
    if (!batch) return;
    let opened = false;
    for (const [owner, at] of this.openedOwners) {
      if (at === key) {
        this.openedOwners.delete(owner);
        opened = true;
      }
    }
    if (opened) for (const other of this.batches.values()) this.markDirty(other);
    batch.placements.delete(key);
    this.placementBatch.delete(key);
    this.markDirty(batch);
  }

  setPartLines(partIndex: number, lines: PlanPartLines): void {
    this.partLines[partIndex] = lines;
    for (const batch of this.batches.values()) this.markDirty(batch);
  }

  setPartGlyph(partIndex: number, sprite: PlanSprite, outline: Float32Array): void {
    this.unpackedParts.push([partIndex, sprite, outline]);
    this.partSprites[partIndex] = sprite;
    this.laidSlots[partIndex] = undefined;
    this.paintedLaidSlots[partIndex] = undefined;
    if (this.partLines[partIndex]) for (const batch of this.batches.values()) this.markDirty(batch);
    if (this.heldGlyphs?.parts) this.heldStale = true;
    this.source.changed();
  }

  setStudPrimitives(primitives: ReadonlyArray<StudPrimitiveAsset>): void {
    this.studShapes = primitives.map(studShapeOf);
    for (const batch of this.batches.values()) this.markDirty(batch);
  }

  setPartPage(key: number, page: InstancePage | null): void {
    const previous = this.partBatch.get(key);
    if (previous && page && holdsOrigin(previous, page.originX, page.originZ)) {
      previous.parts.set(key, page);
      this.markDirty(previous);
      return;
    }
    if (previous) {
      previous.parts.delete(key);
      this.partBatch.delete(key);
      this.markDirty(previous);
    }
    if (!page) return;
    const batch = this.batchAt(page.originX, page.originZ);
    batch.parts.set(key, page);
    this.partBatch.set(key, batch);
    this.markDirty(batch);
  }

  clearPartPages(): void {
    for (const [key, batch] of this.partBatch) {
      batch.parts.delete(key);
      this.markDirty(batch);
    }
    this.partBatch.clear();
  }

  place(renderOriginX: number, renderOriginZ: number): void {
    this.renderOriginX = renderOriginX;
    this.renderOriginZ = renderOriginZ;
    for (const batch of this.batches.values()) {
      this.placeGroup(batch.group, batch.originX, batch.originZ);
      this.placeGroup(batch.standIn, batch.originX, batch.originZ);
    }
    this.placeGroup(this.markerGroup, this.markerAnchorX, this.markerAnchorZ);
    this.placeGroup(this.worldMarkerGroup, 0, 0);
    this.held.rebase(renderOriginX, renderOriginZ);
    this.fitHeld.visible = false;
    this.trackJoins.rebase(renderOriginX, renderOriginZ);
  }

  rebuildNext(): boolean {
    const batch = this.dirty.pop();
    if (batch) this.rebuild(batch);
    return batch !== undefined;
  }

  showEveryDetail(): void {
    if (this.heldStale) this.showHeld();
    this.showDetail(FULL_DETAIL);
    this.markerGroup.visible = true;
    this.worldMarkerGroup.visible = true;
    this.refreshWorldMarkers();
  }

  prepare(scale: Float64Array): void {
    if (this.unpacked.length > 0 || this.unpackedParts.length > 0) this.packSprites();
    for (let i = 0; i < this.dirty.length; i++) {
      const batch = this.dirty[i];
      if (batch) this.rebuild(batch);
    }
    this.dirty.length = 0;
    if (this.heldStale) this.showHeld();
    this.held.setScale(scale);
    this.lduPerPx.value.x = scale[PLAN_LDU_PER_PX] ?? 0;
    this.markerLduPerPx.value.x = scale[PLAN_LDU_PER_PX] ?? 0;
    this.trackJoins.setScale(scale);
    if (this.lduPerPx.value.x !== this.markerPaddingScale) {
      this.markerPaddingScale = this.lduPerPx.value.x;
      this.padMarkerTiles();
    }
    const detail = detailAt(scale);
    const far = detail === NO_DETAIL;
    this.markerGroup.visible = !far;
    this.worldMarkerGroup.visible = far;
    if (far) this.refreshWorldMarkers();
    this.showDetail(detail);
    if (detail !== FULL_DETAIL) return;
    for (let i = this.undotted.length - 1; i >= 0; i--) {
      const batch = this.undotted[i];
      if (batch && inView(batch, scale)) this.dotBatch(i);
    }
  }

  private dotBatch(index: number): void {
    const batch = this.undotted[index];
    const last = this.undotted.pop();
    if (!batch || !last) return;
    if (last !== batch) this.undotted[index] = last;
    batch.undotted = false;
    for (const paint of this.paints()) this.addDots(batch, paint);
    this.studDimCache.clear();
  }

  private showDetail(detail: number): void {
    if (detail === this.detail) return;
    this.detail = detail;
    for (const batch of this.batches.values()) {
      for (const child of batch.group.children) {
        if (child instanceof Mesh || child instanceof LineSegments) {
          child.visible = this.shows(child.material);
        }
      }
    }
  }

  private shows(material: unknown): boolean {
    if (material === this.dots || material === this.dimmedDots) return this.detail === FULL_DETAIL;
    if (material === this.outlines || material === this.dimmedOutlines)
      return this.detail !== NO_DETAIL;
    return true;
  }

  private showHeld(): void {
    this.heldStale = false;
    const model = this.heldModel;
    const sprites = this.heldGlyphs?.sprites ?? NO_GHOST_SPRITES;
    const parts = model ? (this.heldGlyphs?.parts ?? null) : null;
    this.reserveMembers(1 + sprites.length + (model && parts ? model.count : 0));
    this.memberCount = 0;
    this.membersComplete = true;
    if (this.heldSprite !== null) this.addSpriteMember(this.heldSprite, 0, 0, 0);
    for (let s = 0; s < sprites.length; s++) {
      const ghost = sprites[s];
      if (ghost) this.addSpriteMember(ghost.sprite, ghost.x, ghost.z, ghost.rot);
    }
    if (model && parts) this.addPartMembers(model, parts);
    const count = this.memberCount;
    this.heldComplete = this.membersComplete && count > 0;
    if (!this.heldComplete) {
      this.held.clear();
      return;
    }
    this.held.show(
      {
        count,
        slots: this.memberSlots,
        outlines: this.memberOutlines,
        affines: this.memberAffines,
        marks: this.memberMarks,
      },
      this.atlas.pages,
      this.heldSides,
    );
  }

  private addSpriteMember(sprite: number, x: number, z: number, rot: number): void {
    const slot = this.slots[sprite];
    const outline = this.heldOutlines[sprite];
    if (!slot || !outline) {
      this.membersComplete = false;
      return;
    }
    const count = this.memberCount;
    this.memberSlots[count] = slot;
    this.memberOutlines[count] = outline;
    quarterTurnAffine(x, z, rot, this.memberAffines, count * GLYPH_AFFINE_FLOATS);
    this.memberMarks[count] = GHOST_PART_PLAIN;
    this.memberCount = count + 1;
  }

  private addPartMembers(model: ChunkInstances, parts: Uint8Array): void {
    const { matrices } = model;
    const colors = this.heldGlyphs?.partColors ?? model.colorIndex;
    const affines = this.memberAffines;
    for (let i = 0; i < model.count; i++) {
      const mark = parts[i] ?? GHOST_PART_HIDDEN;
      if (mark === GHOST_PART_HIDDEN) continue;
      const part = model.partIndex[i] ?? 0;
      const held = !this.levelGlyphs.has(part);
      const plain =
        held && mark === GHOST_PART_PLAIN ? this.laidGlyphSlot(part, colors[i] ?? 0) : null;
      const slot = held ? (plain ?? this.partSlots[part]) : null;
      const outline = held ? this.partOutlines[part] : undefined;
      if (!slot || !outline) {
        this.membersComplete = false;
        continue;
      }
      const count = this.memberCount;
      this.memberSlots[count] = slot;
      this.memberOutlines[count] = outline;
      const m = i * INSTANCE_MATRIX_FLOATS;
      const a = count * GLYPH_AFFINE_FLOATS;
      affines[a] = matrices[m + MATRIX_XX] ?? 0;
      affines[a + 1] = matrices[m + MATRIX_XZ] ?? 0;
      affines[a + 2] = matrices[m + MATRIX_ZX] ?? 0;
      affines[a + 3] = matrices[m + MATRIX_ZZ] ?? 0;
      affines[a + 4] = matrices[m + MATRIX_TX] ?? 0;
      affines[a + 5] = matrices[m + MATRIX_TZ] ?? 0;
      this.memberMarks[count] = mark;
      this.memberCount = count + 1;
    }
  }

  private reserveMembers(count: number): void {
    if (this.memberMarks.length >= count) return;
    const capacity = Math.max(count, 2 * this.memberMarks.length);
    this.memberAffines = new Float32Array(capacity * GLYPH_AFFINE_FLOATS);
    this.memberMarks = new Uint8Array(capacity);
  }

  private packSprites(): void {
    for (const [id, sprite] of this.unpacked) {
      this.slots[id] = this.atlas.add(sprite, this.source.ldrawColor);
      this.heldOutlines[id] = heldOutline(sprite);
    }
    this.unpacked.length = 0;
    for (const [part, sprite, outline] of this.unpackedParts) {
      this.partSlots[part] = this.atlas.add(sprite, this.source.ldrawColor);
      this.partOutlines[part] = outline.length > 0 ? outline : heldOutline(sprite);
    }
    this.unpackedParts.length = 0;
    this.addPageMaterials();
  }

  private addPageMaterials(): void {
    for (let page = this.spriteMaterials.length; page < this.atlas.pages.length; page++) {
      const atlasPage = this.atlas.pages[page];
      if (atlasPage) {
        this.spriteMaterials.push(spriteMaterial(atlasPage, "solid"));
        this.softSpriteMaterials.push(spriteMaterial(atlasPage, "soft"));
        this.standInSpriteMaterials.push(spriteMaterial(atlasPage, "flat"));
      }
    }
    for (let page = this.partGlyphMaterials.length; page < this.atlas.pages.length; page++) {
      const atlasPage = this.atlas.pages[page];
      if (atlasPage) {
        this.partGlyphMaterials.push(partGlyphMaterial(atlasPage, "solid"));
        this.softPartGlyphMaterials.push(partGlyphMaterial(atlasPage, "soft"));
        this.standInPartMaterials.push(partGlyphMaterial(atlasPage, "flat"));
        this.dimmedPartGlyphMaterials.push(partGlyphMaterial(atlasPage, "dimmed"));
      }
    }
  }

  private batchAt(originX: number, originZ: number): PlanBatch {
    const batchX = Math.floor(originX / BATCH_LDU);
    const batchZ = Math.floor(originZ / BATCH_LDU);
    const key = chunkKey(batchX, batchZ);
    let batch = this.batches.get(key);
    if (!batch) {
      batch = new PlanBatch(key, batchX * BATCH_LDU, batchZ * BATCH_LDU);
      this.batches.set(key, batch);
      this.root.add(batch.group);
      this.standIns.add(batch.standIn);
      this.placeGroup(batch.group, batch.originX, batch.originZ);
      this.placeGroup(batch.standIn, batch.originX, batch.originZ);
    }
    return batch;
  }

  private placeGroup(group: Group, originX: number, originZ: number): void {
    group.position.set(originX - this.renderOriginX, 0, originZ - this.renderOriginZ);
    group.updateMatrix();
    group.updateMatrixWorld(true);
  }

  private markDirty(batch: PlanBatch): void {
    this.source.changed();
    batch.standInStale = true;
    if (batch.dirty) return;
    batch.dirty = true;
    this.dirty.push(batch);
  }

  partChanged(part: number): void {
    for (const batch of this.partStandIns.get(part) ?? NO_BATCHES) this.waitChanged(batch);
  }

  ownerChanged(owner: number): void {
    const batch = this.ownerStandIns.get(owner);
    if (batch) this.waitChanged(batch);
  }

  chunkStandInsChanged(key: number): void {
    const batch = this.partBatch.get(key);
    if (batch) this.waitChanged(batch);
  }

  private waitChanged(batch: PlanBatch): void {
    if (batch.standInStale || batch.standInWaits) return;
    batch.standInWaits = true;
    this.waitingBatches.push(batch);
  }

  private unindexStandIns(batch: PlanBatch): void {
    for (const owner of batch.indexedOwners) {
      if (this.ownerStandIns.get(owner) === batch) this.ownerStandIns.delete(owner);
    }
    for (const part of batch.indexedParts) {
      const batches = this.partStandIns.get(part);
      batches?.delete(batch);
      if (batches?.size === 0) this.partStandIns.delete(part);
    }
    batch.indexedOwners = [];
    batch.indexedParts = [];
  }

  private indexStandIns(batch: PlanBatch): void {
    this.unindexStandIns(batch);
    const owners = new Set<number>();
    const parts = new Set<number>();
    for (const instances of batch.placements.values()) {
      for (let i = 0; i < instances.count; i++) {
        const owner = instances.owner[i] ?? 0;
        if (owner !== 0) {
          this.ownerStandIns.set(owner, batch);
          owners.add(owner);
        }
        const end = instances.partStarts[i + 1] ?? 0;
        for (let k = instances.partStarts[i] ?? 0; k < end; k++) parts.add(instances.parts[k] ?? 0);
      }
    }
    for (const page of batch.parts.values()) {
      for (let n = 0; n < page.partCount; n++) {
        const part = page.shape[n] ?? 0;
        if (this.partSprites[part]) parts.add(part);
      }
    }
    for (const part of parts) this.addPartStandIn(part, batch);
    batch.indexedOwners = [...owners];
    batch.indexedParts = [...parts];
  }

  private addPartStandIn(part: number, batch: PlanBatch): void {
    let batches = this.partStandIns.get(part);
    if (!batches) {
      batches = new Set();
      this.partStandIns.set(part, batches);
    }
    batches.add(batch);
  }

  prepareStandIns(): boolean {
    if (this.unpacked.length > 0 || this.unpackedParts.length > 0) this.packSprites();
    for (const batch of this.batches.values()) {
      if (!batch.standInStale) continue;
      batch.standInStale = false;
      batch.standInWaits = false;
      this.rebuildStandIn(batch);
    }
    for (const batch of this.waitingBatches) {
      if (!batch.standInWaits) continue;
      batch.standInWaits = false;
      this.maskStandIns(batch);
    }
    this.waitingBatches.length = 0;
    for (const batch of this.batches.values()) {
      if (batch.standInShown > 0) return true;
    }
    return false;
  }

  private rebuildStandIn(batch: PlanBatch): void {
    disposeChildren(batch.standIn);
    batch.standInLayers.length = 0;
    batch.standInShown = 0;
    if (batch.empty) {
      this.unindexStandIns(batch);
      this.standIns.remove(batch.standIn);
      return;
    }
    this.indexStandIns(batch);
    if (batch.standIn.parent !== this.standIns) this.standIns.add(batch.standIn);
    this.filling = batch.standIn;
    this.addSprites(batch);
    this.addPartGlyphs(batch, ACTIVE_LEVEL);
    this.filling = null;
    batch.standIn.updateMatrixWorld(true);
    this.maskStandIns(batch);
  }

  private maskStandIns(batch: PlanBatch): void {
    let shown = 0;
    for (const layer of batch.standInLayers) {
      const box = layer.box.array;
      let layerShown = 0;
      for (let slot = 0; slot < layer.count; slot++) {
        const waits = layer.waits(slot);
        const o = slot * VEC4;
        for (let f = 0; f < VEC4; f++) box[o + f] = waits ? (layer.full[o + f] ?? 0) : 0;
        if (waits) layerShown++;
      }
      layer.box.needsUpdate = true;
      layer.mesh.visible = layerShown > 0;
      shown += layerShown;
    }
    batch.standInShown = shown;
  }

  private laidLayer(
    batch: PlanBatch,
    mesh: Mesh,
    atlasPage: number,
    box: Float32Array,
    count: number,
  ): StandInLayer {
    const keys = new Float64Array(count);
    const pages: InstancePage[] = [];
    const index = new Uint32Array(count);
    let slot = 0;
    for (const [key, page] of batch.parts) {
      for (let n = 0; n < page.partCount; n++) {
        const at = this.laidStandInSlot(page, n);
        if (!at || at.page !== atlasPage) continue;
        keys[slot] = key;
        pages.push(page);
        index[slot] = n;
        slot++;
      }
    }
    return standInLayer(mesh, "partBox", box, count, (at) => {
      const key = keys[at] ?? 0;
      const page = batch.parts.get(key);
      return (
        page !== undefined && page === pages[at] && this.source.laidWaits(key, page, index[at] ?? 0)
      );
    });
  }

  private rebuild(batch: PlanBatch): void {
    batch.dirty = false;
    disposeChildren(batch.group);
    if (batch.empty) {
      this.root.remove(batch.group);
      this.rebuildStandIn(batch);
      this.batches.delete(batch.key);
      if (batch.undotted) this.undotted.splice(this.undotted.indexOf(batch), 1);
      return;
    }
    if (this.band.active) this.addLevelParts(batch);
    else {
      this.addSprites(batch);
      if (this.openedOwners.size > 0) this.addLevelParts(batch);
    }
    for (const paint of this.paints()) {
      this.addPartGlyphs(batch, paint);
      this.addLevelLines(batch, paint);
    }
    if (!batch.undotted) {
      batch.undotted = true;
      this.undotted.push(batch);
    }
    batch.group.updateMatrixWorld(true);
  }

  private placementWaits(instances: PlanInstances, i: number): boolean {
    return this.source.ownerWaits(
      instances.owner[i] ?? 0,
      instances.parts,
      instances.partStarts[i] ?? 0,
      instances.partStarts[i + 1] ?? 0,
    );
  }

  private spriteY(instances: PlanInstances, i: number, slot: AtlasSlot): number {
    const rest = instances.rest[i] ?? 0;
    if (!this.filling) return rest + slot.topLdu;
    const top = instances.pose[i * PLAN_POSE_FLOATS + PLAN_POSE_Y] ?? 0;
    return (
      (top - rest <= STAND_IN_FLAT_LDU ? top : rest + STAND_IN_FLAT_LDU) + STAND_IN_CLEARANCE_LDU
    );
  }

  private slotOf(sprite: number): AtlasSlot | null {
    const slot = this.slots[sprite];
    if (slot === undefined) throw new Error(`plan sprite ${sprite} was never set`);
    return slot;
  }

  private addSprites(batch: PlanBatch): void {
    const sources = [...batch.placements.values()];
    let total = 0;
    for (const instances of sources) total += instances.count;
    const sourceOf = new Uint32Array(total);
    const instanceOf = new Uint32Array(total);
    const heights = new Float32Array(total);
    const perPage = new Uint32Array(this.spriteMaterials.length);
    let drawn = 0;
    for (let s = 0; s < sources.length; s++) {
      const instances = sources[s];
      if (!instances) continue;
      for (let i = 0; i < instances.count; i++) {
        const slot = this.slotOf(instances.sprite[i] ?? 0);
        if (!slot || instances.opened?.[i] === 1) continue;
        sourceOf[drawn] = s;
        instanceOf[drawn] = i;
        heights[drawn] = this.spriteY(instances, i, slot);
        perPage[slot.page] = (perPage[slot.page] ?? 0) + 1;
        drawn++;
      }
    }
    const order = new Uint32Array(drawn);
    for (let n = 0; n < drawn; n++) order[n] = n;
    order.sort((a, b) => (heights[a] ?? 0) - (heights[b] ?? 0) || a - b);
    for (let page = 0; page < perPage.length; page++) {
      const count = perPage[page] ?? 0;
      const material = (this.filling ? this.standInSpriteMaterials : this.spriteMaterials)[page];
      if (count === 0 || !material) continue;
      const box = new Float32Array(count * VEC4);
      const pose = new Float32Array(count * VEC4);
      const rect = new Float32Array(count * VEC4);
      const tint = new Float32Array(count * VEC4);
      const bounds = new Bounds();
      let at = 0;
      for (let n = 0; n < drawn; n++) {
        const k = order[n] ?? 0;
        const instances = sources[sourceOf[k] ?? 0];
        const i = instanceOf[k] ?? 0;
        const slot = instances && this.slotOf(instances.sprite[i] ?? 0);
        if (!instances || !slot || slot.page !== page) continue;
        const p = i * PLAN_POSE_FLOATS;
        const x = instances.originX - batch.originX + (instances.pose[p + PLAN_POSE_X] ?? 0);
        const z = instances.originZ - batch.originZ + (instances.pose[p + PLAN_POSE_Z] ?? 0);
        const y = this.spriteY(instances, i, slot);
        const rot = instances.pose[p + PLAN_POSE_ROT] ?? 0;
        const o = at * VEC4;
        box[o] = slot.minX;
        box[o + 1] = slot.minZ;
        box[o + 2] = slot.maxX;
        box[o + 3] = slot.maxZ;
        pose[o] = x;
        pose[o + 1] = z;
        pose[o + 2] = y;
        pose[o + 3] = rot;
        rect[o] = slot.texelX;
        rect[o + 1] = slot.texelY;
        rect[o + 2] = slot.width;
        rect[o + 3] = slot.depth;
        writeTint(this.tintOf(instances.owner[i] ?? 0), tint, o);
        const c = Math.round(Math.cos(rot * QUARTER_TURN));
        const s = Math.round(Math.sin(rot * QUARTER_TURN));
        bounds.add(x + c * slot.minX + s * slot.minZ, y, z - s * slot.minX + c * slot.minZ);
        bounds.add(x + c * slot.maxX + s * slot.maxZ, y, z - s * slot.maxX + c * slot.maxZ);
        at++;
      }
      const geometry = instancedQuad(count, {
        spriteBox: box,
        spritePose: pose,
        spriteRect: rect,
        spriteTint: tint,
      });
      bounds.sphereOf(geometry);
      const mesh = this.addMesh(batch, geometry, material, SPRITE_RENDER_ORDER);
      const soft = this.softSpriteMaterials[page];
      if (!this.filling && soft) this.addMesh(batch, geometry, soft, SOFT_GLYPH_RENDER_ORDER);
      if (this.filling) {
        const slotSource = new Uint32Array(count);
        const slotInstance = new Uint32Array(count);
        let slot = 0;
        for (let n = 0; n < drawn; n++) {
          const k = order[n] ?? 0;
          const instances = sources[sourceOf[k] ?? 0];
          const i = instanceOf[k] ?? 0;
          const spot = instances && this.slotOf(instances.sprite[i] ?? 0);
          if (!instances || !spot || spot.page !== page) continue;
          slotSource[slot] = sourceOf[k] ?? 0;
          slotInstance[slot] = i;
          slot++;
        }
        batch.standInLayers.push(
          standInLayer(mesh, "spriteBox", box, count, (entry) => {
            const instances = sources[slotSource[entry] ?? 0];
            return (
              instances !== undefined && this.placementWaits(instances, slotInstance[entry] ?? 0)
            );
          }),
        );
      }
    }
  }

  private paintOf(bottomLdu: number): LevelPaint {
    if (this.band.holds(bottomLdu)) return ACTIVE_LEVEL;
    return bottomLdu < this.band.fromLdu ? LOWER_LEVEL : UPPER_LEVEL;
  }

  private partPaint(page: InstancePage, n: number): LevelPaint {
    if (!this.band.active) return ACTIVE_LEVEL;
    const part = page.shape[n] ?? 0;
    const mesh = this.source.partMesh(part);
    if (mesh) return this.paintOf(lowestCorner(page.matrices, n * MATRIX4_FLOATS, mesh));
    const lines = this.partLines[part];
    if (!lines) return ACTIVE_LEVEL;
    return this.paintOf(bottomAt(page, n, lines.bottomY, 0, 0));
  }

  private paints(): ReadonlyArray<LevelPaint> {
    return this.band.active ? LEVEL_PAINTS : ONLY_ACTIVE_LEVEL;
  }

  private addLevelParts(batch: PlanBatch): void {
    const alphas = this.source.colorAlphas();
    const meshes = this.levelParts.meshes(
      batch.parts.values(),
      batch.originX,
      batch.originZ,
      (part) => this.source.partMesh(part),
      (page, n) =>
        (this.band.active || this.openedOwners.has(page.owners[n] ?? 0)) &&
        this.laidGlyphSlot(page.shape[n] ?? 0, page.colorIndex[n] ?? 0) === null,
      (page, n) => this.partPaint(page, n),
      (page, n) => alphas[page.colorIndex[n] ?? 0] ?? OPAQUE_ALPHA,
      [SPRITE_RENDER_ORDER, LOWER_DIMMED_RENDER_ORDER, DIMMED_RENDER_ORDER],
    );
    for (const mesh of meshes) batch.group.add(mesh);
  }

  private addPartGlyphs(batch: PlanBatch, paint: LevelPaint): void {
    const dimmed = paint !== ACTIVE_LEVEL;
    const perPage: number[] = [];
    for (const page of batch.parts.values()) {
      for (let n = 0; n < page.partCount; n++) {
        if (!this.filling && this.partPaint(page, n) !== paint) continue;
        const slot = this.laidStandInSlot(page, n);
        if (slot) perPage[slot.page] = (perPage[slot.page] ?? 0) + 1;
      }
    }
    this.addPageMaterials();
    for (let atlasPage = 0; atlasPage < perPage.length; atlasPage++) {
      const count = perPage[atlasPage] ?? 0;
      const material = (
        this.filling
          ? this.standInPartMaterials
          : dimmed
            ? this.dimmedPartGlyphMaterials
            : this.partGlyphMaterials
      )[atlasPage];
      if (count === 0 || !material) continue;
      const box = new Float32Array(count * VEC4);
      const axes = new Float32Array(count * VEC4);
      const at = new Float32Array(count * VEC4);
      const rect = new Float32Array(count * VEC4);
      const bounds = new Bounds();
      let k = 0;
      for (const page of batch.parts.values()) {
        const offsetX = page.originX - batch.originX;
        const offsetZ = page.originZ - batch.originZ;
        const e = page.matrices;
        for (let n = 0; n < page.partCount; n++) {
          const part = page.shape[n] ?? 0;
          if (!this.filling && this.partPaint(page, n) !== paint) continue;
          const slot = this.laidStandInSlot(page, n);
          if (!slot || slot.page !== atlasPage) continue;
          const m = n * MATRIX4_FLOATS;
          const top = this.filling
            ? (this.partLines[part]?.topY ?? this.source.partMesh(part)?.maxY ?? 0) +
              STAND_IN_CLEARANCE_LDU
            : slot.topLdu;
          const xx = e[m] ?? 0;
          const xz = e[m + 2] ?? 0;
          const zx = e[m + 8] ?? 0;
          const zz = e[m + 10] ?? 0;
          const x = offsetX + (e[m + 4] ?? 0) * top + (e[m + 12] ?? 0);
          const y = (e[m + 5] ?? 0) * top + (e[m + 13] ?? 0);
          const z = offsetZ + (e[m + 6] ?? 0) * top + (e[m + 14] ?? 0);
          const o = k * VEC4;
          box[o] = slot.minX;
          box[o + 1] = slot.minZ;
          box[o + 2] = slot.maxX;
          box[o + 3] = slot.maxZ;
          axes[o] = xx;
          axes[o + 1] = zx;
          axes[o + 2] = xz;
          axes[o + 3] = zz;
          at[o] = x;
          at[o + 1] = y;
          at[o + 2] = z;
          at[o + 3] = e[m + 5] ?? 0;
          rect[o] = slot.texelX;
          rect[o + 1] = slot.texelY;
          rect[o + 2] = slot.width;
          rect[o + 3] = slot.depth;
          bounds.add(x + xx * slot.minX + zx * slot.minZ, y, z + xz * slot.minX + zz * slot.minZ);
          bounds.add(x + xx * slot.maxX + zx * slot.minZ, y, z + xz * slot.maxX + zz * slot.minZ);
          bounds.add(x + xx * slot.minX + zx * slot.maxZ, y, z + xz * slot.minX + zz * slot.maxZ);
          bounds.add(x + xx * slot.maxX + zx * slot.maxZ, y, z + xz * slot.maxX + zz * slot.maxZ);
          k++;
        }
      }
      const geometry = instancedQuad(count, {
        partBox: box,
        partAxes: axes,
        partAt: at,
        partRect: rect,
      });
      bounds.sphereOf(geometry);
      const mesh = this.addMesh(batch, geometry, material, dimmedOrder(paint, SPRITE_RENDER_ORDER));
      const soft = this.softPartGlyphMaterials[atlasPage];
      if (!this.filling && !dimmed && soft)
        this.addMesh(batch, geometry, soft, SOFT_GLYPH_RENDER_ORDER);
      if (this.filling)
        batch.standInLayers.push(this.laidLayer(batch, mesh, atlasPage, box, count));
    }
  }

  setPaintColors(colorIndices: ReadonlyArray<number>): void {
    this.paintColors = new Set(colorIndices);
    for (const batch of this.batches.values()) this.markDirty(batch);
  }

  private laidStandInSlot(page: InstancePage, n: number): AtlasSlot | null {
    return this.laidGlyphSlot(page.shape[n] ?? 0, page.colorIndex[n] ?? 0);
  }

  private laidGlyphSlot(part: number, color: number): AtlasSlot | null {
    const sprite = this.partSprites[part];
    if (!sprite || (!this.partLines[part] && !this.band.active)) return null;
    const paints = this.paintColors.has(color);
    const cache = paints ? this.paintedLaidSlots : this.laidSlots;
    const slots = (cache[part] ??= new Map());
    let slot = slots.get(color);
    if (slot === undefined) {
      const painted = paints ? paintedSprite(sprite) : sprite;
      slot = this.atlas.add(painted, this.source.ldrawColor, this.source.paletteColor(color));
      slots.set(color, slot);
    }
    return slot;
  }

  private studDims(page: InstancePage): Uint8Array | null {
    if (!this.band.active) return null;
    const studs = page.instanceCount - page.partCount;
    const dims = new Uint8Array(studs);
    const cells = new Map<string, number[]>();
    const e = page.matrices;
    const spans = new Float32Array(page.partCount * SPAN_FLOATS);
    for (let n = 0; n < page.partCount; n++) {
      const mesh = this.source.partMesh(page.shape[n] ?? 0);
      if (!mesh) continue;
      const o = n * SPAN_FLOATS;
      partSpan(e, n * MATRIX4_FLOATS, mesh, spans, o);
      for (
        let cx = Math.floor((spans[o] ?? 0) / STUD_LDU);
        cx <= Math.floor((spans[o + 3] ?? 0) / STUD_LDU);
        cx++
      ) {
        for (
          let cz = Math.floor((spans[o + 1] ?? 0) / STUD_LDU);
          cz <= Math.floor((spans[o + 4] ?? 0) / STUD_LDU);
          cz++
        ) {
          const key = studCellKey(cx, cz);
          const list = cells.get(key);
          if (list) list.push(n);
          else cells.set(key, [n]);
        }
      }
    }
    for (let k = 0; k < studs; k++) {
      const t = k * TRANSLATION_FLOATS;
      const x = page.studTranslations[t] ?? 0;
      const y = page.studTranslations[t + 1] ?? 0;
      const z = page.studTranslations[t + 2] ?? 0;
      let owner = -1;
      let gap = Number.POSITIVE_INFINITY;
      const cell = studCellKey(Math.floor(x / STUD_LDU), Math.floor(z / STUD_LDU));
      for (const n of cells.get(cell) ?? NO_PARTS) {
        const o = n * SPAN_FLOATS;
        if (x < (spans[o] ?? 0) || x > (spans[o + 3] ?? 0)) continue;
        if (z < (spans[o + 1] ?? 0) || z > (spans[o + 4] ?? 0)) continue;
        const low = spans[o + 2] ?? 0;
        const high = spans[o + 5] ?? 0;
        if (y < low - STUD_REACH_LDU || y > high + STUD_REACH_LDU) continue;
        const off = Math.abs(high - y);
        if (off < gap) {
          gap = off;
          owner = n;
        }
      }
      dims[k] = owner < 0 ? this.paintOf(y) : this.partPaint(page, owner);
    }
    return dims;
  }

  private addDots(batch: PlanBatch, paint: LevelPaint): void {
    const columns = this.source.studBases().columns;
    const want = paint;
    const dimsOf = this.studDimCache;
    const dimsFor = (page: InstancePage): Uint8Array | null => {
      if (!dimsOf.has(page)) dimsOf.set(page, this.studDims(page));
      return dimsOf.get(page) ?? null;
    };
    const colors = this.source.linearColors();
    const alphas = this.source.colorAlphas();
    for (const page of batch.parts.values()) {
      const dims = dimsFor(page);
      let count = 0;
      for (let n = 0; n < page.instanceCount - page.partCount; n++) {
        if (uprightStud(page, n, columns) && (dims?.[n] ?? 0) === want) count++;
      }
      if (count === 0) continue;
      const centre = new Float32Array(count * VEC4);
      const color = new Float32Array(count * VEC4);
      const bounds = new Bounds();
      const offsetX = page.originX - batch.originX;
      const offsetZ = page.originZ - batch.originZ;
      let at = 0;
      for (let n = 0; n < page.instanceCount - page.partCount; n++) {
        if (!uprightStud(page, n, columns) || (dims?.[n] ?? 0) !== want) continue;
        const shape = this.studShapes[page.shape[page.partCount + n] ?? 0];
        const packed = page.studBasisAndColorIndex[n] ?? 0;
        const basis = studBasisIndexOf(packed) * STUD_BASIS_FLOATS;
        const t = n * TRANSLATION_FLOATS;
        const radius = shape?.radius ?? 0;
        const x = offsetX + (page.studTranslations[t] ?? 0);
        const y =
          (page.studTranslations[t + 1] ?? 0) +
          (shape?.top ?? 0) * (columns[basis + COLUMN_Y_Y] ?? 0);
        const z = offsetZ + (page.studTranslations[t + 2] ?? 0);
        const o = at * VEC4;
        centre[o] = x;
        centre[o + 1] = y;
        centre[o + 2] = z;
        centre[o + 3] = radius;
        const colorIndex = packed >>> STUD_COLOR_INDEX_SHIFT;
        this.dotColor.fromArray(colors, colorIndex * COLOR_CHANNELS);
        const tint = this.tintOf(page.owners[page.partCount + n] ?? 0);
        if (tint !== null) tintColor(this.dotColor, tint);
        color[o] = this.dotColor.r;
        color[o + 1] = this.dotColor.g;
        color[o + 2] = this.dotColor.b;
        color[o + 3] = (alphas[colorIndex] ?? OPAQUE_ALPHA) / OPAQUE_ALPHA;
        bounds.add(x - radius, y, z - radius);
        bounds.add(x + radius, y, z + radius);
        at++;
      }
      const geometry = instancedQuad(count, { dotCentre: centre, dotColor: color });
      bounds.sphereOf(geometry);
      this.addMesh(
        batch,
        geometry,
        paint === ACTIVE_LEVEL ? this.dots : this.dimmedDots,
        dimmedOrder(paint, DOT_RENDER_ORDER),
      ).updateMatrixWorld(true);
    }
  }

  private addMesh(
    batch: PlanBatch,
    geometry: BufferGeometry,
    material: MeshBasicNodeMaterial,
    renderOrder: number,
  ): Mesh {
    const mesh = new Mesh(geometry, material);
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = renderOrder;
    mesh.visible = this.filling ? true : this.shows(material);
    (this.filling ?? batch.group).add(mesh);
    return mesh;
  }

  private addLevelLines(batch: PlanBatch, paint: LevelPaint): void {
    const dimmed = paint !== ACTIVE_LEVEL;
    let outlineFloats = 0;
    let centreFloats = 0;
    let raisedCentreFloats = 0;
    let deckFloats = 0;
    let edges = 0;
    let instances = 0;
    for (const page of batch.parts.values()) instances += page.partCount;
    const raised = new Uint8Array(instances);
    let instance = 0;
    for (const page of batch.parts.values()) {
      for (let n = 0; n < page.partCount; n++, instance++) {
        const lines = this.partLines[page.shape[n] ?? 0];
        if (!lines || this.partPaint(page, n) !== paint) continue;
        outlineFloats += placedFloats(lines.outline);
        if (!raisedPart(page, n, lines)) {
          centreFloats += placedFloats(lines.centre);
          continue;
        }
        raised[instance] = 1;
        raisedCentreFloats += placedFloats(lines.centre);
        deckFloats += placedFloats(lines.deck);
        edges += lines.deckEdges.length / SEGMENT_FLOATS;
      }
    }
    const outline = new Float32Array(outlineFloats);
    const centre = new Float32Array(centreFloats);
    const raisedCentre = new Float32Array(raisedCentreFloats);
    const raisedCentreColors = new Float32Array(raisedCentreFloats);
    const deck = new Float32Array(deckFloats);
    const deckColors = new Float32Array(deckFloats);
    const edgeFrom = new Float32Array(edges * VEC4);
    const edgeTo = new Float32Array(edges * VEC4);
    const edgeInk = new Float32Array(edges * VEC4);
    let outlineAt = 0;
    let centreAt = 0;
    let raisedCentreAt = 0;
    let deckAt = 0;
    let edgeAt = 0;
    instance = 0;
    for (const page of batch.parts.values()) {
      for (let n = 0; n < page.partCount; n++, instance++) {
        const lines = this.partLines[page.shape[n] ?? 0];
        if (!lines || this.partPaint(page, n) !== paint) continue;
        outlineAt = placeSegments(page, n, lines.topY, lines.outline, batch, outline, outlineAt);
        if (raised[instance] !== 1) {
          centreAt = placeSegments(page, n, lines.topY, lines.centre, batch, centre, centreAt);
          continue;
        }
        this.shade(page, n, lines, lines.centre, raisedCentreColors, raisedCentreAt, false);
        raisedCentreAt = placeSegments(
          page,
          n,
          lines.topY,
          lines.centre,
          batch,
          raisedCentre,
          raisedCentreAt,
        );
        this.shade(page, n, lines, lines.deck, deckColors, deckAt, true);
        deckAt = placeSegments(page, n, deckY(lines), lines.deck, batch, deck, deckAt);
        edgeAt = this.placeEdges(page, n, lines, batch, edgeFrom, edgeTo, edgeInk, edgeAt);
      }
    }
    this.addDeck(batch, deck, deckColors, paint);
    if (edges > 0) {
      const geometry = instancedQuad(edges, {
        deckFrom: edgeFrom,
        deckTo: edgeTo,
        deckInk: edgeInk,
      });
      batch.group.add(
        dimmed
          ? strokeMesh(
              geometry,
              this.dimmedDeckHalo,
              dimmedOrder(paint, PLAN_DECK_HALO_RENDER_ORDER),
            )
          : strokeMesh(geometry, this.deckHalo, PLAN_DECK_HALO_RENDER_ORDER),
        dimmed
          ? strokeMesh(geometry, this.dimmedDeckInk, dimmedOrder(paint, PLAN_DECK_INK_RENDER_ORDER))
          : strokeMesh(geometry, this.deckInk, PLAN_DECK_INK_RENDER_ORDER),
      );
    }
    this.addLineSegments(batch, outline, dimmed ? this.dimmedOutlines : this.outlines, null, paint);
    this.addLineSegments(
      batch,
      centre,
      dimmed ? this.dimmedCentrelines : this.centrelines,
      null,
      paint,
    );
    this.addLineSegments(
      batch,
      raisedCentre,
      dimmed ? this.dimmedRaisedCentrelines : this.raisedCentrelines,
      raisedCentreColors,
      paint,
    );
  }

  private shade(
    page: InstancePage,
    part: number,
    lines: PlanPartLines,
    points: Float32Array,
    out: Float32Array,
    at: number,
    fill: boolean,
  ): void {
    const { bottomY } = lines;
    for (let s = 0; s < points.length; s += 2, at += RGB) {
      const height = bottomAt(page, part, bottomY, points[s] ?? 0, points[s + 1] ?? 0);
      if (fill) this.levels.fillAt(height, out, at);
      else this.levels.inkAt(height, out, at);
    }
  }

  private placeEdges(
    page: InstancePage,
    part: number,
    lines: PlanPartLines,
    batch: PlanBatch,
    from: Float32Array,
    to: Float32Array,
    ink: Float32Array,
    at: number,
  ): number {
    const { deckEdges, bottomY } = lines;
    const y = lines.topY;
    const flip = mirrored(page, part);
    const offsetX = page.originX - batch.originX;
    const offsetZ = page.originZ - batch.originZ;
    const m = part * MATRIX4_FLOATS;
    const e = page.matrices;
    for (let s = 0; s < deckEdges.length; s += SEGMENT_FLOATS, at += VEC4) {
      const first = flip ? s + 2 : s;
      const second = flip ? s : s + 2;
      const ax = deckEdges[first] ?? 0;
      const az = deckEdges[first + 1] ?? 0;
      const bx = deckEdges[second] ?? 0;
      const bz = deckEdges[second + 1] ?? 0;
      from[at] =
        offsetX + (e[m] ?? 0) * ax + (e[m + 4] ?? 0) * y + (e[m + 8] ?? 0) * az + (e[m + 12] ?? 0);
      from[at + 1] =
        (e[m + 1] ?? 0) * ax + (e[m + 5] ?? 0) * y + (e[m + 9] ?? 0) * az + (e[m + 13] ?? 0);
      from[at + 2] =
        offsetZ +
        (e[m + 2] ?? 0) * ax +
        (e[m + 6] ?? 0) * y +
        (e[m + 10] ?? 0) * az +
        (e[m + 14] ?? 0);
      to[at] =
        offsetX + (e[m] ?? 0) * bx + (e[m + 4] ?? 0) * y + (e[m + 8] ?? 0) * bz + (e[m + 12] ?? 0);
      to[at + 1] =
        (e[m + 1] ?? 0) * bx + (e[m + 5] ?? 0) * y + (e[m + 9] ?? 0) * bz + (e[m + 13] ?? 0);
      to[at + 2] =
        offsetZ +
        (e[m + 2] ?? 0) * bx +
        (e[m + 6] ?? 0) * y +
        (e[m + 10] ?? 0) * bz +
        (e[m + 14] ?? 0);
      const height = bottomAt(page, part, bottomY, (ax + bx) / 2, (az + bz) / 2);
      from[at + 3] = this.levels.inkWidthAt(height) / 2;
      this.levels.inkAt(height, ink, at);
    }
    return at;
  }

  private addDeck(
    batch: PlanBatch,
    positions: Float32Array,
    colors: Float32Array,
    paint: LevelPaint,
  ): void {
    if (positions.length === 0) return;
    const dimmed = paint !== ACTIVE_LEVEL;
    const geometry = lineGeometry(positions, colors);
    if (dimmed)
      this.addMesh(
        batch,
        geometry,
        this.dimmedDeckFill,
        dimmedOrder(paint, PLAN_DECK_FILL_RENDER_ORDER),
      );
    else this.addMesh(batch, geometry, this.deckFill, PLAN_DECK_FILL_RENDER_ORDER);
  }

  private addLineSegments(
    batch: PlanBatch,
    positions: Float32Array,
    material: LineBasicNodeMaterial,
    colors: Float32Array | null,
    paint: LevelPaint,
  ): void {
    if (positions.length === 0) return;
    const lines = new LineSegments(lineGeometry(positions, colors), material);
    lines.matrixAutoUpdate = false;
    lines.renderOrder = dimmedOrder(paint, PLAN_TRACK_LINE_RENDER_ORDER);
    lines.visible = this.shows(material);
    batch.group.add(lines);
  }
}

const FIT_HELD_LIFT_LDU = 1;
const HALF_UNIT = 0.5;

function fitHeldOutline(): Group {
  const h = HALF_UNIT;
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    "position",
    new Float32BufferAttribute(
      [-h, 0, -h, h, 0, -h, h, 0, -h, h, 0, h, h, 0, h, -h, 0, h, -h, 0, h, -h, 0, -h],
      3,
    ),
  );
  const outline = new LineSegments(
    geometry,
    new LineBasicNodeMaterial({ color: CUE_FITS_SRGB, depthTest: false }),
  );
  outline.matrixAutoUpdate = false;
  const group = new Group();
  group.matrixAutoUpdate = false;
  group.visible = false;
  group.add(outline);
  return group;
}
