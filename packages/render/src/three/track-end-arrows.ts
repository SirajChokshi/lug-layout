import { attribute, positionLocal, select, vec3 } from "three/tsl";
import {
  Box3,
  BoxGeometry,
  Color,
  ConeGeometry,
  Euler,
  Float32BufferAttribute,
  Group,
  InstancedBufferGeometry,
  InterleavedBufferAttribute,
  Matrix3,
  Matrix4,
  Mesh,
  Quaternion,
  Sphere,
  TorusGeometry,
  Uint32BufferAttribute,
  Vector3,
  type BufferGeometry,
  type Camera,
  type Node,
} from "three/webgpu";
import {
  CUE_END_GAP_SRGB,
  CUE_END_JOINABLE_SRGB,
  CUE_END_OPEN_SRGB,
  CUE_END_TARGET_SRGB,
  CUE_INK_SRGB,
} from "../design-tokens.ts";
import type { TrackEndKind, TrackEndMarker } from "../scene-backend.ts";
import { MATRIX4_FLOATS } from "./instance-page.ts";
import {
  addSlotAttributes,
  OVERLAY_SLOT_FLOATS,
  OverlaySlotMaterial,
  SlotBuffer,
  writeSlotColor,
  writeSlotMatrices,
  XYZ_FLOATS,
} from "./overlay-slots.ts";
import { ProjectedTransparentOrder } from "./projected-transparent-order.ts";
import { TRACK_END_GROUP_ORDER, TRACK_END_RENDER_ORDER } from "./render-orders.ts";

export const TRACK_END_ARROW_LENGTH_LDU = 30;

export type TrackEndScale = (marker: TrackEndMarker, out: Float64Array) => void;

const TRACK_END_COLORS: Readonly<Record<TrackEndKind, number>> = {
  open: CUE_END_OPEN_SRGB,
  gap: CUE_END_GAP_SRGB,
  target: CUE_END_TARGET_SRGB,
  joinable: CUE_END_JOINABLE_SRGB,
};
const ARROW_RADIUS_LDU = 16;
const ARROW_LIFT_LDU = 44;
const ARROW_SEGMENTS = 12;
const CHEVRON_GAP_LDU = 4;
const CHEVRON_STEP_LDU = TRACK_END_ARROW_LENGTH_LDU + CHEVRON_GAP_LDU;
const RING_RADIUS_LDU = 13;
const RING_TUBE_LDU = 4;
const RING_RADIAL_SEGMENTS = 6;
const RING_TUBULAR_SEGMENTS = 20;
const CROSS_ARM_LDU = 36;
const CROSS_BAR_LDU = 8;
const POST_WIDTH_LDU = 8;
const POST_HEIGHT_LDU = 96;
const RIM_LDU = 2.5;
const RIM_ORDER_STEP = 1 / 64;

export const TRACK_END_HEAD_SHAPES = ["arrow", "double-arrow", "ring", "cross"] as const;
type TrackEndHeadShape = (typeof TRACK_END_HEAD_SHAPES)[number];
const TRACK_END_HEADS: Readonly<Record<TrackEndKind, TrackEndHeadShape>> = {
  open: "arrow",
  target: "double-arrow",
  joinable: "ring",
  gap: "cross",
};

const POST = TRACK_END_HEAD_SHAPES.length;
const HEAD_SLOT = 0;
const POST_SLOT = 1;
const PARTS_PER_ARROW: ArrowTemplate["partSpheres"]["length"] = 2;
const SLOT_PART_OFFSET = OVERLAY_SLOT_FLOATS;
const ARROW_SLOT_FLOATS = SLOT_PART_OFFSET + 1;

const ENDS_GROUP_WORLD = new Matrix4();
const NATURAL_SIZE_SCALE = 1;
const PART_LOCAL = new Matrix4();
const TURN_FLOATS = 9;

