import { BRICK_LDU, CHUNK_LDU, CHUNK_STUDS, PLATE_LDU, STUD_LDU } from "@brr/math";
import {
  BoxGeometry,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  FrontSide,
  LineBasicNodeMaterial,
  LineSegments,
  Mesh,
  MeshBasicNodeMaterial,
  PlaneGeometry,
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
  select,
  sin,
  smoothstep,
  step,
  uniform,
  vec2,
  vec3,
} from "three/tsl";
import { GUIDE_GRID_STUDS, type GroundRect, type GroundSettings } from "../scene-backend.ts";
import {
  FLOOR_RENDER_ORDER,
  GROUND_RENDER_ORDER,
  STAGE_EXTENT_RENDER_ORDER,
} from "./render-orders.ts";

const TABLE_TOP_COLOR = 0x2e3b52;
const TABLE_EDGE_COLOR = 0x8a96a8;
const SKIRT_COLOR = 0x3e485a;
const TABLE_UNDERSIDE_COLOR = 0x10141c;
const FLOOR_COLOR = 0xbfbab0;
const HORIZON_COLOR = 0xdfe3e8;
const ZENITH_COLOR = 0xf5f7f9;
const STAGE_EXTENT_COLOR = 0x00b8ff;
const PLAN_TABLE_TINT = 0.45;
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
const LEAST_DOWNWARD_RAY = 1e-4;
const UPWARD_NORMAL_Y = 0.5;
const DARK_SURFACE_LUMINANCE = 0.12;
const LINE_SOFTNESS_PX = 0.5;
const VANISHED_SPACING_PX = 4;
const FULL_SPACING_PX = 18;
const LEAST_LDU_PER_PX = 1e-6;
const FOG_START_EYE_DISTANCES = 2.5;
const FOG_END_EYE_DISTANCES = 9;
const FOG_END_TABLE_DEPTHS = 3;
const FOG_SHARE_OF_FAR_PLANE = 0.8;
const NO_FOG_FAR_PLANES = 4;
const ORTHOGRAPHIC_REACH_MARGIN = 1.25;
const LUMINANCE_R = 0.2126;
const LUMINANCE_G = 0.7152;
const LUMINANCE_B = 0.0722;
const UNIT_SQUARE_EDGES = [
  -0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 0, 0.5, -0.5, 0, 0.5, -0.5, 0, 0.5,
  -0.5, 0, -0.5,
];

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

function linearRgb(srgb: number): Node<"vec3"> {
  const color = new Color(srgb);
  return vec3(color.r, color.g, color.b);
}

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

function gridded(baseSrgb: number, shown: Node<"float">): Node<"vec3"> {
  const lduPerPx = max(fwidth(positionWorld.xz), vec2(LEAST_LDU_PER_PX, LEAST_LDU_PER_PX));
  const pxPerLdu = float(1).div(lduPerPx);
  let color = linearRgb(baseSrgb);
  for (const level of linesFor(baseSrgb)) {
    const alpha = lineCoverage(level, pxPerLdu).mul(level.opacity).mul(shown);
    color = mix(color, linearRgb(level.color), alpha);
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

function unitSquareOutline(): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(UNIT_SQUARE_EDGES, 3));
  return geometry;
}

export class DisplayGround {
  readonly backdrop: Node<"vec3"> = mix(
    linearRgb(HORIZON_COLOR),
    linearRgb(ZENITH_COLOR),
    smoothstep(0, BACKDROP_BLEND_END, positionWorldDirection.y),
  );
  private readonly floor: Mesh;
  private readonly table: Mesh;
  private readonly extent: LineSegments;
  private readonly gridShown = uniform(1);
  private readonly floorGridShown = uniform(0);
  private readonly fogStart = uniform(0);
  private readonly fogEnd = uniform(1);
  private readonly topY = uniform(0);
  private readonly floorY = uniform(0);
  private readonly tableShown = uniform(0);
  private readonly tableCentre = uniform(new Vector2());
  private readonly tableHalf = uniform(new Vector2());
  private settings: GroundSettings | null = null;
  private holding = false;
  private anchoredX = Number.NaN;
  private anchoredZ = Number.NaN;

