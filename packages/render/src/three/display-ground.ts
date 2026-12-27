import { BRICK_LDU, CHUNK_LDU, CHUNK_STUDS, PLATE_LDU, STUD_LDU } from "@brr/math";
import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CustomBlending,
  DataTexture,
  Float32BufferAttribute,
  FrontSide,
  LineBasicNodeMaterial,
  LineSegments,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshBasicNodeMaterial,
  PlaneGeometry,
  SRGBColorSpace,
  Texture,
  Vector2,
  type Node,
  type Object3D,
} from "three/webgpu";
import {
  abs,
  cameraPosition,
  dot,
  float,
  fract,
  fwidth,
  length,
  max,
  mix,
  normalWorld,
  positionWorld,
  positionWorldDirection,
  saturate,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import {
  DISPLAY_OUTSIDE_ROOM_SRGB,
  DISPLAY_ROOM_BACKDROP_SRGB,
  DISPLAY_SKIRT_SLATE_SRGB,
  PLAN_GROUND_SRGB,
} from "../design-tokens.ts";
import { UNIT_SQUARE_EDGES } from "./box-strokes.ts";
import { linearColor } from "./plan-decks.ts";
import {
  GUIDE_GRID_STUDS,
  type GroundRect,
  type GroundSettings,
  type GroundUnderlay,
} from "../scene-backend.ts";
import {
  FLOOR_RENDER_ORDER,
  GROUND_RENDER_ORDER,
  STAGE_EXTENT_RENDER_ORDER,
} from "./render-orders.ts";

const TABLE_TOP_COLOR = 0x2e3b52;
const TABLE_EDGE_COLOR = 0x8a96a8;
const SKIRT_COLOR = DISPLAY_SKIRT_SLATE_SRGB;
const TABLE_UNDERSIDE_COLOR = 0x10141c;
const FLOOR_COLOR = 0xbfbab0;
const HORIZON_COLOR = 0xdfe3e8;
const ZENITH_COLOR = 0xf5f7f9;
const STAGE_EXTENT_COLOR = 0x00b8ff;
const CARRIED_STAGE_GRID = 0.45;
const PLAN_TABLE_SHADOW_SHARE = 0.31;
const BACKDROP_BLEND_END = 0.55;
const TABLE_TOP_THICKNESS_LDU = 6 * PLATE_LDU;
const SKIRT_APRON_LDU = 2 * BRICK_LDU;
const SKIRT_FADE_LDU = 12 * BRICK_LDU;
const SKIRT_SHOWN_LDU = TABLE_TOP_THICKNESS_LDU + SKIRT_APRON_LDU + SKIRT_FADE_LDU;
const SKIRT_CLEARANCE_LDU = 6 * PLATE_LDU;
const SKIRT_PLEATS_PER_CHUNK = 4;
const SKIRT_PLEAT_DEPTH = 0.05;
const SIDE_AMBIENT = 0.72;
const SIDE_DIRECT = 0.32;
const FACE_LIGHT = { x: 0.45, y: 1, z: 0.3 };
const FLOOR_SHADOW = 0.26;
const FLOOR_SHADOW_REACH_LDU = 0.75 * CHUNK_LDU;
const STAGE_EXTENT_LIFT_LDU = 0.5;
const UPWARD_NORMAL_Y = 0.5;
const DARK_SURFACE_LUMINANCE = 0.12;
const LINE_SOFTNESS_PX = 0.5;
const VANISHED_SPACING_PX = 4;
const FULL_SPACING_PX = 18;
const LEAST_LDU_PER_PX = 1e-6;
export const GROUND_CENTRE_X = 0;
export const GROUND_CENTRE_Z = 1;
export const GROUND_EYE_DISTANCE = 2;
export const GROUND_HALF_WIDTH = 3;
export const GROUND_HALF_HEIGHT = 4;
const GROUND_REACH = 5;
const GROUND_AIM_FLOATS = 6;
const FOG_START_EYE_DISTANCES = 2.5;
const FOG_END_EYE_DISTANCES = 9;
const FOG_END_TABLE_DEPTHS = 3;
const FOG_SHARE_OF_FAR_PLANE = 0.8;
const NO_FOG_FAR_PLANES = 4;
const ORTHOGRAPHIC_REACH_MARGIN = 1.25;
const LUMINANCE_R = 0.2126;
const LUMINANCE_G = 0.7152;
const LUMINANCE_B = 0.0722;
const UNDERLAY_MAX_TEXELS = 4096;

interface GridLevel {
  readonly stepLdu: number;
  readonly color: number;
  readonly opacity: number;
  readonly halfWidthPx: number;
}

const GUIDE_STEP_LDU = GUIDE_GRID_STUDS * STUD_LDU;
const CHUNK_STEP_LDU = CHUNK_STUDS * STUD_LDU;

const INK_LINES: ReadonlyArray<GridLevel> = [
  { stepLdu: STUD_LDU, color: 0x857d71, opacity: 0.38, halfWidthPx: 0.5 },
  { stepLdu: GUIDE_STEP_LDU, color: 0x655d51, opacity: 0.6, halfWidthPx: 0.6 },
  { stepLdu: CHUNK_STEP_LDU, color: 0x463f35, opacity: 0.72, halfWidthPx: 0.85 },
];

const CHALK_LINES: ReadonlyArray<GridLevel> = [
  { stepLdu: STUD_LDU, color: 0xc8d2e0, opacity: 0.07, halfWidthPx: 0.5 },
  { stepLdu: GUIDE_STEP_LDU, color: 0xd6dee9, opacity: 0.13, halfWidthPx: 0.6 },
  { stepLdu: CHUNK_STEP_LDU, color: 0xe6ebf2, opacity: 0.22, halfWidthPx: 0.8 },
];

function linesFor(baseSrgb: number): ReadonlyArray<GridLevel> {
  const color = new Color(baseSrgb);
  const luminance = LUMINANCE_R * color.r + LUMINANCE_G * color.g + LUMINANCE_B * color.b;
  return luminance < DARK_SURFACE_LUMINANCE ? CHALK_LINES : INK_LINES;
}

function lineCoverage(level: GridLevel, pxPerLdu: Node<"vec2">): Node<"float"> {
  const cell = positionWorld.xz.div(level.stepLdu);
  const spacingPx = pxPerLdu.mul(level.stepLdu);
  const offLinePx = abs(fract(cell.add(0.5)).sub(0.5)).mul(spacingPx);
  const onLine = saturate(vec2(level.halfWidthPx + LINE_SOFTNESS_PX).sub(offLinePx));
  const shown = smoothstep(VANISHED_SPACING_PX, FULL_SPACING_PX, spacingPx);
  const visible = onLine.mul(shown);
  return max(visible.x, visible.y);
}

function gridded(
  baseSrgb: number,
  shown: Node<"float">,
  base = linearColor(baseSrgb),
): Node<"vec3"> {
  const lduPerPx = max(fwidth(positionWorld.xz), vec2(LEAST_LDU_PER_PX, LEAST_LDU_PER_PX));
  const pxPerLdu = float(1).div(lduPerPx);
  let color = base;
  for (const level of linesFor(baseSrgb)) {
    const alpha = lineCoverage(level, pxPerLdu).mul(level.opacity).mul(shown);
    color = mix(color, linearColor(level.color), alpha);
  }
  return color;
}

function faceShade(): Node<"float"> {
  const light = vec3(FACE_LIGHT.x, FACE_LIGHT.y, FACE_LIGHT.z).normalize();
  return max(dot(normalWorld, light), float(0)).mul(SIDE_DIRECT).add(SIDE_AMBIENT);
}

function backgroundMaterial(): MeshBasicNodeMaterial {
  return new MeshBasicNodeMaterial({
    depthTest: false,
    depthWrite: false,
    side: FrontSide,
    fog: false,
  });
}

function hidden<T extends Mesh | LineSegments>(
  parent: Object3D,
  object: T,
  renderOrder: number,
): T {
  object.matrixAutoUpdate = false;
  object.frustumCulled = false;
  object.renderOrder = renderOrder;
  object.visible = false;
  parent.add(object);
  return object;
}

interface UnderlayPicture {
  readonly image: Blob;
  readonly texture: Texture;
  readonly bitmap: ImageBitmap;
  readonly widthPx: number;
  readonly heightPx: number;
}

function sampled<T extends Texture>(map: T): T {
  map.colorSpace = SRGBColorSpace;
  map.flipY = false;
  map.minFilter = LinearMipmapLinearFilter;
  map.magFilter = LinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}

async function decodedUnderlay(image: Blob, maxTexels: number): Promise<UnderlayPicture> {
  const full = await createImageBitmap(image);
  const widthPx = full.width;
  const heightPx = full.height;
  const shrink = Math.min(1, maxTexels / Math.max(widthPx, heightPx));
  let bitmap = full;
  if (shrink < 1) {
    try {
      bitmap = await createImageBitmap(full, {
        resizeWidth: Math.max(1, Math.round(widthPx * shrink)),
        resizeHeight: Math.max(1, Math.round(heightPx * shrink)),
        resizeQuality: "high",
      });
    } finally {
      full.close();
    }
  }
  return { image, texture: sampled(new Texture(bitmap)), bitmap, widthPx, heightPx };
}

function releasePicture(picture: UnderlayPicture | null): void {
  picture?.texture.dispose();
  picture?.bitmap.close();
}

class UnderlayPaint {
  private readonly blank = sampled(new DataTexture(new Uint8Array(4), 1, 1));
  private readonly map = texture(this.blank);
  private readonly corner = uniform(new Vector2());
  private readonly size = uniform(new Vector2(1, 1));
  private readonly opacity = uniform(0);
  private underlay: GroundUnderlay | null = null;
  private picture: UnderlayPicture | null = null;
  private decoding: Blob | null = null;
  private failed: Blob | null = null;
  private originX = 0;
  private originZ = 0;
  private maxTexels = UNDERLAY_MAX_TEXELS;
  private released = false;
  private decodeAttempts = 0;

  constructor(private readonly redraw: () => void) {}

  limit(gpuMaxTexels: number): void {
    const maxTexels = Math.min(UNDERLAY_MAX_TEXELS, gpuMaxTexels);
    if (!(maxTexels > 0) || maxTexels >= this.maxTexels) return;
    this.maxTexels = maxTexels;
    const image = this.underlay?.image ?? null;
    const picture = this.picture;
    const oversized =
      this.decoding !== null ||
      (picture !== null && Math.max(picture.bitmap.width, picture.bitmap.height) > maxTexels);
    if (image !== null && oversized && !this.released) this.decode(image);
  }

  release(): void {
    if (this.released) return;
    this.released = true;
    this.decoding = null;
    this.map.value = this.blank;
    releasePicture(this.picture);
    this.picture = null;
    this.blank.dispose();
    this.opacity.value = 0;
  }

  over(base: Node<"vec3">): Node<"vec3"> {
    const at = positionWorld.xz.sub(this.corner).div(this.size);
    const inside = step(0, at.x).mul(step(at.x, 1)).mul(step(0, at.y)).mul(step(at.y, 1));
    const picture = this.map.sample(at);
    return mix(base, picture.rgb, picture.a.mul(inside).mul(this.opacity));
  }

  show(underlay: GroundUnderlay | null, originX: number, originZ: number): void {
    if (this.released) return;
    this.underlay = underlay;
    this.originX = originX;
    this.originZ = originZ;
    const image = underlay?.image ?? null;
    if (image === null) {
      if (this.picture === null && this.decoding === null && this.failed === null) {
        return this.place();
      }
      this.decoding = null;
      this.failed = null;
      this.map.value = this.blank;
      releasePicture(this.picture);
      this.picture = null;
    } else if (image !== this.picture?.image && image !== this.decoding && image !== this.failed) {
      this.decode(image);
    }
    this.place();
  }

  private decode(image: Blob): void {
    this.decoding = image;
    this.failed = null;
    const attempt = ++this.decodeAttempts;
    decodedUnderlay(image, this.maxTexels).then(
      (picture) => {
        if (this.decoding !== image || attempt !== this.decodeAttempts) {
          releasePicture(picture);
          return;
        }
        if (Math.max(picture.bitmap.width, picture.bitmap.height) > this.maxTexels) {
          releasePicture(picture);
          this.decode(image);
          return;
        }
        this.decoding = null;
        releasePicture(this.picture);
        this.picture = picture;
        this.map.value = picture.texture;
        this.place();
        this.redraw();
      },
      () => {
        if (this.decoding !== image || attempt !== this.decodeAttempts) return;
        this.decoding = null;
        this.failed = image;
        this.underlay?.undrawn();
      },
    );
  }

  private place(): void {
    const { underlay, picture } = this;
    if (underlay === null || picture === null || picture.image !== underlay.image) {
      this.opacity.value = 0;
      return;
    }
    this.corner.value.set(underlay.cornerX - this.originX, underlay.cornerZ - this.originZ);
    this.size.value.set(
      picture.widthPx * underlay.lduPerPixel,
      picture.heightPx * underlay.lduPerPixel,
    );
    this.opacity.value = underlay.opacity;
  }
}

function unitSquareOutline(): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(UNIT_SQUARE_EDGES, 3));
  return geometry;
}

