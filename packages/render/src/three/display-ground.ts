import { BRICK_LDU, CHUNK_LDU, CHUNK_STUDS, PLATE_LDU, STUD_LDU } from "@brr/math";
import {
  BackSide,
  BoxGeometry,
  BufferGeometry,
  Color,
  CustomBlending,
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
  sin,
  smoothstep,
  step,
  uniform,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import {
  DEFAULT_SKIRT_SRGB,
  GUIDE_GRID_STUDS,
  type GroundRect,
  type GroundSettings,
} from "../scene-backend.ts";
import {
  FLOOR_RENDER_ORDER,
  GROUND_RENDER_ORDER,
  ROOM_WALL_RENDER_ORDER,
  STAGE_EXTENT_RENDER_ORDER,
} from "./render-orders.ts";

const TABLE_TOP_COLOR = 0x2e3b52;
const TABLE_EDGE_COLOR = 0x8a96a8;
const SKIRT_COLOR = DEFAULT_SKIRT_SRGB;
const TABLE_UNDERSIDE_COLOR = 0x10141c;
const FLOOR_COLOR = 0xbfbab0;
const HORIZON_COLOR = 0xdfe3e8;
const ZENITH_COLOR = 0xf5f7f9;
const STAGE_EXTENT_COLOR = 0x00b8ff;
const OUTSIDE_ROOM_COLOR = 0x8f8a80;
const ROOM_WALL_COLOR = 0xe4ddd0;
const ROOM_WALL_TOP_COLOR = 0xf4f1ea;
const ROOM_EDGE_COLOR = 0x4a443c;
const ROOM_WALL_HEIGHT_LDU = 7_500;
const ROOM_SLOTS = 8;
const NO_ROOM_HALF = -1;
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

interface RoomEdge {
  readonly ax: number;
  readonly az: number;
  readonly bx: number;
  readonly bz: number;
}

function boundsOf(rooms: ReadonlyArray<GroundRect>): GroundRect {
  return {
    minX: Math.min(...rooms.map((room) => room.minX)),
    minZ: Math.min(...rooms.map((room) => room.minZ)),
    maxX: Math.max(...rooms.map((room) => room.maxX)),
    maxZ: Math.max(...rooms.map((room) => room.maxZ)),
  };
}

function insideRooms(rooms: ReadonlyArray<GroundRect>, x: number, z: number): boolean {
  return rooms.some((room) => x > room.minX && x < room.maxX && z > room.minZ && z < room.maxZ);
}

function outerEdges(rooms: ReadonlyArray<GroundRect>): RoomEdge[] {
  const xs = [...new Set(rooms.flatMap((room) => [room.minX, room.maxX]))].toSorted(
    (a, b) => a - b,
  );
  const zs = [...new Set(rooms.flatMap((room) => [room.minZ, room.maxZ]))].toSorted(
    (a, b) => a - b,
  );
  const edges: RoomEdge[] = [];
  for (let i = 0; i + 1 < xs.length; i++) {
    const x0 = xs[i] ?? 0;
    const x1 = xs[i + 1] ?? 0;
    const mx = (x0 + x1) / 2;
    for (let j = 0; j < zs.length; j++) {
      const z = zs[j] ?? 0;
      const below = j > 0 && insideRooms(rooms, mx, ((zs[j - 1] ?? 0) + z) / 2);
      const above = j + 1 < zs.length && insideRooms(rooms, mx, (z + (zs[j + 1] ?? 0)) / 2);
      if (below && !above) edges.push({ ax: x0, az: z, bx: x1, bz: z });
      if (above && !below) edges.push({ ax: x1, az: z, bx: x0, bz: z });
    }
  }
  for (let j = 0; j + 1 < zs.length; j++) {
    const z0 = zs[j] ?? 0;
    const z1 = zs[j + 1] ?? 0;
    const mz = (z0 + z1) / 2;
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i] ?? 0;
      const left = i > 0 && insideRooms(rooms, ((xs[i - 1] ?? 0) + x) / 2, mz);
      const right = i + 1 < xs.length && insideRooms(rooms, (x + (xs[i + 1] ?? 0)) / 2, mz);
      if (left && !right) edges.push({ ax: x, az: z1, bx: x, bz: z0 });
      if (right && !left) edges.push({ ax: x, az: z0, bx: x, bz: z1 });
    }
  }
  return edges;
}