function writeNormalMatrix(world: Matrix4, normal: Matrix3): void {
  const me = world.elements;
  const n11 = me[0] ?? 0;
  const n21 = me[1] ?? 0;
  const n31 = me[2] ?? 0;
  const n12 = me[4] ?? 0;
  const n22 = me[5] ?? 0;
  const n32 = me[6] ?? 0;
  const n13 = me[8] ?? 0;
  const n23 = me[9] ?? 0;
  const n33 = me[10] ?? 0;
  const t11 = n33 * n22 - n32 * n23;
  const t12 = n32 * n13 - n33 * n12;
  const t13 = n23 * n12 - n22 * n13;
  const det = n11 * t11 + n21 * t12 + n31 * t13;
  const te = normal.elements;
  if (det === 0) {
    te.fill(0);
    return;
  }
  const detInv = 1 / det;
  te[0] = t11 * detInv;
  te[1] = t12 * detInv;
  te[2] = t13 * detInv;
  te[3] = (n31 * n23 - n33 * n21) * detInv;
  te[4] = (n33 * n11 - n31 * n13) * detInv;
  te[5] = (n21 * n13 - n23 * n11) * detInv;
  te[6] = (n32 * n21 - n31 * n22) * detInv;
  te[7] = (n31 * n12 - n32 * n11) * detInv;
  te[8] = (n22 * n11 - n21 * n12) * detInv;
}

const VERTEX_PART = "vertexPart";
const VERTEX_RIM = "vertexRim";
const SLOT_PART = "slotPart";

type RimRule = "faces" | "corners";

interface ShapedPiece {
  readonly geometry: BufferGeometry;
  readonly rim: Float32Array;
  readonly part: number;
}

interface ArrowTemplate {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly rims: Float32Array;
  readonly vertexParts: Float32Array;
  readonly indices: Uint32Array;
  readonly partSpheres: readonly [Sphere, Sphere];
  readonly headPlanExtents: Float64Array;
}

function shaped(
  geometry: BufferGeometry,
  rule: RimRule,
  place: Matrix4,
  part: number,
): ShapedPiece {
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  const rim = new Float32Array(position.count * XYZ_FLOATS);
  const turn = new Matrix3().setFromMatrix4(place);
  const offset = new Vector3();
  for (let v = 0; v < position.count; v++) {
    if (rule === "corners") {
      offset.set(
        Math.sign(position.getX(v)),
        Math.sign(position.getY(v)),
        Math.sign(position.getZ(v)),
      );
    } else {
      offset.set(normal.getX(v), normal.getY(v), normal.getZ(v));
    }
    offset
      .multiplyScalar(RIM_LDU)
      .applyMatrix3(turn)
      .toArray(rim, v * XYZ_FLOATS);
  }
  geometry.applyMatrix4(place);
  return { geometry, rim, part };
}

function placed(turnY: number, turnZ: number, x: number, y: number): Matrix4 {
  const rotation = new Matrix4().makeRotationY(turnY).multiply(new Matrix4().makeRotationZ(turnZ));
  return new Matrix4().makeTranslation(x, y, 0).multiply(rotation);
}

function cone(tailX: number, part: number): ShapedPiece {
  const geometry = new ConeGeometry(ARROW_RADIUS_LDU, TRACK_END_ARROW_LENGTH_LDU, ARROW_SEGMENTS);
  return shaped(
    geometry,
    "faces",
    placed(0, -Math.PI / 2, tailX + TRACK_END_ARROW_LENGTH_LDU / 2, ARROW_LIFT_LDU),
    part,
  );
}

function ring(part: number): ShapedPiece {
  const geometry = new TorusGeometry(
    RING_RADIUS_LDU,
    RING_TUBE_LDU,
    RING_RADIAL_SEGMENTS,
    RING_TUBULAR_SEGMENTS,
  );
  const lay = new Matrix4()
    .makeTranslation(TRACK_END_ARROW_LENGTH_LDU / 2, ARROW_LIFT_LDU, 0)
    .multiply(new Matrix4().makeRotationX(Math.PI / 2));
  return shaped(geometry, "faces", lay, part);
}

function crossArm(turn: number, part: number): ShapedPiece {
  const geometry = new BoxGeometry(CROSS_ARM_LDU, CROSS_BAR_LDU, CROSS_BAR_LDU);
  return shaped(
    geometry,
    "corners",
    placed(turn, 0, TRACK_END_ARROW_LENGTH_LDU / 2, ARROW_LIFT_LDU),
    part,
  );
}