export class DisplayGround {
  private readonly roomShown = uniform(0);
  readonly backdrop: Node<"vec3"> = mix(
    mix(
      linearColor(HORIZON_COLOR),
      linearColor(ZENITH_COLOR),
      smoothstep(0, BACKDROP_BLEND_END, positionWorldDirection.y),
    ),
    linearColor(DISPLAY_ROOM_BACKDROP_SRGB),
    this.roomShown,
  );
  private readonly floor: Mesh;
  private readonly table: Mesh;
  private readonly extent: LineSegments;
  private readonly gridShown = uniform(1);
  private readonly planView = uniform(0);
  private readonly carriesPlanTables = uniform(0);
  readonly aim = new Float64Array(GROUND_AIM_FLOATS);
  private readonly fogRange = uniform(new Vector2(0, 1));
  private readonly topY = uniform(0);
  private readonly floorY = uniform(0);
  private readonly tableShown = uniform(0);
  private readonly tableCentre = uniform(new Vector2());
  private readonly tableHalf = uniform(new Vector2());
  private readonly skirt = uniform(new Color(SKIRT_COLOR));
  private settings: GroundSettings | null = null;
  private holding = false;
  private anchoredX = Number.NaN;
  private anchoredZ = Number.NaN;
  private readonly underlay: UnderlayPaint;

