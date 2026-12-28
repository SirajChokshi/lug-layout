import { injectable } from "inversify";
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry as LineGeometry,
  Color,
  DoubleSide,
  DataTexture,
  Float32BufferAttribute,
  FloatType,
  DirectionalLight,
  EdgesGeometry,
  Euler,
  Group,
  HemisphereLight,
  InstancedBufferAttribute,
  type InstancedMesh,
  LineBasicNodeMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  NearestFilter,
  NodeFrame,
  NoColorSpace,
  Object3D,
  OrthographicCamera,
  PerspectiveCamera,
  Quaternion,
  RGBAFormat,
  Scene,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGPURenderer,
  type AnimationClip,
  type BufferGeometry,
  type Material,
  MeshStandardNodeMaterial,
  type Node,
  Sphere,
  type TextureNode,
} from "three/webgpu";
import type { Matrix4Tuple } from "three";
import { mix, texture, uniform, vec3 } from "three/tsl";
import {
  CAMERA_FOV_DEGREES,
  COLOR_CHANNELS,
  PERSPECTIVE_VIEW,
  PROJECTED_IN_VIEW,
  PROJECTED_NDC_X,
  PROJECTED_NDC_Y,
  RAY_NDC_X,
  RAY_NDC_Y,
  VIEW_AT_X,
  VIEW_AT_Y,
  VIEW_AT_Z,
  VIEW_EYE_X,
  VIEW_EYE_Y,
  VIEW_EYE_Z,
  VIEW_FLOATS,
  VIEW_PLAN_HALF_HEIGHT,
  type BackendInfo,
  type BufferMemory,
  type CapturedPicture,
  type ChunkInstances,
  type EdgeMarker,
  type ChunkTier,
  type FarModelPlacement,
  type GeometrySet,
  type FitGhostPose,
  type GhostGlyphs,
  type GhostSideMarks,
  type GhostStreetSide,
  type GhostTone,
  type GhostVerdict,
  type FrameStats,
  type GroundSettings,
  type GuideSegment,
  type ISceneBackend,
  type LdrawColor,
  type LookSettings,
  type NeededMeshListener,
  STUD_OF_UNOWNED_PART,
  type PaletteLevel,
  type PartMeshUpdate,
  type PaletteColors,
  type PartPalette,
  type NoteShapes,
  type EnvelopeShape,
  type PlanOverlay,
  type RebaseEvent,
  type SceneBackendConfig,
  type IShowcaseRenderer,
  type TrackEndMarker,
  type TrackJoinMarker,
  type WorldBox,
  isCrossingRampPreviewChunk,
} from "../scene-backend.ts";
import {
  DIRECT_COLOR_ALPHA,
  directColorSrgb,
  isDirectColor,
  type MeshArrays,
  type PartAsset,
  type PartMesh,
  type StudPrimitiveAsset,
} from "@brr/catalog";
import { CHUNK_LDU, PLATE_LDU, STUD_LDU, chunkOfAt } from "@brr/math";
import { CUE_HOVER_SRGB, PLAN_TABLE_RIM_SRGB } from "../design-tokens.ts";
import { ChunkCullingPipeline, ChunkGroup } from "./chunk-culling.ts";
import { DrawnParts, ShadowCasters, VehicleGroup } from "./drawn-parts.ts";
import { ChunkNeeds, ChunkNeedsBuilder, NeedsMatch, type NeedSink } from "./chunk-needs.ts";
import { GpuBufferTally } from "./gpu-buffer-tally.ts";
import { webGlCommandsDone } from "./gpu-fence.ts";
import { startRetryingRefusedContexts } from "./webgl-start.ts";
import { startWebGpu } from "./webgpu-start.ts";
import { ChunkRenderOrigin } from "./chunk-render-origin.ts";
import {
  DisplayGround,
  GROUND_CENTRE_X,
  GROUND_CENTRE_Z,
  GROUND_EYE_DISTANCE,
  GROUND_HALF_HEIGHT,
  GROUND_HALF_WIDTH,
} from "./display-ground.ts";
import { GuideLines } from "./guide-lines.ts";
import { GhostShaders } from "./ghost-shaders.ts";
import { grownCapacity, slimCapacity } from "./grown-capacity.ts";
import { JoinedGlass } from "./joined-glass.ts";
import { NoteShapeLayer } from "./note-shapes.ts";
import { EnvelopeLines } from "./envelope-lines.ts";
import {
  RowMerge,
  RowShapes,
  drawTheSame,
  type LeftOutRows,
  type LevelRow,
  type MergedRows,
} from "./merged-rows.ts";
import { MirroredGeometries } from "./mirrored-geometry.ts";
import {
  MATRIX4_FLOATS,
  groupRunEnd,
  isVoxelized,
  CHUNK_STORAGE,
  pageOf,
  PageWriteScratch,
  PooledInstancePage,
  preservesLookSlotSharing,
  regroupedPage,
  STUD_BASIS_INDEX_MASK,
  TRANSLATION_FLOATS,
  usesAnyShape,
  writeMatrix4,
  type InstanceMarks,
  type InstancePage,
  type InstanceRuns,
} from "./instance-page.ts";
import { LIFTED_SRGB } from "./held-glyph.ts";
import { LookPipeline } from "./look-pipeline.ts";
import { PlanSceneBackend } from "./plan-scene-backend.ts";
import type { PlanPartMesh } from "./plan-level-parts.ts";
import { PlanWarmUp } from "./plan-warm-up.ts";
import {
  PLAN_CENTRE_X,
  PLAN_CENTRE_Z,
  PLAN_LDU_PER_PX,
  PLAN_REACH,
  PLAN_SCALE_FLOATS,
  PLAN_STUD_PITCH_PX,
} from "./plan-scale.ts";
import {
  BLOCKER_RENDER_ORDER,
  GHOST_HIT_RENDER_ORDER,
  GHOST_OUTLINE_RENDER_ORDER,
  HOVER_RENDER_ORDER,
  ISSUE_RENDER_ORDER,
  PLAN_HOVER_RENDER_ORDER,
  NOTE_FILL_RENDER_ORDER,
  PART_RENDER_ORDER,
  PLAN_TABLE_BODY_RENDER_ORDER,
  PLAN_TABLE_RIM_RENDER_ORDER,
  PLAN_TABLE_TOP_RENDER_ORDER,
  PLAN_VEHICLE_GLASS_RENDER_ORDER,
  PLAN_VEHICLE_RENDER_ORDER,
  REPLACED_OUTLINE_RENDER_ORDER,
  ROOM_FLOOR_RENDER_ORDER,
  SELECTION_RENDER_ORDER,
  STAGE_EXTENT_RENDER_ORDER,
} from "./render-orders.ts";
import { KeyOrderedChildren, opaqueSort, transparentSort } from "./tie-order.ts";
import { streetArrowMaterial, streetArrowMesh } from "./ghost-street-arrows.ts";
import { TransparentInstanceOrder } from "./transparent-instance-order.ts";
import { TRACK_END_ARROW_LENGTH_LDU, TrackEndArrows } from "./track-end-arrows.ts";
import { EdgeMarkers } from "./edge-markers.ts";
import { BoxStrokes, type StrokeStyle } from "./box-strokes.ts";
import { HATCHED, SOLID } from "./hatch.ts";
import {
  OUTLINED_EACH_UP_TO,
  PLAN_BLOCKER_STYLE,
  PLAN_SELECTION_STYLE,
  PlanSelection,
  emptyBox,
  enclose,
} from "./plan-selection.ts";
import {
  CONTRAST_COLORS,
  type Contrast,
  CUE_FITS_SRGB,
  CUE_REFUSED_SRGB,
  CUE_SELECTION_HALO_SRGB,
  CUE_SELECTION_SRGB,
  CUE_WARNS_SRGB,
} from "../design-tokens.ts";
import {
  GHOST_EDGE_SLOT,
  chunkEdgeSlot,
  edgeIdOf,
  packEdgeId,
  vehicleEdgeSlot,
  writeEdgeId,
} from "./edge-ids.ts";
import { fitInstancedSphere, RowBounds } from "./instance-spheres.ts";
import {
  MESH_KIND_BODY,
  MESH_KIND_FIXED,
  MESH_KIND_STUD,
  PooledMeshRows,
  shellIsDetailed,
  shownStateOf,
  type LevelGeometryCounts,
  type MeshPage,
  type ShownState,
} from "./mesh-page.ts";
import {
  fixedColorGeometries,
  inheritBodyGeometry,
  primitiveGeometry,
  hasStuddedBody,
  studdedBodyGeometry,
  studlessBodyGeometry,
  type FixedColorGeometry,
} from "./part-geometry.ts";
import {
  ColorIndexedMesh,
  LOOKUP_TEXELS_PER_ROW,
  OPAQUE_ALPHA,
  OPAQUE_PLASTIC,
  PlasticMaterials,
  materialLookOf,
  pieceStageAmber,
  type MaterialLook,
  UNTINTED,
  type MaterialTint,
  showPieceStageAmber,
  type StudLookups,
} from "./plastic-materials.ts";
import {
  STAGE_AMBER_HIDDEN,
  STAGE_AMBER_SHOWN,
  writePieceStageAmber,
} from "./piece-stage-amber.ts";
import { writeLookRotation } from "./look-rotation.ts";
import { writeOrthographicProjection } from "./orthographic-projection.ts";
import { CameraWorld } from "./camera-world.ts";
import { setQuarterTurns } from "./quarter-turn.ts";
import { RetiredRows } from "./retired-rows.ts";
import { RowsInView } from "./rows-in-view.ts";
import { SceneBounds } from "./scene-bounds.ts";
import {
  FIT_CENTRE_X,
  FIT_CENTRE_Z,
  FIT_REACH,
  FIT_SCENE_MAX_X,
  FIT_SCENE_MAX_Z,
  FIT_SCENE_MIN_X,
  FIT_SCENE_MIN_Z,
  ShadowFit,
} from "./shadow-fit.ts";
import { sampleShadowsOnlyWhileShown } from "./shown-shadows.ts";
import { StillShadowNode } from "./still-shadow-node.ts";
import { StudBasisTable } from "./stud-basis-table.ts";
import { STUD_FLAT_PITCH_PX, STUD_PITCH_LDU } from "./stud-detail.ts";
import { StudMesh, studGeometry } from "./stud-mesh.ts";
import { skyEnvironment } from "./sky-environment.ts";
import { isSoftwareRasterizer } from "./software-adapter.ts";

const FRAMES_BEFORE_WARM_UP = 30;
const REBASE_DISTANCE_CHUNKS = 8;
const SETTLED_EYE_MS = 250;
const RESTED_ROWS_MS = 300;
const MERGING_MS_PER_FRAME = 3;
const READY_LEVELS_WAIT_MS = 100;
const JOINING_GLASS_MS_PER_FRAME = 3;
const MOST_JOINED_GLASS_BYTES = 32_000_000;
const MOST_JOINED_GLASS_ITEMS = 256;
const MOST_MERGED_CHUNK_BYTES = 64_000_000;
const MOST_MERGED_VEHICLE_BYTES = 24_000_000;
const MOST_MERGED_ROW_BYTES = 250_000;
const SMALL_MERGED_ROW_BYTES = 60_000;
const BIG_MERGED_ROWS_SHARE = 0.75;
const NO_MERGE_WANTED = Number.POSITIVE_INFINITY;
const MERGE_WANTED = Number.NEGATIVE_INFINITY;
const VIEW_EYE_MOVED_AT = VIEW_FLOATS;
const VIEW_PLAN_STUD_PITCH = VIEW_FLOATS + 1;
const ORTHOGRAPHIC_RAY_NDC_Z = -1;
const PERSPECTIVE_RAY_NDC_Z = 0.5;
const BACKEND_VIEW_FLOATS = VIEW_FLOATS + 2;
const REBASE_LOG_LIMIT = 256;
const CAMERA_NEAR_LDU = 20;
const CAMERA_FAR_LDU = 400_000;
const SKY_COLOR = 0xd9e6f2;
const GROUND_BOUNCE_COLOR = 0x4a4a40;
const HEMISPHERE_INTENSITY = 1.4;
const SUN_INTENSITY = 2.8;
const PLASTIC_SUN_INTENSITY = 1.9;
const ENVIRONMENT_INTENSITY = 0.33;
const FILL_SKY_COLOR = 0xffffff;
const FILL_GROUND_COLOR = 0x8a8478;
const FILL_INTENSITY = 0.7;
const SUN_DIRECTION = new Vector3(-0.8, 1, 0.4);
const BOUNDS_FLOATS = 6;
const TRANSLATION_X = 12;
const SHADOW_MAP_SIZE = 2048;
const SHADOW_BIAS_LDU = 1;
const SHADOW_NORMAL_BIAS_TEXELS = 1.5;
const SHADOW_VIEW_REACH = 2;
const SHADOW_DEPTH_MARGIN_LDU = 100;
const SHADOW_LEAST_TOP_LDU = 480;
const SHADOW_PROJECTION_ROUNDING_ULPS = 16_384;
const SHADOW_PROJECTION_ROUNDING = SHADOW_PROJECTION_ROUNDING_ULPS * Number.EPSILON;
const SUN_TARGET_X = 0;
const SUN_TARGET_Y = 1;
const SUN_TARGET_Z = 2;
const SUN_POSITION_X = 3;
const SUN_POSITION_Y = 4;
const SUN_POSITION_Z = 5;
const AIMED_MIN_X = 6;
const AIMED_MAX_X = 7;
const AIMED_MIN_Y = 8;
const AIMED_MAX_Y = 9;
const AIMED_MIN_Z = 10;
const AIMED_MAX_Z = 11;
const SUN_AIM_FLOATS = 12;
const SHADOW_UP = new Vector3(0, 1, 0);
const SUN_TOWARD = SUN_DIRECTION.clone().normalize();
const SUN_ACROSS = new Vector3().crossVectors(SHADOW_UP, SUN_TOWARD).normalize();
const SUN_UP = new Vector3().crossVectors(SUN_TOWARD, SUN_ACROSS);
const NEAR_MIN_STUD_PITCH_PX = 12;
const MID_MIN_STUD_PITCH_PX = 2.3;
const TIER_LEAVE_SHARE = 0.9;
const TIER_NEAR = 0;
const TIER_MID = 1;
const TIER_FAR = 2;
const TIER_UNSET = 255;
const TIER_COUNT = 3;
const TIER_NAMES: ReadonlyArray<ChunkTier> = ["near", "mid", "far"];
const SPHERE_DOUBLES = 4;
const MESH_SPHERE_DOUBLES = 2 * SPHERE_DOUBLES;
const SPARE_CHUNK_RECORDS = 64;
const FLOAT_BYTES = 4;
const STUD_ROW_BYTES = (TRANSLATION_FLOATS + 1) * FLOAT_BYTES;
const NO_ROW_COUNTS = new Uint32Array(0);
const NO_ROW_FLAGS = new Uint8Array(0);
const NO_NEEDS = new ChunkNeeds([], []);
const NO_RUNS: InstanceRuns = {
  shape: new Uint16Array(0),
  lookSlot: new Uint8Array(0),
  instanceClass: new Uint8Array(0),
  start: new Uint32Array(0),
  end: new Uint32Array(0),
};
const EMPTY_PAGE: InstancePage = {
  originX: 0,
  originZ: 0,
  partCount: 0,
  instanceCount: 0,
  matrices: new Float32Array(0),
  linearColors: new Float32Array(0),
  colorIndex: new Uint32Array(0),
  voxelized: new Uint8Array(0),
  shape: new Uint16Array(0),
  studTranslations: new Float32Array(0),
  studBasisAndColorIndex: new Uint32Array(0),
  studMirrored: new Uint8Array(0),
  owners: new Uint32Array(0),
  partRuns: NO_RUNS,
  studRuns: NO_RUNS,
};
const SHARED_IDENTITY = frozen(matrixWithFrozenElements());
const REPLACED_OUTLINE_HALF_WIDTH_LDU = 2.5;
const SHARED_POSITION = frozen(new Vector3());
const SHARED_ROTATION = frozen(new Euler());
const SHARED_QUATERNION = frozen(new Quaternion());
const SHARED_SCALE = frozen(new Vector3(1, 1, 1));
const SHARED_UP = frozen(Object3D.DEFAULT_UP.clone());
const NO_CHILDREN = frozen<Object3D[]>([]);
const NO_ANIMATIONS = frozen<AnimationClip[]>([]);
const TIER_BY_NAME: Readonly<Record<ChunkTier, number>> = {
  near: TIER_NEAR,
  mid: TIER_MID,
  far: TIER_FAR,
};
const GHOST_OPACITY = 0.55;
const GHOST_WARNS_GLOW_SRGB = 0xb87a00;
const GHOST_TINTS: Readonly<Record<GhostTone, MaterialTint>> = {
  fits: UNTINTED,
  mates: UNTINTED,
  warns: { color: UNTINTED.color, emissive: GHOST_WARNS_GLOW_SRGB },
  refused: { color: UNTINTED.color, emissive: CUE_REFUSED_SRGB },
};
const GHOST_VERDICT_INKS: Readonly<Record<GhostTone, Color>> = {
  fits: new Color(CUE_FITS_SRGB),
  mates: new Color(CUE_FITS_SRGB),
  warns: new Color(CUE_WARNS_SRGB),
  refused: new Color(CUE_REFUSED_SRGB),
};
const HIGH_CONTRAST = CONTRAST_COLORS.high;
const CONTRAST_GHOST_TINTS: Readonly<Record<Contrast, Readonly<Record<GhostTone, MaterialTint>>>> =
  {
    standard: GHOST_TINTS,
    high: {
      ...GHOST_TINTS,
      refused: { color: UNTINTED.color, emissive: HIGH_CONTRAST.refused },
    },
  };
const CONTRAST_GHOST_INKS: Readonly<Record<Contrast, Readonly<Record<GhostTone, Color>>>> = {
  standard: GHOST_VERDICT_INKS,
  high: {
    fits: new Color(HIGH_CONTRAST.fits),
    mates: new Color(HIGH_CONTRAST.fits),
    warns: new Color(HIGH_CONTRAST.warns),
    refused: new Color(HIGH_CONTRAST.refused),
  },
};
const GHOST_FOOTPRINT_STROKE: StrokeStyle = {
  haloSrgb: CUE_SELECTION_HALO_SRGB,
  coreSrgb: CUE_FITS_SRGB,
  haloPx: 5,
  corePx: 2.5,
};
const GHOST_FOOTPRINT_LIFT_LDU = 1;
const PAST_STAGE_EMISSIVE = new Color(0xd97a00);
const GHOST_HIT_COLOR = CUE_REFUSED_SRGB;
const GHOST_HIT_OPACITY = 0.9;
const GHOST_PRECISE_COLOR = 0x00b8ff;
const SELECTION_STROKE: StrokeStyle = {
  haloSrgb: CUE_SELECTION_HALO_SRGB,
  coreSrgb: CUE_SELECTION_SRGB,
  haloPx: 5,
  corePx: 2.5,
};
const BLOCKER_STROKE: StrokeStyle = { ...SELECTION_STROKE, coreSrgb: CUE_REFUSED_SRGB };
const HOVER_STROKE: StrokeStyle = { coreSrgb: CUE_HOVER_SRGB, corePx: 1.5 };
const TRACK_END_LEAST_ARROW_PX = 16;
const HALF_FOV_TANGENT = Math.tan((CAMERA_FOV_DEGREES * Math.PI) / 360);
const FLOOR_COLOR = 0xd8d2c8;
const INACTIVE_FLOOR_COLOR = 0xe6e2dc;
const ROOM_OUTLINE_COLOR = 0x3a3a3a;
const TABLE_COLOR = 0xb58b5a;
const PLAN_TABLE_RIM_LIGHT = new Color(PLAN_TABLE_RIM_SRGB);
const PLAN_TABLE_RIM_LIGHTEN = 0.55;
const PLAN_TABLE_BODY_SHADE = 0.55;
const PLAN_TABLE_EDGE_SHADE = 0.35;
const PLAN_TABLE_RIM_LDU = 2 * STUD_LDU;
const PLAN_TABLE_BODY_LDU = 5 * PLATE_LDU;
const PLAN_TABLE_SHADOW_LDU = 1.5 * STUD_LDU;
const OBSTACLE_COLOR = 0xc0392b;
const OBSTACLE_OPACITY = 0.45;
const MARKER_COLOR = 0xf1c40f;
const PUBLIC_AISLE_COLOR = 0x2e86de;
const CREW_AISLE_COLOR = 0x27ae60;
const AISLE_OPACITY = 0.4;
const AISLE_THICKNESS_LDU = 2;
const ISSUE_COLOR = 0xe0115f;
const NO_BLOCKER_BOXES: ReadonlyArray<WorldBox> = [];

function sameWorldBoxes(a: ReadonlyArray<WorldBox>, b: ReadonlyArray<WorldBox>): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      !x ||
      !y ||
      x.minX !== y.minX ||
      x.minY !== y.minY ||
      x.minZ !== y.minZ ||
      x.maxX !== y.maxX ||
      x.maxY !== y.maxY ||
      x.maxZ !== y.maxZ
    ) {
      return false;
    }
  }
  return true;
}
const WITHIN_REACH_COLOR = 0x56b4e9;
const WITHIN_REACH_OPACITY = 0.2;
const BEYOND_REACH_COLOR = 0xff5a00;
const BEYOND_REACH_OPACITY = 0.7;
const RECT_CORNERS = 4;
const RECT_TRIANGLE_CORNERS = 6;
const FLOOR_THICKNESS_LDU = 10;
const GRID_LIFT_LDU = 0.5;
const NDC_DEPTH_LIMIT = 1;
const REVERSED_NEAR_NDC_Z = 1;
const REVERSED_FAR_NDC_Z = 0;

interface Anchored {
  readonly object: Group | LineSegments | Mesh;
  readonly x: number;
  readonly z: number;
}

interface MovableAnchor {
  readonly object: Mesh;
  x: number;
  z: number;
}

function lineSegments(positions: number[], color: number): LineSegments {
  const geometry = new LineGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  return new LineSegments(geometry, new LineBasicNodeMaterial({ color }));
}

function translucent(color: number, opacity: number): MeshStandardNodeMaterial {
  return new MeshStandardNodeMaterial({ color, transparent: true, opacity, depthWrite: false });
}

function boxMesh(
  box: WorldBox,
  anchorX: number,
  anchorZ: number,
  material: MeshStandardNodeMaterial,
): Mesh {
  const mesh = new Mesh(
    new BoxGeometry(box.maxX - box.minX, box.maxY - box.minY, box.maxZ - box.minZ),
    material,
  );
  mesh.position.set(
    (box.minX + box.maxX) / 2 - anchorX,
    (box.minY + box.maxY) / 2,
    (box.minZ + box.maxZ) / 2 - anchorZ,
  );
  return mesh;
}

function flatRects(
  rects: Float64Array,
  y: number,
  anchorX: number,
  anchorZ: number,
  color: number,
  opacity: number,
): Mesh {
  const count = Math.floor(rects.length / RECT_CORNERS);
  const positions = new Float32Array(count * RECT_CORNERS * 3);
  const indices = new Uint32Array(count * RECT_TRIANGLE_CORNERS);
  for (let r = 0; r < count; r++) {
    const minX = (rects[r * RECT_CORNERS] ?? 0) - anchorX;
    const minZ = (rects[r * RECT_CORNERS + 1] ?? 0) - anchorZ;
    const maxX = (rects[r * RECT_CORNERS + 2] ?? 0) - anchorX;
    const maxZ = (rects[r * RECT_CORNERS + 3] ?? 0) - anchorZ;
    positions.set([minX, y, minZ, maxX, y, minZ, maxX, y, maxZ, minX, y, maxZ], r * 12);
    const base = r * RECT_CORNERS;
    indices.set([base, base + 2, base + 1, base, base + 3, base + 2], r * RECT_TRIANGLE_CORNERS);
  }
  const geometry = new LineGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setIndex(new BufferAttribute(indices, 1));
  const mesh = new Mesh(
    geometry,
    new MeshBasicNodeMaterial({
      color,
      transparent: true,
      opacity,
      depthTest: false,
      depthWrite: false,
      side: DoubleSide,
    }),
  );
  mesh.renderOrder = NOTE_FILL_RENDER_ORDER;
  mesh.frustumCulled = false;
  return mesh;
}

class PlanQuads {
  private readonly positions: number[] = [];
  private readonly colors: number[] = [];
  private readonly indices: number[] = [];

  get empty(): boolean {
    return this.indices.length === 0;
  }

  quad(corners: ReadonlyArray<number>, color: Color | null): void {
    const base = this.positions.length / 3;
    this.positions.push(...corners);
    if (color) for (let c = 0; c < 4; c++) this.colors.push(color.r, color.g, color.b);
    this.indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }

  flat(x0: number, z0: number, x1: number, z1: number, y: number, color: Color | null): void {
    if (x1 <= x0 || z1 <= z0) return;
    this.quad([x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1], color);
  }

  geometry(): LineGeometry {
    const geometry = new LineGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(this.positions, 3));
    if (this.colors.length > 0)
      geometry.setAttribute("color", new Float32BufferAttribute(this.colors, 3));
    geometry.setIndex(this.indices);
    return geometry;
  }

  mesh(material: MeshBasicNodeMaterial, renderOrder: number): Mesh {
    const mesh = new Mesh(this.geometry(), material);
    mesh.renderOrder = renderOrder;
    return mesh;
  }
}

interface FlatRect {
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
}

function outsideTable(rect: FlatRect, table: WorldBox): FlatRect[] {
  const x0 = Math.max(rect.x0, table.minX);
  const x1 = Math.min(rect.x1, table.maxX);
  const z0 = Math.max(rect.z0, table.minZ);
  const z1 = Math.min(rect.z1, table.maxZ);
  if (x0 >= x1 || z0 >= z1) return [rect];
  return [
    { x0: rect.x0, z0: rect.z0, x1: x0, z1: rect.z1 },
    { x0: x1, z0: rect.z0, x1: rect.x1, z1: rect.z1 },
    { x0, z0: rect.z0, x1, z1: z0 },
    { x0, z0: z1, x1, z1: rect.z1 },
  ].filter((part) => part.x1 > part.x0 && part.z1 > part.z0);
}

function planTableShadowRects(table: WorldBox, tables: ReadonlyArray<WorldBox>): FlatRect[] {
  const grow = PLAN_TABLE_SHADOW_LDU;
  let rects: FlatRect[] = [
    { x0: table.maxX, z0: table.minZ, x1: table.maxX + grow, z1: table.maxZ + grow },
    { x0: table.minX, z0: table.maxZ, x1: table.maxX, z1: table.maxZ + grow },
  ];
  for (const other of tables) rects = rects.flatMap((rect) => outsideTable(rect, other));
  return rects;
}

interface TableEdge {
  readonly alongX: boolean;
  readonly at: number;
  readonly from: number;
  readonly to: number;
  readonly inward: 1 | -1;
}

function coveredAlong(edge: TableEdge, other: WorldBox): [number, number] | null {
  const [acrossMin, acrossMax, alongMin, alongMax] = edge.alongX
    ? [other.minZ, other.maxZ, other.minX, other.maxX]
    : [other.minX, other.maxX, other.minZ, other.maxZ];
  const across =
    edge.inward === 1
      ? acrossMin < edge.at && acrossMax >= edge.at
      : acrossMax > edge.at && acrossMin <= edge.at;
  if (!across) return null;
  const from = Math.max(edge.from, alongMin);
  const to = Math.min(edge.to, alongMax);
  return from < to ? [from, to] : null;
}

function openTableEdges(table: WorldBox, tables: ReadonlyArray<WorldBox>): TableEdge[] {
  const sides: TableEdge[] = [
    { alongX: true, at: table.minZ, from: table.minX, to: table.maxX, inward: 1 },
    { alongX: true, at: table.maxZ, from: table.minX, to: table.maxX, inward: -1 },
    { alongX: false, at: table.minX, from: table.minZ, to: table.maxZ, inward: 1 },
    { alongX: false, at: table.maxX, from: table.minZ, to: table.maxZ, inward: -1 },
  ];
  return sides.flatMap((side) => {
    let open = [side];
    for (const other of tables) {
      if (other === table) continue;
      open = open.flatMap((edge) => {
        const covered = coveredAlong(edge, other);
        if (!covered) return [edge];
        return [
          { ...edge, to: covered[0] },
          { ...edge, from: covered[1] },
        ].filter((part) => part.from < part.to);
      });
    }
    return open;
  });
}

function edgePoint(edge: TableEdge, along: number, inset: number): [number, number] {
  const across = edge.at + inset * edge.inward;
  return edge.alongX ? [along, across] : [across, along];
}

function planTableBodyAndRim(
  bodies: PlanQuads,
  rims: PlanQuads,
  table: WorldBox,
  open: ReadonlyArray<TableEdge>,
  x: number,
  z: number,
  srgb: number,
): void {
  const top = table.maxY;
  const bottom = top - Math.min(PLAN_TABLE_BODY_LDU, top - table.minY);
  const rim = Math.min(
    PLAN_TABLE_RIM_LDU,
    (table.maxX - table.minX) / 4,
    (table.maxZ - table.minZ) / 4,
  );
  const bodyColor = new Color(srgb).multiplyScalar(PLAN_TABLE_BODY_SHADE);
  const rimColor = new Color(srgb).lerp(PLAN_TABLE_RIM_LIGHT, PLAN_TABLE_RIM_LIGHTEN);
  for (const edge of open) {
    const [ax, az] = edgePoint(edge, edge.from, 0);
    const [bx, bz] = edgePoint(edge, edge.to, 0);
    bodies.quad(
      [ax - x, top, az - z, bx - x, top, bz - z, bx - x, bottom, bz - z, ax - x, bottom, az - z],
      bodyColor,
    );
    const [cx, cz] = edgePoint(edge, edge.to, rim);
    rims.flat(
      Math.min(ax, cx) - x,
      Math.min(az, cz) - z,
      Math.max(ax, cx) - x,
      Math.max(az, cz) - z,
      top,
      rimColor,
    );
  }
}

function planTableEdges(
  overlay: PlanOverlay,
  tables: ReadonlyArray<WorldBox>,
  x: number,
  z: number,
): LineSegments {
  const positions: number[] = [];
  const colors: number[] = [];
  for (const table of overlay.tables) {
    const y = table.maxY + GRID_LIFT_LDU;
    const color = new Color(table.srgb ?? TABLE_COLOR).multiplyScalar(PLAN_TABLE_EDGE_SHADE);
    for (const edge of openTableEdges(table, tables)) {
      const [ax, az] = edgePoint(edge, edge.from, 0);
      const [bx, bz] = edgePoint(edge, edge.to, 0);
      positions.push(ax - x, y, az - z, bx - x, y, bz - z);
      colors.push(color.r, color.g, color.b, color.r, color.g, color.b);
    }
  }
  const geometry = new LineGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
  const edges = new LineSegments(geometry, new LineBasicNodeMaterial({ vertexColors: true }));
  edges.renderOrder = STAGE_EXTENT_RENDER_ORDER;
  return edges;
}