function headPieces(shape: TrackEndHeadShape, part: number): ReadonlyArray<ShapedPiece> {
  switch (shape) {
    case "arrow":
      return [cone(0, part)];
    case "double-arrow":
      return [cone(0, part), cone(CHEVRON_STEP_LDU, part)];
    case "ring":
      return [ring(part)];
    case "cross":
      return [crossArm(Math.PI / 4, part), crossArm(-Math.PI / 4, part)];
    default: {
      const unhandled: never = shape;
      throw new Error(`unhandled track-end head ${String(unhandled)}`);
    }
  }
}

function post(): ShapedPiece {
  const geometry = new BoxGeometry(POST_WIDTH_LDU, POST_HEIGHT_LDU, POST_WIDTH_LDU);
  return shaped(
    geometry,
    "corners",
    new Matrix4().makeTranslation(0, POST_HEIGHT_LDU / 2, 0),
    POST,
  );
}

function indicesOf(geometry: BufferGeometry): ArrayLike<number> {
  const index = geometry.index;
  if (!index) throw new Error("an arrow part has no index");
  return index.array;
}

function boundingSphereOf(pieces: ReadonlyArray<ShapedPiece>): Sphere {
  const sphere = new Sphere();
  for (const { geometry } of pieces) {
    geometry.computeBoundingSphere();
    const own = geometry.boundingSphere;
    if (!own) throw new Error("an arrow part has no bounding sphere");
    if (sphere.isEmpty()) sphere.copy(own);
    else sphere.union(own);
  }
  sphere.radius += RIM_LDU;
  return sphere;
}

function headPlanExtentsOf(
  positions: Float32Array,
  rims: Float32Array,
  vertexParts: Float32Array,
): Float64Array {
  const extents = new Float64Array(TRACK_END_HEAD_SHAPES.length);
  const box = new Box3();
  const point = new Vector3();
  const rim = new Vector3();
  for (let head = 0; head < extents.length; head++) {
    box.makeEmpty();
    for (let vertex = 0; vertex < vertexParts.length; vertex++) {
      const part = vertexParts[vertex];
      if (part !== head && part !== POST) continue;
      box.expandByPoint(point.fromArray(positions, vertex * XYZ_FLOATS));
      box.expandByPoint(point.add(rim.fromArray(rims, vertex * XYZ_FLOATS)));
    }
    const size = box.getSize(point);
    extents[head] = Math.max(size.x, size.z);
  }
  return extents;
}

function arrowTemplate(): ArrowTemplate {
  const pieces = [
    ...TRACK_END_HEAD_SHAPES.flatMap((shape, part) => headPieces(shape, part)),
    post(),
  ];
  let vertexCount = 0;
  let indexCount = 0;
  for (const { geometry } of pieces) {
    vertexCount += geometry.getAttribute("position").count;
    indexCount += indicesOf(geometry).length;
  }
  const positions = new Float32Array(vertexCount * XYZ_FLOATS);
  const normals = new Float32Array(positions.length);
  const rims = new Float32Array(positions.length);
  const vertexParts = new Float32Array(vertexCount);
  const indices = new Uint32Array(indexCount);
  let vertexAt = 0;
  let indexAt = 0;
  for (const { geometry, rim, part } of pieces) {
    const count = geometry.getAttribute("position").count;
    const index = indicesOf(geometry);
    positions.set(geometry.getAttribute("position").array, vertexAt * XYZ_FLOATS);
    normals.set(geometry.getAttribute("normal").array, vertexAt * XYZ_FLOATS);
    rims.set(rim, vertexAt * XYZ_FLOATS);
    vertexParts.fill(part, vertexAt, vertexAt + count);
    for (let i = 0; i < index.length; i++) indices[indexAt + i] = (index[i] ?? 0) + vertexAt;
    vertexAt += count;
    indexAt += index.length;
  }
  const heads = pieces.filter(({ part }) => part !== POST);
  const posts = pieces.filter(({ part }) => part === POST);
  const partSpheres = [boundingSphereOf(heads), boundingSphereOf(posts)] as const;
  for (const { geometry } of pieces) geometry.dispose();
  return {
    positions,
    normals,
    rims,
    vertexParts,
    indices,
    partSpheres,
    headPlanExtents: headPlanExtentsOf(positions, rims, vertexParts),
  };
}

function markerAt(markers: ReadonlyArray<TrackEndMarker>, arrow: number): TrackEndMarker {
  const marker = markers[arrow];
  if (!marker) throw new Error(`track-end marker ${arrow} is missing`);
  return marker;
}