  constructor(
    parent: Object3D,
    private readonly farPlaneLdu: number,
    redraw: () => void,
  ) {
    this.underlay = new UnderlayPaint(redraw);
    const floorGeometry = new PlaneGeometry(1, 1);
    floorGeometry.rotateX(-Math.PI / 2);
    const floorMaterial = backgroundMaterial();
    floorMaterial.colorNode = this.fogged(
      mix(
        this.underlaid(FLOOR_COLOR),
        this.underlaid(DISPLAY_OUTSIDE_ROOM_SRGB),
        this.roomShown,
      ).mul(this.floorShade(positionWorld.xz)),
      positionWorld.distance(cameraPosition),
    );
    this.floor = hidden(parent, new Mesh(floorGeometry, floorMaterial), FLOOR_RENDER_ORDER);
    const tableMaterial = backgroundMaterial();
    tableMaterial.blending = CustomBlending;
    tableMaterial.colorNode = this.tableColor();
    this.table = hidden(
      parent,
      new Mesh(new BoxGeometry(1, 1, 1), tableMaterial),
      GROUND_RENDER_ORDER,
    );
    this.extent = hidden(
      parent,
      new LineSegments(
        unitSquareOutline(),
        new LineBasicNodeMaterial({ color: STAGE_EXTENT_COLOR, depthWrite: false }),
      ),
      STAGE_EXTENT_RENDER_ORDER,
    );
  }

