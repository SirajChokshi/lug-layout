import { attribute, varying } from "three/tsl";
import {
  BoxGeometry,
  BufferAttribute,
  Color,
  Group,
  InstancedBufferGeometry,
  InterleavedBufferAttribute,
  InterpolationSamplingMode,
  InterpolationSamplingType,
  Matrix3,
  Matrix4,
  Mesh,
  Quaternion,
  Vector3,
  type TypedArray,
} from "three/webgpu";
import type { EdgeMarker, MarkerKind } from "../scene-backend.ts";
import {
  EDGE_STROKES,
  MARKER_COLORS,
  STROKE_RHYTHM_FLOATS,
  STROKE_RHYTHMS,
  STROKE_SHOWN_THRESHOLD,
  writeStrokeRhythm,
  type StrokeRhythm,
} from "./cue-styles.ts";
import {
  addSlotAttributes,
  OVERLAY_SLOT_FLOATS,
  OverlaySlotMaterial,
  slotLengthwiseLdu,
  SlotBuffer,
  strokeShown,
  writeSlotColor,
  writeSlotMatrices,
  XYZ_FLOATS,
} from "./overlay-slots.ts";
import { EDGE_MARKER_RENDER_ORDER } from "./render-orders.ts";

const UNTURNED = new Quaternion();
const SLOT_RHYTHM = "slotRhythm";
const SLOT_RHYTHM_OFFSET = OVERLAY_SLOT_FLOATS;
const EDGE_SLOT_FLOATS = SLOT_RHYTHM_OFFSET + STROKE_RHYTHM_FLOATS;

interface BoxTemplate {
  readonly positions: TypedArray;
  readonly normals: TypedArray;
  readonly indices: TypedArray;
}

function unitBox(): BoxTemplate {
  const box = new BoxGeometry(1, 1, 1);
  const index = box.getIndex();
  if (!index) throw new Error("the unit box has no index");
  const template = {
    positions: box.getAttribute("position").array,
    normals: box.getAttribute("normal").array,
    indices: index.array,
  };
  box.dispose();
  return template;
}

function markerAt(markers: ReadonlyArray<EdgeMarker>, slot: number): EdgeMarker {
  const marker = markers[slot];
  if (!marker) throw new Error(`edge marker ${slot} is missing`);
  return marker;
}

class EdgeMarkerMaterial extends OverlaySlotMaterial {
  constructor() {
    super();
    this.alphaTest = STROKE_SHOWN_THRESHOLD;
    const rhythm = varying(attribute(SLOT_RHYTHM, "vec4")).setInterpolation(
      InterpolationSamplingType.FLAT,
      InterpolationSamplingMode.EITHER,
    );
    this.opacityNode = strokeShown(varying(slotLengthwiseLdu()), rhythm);
  }
}

export class EdgeMarkers {
  readonly group = new Group();
  private readonly mesh: Mesh<InstancedBufferGeometry, EdgeMarkerMaterial>;
  private readonly template = unitBox();
  private readonly kindColors: Readonly<Record<MarkerKind, Color>> = {
    joined: new Color(MARKER_COLORS.joined),
    open: new Color(MARKER_COLORS.open),
    flush: new Color(MARKER_COLORS.flush),
    mismatch: new Color(MARKER_COLORS.mismatch),
    ramp: new Color(MARKER_COLORS.ramp),
  };
  private readonly kindRhythms: Readonly<Record<MarkerKind, StrokeRhythm>> = {
    joined: STROKE_RHYTHMS[EDGE_STROKES.joined],
    open: STROKE_RHYTHMS[EDGE_STROKES.open],
    flush: STROKE_RHYTHMS[EDGE_STROKES.flush],
    mismatch: STROKE_RHYTHMS[EDGE_STROKES.mismatch],
    ramp: STROKE_RHYTHMS[EDGE_STROKES.ramp],
  };
  private markers: ReadonlyArray<EdgeMarker> = [];
  private markerCount = 0;
  private records = new Float32Array(0);
  private slots = new SlotBuffer(this.records, EDGE_SLOT_FLOATS);
  private readonly centre = new Vector3();
  private readonly size = new Vector3();
  private readonly world = new Matrix4();
  private readonly normal = new Matrix3();

  constructor() {
    this.group.matrixAutoUpdate = false;
    this.mesh = new Mesh(this.geometryFor(this.slots), new EdgeMarkerMaterial());
    this.mesh.renderOrder = EDGE_MARKER_RENDER_ORDER;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.group.add(this.mesh);
  }

  set(markers: ReadonlyArray<EdgeMarker>, renderOriginX: number, renderOriginZ: number): void {
    for (let slot = 0; slot < markers.length; slot++) markerAt(markers, slot);
    this.markers = markers;
    this.markerCount = markers.length;
    if (this.markerCount > this.slots.count) this.reserve(this.markerCount);
    for (let slot = 0; slot < this.markerCount; slot++) {
      const { kind } = markerAt(markers, slot);
      const recordOffset = slot * EDGE_SLOT_FLOATS;
      writeSlotColor(this.records, recordOffset, this.kindColors[kind]);
      writeStrokeRhythm(this.records, recordOffset + SLOT_RHYTHM_OFFSET, this.kindRhythms[kind]);
    }
    this.mesh.geometry.instanceCount = this.markerCount;
    this.mesh.visible = this.markerCount > 0;
    this.place(renderOriginX, renderOriginZ);
  }

  place(renderOriginX: number, renderOriginZ: number): void {
    for (let slot = 0; slot < this.markerCount; slot++) {
      const { box } = markerAt(this.markers, slot);
      this.centre.set(
        (box.minX + box.maxX) / 2 - renderOriginX,
        (box.minY + box.maxY) / 2,
        (box.minZ + box.maxZ) / 2 - renderOriginZ,
      );
      this.size.set(box.maxX - box.minX, box.maxY - box.minY, box.maxZ - box.minZ);
      this.world.compose(this.centre, UNTURNED, this.size);
      this.normal.getNormalMatrix(this.world);
      writeSlotMatrices(this.records, slot * EDGE_SLOT_FLOATS, this.world, this.normal);
    }
    this.slots.uploadSlots(this.markerCount);
  }

  private reserve(count: number): void {
    let capacity = Math.max(this.slots.count, 1);
    while (capacity < count) capacity *= 2;
    this.records = new Float32Array(capacity * EDGE_SLOT_FLOATS);
    this.slots = new SlotBuffer(this.records, EDGE_SLOT_FLOATS);
    const previous = this.mesh.geometry;
    this.mesh.geometry = this.geometryFor(this.slots);
    previous.dispose();
  }

  private geometryFor(slots: SlotBuffer): InstancedBufferGeometry {
    const { positions, normals, indices } = this.template;
    const geometry = new InstancedBufferGeometry();
    geometry.setIndex(new BufferAttribute(indices, 1));
    geometry.setAttribute("position", new BufferAttribute(positions, XYZ_FLOATS));
    geometry.setAttribute("normal", new BufferAttribute(normals, XYZ_FLOATS));
    addSlotAttributes(geometry, slots);
    geometry.setAttribute(
      SLOT_RHYTHM,
      new InterleavedBufferAttribute(slots, STROKE_RHYTHM_FLOATS, SLOT_RHYTHM_OFFSET),
    );
    geometry.instanceCount = 0;
    return geometry;
  }
}