class TrackEndArrowMaterial extends OverlaySlotMaterial {
  constructor() {
    super({ depthTest: false, transparent: true });
  }

  override setupPositionView(): Node<"vec3"> {
    const inSlotsPart = attribute(VERTEX_PART, "float").equal(attribute(SLOT_PART, "float"));
    return select(inSlotsPart, super.setupPositionView(), vec3(0));
  }
}

class TrackEndRimMaterial extends TrackEndArrowMaterial {
  constructor() {
    super();
    const ink = new Color(CUE_INK_SRGB);
    this.colorNode = vec3(ink.r, ink.g, ink.b);
  }

  protected override slotLocalPosition(): Node<"vec3"> {
    return positionLocal.add(attribute(VERTEX_RIM, "vec3"));
  }
}

export class TrackEndArrows {
  readonly group = new Group();
  private readonly mesh: Mesh<InstancedBufferGeometry, TrackEndArrowMaterial>;
  private readonly rim: Mesh<InstancedBufferGeometry, TrackEndRimMaterial>;
  private readonly template = arrowTemplate();
  private readonly projection = new ProjectedTransparentOrder();
  private readonly kindColors: Readonly<Record<TrackEndKind, Color>> = {
    open: new Color(TRACK_END_COLORS.open),
    gap: new Color(TRACK_END_COLORS.gap),
    target: new Color(TRACK_END_COLORS.target),
    joinable: new Color(TRACK_END_COLORS.joinable),
  };
  private readonly headParts: Readonly<Record<TrackEndKind, number>> = {
    open: TRACK_END_HEAD_SHAPES.indexOf(TRACK_END_HEADS.open),
    gap: TRACK_END_HEAD_SHAPES.indexOf(TRACK_END_HEADS.gap),
    target: TRACK_END_HEAD_SHAPES.indexOf(TRACK_END_HEADS.target),
    joinable: TRACK_END_HEAD_SHAPES.indexOf(TRACK_END_HEADS.joinable),
  };
  private markers: ReadonlyArray<TrackEndMarker> = [];
  private arrowCount = 0;
  private records = new Float32Array(0);
  private worlds = new Float64Array(0);
  private caps = new Float64Array(0);
  private turns = new Float64Array(0);
  private readonly scale = new Float64Array(1);
  private slots = new SlotBuffer(new Float32Array(0), ARROW_SLOT_FLOATS);
  private rimOrderedFor: Camera | null = null;
  private drawnParts = -1;
  private readonly arrowTurn = new Euler();
  private readonly arrowQuaternion = new Quaternion();
  private readonly arrowLocal = new Matrix4();
  private readonly arrowWorld = new Matrix4();
  private readonly partWorld = new Matrix4();
  private readonly partNormal = new Matrix3();

  constructor(private readonly scaleOf: TrackEndScale) {
    this.group.renderOrder = TRACK_END_GROUP_ORDER;
    this.group.matrixAutoUpdate = false;
    const geometry = this.geometryFor(this.slots);
    this.mesh = new Mesh(geometry, new TrackEndArrowMaterial());
    this.rim = new Mesh(geometry, new TrackEndRimMaterial());
    this.mesh.renderOrder = TRACK_END_RENDER_ORDER;
    this.rim.renderOrder = TRACK_END_RENDER_ORDER - RIM_ORDER_STEP;
    for (const mesh of [this.mesh, this.rim]) {
      mesh.matrixAutoUpdate = false;
      mesh.frustumCulled = false;
      mesh.visible = false;
    }
    this.rim.onBeforeRender = (_renderer, _scene, camera) => {
      this.orderSlots(camera);
      this.rimOrderedFor = camera;
    };
    this.mesh.onBeforeRender = (_renderer, _scene, camera) => {
      if (this.rimOrderedFor !== camera) this.orderSlots(camera);
      this.rimOrderedFor = null;
    };
    this.group.add(this.mesh, this.rim);
  }