function disposeTree(root: Anchored["object"]): void {
  root.traverse((child) => {
    if (child instanceof Mesh || child instanceof LineSegments) {
      child.geometry.dispose();
      const material: unknown = child.material;
      if (
        material instanceof MeshStandardNodeMaterial ||
        material instanceof MeshBasicNodeMaterial ||
        material instanceof LineBasicNodeMaterial
      )
        material.dispose();
    }
  });
}

function webGpuDevice(backend: unknown): GPUDevice | undefined {
  if (typeof backend !== "object" || backend === null || !("device" in backend)) return undefined;
  const device: unknown = backend.device;
  return typeof GPUDevice !== "undefined" && device instanceof GPUDevice ? device : undefined;
}

function webGl2Context(backend: unknown): WebGL2RenderingContext | undefined {
  if (typeof backend !== "object" || backend === null || !("gl" in backend)) return undefined;
  const gl: unknown = backend.gl;
  return typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext
    ? gl
    : undefined;
}

function gpuTextureLimit(renderer: WebGPURenderer): number {
  const device = webGpuDevice(renderer.backend);
  if (device) return device.limits.maxTextureDimension2D;
  const gl = webGl2Context(renderer.backend);
  const limit: unknown = gl?.getParameter(gl.MAX_TEXTURE_SIZE);
  return typeof limit === "number" ? limit : Number.POSITIVE_INFINITY;
}

function largestPixelRatio(renderer: WebGPURenderer): number {
  const { x: width, y: height } = renderer.getSize(new Vector2());
  return gpuTextureLimit(renderer) / Math.max(width, height);
}

function nodeFrameOf(renderer: WebGPURenderer): NodeFrame {
  const nodes: unknown = Reflect.get(renderer, "_nodes");
  const frame: unknown =
    typeof nodes === "object" && nodes !== null && "nodeFrame" in nodes
      ? nodes.nodeFrame
      : undefined;
  if (frame instanceof NodeFrame) return frame;
  throw new Error("this three.js renderer keeps no node frame to start each drawn frame on");
}

class PartGeometries {
  private studded: BufferGeometry | undefined;
  private studdedBuilt = false;

  constructor(
    readonly source: PartAsset,
    readonly body: BufferGeometry | undefined,
    readonly hasBodyRow: boolean,
    readonly fixed: ReadonlyArray<FixedColorGeometry>,
    private readonly studMeshes: ReadonlyArray<MeshArrays>,
  ) {}

  studdedBody(): BufferGeometry | undefined {
    if (!this.studdedBuilt) {
      this.studded = studdedBodyGeometry(this.source, this.studMeshes);
      this.studdedBuilt = true;
    }
    return this.studded;
  }

  dispose(): void {
    this.body?.dispose();
    this.studded?.dispose();
    for (const fixed of this.fixed) fixed.geometry.dispose();
  }
}

interface LevelGeometries {
  parts: Array<PartGeometries | undefined>;
  studs: ReadonlyArray<BufferGeometry>;
  studMeshes: ReadonlyArray<MeshArrays>;
}

function emptyLevel(): LevelGeometries {
  return { parts: [], studs: [], studMeshes: [] };
}

function hasTriangles(geometry: BufferGeometry): boolean {
  return (geometry.index?.count ?? 0) > 0;
}

function disposePart(part: PartGeometries | undefined): void {
  part?.dispose();
}

function disposeLevel(level: LevelGeometries): void {
  for (const part of level.parts) disposePart(part);
  for (const stud of level.studs) stud.dispose();
}

function pageNeeds(page: InstancePage, tiered: boolean, blendingLooks: Uint8Array): ChunkNeeds {
  const needs = new ChunkNeedsBuilder(TIER_COUNT);
  writeNeeds(page, tiered, blendingLooks, needs);
  return needs.build();
}

function writeNeeds(
  page: InstancePage,
  tiered: boolean,
  blendingLooks: Uint8Array,
  needs: NeedSink,
): void {
  const runs = page.partRuns;
  const count = runs.shape.length;
  let first = 0;
  while (first < count) {
    const p = runs.shape[first] ?? 0;
    const next = groupRunEnd(runs, first);
    needs.need(TIER_NEAR, "detailed", p);
    if (tiered) {
      const blends = blendingLooks[runs.lookSlot[first] ?? 0] === 1;
      for (let run = first; run < next; run++) {
        const c = runs.instanceClass[run] ?? 0;
        const level: PaletteLevel = shellIsDetailed(c, blends) ? "detailed" : "far";
        needs.need(TIER_MID, level, p);
        if (!isVoxelized(c)) needs.need(TIER_FAR, level, p);
      }
    }
    first = next;
  }
}

function needsSameNearParts(needs: ChunkNeeds, page: InstancePage, seen: Uint8Array): boolean {
  if (needs.farAt(TIER_NEAR).length !== 0) return false;
  const near = needs.detailedAt(TIER_NEAR);
  const runs = page.partRuns;
  let distinct = 0;
  for (let first = 0; first < runs.shape.length; first = groupRunEnd(runs, first)) {
    const part = runs.shape[first] ?? 0;
    if (seen[part] === 0) {
      seen[part] = 1;
      distinct++;
    }
  }
  let same = distinct === near.length;
  for (let i = 0; same && i < near.length; i++) same = seen[near[i] ?? 0] === 1;
  for (let first = 0; first < runs.shape.length; first = groupRunEnd(runs, first)) {
    seen[runs.shape[first] ?? 0] = 0;
  }
  return same;
}

class GhostPartRow {
  active = false;
  filled = 0;
  fitBound = false;
  fitMatrices: InstancedBufferAttribute | null = null;
  fitColors: InstancedBufferAttribute | null = null;
  fitColorIndices: InstancedBufferAttribute | null = null;
  fitAmber: InstancedBufferAttribute | null = null;
  materials: PlasticMaterials | null = null;
  look: MaterialLook | null = null;
  alpha = -1;
  material: MeshStandardNodeMaterial | null = null;

  constructor(
    readonly meshKind: number,
    readonly shape: number,
    readonly geometryIndex: number,
    readonly lookSlot: number,
    readonly mirrored: number,
    readonly mesh: InstancedMesh,
    readonly matrices: InstancedBufferAttribute,
    readonly colors: InstancedBufferAttribute | undefined,
    readonly colorIndices: InstancedBufferAttribute,
    readonly amber: InstancedBufferAttribute,
    readonly capacity: number,
  ) {}

  matches(meshes: MeshPage, row: number): boolean {
    return (
      this.meshKind === meshes.kind[row] &&
      this.shape === meshes.shape[row] &&
      this.geometryIndex === meshes.geometryIndex[row] &&
      this.lookSlot === meshes.lookSlot[row] &&
      this.mirrored === meshes.mirrored[row]
    );
  }
}

class GhostStudRow {
  active = false;
  filled = 0;
  fitBound = false;
  fitTranslations: InstancedBufferAttribute | null = null;
  fitBasisAndColorIndex: InstancedBufferAttribute | null = null;
  fitAmber: InstancedBufferAttribute | null = null;
  materials: PlasticMaterials | null = null;
  look: MaterialLook | null = null;
  material: MeshStandardNodeMaterial | null = null;

  constructor(
    readonly primitive: number,
    readonly lookSlot: number,
    readonly mirrored: number,
    readonly mesh: StudMesh,
    readonly translations: InstancedBufferAttribute,
    readonly basisAndColorIndex: InstancedBufferAttribute,
    readonly source: BufferGeometry,
    readonly amber: InstancedBufferAttribute,
    readonly capacity: number,
  ) {}

  matches(meshes: MeshPage, row: number): boolean {
    return (
      this.primitive === meshes.shape[row] &&
      this.lookSlot === meshes.lookSlot[row] &&
      this.mirrored === meshes.mirrored[row]
    );
  }
}

function copyRange(
  source: ArrayLike<number>,
  from: number,
  length: number,
  target: InstancedBufferAttribute,
): void {
  const array = target.array;
  for (let i = 0; i < length; i++) array[i] = source[from + i] ?? 0;
  target.needsUpdate = true;
}

const QUARTER_COS = Float64Array.of(1, 0, -1, 0);
const QUARTER_SIN = Float64Array.of(0, 1, 0, -1);

function relativeFit(
  out: Float64Array,
  ghost: ArrayLike<number>,
  fit: FitGhostPose,
  originX: number,
  originZ: number,
): void {
  const turn = ((fit.rot % 4) + 4) % 4;
  const fc = QUARTER_COS[turn] ?? 1;
  const fs = QUARTER_SIN[turn] ?? 0;
  const gc = ghost[0] ?? 1;
  const gs = ghost[8] ?? 0;
  const dx = fit.x - originX - (ghost[12] ?? 0);
  const dy = fit.yLdu - (ghost[13] ?? 0);
  const dz = fit.z - originZ - (ghost[14] ?? 0);
  out[0] = gc * fc + gs * fs;
  out[1] = 0;
  out[2] = -gs * fc + gc * fs;
  out[3] = 0;
  out[4] = 0;
  out[5] = 1;
  out[6] = 0;
  out[7] = 0;
  out[8] = gc * fs - gs * fc;
  out[9] = 0;
  out[10] = gs * fs + gc * fc;
  out[11] = 0;
  out[12] = gc * dx - gs * dz;
  out[13] = dy;
  out[14] = gs * dx + gc * dz;
  out[15] = 1;
}

function fitCopy(attribute: InstancedBufferAttribute, n: number): InstancedBufferAttribute {
  const Ctor = attribute.array.constructor as typeof Float32Array;
  return new InstancedBufferAttribute(new Ctor(2 * n * attribute.itemSize), attribute.itemSize);
}

function copyFitTwice(
  source: InstancedBufferAttribute,
  target: InstancedBufferAttribute,
  n: number,
): void {
  const from = source.array;
  const to = target.array;
  const length = n * source.itemSize;
  for (let i = 0; i < length; i++) {
    const value = from[i] ?? 0;
    to[i] = value;
    to[length + i] = value;
  }
  target.needsUpdate = true;
}

function ghostHolder(): Group {
  const holder = new Group();
  holder.matrixAutoUpdate = false;
  holder.visible = false;
  return holder;
}

function frozen<T extends object>(value: T): T {
  Object.freeze(value);
  return value;
}