export class DisplayGround {
  private readonly backdropRoom = uniform(0);
  readonly backdrop: Node<"vec3"> = mix(
    mix(
      linearRgb(HORIZON_COLOR),
      linearRgb(ZENITH_COLOR),
      smoothstep(0, BACKDROP_BLEND_END, positionWorldDirection.y),
    ),
    linearRgb(ROOM_WALL_TOP_COLOR),
    this.backdropRoom,
  );
  private readonly floor: Mesh;
  private readonly table: Mesh;
  private readonly extent: LineSegments;
  private readonly gridShown = uniform(1);
  private readonly floorGridShown = uniform(0);
  readonly aim = new Float64Array(GROUND_AIM_FLOATS);
  private readonly fogRange = uniform(new Vector2(0, 1));
  private readonly topY = uniform(0);
  private readonly floorY = uniform(0);
  private readonly tableShown = uniform(0);
  private readonly tableCentre = uniform(new Vector2());
  private readonly tableHalf = uniform(new Vector2());
  private readonly skirt = uniform(new Color(SKIRT_COLOR));
  private readonly roomShown = uniform(0);
  private readonly roomCentres = Array.from({ length: ROOM_SLOTS }, () => uniform(new Vector2()));
  private readonly roomHalves = Array.from({ length: ROOM_SLOTS }, () =>
    uniform(new Vector2(NO_ROOM_HALF, NO_ROOM_HALF)),
  );
  private readonly walls: Mesh;
  private readonly roomEdges: LineSegments;
  private perspective = true;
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
      this.roomFloor(gridded(FLOOR_COLOR, this.floorGridShown)).mul(
        this.floorShade(positionWorld.xz),
      ),
      positionWorld.distance(cameraPosition),
    );
    this.floor = hidden(parent, new Mesh(floorGeometry, floorMaterial), FLOOR_RENDER_ORDER);
    const wallMaterial = backgroundMaterial();
    wallMaterial.side = BackSide;
    wallMaterial.colorNode = this.fogged(
      mix(
        linearRgb(ROOM_WALL_COLOR),
        linearRgb(ROOM_WALL_TOP_COLOR),
        smoothstep(0, ROOM_WALL_HEIGHT_LDU, positionWorld.y.sub(this.floorY)),
      ).mul(faceShade()),
      positionWorld.distance(cameraPosition),
    );
    this.walls = hidden(
      parent,
      new Mesh(new BufferGeometry(), wallMaterial),
      ROOM_WALL_RENDER_ORDER,
    );
    this.roomEdges = hidden(
      parent,
      new LineSegments(
        new BufferGeometry(),
        new LineBasicNodeMaterial({ color: ROOM_EDGE_COLOR, depthWrite: false }),
      ),
      GROUND_RENDER_ORDER,
    );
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

  private fogged(color: Node<"vec3">, distance: Node<"float">): Node<"vec3"> {
    return mix(
      color,
      linearRgb(HORIZON_COLOR),
      smoothstep(this.fogRange.x, this.fogRange.y, distance),
    );
  }

  private roomFloor(hall: Node<"vec3">): Node<"vec3"> {
    const at = positionWorld.xz;
    let inside: Node<"float"> = float(0);
    for (let slot = 0; slot < ROOM_SLOTS; slot++) {
      const centre = this.roomCentres[slot];
      const half = this.roomHalves[slot];
      if (!centre || !half) continue;
      const beyond = abs(at.sub(centre)).sub(half);
      inside = max(inside, float(1).sub(step(0, max(beyond.x, beyond.y))));
    }
    const outside = this.roomShown.mul(float(1).sub(inside));
    return mix(hall, linearRgb(OUTSIDE_ROOM_COLOR), outside);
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
    const cloth = mix(this.skirt.mul(pleat), linearRgb(TABLE_EDGE_COLOR), inLip);
    const shown = float(1).sub(
      smoothstep(TABLE_TOP_THICKNESS_LDU + SKIRT_APRON_LDU, SKIRT_SHOWN_LDU, belowTop),
    );
    const side = vec4(cloth.mul(faceShade()), shown);
    const top = vec4(gridded(TABLE_TOP_COLOR, this.gridShown), 1);
    const upward = step(UPWARD_NORMAL_Y, normalWorld.y);
    const downward = step(UPWARD_NORMAL_Y, normalWorld.y.negate());
    return mix(mix(side, top, upward), vec4(linearRgb(TABLE_UNDERSIDE_COLOR), 1), downward);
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
    const rooms = settings?.rooms ?? [];
    const roomed = settings !== null && rooms.length > 0;
    this.roomShown.value = roomed ? 1 : 0;
    this.backdropRoom.value = roomed ? 1 : 0;
    this.walls.visible = roomed && this.perspective;
    this.roomEdges.visible = roomed;
    this.skirt.value.setHex(settings?.skirtSrgb ?? SKIRT_COLOR);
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
    const settings = this.settings;
    if (!settings) return;
    this.placeRooms(settings.rooms ?? [], settings, originX, originZ);
    const table = settings.table;
    if (!table) return;
    this.placeTable(table, settings, originX, originZ);
  }

  private placeRooms(
    rooms: ReadonlyArray<GroundRect>,
    settings: GroundSettings,
    originX: number,
    originZ: number,
  ): void {
    const used = rooms.length > ROOM_SLOTS ? [boundsOf(rooms)] : rooms;
    for (let slot = 0; slot < ROOM_SLOTS; slot++) {
      const room = used[slot];
      const centre = this.roomCentres[slot];
      const half = this.roomHalves[slot];
      if (!centre || !half) continue;
      if (!room) {
        half.value.set(NO_ROOM_HALF, NO_ROOM_HALF);
        continue;
      }
      centre.value.set(
        (room.minX + room.maxX) / 2 - originX,
        (room.minZ + room.maxZ) / 2 - originZ,
      );
      half.value.set((room.maxX - room.minX) / 2, (room.maxZ - room.minZ) / 2);
    }
    const floorY = settings.floorYLdu;
    const topY = floorY + ROOM_WALL_HEIGHT_LDU;
    const wall: number[] = [];
    const edge: number[] = [];
    for (const segment of outerEdges(used)) {
      const ax = segment.ax - originX;
      const az = segment.az - originZ;
      const bx = segment.bx - originX;
      const bz = segment.bz - originZ;
      edge.push(ax, floorY + STAGE_EXTENT_LIFT_LDU, az, bx, floorY + STAGE_EXTENT_LIFT_LDU, bz);
      wall.push(
        ax,
        floorY,
        az,
        bx,
        floorY,
        bz,
        bx,
        topY,
        bz,
        ax,
        floorY,
        az,
        bx,
        topY,
        bz,
        ax,
        topY,
        az,
      );
    }
    this.walls.geometry.dispose();
    const wallGeometry = new BufferGeometry();
    wallGeometry.setAttribute("position", new Float32BufferAttribute(wall, 3));
    wallGeometry.computeVertexNormals();
    this.walls.geometry = wallGeometry;
    this.roomEdges.geometry.dispose();
    const edgeGeometry = new BufferGeometry();
    edgeGeometry.setAttribute("position", new Float32BufferAttribute(edge, 3));
    this.roomEdges.geometry = edgeGeometry;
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
    this.perspective = true;
    this.walls.visible = this.roomEdges.visible;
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
    this.floorGridShown.value = 0;
    aim[GROUND_REACH] = fogEnd + eyeDistanceLdu;
    this.placeFloor();
  }

  followOrthographic(): void {
    this.perspective = false;
    this.walls.visible = false;
    const aim = this.aim;
    const halfWidthLdu = aim[GROUND_HALF_WIDTH] ?? 0;
    const halfHeightLdu = aim[GROUND_HALF_HEIGHT] ?? 0;
    const fogRange = this.fogRange.value;
    fogRange.x = this.farPlaneLdu * NO_FOG_FAR_PLANES;
    fogRange.y = this.farPlaneLdu * (NO_FOG_FAR_PLANES + 1);
    this.floorGridShown.value = this.gridShown.value;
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