  set(markers: ReadonlyArray<TrackEndMarker>, renderOriginX: number, renderOriginZ: number): void {
    for (let arrow = 0; arrow < markers.length; arrow++) markerAt(markers, arrow);
    this.markers = markers;
    this.arrowCount = markers.length;
    const items = this.arrowCount * PARTS_PER_ARROW;
    if (items > this.slots.count) this.reserve(items);
    let drawnParts = 1 << POST;
    for (let arrow = 0; arrow < this.arrowCount; arrow++) {
      const { kind, headingRadians, widthLdu } = markerAt(markers, arrow);
      drawnParts |= 1 << this.headParts[kind];
      this.caps[arrow] =
        widthLdu === null
          ? Number.POSITIVE_INFINITY
          : Math.max(
              NATURAL_SIZE_SCALE,
              widthLdu / (this.template.headPlanExtents[this.headParts[kind]] ?? 0),
            );
      this.writeTurn(arrow, headingRadians);
      const color = this.kindColors[kind];
      for (let slot = HEAD_SLOT; slot <= POST_SLOT; slot++) {
        const recordOffset = (arrow * PARTS_PER_ARROW + slot) * ARROW_SLOT_FLOATS;
        writeSlotColor(this.records, recordOffset, color);
        this.records[recordOffset + SLOT_PART_OFFSET] =
          slot === HEAD_SLOT ? this.headParts[kind] : POST;
      }
    }
    this.mesh.visible = items > 0;
    this.rim.visible = items > 0;
    if (drawnParts !== this.drawnParts) {
      this.drawnParts = drawnParts;
      const geometry = this.mesh.geometry;
      const index = geometry.getIndex();
      if (index) {
        const { indices, vertexParts } = this.template;
        let count = 0;
        for (let i = 0; i < indices.length; i++) {
          const vertex = indices[i] ?? 0;
          if ((drawnParts & (1 << (vertexParts[vertex] ?? 0))) !== 0) {
            index.setX(count++, vertex);
          }
        }
        index.needsUpdate = true;
        geometry.setDrawRange(0, count);
      }
    }
    this.place(renderOriginX, renderOriginZ);
  }

  setJoinableColor(srgb: number): void {
    const color = this.kindColors.joinable.setHex(srgb);
    for (let arrow = 0; arrow < this.arrowCount; arrow++) {
      if (markerAt(this.markers, arrow).kind !== "joinable") continue;
      for (let slot = HEAD_SLOT; slot <= POST_SLOT; slot++) {
        writeSlotColor(this.records, (arrow * PARTS_PER_ARROW + slot) * ARROW_SLOT_FLOATS, color);
      }
    }
  }

  place(renderOriginX: number, renderOriginZ: number): void {
    this.rimOrderedFor = null;
    for (let arrow = 0; arrow < this.arrowCount; arrow++) {
      const marker = markerAt(this.markers, arrow);
      this.scaleOf(marker, this.scale);
      const cap = this.caps[arrow] ?? Number.POSITIVE_INFINITY;
      if (cap < (this.scale[0] ?? 1)) this.scale[0] = cap;
      this.composeArrow(arrow, marker, renderOriginX, renderOriginZ);
      this.arrowWorld.multiplyMatrices(ENDS_GROUP_WORLD, this.arrowLocal);
      this.partWorld.multiplyMatrices(this.arrowWorld, PART_LOCAL);
      writeNormalMatrix(this.partWorld, this.partNormal);
      const world = this.partWorld.elements;
      for (let f = 0; f < MATRIX4_FLOATS; f++) {
        this.worlds[arrow * MATRIX4_FLOATS + f] = world[f] ?? 0;
      }
      for (let slot = HEAD_SLOT; slot <= POST_SLOT; slot++) {
        const recordOffset = (arrow * PARTS_PER_ARROW + slot) * ARROW_SLOT_FLOATS;
        writeSlotMatrices(this.records, recordOffset, this.partWorld, this.partNormal);
      }
    }
  }

  private writeTurn(arrow: number, headingRadians: number): void {
    this.arrowTurn.set(0, -headingRadians, 0);
    const { x, y, z, w } = this.arrowQuaternion.setFromEuler(this.arrowTurn);
    const x2 = x + x;
    const y2 = y + y;
    const z2 = z + z;
    const xx = x * x2;
    const xy = x * y2;
    const xz = x * z2;
    const yy = y * y2;
    const yz = y * z2;
    const zz = z * z2;
    const wx = w * x2;
    const wy = w * y2;
    const wz = w * z2;
    const turns = this.turns;
    const at = arrow * TURN_FLOATS;
    turns[at] = 1 - (yy + zz);
    turns[at + 1] = xy + wz;
    turns[at + 2] = xz - wy;
    turns[at + 3] = xy - wz;
    turns[at + 4] = 1 - (xx + zz);
    turns[at + 5] = yz + wx;
    turns[at + 6] = xz + wy;
    turns[at + 7] = yz - wx;
    turns[at + 8] = 1 - (xx + yy);
  }