  underlaid(baseSrgb: number, gridShown: Node<"float"> = float(0)): Node<"vec3"> {
    return gridded(baseSrgb, gridShown, this.underlay.over(linearColor(baseSrgb)));
  }

  underlaidTop(baseSrgb: number): Node<"vec3"> {
    return mix(
      linearColor(baseSrgb),
      this.underlaid(baseSrgb),
      step(UPWARD_NORMAL_Y, normalWorld.y),
    );
  }

  private fogged(color: Node<"vec3">, distance: Node<"float">): Node<"vec3"> {
    return mix(
      color,
      mix(linearColor(HORIZON_COLOR), linearColor(DISPLAY_ROOM_BACKDROP_SRGB), this.roomShown),
      smoothstep(this.fogRange.x, this.fogRange.y, distance),
    );
  }

  private floorShade(at: Node<"vec2">): Node<"float"> {
    const beyond = abs(at.sub(this.tableCentre)).sub(this.tableHalf);
    const reach = length(max(beyond, vec2(0, 0)));
    const shadow = float(1).sub(smoothstep(0, FLOOR_SHADOW_REACH_LDU, reach));
    return float(1).sub(shadow.mul(FLOOR_SHADOW).mul(this.tableShown));
  }

  private tableColor(): Node<"vec4"> {
    const alongEdge = mix(
      positionWorld.x,
      positionWorld.z,
      step(UPWARD_NORMAL_Y, abs(normalWorld.x)),
    );
    const pleat = sin(alongEdge.mul((2 * Math.PI * SKIRT_PLEATS_PER_CHUNK) / CHUNK_LDU))
      .mul(SKIRT_PLEAT_DEPTH)
      .add(1 - SKIRT_PLEAT_DEPTH);
    const belowTop = this.topY.sub(positionWorld.y);
    const inLip = float(1).sub(step(TABLE_TOP_THICKNESS_LDU, belowTop));
    const cloth = mix(this.skirt.mul(pleat), linearColor(TABLE_EDGE_COLOR), inLip);
    const shown = float(1).sub(
      smoothstep(TABLE_TOP_THICKNESS_LDU + SKIRT_APRON_LDU, SKIRT_SHOWN_LDU, belowTop),
    );
    const side = vec4(cloth.mul(faceShade()), shown.mul(float(1).sub(this.carriesPlanTables)));
    const stageGrid = this.gridShown.mul(this.gridFade());
    const top = vec4(
      mix(
        this.underlaid(TABLE_TOP_COLOR, stageGrid),
        this.underlaid(PLAN_GROUND_SRGB, stageGrid),
        this.planView,
      ),
      1,
    );
    const upward = step(UPWARD_NORMAL_Y, normalWorld.y);
    const downward = step(UPWARD_NORMAL_Y, normalWorld.y.negate());
    return mix(mix(side, top, upward), vec4(linearColor(TABLE_UNDERSIDE_COLOR), 1), downward);
  }