  constructor(
    parent: Object3D,
    private readonly farPlaneLdu: number,
  ) {
    const floorGeometry = new PlaneGeometry(1, 1);
    floorGeometry.rotateX(-Math.PI / 2);
    const floorMaterial = backgroundMaterial();
    floorMaterial.colorNode = this.fogged(
      gridded(FLOOR_COLOR, this.floorGridShown).mul(this.floorShade(positionWorld.xz)),
      positionWorld.distance(cameraPosition),
    );
    this.floor = hidden(parent, new Mesh(floorGeometry, floorMaterial), FLOOR_RENDER_ORDER);
    const tableMaterial = backgroundMaterial();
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

  private fogged(color: Node<"vec3">, distance: Node<"float">): Node<"vec3"> {
    return mix(color, linearRgb(HORIZON_COLOR), smoothstep(this.fogStart, this.fogEnd, distance));
  }

  private floorShade(at: Node<"vec2">): Node<"float"> {
    const beyond = abs(at.sub(this.tableCentre)).sub(this.tableHalf);
    const reach = length(max(beyond, vec2(0, 0)));
    const shadow = float(1).sub(smoothstep(0, FLOOR_SHADOW_REACH_LDU, reach));
    return float(1).sub(shadow.mul(FLOOR_SHADOW).mul(this.tableShown));
  }

  private floorBehind(): Node<"vec3"> {
    const toFragment = positionWorld.sub(cameraPosition);
    const downward = max(toFragment.y.negate(), LEAST_DOWNWARD_RAY);
    const reach = cameraPosition.y.sub(this.floorY).div(downward);
    const onFloor = cameraPosition.add(toFragment.mul(reach));
    const floor = this.fogged(
      linearRgb(FLOOR_COLOR).mul(this.floorShade(onFloor.xz)),
      length(toFragment.mul(reach)),
    );
    return select(toFragment.y.lessThan(0), floor, linearRgb(HORIZON_COLOR));
  }

  private tableColor(): Node<"vec3"> {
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
    const cloth = mix(linearRgb(SKIRT_COLOR).mul(pleat), linearRgb(TABLE_EDGE_COLOR), inLip);
    const faded = smoothstep(TABLE_TOP_THICKNESS_LDU + SKIRT_APRON_LDU, SKIRT_SHOWN_LDU, belowTop);
    const side = mix(cloth.mul(faceShade()), this.floorBehind(), faded);
    const top = gridded(TABLE_TOP_COLOR, this.gridShown);
    const upward = step(UPWARD_NORMAL_Y, normalWorld.y);
    const downward = step(UPWARD_NORMAL_Y, normalWorld.y.negate());
    return mix(mix(side, top, upward), linearRgb(TABLE_UNDERSIDE_COLOR), downward);
  }

  beyondStage(): Node<"float"> {
    const beyond = abs(positionWorld.xz.sub(this.tableCentre)).sub(this.tableHalf);
    return step(float(0), max(beyond.x, beyond.y)).mul(this.tableShown);
  }

  planTableTop(tableSrgb: number): Node<"vec3"> {
    const onStage = new Color(TABLE_TOP_COLOR).lerp(new Color(tableSrgb), PLAN_TABLE_TINT);
    return gridded(onStage.getHex(), this.gridShown);
  }

  configure(settings: GroundSettings | null): void {
    this.settings = settings;
    this.floor.visible = settings !== null;
    this.table.visible = settings !== null && settings.table !== null;
    this.tableShown.value = this.table.visible ? 1 : 0;
    this.extent.visible = this.table.visible && this.holding;
    this.anchoredX = Number.NaN;
    if (!settings) return;
    this.topY.value = settings.topYLdu;
    this.floorY.value = settings.floorYLdu;
    this.gridShown.value = settings.grid ? 1 : 0;
  }

  showExtent(holding: boolean): void {
    this.holding = holding;
    this.extent.visible = this.table.visible && holding;
  }

  anchor(originX: number, originZ: number): void {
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

  followPerspective(centreX: number, centreZ: number, eyeDistanceLdu: number): void {
    const tableDepth = this.tableDepth();
    const fogEnd = Math.min(
      eyeDistanceLdu * FOG_END_EYE_DISTANCES + tableDepth * FOG_END_TABLE_DEPTHS,
      this.farPlaneLdu * FOG_SHARE_OF_FAR_PLANE,
    );
    this.fogStart.value = Math.min(eyeDistanceLdu * FOG_START_EYE_DISTANCES + tableDepth, fogEnd);
    this.fogEnd.value = fogEnd;
    this.floorGridShown.value = 0;
    this.placeFloor(centreX, centreZ, fogEnd + eyeDistanceLdu);
  }

  followOrthographic(
    centreX: number,
    centreZ: number,
    halfWidthLdu: number,
    halfHeightLdu: number,
  ): void {
    this.fogStart.value = this.farPlaneLdu * NO_FOG_FAR_PLANES;
    this.fogEnd.value = this.farPlaneLdu * (NO_FOG_FAR_PLANES + 1);
    this.floorGridShown.value = this.gridShown.value;
    this.placeFloor(
      centreX,
      centreZ,
      Math.hypot(halfWidthLdu, halfHeightLdu) * ORTHOGRAPHIC_REACH_MARGIN,
    );
  }

  private tableDepth(): number {
    const settings = this.settings;
    return settings ? settings.topYLdu - settings.floorYLdu : 0;
  }

  private placeFloor(centreX: number, centreZ: number, reachLdu: number): void {
    const mesh = this.floor;
    mesh.position.set(centreX, this.settings?.floorYLdu ?? 0, centreZ);
    mesh.scale.set(2 * reachLdu, 1, 2 * reachLdu);
    mesh.updateMatrix();
    mesh.updateMatrixWorld(true);
  }
}