  private composeArrow(
    arrow: number,
    marker: TrackEndMarker,
    renderOriginX: number,
    renderOriginZ: number,
  ): void {
    const turns = this.turns;
    const at = arrow * TURN_FLOATS;
    const scale = this.scale[0] ?? 1;
    const te = this.arrowLocal.elements;
    te[0] = (turns[at] ?? 0) * scale;
    te[1] = (turns[at + 1] ?? 0) * scale;
    te[2] = (turns[at + 2] ?? 0) * scale;
    te[3] = 0;
    te[4] = (turns[at + 3] ?? 0) * scale;
    te[5] = (turns[at + 4] ?? 0) * scale;
    te[6] = (turns[at + 5] ?? 0) * scale;
    te[7] = 0;
    te[8] = (turns[at + 6] ?? 0) * scale;
    te[9] = (turns[at + 7] ?? 0) * scale;
    te[10] = (turns[at + 8] ?? 0) * scale;
    te[11] = 0;
    te[12] = marker.xLdu - renderOriginX;
    te[13] = marker.yLdu;
    te[14] = marker.zLdu - renderOriginZ;
    te[15] = 1;
  }

  private orderSlots(camera: Camera): void {
    const items = this.arrowCount * PARTS_PER_ARROW;
    const visible = this.projection.project(camera, this.worlds, this.template.partSpheres, items);
    this.mesh.geometry.instanceCount = visible;
    const order = this.projection.visibleItems;
    const slots = this.slots.array;
    for (let slot = 0; slot < visible; slot++) {
      const from = (order[slot] ?? 0) * ARROW_SLOT_FLOATS;
      const to = slot * ARROW_SLOT_FLOATS;
      for (let f = 0; f < ARROW_SLOT_FLOATS; f++) slots[to + f] = this.records[from + f] ?? 0;
    }
    this.slots.uploadSlots(visible);
  }

  private reserve(items: number): void {
    let capacity = Math.max(this.slots.count, PARTS_PER_ARROW);
    while (capacity < items) capacity *= 2;
    this.records = new Float32Array(capacity * ARROW_SLOT_FLOATS);
    this.worlds = new Float64Array((capacity / PARTS_PER_ARROW) * MATRIX4_FLOATS);
    this.caps = new Float64Array(capacity / PARTS_PER_ARROW);
    this.turns = new Float64Array((capacity / PARTS_PER_ARROW) * TURN_FLOATS);
    this.slots = new SlotBuffer(new Float32Array(capacity * ARROW_SLOT_FLOATS), ARROW_SLOT_FLOATS);
    this.projection.reserve(capacity);
    const previous = this.mesh.geometry;
    const geometry = this.geometryFor(this.slots);
    this.mesh.geometry = geometry;
    this.rim.geometry = geometry;
    this.drawnParts = -1;
    previous.dispose();
  }

  private geometryFor(slots: SlotBuffer): InstancedBufferGeometry {
    const { positions, normals, rims, vertexParts, indices } = this.template;
    const geometry = new InstancedBufferGeometry();
    geometry.setIndex(new Uint32BufferAttribute(indices, 1));
    geometry.setAttribute("position", new Float32BufferAttribute(positions, XYZ_FLOATS));
    geometry.setAttribute("normal", new Float32BufferAttribute(normals, XYZ_FLOATS));
    geometry.setAttribute(VERTEX_RIM, new Float32BufferAttribute(rims, XYZ_FLOATS));
    geometry.setAttribute(VERTEX_PART, new Float32BufferAttribute(vertexParts, 1));
    addSlotAttributes(geometry, slots);
    geometry.setAttribute(SLOT_PART, new InterleavedBufferAttribute(slots, 1, SLOT_PART_OFFSET));
    geometry.instanceCount = 0;
    return geometry;
  }
}