  beyondStage(): Node<"float"> {
    const beyond = abs(positionWorld.xz.sub(this.tableCentre)).sub(this.tableHalf);
    return step(float(0), max(beyond.x, beyond.y)).mul(this.tableShown);
  }

  private gridFade(): Node<"float"> {
    return mix(float(1), float(CARRIED_STAGE_GRID), this.carriesPlanTables);
  }

  planTableTop(tableSrgb: number): Node<"vec3"> {
    return this.underlaid(tableSrgb, this.gridShown);
  }

  planTableShadow(): Node<"vec3"> {
    return mix(linearColor(TABLE_TOP_COLOR), linearColor(PLAN_GROUND_SRGB), this.planView).mul(
      PLAN_TABLE_SHADOW_SHARE,
    );
  }

  carryPlanTables(carries: boolean): void {
    this.carriesPlanTables.value = carries ? 1 : 0;
  }

  configure(settings: GroundSettings | null): void {
    this.settings = settings;
    this.floor.visible = settings !== null;
    this.table.visible = settings !== null && settings.table !== null;
    this.tableShown.value = this.table.visible ? 1 : 0;
    this.extent.visible = this.table.visible && this.holding;
    this.anchoredX = Number.NaN;
    this.skirt.value.setHex(settings?.skirtSrgb ?? SKIRT_COLOR);
    if (!settings) return;
    this.topY.value = settings.topYLdu;
    this.floorY.value = settings.floorYLdu;
    this.gridShown.value = settings.grid ? 1 : 0;
  }

  showRoom(shown: boolean): void {
    this.roomShown.value = shown ? 1 : 0;
  }

  extentSample(): LineSegments {
    return new LineSegments(this.extent.geometry, this.extent.material);
  }

  showExtent(holding: boolean): boolean {
    this.holding = holding;
    const shown = this.table.visible && holding;
    if (shown === this.extent.visible) return false;
    this.extent.visible = shown;
    return true;
  }