function matrixWithFrozenElements(): Matrix4 {
  const matrix = new Matrix4();
  matrix.elements = frozen<Matrix4Tuple>([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  return matrix;
}

function shareIdentityOnParent(mesh: Mesh, parent: Object3D): void {
  mesh.matrix = SHARED_IDENTITY;
  mesh.matrixWorld = parent.matrixWorld;
  mesh.matrixWorldAutoUpdate = false;
  Object.defineProperties(mesh, {
    position: { configurable: true, enumerable: true, value: SHARED_POSITION },
    rotation: { configurable: true, enumerable: true, value: SHARED_ROTATION },
    quaternion: { configurable: true, enumerable: true, value: SHARED_QUATERNION },
    scale: { configurable: true, enumerable: true, value: SHARED_SCALE },
  });
  mesh.up = SHARED_UP;
  mesh.children = NO_CHILDREN;
  mesh.animations = NO_ANIMATIONS;
}

function pageBox(page: InstancePage, partBounds: Float32Array, out: Float64Array): Float64Array {
  out.fill(0);
  const m = page.matrices;
  for (let i = 0; i < page.partCount; i++) {
    const s = i * MATRIX4_FLOATS;
    const o = (page.shape[i] ?? 0) * BOUNDS_FLOATS;
    for (let row = 0; row < 3; row++) {
      let centre = m[s + TRANSLATION_X + row] ?? 0;
      let half = 0;
      for (let axis = 0; axis < 3; axis++) {
        const low = partBounds[o + axis] ?? 0;
        const high = partBounds[o + 3 + axis] ?? 0;
        const scale = m[s + axis * 4 + row] ?? 0;
        centre += scale * ((low + high) / 2);
        half += Math.abs(scale) * ((high - low) / 2);
      }
      const low = centre - half;
      const high = centre + half;
      if (i === 0 || low < (out[row] ?? 0)) out[row] = low;
      if (i === 0 || high > (out[row + 3] ?? 0)) out[row + 3] = high;
    }
  }
  return out;
}

interface ExtentLdu {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

function widenExtent(extent: ExtentLdu, x: number, y: number, z: number): void {
  extent.minX = Math.min(extent.minX, x);
  extent.maxX = Math.max(extent.maxX, x);
  extent.minY = Math.min(extent.minY, y);
  extent.maxY = Math.max(extent.maxY, y);
  extent.minZ = Math.min(extent.minZ, z);
  extent.maxZ = Math.max(extent.maxZ, z);
}

const scratchPageBox = new Float64Array(BOUNDS_FLOATS);

function writePageExtent(extent: ExtentLdu, page: InstancePage, partBounds: Float32Array): void {
  extent.minX = Number.POSITIVE_INFINITY;
  extent.maxX = Number.NEGATIVE_INFINITY;
  extent.minY = Number.POSITIVE_INFINITY;
  extent.maxY = Number.NEGATIVE_INFINITY;
  extent.minZ = Number.POSITIVE_INFINITY;
  extent.maxZ = Number.NEGATIVE_INFINITY;
  if (page.partCount > 0) {
    const box = pageBox(page, partBounds, scratchPageBox);
    widenExtent(extent, page.originX + (box[0] ?? 0), box[1] ?? 0, page.originZ + (box[2] ?? 0));
    widenExtent(extent, page.originX + (box[3] ?? 0), box[4] ?? 0, page.originZ + (box[5] ?? 0));
  }
  const studs = page.studTranslations;
  for (let t = 0; t < studs.length; t += TRANSLATION_FLOATS) {
    widenExtent(
      extent,
      page.originX + (studs[t] ?? 0),
      studs[t + 1] ?? 0,
      page.originZ + (studs[t + 2] ?? 0),
    );
  }
}

function shadeBy(mesh: Mesh, { depthWrite }: Material): void {
  mesh.receiveShadow = depthWrite;
  mesh.castShadow = depthWrite && !(mesh instanceof StudMesh);
}

function disposeDescendants(root: Object3D): void {
  const { children } = root;
  for (let c = 0; c < children.length; c++) {
    const child = children[c];
    if (!child) continue;
    child.dispose();
    disposeDescendants(child);
  }
}

const LOOKUP_TEXEL_FLOATS = 4;
const LUMINANCE_FULL = 255;

function lookupTexture(data: Float32Array): DataTexture {
  const texels = data.length / LOOKUP_TEXEL_FLOATS;
  const width = Math.min(texels, LOOKUP_TEXELS_PER_ROW);
  const result = new DataTexture(data, width, Math.ceil(texels / width), RGBAFormat, FloatType);
  result.magFilter = NearestFilter;
  result.minFilter = NearestFilter;
  result.generateMipmaps = false;
  result.flipY = false;
  result.unpackAlignment = 1;
  result.colorSpace = NoColorSpace;
  result.needsUpdate = true;
  return result;
}

function refreshLookup(node: TextureNode, data: Float32Array): void {
  const current = node.value;
  const image = current.image as { data: Float32Array; width: number; height: number };
  if (image.data.length === data.length) {
    image.data = data;
    current.needsUpdate = true;
    return;
  }
  current.dispose();
  node.value = lookupTexture(data);
}

function linearFromSrgb(srgb: Uint8Array, scratch: Color): Float32Array<ArrayBuffer> {
  const linear = new Float32Array(srgb.length);
  for (let o = 0; o < srgb.length; o += COLOR_CHANNELS) {
    scratch.setRGB(
      (srgb[o] ?? 0) / 255,
      (srgb[o + 1] ?? 0) / 255,
      (srgb[o + 2] ?? 0) / 255,
      SRGBColorSpace,
    );
    linear[o] = scratch.r;
    linear[o + 1] = scratch.g;
    linear[o + 2] = scratch.b;
  }
  return linear;
}

function grainMixed(
  base: Float32Array<ArrayBuffer>,
  grain: Float32Array,
  fraction: Float32Array,
): Float32Array<ArrayBuffer> {
  for (let o = 0; o < base.length; o++) {
    const f = fraction[Math.floor(o / COLOR_CHANNELS)] ?? 0;
    base[o] = (base[o] ?? 0) * (1 - f) + (grain[o] ?? 0) * f;
  }
  return base;
}

function glowOf(linear: Float32Array, luminance: Uint8Array): Float32Array {
  const glow = new Float32Array(linear.length);
  for (let o = 0; o < linear.length; o++) {
    glow[o] =
      (linear[o] ?? 0) * ((luminance[Math.floor(o / COLOR_CHANNELS)] ?? 0) / LUMINANCE_FULL);
  }
  return glow;
}

function opaqueLookup(linear: Float32Array, colorCount: number): Float32Array {
  const lookup = new Float32Array(lookupLength(colorCount));
  for (let c = 0; c < colorCount; c++) {
    const o = c * COLOR_CHANNELS;
    lookup.set(linear.subarray(o, o + COLOR_CHANNELS), c * LOOKUP_TEXEL_FLOATS);
    lookup[c * LOOKUP_TEXEL_FLOATS + COLOR_CHANNELS] = 1;
  }
  return lookup;
}

function lookupLength(texels: number): number {
  const used = Math.max(texels, 1);
  const width = Math.min(used, LOOKUP_TEXELS_PER_ROW);
  return width * Math.ceil(used / width) * LOOKUP_TEXEL_FLOATS;
}

interface PaletteCounts {
  readonly detailed: LevelGeometryCounts;
  readonly far: LevelGeometryCounts;
}

function levelCountsOf(level: LevelGeometries): LevelGeometryCounts {
  const parts = level.parts.length;
  const present = new Uint8Array(parts);
  const bodyCount = new Uint8Array(parts);
  const fixedCount = new Uint16Array(parts);
  level.parts.forEach((part, p) => {
    if (!part) return;
    present[p] = 1;
    bodyCount[p] = part.hasBodyRow ? 1 : 0;
    fixedCount[p] = part.fixed.length;
  });
  return {
    parts: { present, bodyCount, fixedCount },
    studs: new Uint8Array(level.studs.length).fill(1),
  };
}

type DrawnState = Exclude<ShownState, "hidden">;

const sphereScratch = new Float64Array(SPHERE_DOUBLES);

function sphereValues(sphere: Sphere): Float64Array {
  sphereScratch[0] = sphere.center.x;
  sphereScratch[1] = sphere.center.y;
  sphereScratch[2] = sphere.center.z;
  sphereScratch[3] = sphere.radius;
  return sphereScratch;
}

class SwapColumns {
  readonly nearGeometry: Array<BufferGeometry | null> = [];
  readonly nearMaterial: Array<Material | null> = [];
  readonly shellGeometry: Array<BufferGeometry | null> = [];
  readonly shellMaterial: Array<Material | null> = [];
  nearCount: Uint32Array = NO_ROW_COUNTS;
  shellCount: Uint32Array = NO_ROW_COUNTS;
  shellAtFar: Uint8Array = NO_ROW_FLAGS;
  boundingSpheres = new Float64Array(0);
  private kind: Uint8Array = NO_ROW_FLAGS;

  reset(meshes: MeshPage, rows: number): void {
    this.kind = meshes.kind;
    this.nearCount = meshes.nearCount;
    this.shellCount = meshes.shellCount;
    this.shellAtFar = meshes.shellAtFar;
    for (let row = 0; row < rows; row++) {
      this.nearGeometry[row] = null;
      this.nearMaterial[row] = null;
      this.shellGeometry[row] = null;
      this.shellMaterial[row] = null;
    }
    const doubles = rows * MESH_SPHERE_DOUBLES;
    if (doubles > this.boundingSpheres.length) {
      this.boundingSpheres = new Float64Array(grownCapacity(this.boundingSpheres.length, doubles));
    }
  }

  capture(
    row: number,
    state: DrawnState,
    geometry: BufferGeometry,
    material: Material,
    sphere: Sphere | null,
  ): void {
    if (!sphere) throw new Error(`mesh row ${row} has no bounding sphere`);
    const o = row * MESH_SPHERE_DOUBLES + (state === "near" ? 0 : SPHERE_DOUBLES);
    const spheres = this.boundingSpheres;
    spheres[o] = sphere.center.x;
    spheres[o + 1] = sphere.center.y;
    spheres[o + 2] = sphere.center.z;
    spheres[o + 3] = sphere.radius;
    if (state === "near") {
      this.nearGeometry[row] = geometry;
      this.nearMaterial[row] = material;
    } else {
      this.shellGeometry[row] = geometry;
      this.shellMaterial[row] = material;
    }
  }

  hasShell(row: number): boolean {
    return (this.shellCount[row] ?? 0) > 0;
  }

  isShownFar(row: number): boolean {
    return this.hasShell(row) && this.shellAtFar[row] === 1;
  }

  holdSpheres(row: number, group: ChunkGroup): void {
    const at = row * MESH_SPHERE_DOUBLES;
    if (this.nearGeometry[row]) group.holdSphere(this.boundingSpheres, at);
    if (this.shellGeometry[row]) group.holdSphere(this.boundingSpheres, at + SPHERE_DOUBLES);
  }

  stateAt(row: number, tier: ChunkTier): ShownState {
    const hasNear = (this.nearCount[row] ?? 0) > 0;
    return shownStateOf(hasNear, this.hasShell(row), this.shellAtFar[row] === 1, tier);
  }

  geometryOf(row: number, state: DrawnState): BufferGeometry {
    const geometry = (state === "near" ? this.nearGeometry : this.shellGeometry)[row];
    if (!geometry) throw new Error(`mesh row ${row} has no ${state} state`);
    return geometry;
  }

  show(row: number, mesh: Mesh, sphere: Sphere | null, tier: ChunkTier, studs: boolean): void {
    if (!studs && this.kind[row] === MESH_KIND_STUD) {
      mesh.visible = false;
      return;
    }
    const nearCount = this.nearCount[row] ?? 0;
    const shellCount = this.shellCount[row] ?? 0;
    const state = this.stateAt(row, tier);
    mesh.visible = state !== "hidden";
    if (state === "hidden") return;
    const near = state === "near";
    const geometry = this.geometryOf(row, state);
    const material = near ? this.nearMaterial[row] : this.shellMaterial[row];
    if (!material) throw new Error(`mesh row ${row} has no ${state} state`);
    const count = near ? nearCount : shellCount;
    const countsDiffer = nearCount !== shellCount;
    if (
      mesh.geometry === geometry &&
      mesh.material === material &&
      (!countsDiffer || mesh.count === count)
    ) {
      return;
    }
    mesh.geometry = geometry;
    mesh.material = material;
    if (countsDiffer) mesh.count = count;
    shadeBy(mesh, material);
    if (!sphere) return;
    const o = row * MESH_SPHERE_DOUBLES + (near ? 0 : SPHERE_DOUBLES);
    const spheres = this.boundingSpheres;
    sphere.center.set(spheres[o] ?? 0, spheres[o + 1] ?? 0, spheres[o + 2] ?? 0);
    sphere.radius = spheres[o + 3] ?? 0;
  }
}

const NO_EARLIER_NEEDS = -1;

class EarlierNeeds {
  private needsA: ChunkNeeds | null = null;
  private needsB: ChunkNeeds | null = null;
  private needsC: ChunkNeeds | null = null;
  private oldest = 0;

  matching(match: NeedsMatch): number {
    if (match.matches(this.needsA)) return 0;
    if (match.matches(this.needsB)) return 1;
    if (match.matches(this.needsC)) return 2;
    return NO_EARLIER_NEEDS;
  }

  swap(slot: number, current: ChunkNeeds): ChunkNeeds | null {
    const at = slot === NO_EARLIER_NEEDS ? this.oldest : slot;
    const found = slot === NO_EARLIER_NEEDS ? null : this.at(at);
    if (slot === NO_EARLIER_NEEDS) this.oldest = (this.oldest + 1) % EARLIER_NEEDS_KEPT;
    if (at === 0) this.needsA = current;
    else if (at === 1) this.needsB = current;
    else this.needsC = current;
    return found;
  }

  private at(slot: number): ChunkNeeds | null {
    return slot === 0 ? this.needsA : slot === 1 ? this.needsB : this.needsC;
  }
}

const EARLIER_NEEDS_KEPT = 3;

const NO_OWNERS: ReadonlyArray<number> = [];

class RowMerging {
  bytes = 0;
  nextAt = NO_MERGE_WANTED;
  glassWaits = false;
  readonly outOfRoom = new Set<ChunkRecord>();
  readonly holders = new Set<ChunkRecord>();
  readonly spare: MergedRows[] = [];

  constructor(readonly mostBytes: number) {}

  disposeSpare(): void {
    for (let i = 0; i < this.spare.length; i++) this.spare[i]?.giveBack();
    this.spare.length = 0;
  }

  mostBytesWith(rowBytes: number): number {
    return rowBytes > SMALL_MERGED_ROW_BYTES
      ? this.mostBytes * BIG_MERGED_ROWS_SHARE
      : this.mostBytes;
  }
}

function isNumberedAt(swaps: SwapColumns, row: number, tier: number): boolean {
  return tier === TIER_NEAR ? (swaps.nearCount[row] ?? 0) > 0 : swaps.hasShell(row);
}

interface GlassOfLook {
  readonly look: MaterialLook;
  readonly rows: ColorIndexedMesh[];
  items: number;
}

function mergeCovers(mergedTier: number, tier: number): boolean {
  return tier === mergedTier || (mergedTier === TIER_MID && tier === TIER_FAR);
}

function mergesOverlap(a: number, b: number): boolean {
  return mergeCovers(a, b) || mergeCovers(b, a);
}

const NOTHING_LEFT_OUT: ReadonlyArray<LeftOutRows> = [];

class ChunkRecord {
  key = 0;
  needsRebuild = false;
  tier = TIER_UNSET;
  shadowTier = TIER_UNSET;
  studsShown = true;
  studPitchPx = 0;
  heldNeeds: ChunkNeeds | null = null;
  heldTier = TIER_UNSET;
  readonly earlierNeeds = new EarlierNeeds();
  tiered = false;
  edgeSlot = 0;
  meshCount = 0;
  minX = 0;
  maxX = 0;
  minY = 0;
  maxY = 0;
  minZ = 0;
  maxZ = 0;
  swaps: SwapColumns | undefined = undefined;
  owners: ReadonlyArray<number> = [];
  ownedParts: ReadonlyArray<number> = [];
  studOnlyOwners: ReadonlyArray<number> = NO_OWNERS;
  maskedMatrices: Float32Array | null = null;
  readonly merged: MergedRows[] = [];
  readonly glass: JoinedGlass[] = [];
  glassWaits = false;
  glassLeftOut = false;
  merge: RowMerge | null = null;
  leftOut: ReadonlyArray<LeftOutRows> = NOTHING_LEFT_OUT;
  mergeAt = NO_MERGE_WANTED;
  nextTier = TIER_UNSET;
  nextIsReady = false;
  readonly group = new ChunkGroup();
  readonly rows = new PooledMeshRows();
  readonly meshes: Array<ColorIndexedMesh | StudMesh> = [];
  readonly swapColumns = new SwapColumns();

  constructor(
    readonly storage: PooledInstancePage | null,
    public page: InstancePage,
    public needs: ChunkNeeds,
    readonly merging: RowMerging,
  ) {
    this.group.matrixAutoUpdate = false;
    this.group.updateMatrix();
  }

  applyTier(tier: number, studs: boolean): void {
    if (tier === this.tier && studs === this.studsShown) return;
    this.tier = tier;
    this.studsShown = studs;
    const swaps = this.swaps;
    const name = TIER_NAMES[tier];
    if (!swaps || name === undefined) return;
    const ordinals = partOrdinals.restart();
    for (let row = 0; row < this.meshCount; row++) {
      const mesh = this.meshes[row];
      if (!mesh) continue;
      swaps.show(row, mesh, mesh.boundingSphere, name, studs);
      if (isNumberedAt(swaps, row, tier)) {
        ordinals.write(this.rows.meshes, row, mesh, this.edgeSlot);
      }
    }
    for (const glass of this.glass) glass.showAt(tier);
    this.showMerged();
  }

  get mergedCovers(): boolean {
    return this.mergedCoversAt(this.tier);
  }

  mergedCoversAt(shown: number): boolean {
    for (const { tier } of this.merged) if (mergeCovers(tier, shown)) return true;
    return false;
  }

  isElsewhere({ tier }: MergedRows): boolean {
    return tier !== this.tier && !mergeCovers(tier, this.nextTier);
  }

  get bytesElsewhere(): number {
    let held = 0;
    for (const merged of this.merged) if (this.isElsewhere(merged)) held += merged.bytes;
    return held;
  }

  get plannedTier(): number {
    return this.nextTier === TIER_UNSET ? this.tier : this.nextTier;
  }

  bytesAt(planned: number): number {
    let held = 0;
    for (const { bytes, tier } of this.merged) if (this.countsAt(tier, planned)) held += bytes;
    return held;
  }

  get bytesUnplanned(): number {
    const planned = this.plannedTier;
    let held = 0;
    for (const { bytes, tier } of this.merged) if (!this.countsAt(tier, planned)) held += bytes;
    return held;
  }

  private countsAt(merged: number, planned: number): boolean {
    return merged === planned || (planned === this.nextTier && mergeCovers(merged, planned));
  }

  bytesReplacedAt(tier: number): number {
    let replaced = 0;
    for (const merged of this.merged) {
      if (mergesOverlap(tier, merged.tier) && !this.isElsewhere(merged)) replaced += merged.bytes;
    }
    return replaced;
  }

  get hasRested(): boolean {
    return this.mergeAt === NO_MERGE_WANTED || this.merge !== null || this.mergedCovers;
  }

  leftOutAt(shown: number): LeftOutRows | undefined {
    return this.leftOut.find(({ tier }) => mergeCovers(tier, shown));
  }

  rowsAt(tier: number): ReadonlyArray<LevelRow | null> {
    const { swaps, rows, edgeSlot } = this;
    const { start } = rows.meshes;
    const name = TIER_NAMES[tier];
    const ordinals = partOrdinals.restart();
    return this.meshes.slice(0, this.meshCount).map((mesh, row) => {
      const edgeId =
        swaps && isNumberedAt(swaps, row, tier)
          ? packEdgeId(ordinals.of(rows.meshes, row, mesh), edgeSlot)
          : edgeIdOf(mesh);
      if (!(mesh instanceof ColorIndexedMesh)) return null;
      const from = start[row] ?? 0;
      if (!swaps || name === undefined) {
        return { mesh, geometry: mesh.geometry, start: from, count: mesh.count, edgeId };
      }
      const state = swaps.stateAt(row, name);
      if (state === "hidden") return null;
      const counts = state === "near" ? swaps.nearCount : swaps.shellCount;
      return {
        mesh,
        geometry: swaps.geometryOf(row, state),
        start: from,
        count: counts[row] ?? 0,
        edgeId,
      };
    });
  }

  takeMerged(): ReadonlyArray<MergedRows> {
    this.merging.holders.delete(this);
    return this.merged.splice(0);
  }

  private showMerged(): void {
    for (const merged of this.merged) {
      if (mergeCovers(merged.tier, this.tier)) merged.show(this.tier === TIER_FAR);
      else merged.hide();
    }
    this.group.drawUndrawnWhereverItIs();
  }

  private attach(mesh: Mesh): void {
    shareIdentityOnParent(mesh, this.group);
    mesh.parent = this.group;
    this.group.children.push(mesh);
  }

  private detach(mesh: Mesh): void {
    const { children } = this.group;
    mesh.parent = null;
    children.splice(children.indexOf(mesh), 1);
  }

  holdGlass(glass: JoinedGlass): void {
    this.attach(glass.mesh);
    this.glass.push(glass);
    glass.showAt(this.tier);
    this.group.drawUndrawnWhereverItIs();
  }

  dropGlass(glass: JoinedGlass): void {
    glass.giveBack();
    this.detach(glass.mesh);
    this.glass.splice(this.glass.indexOf(glass), 1);
    this.group.drawUndrawnWhereverItIs();
  }

  holdMerged(merged: MergedRows): void {
    this.attach(merged.mesh);
    this.merged.push(merged);
    this.merging.holders.add(this);
    this.showMerged();
  }

  dropMerged(merged: MergedRows, spare: MergedRows[] | null = null): void {
    if (spare) {
      merged.restoreRows();
      let kept = merged.bytes;
      for (let i = 0; i < spare.length; i++) kept += spare[i]?.bytes ?? 0;
      if (kept > this.merging.mostBytes) this.merging.disposeSpare();
      spare.push(merged);
    } else merged.giveBack();
    this.detach(merged.mesh);
    this.merged.splice(this.merged.indexOf(merged), 1);
    if (this.merged.length === 0) this.merging.holders.delete(this);
  }

  showRows(): void {
    const group = this.group;
    const children = group.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child?.parent === group) child.parent = null;
    }
    for (let row = 0; row < this.meshCount; row++) {
      const mesh = this.meshes[row];
      if (!mesh) continue;
      children[row] = mesh;
      mesh.parent = group;
      mesh.matrixWorld = group.matrixWorld;
    }
    children.length = this.meshCount;
    this.meshes.length = this.meshCount;
  }

  detachRows(): void {
    const group = this.group;
    for (const child of group.children) {
      if (child.parent === group) child.parent = null;
    }
    group.children.length = 0;
    this.meshes.length = 0;
  }

  dispose(): void {
    for (let row = 0; row < this.meshCount; row++) this.meshes[row]?.dispose();
  }

  boxRows(): void {
    const group = this.group;
    group.rowBox.makeEmpty();
    for (let row = 0; row < this.meshCount; row++) {
      const mesh = this.meshes[row];
      const sphere = mesh?.boundingSphere;
      if (!mesh?.frustumCulled || (!this.swaps && !sphere)) {
        group.rowBox.makeEmpty();
        return;
      }
      if (this.swaps) this.swaps.holdSpheres(row, group);
      else if (sphere) group.holdSphere(sphereValues(sphere), 0);
    }
  }

  retireRows(retired: RetiredRows): void {
    for (let row = 0; row < this.meshCount; row++) {
      const mesh = this.meshes[row];
      if (mesh) retired.retire(this.rows.meshes, row, mesh);
    }
    this.meshCount = 0;
  }
}

const NO_KEYS: ReadonlySet<number> = new Set();
const NO_HIDDEN_BASIS = -1;
const HIDDEN_STUD_BASIS = new Float32Array(MATRIX4_FLOATS);

function holdsOwners(page: InstancePage): boolean {
  const owners = page.owners;
  for (let n = 0; n < page.partCount; n++) if ((owners[n] ?? 0) !== 0) return true;
  return false;
}

function studOnlyOwnersOf(
  page: InstancePage,
  partOwners: ReadonlyArray<number>,
): ReadonlyArray<number> {
  const owners = page.owners;
  let found: Set<number> | null = null;
  let last = 0;
  for (let n = page.partCount; n < page.instanceCount; n++) {
    const owner = owners[n] ?? 0;
    if (owner === last) continue;
    last = owner;
    if (owner === 0 || owner >= STUD_OF_UNOWNED_PART) continue;
    found ??= new Set();
    found.add(owner);
  }
  if (!found) return NO_OWNERS;
  for (let i = 0; i < partOwners.length; i++) found.delete(partOwners[i] ?? 0);
  return found.size === 0 ? NO_OWNERS : [...found];
}

function removeFromSet(index: Map<number, Set<number>>, key: number, value: number): void {
  const set = index.get(key);
  set?.delete(value);
  if (set?.size === 0) index.delete(key);
}

function addToSet(index: Map<number, Set<number>>, key: number, value: number): void {
  let set = index.get(key);
  if (!set) {
    set = new Set();
    index.set(key, set);
  }
  set.add(value);
}

function collapseMatrix(matrices: Float32Array, n: number): void {
  const o = n * MATRIX4_FLOATS;
  for (let f = 0; f < 12; f++) matrices[o + f] = 0;
}

const VEHICLE_EULER_ORDER = "YZX";
const NO_TRACK_JOINS: ReadonlyArray<TrackJoinMarker> = [];

const NEVER_MOVED = -1;

class VehicleRecord {
  x = 0;
  y = 0;
  z = 0;
  yaw = 0;
  pitch = 0;
  roll = 0;
  movedBeforeShadowDraw = NEVER_MOVED;

  constructor(
    readonly vehicle: number,
    readonly group: VehicleGroup,
    readonly body: ChunkRecord,
  ) {}
}

class FarModelNode {
  constructor(
    readonly group: Group,
    readonly originX: number,
    readonly originZ: number,
    readonly chunkKeys: ReadonlyArray<number>,
  ) {}
}

interface LookSlots {
  readonly slotLooks: MaterialLook[];
  readonly colorLookSlot: Uint8Array<ArrayBuffer>;
}

function lookSlotsOf(colors: PaletteColors): LookSlots {
  const colorCount = colors.srgb.length / COLOR_CHANNELS;
  const slotLooks = [OPAQUE_PLASTIC];
  const colorLookSlot = new Uint8Array(colorCount);
  for (let c = 0; c < colorCount; c++) {
    const look = materialLookOf(
      colors.alpha[c] ?? OPAQUE_ALPHA,
      colors.finish[c] ?? OPAQUE_PLASTIC.finish,
      (colors.luminance[c] ?? 0) > 0,
    );
    let slot = slotLooks.findIndex((shown) => shown.key === look.key);
    if (slot < 0) slot = slotLooks.push(look) - 1;
    colorLookSlot[c] = slot;
  }
  return { slotLooks, colorLookSlot };
}

function addContainerGroup(parent: Object3D): Group {
  const group = new Group();
  group.matrixAutoUpdate = false;
  parent.add(group);
  return group;
}

function sphereOf(mesh: InstancedMesh | StudMesh): Sphere {
  if (mesh instanceof StudMesh) return mesh.boundingSphere;
  return (mesh.boundingSphere ??= new Sphere());
}

function fixedGeometryBlends(level: LevelGeometries, shape: number, index: number): boolean {
  return (level.parts[shape]?.fixed[index]?.alpha ?? OPAQUE_ALPHA) !== OPAQUE_ALPHA;
}

function partMeshInOneBuffer(
  geometry: BufferGeometry,
  material: Material,
  capacity: number,
  colored: boolean,
): ColorIndexedMesh {
  const colorBytes = colored ? COLOR_CHANNELS * FLOAT_BYTES : 0;
  const buffer = new ArrayBuffer(
    capacity * (MATRIX4_FLOATS * FLOAT_BYTES + colorBytes + FLOAT_BYTES),
  );
  const colorsAt = capacity * MATRIX4_FLOATS * FLOAT_BYTES;
  const mesh = new ColorIndexedMesh(
    geometry,
    material,
    capacity,
    new InstancedBufferAttribute(
      new Uint32Array(buffer, colorsAt + capacity * colorBytes, capacity),
      1,
    ),
  );
  mesh.instanceMatrix = new InstancedBufferAttribute(
    new Float32Array(buffer, 0, capacity * MATRIX4_FLOATS),
    MATRIX4_FLOATS,
  );
  if (colored) {
    mesh.instanceColor = new InstancedBufferAttribute(
      new Float32Array(buffer, colorsAt, capacity * COLOR_CHANNELS),
      COLOR_CHANNELS,
    );
  }
  return mesh;
}

function orderedPartMesh(
  geometry: BufferGeometry,
  material: Material,
  capacity: number,
  colored: boolean,
): ColorIndexedMesh {
  const order = new TransparentInstanceOrder(capacity, colored);
  const mesh = new ColorIndexedMesh(geometry, material, capacity, order.colorIndices);
  mesh.instanceMatrix = order.matrices;
  if (order.colors) mesh.instanceColor = order.colors;
  mesh.transparentOrder = order;
  mesh.onBeforeRender = (_renderer, _scene, camera) => order.order(camera, mesh);
  return mesh;
}

function isSeeThroughRow(mesh: InstancedMesh | StudMesh): boolean {
  return mesh instanceof ColorIndexedMesh && mesh.transparentOrder !== null;
}

function writePartInstances(
  mesh: ColorIndexedMesh,
  page: InstancePage,
  start: number,
  count: number,
  colored: boolean,
): void {
  const order = mesh.transparentOrder;
  if (order) {
    order.bind(
      page.matrices,
      colored ? page.linearColors : undefined,
      page.colorIndex,
      start,
      count,
    );
    return;
  }
  copyRange(page.matrices, start * MATRIX4_FLOATS, count * MATRIX4_FLOATS, mesh.instanceMatrix);
  if (colored && mesh.instanceColor) {
    copyRange(
      page.linearColors,
      start * COLOR_CHANNELS,
      count * COLOR_CHANNELS,
      mesh.instanceColor,
    );
  }
  copyRange(page.colorIndex, start, count, mesh.instanceColorIndex);
}

class PartOrdinals {
  private next = 0;
  private part = 0;
  private start = -1;
  private body: ColorIndexedMesh | null = null;

  restart(): this {
    this.next = 0;
    this.start = -1;
    this.body = null;
    return this;
  }

  of(meshes: MeshPage, row: number, mesh: InstancedMesh | StudMesh): number {
    if (meshes.kind[row] === MESH_KIND_STUD || isSeeThroughRow(mesh)) return this.next++;
    const start = meshes.start[row] ?? 0;
    if (meshes.kind[row] === MESH_KIND_FIXED && start === this.start) return this.part;
    this.start = start;
    this.part = this.next++;
    return this.part;
  }

  write(meshes: MeshPage, row: number, mesh: ColorIndexedMesh | StudMesh, slot: number): void {
    const before = this.next;
    writeEdgeId(mesh, this.of(meshes, row, mesh), slot);
    if (!(mesh instanceof ColorIndexedMesh) || mesh.transparentOrder !== null) return;
    const body = this.next === before ? this.body : null;
    mesh.sharesEdgeId = body !== null;
    if (body) body.sharesEdgeId = true;
    else this.body = mesh;
  }
}

const partOrdinals = new PartOrdinals();

function writeNearEdgeIds(record: ChunkRecord): void {
  const nearCount = record.rows.meshes.nearCount;
  const ordinals = partOrdinals.restart();
  for (let row = 0; row < record.meshCount; row++) {
    const mesh = record.meshes[row];
    if (mesh && (nearCount[row] ?? 0) > 0) {
      ordinals.write(record.rows.meshes, row, mesh, record.edgeSlot);
    }
  }
}

@injectable()
export class ThreeSceneBackend implements ISceneBackend, IShowcaseRenderer {
  private renderer: WebGPURenderer | undefined;
  private readonly scene = new Scene();
  private readonly chunkHolders = new KeyOrderedChildren(this.scene);
  private readonly farModelHolders = new KeyOrderedChildren(this.scene);
  private readonly vehicleHolders = new KeyOrderedChildren(this.scene);
  private readonly overlayRoot = addContainerGroup(this.scene);
  private readonly liveRoot = addContainerGroup(this.overlayRoot);
  private readonly ghostGroup = addContainerGroup(this.liveRoot);
  private readonly ghostHolder = ghostHolder();
  private readonly ghostPages = new PooledInstancePage();
  private readonly ghostMeshRows = new PooledMeshRows();
  private readonly ghostPartRows: GhostPartRow[] = [];
  private readonly ghostStudRows: GhostStudRow[] = [];
  private readonly ghostRowOrder: Array<InstancedMesh | StudMesh | undefined> = [];
  private readonly planOverlayGroup = addContainerGroup(this.scene);
  private readonly issueBoxGroup = addContainerGroup(this.liveRoot);
  private readonly blockerGroup = addContainerGroup(this.liveRoot);
  private readonly ground = new DisplayGround(addContainerGroup(this.scene), CAMERA_FAR_LDU, () => {
    this.changed = true;
  });
  private groundSettings: GroundSettings | null = null;
  private overlaysShown = true;
  private readonly selectionGroup = addContainerGroup(this.liveRoot);
  private readonly hoverGroup = addContainerGroup(this.liveRoot);
  private readonly perspective = new PerspectiveCamera(
    CAMERA_FOV_DEGREES,
    1,
    CAMERA_NEAR_LDU,
    CAMERA_FAR_LDU,
  );
  private readonly studLookups: StudLookups = {
    studBasisTexture: texture(lookupTexture(new Float32Array(LOOKUP_TEXEL_FLOATS))),
    linearColorTexture: texture(lookupTexture(new Float32Array(LOOKUP_TEXEL_FLOATS))),
    linearEdgeTexture: texture(lookupTexture(new Float32Array(LOOKUP_TEXEL_FLOATS))),
    linearGlowTexture: texture(lookupTexture(new Float32Array(LOOKUP_TEXEL_FLOATS))),
    studPitchPxAtUnitDistance: uniform(STUD_PITCH_LDU),
  };
  private studBases = new StudBasisTable();
  private readonly mirroredGeometries = new MirroredGeometries();
  private uploadedStudBases = 0;
  private materials = new PlasticMaterials(false, 1, this.studLookups);
  private shellMaterials = this.materials.sharingShaders();
  private vehicleMaterials = this.materials.sharingShaders();
  private vehicleShellMaterials = this.materials.sharingShaders();
  private vehiclesInPlan = false;
  private readonly planWarmUp = new PlanWarmUp();
  private planDrawsUnlisted = true;
  private framesAtRest = 0;
  private readonly ghostHatch = uniform(SOLID);
  private readonly ghostStageAmber = uniform(STAGE_AMBER_SHOWN);
  private readonly ghostEmissive = (own: Node<"vec3">): Node<"vec3"> =>
    mix(
      own,
      vec3(PAST_STAGE_EMISSIVE.r, PAST_STAGE_EMISSIVE.g, PAST_STAGE_EMISSIVE.b),
      this.ground.beyondStage().mul(this.ghostStageAmber).mul(pieceStageAmber()),
    );
  private ghostMaterials = new PlasticMaterials(
    false,
    GHOST_OPACITY,
    this.studLookups,
    this.ghostHatch,
    this.ghostEmissive,
  );
  private readonly ghostStrokes = new BoxStrokes(
    GHOST_FOOTPRINT_STROKE,
    GHOST_OUTLINE_RENDER_ORDER,
    "footprint",
  );
  private readonly ghostFootprint = this.ghostStrokes.box();
  private ghostTone: GhostTone | null = null;
  private contrast: Contrast = "standard";
  private contrastObserver: MutationObserver | undefined;
  private ghostMarks = new Uint8Array(0);
  private spareGhostMarks = new Uint8Array(0);
  private pipeline: LookPipeline | undefined;
  private ghostShaders: GhostShaders | undefined;
  private heldGlyphSampled = false;
  private idleWorkHeld: () => boolean = () => false;
  private nodeFrame: NodeFrame | undefined;
  private readonly sun = new DirectionalLight(0xffffff, SUN_INTENSITY);
  private readonly shadowFit = new ShadowFit();
  private shadowsOn = false;
  private shadowStale = true;
  private restShadowsStale = false;
  private shadowGeometryRebuilt = false;
  private shadowOriginX = 0;
  private shadowOriginZ = 0;
  private movingShadowsStale = false;
  private vehiclesMove = false;
  private shadowDraw = 0;
  private readonly shadowCasters = new ShadowCasters(
    this.sun.shadow.camera,
    this.vehicleHolders.group,
  );
  private readonly sunShadow = new StillShadowNode(this.sun, this.shadowCasters);
  private shadowFitStale = true;
  private shadowFitSettled = false;
  private viewMoved = false;
  private viewStopped = false;
  private mergedUndrawn = false;
  private readonly shadowProjection = new Float64Array(MATRIX4_FLOATS);
  private readonly sunAim = new Float64Array(SUN_AIM_FLOATS);
  private sunAimed = false;
  private readonly orthographic = new OrthographicCamera(
    -1,
    1,
    1,
    -1,
    CAMERA_NEAR_LDU,
    CAMERA_FAR_LDU,
  );
  private camera: PerspectiveCamera | OrthographicCamera = this.perspective;
  private readonly drawnParts = new DrawnParts(
    this.perspective,
    this.liveRoot,
    () => this.ghost?.visible === true && this.ghostBodyShown,
  );
  private readonly rowsInView = new RowsInView(this.perspective);
  private aspect = 1;
  private viewHeightPx = 1;
  private ghost: Group | undefined;
  private fitPose: FitGhostPose | null = null;
  private readonly fitRelative = new Float64Array(MATRIX4_FLOATS);
  private ghostX = 0;
  private ghostZ = 0;
  private selectionObjects: Anchored[] = [];
  private readonly selectionBounds = emptyBox();
  private hoverObjects: Anchored[] = [];
  private readonly hoverStrokes = new BoxStrokes(HOVER_STROKE, HOVER_RENDER_ORDER);
  private readonly selectionStrokes = new BoxStrokes(SELECTION_STROKE, SELECTION_RENDER_ORDER);
  private readonly planSelection = new PlanSelection(PLAN_SELECTION_STYLE);
  private readonly ghostHit = new Mesh(
    new BoxGeometry(1, 1, 1),
    new MeshBasicNodeMaterial({
      color: GHOST_HIT_COLOR,
      depthTest: false,
      transparent: true,
      opacity: GHOST_HIT_OPACITY,
    }),
  );
  private readonly ghostHitAnchor: MovableAnchor = { object: this.ghostHit, x: 0, z: 0 };
  private ghostHitShown = false;
  private readonly ghostOutline = new LineSegments(
    new EdgesGeometry(new BoxGeometry(1, 1, 1)),
    new LineBasicNodeMaterial({ color: GHOST_PRECISE_COLOR, depthTest: false, transparent: true }),
  );
  private readonly ghostBox = new Float64Array(BOUNDS_FLOATS);
  private ghostPrecise = false;
  private ghostBodyShown = true;
  private ghostStudsWait = false;
  private readonly edgeMarkers = new EdgeMarkers();
  private markers: ReadonlyArray<EdgeMarker> = [];
  private readonly trackEndArrows = new TrackEndArrows((marker, out) =>
    this.measureTrackEndScale(marker, out),
  );
  private trackEnds: ReadonlyArray<TrackEndMarker> = [];
  private trackJoins: ReadonlyArray<TrackJoinMarker> = NO_TRACK_JOINS;
  private planObjects: Anchored[] = [];
  private reachBands: Mesh[] = [];
  private issueObjects: Anchored[] = [];
  private blockerObjects: Anchored[] = [];
  private shownBlockers: ReadonlyArray<WorldBox> = NO_BLOCKER_BOXES;
  private readonly blockerStrokes = new BoxStrokes(BLOCKER_STROKE, BLOCKER_RENDER_ORDER);
  private readonly blockerStroke = (): Group => this.blockerStrokes.box();
  private readonly planBlockers = new PlanSelection(PLAN_BLOCKER_STYLE);
  private readonly issueEdges = new EdgesGeometry(new BoxGeometry(1, 1, 1));
  private readonly issueMaterial = new LineBasicNodeMaterial({
    color: ISSUE_COLOR,
    depthTest: false,
    depthWrite: false,
    transparent: true,
  });
  private readonly rayPoint = new Vector3();
  private readonly projected = new Vector3();
  private readonly guides = new GuideLines();
  private readonly versionGuides = new GuideLines();
  private readonly noteShapes = new NoteShapeLayer();
  private readonly envelope = new EnvelopeLines();
  private readonly replacedOutlines = new EnvelopeLines(
    LIFTED_SRGB,
    REPLACED_OUTLINE_HALF_WIDTH_LDU,
    REPLACED_OUTLINE_RENDER_ORDER,
  );
  private detailedLevel: LevelGeometries = emptyLevel();
  private farLevel: LevelGeometries = emptyLevel();
  private paletteCounts: PaletteCounts | undefined;
  private farModelGeometries: Array<ReadonlyArray<FixedColorGeometry> | undefined> = [];
  private readonly farModelPlacements = new Map<number, FarModelPlacement>();
  private ldrawColorTable: ReadonlyMap<number, LdrawColor> = new Map();
  private ghostPage: InstancePage | null = null;
  private ghostNeeds: ChunkNeeds | null = null;
  private neededMeshListener: NeededMeshListener | null = null;
  private readonly rebuildKeys: number[] = [];
  private ghostModel: ChunkInstances | null = null;
  private shownReplaced: EnvelopeShape | null = null;
  private flatView = false;
  private ghostStreets: Mesh | null = null;
  private readonly ghostStreetMaterial = streetArrowMaterial();
  private readonly ghostPose = new Float64Array(4);
  private ghostPosed = false;
  private forcedTier: number | null = null;
  private readonly farModelNodes = new Map<number, FarModelNode>();
  private readonly farModelChunks = new Map<number, number>();
  private farModelList: FarModelNode[] = [];
  private readonly farModelMatrix = new Float32Array(MATRIX4_FLOATS);
  private linearColors = new Float32Array(0);
  private paletteSrgb: Uint8Array = new Uint8Array(0);
  private paletteAlpha: Uint8Array = new Uint8Array(0);
  private slotLooks: MaterialLook[] = [OPAQUE_PLASTIC];
  private blendingLooks = new Uint8Array(1);
  private colorLookSlot = new Uint8Array(0);
  private readonly chunks = new Map<number, ChunkRecord>();
  private readonly retiredRows = new RetiredRows();
  private releaseRetiredRowsAfterFrame = false;
  private readonly spareRecords: ChunkRecord[] = [];
  private readonly pageScratch = new PageWriteScratch();
  private readonly needsMatch = new NeedsMatch(TIER_COUNT);
  private readonly rowBounds = new RowBounds();
  private readonly vehicles = new Map<number, VehicleRecord>();
  private chunkList: ChunkRecord[] = [];
  private tiered = false;
  private partBounds = new Float32Array(0);
  private ghostPartSeen = new Uint8Array(0);
  private readonly bufferTally = new GpuBufferTally();
  private focalLengthPx = 1;
  private renderOriginX = 0;
  private readonly chunkRenderOrigin = new ChunkRenderOrigin();
  private renderOriginZ = 0;
  private readonly view = new Float64Array(BACKEND_VIEW_FLOATS);
  private readonly planScale = new Float64Array(PLAN_SCALE_FLOATS);
  private readonly aimTarget = new Vector3();
  private readonly aimRotation = new Matrix4();
  private readonly planProjection = new Float64Array(MATRIX4_FLOATS);
  private readonly cameraWorld = new CameraWorld([this.perspective, this.orthographic]);
  private eyeMoveUnstamped = false;
  private changed = true;
  private liveChanged = false;
  private readonly sceneBounds = new SceneBounds();
  private frame = 0;
  private readonly rebases: RebaseEvent[] = [];
  private rebaseCount = 0;
  private readonly scratchColor = new Color();
  private failure: string | undefined;
  readonly plan = new PlanSceneBackend({
    ldrawColor: (code) => this.ldrawColor(code),
    paletteColor: (index) => this.paletteColor(index),
    linearColors: () => this.linearColors,
    colorAlphas: () => this.paletteAlpha,
    studBases: () => this.studBases,
    partMesh: (part) => this.planPartMesh(part),
    levelBandChanged: () => {
      this.showTrackEnds();
      for (const record of this.vehicles.values()) this.orderVehicle(record);
      this.changed = true;
    },
    ownerWaits: (owner, parts, from, to) => this.ownerWaits(owner, parts, from, to),
    laidWaits: (key, page, n) => this.laidWaits(key, page, n),
    changed: () => {
      this.changed = true;
    },
    heldChanged: () => {
      this.liveChanged = true;
    },
  });
  private readonly planPartMeshes: Array<{
    readonly of: PartGeometries;
    readonly mesh: PlanPartMesh;
  }> = [];

  private planPartMesh(part: number): PlanPartMesh | null {
    const geometries = this.detailedLevel.parts[part];
    if (!geometries) return null;
    const known = this.planPartMeshes[part];
    if (known?.of === geometries) return known.mesh;
    const source = geometries.source;
    const body = geometries.body;
    const mesh: PlanPartMesh = {
      body: body && hasTriangles(body) ? body : null,
      fixed: geometries.fixed.map((fixed) => fixed.geometry).filter(hasTriangles),
      minX: source.boundsMin[0],
      minY: source.boundsMin[1],
      minZ: source.boundsMin[2],
      maxX: source.boundsMax[0],
      maxY: source.boundsMax[1],
      maxZ: source.boundsMax[2],
    };
    this.planPartMeshes[part] = { of: geometries, mesh };
    return mesh;
  }

  private readonly detailedPending = new Set<number>();
  private readonly waitingOwners = new Set<number>();
  private readonly dirtyOwners = new Set<number>();
  private readonly ownerChunks = new Map<number, Set<number>>();
  private readonly studOnlyChunks = new Map<number, Set<number>>();
  private readonly partOwners = new Map<number, Set<number>>();
  private readonly retieredRecords: ChunkRecord[] = [];
  private readonly fromVehicle = new Vector3();
  private readonly eyeFromVehicle = new Float64Array(VIEW_EYE_Z + 1);
  private readonly turnToVehicle = new Quaternion();
  private readonly awaitingRecords: ChunkRecord[] = [];
  private showReadyBy = NO_MERGE_WANTED;
  private tiersDue = false;
  private readonly rowShapes = new RowShapes();
  private readonly chunkMerging = new RowMerging(MOST_MERGED_CHUNK_BYTES);
  private readonly vehicleMerging = new RowMerging(MOST_MERGED_VEHICLE_BYTES);
  private glassLeftOut = false;
  private glassBytes = 0;

  private shellPending(part: number): boolean {
    const far = this.farLevel.parts[part]?.source;
    if (far !== undefined && far.mesh.positions.length > 0) return false;
    return this.detailedPending.has(part);
  }

  expectMesh(index: number): void {
    this.detailedPending.add(index);
    this.partStandInChanged(index);
  }

  settleMissingMesh(index: number): void {
    if (this.detailedPending.delete(index)) {
      this.partStandInChanged(index);
    }
  }

  private farModelStandInChanged(modelIndex: number): void {
    for (const [id, placement] of this.farModelPlacements) {
      if (placement.modelIndex === modelIndex) this.dirtyOwners.add(id + 1);
    }
    this.settleOwners();
  }

  private farModelPending(owner: number): boolean {
    const placement = this.farModelPlacements.get(owner - 1);
    if (!placement) return false;
    return (this.farModelGeometries[placement.modelIndex]?.length ?? 0) === 0;
  }

  private instancePending(record: ChunkRecord, run: number, owner: number): boolean {
    const runs = record.page.partRuns;
    const part = runs.shape[run] ?? 0;
    const tier = record.tier;
    if (!record.tiered || tier === TIER_NEAR || tier === TIER_UNSET) {
      return this.detailedPending.has(part);
    }
    const instanceClass = runs.instanceClass[run] ?? 0;
    if (tier === TIER_FAR && isVoxelized(instanceClass)) return this.farModelPending(owner);
    return shellIsDetailed(instanceClass, this.lookBlends(runs.lookSlot[run] ?? 0))
      ? this.detailedPending.has(part)
      : this.shellPending(part);
  }

  private computeOwnerWaits(owner: number): boolean {
    const keys = this.ownerChunks.get(owner);
    if (!keys) return false;
    for (const key of keys) {
      const record = this.chunks.get(key);
      if (!record) continue;
      const page = record.page;
      const runs = page.partRuns;
      for (let run = 0; run < runs.shape.length; run++) {
        for (let n = runs.start[run] ?? 0; n < (runs.end[run] ?? 0); n++) {
          if (page.owners[n] === owner && this.instancePending(record, run, owner)) return true;
        }
      }
    }
    return false;
  }

  private ownerWaits(owner: number, parts: Uint32Array, from: number, to: number): boolean {
    if (owner !== 0 && this.ownerChunks.has(owner)) return this.waitingOwners.has(owner);
    for (let k = from; k < to; k++) {
      if (this.detailedPending.has(parts[k] ?? 0)) return true;
    }
    return false;
  }

  private laidWaits(key: number, page: InstancePage, n: number): boolean {
    const record = this.chunks.get(key);
    if (!record || record.page !== page) return false;
    const owner = page.owners[n] ?? 0;
    if (owner !== 0) return this.waitingOwners.has(owner);
    const runs = page.partRuns;
    let low = 0;
    let high = runs.shape.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >>> 1;
      if ((runs.start[mid] ?? 0) <= n) low = mid;
      else high = mid - 1;
    }
    return this.instancePending(record, low, 0);
  }

  private partStandInChanged(part: number): void {
    for (const owner of this.partOwners.get(part) ?? NO_KEYS) this.dirtyOwners.add(owner);
    this.plan.partChanged(part);
    this.settleOwners();
    this.remaskUnownedStuds(part);
    const ghost = this.ghostPage;
    if (ghost && usesAnyShape(ghost.partRuns, new Set([part]))) this.rebuildGhost(ghost);
    this.changed = true;
  }

  private remaskUnownedStuds(part: number): void {
    if (this.renderer === undefined) return;
    const wanted = (STUD_OF_UNOWNED_PART | part) >>> 0;
    for (let i = 0; i < this.chunkList.length; i++) {
      const record = this.chunkList[i];
      if (!record) continue;
      const owners = record.page.owners;
      for (let n = record.page.partCount; n < record.page.instanceCount; n++) {
        if (owners[n] === wanted) {
          this.maskStandIns(record);
          break;
        }
      }
    }
  }

  private settleOwners(): void {
    if (this.dirtyOwners.size === 0) return;
    const flipped = new Set<number>();
    for (const owner of this.dirtyOwners) {
      const waits = this.computeOwnerWaits(owner);
      if (waits === this.waitingOwners.has(owner)) continue;
      if (waits) this.waitingOwners.add(owner);
      else this.waitingOwners.delete(owner);
      this.staleShadows();
      this.plan.ownerChanged(owner);
      for (const key of this.ownerChunks.get(owner) ?? NO_KEYS) {
        flipped.add(key);
        this.plan.chunkStandInsChanged(key);
      }
      for (const key of this.studOnlyChunks.get(owner) ?? NO_KEYS) flipped.add(key);
    }
    this.dirtyOwners.clear();
    for (const key of flipped) {
      const record = this.chunks.get(key);
      if (record) this.maskStandIns(record);
    }
  }

  private indexOwners(record: ChunkRecord): void {
    this.indexPartOwners(record);
    this.unindexStudOnlyOwners(record);
    const owners = studOnlyOwnersOf(record.page, record.owners);
    for (let i = 0; i < owners.length; i++) {
      addToSet(this.studOnlyChunks, owners[i] ?? 0, record.key);
    }
    record.studOnlyOwners = owners;
  }

  private unindexStudOnlyOwners(record: ChunkRecord): void {
    const owners = record.studOnlyOwners;
    for (let i = 0; i < owners.length; i++) {
      removeFromSet(this.studOnlyChunks, owners[i] ?? 0, record.key);
    }
    record.studOnlyOwners = NO_OWNERS;
  }

  private indexPartOwners(record: ChunkRecord): void {
    if (record.owners.length === 0 && !holdsOwners(record.page)) return;
    this.unindexOwners(record);
    const page = record.page;
    const owners = new Set<number>();
    const parts = new Set<number>();
    for (let n = 0; n < page.partCount; n++) {
      const owner = page.owners[n] ?? 0;
      if (owner === 0) continue;
      const part = page.shape[n] ?? 0;
      owners.add(owner);
      parts.add(part);
      addToSet(this.partOwners, part, owner);
    }
    for (const owner of owners) {
      addToSet(this.ownerChunks, owner, record.key);
      this.dirtyOwners.add(owner);
    }
    record.owners = [...owners];
    record.ownedParts = [...parts];
  }

  private unindexOwners(record: ChunkRecord): void {
    for (const owner of record.owners) {
      removeFromSet(this.ownerChunks, owner, record.key);
      this.dirtyOwners.add(owner);
    }
    for (const part of record.ownedParts) {
      const owners = this.partOwners.get(part);
      if (!owners) continue;
      for (const owner of record.owners) {
        if (!this.ownerUsesPart(owner, part)) owners.delete(owner);
      }
      if (owners.size === 0) this.partOwners.delete(part);
    }
    record.owners = [];
    record.ownedParts = [];
  }

  private ownerUsesPart(owner: number, part: number): boolean {
    for (const key of this.ownerChunks.get(owner) ?? NO_KEYS) {
      const page = this.chunks.get(key)?.page;
      if (!page) continue;
      for (let n = 0; n < page.partCount; n++) {
        if (page.owners[n] === owner && page.shape[n] === part) return true;
      }
    }
    return false;
  }

  private chunkTiersChanged(record: ChunkRecord): void {
    for (const owner of record.owners) this.dirtyOwners.add(owner);
    if (record.owners.length > 0 || this.laidPending()) this.plan.chunkStandInsChanged(record.key);
  }

  private laidPending(): boolean {
    return this.detailedPending.size > 0;
  }

  private chunkWaits(record: ChunkRecord): boolean {
    if (this.waitingOwners.size === 0 && !this.laidPending()) return false;
    const owners = record.page.owners;
    for (let n = 0; n < record.page.instanceCount; n++) {
      const owner = owners[n] ?? 0;
      if (owner !== 0 && this.studWaits(record, owner)) return true;
    }
    return false;
  }

  private maskStandInsIfAny(record: ChunkRecord): void {
    if (record.maskedMatrices !== null || this.chunkWaits(record)) this.maskStandIns(record);
  }

  private maskStandIns(record: ChunkRecord): void {
    if (this.renderer === undefined || record.storage === null || this.meshesWait()) return;
    const page = record.page;
    const waiting = this.waitingOwners;
    const rows = record.rows.meshes;
    let anyHidden = false;
    for (let n = 0; n < page.instanceCount && !anyHidden; n++) {
      const owner = page.owners[n] ?? 0;
      anyHidden = owner !== 0 && this.studWaits(record, owner);
    }
    const unmasked = !anyHidden && record.maskedMatrices !== null;
    if (anyHidden || unmasked) this.splitRows(record);
    if (anyHidden) {
      if (record.maskedMatrices?.length !== page.matrices.length) {
        record.maskedMatrices = new Float32Array(page.matrices.length);
      }
      record.maskedMatrices.set(page.matrices.subarray(0, page.partCount * MATRIX4_FLOATS));
      for (let n = 0; n < page.partCount; n++) {
        const owner = page.owners[n] ?? 0;
        if (owner !== 0 && owner < STUD_OF_UNOWNED_PART && waiting.has(owner)) {
          collapseMatrix(record.maskedMatrices, n);
        }
      }
    } else {
      record.maskedMatrices = null;
    }
    if (unmasked) {
      this.mergeOnceRested(record);
      this.joinGlassOf(record);
    }
    for (let row = 0; row < record.meshCount; row++) {
      const mesh = record.meshes[row];
      if (!mesh) continue;
      const start = rows.start[row] ?? 0;
      if (rows.kind[row] === MESH_KIND_STUD) {
        if (mesh instanceof StudMesh)
          this.maskStuds(record, mesh, start - page.partCount, rows.nearCount[row] ?? 0);
        continue;
      }
      if (!(mesh instanceof ColorIndexedMesh)) continue;
      const count = Math.max(rows.nearCount[row] ?? 0, rows.shellCount[row] ?? 0);
      const order = mesh.transparentOrder;
      if (order) {
        order.bind(
          record.maskedMatrices ?? page.matrices,
          order.colors ? page.linearColors : undefined,
          page.colorIndex,
          start,
          count,
        );
        continue;
      }
      const matrices = mesh.instanceMatrix.array;
      for (let i = 0; i < count; i++) {
        const source = anyHidden ? (record.maskedMatrices ?? page.matrices) : page.matrices;
        for (let f = 0; f < MATRIX4_FLOATS; f++) {
          matrices[i * MATRIX4_FLOATS + f] = source[(start + i) * MATRIX4_FLOATS + f] ?? 0;
        }
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  private joinGlassOf(record: ChunkRecord): void {
    record.glassWaits = false;
    record.glassLeftOut = false;
    for (let row = 0; row < record.meshCount; row++) {
      const mesh = record.meshes[row];
      if (!mesh?.visible || !isSeeThroughRow(mesh)) continue;
      record.glassWaits = true;
      record.merging.glassWaits = true;
      return;
    }
  }

  private glassDue(): boolean {
    return this.vehicleMerging.glassWaits || (this.chunkMerging.glassWaits && !this.meshesWait());
  }

  private joinDueGlass(): void {
    if (!this.glassDue()) return;
    const until = performance.now() + JOINING_GLASS_MS_PER_FRAME;
    this.vehicleMerging.glassWaits = false;
    for (const { body } of this.vehicles.values()) this.joinWaitingGlass(body, until);
    if (this.meshesWait()) return;
    this.chunkMerging.glassWaits = false;
    for (let i = 0; i < this.chunkList.length; i++) {
      const record = this.chunkList[i];
      if (record) this.joinWaitingGlass(record, until);
    }
  }

  private joinWaitingGlass(record: ChunkRecord, until: number): void {
    if (!record.glassWaits) return;
    if (performance.now() >= until) {
      record.merging.glassWaits = true;
      return;
    }
    record.glassWaits = false;
    if (record.maskedMatrices === null) this.joinGlass(record);
  }

  private joinGlass(record: ChunkRecord): void {
    const wanted = this.glassByLook(record).filter(({ rows }) => rows.length > 1);
    const outdated = record.glass.filter(
      (glass) => !glass.mesh.visible || !wanted.some(({ rows }) => glass.joins(rows)),
    );
    for (const glass of outdated) this.dropGlass(record, glass);
    for (const { look, rows } of wanted) {
      if (record.glass.some((glass) => glass.joins(rows))) continue;
      let bytes = 0;
      for (const row of rows) bytes += this.rowShapes.mergedBytes(row);
      if (!this.makeGlassRoom(record.tier, bytes)) {
        this.leaveGlassOut(record);
        return;
      }
      const materialAt = (tier: number): Material =>
        this.mergedMaterials(record, tier).mergedRows(look);
      const glass = new JoinedGlass(rows, this.rowShapes, materialAt, record.tier);
      this.glassBytes += glass.bytes;
      record.holdGlass(glass);
      this.drawnRowsChanged();
    }
  }

  private makeGlassRoom(tier: number, bytes: number): boolean {
    let over = this.glassBytes + bytes - MOST_JOINED_GLASS_BYTES;
    const spared: Array<readonly [record: ChunkRecord, glass: JoinedGlass]> = [];
    for (let i = 0; i < this.chunkList.length && over > 0; i++) {
      const record = this.chunkList[i];
      for (const glass of record?.glass ?? []) {
        if (!record || (glass.mesh.visible && record.tier <= tier)) continue;
        spared.push([record, glass]);
        over -= glass.bytes;
      }
    }
    if (over > 0) return false;
    for (const [record, glass] of spared) {
      if (glass.mesh.visible) this.leaveGlassOut(record);
      this.dropGlass(record, glass);
    }
    return true;
  }

  private leaveGlassOut(record: ChunkRecord): void {
    record.glassLeftOut = true;
    this.glassLeftOut = true;
  }

  private glassByLook(record: ChunkRecord): ReadonlyArray<GlassOfLook> {
    const byLook = new Map<number, GlassOfLook>();
    for (let row = 0; row < record.meshCount; row++) {
      const mesh = record.meshes[row];
      if (!(mesh instanceof ColorIndexedMesh) || !isSeeThroughRow(mesh)) continue;
      if (!mesh.visible && !record.glass.some((glass) => glass.standsInFor(mesh))) continue;
      const look = this.rowLookOf(record, row);
      if (look.alpha === OPAQUE_ALPHA) continue;
      const glass = byLook.get(look.key) ?? { look, rows: [], items: 0 };
      if (glass.items + mesh.count > MOST_JOINED_GLASS_ITEMS) continue;
      glass.items += mesh.count;
      glass.rows.push(mesh);
      byLook.set(look.key, glass);
    }
    return [...byLook.values()];
  }

  private rowLookOf({ rows: { meshes }, tier }: ChunkRecord, row: number): MaterialLook {
    if (meshes.kind[row] === MESH_KIND_BODY) return this.slotLookOf(meshes.lookSlot[row] ?? 0);
    const level =
      tier === TIER_MID || tier === TIER_FAR ? this.shellLevel(meshes, row) : this.detailedLevel;
    const fixed = level.parts[meshes.shape[row] ?? 0]?.fixed[meshes.geometryIndex[row] ?? 0];
    return materialLookOf(fixed?.alpha ?? OPAQUE_ALPHA, OPAQUE_PLASTIC.finish, false);
  }

  private dropGlass(record: ChunkRecord, glass: JoinedGlass): void {
    this.glassBytes -= glass.bytes;
    record.dropGlass(glass);
    this.drawnRowsChanged();
    this.retryLeftOutGlass();
  }

  private retryLeftOutGlass(): void {
    if (!this.glassLeftOut) return;
    this.glassLeftOut = false;
    for (const { body } of this.vehicles.values()) if (body.glassLeftOut) this.joinGlassOf(body);
    for (let i = 0; i < this.chunkList.length; i++) {
      const record = this.chunkList[i];
      if (record?.glassLeftOut) this.joinGlassOf(record);
    }
  }

  private mergeOnceRested(record: ChunkRecord): void {
    const { merge, merging } = record;
    const wanted = record.tiered && !record.mergedCovers;
    if (merge && !(wanted && mergeCovers(merge.tier, record.tier))) this.dropMerge(record, merge);
    record.mergeAt = wanted ? MERGE_WANTED : NO_MERGE_WANTED;
    if (wanted) merging.nextAt = MERGE_WANTED;
  }

  private retierDue(): boolean {
    return this.tiersDue && !this.meshesWait();
  }

  private mergeDue(): boolean {
    const vehicleAt = this.vehicleMerging.nextAt;
    const at = this.meshesWait() ? vehicleAt : Math.min(vehicleAt, this.chunkMerging.nextAt);
    return at !== NO_MERGE_WANTED && performance.now() >= at;
  }

  private mergeRestedRows(): void {
    if (!this.mergeDue()) return;
    const started = performance.now();
    this.vehicleMerging.nextAt = NO_MERGE_WANTED;
    for (const { body } of this.vehicles.values()) this.mergeIfRested(body, started);
    if (this.meshesWait()) return;
    this.chunkMerging.nextAt = NO_MERGE_WANTED;
    this.readyNextTiers(started);
    for (let i = 0; i < this.chunkList.length; i++) {
      const record = this.chunkList[i];
      if (record?.nextTier === TIER_UNSET) this.mergeIfRested(record, started);
    }
  }

  private awaitsTier(record: ChunkRecord, tier: number): boolean {
    if (this.forcedTier === null && tier === record.nextTier) return true;
    this.stopAwaiting(record);
    if (tier === record.tier || !this.canReady(record, tier)) return false;
    if (record.merge) this.dropMerge(record, record.merge);
    record.nextTier = tier;
    this.awaitingRecords.push(record);
    this.chunkMerging.nextAt = MERGE_WANTED;
    return true;
  }

  private restsAtMid(record: ChunkRecord): boolean {
    if (this.forcedTier !== null) return false;
    if (record.nextTier === TIER_MID || this.canReady(record, TIER_MID)) return true;
    return record.hasRested && record.mergedCoversAt(TIER_MID);
  }

  private canReady(record: ChunkRecord, tier: number): boolean {
    return (
      this.forcedTier === null &&
      record.tier !== TIER_UNSET &&
      record.hasRested &&
      record.maskedMatrices === null &&
      (record.needsRebuild || !record.mergedCoversAt(tier)) &&
      !this.tierPending(record.needs, tier)
    );
  }

  private tierPending(needs: ChunkNeeds, tier: number): boolean {
    return (
      needs.detailedAt(tier).some((part) => this.detailedPending.has(part)) ||
      needs.farAt(tier).some((part) => this.shellPending(part))
    );
  }

  private stopAwaiting(record: ChunkRecord): void {
    if (record.nextTier === TIER_UNSET) return;
    record.nextTier = TIER_UNSET;
    record.nextIsReady = false;
    this.awaitingRecords.splice(this.awaitingRecords.indexOf(record), 1);
    if (record.merge) this.dropMerge(record, record.merge);
    record.merging.nextAt = Math.min(record.merging.nextAt, record.mergeAt);
  }

  private readyNextTiers(started: number): void {
    const awaiting = this.awaitingRecords;
    if (awaiting.length === 0) return;
    const until = started + MERGING_MS_PER_FRAME;
    let ready = 0;
    for (const record of awaiting) {
      if (!record.nextIsReady && performance.now() < until) this.readyNextTier(record, until);
      if (record.nextIsReady) ready++;
    }
    if (ready > 0) this.showReadyBy = Math.min(this.showReadyBy, started + READY_LEVELS_WAIT_MS);
    if (ready === awaiting.length || started >= this.showReadyBy) this.showReadyTiers();
    if (awaiting.length > 0) this.chunkMerging.nextAt = MERGE_WANTED;
  }

  private readyNextTier(record: ChunkRecord, until: number): void {
    if (record.needsRebuild) this.rebuildRows(record);
    if (!record.mergedCoversAt(record.nextTier)) {
      const merge = record.merge ?? this.startMerge(record, record.nextTier);
      if (merge?.advance(until) === false) return;
      if (merge) this.finishMerge(record, merge);
    }
    record.nextIsReady = true;
  }

  private showReadyTiers(): void {
    this.showReadyBy = NO_MERGE_WANTED;
    for (const record of this.awaitingRecords.filter(({ nextIsReady }) => nextIsReady)) {
      const tier = record.nextTier;
      this.stopAwaiting(record);
      this.showTier(record, tier, this.studsShownAt(record));
    }
    this.settleTiers();
    this.tiersDue = true;
  }

  private rebuildRows(record: ChunkRecord): void {
    this.changed = true;
    const { tier, studsShown, page } = record;
    if (record.merge) this.dropMerge(record, record.merge);
    this.splitGlass(record);
    const kept = record.takeMerged().map((merged) => ({
      merged,
      rows: record.rowsAt(merged.tier).filter((row) => row !== null),
    }));
    record.retireRows(this.retiredRows);
    this.fillRecord(
      record,
      page,
      this.levelCounts().far,
      this.materials,
      this.shellMaterials,
      this.retiredRows,
    );
    record.needsRebuild = false;
    record.tier = TIER_UNSET;
    record.applyTier(tier, studsShown);
    for (const { merged, rows } of kept) {
      const rebuilt = record.rowsAt(merged.tier).filter((row) => row !== null);
      if (drawTheSame(rows, rebuilt)) {
        merged.drawFor(rebuilt);
        record.holdMerged(merged);
        continue;
      }
      record.merging.bytes -= merged.bytes;
      merged.dispose();
      this.noteLeftOut(record, merged.tier, null);
    }
    if (!record.mergedCovers) this.mergeOnceRested(record);
    this.joinGlassOf(record);
    this.sceneBounds.invalidate();
    this.shadowFitStale = true;
    this.staleRebuiltShadows();
  }

  private mergeIfRested(record: ChunkRecord, started: number): void {
    const { merging } = record;
    if (record.mergeAt === MERGE_WANTED) record.mergeAt = started + RESTED_ROWS_MS;
    const until = started + MERGING_MS_PER_FRAME;
    if (started >= record.mergeAt && performance.now() < until) this.mergeRows(record, until);
    merging.nextAt = Math.min(merging.nextAt, record.mergeAt);
  }

  private mergeRows(record: ChunkRecord, until: number): void {
    const merge = record.merge ?? this.startMerge(record, record.tier);
    const done = merge?.advance(until) ?? true;
    record.mergeAt = done ? NO_MERGE_WANTED : until;
    if (!merge || !done) return;
    this.finishMerge(record, merge);
    if (merge.tier !== record.tier) this.retryOutOfRoom(record.merging);
    if (record.merging === this.chunkMerging) this.keepWithinMostBytes(this.chunkMerging);
  }

  private finishMerge(record: ChunkRecord, merge: RowMerge): void {
    const material = this.mergedMaterials(record, merge.tier).mergedRows(OPAQUE_PLASTIC);
    const replaced = record.merged.filter(({ tier }) => mergesOverlap(merge.tier, tier));
    record.merge = null;
    this.dropMerged(record, replaced);
    record.leftOut = record.leftOut.filter(({ tier }) => !mergesOverlap(merge.tier, tier));
    record.holdMerged(merge.finish(material, record.merging.spare));
    this.noteLeftOut(record, merge.tier, merge.leftOut);
    this.drawnRowsChanged();
    if (replaced.length > 0 && !merge.leftOut) this.retryOutOfRoom(record.merging);
  }

  private mergedMaterials(record: ChunkRecord, tier: number): PlasticMaterials {
    if (!record.storage) return this.vehicleMaterials;
    return tier === TIER_NEAR ? this.materials : this.shellMaterials;
  }

  private startMerge(record: ChunkRecord, tier: number): RowMerge | null {
    if (record.maskedMatrices !== null) return null;
    const { far, nearer, leftOut } = this.mergeableRows(record, tier);
    if (far.length + nearer.length < 2) {
      this.noteLeftOut(record, tier, leftOut);
      return null;
    }
    const merge = new RowMerge(tier, far, nearer, leftOut, this.rowShapes);
    this.makeRoom(record.merging, merge.bytes - record.bytesReplacedAt(tier));
    record.merging.bytes += merge.bytes;
    record.merge = merge;
    return merge;
  }

  private dropMerge(record: ChunkRecord, merge: RowMerge): void {
    record.merge = null;
    record.merging.bytes -= merge.bytes;
  }

  private noteLeftOut(record: ChunkRecord, tier: number, leftOut: LeftOutRows | null): void {
    const others = record.leftOut.filter((held) => held.tier !== tier);
    record.leftOut = leftOut ? [leftOut, ...others] : others;
    if (record.leftOut.length > 0) record.merging.outOfRoom.add(record);
    else record.merging.outOfRoom.delete(record);
  }

  private mergeableRows(record: ChunkRecord, tier: number) {
    const { merging, swaps } = record;
    const far: LevelRow[] = [];
    const nearer: LevelRow[] = [];
    let bytes = this.bytesInUse(merging) - record.bytesAt(tier);
    let leftOutBytes = 0;
    let biggestRowBytes = 0;
    const rows = record.rowsAt(tier);
    for (let row = 0; row < rows.length; row++) {
      const levelRow = rows[row];
      if (!levelRow || isSeeThroughRow(levelRow.mesh)) continue;
      if (!this.isPlainRow(record.rows.meshes, row)) continue;
      const rowBytes = this.rowShapes.mergedBytes(levelRow);
      if (rowBytes === 0 || rowBytes > MOST_MERGED_ROW_BYTES) continue;
      if (bytes + rowBytes > merging.mostBytesWith(rowBytes)) {
        leftOutBytes += rowBytes;
        biggestRowBytes = Math.max(biggestRowBytes, rowBytes);
        continue;
      }
      bytes += rowBytes;
      (swaps?.isShownFar(row) ? far : nearer).push(levelRow);
    }
    const leftOut = leftOutBytes > 0 ? { tier, bytes: leftOutBytes, biggestRowBytes } : null;
    return { far, nearer, leftOut };
  }

  private isPlainRow({ kind, lookSlot }: MeshPage, row: number): boolean {
    if (kind[row] === MESH_KIND_FIXED) return true;
    return (
      kind[row] === MESH_KIND_BODY && this.slotLookOf(lookSlot[row] ?? 0).key === OPAQUE_PLASTIC.key
    );
  }

  private bytesInUse(merging: RowMerging): number {
    let { bytes } = merging;
    for (const record of merging.holders) bytes -= record.bytesUnplanned;
    return bytes;
  }

  private makeRoom(merging: RowMerging, bytes: number): void {
    for (const record of merging.holders) {
      if (merging.bytes + bytes <= merging.mostBytes) return;
      if (record.bytesElsewhere === 0) continue;
      const covered = record.mergedCovers;
      const elsewhere = record.merged.filter((merged) => record.isElsewhere(merged));
      this.dropMerged(record, elsewhere);
      if (covered && !record.mergedCovers) this.mergeOnceRested(record);
    }
  }

  private keepWithinMostBytes(merging: RowMerging): void {
    if (merging.bytes <= merging.mostBytes) return;
    this.makeRoom(merging, 0);
    let over = this.bytesInUse(merging) - merging.mostBytes;
    for (const record of merging.holders) {
      if (record.merge) over -= record.bytesAt(record.merge.tier);
    }
    for (const record of merging.holders) {
      if (over <= 0) return;
      if (record.nextTier !== TIER_UNSET) continue;
      over -= record.bytesAt(record.tier);
      this.dropMerged(record, [...record.merged]);
      this.mergeOnceRested(record);
    }
  }

  private splitGlass(record: ChunkRecord): void {
    record.glassWaits = false;
    record.glassLeftOut = false;
    while (record.glass[0]) this.dropGlass(record, record.glass[0]);
  }

  private splitRows(record: ChunkRecord, spare: MergedRows[] | null = null): void {
    const { merging } = record;
    const before = merging.bytes;
    this.splitGlass(record);
    this.startOver(record);
    if (record.merged.length > 0) this.dropMerged(record, [...record.merged], spare);
    if (merging.bytes < before) this.retryOutOfRoom(merging);
  }

  private startOver(record: ChunkRecord): void {
    if (record.nextTier !== TIER_UNSET) {
      this.stopAwaiting(record);
      this.tiersDue = true;
    }
    record.mergeAt = NO_MERGE_WANTED;
    record.leftOut = NOTHING_LEFT_OUT;
    record.merging.outOfRoom.delete(record);
    if (record.merge) this.dropMerge(record, record.merge);
  }

  private dropMerged(
    record: ChunkRecord,
    dropped: ReadonlyArray<MergedRows>,
    spare: MergedRows[] | null = null,
  ): void {
    for (const merged of dropped) {
      record.merging.bytes -= merged.bytes;
      record.dropMerged(merged, spare);
      this.drawnRowsChanged();
    }
  }

  private retryOutOfRoom(merging: RowMerging): void {
    const { outOfRoom } = merging;
    if (outOfRoom.size === 0) return;
    let bytes = this.bytesInUse(merging);
    for (const record of outOfRoom) {
      const leftOut = record.leftOutAt(record.tier);
      if (!leftOut || record.merge || record.nextTier !== TIER_UNSET) continue;
      const wanted = bytes + leftOut.bytes;
      const most = merging.mostBytesWith(leftOut.biggestRowBytes);
      const scheduled = record.mergeAt !== NO_MERGE_WANTED;
      if (!scheduled && record.mergedCovers && wanted > most) continue;
      bytes = wanted;
      if (scheduled) continue;
      record.mergeAt = MERGE_WANTED;
      merging.nextAt = MERGE_WANTED;
    }
  }

  private drawnRowsChanged(): void {
    this.changed = true;
  }

  private studWaits(record: ChunkRecord, owner: number): boolean {
    if (owner < STUD_OF_UNOWNED_PART) return this.waitingOwners.has(owner);
    const part = owner - STUD_OF_UNOWNED_PART;
    const tier = record.tier;
    if (!record.tiered || tier === TIER_NEAR || tier === TIER_UNSET) {
      return this.detailedPending.has(part);
    }
    return this.shellPending(part);
  }

  private maskStuds(record: ChunkRecord, mesh: StudMesh, from: number, count: number): void {
    const page = record.page;
    const basis = mesh.studBasisAndColorIndex.array;
    let hiddenBasis = NO_HIDDEN_BASIS;
    for (let i = 0; i < count; i++) {
      const stud = from + i;
      const original = page.studBasisAndColorIndex[stud] ?? 0;
      const owner = page.owners[page.partCount + stud] ?? 0;
      if (owner === 0 || !this.studWaits(record, owner)) {
        basis[i] = original;
        continue;
      }
      if (hiddenBasis === NO_HIDDEN_BASIS) {
        hiddenBasis = this.studBases.indexOf(HIDDEN_STUD_BASIS, 0);
        this.uploadStudBases();
      }
      basis[i] = ((original & ~STUD_BASIS_INDEX_MASK) | hiddenBasis) >>> 0;
    }
    mesh.studBasisAndColorIndex.needsUpdate = true;
  }

  async init(config: SceneBackendConfig): Promise<BackendInfo> {
    const webGpu = config.api === "webgpu" ? await startWebGpu() : null;
    const webGpuFailure = webGpu?.kind === "failed" ? webGpu.reason : null;
    const renderer = await startRetryingRefusedContexts(
      config.canvas,
      () =>
        new WebGPURenderer({
          canvas: config.canvas,
          antialias: config.antialias,
          forceWebGL: config.api === "webgl2" || webGpuFailure !== null,
          reversedDepthBuffer: true,
          ...(webGpu?.kind === "device" ? { device: webGpu.device } : {}),
        }),
    );
    this.chunkRenderOrigin.install(renderer);
    this.watchForFailure(renderer, config.canvas);
    this.watchBuffers(renderer);
    renderer.info.autoReset = false;
    this.setPixelRatio(renderer, config.pixelRatio);
    renderer.setSize(config.canvas.clientWidth, config.canvas.clientHeight, false);
    const culling = new ChunkCullingPipeline(this.drawnParts, this.shadowCasters);
    culling.drawOnlyInView(this.rowsInView);
    renderer.drawingPipeline = culling;
    this.renderer = renderer;
    this.ground.limitUnderlay(gpuTextureLimit(renderer));
    config.canvas.ownerDocument.defaultView?.addEventListener("pagehide", (event) => {
      if (!event.persisted) this.ground.releaseUnderlay();
    });
    this.nodeFrame = nodeFrameOf(renderer);
    renderer.setOpaqueSort(opaqueSort);
    renderer.setTransparentSort(transparentSort);
    this.materials = new PlasticMaterials(config.look.plastic, 1, this.studLookups);
    this.shellMaterials = this.materials.sharingShaders();
    this.vehicleMaterials = this.materials.sharingShaders();
    this.vehicleShellMaterials = this.materials.sharingShaders();
    const ghostTint = this.ghostMaterials.tint;
    this.ghostMaterials = new PlasticMaterials(
      config.look.plastic,
      GHOST_OPACITY,
      this.studLookups,
      this.ghostHatch,
      this.ghostEmissive,
    );
    this.ghostMaterials.tint = ghostTint;
    this.scene.background = new Color(SKY_COLOR);
    const adapter = this.describeAdapter(renderer);
    this.light(renderer, config.look, isSoftwareRasterizer(adapter));
    if (config.look.gtao || config.look.outlines || config.look.bevel || config.look.oit) {
      this.pipeline = new LookPipeline(
        renderer,
        this.scene,
        this.perspective,
        config.look,
        SUN_DIRECTION,
        config.pixelRatio,
        this.drawnParts,
      );
    }
    this.stageOverlays();
    const input = config.canvas.ownerDocument.defaultView;
    if (input) {
      this.ghostShaders = new GhostShaders(
        {
          renderer,
          scene: this.scene,
          input,
          busy: () => this.ghostModel !== null || this.needsFrame() || this.idleWorkHeld(),
          lost: () => this.failure !== undefined,
          passFor: (camera) =>
            camera === this.perspective && this.pipeline ? this.pipeline.scenePass : null,
        },
        this.ghostMaterials,
      );
      this.ghostShaders.prepareOverlay(this.ground.extentSample());
      for (const sample of this.plan.heldStrokeSamples()) {
        this.ghostShaders.prepareOverlay(sample, this.orthographic);
      }
    }
    this.watchContrast(config.canvas.ownerDocument);
    this.resize(config.canvas.clientWidth, config.canvas.clientHeight);
    return {
      requestedApi: config.api,
      backgroundSrgb: SKY_COLOR,
      activeApi: this.isWebGpu(renderer) ? "webgpu" : "webgl2",
      adapter,
      look: config.look,
      shadows: this.shadowsOn,
      ...(webGpuFailure === null ? {} : { webGpuFailure }),
    };
  }

  private watchContrast(doc: Document): void {
    this.contrastObserver?.disconnect();
    this.contrastObserver = undefined;
    const view = doc.defaultView;
    if (!view) return;
    const root = doc.documentElement;
    const update = (): void => {
      this.setContrast(root.getAttribute("data-contrast") === "high" ? "high" : "standard");
    };
    update();
    this.contrastObserver = new view.MutationObserver(update);
    this.contrastObserver.observe(root, { attributes: true, attributeFilter: ["data-contrast"] });
  }

  private setContrast(contrast: Contrast): void {
    if (contrast === this.contrast) return;
    this.contrast = contrast;
    const colors = CONTRAST_COLORS[contrast];
    const inks = CONTRAST_GHOST_INKS[contrast];
    this.hoverStrokes.setCoreColor(new Color(colors.hover));
    this.selectionStrokes.setCoreColor(new Color(colors.accent));
    this.blockerStrokes.setCoreColor(inks.refused);
    this.planSelection.setCoreColor(colors.accent);
    this.planBlockers.setCoreColor(colors.refused);
    this.trackEndArrows.setJoinableColor(colors.accent);
    this.ghostStreetMaterial.color.setHex(colors.accent);
    this.ghostHit.material.color.setHex(colors.refused);
    const tone = this.ghostTone;
    this.ghostStrokes.setCoreColor(tone ? inks[tone] : inks.fits);
    if (tone) this.ghostMaterials.tint = CONTRAST_GHOST_TINTS[contrast][tone];
    this.plan.setContrastColors(colors);
    this.liveChanged = true;
  }

  private light(renderer: WebGPURenderer, look: LookSettings, software: boolean): void {
    const sun = this.sun;
    sun.intensity = look.plastic ? PLASTIC_SUN_INTENSITY : SUN_INTENSITY;
    sun.position.copy(SUN_DIRECTION);
    this.scene.add(sun, sun.target);
    if (look.plastic) {
      const environment = skyEnvironment();
      this.scene.environment = environment;
      this.scene.environmentIntensity = ENVIRONMENT_INTENSITY;
      for (const materials of [
        this.materials,
        this.shellMaterials,
        this.vehicleMaterials,
        this.vehicleShellMaterials,
        this.ghostMaterials,
      ]) {
        materials.setEnvironment(environment, ENVIRONMENT_INTENSITY);
      }
      this.scene.add(new HemisphereLight(FILL_SKY_COLOR, FILL_GROUND_COLOR, FILL_INTENSITY));
    } else {
      this.scene.add(new HemisphereLight(SKY_COLOR, GROUND_BOUNCE_COLOR, HEMISPHERE_INTENSITY));
    }
    renderer.shadowMap.enabled = true;
    sun.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    sun.shadow.autoUpdate = false;
    sun.shadow.shadowNode = this.sunShadow;
    sampleShadowsOnlyWhileShown(sun.shadow);
    this.shadowsOn = look.shadows && !software;
    sun.castShadow = this.shadowsOn;
  }

  setShadows(on: boolean): void {
    if (this.shadowsOn === on) return;
    this.shadowsOn = on;
    const sun = this.sun;
    if (on && !sun.castShadow) {
      sun.castShadow = true;
      this.planWarmUp.lightsChanged();
    }
    sun.shadow.intensity = on ? 1 : 0;
    if (on && this.shadowFitStale) this.shadowFit.clear();
    this.changed = true;
  }

  private staleShadows(): void {
    this.shadowStale = true;
  }

  private staleTierShadows({ key, tier, shadowTier }: ChunkRecord): void {
    if (tier === TIER_FAR && shadowTier === TIER_FAR && this.farModelChunks.has(key)) {
      this.staleShadows();
    } else this.restShadowsStale = true;
  }

  private staleRebuiltShadows(): void {
    this.restShadowsStale = true;
    this.shadowGeometryRebuilt = true;
  }

  private countFarModelChunks(node: FarModelNode, change: number): void {
    for (let i = 0; i < node.chunkKeys.length; i++) {
      const key = node.chunkKeys[i] ?? 0;
      const count = (this.farModelChunks.get(key) ?? 0) + change;
      if (count > 0) this.farModelChunks.set(key, count);
      else this.farModelChunks.delete(key);
    }
  }

  private restShadowsDue(): boolean {
    return this.restShadowsStale && this.awaitingRecords.length === 0 && !this.tiersDue;
  }

  private restShadows(): void {
    if (!this.eyeInOriginChunk()) return;
    if (this.shadowsDrawnFromHere()) this.restShadowsStale = false;
    else this.staleShadows();
  }

  private shadowsDrawnFromHere(): boolean {
    if (
      this.shadowGeometryRebuilt ||
      this.shadowOriginX !== this.renderOriginX ||
      this.shadowOriginZ !== this.renderOriginZ
    ) {
      return false;
    }
    for (let i = 0; i < this.chunkList.length; i++) {
      const record = this.chunkList[i];
      if (record && record.shadowTier !== record.tier) return false;
    }
    for (const { body, group } of this.vehicles.values()) {
      if (!group.moves && body.shadowTier !== body.tier) return false;
    }
    return true;
  }

  private rememberShadows(): void {
    this.shadowGeometryRebuilt = false;
    this.shadowOriginX = this.renderOriginX;
    this.shadowOriginZ = this.renderOriginZ;
    for (let i = 0; i < this.chunkList.length; i++) {
      const record = this.chunkList[i];
      if (record) record.shadowTier = record.tier;
    }
    for (const { body } of this.vehicles.values()) body.shadowTier = body.tier;
  }

  private takeBackUndrawnShadows(): void {
    const { shadow } = this.sun;
    if (!shadow.needsUpdate) return;
    shadow.needsUpdate = false;
    this.staleShadows();
  }

  private refreshShadows(): void {
    this.fitShadows();
    if (this.restShadowsDue() && !this.viewMoved) this.restShadows();
    if (!this.shadowsOn || (!this.shadowStale && !this.movingShadowsStale)) return;
    if (this.shadowStale) {
      this.sortMovingVehicles();
      this.rememberShadows();
      this.restShadowsStale = false;
    }
    this.sunShadow.drawNext(this.shadowStale, this.vehiclesMove);
    this.sun.shadow.needsUpdate = true;
    this.shadowStale = false;
    this.movingShadowsStale = false;
    this.shadowDraw++;
  }

  private sortMovingVehicles(): void {
    this.vehiclesMove = false;
    for (const { group, movedBeforeShadowDraw } of this.vehicles.values()) {
      group.moves = movedBeforeShadowDraw === this.shadowDraw;
      this.vehiclesMove ||= group.moves;
    }
  }

  private fitShadows(): void {
    if (!this.shadowsOn || this.chunkList.length === 0) return;
    const settling = !this.viewMoved && !this.shadowFitSettled;
    if (!this.shadowFitStale && !settling) return;
    this.shadowFitStale = false;
    const bounds = this.sceneBounds;
    bounds.refresh(this.chunkList);
    const view = this.view;
    const atX = view[VIEW_AT_X] ?? 0;
    const atZ = view[VIEW_AT_Z] ?? 0;
    const eyeOffsetX = (view[VIEW_EYE_X] ?? 0) - atX;
    const eyeOffsetY = (view[VIEW_EYE_Y] ?? 0) - (view[VIEW_AT_Y] ?? 0);
    const eyeOffsetZ = (view[VIEW_EYE_Z] ?? 0) - atZ;
    const fit = this.shadowFit;
    const wanted = fit.wanted;
    wanted[FIT_SCENE_MIN_X] = bounds.minX;
    wanted[FIT_SCENE_MAX_X] = bounds.maxX;
    wanted[FIT_SCENE_MIN_Z] = bounds.minZ;
    wanted[FIT_SCENE_MAX_Z] = bounds.maxZ;
    wanted[FIT_CENTRE_X] = atX;
    wanted[FIT_CENTRE_Z] = atZ;
    wanted[FIT_REACH] =
      SHADOW_VIEW_REACH *
      Math.sqrt(eyeOffsetX * eyeOffsetX + eyeOffsetY * eyeOffsetY + eyeOffsetZ * eyeOffsetZ);
    if (settling) fit.clear();
    const refitted = fit.fit();
    this.shadowFitSettled = settling || refitted;
    this.aimSun();
  }

  private shadowsAtRest(): boolean {
    return (
      (this.shadowFitSettled && (!this.restShadowsDue() || !this.eyeInOriginChunk())) ||
      !this.shadowsOn ||
      this.chunkList.length === 0 ||
      this.camera === this.orthographic
    );
  }

  private aimSun(): void {
    const fit = this.shadowFit;
    if (!fit.hasFit) return;
    const bounds = this.sceneBounds;
    const minY = Math.min(bounds.minY, 0);
    const maxY = Math.max(bounds.maxY, SHADOW_LEAST_TOP_LDU);
    const aim = this.sunAim;
    if (
      this.sunAimed &&
      aim[AIMED_MIN_X] === fit.minX &&
      aim[AIMED_MAX_X] === fit.maxX &&
      aim[AIMED_MIN_Y] === minY &&
      aim[AIMED_MAX_Y] === maxY &&
      aim[AIMED_MIN_Z] === fit.minZ &&
      aim[AIMED_MAX_Z] === fit.maxZ
    ) {
      return;
    }
    this.sunAimed = true;
    aim[AIMED_MIN_X] = fit.minX;
    aim[AIMED_MAX_X] = fit.maxX;
    aim[AIMED_MIN_Y] = minY;
    aim[AIMED_MAX_Y] = maxY;
    aim[AIMED_MIN_Z] = fit.minZ;
    aim[AIMED_MAX_Z] = fit.maxZ;
    const spanX = fit.maxX - fit.minX;
    const spanY = maxY - minY;
    const spanZ = fit.maxZ - fit.minZ;
    const reach =
      Math.sqrt(spanX * spanX + spanY * spanY + spanZ * spanZ) / 2 + SHADOW_DEPTH_MARGIN_LDU;
    const targetX = (fit.minX + fit.maxX) / 2;
    const targetY = (minY + maxY) / 2;
    const targetZ = (fit.minZ + fit.maxZ) / 2;
    const sunX = SUN_TOWARD.x * reach + targetX;
    const sunY = SUN_TOWARD.y * reach + targetY;
    const sunZ = SUN_TOWARD.z * reach + targetZ;
    aim[SUN_TARGET_X] = targetX;
    aim[SUN_TARGET_Y] = targetY;
    aim[SUN_TARGET_Z] = targetZ;
    aim[SUN_POSITION_X] = sunX;
    aim[SUN_POSITION_Y] = sunY;
    aim[SUN_POSITION_Z] = sunZ;
    let left = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let bottom = Number.POSITIVE_INFINITY;
    let top = Number.NEGATIVE_INFINITY;
    let near = Number.POSITIVE_INFINITY;
    let far = Number.NEGATIVE_INFINITY;
    for (let corner = 0; corner < 8; corner++) {
      const offsetX = (corner & 1 ? fit.maxX : fit.minX) - sunX;
      const offsetY = (corner & 2 ? maxY : minY) - sunY;
      const offsetZ = (corner & 4 ? fit.maxZ : fit.minZ) - sunZ;
      const x = offsetX * SUN_ACROSS.x + offsetY * SUN_ACROSS.y + offsetZ * SUN_ACROSS.z;
      const y = offsetX * SUN_UP.x + offsetY * SUN_UP.y + offsetZ * SUN_UP.z;
      const depth = -(offsetX * SUN_TOWARD.x + offsetY * SUN_TOWARD.y + offsetZ * SUN_TOWARD.z);
      left = Math.min(left, x);
      right = Math.max(right, x);
      bottom = Math.min(bottom, y);
      top = Math.max(top, y);
      near = Math.min(near, depth);
      far = Math.max(far, depth);
    }
    const shadow = this.sun.shadow;
    const camera = shadow.camera;
    const span = Math.max(right - left, top - bottom);
    const widening = (span / 2) * SHADOW_PROJECTION_ROUNDING;
    camera.left = left - widening;
    camera.right = right + widening;
    camera.bottom = bottom - widening;
    camera.top = top + widening;
    camera.near = Math.max(1, near - SHADOW_DEPTH_MARGIN_LDU);
    camera.far = far + SHADOW_DEPTH_MARGIN_LDU;
    const depthRange = camera.far - camera.near;
    writeOrthographicProjection(camera, this.shadowProjection);
    const texelLdu = span / SHADOW_MAP_SIZE;
    shadow.normalBias = texelLdu * SHADOW_NORMAL_BIAS_TEXELS;
    shadow.bias = -SHADOW_BIAS_LDU / depthRange;
    this.placeSun();
    this.staleShadows();
  }

  private placeSun(): void {
    const aim = this.sunAim;
    const sun = this.sun;
    const target = sun.target.position;
    target.x = (aim[SUN_TARGET_X] ?? 0) - this.renderOriginX;
    target.y = aim[SUN_TARGET_Y] ?? 0;
    target.z = (aim[SUN_TARGET_Z] ?? 0) - this.renderOriginZ;
    const position = sun.position;
    position.x = (aim[SUN_POSITION_X] ?? 0) - this.renderOriginX;
    position.y = aim[SUN_POSITION_Y] ?? 0;
    position.z = (aim[SUN_POSITION_Z] ?? 0) - this.renderOriginZ;
    sun.updateMatrixWorld();
    sun.target.updateMatrixWorld();
  }

  private rebaseShadows(): void {
    if (!this.sunAimed) return;
    this.placeSun();
    this.sun.shadow.updateMatrices(this.sun);
    this.restShadowsStale = true;
  }

  private watchForFailure(renderer: WebGPURenderer, canvas: HTMLCanvasElement): void {
    const device = webGpuDevice(renderer.backend);
    if (device) {
      void device.lost.then((info) =>
        this.fail(`WebGPU device lost (${info.reason}): ${info.message}`),
      );
      device.addEventListener("uncapturederror", (event) =>
        this.fail(`WebGPU error: ${event.error.message}`),
      );
      return;
    }
    canvas.addEventListener("webglcontextlost", () => this.fail("WebGL2 context lost"));
  }

  private watchBuffers(renderer: WebGPURenderer): void {
    const device = webGpuDevice(renderer.backend);
    if (device) {
      this.bufferTally.watchWebGpu(device);
      return;
    }
    const gl = webGl2Context(renderer.backend);
    if (gl) this.bufferTally.watchWebGl2(gl);
  }

  private fail(reason: string): void {
    this.failure ??= reason;
    this.ground.releaseUnderlay();
  }

  private throwIfFailed(): void {
    if (this.failure !== undefined)
      throw new Error(`Rendering failed, frames are not valid: ${this.failure}`);
  }

  private isWebGpu(renderer: WebGPURenderer): boolean {
    return webGpuDevice(renderer.backend) !== undefined;
  }

  private describeAdapter(renderer: WebGPURenderer): string {
    const device = webGpuDevice(renderer.backend);
    if (device) {
      const info = device.adapterInfo;
      return [info.vendor, info.architecture, info.device, info.description]
        .filter((s) => s !== "")
        .join(" / ");
    }
    const gl = webGl2Context(renderer.backend);
    if (!gl) return "unknown WebGL2 context";
    const debug = gl.getExtension("WEBGL_debug_renderer_info");
    const vendor = debug
      ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL)
      : gl.getParameter(gl.VENDOR);
    const name = debug
      ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER);
    return `${String(vendor)} / ${String(name)}`;
  }

  private ldrawColor(code: number): LdrawColor {
    if (isDirectColor(code)) return { srgb: directColorSrgb(code), alpha: DIRECT_COLOR_ALPHA };
    const color = this.ldrawColorTable.get(code);
    if (color === undefined) throw new Error(`LDraw colour ${code} is not in LDConfig`);
    return color;
  }

  private paletteColor(index: number): LdrawColor {
    const at = index * COLOR_CHANNELS;
    this.scratchColor.setRGB(
      (this.paletteSrgb[at] ?? 0) / 255,
      (this.paletteSrgb[at + 1] ?? 0) / 255,
      (this.paletteSrgb[at + 2] ?? 0) / 255,
      SRGBColorSpace,
    );
    return {
      srgb: this.scratchColor.getHex(SRGBColorSpace),
      alpha: this.paletteAlpha[index] ?? OPAQUE_ALPHA,
    };
  }

  private readonly linearColor = (code: number, out: Float32Array): void => {
    this.scratchColor.setHex(this.ldrawColor(code).srgb, SRGBColorSpace);
    out[0] = this.scratchColor.r;
    out[1] = this.scratchColor.g;
    out[2] = this.scratchColor.b;
  };

  private readonly alphaOf = (code: number): number => this.ldrawColor(code).alpha;

  private partGeometries(part: PartAsset, studMeshes: ReadonlyArray<MeshArrays>): PartGeometries {
    const hasBodyRow = hasStuddedBody(part, studMeshes);
    const body =
      inheritBodyGeometry(part) ??
      (hasBodyRow ? studlessBodyGeometry(part, studMeshes) : undefined);
    return new PartGeometries(
      part,
      body,
      hasBodyRow,
      fixedColorGeometries(part.mesh, this.linearColor, this.alphaOf, {
        studs: part,
        primitives: studMeshes,
      }),
      studMeshes,
    );
  }

  private level(set: GeometrySet): LevelGeometries {
    const studMeshes = set.studPrimitives.map((primitive) => primitive.mesh);
    return {
      parts: set.parts.map((part) => this.partGeometries(part, studMeshes)),
      studs: studMeshes.map((mesh) => primitiveGeometry(mesh)),
      studMeshes,
    };
  }

  private setPartBounds(index: number, part: PartAsset): void {
    if ((index + 1) * BOUNDS_FLOATS > this.partBounds.length) {
      const grown = new Float32Array(
        Math.max((index + 1) * BOUNDS_FLOATS, this.partBounds.length * 2),
      );
      grown.set(this.partBounds);
      this.partBounds = grown;
    }
    this.partBounds.set(part.boundsMin, index * BOUNDS_FLOATS);
    this.partBounds.set(part.boundsMax, index * BOUNDS_FLOATS + 3);
    if (index >= this.ghostPartSeen.length) {
      this.ghostPartSeen = new Uint8Array(Math.max(index + 1, this.ghostPartSeen.length * 2));
    }
  }

  setPalette(palette: PartPalette): void {
    this.changed = true;
    this.clearChunks();
    this.studBases = new StudBasisTable();
    this.uploadedStudBases = 0;
    for (const node of this.farModelList) disposeDescendants(node.group);
    this.farModelHolders.clear();
    this.farModelNodes.clear();
    this.farModelChunks.clear();
    this.farModelPlacements.clear();
    this.farModelList = [];
    this.setGhost(null);
    this.disposeGhostRows();
    disposeLevel(this.detailedLevel);
    disposeLevel(this.farLevel);
    for (const geometries of this.farModelGeometries) {
      for (const fixed of geometries ?? []) fixed.geometry.dispose();
    }
    this.ldrawColorTable = palette.ldrawColors;
    this.detailedLevel = this.level(palette.detailed);
    this.farLevel = emptyLevel();
    this.paletteCounts = undefined;
    this.farModelGeometries = [];
    this.plan.setStudPrimitives(palette.detailed.studPrimitives);
    this.tiered = false;
    this.partBounds = new Float32Array(palette.detailed.parts.length * BOUNDS_FLOATS);
    this.ghostPartSeen = new Uint8Array(palette.detailed.parts.length);
    palette.detailed.parts.forEach((part, p) => this.setPartBounds(p, part));
    this.installColors(palette.colors);
  }

  private installColors(colors: PaletteColors): void {
    const colorCount = colors.srgb.length / COLOR_CHANNELS;
    this.paletteSrgb = colors.srgb;
    this.paletteAlpha = colors.alpha;
    this.linearColors = grainMixed(
      linearFromSrgb(colors.srgb, this.scratchColor),
      linearFromSrgb(colors.grainSrgb, this.scratchColor),
      colors.grainFraction,
    );
    const slots = lookSlotsOf(colors);
    this.slotLooks = slots.slotLooks;
    this.blendingLooks = Uint8Array.from(slots.slotLooks, (look) =>
      look.alpha === OPAQUE_ALPHA ? 0 : 1,
    );
    this.colorLookSlot = slots.colorLookSlot;
    this.ghostShaders?.prepare(this.slotLooks);
    refreshLookup(this.studLookups.linearColorTexture, opaqueLookup(this.linearColors, colorCount));
    refreshLookup(
      this.studLookups.linearEdgeTexture,
      opaqueLookup(linearFromSrgb(colors.edgeSrgb, this.scratchColor), colorCount),
    );
    refreshLookup(
      this.studLookups.linearGlowTexture,
      opaqueLookup(glowOf(this.linearColors, colors.luminance), colorCount),
    );
  }

  setColors(colors: PaletteColors, ldrawColors: ReadonlyMap<number, LdrawColor>): void {
    const { colorLookSlot } = lookSlotsOf(colors);
    if (!this.everyPage((page) => preservesLookSlotSharing(page, colorLookSlot))) {
      throw new Error(
        "setColors may only append colours: an existing colour would change which colours share its look slot",
      );
    }
    this.changed = true;
    this.ldrawColorTable = ldrawColors;
    this.installColors(colors);
    this.rebuildPages(
      () => true,
      (page) => regroupedPage(page, this.linearColors, this.colorLookSlot),
      (page) => this.regroupedGhostPage(page),
    );
    for (const [key, record] of this.chunks) {
      if (this.overlaysShown || !isCrossingRampPreviewChunk(key)) {
        this.plan.setPartPage(key, record.page);
      }
    }
  }

  private everyPage(test: (page: InstancePage) => boolean): boolean {
    for (const record of this.chunks.values()) if (!test(record.page)) return false;
    for (const record of this.vehicles.values()) if (!test(record.body.page)) return false;
    return this.ghostPage === null || test(this.ghostPage);
  }

  private rebuildPages(
    affected: (page: InstancePage) => boolean,
    rebuild: (page: InstancePage) => InstancePage = (page) => page,
    rebuildGhostPage: (page: InstancePage) => InstancePage = rebuild,
  ): void {
    for (const [key, record] of Array.from(this.chunks)) {
      if (affected(record.page)) this.placeChunk(key, rebuild(record.page));
    }
    for (const [vehicle, record] of Array.from(this.vehicles)) {
      if (affected(record.body.page)) this.rebuildVehicle(vehicle, rebuild(record.body.page));
    }
    const ghost = this.ghostPage;
    if (ghost && affected(ghost)) this.rebuildGhost(rebuildGhostPage(ghost));
  }

  private regroupedGhostPage(page: InstancePage): InstancePage {
    const into =
      this.spareGhostMarks.length >= page.instanceCount
        ? this.spareGhostMarks
        : new Uint8Array(grownCapacity(this.spareGhostMarks.length, page.instanceCount));
    const regrouped = regroupedPage(
      page,
      this.linearColors,
      this.colorLookSlot,
      this.ghostMarks,
      into,
    );
    this.spareGhostMarks = this.ghostMarks;
    this.ghostMarks = into;
    return regrouped;
  }

  addParts(parts: ReadonlyArray<PartAsset>): void {
    const { parts: held, studMeshes } = this.detailedLevel;
    const added = parts.map((part) => this.partGeometries(part, studMeshes));
    this.changed = true;
    parts.forEach((part, p) => this.setPartBounds(held.length + p, part));
    held.push(...added);
    this.paletteCounts = undefined;
  }

  setPartMeshes(updates: ReadonlyArray<PartMeshUpdate>): void {
    const changed = new Set<number>();
    const detailedChanged = new Set<number>();
    const farChanged = new Set<number>();
    const arrived = new Set<number>();
    for (const { index, level, part } of updates) {
      if (index >= this.detailedLevel.parts.length) {
        throw new RangeError(`part ${index} is not in the palette`);
      }
      if (
        level === "detailed" ? this.detailedPending.delete(index) : this.detailedPending.has(index)
      ) {
        arrived.add(index);
      }
      const geometries = level === "far" ? this.farLevel : this.detailedLevel;
      disposePart(geometries.parts[index]);
      geometries.parts[index] = this.partGeometries(part, geometries.studMeshes);
      this.paletteCounts = undefined;
      if (level === "detailed") {
        this.setPartBounds(index, part);
        detailedChanged.add(index);
        changed.add(index);
      } else if (this.tiered) {
        farChanged.add(index);
        changed.add(index);
      }
    }
    if (arrived.size > 0) {
      for (const index of arrived) {
        for (const owner of this.partOwners.get(index) ?? NO_KEYS) this.dirtyOwners.add(owner);
        this.plan.partChanged(index);
        this.remaskUnownedStuds(index);
      }
      this.settleOwners();
      this.changed = true;
    }
    if (changed.size === 0) return;
    if (detailedChanged.size > 0) this.plan.meshesChanged();
    this.changed = true;
    for (const [key, record] of Array.from(this.chunks)) {
      if (!usesAnyShape(record.page.partRuns, changed)) continue;
      if (
        record.needs.drawsAnyPart(record.tier, detailedChanged, farChanged, this.farLevel.parts)
      ) {
        this.placeChunk(key, record.page);
      } else {
        record.needsRebuild = true;
        record.nextIsReady = false;
      }
    }
    for (const [vehicle, { body }] of Array.from(this.vehicles)) {
      if (!usesAnyShape(body.page.partRuns, changed)) continue;
      if (body.needs.drawsAnyPart(body.tier, detailedChanged, farChanged, this.farLevel.parts)) {
        this.rebuildVehicle(vehicle, body.page);
      } else {
        body.needsRebuild = true;
      }
    }
    const ghost = this.ghostPage;
    if (ghost && usesAnyShape(ghost.partRuns, detailedChanged)) this.rebuildGhost(ghost);
  }

  setFarStuds(studPrimitives: ReadonlyArray<StudPrimitiveAsset>): void {
    this.changed = true;
    if (studPrimitives.length !== this.detailedLevel.studs.length) {
      throw new Error("the far stud primitives do not match the palette's stud primitives");
    }
    for (const stud of this.farLevel.studs) stud.dispose();
    const studMeshes = studPrimitives.map((primitive) => primitive.mesh);
    this.farLevel.studs = studMeshes.map((mesh) => primitiveGeometry(mesh));
    this.farLevel.studMeshes = studMeshes;
    this.farLevel.parts = this.farLevel.parts.map((part) => {
      disposePart(part);
      return part && this.partGeometries(part.source, studMeshes);
    });
    this.paletteCounts = undefined;
    this.tiered = true;
    this.rebuildPages(() => true);
  }

  setFarModelMesh(modelIndex: number, mesh: PartMesh): void {
    this.changed = true;
    for (const fixed of this.farModelGeometries[modelIndex] ?? []) fixed.geometry.dispose();
    this.farModelGeometries[modelIndex] = fixedColorGeometries(
      mesh,
      this.linearColor,
      this.alphaOf,
    );
    for (const [id, placement] of Array.from(this.farModelPlacements)) {
      if (placement.modelIndex === modelIndex) this.setFarModel(id, placement);
    }
    this.farModelStandInChanged(modelIndex);
  }

  private levelCounts(): PaletteCounts {
    this.paletteCounts ??= {
      detailed: levelCountsOf(this.detailedLevel),
      far: levelCountsOf(this.farLevel),
    };
    return this.paletteCounts;
  }

  private pageFor(instances: ChunkInstances): InstancePage {
    const page = pageOf(instances, this.linearColors, this.colorLookSlot, this.studBases);
    this.uploadStudBases();
    return page;
  }

  private ghostPageOf(
    model: ChunkInstances,
    marks: InstanceMarks | null,
    marksOut: Uint8Array,
  ): InstancePage {
    const page = this.ghostPages.write(
      model,
      this.linearColors,
      this.colorLookSlot,
      this.studBases,
      marks,
      marksOut,
    );
    this.uploadStudBases();
    return page;
  }

  private uploadStudBases(): void {
    if (this.studBases.count !== this.uploadedStudBases) {
      refreshLookup(this.studLookups.studBasisTexture, this.studBases.columns);
      this.uploadedStudBases = this.studBases.count;
    }
  }

  setChunk(key: number, chunk: ChunkInstances): void {
    this.changed = true;
    const record = this.chunks.get(key) ?? this.addChunkRecord(key, chunk);
    const storage = record.storage;
    if (!storage) throw new Error(`chunk ${key} has no page storage`);
    const page = storage.write(chunk, this.linearColors, this.colorLookSlot, this.studBases);
    this.uploadStudBases();
    this.placeChunk(key, page);
    if (isCrossingRampPreviewChunk(key)) {
      record.group.visible = this.overlaysShown;
      this.plan.setPartPage(key, this.overlaysShown ? page : null);
    } else this.plan.setPartPage(key, page);
  }

  private addChunkRecord(key: number, chunk: ChunkInstances): ChunkRecord {
    const record =
      this.spareRecords.pop() ??
      new ChunkRecord(
        new PooledInstancePage(this.pageScratch, CHUNK_STORAGE),
        EMPTY_PAGE,
        NO_NEEDS,
        this.chunkMerging,
      );
    record.key = key;
    const edgeSlot = chunkEdgeSlot(chunk.originX, chunk.originZ);
    record.edgeSlot = isCrossingRampPreviewChunk(key) ? GHOST_EDGE_SLOT : edgeSlot;
    record.tier = TIER_UNSET;
    record.needsRebuild = false;
    this.chunks.set(key, record);
    this.chunkList.push(record);
    this.chunkHolders.add(record.group, key);
    return record;
  }

  private placeGroup(group: Group, originX: number, originZ: number): void {
    group.position.set(originX - this.renderOriginX, 0, originZ - this.renderOriginZ);
    group.updateMatrix();
    group.updateMatrixWorld(true);
  }

  private placeChunk(key: number, page: InstancePage, tierRebuild = false): void {
    this.changed = true;
    const record = this.chunks.get(key);
    if (!record) throw new Error(`chunk ${key} is not placed`);
    this.splitRows(record, this.chunkMerging.spare);
    record.retireRows(this.retiredRows);
    record.page = page;
    record.tiered = this.tiered;
    record.needs = this.needsFor(record, page);
    if (this.meshesWait()) {
      record.showRows();
      writePageExtent(record, page, this.partBounds);
      record.boxRows();
    } else {
      this.fillRecord(
        record,
        page,
        this.tiered ? this.levelCounts().far : undefined,
        this.materials,
        this.shellMaterials,
        this.retiredRows,
      );
    }
    const waiting = this.meshesWait();
    record.needsRebuild = waiting;
    if (waiting) {
      record.tier = TIER_UNSET;
      this.releaseHolds(record);
    } else {
      this.measureStudPitch(record, this.view);
      const tier = this.tierOf(record);
      record.tier = TIER_UNSET;
      record.applyTier(tier, this.studsShownAt(record));
      this.syncNeeds(record);
    }
    this.mergeOnceRested(record);
    this.joinGlassOf(record);
    this.indexOwners(record);
    this.settleOwners();
    this.maskStandIns(record);
    this.placeGroup(record.group, page.originX, page.originZ);
    this.chunkRenderOrigin.add(record.group, page.originX, page.originZ);
    this.sceneBounds.invalidate();
    this.shadowFitStale = true;
    if (tierRebuild) this.staleRebuiltShadows();
    else this.staleShadows();
    this.disposeRetiredRowsWhenHeadless();
  }

  private needsFor(record: ChunkRecord, page: InstancePage): ChunkNeeds {
    const match = this.needsMatch;
    writeNeeds(page, this.tiered, this.blendingLooks, match);
    const current = match.matches(record.needs);
    const earlier = current ? NO_EARLIER_NEEDS : record.earlierNeeds.matching(match);
    match.clear();
    if (current) return record.needs;
    const found = record.earlierNeeds.swap(earlier, record.needs);
    return found ?? pageNeeds(page, this.tiered, this.blendingLooks);
  }

  releaseRetiredRows(): void {
    if (!this.renderer) {
      this.retiredRows.disposeAll();
      return;
    }
    this.releaseRetiredRowsAfterFrame = true;
    this.changed = true;
  }

  private disposeRetiredRowsWhenHeadless(): void {
    if (!this.renderer) this.retiredRows.settle();
  }

  setVehicle(vehicle: number, model: ChunkInstances): void {
    this.changed = true;
    this.placeVehicleBody(vehicle, this.pageFor(model));
  }

  private placeVehicleBody(vehicle: number, page: InstancePage): void {
    this.changed = true;
    const replaced = this.vehicles.get(vehicle)?.body;
    const samePage = replaced?.page === page && replaced.tiered === this.tiered;
    this.removeVehicle(vehicle);
    const needs = samePage ? replaced.needs : pageNeeds(page, this.tiered, this.blendingLooks);
    const body = new ChunkRecord(null, page, needs, this.vehicleMerging);
    body.tiered = this.tiered;
    body.edgeSlot = vehicleEdgeSlot(vehicle);
    this.fillRecord(
      body,
      page,
      this.tiered ? this.levelCounts().far : undefined,
      this.vehicleMaterials,
      this.vehicleShellMaterials,
      null,
    );
    this.inheritHolds(body, replaced);
    if (!samePage) this.holdBothLevels(body);
    const group = new VehicleGroup();
    group.add(body.group);
    const record = new VehicleRecord(vehicle, group, body);
    this.vehicles.set(vehicle, record);
    this.vehicleHolders.add(group, vehicle);
    this.orderVehicle(record);
    this.placeVehicle(record);
  }

  private holdBothLevels(body: ChunkRecord): void {
    const held = body.heldNeeds;
    const detailed = body.needs.detailedAt(TIER_NEAR);
    const far = body.needs.farAt(TIER_MID);
    this.neededMeshListener?.hold(detailed, far);
    if (held) this.release(held, body.heldTier);
    body.heldNeeds = new ChunkNeeds([detailed], [far]);
    body.heldTier = TIER_NEAR;
  }

  private applyVehicleTiers(): void {
    for (const record of this.vehicles.values()) this.applyVehicleTier(record);
  }

  private applyVehicleTier(record: VehicleRecord): void {
    const { body } = record;
    this.measureVehicleStudPitch(record);
    const tier = Math.min(this.tierOf(body), TIER_MID);
    const studs = this.studsShownAt(body);
    const retiered = tier !== body.tier;
    if (!retiered && studs === body.studsShown) return;
    this.changed = true;
    if (retiered && body.needsRebuild) {
      this.rebuildVehicle(record.vehicle, body.page);
      return;
    }
    body.applyTier(tier, studs);
    if (!retiered) return;
    if (record.group.moves) this.movingShadowsStale = true;
    else this.restShadowsStale = true;
    this.mergeOnceRested(body);
    this.joinGlassOf(body);
    this.retryOutOfRoom(body.merging);
  }

  setVehiclePose(
    vehicle: number,
    x: number,
    y: number,
    z: number,
    yaw: number,
    pitch = 0,
    roll = 0,
  ): void {
    const record = this.vehicles.get(vehicle);
    if (!record) throw new Error(`vehicle ${vehicle} has no model`);
    if (
      record.x === x &&
      record.y === y &&
      record.z === z &&
      record.yaw === yaw &&
      record.pitch === pitch &&
      record.roll === roll
    ) {
      return;
    }
    this.changed = true;
    record.x = x;
    record.y = y;
    record.z = z;
    record.yaw = yaw;
    record.pitch = pitch;
    record.roll = roll;
    record.movedBeforeShadowDraw = this.shadowDraw;
    this.placeVehicle(record);
    this.showVehicleOnLevel(record);
  }

  private staleVehicleShadow({ group }: VehicleRecord): void {
    if (group.moves) this.movingShadowsStale = true;
    else this.staleShadows();
  }

  private placeVehicle(record: VehicleRecord): void {
    this.positionVehicle(record);
    this.staleVehicleShadow(record);
  }

  private positionVehicle(record: VehicleRecord): void {
    record.group.position.set(
      record.x - this.renderOriginX,
      record.y,
      record.z - this.renderOriginZ,
    );
    record.group.rotation.set(record.roll, -record.yaw, record.pitch, VEHICLE_EULER_ORDER);
    this.applyVehicleTier(record);
  }

  deleteVehicle(vehicle: number): void {
    this.changed = true;
    const body = this.vehicles.get(vehicle)?.body;
    if (body) this.releaseHolds(body);
    this.removeVehicle(vehicle);
  }

  private rebuildVehicle(vehicle: number, page: InstancePage): void {
    const before = this.vehicles.get(vehicle);
    this.placeVehicleBody(vehicle, page);
    const after = this.vehicles.get(vehicle);
    if (!before || !after) return;
    after.x = before.x;
    after.y = before.y;
    after.z = before.z;
    after.yaw = before.yaw;
    after.pitch = before.pitch;
    after.roll = before.roll;
    after.body.applyTier(before.body.tier, before.body.studsShown);
    this.placeVehicle(after);
    this.showVehicleOnLevel(after);
  }

  private removeVehicle(vehicle: number): void {
    const existing = this.vehicles.get(vehicle);
    if (!existing) return;
    this.vehicleHolders.remove(existing.group);
    this.splitRows(existing.body);
    existing.body.dispose();
    this.vehicles.delete(vehicle);
    this.staleVehicleShadow(existing);
  }

  deleteChunk(key: number): void {
    this.changed = true;
    const record = this.chunks.get(key);
    if (record) this.releaseHolds(record);
    this.removeChunk(key);
    this.disposeRetiredRowsWhenHeadless();
    this.plan.setPartPage(key, null);
  }

  setNeededMeshListener(listener: NeededMeshListener | null): void {
    this.neededMeshListener = listener;
    listener?.setWaiting?.(this.meshesWait());
  }

  private inheritHolds(record: ChunkRecord, replaced: ChunkRecord | undefined): void {
    if (!replaced) return;
    record.heldNeeds = replaced.heldNeeds;
    record.heldTier = replaced.heldTier;
  }

  private syncNeeds(record: ChunkRecord): void {
    const held = record.heldNeeds;
    if (record.storage && this.meshesWait()) {
      this.releaseHolds(record);
      return;
    }
    if (held === record.needs && record.heldTier === record.tier) return;
    this.neededMeshListener?.hold(
      record.needs.detailedAt(record.tier),
      record.needs.farAt(record.tier),
    );
    if (held) this.release(held, record.heldTier);
    record.heldNeeds = record.needs;
    record.heldTier = record.tier;
  }

  private releaseHolds(record: ChunkRecord): void {
    if (record.heldNeeds) this.release(record.heldNeeds, record.heldTier);
    record.heldNeeds = null;
    record.heldTier = TIER_UNSET;
  }

  private meshesWait(): boolean {
    return this.renderer !== undefined && this.camera === this.orthographic;
  }

  private resumeMeshes(): void {
    this.neededMeshListener?.setWaiting?.(false);
    for (let i = 0; i < this.chunkList.length; i++) {
      const record = this.chunkList[i];
      if (!record) continue;
      if (record.tier === TIER_UNSET) {
        this.placeChunk(record.key, record.page);
        continue;
      }
      this.syncNeeds(record);
      this.maskStandInsIfAny(record);
    }
    const ghost = this.ghostPage;
    if (ghost && this.ghostNeeds === null) {
      this.ghostNeeds = pageNeeds(ghost, false, this.blendingLooks);
      this.neededMeshListener?.hold(
        this.ghostNeeds.detailedAt(TIER_NEAR),
        this.ghostNeeds.farAt(TIER_NEAR),
      );
    }
  }

  private pauseMeshes(): void {
    this.neededMeshListener?.setWaiting?.(true);
    for (let i = 0; i < this.chunkList.length; i++) {
      const record = this.chunkList[i];
      if (record) this.releaseHolds(record);
    }
    if (this.ghostNeeds) {
      this.release(this.ghostNeeds, TIER_NEAR);
      this.ghostNeeds = null;
    }
  }

  private release(needs: ChunkNeeds, tier: number): void {
    this.neededMeshListener?.release(needs.detailedAt(tier), needs.farAt(tier));
  }

  private removeChunk(key: number): void {
    const existing = this.chunks.get(key);
    if (!existing) return;
    this.chunkHolders.remove(existing.group);
    this.splitRows(existing);
    existing.retireRows(this.retiredRows);
    existing.detachRows();
    this.chunks.delete(key);
    this.unindexOwners(existing);
    this.unindexStudOnlyOwners(existing);
    this.settleOwners();
    const at = this.chunkList.indexOf(existing);
    if (at >= 0) {
      this.chunkList.copyWithin(at, at + 1);
      this.chunkList.length--;
    }
    existing.group.visible = true;
    if (this.spareRecords.length < SPARE_CHUNK_RECORDS) this.spareRecords.push(existing);
    this.sceneBounds.invalidate();
    this.shadowFitStale = true;
    this.staleShadows();
  }

  setGhost(
    model: ChunkInstances | null,
    planSprite?: number | null,
    glyphs?: GhostGlyphs | null,
    sides?: GhostSideMarks | null,
  ): void {
    const replaced = model ? (glyphs?.replaced ?? null) : null;
    if (replaced !== this.shownReplaced) {
      this.shownReplaced = replaced;
      this.replacedOutlines.set(replaced);
      this.replacedOutlines.show(replaced !== null && !this.flatView);
      this.replacedOutlines.place(this.renderOriginX, this.renderOriginZ);
      this.changed = true;
    }
    if (model === this.ghostModel) {
      if (model && !glyphs && sides) this.markGhost(sides);
      return;
    }
    this.fitPose = null;
    this.ghostModel = model;
    this.liveChanged = true;
    this.holdStreets(model && !glyphs ? (sides?.streets ?? null) : null);
    this.showStageExtent();
    if (model && glyphs) this.plan.holdGlyphs(model, glyphs);
    else if (model) this.plan.hold(planSprite ?? null, sides ?? null);
    else this.plan.hold(null);
    this.showGhost(
      model ? this.ghostPageOf(model, glyphs ?? null, this.ghostMarksFor(model)) : null,
    );
  }

  private markGhost(sides: GhostSideMarks): void {
    const holder = this.ghostHolder;
    this.holdStreets(sides.streets ?? null);
    const streets = this.ghostStreets;
    if (streets && this.ghost === holder) {
      streets.visible = this.ghostBodyShown;
      holder.add(streets);
      this.orderGhostChildren(holder);
      streets.updateMatrixWorld(true);
    }
    this.plan.markHeld(sides);
    this.liveChanged = true;
  }

  private ghostMarksFor(model: ChunkInstances): Uint8Array {
    const needed = model.count + model.studs.count;
    if (this.ghostMarks.length < needed) {
      this.ghostMarks = new Uint8Array(grownCapacity(this.ghostMarks.length, needed));
    }
    return this.ghostMarks;
  }

  private dropFitInstances(): void {
    const parts = this.ghostPartRows;
    for (let r = 0; r < parts.length; r++) {
      const row = parts[r];
      if (!row || !row.fitBound) continue;
      row.fitBound = false;
      row.mesh.instanceMatrix = row.matrices;
      if (row.colors) row.mesh.instanceColor = row.colors;
      (row.mesh as ColorIndexedMesh).recolor(row.colorIndices);
      showPieceStageAmber(row.mesh, row.amber);
      row.mesh.count = row.filled;
      fitInstancedSphere(row.mesh);
      row.fitMatrices?.dispose();
      row.fitColors?.dispose();
      row.fitColorIndices?.dispose();
      row.fitAmber?.dispose();
      row.fitMatrices = null;
      row.fitColors = null;
      row.fitColorIndices = null;
      row.fitAmber = null;
    }
    const studs = this.ghostStudRows;
    for (let r = 0; r < studs.length; r++) {
      const row = studs[r];
      if (!row || !row.fitBound) continue;
      row.fitBound = false;
      row.mesh.bind(row.translations, row.basisAndColorIndex);
      showPieceStageAmber(row.mesh, row.amber);
      row.mesh.setInstanceCount(row.filled);
      row.mesh.computeBoundingSphere();
      row.fitTranslations?.dispose();
      row.fitBasisAndColorIndex?.dispose();
      row.fitAmber?.dispose();
      row.fitTranslations = null;
      row.fitBasisAndColorIndex = null;
      row.fitAmber = null;
    }
  }

  private holdStreets(streets: ReadonlyArray<GhostStreetSide> | null): void {
    const shown = this.ghostStreets;
    if (shown) {
      shown.removeFromParent();
      shown.geometry.dispose();
    }
    this.ghostStreets = streets ? streetArrowMesh(streets, this.ghostStreetMaterial) : null;
  }

  private showGhost(page: InstancePage | null): void {
    this.liveChanged = true;
    const held = this.ghostNeeds;
    const holder = this.ghostHolder;
    this.ghostPosed = false;
    this.ghostPage = page;
    this.ghostNeeds = null;
    this.showGhostHit();
    holder.visible = false;
    if (!page) {
      this.plan.placeFitHeld(null, this.ghostBox);
      this.ghost = undefined;
      this.retireGhostRows();
      holder.removeFromParent();
      if (held) this.release(held, TIER_NEAR);
      return;
    }
    if (holder.parent !== this.ghostGroup) this.ghostGroup.add(holder);
    this.fillGhostRows(holder, page);
    this.ghostBodyShown = true;
    this.outlineGhost(holder, page);
    if (this.ghostStreets) holder.add(this.ghostStreets);
    this.orderGhostChildren(holder);
    this.ghost = holder;
    this.applyFitInstances();
    if (this.meshesWait()) {
      if (held) this.release(held, TIER_NEAR);
      return;
    }
    if (held && needsSameNearParts(held, page, this.ghostPartSeen)) {
      this.ghostNeeds = held;
      return;
    }
    const needs = pageNeeds(page, false, this.blendingLooks);
    this.neededMeshListener?.hold(needs.detailedAt(TIER_NEAR), needs.farAt(TIER_NEAR));
    if (held) this.release(held, TIER_NEAR);
    this.ghostNeeds = needs;
  }

  private ghostWaits({ partRuns }: InstancePage): boolean {
    for (let run = 0; run < partRuns.shape.length; run++) {
      if (this.detailedPending.has(partRuns.shape[run] ?? 0)) return true;
    }
    return false;
  }

  private fillGhostRows(holder: Group, page: InstancePage): void {
    this.dropFitInstances();
    const rows = this.ghostMeshRows;
    rows.fill(page, this.levelCounts().detailed, undefined, this.blendingLooks);
    this.retireGhostRows();
    const meshes = rows.meshes;
    this.ghostStudsWait = this.ghostWaits(page);
    const ordinals = partOrdinals.restart();
    for (let row = 0; row < rows.rows; row++) {
      const start = meshes.start[row] ?? 0;
      const count = meshes.nearCount[row] ?? 0;
      const studs = meshes.kind[row] === MESH_KIND_STUD;
      const mesh = studs
        ? this.fillGhostStudRow(holder, page, meshes, row, start, count)
        : this.fillGhostPartRow(holder, page, meshes, row, start, count);
      if (studs && this.ghostStudsWait) mesh.visible = false;
      this.ghostRowOrder[row] = mesh;
      if (count > 0) writeEdgeId(mesh, ordinals.of(meshes, row, mesh), GHOST_EDGE_SLOT);
    }
    const order = this.ghostRowOrder;
    for (let row = rows.rows; row < order.length; row++) order[row] = undefined;
  }

  private orderGhostChildren(holder: Group): void {
    const children = holder.children;
    let at = 0;
    for (let row = 0; row < this.ghostMeshRows.rows; row++) {
      const mesh = this.ghostRowOrder[row];
      if (mesh) children[at++] = mesh;
    }
    for (let i = 0; i < this.ghostPartRows.length; i++) {
      const row = this.ghostPartRows[i];
      if (row && !row.active) children[at++] = row.mesh;
    }
    for (let i = 0; i < this.ghostStudRows.length; i++) {
      const row = this.ghostStudRows[i];
      if (row && !row.active) children[at++] = row.mesh;
    }
    if (this.ghostOutline.parent === holder) children[at++] = this.ghostOutline;
    if (this.ghostFootprint.parent === holder) children[at++] = this.ghostFootprint;
    if (this.ghostStreets?.parent === holder) children[at++] = this.ghostStreets;
    if (at !== children.length) {
      throw new Error(`the ghost holds ${children.length} children but ordered ${at}`);
    }
  }

  private retireGhostRows(): void {
    for (let i = 0; i < this.ghostPartRows.length; i++) {
      const row = this.ghostPartRows[i];
      if (!row) continue;
      row.active = false;
      row.mesh.visible = false;
    }
    for (let i = 0; i < this.ghostStudRows.length; i++) {
      const row = this.ghostStudRows[i];
      if (!row) continue;
      row.active = false;
      row.mesh.visible = false;
    }
  }

  private disposeGhostRows(): void {
    const holder = this.ghostHolder;
    for (const row of this.ghostPartRows) {
      holder.remove(row.mesh);
      row.mesh.dispose();
      row.amber.dispose();
    }
    for (const row of this.ghostStudRows) {
      holder.remove(row.mesh);
      row.mesh.dispose();
      row.amber.dispose();
    }
    this.ghostPartRows.length = 0;
    this.ghostStudRows.length = 0;
    this.ghostRowOrder.length = 0;
  }

  private fillGhostPartRow(
    holder: Group,
    page: InstancePage,
    meshes: MeshPage,
    row: number,
    start: number,
    count: number,
  ): InstancedMesh {
    const pool = this.ghostPartRows;
    let found: GhostPartRow | undefined;
    let outgrown = -1;
    for (let i = 0; i < pool.length; i++) {
      const candidate = pool[i];
      if (!candidate || candidate.active || !candidate.matches(meshes, row)) continue;
      if (candidate.capacity >= count) {
        found = candidate;
        break;
      }
      outgrown = i;
    }
    found ??= this.ghostPartRow(holder, meshes, row, count, outgrown);
    const mesh = found.mesh;
    const material = this.ghostPartMaterial(found, meshes, row);
    mesh.geometry = this.partGeometry(this.detailedLevel, meshes, row);
    mesh.material = material;
    shadeBy(mesh, material);
    copyRange(page.matrices, start * MATRIX4_FLOATS, count * MATRIX4_FLOATS, found.matrices);
    if (found.colors) {
      copyRange(page.linearColors, start * COLOR_CHANNELS, count * COLOR_CHANNELS, found.colors);
    }
    copyRange(page.colorIndex, start, count, found.colorIndices);
    writePieceStageAmber(mesh, found.amber, this.ghostMarks, start, count);
    mesh.count = count;
    found.filled = count;
    fitInstancedSphere(mesh);
    mesh.visible = true;
    found.active = true;
    return mesh;
  }

  private ghostPartMaterial(
    row: GhostPartRow,
    meshes: MeshPage,
    meshRow: number,
  ): MeshStandardNodeMaterial {
    const materials = this.ghostMaterials;
    if (meshes.kind[meshRow] === MESH_KIND_BODY) {
      const look = this.slotLookOf(meshes.lookSlot[meshRow] ?? 0);
      if (row.material === null || row.materials !== materials || row.look !== look) {
        row.material = materials.instanceColored(look);
        row.materials = materials;
        row.look = look;
      }
      return row.material;
    }
    const part = this.detailedLevel.parts[meshes.shape[meshRow] ?? 0];
    const alpha = part?.fixed[meshes.geometryIndex[meshRow] ?? 0]?.alpha ?? OPAQUE_ALPHA;
    if (row.material === null || row.materials !== materials || row.alpha !== alpha) {
      row.material = materials.vertexColored(alpha);
      row.materials = materials;
      row.alpha = alpha;
    }
    return row.material;
  }

  private ghostStudMaterial(
    row: GhostStudRow,
    meshes: MeshPage,
    meshRow: number,
  ): MeshStandardNodeMaterial {
    const materials = this.ghostMaterials;
    const look = this.slotLookOf(meshes.lookSlot[meshRow] ?? 0);
    if (row.material === null || row.materials !== materials || row.look !== look) {
      row.material = materials.basisInstanced(look);
      row.materials = materials;
      row.look = look;
    }
    return row.material;
  }

  private ghostPartRow(
    holder: Group,
    meshes: MeshPage,
    row: number,
    count: number,
    outgrown: number,
  ): GhostPartRow {
    const pool = this.ghostPartRows;
    const old = outgrown >= 0 ? pool[outgrown] : undefined;
    const capacity = old ? grownCapacity(old.capacity, count) : count;
    const kind = meshes.kind[row] ?? 0;
    const matrices = new InstancedBufferAttribute(
      new Float32Array(capacity * MATRIX4_FLOATS),
      MATRIX4_FLOATS,
    );
    const colors =
      kind === MESH_KIND_BODY
        ? new InstancedBufferAttribute(new Float32Array(capacity * COLOR_CHANNELS), COLOR_CHANNELS)
        : undefined;
    const colorIndices = new InstancedBufferAttribute(new Uint32Array(capacity), 1);
    const mesh = this.instancedMesh(
      this.partGeometry(this.detailedLevel, meshes, row),
      this.partMaterial(this.detailedLevel, meshes, row, this.ghostMaterials),
      capacity,
      matrices,
      colors,
      colorIndices,
    );
    shareIdentityOnParent(mesh, holder);
    holder.add(mesh);
    const made = new GhostPartRow(
      kind,
      meshes.shape[row] ?? 0,
      meshes.geometryIndex[row] ?? 0,
      meshes.lookSlot[row] ?? 0,
      meshes.mirrored[row] ?? 0,
      mesh,
      matrices,
      colors,
      colorIndices,
      new InstancedBufferAttribute(new Float32Array(capacity), 1),
      capacity,
    );
    if (old) {
      holder.remove(old.mesh);
      old.mesh.dispose();
      old.amber.dispose();
      pool[outgrown] = made;
    } else {
      pool.push(made);
    }
    return made;
  }

  private fillGhostStudRow(
    holder: Group,
    page: InstancePage,
    meshes: MeshPage,
    row: number,
    start: number,
    count: number,
  ): StudMesh {
    const source = this.ghostStudSource(meshes, row);
    const pool = this.ghostStudRows;
    let found: GhostStudRow | undefined;
    let outgrown = -1;
    for (let i = 0; i < pool.length; i++) {
      const candidate = pool[i];
      if (!candidate || candidate.active || !candidate.matches(meshes, row)) continue;
      if (candidate.capacity >= count && candidate.source === source) {
        found = candidate;
        break;
      }
      outgrown = i;
    }
    found ??= this.ghostStudRow(holder, meshes, row, source, count, outgrown);
    const mesh = found.mesh;
    const material = this.ghostStudMaterial(found, meshes, row);
    mesh.material = material;
    shadeBy(mesh, material);
    const studStart = start - page.partCount;
    copyRange(
      page.studTranslations,
      studStart * TRANSLATION_FLOATS,
      count * TRANSLATION_FLOATS,
      found.translations,
    );
    copyRange(page.studBasisAndColorIndex, studStart, count, found.basisAndColorIndex);
    writePieceStageAmber(mesh, found.amber, this.ghostMarks, start, count);
    mesh.setInstanceCount(count);
    found.filled = count;
    mesh.computeBoundingSphere();
    mesh.visible = true;
    found.active = true;
    return mesh;
  }

  private ghostStudSource(meshes: MeshPage, row: number): BufferGeometry {
    const primitive = this.detailedLevel.studs[meshes.shape[row] ?? 0];
    if (!primitive) throw new Error(`mesh row ${row} names a stud primitive that is missing`);
    return this.handed(primitive, meshes, row);
  }

  private ghostStudRow(
    holder: Group,
    meshes: MeshPage,
    row: number,
    source: BufferGeometry,
    count: number,
    outgrown: number,
  ): GhostStudRow {
    const pool = this.ghostStudRows;
    const old = outgrown >= 0 ? pool[outgrown] : undefined;
    const capacity = old ? grownCapacity(old.capacity, count) : count;
    const translations = new InstancedBufferAttribute(
      new Float32Array(capacity * TRANSLATION_FLOATS),
      TRANSLATION_FLOATS,
    );
    const basisAndColorIndex = new InstancedBufferAttribute(new Uint32Array(capacity), 1);
    const material = this.ghostMaterials.basisInstanced(this.slotLookOf(meshes.lookSlot[row] ?? 0));
    const mesh = new StudMesh(
      studGeometry(source, translations, basisAndColorIndex),
      material,
      translations,
      basisAndColorIndex,
      this.studBases,
    );
    mesh.matrixAutoUpdate = false;
    shareIdentityOnParent(mesh, holder);
    holder.add(mesh);
    const made = new GhostStudRow(
      meshes.shape[row] ?? 0,
      meshes.lookSlot[row] ?? 0,
      meshes.mirrored[row] ?? 0,
      mesh,
      translations,
      basisAndColorIndex,
      source,
      new InstancedBufferAttribute(new Float32Array(capacity), 1),
      capacity,
    );
    if (old) {
      holder.remove(old.mesh);
      old.mesh.dispose();
      old.amber.dispose();
      pool[outgrown] = made;
    } else {
      pool.push(made);
    }
    return made;
  }

  private rebuildGhost(page: InstancePage): void {
    const posed = this.ghostPosed;
    this.showGhost(page);
    const pose = this.ghostPose;
    if (posed) this.placeGhost(pose[0] ?? 0, pose[1] ?? 0, pose[2] ?? 0, pose[3] ?? 0);
  }

  placeGhost(x: number, yLdu: number, z: number, rot: number): void {
    const ghost = this.ghost;
    const pose = this.ghostPose;
    if (ghost) this.plan.placeHeld(x, yLdu, z, rot);
    if (
      ghost &&
      ghost.visible &&
      this.ghostPosed &&
      pose[0] === x &&
      pose[1] === yLdu &&
      pose[2] === z &&
      pose[3] === rot
    ) {
      return;
    }
    this.liveChanged = true;
    if (!ghost) return;
    pose[0] = x;
    pose[1] = yLdu;
    pose[2] = z;
    pose[3] = rot;
    this.ghostPosed = true;
    this.ghostX = x;
    this.ghostZ = z;
    ghost.position.set(x - this.renderOriginX, yLdu, z - this.renderOriginZ);
    setQuarterTurns(ghost, rot);
    ghost.updateMatrix();
    ghost.updateMatrixWorld(true);
    ghost.visible = true;
    this.showGhostHit();
    if (this.fitPose) this.applyFitInstances();
  }

  placeFitGhost(fit: FitGhostPose | null): void {
    const ghost = this.ghost;
    this.fitPose = fit;
    if (!ghost) {
      this.plan.placeFitHeld(null, this.ghostBox);
      return;
    }
    this.applyFitInstances();
    this.plan.placeFitHeld(fit, this.ghostBox);
    this.changed = true;
  }

  private bindFitParts(row: GhostPartRow): void {
    const n = row.filled;
    const matrices = fitCopy(row.matrices, n);
    const colors = row.colors ? fitCopy(row.colors, n) : null;
    const colorIndices = fitCopy(row.colorIndices, n);
    const amber = fitCopy(row.amber, n);
    row.fitMatrices = matrices;
    row.fitColors = colors;
    row.fitColorIndices = colorIndices;
    row.fitAmber = amber;
    row.fitBound = true;
    row.mesh.instanceMatrix = matrices;
    if (colors) row.mesh.instanceColor = colors;
    (row.mesh as ColorIndexedMesh).recolor(colorIndices);
    showPieceStageAmber(row.mesh, amber);
    row.mesh.count = 2 * n;
  }

  private bindFitStuds(row: GhostStudRow): void {
    const n = row.filled;
    const translations = fitCopy(row.translations, n);
    const basisAndColorIndex = fitCopy(row.basisAndColorIndex, n);
    const amber = fitCopy(row.amber, n);
    row.fitTranslations = translations;
    row.fitBasisAndColorIndex = basisAndColorIndex;
    row.fitAmber = amber;
    row.fitBound = true;
    row.mesh.bind(translations, basisAndColorIndex);
    showPieceStageAmber(row.mesh, amber);
    row.mesh.setInstanceCount(2 * n);
  }

  private applyFitInstances(): void {
    const ghost = this.ghost;
    const fit = this.fitPose;
    const shown = ghost !== undefined && ghost.visible && this.ghostPosed && fit !== null;
    if (!shown) {
      this.dropFitInstances();
      return;
    }
    if (ghost && fit) {
      const e = this.fitRelative;
      relativeFit(e, ghost.matrix.elements, fit, this.renderOriginX, this.renderOriginZ);
      const m00 = e[0] ?? 1;
      const m20 = e[2] ?? 0;
      const m02 = e[8] ?? 0;
      const m22 = e[10] ?? 1;
      const m03 = e[12] ?? 0;
      const m13 = e[13] ?? 0;
      const m23 = e[14] ?? 0;
      const parts = this.ghostPartRows;
      for (let r = 0; r < parts.length; r++) {
        const row = parts[r];
        if (!row || !row.active) continue;
        if (!row.fitBound) this.bindFitParts(row);
        const n = row.filled;
        const matrices = row.fitMatrices;
        if (!matrices) continue;
        const from = row.matrices.array;
        const to = matrices.array;
        const span = n * MATRIX4_FLOATS;
        for (let o = 0; o < span; o += MATRIX4_FLOATS) {
          const t = span + o;
          for (let col = 0; col < MATRIX4_FLOATS; col += 4) {
            const c0 = from[o + col] ?? 0;
            const c1 = from[o + col + 1] ?? 0;
            const c2 = from[o + col + 2] ?? 0;
            const c3 = from[o + col + 3] ?? 0;
            to[o + col] = c0;
            to[o + col + 1] = c1;
            to[o + col + 2] = c2;
            to[o + col + 3] = c3;
            to[t + col] = m00 * c0 + m02 * c2 + m03 * c3;
            to[t + col + 1] = c1 + m13 * c3;
            to[t + col + 2] = m20 * c0 + m22 * c2 + m23 * c3;
            to[t + col + 3] = c3;
          }
        }
        matrices.needsUpdate = true;
        if (row.colors && row.fitColors) copyFitTwice(row.colors, row.fitColors, n);
        if (row.fitColorIndices) copyFitTwice(row.colorIndices, row.fitColorIndices, n);
        if (row.fitAmber) copyFitTwice(row.amber, row.fitAmber, n);
        fitInstancedSphere(row.mesh);
      }
      const studs = this.ghostStudRows;
      for (let r = 0; r < studs.length; r++) {
        const row = studs[r];
        if (!row || !row.active) continue;
        if (!row.fitBound) this.bindFitStuds(row);
        const n = row.filled;
        const translations = row.fitTranslations;
        if (!translations) continue;
        const from = row.translations.array;
        const to = translations.array;
        const span = n * TRANSLATION_FLOATS;
        for (let o = 0; o < span; o += TRANSLATION_FLOATS) {
          const x = from[o] ?? 0;
          const y = from[o + 1] ?? 0;
          const z = from[o + 2] ?? 0;
          to[o] = x;
          to[o + 1] = y;
          to[o + 2] = z;
          to[span + o] = m00 * x + m02 * z + m03;
          to[span + o + 1] = y + m13;
          to[span + o + 2] = m20 * x + m22 * z + m23;
        }
        translations.needsUpdate = true;
        if (row.fitBasisAndColorIndex)
          copyFitTwice(row.basisAndColorIndex, row.fitBasisAndColorIndex, n);
        if (row.fitAmber) copyFitTwice(row.amber, row.fitAmber, n);
        row.mesh.computeBoundingSphere();
      }
    }
  }

  setGhostVerdict(verdict: GhostVerdict | null): void {
    this.liveChanged = true;
    const tone = verdict?.tone ?? null;
    const tint = tone ? CONTRAST_GHOST_TINTS[this.contrast][tone] : UNTINTED;
    const precise = verdict?.precise ?? false;
    const blockers = verdict?.blockers ?? NO_BLOCKER_BOXES;
    const hit = verdict?.hit ?? null;
    const sameHit =
      hit === null
        ? !this.ghostHitShown
        : this.ghostHitShown &&
          this.ghostHit.scale.x === hit.maxX - hit.minX &&
          this.ghostHit.scale.y === hit.maxY - hit.minY &&
          this.ghostHit.scale.z === hit.maxZ - hit.minZ &&
          this.ghostHitAnchor.x === (hit.minX + hit.maxX) / 2 &&
          this.ghostHitAnchor.z === (hit.minZ + hit.maxZ) / 2 &&
          this.ghostHit.position.y === (hit.minY + hit.maxY) / 2;
    if (
      tone === this.ghostTone &&
      precise === this.ghostPrecise &&
      sameHit &&
      sameWorldBoxes(blockers, this.shownBlockers)
    ) {
      return;
    }
    if (tint !== this.ghostMaterials.tint) this.ghostMaterials.tint = tint;
    this.ghostHatch.value = tone === "refused" ? HATCHED : SOLID;
    this.ghostTone = tone;
    if (tone) this.ghostStrokes.setCoreColor(CONTRAST_GHOST_INKS[this.contrast][tone]);
    this.showGhostFootprint();
    const stageAmber = tone === "refused" ? STAGE_AMBER_HIDDEN : STAGE_AMBER_SHOWN;
    if (this.ghostStageAmber.value !== stageAmber) this.ghostStageAmber.value = stageAmber;
    this.plan.setHeldTone(tone);
    this.ghostPrecise = precise;
    this.ghostOutline.visible = this.ghostPrecise;
    const box = verdict?.hit ?? null;
    this.ghostHitShown = box !== null;
    if (box) {
      const { scale } = this.ghostHit;
      scale.x = box.maxX - box.minX;
      scale.y = box.maxY - box.minY;
      scale.z = box.maxZ - box.minZ;
      this.ghostHit.position.y = (box.minY + box.maxY) / 2;
      this.ghostHitAnchor.x = (box.minX + box.maxX) / 2;
      this.ghostHitAnchor.z = (box.minZ + box.maxZ) / 2;
      this.positionAnchored(this.ghostHitAnchor);
    }
    this.showGhostHit();
    if (sameWorldBoxes(blockers, this.shownBlockers)) return;
    this.shownBlockers = blockers;
    this.blockerObjects = this.fitBoxes(
      this.blockerGroup,
      this.blockerObjects,
      blockers,
      this.blockerStroke,
    );
    this.planBlockers.set(blockers);
  }

  private outlineGhost(ghost: Group, page: InstancePage): void {
    const box = pageBox(page, this.partBounds, this.ghostBox);
    const x0 = box[0] ?? 0;
    const y0 = box[1] ?? 0;
    const z0 = box[2] ?? 0;
    const x1 = box[3] ?? 0;
    const y1 = box[4] ?? 0;
    const z1 = box[5] ?? 0;
    const outline = this.ghostOutline;
    outline.matrixAutoUpdate = false;
    outline.renderOrder = GHOST_OUTLINE_RENDER_ORDER;
    outline.visible = this.ghostPrecise;
    outline.scale.x = x1 - x0;
    outline.scale.y = y1 - y0;
    outline.scale.z = z1 - z0;
    outline.position.x = (x0 + x1) / 2;
    outline.position.y = (y0 + y1) / 2;
    outline.position.z = (z0 + z1) / 2;
    outline.updateMatrix();
    if (outline.parent !== ghost) ghost.add(outline);
    const footprint = this.ghostFootprint;
    footprint.scale.x = x1 - x0;
    footprint.scale.z = z1 - z0;
    footprint.position.x = (x0 + x1) / 2;
    footprint.position.y = y0 + GHOST_FOOTPRINT_LIFT_LDU;
    footprint.position.z = (z0 + z1) / 2;
    footprint.updateMatrix();
    if (footprint.parent !== ghost) ghost.add(footprint);
    this.showGhostFootprint();
  }

  private showGhostFootprint(): void {
    this.ghostFootprint.visible = this.ghostTone !== null && this.ghostBodyShown;
  }

  private showGhostHit(): void {
    this.ghostHit.visible = this.ghostHitShown && this.ghostPosed;
  }

  private showGhostBody(shown: boolean): void {
    const ghost = this.ghost;
    if (!ghost || shown === this.ghostBodyShown) return;
    this.ghostBodyShown = shown;
    for (let i = 0; i < this.ghostPartRows.length; i++) {
      const row = this.ghostPartRows[i];
      if (row) row.mesh.visible = shown && row.active;
    }
    for (let i = 0; i < this.ghostStudRows.length; i++) {
      const row = this.ghostStudRows[i];
      if (row) row.mesh.visible = shown && row.active && !this.ghostStudsWait;
    }
    if (this.ghostStreets) this.ghostStreets.visible = shown;
    this.showGhostFootprint();
  }

  setSelectionBoxes(boxes: ReadonlyArray<WorldBox>): void {
    this.liveChanged = true;
    const outlined =
      boxes.length > OUTLINED_EACH_UP_TO ? [enclose(boxes, this.selectionBounds)] : boxes;
    this.selectionObjects = this.fitBoxes(
      this.selectionGroup,
      this.selectionObjects,
      outlined,
      () => this.selectionStrokes.box(),
    );
    this.planSelection.set(boxes);
  }

  setHoverBoxes(boxes: ReadonlyArray<WorldBox>): void {
    this.liveChanged = true;
    this.hoverObjects = this.fitBoxes(this.hoverGroup, this.hoverObjects, boxes, () =>
      this.hoverStrokes.box(),
    );
  }

  setMarkers(markers: ReadonlyArray<EdgeMarker>): void {
    if (markers === this.markers) return;
    this.changed = true;
    this.markers = markers;
    this.edgeMarkers.set(markers, this.renderOriginX, this.renderOriginZ);
    this.plan.setMarkers(markers);
  }

  setTrackEnds(
    markers: ReadonlyArray<TrackEndMarker>,
    joins: ReadonlyArray<TrackJoinMarker> = NO_TRACK_JOINS,
  ): void {
    if (joins !== this.trackJoins) {
      this.liveChanged = true;
      this.trackJoins = joins;
      this.plan.setTrackJoins(joins);
    }
    if (markers === this.trackEnds) return;
    this.liveChanged = true;
    this.trackEnds = markers;
    this.showTrackEnds();
  }

  private showTrackEnds(): void {
    const band = this.plan.levelBand();
    const shown = band.active
      ? this.trackEnds.filter((marker) => band.holds(marker.yLdu))
      : this.trackEnds;
    this.trackEndArrows.set(shown, this.renderOriginX, this.renderOriginZ);
    this.liveChanged = true;
  }

  private positionTrackEnds(): void {
    this.trackEndArrows.place(this.renderOriginX, this.renderOriginZ);
  }

  private measureTrackEndScale(marker: TrackEndMarker, out: Float64Array): void {
    const view = this.view;
    const dx = marker.xLdu - (view[VIEW_EYE_X] ?? 0);
    const dy = marker.yLdu - (view[VIEW_EYE_Y] ?? 0);
    const dz = marker.zLdu - (view[VIEW_EYE_Z] ?? 0);
    const lduPerPx =
      this.camera === this.orthographic
        ? (2 * (view[VIEW_PLAN_HALF_HEIGHT] ?? 0)) / this.viewHeightPx
        : (2 * HALF_FOV_TANGENT * Math.sqrt(dx * dx + dy * dy + dz * dz)) / this.viewHeightPx;
    out[0] = Math.max(1, (TRACK_END_LEAST_ARROW_PX * lduPerPx) / TRACK_END_ARROW_LENGTH_LDU);
  }

  setGround(ground: GroundSettings | null): void {
    this.changed = true;
    this.groundSettings = ground;
    this.configureGround();
    this.scene.backgroundNode = ground ? this.ground.backdrop : null;
    this.aimGround();
  }

  private configureGround(): void {
    const settings = this.groundSettings;
    this.ground.configure(
      settings && !this.overlaysShown ? { ...settings, grid: false } : settings,
    );
  }

  setOverlaysShown(shown: boolean): void {
    if (shown === this.overlaysShown) return;
    this.showOverlays(shown);
  }

  private showOverlays(shown: boolean): void {
    this.changed = true;
    this.overlaysShown = shown;
    this.overlayRoot.visible = shown;
    for (const [key, preview] of this.chunks) {
      if (!isCrossingRampPreviewChunk(key)) continue;
      preview.group.visible = shown;
      this.plan.setPartPage(key, shown ? preview.page : null);
      this.staleShadows();
    }
    this.plan.showOverlays(shown);
    this.configureGround();
    this.showStageExtent();
  }

  private showStageExtent(): void {
    if (this.ground.showExtent(this.overlaysShown && this.ghostModel !== null)) this.changed = true;
  }

  capturePicture(scale: number): CapturedPicture {
    const renderer = this.renderer;
    if (!renderer) throw new Error("ThreeSceneBackend.capturePicture called before init");
    this.throwIfFailed();
    if (this.restShadowsStale && !this.shadowsDrawnFromHere()) this.staleShadows();
    const shown = this.overlaysShown;
    const ratio = renderer.getPixelRatio();
    const pictureRatio = Math.max(ratio, Math.min(ratio * scale, largestPixelRatio(renderer)));
    try {
      this.showOverlays(false);
      if (pictureRatio !== ratio) this.setBufferRatio(renderer, pictureRatio);
      this.draw(renderer);
      const source = renderer.domElement;
      const canvas = new OffscreenCanvas(source.width, source.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("this browser has no 2D canvas to copy the picture onto");
      context.drawImage(source, 0, 0);
      return { canvas, pixelsPerCssPx: pictureRatio };
    } finally {
      if (pictureRatio !== ratio) this.setBufferRatio(renderer, ratio);
      this.showOverlays(shown);
      this.draw(renderer);
    }
  }

  private setBufferRatio(renderer: WebGPURenderer, ratio: number): void {
    renderer.setPixelRatio(ratio);
    const { width, height } = renderer.domElement;
    this.pipeline?.resize(width, height, height / (2 * HALF_FOV_TANGENT));
  }

  private aimGround(): void {
    const ground = this.ground;
    ground.anchor(this.renderOriginX, this.renderOriginZ);
    const view = this.view;
    const aim = ground.aim;
    const atX = view[VIEW_AT_X] ?? 0;
    const atY = view[VIEW_AT_Y] ?? 0;
    const atZ = view[VIEW_AT_Z] ?? 0;
    aim[GROUND_CENTRE_X] = atX - this.renderOriginX;
    aim[GROUND_CENTRE_Z] = atZ - this.renderOriginZ;
    if (this.camera === this.orthographic) {
      const halfHeight = view[VIEW_PLAN_HALF_HEIGHT] ?? 0;
      aim[GROUND_HALF_WIDTH] = halfHeight * this.aspect;
      aim[GROUND_HALF_HEIGHT] = halfHeight;
      ground.followOrthographic();
      return;
    }
    const eyeOffsetX = (view[VIEW_EYE_X] ?? 0) - atX;
    const eyeOffsetY = (view[VIEW_EYE_Y] ?? 0) - atY;
    const eyeOffsetZ = (view[VIEW_EYE_Z] ?? 0) - atZ;
    aim[GROUND_EYE_DISTANCE] = Math.sqrt(
      eyeOffsetX * eyeOffsetX + eyeOffsetY * eyeOffsetY + eyeOffsetZ * eyeOffsetZ,
    );
    ground.followPerspective();
  }

  setPlanOverlays(overlays: ReadonlyArray<PlanOverlay>): void {
    this.changed = true;
    this.planOverlayGroup.clear();
    for (const anchored of this.planObjects) disposeTree(anchored.object);
    this.reachBands = [];
    const tables = overlays.flatMap((overlay) => overlay.tables);
    this.planObjects = overlays.map((overlay) => this.planGroup(overlay, tables));
    this.ground.showRoom(overlays.some((overlay) => overlay.active && overlay.floors.length > 0));
    for (const anchored of this.planObjects) {
      this.positionAnchored(anchored);
      this.planOverlayGroup.add(anchored.object);
    }
    this.ground.carryPlanTables(overlays.some((overlay) => overlay.tables.length > 0));
  }

  private planTableMaterial(srgb: number): MeshBasicNodeMaterial {
    const material = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
    material.colorNode = this.ground.planTableTop(srgb);
    return material;
  }

  private planTables(
    group: Group,
    overlay: PlanOverlay,
    tables: ReadonlyArray<WorldBox>,
    x: number,
    z: number,
  ): void {
    if (overlay.tables.length === 0) return;
    const bodies = new PlanQuads();
    const shadows = new PlanQuads();
    const rims = new PlanQuads();
    const tops = new Map<number, PlanQuads>();
    const backdrop = { depthTest: false, depthWrite: false };
    for (const table of overlay.tables) {
      const srgb = table.srgb ?? TABLE_COLOR;
      const top = tops.get(srgb) ?? new PlanQuads();
      tops.set(srgb, top);
      top.flat(table.minX - x, table.minZ - z, table.maxX - x, table.maxZ - z, table.maxY, null);
      planTableBodyAndRim(bodies, rims, table, openTableEdges(table, tables), x, z, srgb);
      for (const rect of planTableShadowRects(table, tables))
        shadows.flat(rect.x0 - x, rect.z0 - z, rect.x1 - x, rect.z1 - z, table.maxY, null);
    }
    group.add(
      bodies.mesh(
        new MeshBasicNodeMaterial({ vertexColors: true, side: DoubleSide }),
        PLAN_TABLE_BODY_RENDER_ORDER,
      ),
    );
    if (!shadows.empty) {
      const shadowMaterial = new MeshBasicNodeMaterial({ depthTest: true, depthWrite: false });
      shadowMaterial.colorNode = this.ground.planTableShadow();
      group.add(shadows.mesh(shadowMaterial, PLAN_TABLE_BODY_RENDER_ORDER));
    }
    for (const [srgb, top] of tops)
      group.add(top.mesh(this.planTableMaterial(srgb), PLAN_TABLE_TOP_RENDER_ORDER));
    group.add(
      rims.mesh(
        new MeshBasicNodeMaterial({ ...backdrop, vertexColors: true }),
        PLAN_TABLE_RIM_RENDER_ORDER,
      ),
      planTableEdges(overlay, tables, x, z),
    );
  }

  private planGroup(overlay: PlanOverlay, tables: ReadonlyArray<WorldBox>): Anchored {
    const { room } = overlay;
    const x = room.minX;
    const z = room.minZ;
    const group = new Group();
    group.matrixAutoUpdate = false;
    const floorMaterial = new MeshStandardNodeMaterial({
      roughness: 1,
      depthTest: false,
      depthWrite: false,
    });
    floorMaterial.colorNode = this.ground.underlaidTop(
      overlay.active ? FLOOR_COLOR : INACTIVE_FLOOR_COLOR,
    );
    for (const floor of overlay.floors) {
      const slab = boxMesh(
        { ...floor, minY: floor.minY - FLOOR_THICKNESS_LDU },
        x,
        z,
        floorMaterial,
      );
      slab.renderOrder = ROOM_FLOOR_RENDER_ORDER;
      group.add(slab);
    }
    const outlineY = room.maxY + GRID_LIFT_LDU;
    const w = room.maxX - x;
    const d = room.maxZ - z;
    group.add(
      lineSegments(
        [
          0,
          outlineY,
          0,
          w,
          outlineY,
          0,
          w,
          outlineY,
          0,
          w,
          outlineY,
          d,
          w,
          outlineY,
          d,
          0,
          outlineY,
          d,
          0,
          outlineY,
          d,
          0,
          outlineY,
          0,
        ],
        ROOM_OUTLINE_COLOR,
      ),
    );
    this.planTables(group, overlay, tables, x, z);
    const obstacleMaterial = translucent(OBSTACLE_COLOR, OBSTACLE_OPACITY);
    for (const obstacle of overlay.obstacles) group.add(boxMesh(obstacle, x, z, obstacleMaterial));
    const markerMaterial = new MeshStandardNodeMaterial({ color: MARKER_COLOR, roughness: 0.6 });
    for (const marker of overlay.markers) group.add(boxMesh(marker, x, z, markerMaterial));
    const crewMaterial = translucent(CREW_AISLE_COLOR, AISLE_OPACITY);
    const publicMaterial = translucent(PUBLIC_AISLE_COLOR, AISLE_OPACITY);
    for (const aisle of overlay.aisles) {
      const patch = { ...aisle, maxY: aisle.minY + AISLE_THICKNESS_LDU };
      group.add(boxMesh(patch, x, z, aisle.crew ? crewMaterial : publicMaterial));
    }
    const { reach } = overlay;
    if (reach) {
      const y = reach.y + GRID_LIFT_LDU;
      for (const band of [
        flatRects(reach.within, y, x, z, WITHIN_REACH_COLOR, WITHIN_REACH_OPACITY),
        flatRects(reach.beyond, y, x, z, BEYOND_REACH_COLOR, BEYOND_REACH_OPACITY),
      ]) {
        this.reachBands.push(band);
        group.add(band);
      }
    }
    for (const child of group.children) child.updateMatrix();
    return { object: group, x, z };
  }

  setIssueBoxes(boxes: ReadonlyArray<WorldBox>): void {
    this.liveChanged = true;
    this.issueObjects = this.outlineBoxes(
      this.issueBoxGroup,
      this.issueObjects,
      boxes,
      this.issueEdges,
      this.issueMaterial,
      ISSUE_RENDER_ORDER,
    );
  }

  private outlineBoxes(
    group: Group,
    shown: ReadonlyArray<Anchored>,
    boxes: ReadonlyArray<WorldBox>,
    edges: EdgesGeometry,
    material: LineBasicNodeMaterial,
    renderOrder: number,
  ): Anchored[] {
    return this.fitBoxes(group, shown, boxes, () => {
      const lines = new LineSegments(edges, material);
      lines.matrixAutoUpdate = false;
      lines.renderOrder = renderOrder;
      return lines;
    });
  }

  private fitBoxes(
    group: Group,
    shown: ReadonlyArray<Anchored>,
    boxes: ReadonlyArray<WorldBox>,
    make: () => Group | LineSegments,
  ): Anchored[] {
    const retain = group === this.hoverGroup;
    for (let i = boxes.length; i < shown.length; i++) {
      const extra = shown[i];
      if (!extra) continue;
      if (retain) {
        extra.object.visible = false;
        continue;
      }
      group.remove(extra.object);
      extra.object.dispose();
      disposeDescendants(extra.object);
    }
    const fitted: Anchored[] = boxes.map((box, i) => {
      const reused = shown[i]?.object;
      const lines = reused ?? make();
      if (!reused) group.add(lines);
      if (retain) lines.visible = true;
      lines.scale.set(box.maxX - box.minX, box.maxY - box.minY, box.maxZ - box.minZ);
      lines.position.y = (box.minY + box.maxY) / 2;
      const anchored = {
        object: lines,
        x: (box.minX + box.maxX) / 2,
        z: (box.minZ + box.maxZ) / 2,
      };
      this.positionAnchored(anchored);
      return anchored;
    });
    if (retain) {
      for (let i = boxes.length; i < shown.length; i++) {
        const extra = shown[i];
        if (extra) fitted.push(extra);
      }
    }
    return fitted;
  }

  private positionAnchored(anchored: Anchored): void {
    const { object } = anchored;
    object.position.x = anchored.x - this.renderOriginX;
    object.position.z = anchored.z - this.renderOriginZ;
    object.updateMatrix();
    object.updateMatrixWorld(true);
  }

  setGuides(segments: ReadonlyArray<GuideSegment>): void {
    this.liveChanged = true;
    this.guides.set(segments, this.renderOriginX, this.renderOriginZ);
  }

  setVersionGuides(segments: Float64Array, count: number): void {
    this.liveChanged = true;
    this.versionGuides.setTyped(segments, count, this.renderOriginX, this.renderOriginZ);
  }

  setNoteShapes(shapes: NoteShapes): void {
    this.liveChanged = true;
    this.noteShapes.set(shapes);
    this.noteShapes.place(this.renderOriginX, this.renderOriginZ);
  }

  setEnvelope(shape: EnvelopeShape | null): void {
    this.liveChanged = true;
    this.envelope.set(shape);
    this.envelope.place(this.renderOriginX, this.renderOriginZ);
  }

  projectToNdc(x: number, y: number, z: number, out: Float64Array, offset: number): void {
    const point = this.projected
      .set(x - this.renderOriginX, y, z - this.renderOriginZ)
      .project(this.camera);
    out[offset + PROJECTED_NDC_X] = point.x;
    out[offset + PROJECTED_NDC_Y] = point.y;
    const inDepth = this.camera.reversedDepth
      ? point.z > REVERSED_FAR_NDC_Z && point.z < REVERSED_NEAR_NDC_Z
      : point.z > -NDC_DEPTH_LIMIT && point.z < NDC_DEPTH_LIMIT;
    out[offset + PROJECTED_IN_VIEW] = inDepth ? 1 : 0;
  }

  rayThrough(ndcX: number, ndcY: number, out: Float64Array): void {
    const point = this.rayPoint;
    point.x = ndcX;
    point.y = ndcY;
    this.castRayThroughPoint(out);
  }

  rayThroughNdc(ndc: Float64Array, out: Float64Array): void {
    const point = this.rayPoint;
    point.x = ndc[RAY_NDC_X] ?? 0;
    point.y = ndc[RAY_NDC_Y] ?? 0;
    this.castRayThroughPoint(out);
  }

  private castRayThroughPoint(out: Float64Array): void {
    const camera = this.camera;
    const point = this.rayPoint;
    if (camera === this.orthographic) {
      point.z = camera.reversedDepth ? REVERSED_NEAR_NDC_Z : ORTHOGRAPHIC_RAY_NDC_Z;
      point.unproject(camera);
      out[0] = point.x + this.renderOriginX;
      out[1] = point.y;
      out[2] = point.z + this.renderOriginZ;
      const world = camera.matrixWorld.elements;
      const backX = world[8] ?? 0;
      const backY = world[9] ?? 0;
      const backZ = world[10] ?? 0;
      const unit = 1 / (Math.sqrt(backX * backX + backY * backY + backZ * backZ) || 1);
      out[3] = -(backX * unit);
      out[4] = -(backY * unit);
      out[5] = -(backZ * unit);
      return;
    }
    point.z = PERSPECTIVE_RAY_NDC_Z;
    point.unproject(camera);
    const eye = camera.position;
    out[0] = eye.x + this.renderOriginX;
    out[1] = eye.y;
    out[2] = eye.z + this.renderOriginZ;
    const alongX = point.x - eye.x;
    const alongY = point.y - eye.y;
    const alongZ = point.z - eye.z;
    const unit = 1 / (Math.sqrt(alongX * alongX + alongY * alongY + alongZ * alongZ) || 1);
    out[3] = alongX * unit;
    out[4] = alongY * unit;
    out[5] = alongZ * unit;
  }

  private clearChunks(): void {
    for (const [key, record] of this.chunks) {
      this.releaseHolds(record);
      this.removeChunk(key);
    }
    this.spareRecords.length = 0;
    this.retiredRows.disposeAll();
    this.chunkMerging.disposeSpare();
    this.plan.clearPartPages();
    for (const [vehicle, record] of this.vehicles) {
      this.releaseHolds(record.body);
      this.removeVehicle(vehicle);
    }
  }

  private fillRecord(
    record: ChunkRecord,
    page: InstancePage,
    far: LevelGeometryCounts | undefined,
    materials: PlasticMaterials,
    shellMaterials: PlasticMaterials,
    reusable: RetiredRows | null,
  ): void {
    record.rows.fill(page, this.levelCounts().detailed, far, this.blendingLooks);
    const meshes = record.rows.meshes;
    const rowCount = record.rows.rows;
    const swaps = far ? record.swapColumns : undefined;
    swaps?.reset(meshes, rowCount);
    record.swaps = swaps;
    for (let row = 0; row < rowCount; row++) {
      record.meshes[row] =
        meshes.kind[row] === MESH_KIND_STUD
          ? this.studRow(page, meshes, row, materials, shellMaterials, swaps, reusable)
          : this.partRow(page, meshes, row, materials, shellMaterials, swaps, reusable);
    }
    record.meshCount = rowCount;
    record.showRows();
    if (!swaps) writeNearEdgeIds(record);
    writePageExtent(record, page, this.partBounds);
    record.boxRows();
    record.group.updateMatrixWorld(true);
  }

  private partGeometry(level: LevelGeometries, meshes: MeshPage, row: number): BufferGeometry {
    const part = level.parts[meshes.shape[row] ?? 0];
    const geometry =
      meshes.kind[row] === MESH_KIND_BODY
        ? this.bodyGeometry(part, meshes.lookSlot[row] ?? 0)
        : part?.fixed[meshes.geometryIndex[row] ?? 0]?.geometry;
    if (!geometry) throw new Error(`mesh row ${row} names a geometry its level does not have`);
    return this.handed(geometry, meshes, row);
  }

  private bodyGeometry(
    part: PartGeometries | undefined,
    lookSlot: number,
  ): BufferGeometry | undefined {
    return this.lookBlends(lookSlot) ? part?.studdedBody() : part?.body;
  }

  private lookBlends(lookSlot: number): boolean {
    return this.blendingLooks[lookSlot] === 1;
  }

  private handed(geometry: BufferGeometry, meshes: MeshPage, row: number): BufferGeometry {
    return meshes.mirrored[row] === 1 ? this.mirroredGeometries.of(geometry) : geometry;
  }

  private partMaterial(
    level: LevelGeometries,
    meshes: MeshPage,
    row: number,
    materials: PlasticMaterials,
  ): MeshStandardNodeMaterial {
    if (meshes.kind[row] === MESH_KIND_BODY) {
      return materials.instanceColored(this.slotLookOf(meshes.lookSlot[row] ?? 0));
    }
    const fixed = level.parts[meshes.shape[row] ?? 0]?.fixed[meshes.geometryIndex[row] ?? 0];
    return materials.vertexColored(fixed?.alpha ?? OPAQUE_ALPHA);
  }

  private rowMayBlend(meshes: MeshPage, row: number): boolean {
    if (meshes.kind[row] === MESH_KIND_BODY) {
      return this.lookBlends(meshes.lookSlot[row] ?? 0);
    }
    const shape = meshes.shape[row] ?? 0;
    const index = meshes.geometryIndex[row] ?? 0;
    return (
      fixedGeometryBlends(this.detailedLevel, shape, index) ||
      fixedGeometryBlends(this.shellLevel(meshes, row), shape, index)
    );
  }

  private shellLevel(meshes: MeshPage, row: number): LevelGeometries {
    return meshes.shellFromDetailed[row] === 1 ? this.detailedLevel : this.farLevel;
  }

  private partRow(
    page: InstancePage,
    meshes: MeshPage,
    row: number,
    materials: PlasticMaterials,
    shellMaterials: PlasticMaterials,
    swaps: SwapColumns | undefined,
    reusable: RetiredRows | null,
  ): ColorIndexedMesh {
    const start = meshes.start[row] ?? 0;
    const nearCount = meshes.nearCount[row] ?? 0;
    const shellCount = meshes.shellCount[row] ?? 0;
    const count = Math.max(nearCount, shellCount);
    const firstLevel = nearCount > 0 ? this.detailedLevel : this.shellLevel(meshes, row);
    const geometry = this.partGeometry(firstLevel, meshes, row);
    const colored = meshes.kind[row] === MESH_KIND_BODY;
    const material = this.partMaterial(firstLevel, meshes, row, materials);
    const mesh = this.pooledPartMesh(
      reusable?.takePart(meshes, row),
      geometry,
      material,
      count,
      colored,
      this.rowMayBlend(meshes, row),
    );
    mesh.geometry = geometry;
    mesh.material = material;
    mesh.count = count;
    shadeBy(mesh, material);
    writePartInstances(mesh, page, start, count, colored);
    const bounds = this.rowBounds;
    bounds.fitParts(page.matrices, start, count);
    if (!swaps) {
      bounds.write(geometry, sphereOf(mesh));
      return mesh;
    }
    if (nearCount > 0) {
      this.capturePartState(
        mesh,
        swaps,
        meshes,
        row,
        "near",
        this.detailedLevel,
        nearCount,
        materials,
      );
    }
    if (shellCount > 0) {
      const level = this.shellLevel(meshes, row);
      this.capturePartState(mesh, swaps, meshes, row, "shell", level, shellCount, shellMaterials);
    }
    return mesh;
  }

  private capturePartState(
    mesh: ColorIndexedMesh,
    swaps: SwapColumns,
    meshes: MeshPage,
    row: number,
    state: DrawnState,
    level: LevelGeometries,
    count: number,
    materials: PlasticMaterials,
  ): void {
    const geometry = this.partGeometry(level, meshes, row);
    mesh.geometry = geometry;
    mesh.count = count;
    this.rowBounds.write(geometry, sphereOf(mesh));
    swaps.capture(
      row,
      state,
      geometry,
      this.partMaterial(level, meshes, row, materials),
      mesh.boundingSphere,
    );
  }

  private pooledPartMesh(
    taken: ColorIndexedMesh | undefined,
    geometry: BufferGeometry,
    material: MeshStandardNodeMaterial,
    count: number,
    colored: boolean,
    blends: boolean,
  ): ColorIndexedMesh {
    if (
      taken &&
      taken.instanceMatrix.count >= count &&
      (taken.transparentOrder !== null) === blends
    ) {
      return taken;
    }
    taken?.dispose();
    const capacity = slimCapacity(taken ? taken.instanceMatrix.count : 0, count);
    const mesh = blends
      ? orderedPartMesh(geometry, material, capacity, colored)
      : partMeshInOneBuffer(geometry, material, capacity, colored);
    mesh.matrixAutoUpdate = false;
    shareIdentityOnParent(mesh, mesh);
    return mesh;
  }

  private studRow(
    page: InstancePage,
    meshes: MeshPage,
    row: number,
    materials: PlasticMaterials,
    shellMaterials: PlasticMaterials,
    swaps: SwapColumns | undefined,
    reusable: RetiredRows | null,
  ): StudMesh {
    const primitive = meshes.shape[row] ?? 0;
    const detailedPrimitive = this.detailedLevel.studs[primitive];
    if (!detailedPrimitive)
      throw new Error(`mesh row ${row} names a stud primitive that is missing`);
    const look = this.slotLookOf(meshes.lookSlot[row] ?? 0);
    const material = materials.basisInstanced(look);
    const count = meshes.nearCount[row] ?? 0;
    const from = (meshes.start[row] ?? 0) - page.partCount;
    const nearSource = this.handed(detailedPrimitive, meshes, row);
    const mesh = this.pooledStudMesh(reusable?.takeStud(meshes, row), nearSource, material, count);
    copyRange(
      page.studTranslations,
      from * TRANSLATION_FLOATS,
      count * TRANSLATION_FLOATS,
      mesh.studTranslations,
    );
    copyRange(page.studBasisAndColorIndex, from, count, mesh.studBasisAndColorIndex);
    mesh.setInstanceCount(count);
    mesh.geometry = mesh.near;
    mesh.material = material;
    shadeBy(mesh, material);
    const bounds = this.rowBounds;
    bounds.fitStuds(
      page.studTranslations,
      page.studBasisAndColorIndex,
      from,
      count,
      this.studBases.columns,
    );
    bounds.write(nearSource, mesh.boundingSphere);
    if (!swaps) return mesh;
    swaps.capture(row, "near", mesh.near, material, mesh.boundingSphere);
    const coarsePrimitive = this.farLevel.studs[primitive];
    if ((meshes.shellCount[row] ?? 0) === 0 || !coarsePrimitive) return mesh;
    const shellSource = this.handed(coarsePrimitive, meshes, row);
    const shell = mesh.shellOf(shellSource);
    mesh.geometry = shell;
    bounds.write(shellSource, mesh.boundingSphere);
    swaps.capture(row, "shell", shell, shellMaterials.basisInstanced(look), mesh.boundingSphere);
    return mesh;
  }

  private pooledStudMesh(
    taken: StudMesh | undefined,
    nearSource: BufferGeometry,
    material: Material,
    count: number,
  ): StudMesh {
    if (taken && taken.capacity >= count) return taken;
    taken?.dispose();
    const capacity = slimCapacity(taken ? taken.capacity : 0, count);
    const buffer = new ArrayBuffer(capacity * STUD_ROW_BYTES);
    const translations = new InstancedBufferAttribute(
      new Float32Array(buffer, 0, capacity * TRANSLATION_FLOATS),
      TRANSLATION_FLOATS,
    );
    const basisAndColorIndex = new InstancedBufferAttribute(
      new Uint32Array(buffer, capacity * TRANSLATION_FLOATS * FLOAT_BYTES, capacity),
      1,
    );
    const mesh = new StudMesh(
      studGeometry(nearSource, translations, basisAndColorIndex, count),
      material,
      translations,
      basisAndColorIndex,
      this.studBases,
    );
    mesh.matrixAutoUpdate = false;
    shareIdentityOnParent(mesh, mesh);
    return mesh;
  }

  private instancedMesh(
    geometry: BufferGeometry,
    material: MeshStandardNodeMaterial,
    count: number,
    matrices: InstancedBufferAttribute,
    colors: InstancedBufferAttribute | undefined,
    colorIndices: InstancedBufferAttribute,
  ): ColorIndexedMesh {
    const mesh = new ColorIndexedMesh(geometry, material, count, colorIndices);
    mesh.instanceMatrix = matrices;
    if (colors) mesh.instanceColor = colors;
    mesh.matrixAutoUpdate = false;
    shadeBy(mesh, material);
    return mesh;
  }

  private slotLookOf(slot: number): MaterialLook {
    return this.slotLooks[slot] ?? OPAQUE_PLASTIC;
  }

  setView(next: Float64Array): void {
    const view = this.view;
    const halfHeight = next[VIEW_PLAN_HALF_HEIGHT] ?? PERSPECTIVE_VIEW;
    const flat = halfHeight !== PERSPECTIVE_VIEW;
    const camera = flat ? this.orthographic : this.perspective;
    const eyeMoved =
      next[VIEW_EYE_X] !== view[VIEW_EYE_X] ||
      next[VIEW_EYE_Y] !== view[VIEW_EYE_Y] ||
      next[VIEW_EYE_Z] !== view[VIEW_EYE_Z];
    const targetMoved =
      next[VIEW_AT_X] !== view[VIEW_AT_X] ||
      next[VIEW_AT_Y] !== view[VIEW_AT_Y] ||
      next[VIEW_AT_Z] !== view[VIEW_AT_Z];
    const cameraChanged = camera !== this.camera;
    const halfHeightChanged = flat && halfHeight !== view[VIEW_PLAN_HALF_HEIGHT];
    const viewChanged = eyeMoved || targetMoved || cameraChanged || halfHeightChanged;
    const tiersChanged = cameraChanged || (flat ? halfHeightChanged : eyeMoved);
    if (eyeMoved || targetMoved) this.eyeMoveUnstamped = true;
    if (viewChanged) {
      this.changed = true;
      this.shadowFitStale = true;
      this.viewMoved = true;
    }
    for (let i = VIEW_EYE_X; i <= VIEW_AT_Z; i++) view[i] = next[i] ?? 0;
    const rebases = this.rebaseCount;
    this.followEye();
    if (this.rebaseCount !== rebases) this.changed = true;
    this.camera = camera;
    if (cameraChanged && this.renderer !== undefined) {
      if (flat) this.pauseMeshes();
      else this.resumeMeshes();
    }
    if (halfHeightChanged) {
      view[VIEW_PLAN_HALF_HEIGHT] = halfHeight;
      this.fitOrthographic();
    }
    this.aim(this.perspective);
    this.aim(this.orthographic);
    this.aimGround();
    if (tiersChanged) this.applyTiers();
    if (viewChanged) this.positionTrackEnds();
  }

  private aim(camera: PerspectiveCamera | OrthographicCamera): void {
    const view = this.view;
    const position = camera.position;
    position.x = (view[VIEW_EYE_X] ?? 0) - this.renderOriginX;
    position.y = view[VIEW_EYE_Y] ?? 0;
    position.z = (view[VIEW_EYE_Z] ?? 0) - this.renderOriginZ;
    const target = this.aimTarget;
    target.x = (view[VIEW_AT_X] ?? 0) - this.renderOriginX;
    target.y = view[VIEW_AT_Y] ?? 0;
    target.z = (view[VIEW_AT_Z] ?? 0) - this.renderOriginZ;
    writeLookRotation(position, target, camera.up, this.aimRotation);
    this.cameraWorld.write(camera, this.aimRotation);
  }

  private fitOrthographic(): void {
    const camera = this.orthographic;
    const halfHeight = this.view[VIEW_PLAN_HALF_HEIGHT] ?? 0;
    camera.top = halfHeight;
    camera.bottom = -halfHeight;
    camera.right = halfHeight * this.aspect;
    camera.left = -camera.right;
    writeOrthographicProjection(camera, this.planProjection);
  }

  private followEye(): void {
    const chunkX = chunkOfAt(this.view, VIEW_AT_X);
    const chunkZ = chunkOfAt(this.view, VIEW_AT_Z);
    const originChunkX = this.renderOriginX / CHUNK_LDU;
    const originChunkZ = this.renderOriginZ / CHUNK_LDU;
    const far =
      Math.abs(chunkX - originChunkX) > REBASE_DISTANCE_CHUNKS ||
      Math.abs(chunkZ - originChunkZ) > REBASE_DISTANCE_CHUNKS;
    if (this.rebaseCount > 0 && !far && (this.eyeMoveUnstamped || !this.settleDue())) return;
    const started = performance.now();
    this.renderOriginX = chunkX * CHUNK_LDU;
    this.renderOriginZ = chunkZ * CHUNK_LDU;
    this.chunkRenderOrigin.set(this.renderOriginX, this.renderOriginZ);
    for (let i = 0; i < this.chunkList.length; i++) {
      const record = this.chunkList[i];
      if (record) this.placeGroup(record.group, record.page.originX, record.page.originZ);
    }
    for (let i = 0; i < this.farModelList.length; i++) {
      const node = this.farModelList[i];
      if (!node) continue;
      this.placeGroup(node.group, node.originX, node.originZ);
    }
    const ghost = this.ghost;
    if (ghost) {
      ghost.position.set(
        this.ghostX - this.renderOriginX,
        ghost.position.y,
        this.ghostZ - this.renderOriginZ,
      );
      ghost.updateMatrix();
      ghost.updateMatrixWorld(true);
    }
    for (const anchored of this.selectionObjects) this.positionAnchored(anchored);
    for (const anchored of this.hoverObjects) this.positionAnchored(anchored);
    this.planSelection.rebase(this.renderOriginX, this.renderOriginZ);
    this.planBlockers.rebase(this.renderOriginX, this.renderOriginZ);
    this.positionAnchored(this.ghostHitAnchor);
    for (const record of this.vehicles.values()) this.positionVehicle(record);
    this.edgeMarkers.place(this.renderOriginX, this.renderOriginZ);
    this.positionTrackEnds();
    for (const anchored of this.planObjects) this.positionAnchored(anchored);
    for (const anchored of this.issueObjects) this.positionAnchored(anchored);
    for (const anchored of this.blockerObjects) this.positionAnchored(anchored);
    this.guides.place(this.renderOriginX, this.renderOriginZ);
    this.versionGuides.place(this.renderOriginX, this.renderOriginZ);
    this.noteShapes.place(this.renderOriginX, this.renderOriginZ);
    this.envelope.place(this.renderOriginX, this.renderOriginZ);
    this.replacedOutlines.place(this.renderOriginX, this.renderOriginZ);
    this.plan.place(this.renderOriginX, this.renderOriginZ);
    this.rebaseShadows();
    if (this.rebases.length === REBASE_LOG_LIMIT) this.rebases.shift();
    this.rebaseCount++;
    this.rebases.push({
      frame: this.frame,
      chunkX,
      chunkZ,
      chunks: this.chunkList.length,
      ms: performance.now() - started,
    });
  }

  private eyeInOriginChunk(): boolean {
    return (
      chunkOfAt(this.view, VIEW_AT_X) === this.renderOriginX / CHUNK_LDU &&
      chunkOfAt(this.view, VIEW_AT_Z) === this.renderOriginZ / CHUNK_LDU
    );
  }

  private settleDue(): boolean {
    if (this.eyeInOriginChunk()) return false;
    if (this.eyeMoveUnstamped) {
      this.eyeMoveUnstamped = false;
      this.view[VIEW_EYE_MOVED_AT] = performance.now();
      return false;
    }
    return performance.now() - (this.view[VIEW_EYE_MOVED_AT] ?? 0) >= SETTLED_EYE_MS;
  }

  private settleIfDue(): void {
    if (!this.settleDue()) return;
    this.changed = true;
    this.followEye();
    this.aim(this.perspective);
    this.aim(this.orthographic);
    this.aimGround();
  }

  rebaseLog(): ReadonlyArray<RebaseEvent> {
    return this.rebases;
  }

  private setPixelRatio(renderer: WebGPURenderer, pixelRatio: number): void {
    renderer.setPixelRatio(pixelRatio);
    this.hoverStrokes.setPixelRatio(pixelRatio);
    this.selectionStrokes.setPixelRatio(pixelRatio);
    this.blockerStrokes.setPixelRatio(pixelRatio);
    this.ghostStrokes.setPixelRatio(pixelRatio);
    this.pipeline?.setPixelRatio(pixelRatio);
  }

  resize(width: number, height: number, pixelRatio?: number): void {
    this.changed = true;
    const renderer = this.renderer;
    if (renderer && pixelRatio !== undefined && pixelRatio !== renderer.getPixelRatio()) {
      this.setPixelRatio(renderer, pixelRatio);
    }
    renderer?.setSize(width, height, false);
    this.aspect = width / Math.max(height, 1);
    this.viewHeightPx = Math.max(height, 1);
    this.perspective.aspect = this.aspect;
    this.perspective.updateProjectionMatrix();
    this.fitOrthographic();
    this.aimGround();
    const bufferWidth = this.renderer?.domElement.width ?? width;
    const bufferHeight = this.renderer?.domElement.height ?? height;
    this.focalLengthPx = bufferHeight / (2 * Math.tan((CAMERA_FOV_DEGREES * Math.PI) / 360));
    this.studLookups.studPitchPxAtUnitDistance.value = STUD_PITCH_LDU * this.focalLengthPx;
    this.pipeline?.resize(bufferWidth, bufferHeight, this.focalLengthPx);
    this.applyTiers();
    this.positionTrackEnds();
  }

  setFarModel(id: number, placement: FarModelPlacement | null): void {
    this.changed = true;
    this.staleShadows();
    const existing = this.farModelNodes.get(id);
    if (existing) {
      this.farModelHolders.remove(existing.group);
      disposeDescendants(existing.group);
      this.farModelNodes.delete(id);
      this.countFarModelChunks(existing, -1);
      this.farModelList = this.farModelList.filter((node) => node !== existing);
    }
    this.farModelPlacements.delete(id);
    if (!placement) {
      this.dirtyOwners.add(id + 1);
      this.settleOwners();
      return;
    }
    this.farModelPlacements.set(id, placement);
    const geometries = this.farModelGeometries[placement.modelIndex] ?? [];
    const group = new Group();
    group.matrixAutoUpdate = false;
    group.position.set(
      placement.originX - this.renderOriginX,
      0,
      placement.originZ - this.renderOriginZ,
    );
    group.updateMatrix();
    writeMatrix4(placement.matrix, 0, this.farModelMatrix, 0);
    for (const fixed of geometries) {
      const material = this.materials.vertexColored(fixed.alpha);
      const mesh = new Mesh(fixed.geometry, material);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.fromArray(this.farModelMatrix);
      shadeBy(mesh, material);
      group.add(mesh);
    }
    group.updateMatrixWorld(true);
    group.visible = false;
    const node = new FarModelNode(group, placement.originX, placement.originZ, [
      ...placement.chunkKeys,
    ]);
    this.farModelNodes.set(id, node);
    this.countFarModelChunks(node, 1);
    this.farModelList.push(node);
    this.farModelHolders.add(group, id);
    this.dirtyOwners.add(id + 1);
    this.settleOwners();
  }

  private showFarModels(): void {
    for (const [id, node] of this.farModelNodes) {
      let anyFar = false;
      for (let k = 0; k < node.chunkKeys.length; k++) {
        const record = this.chunks.get(node.chunkKeys[k] ?? 0);
        if (record?.tier === TIER_FAR) anyFar = true;
      }
      node.group.visible = this.tiered && anyFar && !this.waitingOwners.has(id + 1);
    }
  }

  forceTier(tier: ChunkTier | null): void {
    this.changed = true;
    this.forcedTier = tier === null ? null : TIER_BY_NAME[tier];
    this.applyTiers();
  }

  private applyTiers(): void {
    if (this.camera === this.orthographic) {
      this.measureOrthoStudPitch();
      this.applyVehicleTiers();
      return;
    }
    this.applyVehicleTiers();
    this.tiersDue = false;
    for (let i = 0; i < this.chunkList.length; i++) {
      const record = this.chunkList[i];
      if (!record) continue;
      this.measureStudPitch(record, this.view);
      this.showTier(record, this.tierToShow(record), this.studsShownAt(record));
    }
    this.settleTiers();
  }

  private tierToShow(record: ChunkRecord): number {
    const wanted = this.tierOf(record);
    const passesMid = record.tier === TIER_FAR && wanted === TIER_NEAR && this.restsAtMid(record);
    const next = passesMid ? TIER_MID : wanted;
    if (this.awaitsTier(record, next)) return record.tier;
    if (next !== wanted) this.tiersDue = true;
    return next;
  }

  private showTier(record: ChunkRecord, tier: number, studs: boolean): void {
    const retiered = tier !== record.tier;
    if (!retiered && studs === record.studsShown) return;
    this.changed = true;
    if (retiered) {
      this.staleTierShadows(record);
      this.chunkTiersChanged(record);
      this.retieredRecords.push(record);
      if (record.needsRebuild) {
        this.rebuildKeys.push(record.key);
        return;
      }
    }
    record.applyTier(tier, studs);
    if (retiered) {
      this.mergeOnceRested(record);
      this.joinGlassOf(record);
    }
    this.syncNeeds(record);
  }

  private settleTiers(): void {
    for (let i = 0; i < this.rebuildKeys.length; i++) {
      const key = this.rebuildKeys[i] ?? 0;
      const record = this.chunks.get(key);
      if (record) this.placeChunk(key, record.page, true);
    }
    this.rebuildKeys.length = 0;
    this.keepWithinMostBytes(this.chunkMerging);
    if (this.retieredRecords.length > 0) {
      this.retryOutOfRoom(this.chunkMerging);
      this.retryLeftOutGlass();
    }
    for (const record of this.retieredRecords) {
      this.maskStandInsIfAny(record);
    }
    this.retieredRecords.length = 0;
    this.settleOwners();
  }

  private measurePlanScale(): void {
    this.measurePlanStudPitch();
    const view = this.view;
    const scale = this.planScale;
    scale[PLAN_STUD_PITCH_PX] = view[VIEW_PLAN_STUD_PITCH] ?? 0;
    const halfHeight = view[VIEW_PLAN_HALF_HEIGHT] ?? 0;
    scale[PLAN_LDU_PER_PX] = (2 * halfHeight) / this.viewHeightPx;
    scale[PLAN_CENTRE_X] = view[VIEW_AT_X] ?? 0;
    scale[PLAN_CENTRE_Z] = view[VIEW_AT_Z] ?? 0;
    scale[PLAN_REACH] = halfHeight * Math.sqrt(1 + this.aspect * this.aspect);
  }

  private measurePlanStudPitch(): void {
    const view = this.view;
    view[VIEW_PLAN_STUD_PITCH] =
      (STUD_PITCH_LDU * this.focalLengthPx * HALF_FOV_TANGENT) /
      Math.max(view[VIEW_PLAN_HALF_HEIGHT] ?? 0, CAMERA_NEAR_LDU);
  }

  private measureOrthoStudPitch(): void {
    this.measurePlanStudPitch();
    const studPitchPx = this.view[VIEW_PLAN_STUD_PITCH] ?? 0;
    for (let i = 0; i < this.chunkList.length; i++) {
      const record = this.chunkList[i];
      if (record) record.studPitchPx = studPitchPx;
    }
  }

  private measureVehicleStudPitch({ body, group, x, y, z }: VehicleRecord): void {
    const view = this.view;
    if (this.camera === this.orthographic) {
      body.studPitchPx = view[VIEW_PLAN_STUD_PITCH] ?? 0;
      return;
    }
    this.fromVehicle
      .set((view[VIEW_EYE_X] ?? 0) - x, (view[VIEW_EYE_Y] ?? 0) - y, (view[VIEW_EYE_Z] ?? 0) - z)
      .applyQuaternion(this.turnToVehicle.copy(group.quaternion).conjugate())
      .toArray(this.eyeFromVehicle, VIEW_EYE_X);
    this.measureStudPitch(body, this.eyeFromVehicle);
  }

  private measureStudPitch(record: ChunkRecord, eye: Float64Array): void {
    const eyeX = eye[VIEW_EYE_X] ?? 0;
    const eyeY = eye[VIEW_EYE_Y] ?? 0;
    const eyeZ = eye[VIEW_EYE_Z] ?? 0;
    const dx = Math.max(record.minX - eyeX, 0, eyeX - record.maxX);
    const dy = Math.max(record.minY - eyeY, 0, eyeY - record.maxY);
    const dz = Math.max(record.minZ - eyeZ, 0, eyeZ - record.maxZ);
    const distance = Math.max(Math.sqrt(dx * dx + dy * dy + dz * dz), CAMERA_NEAR_LDU);
    record.studPitchPx = (STUD_PITCH_LDU * this.focalLengthPx) / distance;
  }

  private studsShownAt(record: ChunkRecord): boolean {
    return this.forcedTier !== null || record.studPitchPx > STUD_FLAT_PITCH_PX;
  }

  private tierOf(record: ChunkRecord): number {
    if (!this.tiered) return TIER_NEAR;
    if (this.forcedTier !== null) return this.forcedTier;
    const studPitchPx = record.studPitchPx;
    const held = record.plannedTier;
    const comesFromBelowNear = held === TIER_MID || held === TIER_FAR;
    const nearFloor = comesFromBelowNear
      ? NEAR_MIN_STUD_PITCH_PX
      : NEAR_MIN_STUD_PITCH_PX * TIER_LEAVE_SHARE;
    const midFloor =
      held === TIER_FAR ? MID_MIN_STUD_PITCH_PX : MID_MIN_STUD_PITCH_PX * TIER_LEAVE_SHARE;
    if (studPitchPx >= nearFloor) return TIER_NEAR;
    return studPitchPx >= midFloor ? TIER_MID : TIER_FAR;
  }

  private readTierStats(out: FrameStats): void {
    let near = 0;
    let mid = 0;
    let far = 0;
    let nearestStudPitchPx = 0;
    for (let i = 0; i < this.chunkList.length; i++) {
      const record = this.chunkList[i];
      if (!record) continue;
      nearestStudPitchPx = Math.max(nearestStudPitchPx, record.studPitchPx);
      if (record.tier === TIER_NEAR) near++;
      else if (record.tier === TIER_MID) mid++;
      else far++;
    }
    out.nearChunks = near;
    out.midChunks = mid;
    out.farChunks = far;
    out.nearestStudPitchPx = nearestStudPitchPx;
  }

  bufferMemory(): BufferMemory {
    return this.bufferTally.snapshot();
  }

  renderFrame(out: FrameStats): void {
    const renderer = this.renderer;
    if (!renderer) throw new Error("ThreeSceneBackend.renderFrame called before init");
    this.throwIfFailed();
    this.endRest();
    this.settleIfDue();
    if (this.mergedUndrawn) {
      this.mergedUndrawn = false;
      this.changed = true;
    }
    this.viewStopped &&= !this.viewMoved;
    if (this.retierDue()) this.applyTiers();
    this.mergeRestedRows();
    this.joinDueGlass();
    this.disposeUnusedSpare();
    this.readTierStats(out);
    this.draw(renderer);
    if (this.releaseRetiredRowsAfterFrame) {
      this.releaseRetiredRowsAfterFrame = false;
      this.retiredRows.disposeAll();
    } else {
      this.retiredRows.settle();
    }
    out.drawCalls = renderer.info.render.drawCalls;
    out.triangles = renderer.info.render.triangles;
    out.renderOriginChunkX = this.renderOriginX / CHUNK_LDU;
    out.renderOriginChunkZ = this.renderOriginZ / CHUNK_LDU;
    out.rebaseCount = this.rebaseCount;
    this.frame++;
    this.viewStopped = this.viewMoved;
    this.viewMoved = false;
    this.changed = !this.shadowsAtRest();
    this.liveChanged = false;
    const shaders = this.ghostShaders;
    if (!shaders) return;
    if (!this.heldGlyphSampled && this.camera === this.orthographic) {
      const sample = this.plan.heldGlyphSample();
      if (sample) {
        this.heldGlyphSampled = true;
        shaders.prepareOverlay(sample, this.orthographic);
      }
    }
    shaders.drew(this.camera);
  }

  private draw(renderer: WebGPURenderer): void {
    this.nodeFrame?.update();
    this.showFarModels();
    const flat = this.camera === this.orthographic;
    this.takeBackUndrawnShadows();
    if (!flat) this.refreshShadows();
    this.showLayersFor(flat);
    renderer.info.reset();
    const lookPipeline = this.camera === this.perspective ? this.pipeline : undefined;
    this.noteShapes.showFills(lookPipeline === undefined);
    if (lookPipeline) lookPipeline.render(this.changed, this.viewStopped);
    else renderer.render(this.scene, this.camera);
  }

  private stageOverlays(): void {
    this.ghostHit.visible = false;
    this.ghostHit.matrixAutoUpdate = false;
    this.ghostHit.renderOrder = GHOST_HIT_RENDER_ORDER;
    this.overlayRoot.add(this.edgeMarkers.group);
    this.liveRoot.add(
      this.ghostHit,
      this.planSelection.group,
      this.planBlockers.group,
      this.trackEndArrows.group,
      this.guides.lines,
      this.versionGuides.lines,
      this.noteShapes.fills,
      this.noteShapes.lines,
      this.envelope.ribbons,
      this.replacedOutlines.ribbons,
    );
    this.scene.add(this.plan.root);
    this.scene.add(this.plan.standIns);
  }

  private showLayersFor(flat: boolean): void {
    this.chunkHolders.show(!flat);
    this.farModelHolders.show(!flat);
    this.edgeMarkers.group.visible = !flat;
    this.flatView = flat;
    this.envelope.show(flat);
    this.replacedOutlines.show(this.shownReplaced !== null && !flat);
    this.selectionGroup.visible = !flat;
    this.hoverStrokes.reorder(this.hoverGroup, flat ? PLAN_HOVER_RENDER_ORDER : HOVER_RENDER_ORDER);
    this.blockerGroup.visible = !flat;
    this.planSelection.show(flat);
    this.planBlockers.show(flat);
    this.plan.root.visible = flat;
    this.plan.standIns.visible = !flat && this.plan.prepareStandIns();
    for (const band of this.reachBands) band.visible = flat;
    if (this.camera === this.orthographic) {
      this.measurePlanScale();
      this.plan.prepare(this.planScale);
      this.planSelection.setScale(this.planScale);
      this.planBlockers.setScale(this.planScale);
    }
    this.showGhostBody(!flat || !this.plan.drawsHeld());
    this.showVehiclesFor(flat);
  }

  private showVehiclesFor(flat: boolean): void {
    if (flat === this.vehiclesInPlan) return;
    this.vehiclesInPlan = flat;
    for (const record of this.vehicles.values()) this.orderVehicle(record);
  }

  private showVehicleOnLevel(record: VehicleRecord): void {
    record.body.group.visible = !this.vehiclesInPlan || this.plan.levelBand().holds(record.y);
  }

  private orderVehicle(record: VehicleRecord): void {
    const { body } = record;
    const inPlan = this.vehiclesInPlan;
    const order = inPlan ? PLAN_VEHICLE_RENDER_ORDER : PART_RENDER_ORDER;
    const glassOrder = inPlan ? PLAN_VEHICLE_GLASS_RENDER_ORDER : PART_RENDER_ORDER;
    this.showVehicleOnLevel(record);
    for (let row = 0; row < body.meshCount; row++) {
      const mesh = body.meshes[row];
      if (mesh) mesh.renderOrder = isSeeThroughRow(mesh) ? glassOrder : order;
    }
    for (const { mesh } of body.merged) mesh.renderOrder = order;
    for (const { mesh } of body.glass) mesh.renderOrder = glassOrder;
  }

  prepareAtRest(): void {
    const renderer = this.renderer;
    if (!renderer || this.camera !== this.perspective || this.needsFrame()) return;
    if (this.framesAtRest < FRAMES_BEFORE_WARM_UP) {
      this.framesAtRest++;
      return;
    }
    if (!this.planDrawsUnlisted && !this.planWarmUp.waits) return;
    if (this.ghostShaders?.stirred || this.idleWorkHeld()) return;
    if (this.plan.rebuildNext()) return;
    if (this.planDrawsUnlisted) this.listPlanDraws();
    else if (this.planWarmUp.waits && !this.sun.shadow.needsUpdate) {
      this.planWarmUp.drawSome(renderer, this.scene, this.orthographic);
    }
  }

  private listPlanDraws(): void {
    this.planDrawsUnlisted = false;
    this.plan.showEveryDetail();
    this.showLayersFor(true);
    this.noteShapes.showFills(true);
    this.planWarmUp.list(this.scene, this.plan.root, this.plan.dotSample);
    this.showLayersFor(false);
  }

  private endRest(): void {
    this.framesAtRest = 0;
    this.planWarmUp.forget();
    this.planDrawsUnlisted = true;
  }

  needsFrame(): boolean {
    return (
      this.failure !== undefined ||
      this.changed ||
      this.liveChanged ||
      this.settleDue() ||
      this.mergedUndrawn ||
      this.glassDue() ||
      this.mergeDue() ||
      this.retierDue()
    );
  }

  needsFrameAfterMerging(): boolean {
    if (this.failure !== undefined || this.changed || this.liveChanged || this.viewStopped) {
      return this.needsFrame();
    }
    if (this.settleDue()) return true;
    if (this.mergeDue() || this.glassDue()) {
      this.mergeRestedRows();
      this.joinDueGlass();
      this.disposeUnusedSpare();
      this.mergedUndrawn ||= this.changed;
      this.changed = false;
    }
    return this.retierDue() || (this.mergedUndrawn && !this.mergeDue() && !this.glassDue());
  }

  private disposeUnusedSpare(): void {
    if (
      this.chunkMerging.spare.length > 0 &&
      !this.meshesWait() &&
      this.chunkMerging.nextAt === NO_MERGE_WANTED
    ) {
      this.chunkMerging.disposeSpare();
    }
  }

  holdIdleWork(busy: () => boolean): void {
    this.idleWorkHeld = busy;
  }

  deferredRenderPending(): boolean {
    return (
      !this.eyeInOriginChunk() ||
      this.retierDue() ||
      this.vehicleMerging.nextAt !== NO_MERGE_WANTED ||
      (!this.meshesWait() && this.chunkMerging.nextAt !== NO_MERGE_WANTED)
    );
  }

  async waitForGpu(): Promise<void> {
    const renderer = this.renderer;
    if (!renderer) return;
    const device = webGpuDevice(renderer.backend);
    if (device) {
      await device.queue.onSubmittedWorkDone();
    } else {
      const gl = webGl2Context(renderer.backend);
      if (gl) await webGlCommandsDone(gl);
    }
    this.throwIfFailed();
  }
}