  limitUnderlay(gpuMaxTexels: number): void {
    this.underlay.limit(gpuMaxTexels);
  }

  releaseUnderlay(): void {
    this.underlay.release();
  }

  anchor(originX: number, originZ: number): void {
    this.underlay.show(this.settings?.underlay ?? null, originX, originZ);
    if (originX === this.anchoredX && originZ === this.anchoredZ) return;
    this.anchoredX = originX;
    this.anchoredZ = originZ;
    const table = this.settings?.table;
    if (!this.settings || !table) return;
    this.placeTable(table, this.settings, originX, originZ);
  }

  private placeTable(
    table: GroundRect,
    settings: GroundSettings,
    originX: number,
    originZ: number,
  ): void {
    const centreX = (table.minX + table.maxX) / 2 - originX;
    const centreZ = (table.minZ + table.maxZ) / 2 - originZ;
    const width = table.maxX - table.minX;
    const depth = table.maxZ - table.minZ;
    const bottomY = Math.min(
      Math.max(settings.topYLdu - SKIRT_SHOWN_LDU, settings.floorYLdu + SKIRT_CLEARANCE_LDU),
      settings.topYLdu,
    );
    const mesh = this.table;
    mesh.position.set(centreX, (settings.topYLdu + bottomY) / 2, centreZ);
    mesh.scale.set(width, settings.topYLdu - bottomY, depth);
    mesh.updateMatrix();
    mesh.updateMatrixWorld(true);
    const extent = this.extent;
    extent.position.set(centreX, settings.topYLdu + STAGE_EXTENT_LIFT_LDU, centreZ);
    extent.scale.set(width, 1, depth);
    extent.updateMatrix();
    extent.updateMatrixWorld(true);
    this.tableCentre.value.set(centreX, centreZ);
    this.tableHalf.value.set(width / 2, depth / 2);
  }

  followPerspective(): void {
    const aim = this.aim;
    const eyeDistanceLdu = aim[GROUND_EYE_DISTANCE] ?? 0;
    const settings = this.settings;
    const tableDepth = settings ? settings.topYLdu - settings.floorYLdu : 0;
    const fogEnd = Math.min(
      eyeDistanceLdu * FOG_END_EYE_DISTANCES + tableDepth * FOG_END_TABLE_DEPTHS,
      this.farPlaneLdu * FOG_SHARE_OF_FAR_PLANE,
    );
    const fogRange = this.fogRange.value;
    fogRange.x = Math.min(eyeDistanceLdu * FOG_START_EYE_DISTANCES + tableDepth, fogEnd);
    fogRange.y = fogEnd;
    this.planView.value = 0;
    aim[GROUND_REACH] = fogEnd + eyeDistanceLdu;
    this.placeFloor();
  }

  followOrthographic(): void {
    const aim = this.aim;
    const halfWidthLdu = aim[GROUND_HALF_WIDTH] ?? 0;
    const halfHeightLdu = aim[GROUND_HALF_HEIGHT] ?? 0;
    const fogRange = this.fogRange.value;
    fogRange.x = this.farPlaneLdu * NO_FOG_FAR_PLANES;
    fogRange.y = this.farPlaneLdu * (NO_FOG_FAR_PLANES + 1);
    this.planView.value = 1;
    aim[GROUND_REACH] =
      Math.sqrt(halfWidthLdu * halfWidthLdu + halfHeightLdu * halfHeightLdu) *
      ORTHOGRAPHIC_REACH_MARGIN;
    this.placeFloor();
  }

  private placeFloor(): void {
    const aim = this.aim;
    const reachLdu = aim[GROUND_REACH] ?? 0;
    const mesh = this.floor;
    mesh.position.x = aim[GROUND_CENTRE_X] ?? 0;
    mesh.position.y = this.settings?.floorYLdu ?? 0;
    mesh.position.z = aim[GROUND_CENTRE_Z] ?? 0;
    mesh.scale.x = 2 * reachLdu;
    mesh.scale.y = 1;
    mesh.scale.z = 2 * reachLdu;
    mesh.updateMatrix();
    mesh.updateMatrixWorld(true);
  }
}
