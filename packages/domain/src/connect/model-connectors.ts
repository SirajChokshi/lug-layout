import {
  connectorOriginLdu,
  AXIS_FREE,
  GENDER_FEMALE,
  GENDER_MALE,
  VECTOR_FLOATS,
  axisDimension,
  axisSign,
  oppositeAxis,
  type ConnectorTable,
} from "./connector-table.ts";
import { SIXTEENTHS_PER_LDU, ZETA16_COEFFICIENT_COUNT, type Pose16 } from "@brr/math";
import { WORLD_TRACK_FRAME, type TrackEnd } from "../track/end-gaps.ts";
import {
  MATE_PASS_MODEL,
  MATE_PASS_PART,
  MATE_PASS_SUBMODEL,
  MatePairs,
  type MatePass,
} from "./mate-pairs.ts";
import type { LatticePose } from "./candidate-poses.ts";
import { PLATE_SIXTEENTHS, turnCos, turnSin } from "./lattice-frame.ts";
import { SPAN_FLOATS, SPAN_FROM, SPAN_TO, type SnapMating } from "./mating.ts";
import { CAP_FAR, CAP_ROOT, type SnapShapes } from "./snap-shapes.ts";
import {
  ALL_COORDINATES,
  IdentifiedPoint,
  MODEL_ROOT,
  SubmodelFrames,
  TRANSFORM_FLOATS,
  identifyDirection,
  identifyPoint,
  type PartInstances,
  type SubmodelInstances,
} from "./submodel-frames.ts";

export const NO_INSTANCE = -1;
export const WORLD_TRACK_RUN = -1;

export interface ModelTrackPiece {
  readonly ends: ReadonlyArray<Pose16>;
  readonly yPlates: number;
  readonly run: number;
  readonly instance: number;
}

export interface ModelTrackPieces {
  readonly count: number;
  readonly runCount: number;
  readonly endStart: Int32Array;
  readonly heading: Uint8Array;
  readonly position: Int32Array;
  readonly yPlates: Int32Array;
  readonly run: Int32Array;
  readonly instance: Int32Array;
}

export const REGION_MIN_X = 0;
export const REGION_MIN_Y = 1;
export const REGION_MIN_Z = 2;
export const REGION_MAX_X = 3;
export const REGION_MAX_Y = 4;
export const REGION_MAX_Z = 5;
export const REGION_FLOATS = 6;
let reachingScratch = new Uint32Array(0);
const NO_CONNECTORS = new Uint32Array(0);
const reachingSpan = new Float64Array(REGION_FLOATS);
const X = 0;
const Y = 1;
const Z = 2;
const NO_MATE_PAIRS = new MatePairs(
  NO_CONNECTORS,
  NO_CONNECTORS,
  NO_CONNECTORS,
  NO_CONNECTORS,
  new Uint8Array(0),
  new Int8Array(0),
  new Int32Array(0),
);
const LINE_KEYS = 4;
const ALONG = 3;
const INT32_LIMIT = 2 ** 31;
const PART_FRAME = Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0);
const INITIAL_MATES = 64;

interface Frames {
  readonly shape: Uint16Array;
  readonly gender: Uint8Array;
  readonly source: Uint8Array;
  readonly status: Uint8Array;
  readonly origin: Int32Array;
  readonly axis: Int8Array;
  readonly instance: Uint32Array;
  readonly connector: Uint32Array;
  readonly piece: Uint16Array;
}

function allocateFrames(count: number): Frames {
  return {
    shape: new Uint16Array(count),
    gender: new Uint8Array(count),
    source: new Uint8Array(count),
    status: new Uint8Array(count),
    origin: new Int32Array(count * VECTOR_FLOATS),
    axis: new Int8Array(count),
    instance: new Uint32Array(count),
    connector: new Uint32Array(count),
    piece: new Uint16Array(count),
  };
}

const apartBox = new Float64Array(REGION_FLOATS);

function apart(b: Float64Array): boolean {
  const r = apartBox;
  for (let k = 0; k < VECTOR_FLOATS; k++)
    if ((b[k + VECTOR_FLOATS] ?? 0) < (r[k] ?? 0) || (b[k] ?? 0) > (r[k + VECTOR_FLOATS] ?? 0))
      return true;
  return false;
}

function axisVector(part: ConnectorTable, connector: number, out: Float64Array): void {
  const code = part.axis[connector] ?? AXIS_FREE;
  if (code === AXIS_FREE) {
    for (let k = 0; k < VECTOR_FLOATS; k++) {
      out[k] = part.axisFree[connector * VECTOR_FLOATS + k] ?? 0;
    }
    return;
  }
  out.fill(0);
  out[axisDimension(code)] = axisSign(code);
}

const direction = new Float64Array(VECTOR_FLOATS);
let twins: SnapShapes | null = null;

function identifyOrigin(
  transform: Float64Array,
  part: ConnectorTable,
  connector: number,
  point: IdentifiedPoint,
): boolean {
  return identifyPoint(
    transform,
    connectorOriginLdu(part, connector, X),
    connectorOriginLdu(part, connector, Y),
    connectorOriginLdu(part, connector, Z),
    ALL_COORDINATES,
    point,
  );
}

function identifyConnector(
  transform: Float64Array,
  part: ConnectorTable,
  connector: number,
  point: IdentifiedPoint,
): number {
  const given =
    twins?.directionlessAxis(part.shape[connector] ?? 0, part.gender[connector] ?? X) ?? AXIS_FREE;
  if (given !== AXIS_FREE)
    return identifyOrigin(transform, part, connector, point) ? given : AXIS_FREE;
  axisVector(part, connector, direction);
  const axis = identifyDirection(
    transform,
    direction[X] ?? 0,
    direction[Y] ?? 0,
    direction[Z] ?? 0,
  );
  if (axis === AXIS_FREE) return AXIS_FREE;
  return identifyOrigin(transform, part, connector, point) ? axis : AXIS_FREE;
}

export function offLatticeInstances(
  parts: ReadonlyArray<ConnectorTable | null>,
  instances: PartInstances,
): Uint32Array {
  const transform = new Float64Array(TRANSFORM_FLOATS);
  const point = new IdentifiedPoint();
  const off = new Uint32Array(instances.count);
  let count = 0;
  for (let i = 0; i < instances.count; i++) {
    const part = parts[instances.partIndex[i] ?? -1];
    if (!part) continue;
    const o = i * TRANSFORM_FLOATS;
    for (let k = 0; k < TRANSFORM_FLOATS; k++) transform[k] = instances.matrices[o + k] ?? 0;
    for (let c = 0; c < part.count; c++) {
      if (identifyOrigin(transform, part, c, point)) continue;
      off[count++] = i;
      break;
    }
  }
  return off.slice(0, count);
}

interface TrackEnds {
  readonly heading: Uint8Array;
  readonly position: Int32Array;
  readonly yPlates: Int32Array;
  readonly instance: Int32Array;
}

function exactTrackEnds(ends: ReadonlyArray<TrackEnd>): TrackEnds {
  const heading = new Uint8Array(ends.length);
  const position = new Int32Array(ends.length * ZETA16_COEFFICIENT_COUNT);
  const yPlates = new Int32Array(ends.length);
  const instance = new Int32Array(ends.length).fill(NO_INSTANCE);
  for (let e = 0; e < ends.length; e++) {
    const end = ends[e];
    if (!end) continue;
    if (end.frame.id !== WORLD_TRACK_FRAME.id) {
      throw new RangeError(`track end ${e} is in run frame ${end.frame.id}, which never joins`);
    }
    heading[e] = end.pose.heading;
    yPlates[e] = end.yPlates;
    if (end.instance !== undefined) {
      if (!Number.isInteger(end.instance) || end.instance < 0) {
        throw new RangeError(
          `track end ${e} names instance ${end.instance}, not an instance index`,
        );
      }
      instance[e] = end.instance;
    }
    for (let k = 0; k < ZETA16_COEFFICIENT_COUNT; k++) {
      const coefficient = Number(end.pose.position[k] ?? 0n);
      if (Math.abs(coefficient) >= INT32_LIMIT) {
        throw new RangeError(`track end ${e} has coefficient ${coefficient}, beyond int32 studs`);
      }
      position[e * ZETA16_COEFFICIENT_COUNT + k] = coefficient;
    }
  }
  return { heading, position, yPlates, instance };
}

function exactTrackPieces(pieces: ReadonlyArray<ModelTrackPiece>): ModelTrackPieces {
  const endStart = new Int32Array(pieces.length + 1);
  pieces.forEach((piece, k) => {
    endStart[k + 1] = (endStart[k] ?? 0) + piece.ends.length;
  });
  const ends = endStart[pieces.length] ?? 0;
  const heading = new Uint8Array(ends);
  const position = new Int32Array(ends * ZETA16_COEFFICIENT_COUNT);
  const yPlates = new Int32Array(pieces.length);
  const run = new Int32Array(pieces.length);
  const instance = new Int32Array(pieces.length).fill(NO_INSTANCE);
  let runCount = 0;
  pieces.forEach((piece, k) => {
    if (!Number.isInteger(piece.run) || piece.run < WORLD_TRACK_RUN) {
      throw new RangeError(`track piece ${k} names run ${piece.run}, not a run index`);
    }
    if (!Number.isInteger(piece.instance) || piece.instance < NO_INSTANCE) {
      throw new RangeError(
        `track piece ${k} names instance ${piece.instance}, not an instance index`,
      );
    }
    yPlates[k] = piece.yPlates;
    run[k] = piece.run;
    instance[k] = piece.instance;
    runCount = Math.max(runCount, piece.run + 1);
    piece.ends.forEach((end, c) => {
      const at = (endStart[k] ?? 0) + c;
      heading[at] = end.heading;
      for (let n = 0; n < ZETA16_COEFFICIENT_COUNT; n++) {
        const coefficient = Number(end.position[n] ?? 0n);
        if (Math.abs(coefficient) >= INT32_LIMIT) {
          throw new RangeError(
            `track piece ${k} end ${c} has coefficient ${coefficient}, beyond int32 studs`,
          );
        }
        position[at * ZETA16_COEFFICIENT_COUNT + n] = coefficient;
      }
    });
  });
  return { count: pieces.length, runCount, endStart, heading, position, yPlates, run, instance };
}

function doubled<A extends Uint8Array | Uint16Array | Uint32Array | Int32Array | Float64Array>(
  array: A,
  allocate: (length: number) => A,
): A {
  const next = allocate(array.length * 2);
  next.set(array);
  return next;
}

class MateRecorder {
  private male = new Uint32Array(INITIAL_MATES);
  private female = new Uint32Array(INITIAL_MATES);
  private pass = new Uint8Array(INITIAL_MATES);
  private offset = new Int32Array(INITIAL_MATES);
  private size = 0;

  append(male: number, female: number, pass: MatePass, offset: number): void {
    if (this.size === this.male.length) {
      this.male = doubled(this.male, (length) => new Uint32Array(length));
      this.female = doubled(this.female, (length) => new Uint32Array(length));
      this.pass = doubled(this.pass, (length) => new Uint8Array(length));
      this.offset = doubled(this.offset, (length) => new Int32Array(length));
    }
    const k = this.size++;
    this.male[k] = male;
    this.female[k] = female;
    this.pass[k] = pass;
    this.offset[k] = offset;
  }

  private orderByMale(connectors: number): Uint32Array {
    const count = this.size;
    const end = new Uint32Array(connectors + 1);
    for (let k = 0; k < count; k++) {
      const bucket = (this.male[k] ?? 0) + 1;
      end[bucket] = (end[bucket] ?? 0) + 1;
    }
    for (let c = 0; c < connectors; c++) end[c + 1] = (end[c + 1] ?? 0) + (end[c] ?? 0);
    const order = new Uint32Array(count);
    for (let k = 0; k < count; k++) {
      const m = this.male[k] ?? 0;
      const at = end[m] ?? 0;
      order[at] = k;
      end[m] = at + 1;
    }
    return order;
  }

  private sortEachMaleByFemale(order: Uint32Array): void {
    const male = this.male;
    const female = this.female;
    for (let i = 1; i < order.length; i++) {
      const r = order[i] ?? 0;
      const m = male[r] ?? 0;
      const f = female[r] ?? 0;
      let j = i - 1;
      for (; j >= 0; j--) {
        const s = order[j] ?? 0;
        if (male[s] !== m || (female[s] ?? 0) < f) break;
        order[j + 1] = s;
      }
      order[j + 1] = r;
    }
  }

  pairs(
    frames: Frames,
    parts: ReadonlyArray<ConnectorTable | null>,
    instances: PartInstances,
  ): MatePairs {
    const count = this.size;
    const order = this.orderByMale(frames.instance.length);
    this.sortEachMaleByFemale(order);
    const male = this.male;
    const female = this.female;
    const maleInstance = new Uint32Array(count);
    const femaleInstance = new Uint32Array(count);
    const maleConnector = new Uint32Array(count);
    const femaleConnector = new Uint32Array(count);
    const pass = new Uint8Array(count);
    const mateAxis = new Int8Array(count);
    const mateOffset = new Int32Array(count);
    for (let k = 0; k < count; k++) {
      const r = order[k] ?? 0;
      const m = male[r] ?? 0;
      const f = female[r] ?? 0;
      const instance = frames.instance[m] ?? 0;
      const local = frames.connector[m] ?? 0;
      maleInstance[k] = instance;
      femaleInstance[k] = frames.instance[f] ?? 0;
      maleConnector[k] = local;
      femaleConnector[k] = frames.connector[f] ?? 0;
      pass[k] = this.pass[r] ?? MATE_PASS_MODEL;
      mateAxis[k] = parts[instances.partIndex[instance] ?? -1]?.axis[local] ?? AXIS_FREE;
      mateOffset[k] = this.offset[r] ?? 0;
    }
    return new MatePairs(
      maleInstance,
      femaleInstance,
      maleConnector,
      femaleConnector,
      pass,
      mateAxis,
      mateOffset,
    );
  }
}

const NO_ENGAGED_TIP = 0;
const NO_ENGAGED_ENTRANCE = Number.POSITIVE_INFINITY;

class InternalMates {
  readonly matedInside: Uint8Array;
  readonly maleEngagedTo: Float64Array;
  readonly femaleEngagedFrom: Float64Array;
  private readonly span = new Float64Array(SPAN_FLOATS);
  readonly records = new MateRecorder();
  private readonly reach: number;
  private readonly keys: Int32Array;
  private readonly order: Uint32Array;
  private readonly connector: Uint32Array;
  private readonly axis: Int8Array;
  private size = 0;
  private pass: MatePass = MATE_PASS_MODEL;
  private pairFrame = MODEL_ROOT;
  private readonly byLine = (a: number, b: number): number => this.compare(a, b, LINE_KEYS);

  constructor(
    private readonly frames: Frames,
    capacity: number,
    private readonly mating: SnapMating,
    private readonly submodelFrames: SubmodelFrames,
  ) {
    this.matedInside = new Uint8Array(capacity);
    this.maleEngagedTo = new Float64Array(capacity).fill(NO_ENGAGED_TIP);
    this.femaleEngagedFrom = new Float64Array(capacity).fill(NO_ENGAGED_ENTRANCE);
    this.reach = Math.ceil(mating.shapes.longest * SIXTEENTHS_PER_LDU);
    this.keys = new Int32Array(capacity * LINE_KEYS);
    this.order = new Uint32Array(capacity);
    this.connector = new Uint32Array(capacity);
    this.axis = new Int8Array(capacity);
  }

  clear(): void {
    this.size = 0;
  }

  add(connector: number, axis: number, origin: Int32Array): void {
    const n = this.size++;
    const dimension = axisDimension(axis);
    const k = n * LINE_KEYS;
    this.keys[k] = dimension;
    this.keys[k + 1] = origin[(dimension + 1) % VECTOR_FLOATS] ?? 0;
    this.keys[k + 2] = origin[(dimension + 2) % VECTOR_FLOATS] ?? 0;
    this.keys[k + ALONG] = origin[dimension] ?? 0;
    this.connector[n] = connector;
    this.axis[n] = axis;
    this.order[n] = n;
  }

  consume(pass: MatePass, pairFrame = MODEL_ROOT): void {
    this.pass = pass;
    this.pairFrame = pairFrame;
    const count = this.size;
    this.order.subarray(0, count).sort(this.byLine);
    let start = 0;
    while (start < count) {
      const first = this.order[start] ?? 0;
      let end = start + 1;
      while (end < count && this.compare(first, this.order[end] ?? 0, ALONG) === 0) end++;
      for (let i = start; i < end; i++) {
        const male = this.order[i] ?? 0;
        if (this.frames.gender[this.connector[male] ?? 0] !== GENDER_MALE) continue;
        this.occupyAlong(male, i, start, end);
      }
      start = end;
    }
  }

  private occupyAlong(male: number, at: number, start: number, end: number): void {
    const along = this.along(male);
    const reach = this.reach;
    for (let j = at - 1; j >= start && along - this.along(this.order[j] ?? 0) <= reach; j--) {
      this.occupy(male, this.order[j] ?? 0);
    }
    for (let j = at + 1; j < end && this.along(this.order[j] ?? 0) - along <= reach; j++) {
      this.occupy(male, this.order[j] ?? 0);
    }
  }

  private occupy(male: number, female: number): void {
    const frames = this.frames;
    const maleConnector = this.connector[male] ?? 0;
    const femaleConnector = this.connector[female] ?? 0;
    if (frames.gender[femaleConnector] !== GENDER_FEMALE) return;
    const axis = this.axis[male] ?? 0;
    if (this.axis[female] !== oppositeAxis(axis)) return;
    if (!this.admits(maleConnector, femaleConnector)) return;
    const offset = (this.along(female) - this.along(male)) * axisSign(axis);
    const maleShape = frames.shape[maleConnector] ?? 0;
    const femaleShape = frames.shape[femaleConnector] ?? 0;
    if (!this.mating.engages(maleShape, femaleShape, offset)) return;
    this.mating.engagedSpan(maleShape, femaleShape, offset, this.span);
    this.maleEngagedTo[maleConnector] = Math.max(
      this.maleEngagedTo[maleConnector] ?? NO_ENGAGED_TIP,
      this.span[SPAN_TO] ?? 0,
    );
    this.femaleEngagedFrom[femaleConnector] = Math.min(
      this.femaleEngagedFrom[femaleConnector] ?? NO_ENGAGED_ENTRANCE,
      (this.span[SPAN_FROM] ?? 0) - offset,
    );
    this.matedInside[maleConnector] = 1;
    this.matedInside[femaleConnector] = 1;
    this.records.append(maleConnector, femaleConnector, this.pass, offset);
  }

  private admits(maleConnector: number, femaleConnector: number): boolean {
    const frames = this.frames;
    const a = frames.instance[maleConnector] ?? 0;
    const b = frames.instance[femaleConnector] ?? 0;
    if (a === b && frames.piece[maleConnector] === frames.piece[femaleConnector]) return false;
    const judgedInModelFrame =
      frames.axis[maleConnector] !== AXIS_FREE && frames.axis[femaleConnector] !== AXIS_FREE;
    switch (this.pass) {
      case MATE_PASS_MODEL:
        return true;
      case MATE_PASS_PART:
        return a === b && !judgedInModelFrame;
      case MATE_PASS_SUBMODEL:
        return (
          a !== b &&
          !judgedInModelFrame &&
          this.submodelFrames.lowestCommonFrame(a, b) === this.pairFrame
        );
      default: {
        const exhaustive: never = this.pass;
        throw new Error(`unhandled pass ${String(exhaustive)}`);
      }
    }
  }

  private along(candidate: number): number {
    return this.keys[candidate * LINE_KEYS + ALONG] ?? 0;
  }

  private compare(a: number, b: number, fields: number): number {
    for (let f = 0; f < fields; f++) {
      const difference = (this.keys[a * LINE_KEYS + f] ?? 0) - (this.keys[b * LINE_KEYS + f] ?? 0);
      if (difference !== 0) return difference;
    }
    return 0;
  }
}

function leavesModelFrame(part: ConnectorTable, first: number, modelFrameAxis: Int8Array): boolean {
  for (let c = 0; c < part.count; c++) {
    if (modelFrameAxis[first + c] === AXIS_FREE) return true;
  }
  return false;
}

function holdsConnectorOffModelFrame(
  parts: ReadonlyArray<ConnectorTable | null>,
  instances: PartInstances,
  members: Uint32Array,
  firstConnector: Uint32Array,
  modelFrameAxis: Int8Array,
): boolean {
  for (let e = 0; e < members.length; e++) {
    const i = members[e] ?? 0;
    const part = parts[instances.partIndex[i] ?? -1];
    if (part && leavesModelFrame(part, firstConnector[i] ?? 0, modelFrameAxis)) return true;
  }
  return false;
}

function mateInSubmodelFrames(
  parts: ReadonlyArray<ConnectorTable | null>,
  instances: PartInstances,
  submodels: SubmodelInstances,
  submodelFrames: SubmodelFrames,
  firstConnector: Uint32Array,
  modelFrameAxis: Int8Array,
  search: InternalMates,
): void {
  const nodes = submodels.count;
  const bucket = new Uint32Array(nodes + 1);
  for (let i = 0; i < instances.count; i++) {
    for (let n = submodelFrames.frameOf(i); n !== MODEL_ROOT; n = submodelFrames.parentFrame(n)) {
      bucket[n + 1] = (bucket[n + 1] ?? 0) + 1;
    }
  }
  for (let n = 0; n < nodes; n++) bucket[n + 1] = (bucket[n + 1] ?? 0) + (bucket[n] ?? 0);
  const member = new Uint32Array(bucket[nodes] ?? 0);
  const filled = bucket.slice(0, nodes);
  for (let i = 0; i < instances.count; i++) {
    for (let n = submodelFrames.frameOf(i); n !== MODEL_ROOT; n = submodelFrames.parentFrame(n)) {
      const e = filled[n] ?? 0;
      filled[n] = e + 1;
      member[e] = i;
    }
  }
  const transform = new Float64Array(TRANSFORM_FLOATS);
  const point = new IdentifiedPoint();
  for (let n = nodes - 1; n >= 0; n--) {
    const members = member.subarray(bucket[n] ?? 0, bucket[n + 1] ?? 0);
    if (!holdsConnectorOffModelFrame(parts, instances, members, firstConnector, modelFrameAxis)) {
      continue;
    }
    search.clear();
    for (let e = bucket[n] ?? 0; e < (bucket[n + 1] ?? 0); e++) {
      const i = member[e] ?? 0;
      const part = parts[instances.partIndex[i] ?? -1];
      if (!part || !submodelFrames.relate(i, n, transform)) continue;
      const first = firstConnector[i] ?? 0;
      for (let c = 0; c < part.count; c++) {
        const axis = identifyConnector(transform, part, c, point);
        if (axis !== AXIS_FREE) search.add(first + c, axis, point.sixteenths);
      }
    }
    search.consume(MATE_PASS_SUBMODEL, n);
  }
}

function hasSeveralPieces(part: ConnectorTable | null | undefined): boolean {
  if (!part) return false;
  const first = part.piece[0] ?? 0;
  for (let c = 1; c < part.count; c++) if (part.piece[c] !== first) return true;
  return false;
}

function mateInPartFrames(
  parts: ReadonlyArray<ConnectorTable | null>,
  instances: PartInstances,
  firstConnector: Uint32Array,
  modelFrameAxis: Int8Array,
  search: InternalMates,
): void {
  const pieced = new Uint8Array(parts.length);
  for (let p = 0; p < parts.length; p++) pieced[p] = hasSeveralPieces(parts[p]) ? 1 : 0;
  const point = new IdentifiedPoint();
  for (let i = 0; i < instances.count; i++) {
    const index = instances.partIndex[i] ?? -1;
    const part = parts[index];
    if (!part || pieced[index] !== 1) continue;
    const first = firstConnector[i] ?? 0;
    if (!leavesModelFrame(part, first, modelFrameAxis)) continue;
    search.clear();
    for (let c = 0; c < part.count; c++) {
      const axis = identifyConnector(PART_FRAME, part, c, point);
      if (axis !== AXIS_FREE) search.add(first + c, axis, point.sixteenths);
    }
    search.consume(MATE_PASS_PART);
  }
}

export class ModelConnectors {
  private constructor(
    readonly count: number,
    readonly shape: Uint16Array,
    readonly gender: Uint8Array,
    readonly source: Uint8Array,
    readonly status: Uint8Array,
    readonly origin: Int32Array,
    readonly axis: Int8Array,
    readonly instance: Uint32Array,
    readonly connector: Uint32Array,
    readonly mates: MatePairs,
    readonly offLattice: number,
    readonly instancesWithoutConnectors: number,
    readonly trackEndCount: number,
    readonly trackHeading: Uint8Array,
    readonly trackPosition: Int32Array,
    readonly trackYPlates: Int32Array,
    readonly trackInstance: Int32Array,
    readonly instanceStart: Int32Array,
    readonly trackPieces: ModelTrackPieces,
    readonly transient = false,
  ) {}

  private spanBounds: Float64Array | null = null;
  private reachingNone: ModelConnectors | null = null;

  get internalMates(): number {
    return this.mates.count;
  }

  reaching(shapes: SnapShapes, pose: LatticePose, region: Float64Array): ModelConnectors {
    const cos = turnCos(pose.rot);
    const sin = turnSin(pose.rot);
    const x0 = (region[REGION_MIN_X] ?? 0) - pose.x * SIXTEENTHS_PER_LDU;
    const z0 = (region[REGION_MIN_Z] ?? 0) - pose.z * SIXTEENTHS_PER_LDU;
    const x1 = (region[REGION_MAX_X] ?? 0) - pose.x * SIXTEENTHS_PER_LDU;
    const z1 = (region[REGION_MAX_Z] ?? 0) - pose.z * SIXTEENTHS_PER_LDU;
    const lowX = Math.min(cos * x0 - sin * z0, cos * x1 - sin * z1);
    const highX = Math.max(cos * x0 - sin * z0, cos * x1 - sin * z1);
    const lowZ = Math.min(sin * x0 + cos * z0, sin * x1 + cos * z1);
    const highZ = Math.max(sin * x0 + cos * z0, sin * x1 + cos * z1);
    const lowY = (region[REGION_MIN_Y] ?? 0) - pose.yPlates * PLATE_SIXTEENTHS;
    const highY = (region[REGION_MAX_Y] ?? 0) - pose.yPlates * PLATE_SIXTEENTHS;
    const span = reachingSpan;
    const bounds = this.spanBounds ?? this.measureSpans(shapes);
    apartBox[REGION_MIN_X] = lowX;
    apartBox[REGION_MIN_Y] = lowY;
    apartBox[REGION_MIN_Z] = lowZ;
    apartBox[REGION_MAX_X] = highX;
    apartBox[REGION_MAX_Y] = highY;
    apartBox[REGION_MAX_Z] = highZ;
    if (apart(bounds)) return (this.reachingNone ??= this.subset(NO_CONNECTORS));
    if (reachingScratch.length < this.count) reachingScratch = new Uint32Array(this.count);
    const keep = reachingScratch;
    let kept = 0;
    for (let i = 0; i < this.count; i++) {
      this.spanOf(shapes, i, span);
      if (apart(span)) continue;
      keep[kept++] = i;
    }
    return kept === this.count ? this : this.subset(keep.subarray(0, kept));
  }

  private measureSpans(shapes: SnapShapes): Float64Array {
    const bounds = Float64Array.of(
      Number.POSITIVE_INFINITY,
      Number.POSITIVE_INFINITY,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    );
    const span = reachingSpan;
    for (let i = 0; i < this.count; i++) {
      this.spanOf(shapes, i, span);
      for (let d = 0; d < VECTOR_FLOATS; d++) {
        bounds[d] = Math.min(bounds[d] ?? 0, span[d] ?? 0);
        bounds[d + VECTOR_FLOATS] = Math.max(
          bounds[d + VECTOR_FLOATS] ?? 0,
          span[d + VECTOR_FLOATS] ?? 0,
        );
      }
    }
    this.spanBounds = bounds;
    return bounds;
  }

  private spanOf(shapes: SnapShapes, i: number, out: Float64Array): void {
    const at = i * VECTOR_FLOATS;
    const x = this.origin[at + X] ?? 0;
    const y = this.origin[at + Y] ?? 0;
    const z = this.origin[at + Z] ?? 0;
    out[X] = x;
    out[Y] = y;
    out[Z] = z;
    out[X + VECTOR_FLOATS] = x;
    out[Y + VECTOR_FLOATS] = y;
    out[Z + VECTOR_FLOATS] = z;
    const axis = this.axis[i] ?? AXIS_FREE;
    const d = axisDimension(axis);
    const reach =
      shapes.length(this.shape[i] ?? 0) *
      SIXTEENTHS_PER_LDU *
      extentSign(this.gender[i] ?? GENDER_MALE, axis);
    if (reach < 0) out[d] = (out[d] ?? 0) + reach;
    else out[d + VECTOR_FLOATS] = (out[d + VECTOR_FLOATS] ?? 0) + reach;
  }

  private subset(keep: Uint32Array): ModelConnectors {
    const n = keep.length;
    const pick = <A extends Uint8Array | Int8Array | Uint16Array | Uint32Array>(
      column: A,
      make: (length: number) => A,
    ): A => {
      const out = make(n);
      for (let k = 0; k < n; k++) out[k] = column[keep[k] ?? 0] ?? 0;
      return out;
    };
    const origin = new Int32Array(n * VECTOR_FLOATS);
    for (let k = 0; k < n; k++) {
      const from = (keep[k] ?? 0) * VECTOR_FLOATS;
      origin.set(this.origin.subarray(from, from + VECTOR_FLOATS), k * VECTOR_FLOATS);
    }
    const instance = pick(this.instance, (length) => new Uint32Array(length));
    const instanceStart = new Int32Array(this.instanceStart.length);
    let connector = 0;
    for (let i = 0; i < instanceStart.length; i++) {
      while (connector < n && (instance[connector] ?? 0) < i) connector++;
      instanceStart[i] = connector;
    }
    return new ModelConnectors(
      n,
      pick(this.shape, (length) => new Uint16Array(length)),
      pick(this.gender, (length) => new Uint8Array(length)),
      pick(this.source, (length) => new Uint8Array(length)),
      pick(this.status, (length) => new Uint8Array(length)),
      origin,
      pick(this.axis, (length) => new Int8Array(length)),
      instance,
      pick(this.connector, (length) => new Uint32Array(length)),
      NO_MATE_PAIRS,
      0,
      0,
      this.trackEndCount,
      this.trackHeading,
      this.trackPosition,
      this.trackYPlates,
      this.trackInstance,
      instanceStart,
      this.trackPieces,
      true,
    );
  }

  static fromParts(
    parts: ReadonlyArray<ConnectorTable | null>,
    instances: PartInstances,
    mating: SnapMating,
    trackEnds: ReadonlyArray<TrackEnd> = [],
    trackPieces: ReadonlyArray<ModelTrackPiece> = [],
  ): ModelConnectors {
    twins = mating.shapes;
    let total = 0;
    let withoutConnectors = 0;
    for (let i = 0; i < instances.count; i++) {
      const part = parts[instances.partIndex[i] ?? -1];
      if (part === undefined) {
        throw new RangeError(
          `instance ${i} names part ${instances.partIndex[i]}, outside the table`,
        );
      }
      if (part === null) withoutConnectors++;
      else total += part.count;
    }
    const submodelFrames = new SubmodelFrames(instances);
    const submodels = instances.submodels;
    const nested = submodels && submodels.count > 0 ? submodels : null;
    const firstConnector = new Uint32Array(instances.count);
    const frames = allocateFrames(total);
    const search = new InternalMates(frames, total, mating, submodelFrames);
    const transform = new Float64Array(TRANSFORM_FLOATS);
    const point = new IdentifiedPoint();
    let g = 0;
    for (let i = 0; i < instances.count; i++) {
      const part = parts[instances.partIndex[i] ?? -1];
      firstConnector[i] = g;
      if (!part) continue;
      submodelFrames.relate(i, MODEL_ROOT, transform);
      for (let c = 0; c < part.count; c++, g++) {
        frames.shape[g] = part.shape[c] ?? 0;
        frames.gender[g] = part.gender[c] ?? 0;
        frames.source[g] = part.source[c] ?? 0;
        frames.status[g] = part.status[c] ?? 0;
        frames.instance[g] = i;
        frames.connector[g] = c;
        frames.piece[g] = part.piece[c] ?? 0;
        const axis = identifyConnector(transform, part, c, point);
        frames.axis[g] = axis;
        if (axis === AXIS_FREE) continue;
        frames.origin.set(point.sixteenths, g * VECTOR_FLOATS);
        search.add(g, axis, point.sixteenths);
      }
    }
    search.consume(MATE_PASS_MODEL);
    if (nested) {
      mateInSubmodelFrames(
        parts,
        instances,
        nested,
        submodelFrames,
        firstConnector,
        frames.axis,
        search,
      );
    }
    mateInPartFrames(parts, instances, firstConnector, frames.axis, search);
    const shapes = mating.shapes;
    const stretch = new Float64Array(STRETCH_FLOATS);
    const pieces = new OpenEndPieces();
    let whole = 0;
    let offLattice = 0;
    for (let i = 0; i < instances.count; i++) {
      const part = parts[instances.partIndex[i] ?? -1];
      if (!part) continue;
      const first = firstConnector[i] ?? 0;
      const end = first + part.count;
      const firstPiece = pieces.count;
      for (let k = first; k < end; k++) {
        if (search.matedInside[k] !== 1) {
          if (frames.axis[k] === AXIS_FREE) offLattice++;
          else whole++;
          continue;
        }
        if (frames.axis[k] === AXIS_FREE) continue;
        const found = freeStretch(shapes, frames, search, k, stretch);
        if (found === FREE_STRETCH_OFF_LATTICE) offLattice++;
        else if (found === FREE_STRETCH) {
          exposeUnlessCovered(
            shapes,
            frames,
            search.matedInside,
            pieces,
            k,
            first,
            end,
            firstPiece,
            stretch,
          );
        }
      }
    }
    const exposed = allocateFrames(whole + pieces.count);
    let n = 0;
    let piece = 0;
    for (let k = 0; k < total; k++) {
      if (search.matedInside[k] !== 1) {
        if (frames.axis[k] !== AXIS_FREE) expose(exposed, n++, frames, k, frames.shape[k] ?? 0, 0);
        continue;
      }
      for (; piece < pieces.count && pieces.connector[piece] === k; piece++) {
        expose(exposed, n++, frames, k, pieces.shape[piece] ?? 0, pieces.from[piece] ?? 0);
      }
    }
    const track = exactTrackEnds(trackEnds);
    const instanceStart = new Int32Array(instances.count + 1);
    let connector = 0;
    for (let i = 0; i < instances.count; i++) {
      instanceStart[i] = connector;
      while (connector < n && exposed.instance[connector] === i) connector++;
    }
    instanceStart[instances.count] = n;
    return new ModelConnectors(
      n,
      exposed.shape,
      exposed.gender,
      exposed.source,
      exposed.status,
      exposed.origin,
      exposed.axis,
      exposed.instance,
      exposed.connector,
      search.records.pairs(frames, parts, instances),
      offLattice,
      withoutConnectors,
      trackEnds.length,
      track.heading,
      track.position,
      track.yPlates,
      track.instance,
      instanceStart,
      exactTrackPieces(trackPieces),
    );
  }
}

const FREE_STRETCH = 0;
const NO_FREE_STRETCH = -1;
const FREE_STRETCH_OFF_LATTICE = -2;
const STRETCH_FROM = 0;
const STRETCH_TO = 1;
const STRETCH_FLOATS = 2;
const INITIAL_PIECES = 16;

function freeStretch(
  shapes: SnapShapes,
  frames: Frames,
  search: InternalMates,
  k: number,
  out: Float64Array,
): number {
  const shape = frames.shape[k] ?? 0;
  const length = shapes.length(shape) * SIXTEENTHS_PER_LDU;
  if (frames.gender[k] === GENDER_MALE) {
    const engagedTo = search.maleEngagedTo[k] ?? NO_ENGAGED_TIP;
    if ((shapes.caps(shape) & CAP_FAR) !== 0 || engagedTo >= length) return NO_FREE_STRETCH;
    if (!Number.isInteger(engagedTo)) return FREE_STRETCH_OFF_LATTICE;
    out[STRETCH_FROM] = engagedTo;
    out[STRETCH_TO] = length;
    return FREE_STRETCH;
  }
  const engagedFrom = search.femaleEngagedFrom[k] ?? NO_ENGAGED_ENTRANCE;
  if (engagedFrom <= 0 || engagedFrom >= length) return NO_FREE_STRETCH;
  out[STRETCH_FROM] = 0;
  out[STRETCH_TO] = engagedFrom;
  return FREE_STRETCH;
}

function extentSign(gender: number, axis: number): number {
  return gender === GENDER_MALE ? axisSign(axis) : -axisSign(axis);
}

class OpenEndPieces {
  connector = new Uint32Array(INITIAL_PIECES);
  shape = new Uint16Array(INITIAL_PIECES);
  from = new Float64Array(INITIAL_PIECES);
  to = new Float64Array(INITIAL_PIECES);
  count = 0;

  append(connector: number, shape: number, from: number, to: number): void {
    if (this.count === this.connector.length) {
      this.connector = doubled(this.connector, (length) => new Uint32Array(length));
      this.shape = doubled(this.shape, (length) => new Uint16Array(length));
      this.from = doubled(this.from, (length) => new Float64Array(length));
      this.to = doubled(this.to, (length) => new Float64Array(length));
    }
    const p = this.count++;
    this.connector[p] = connector;
    this.shape[p] = shape;
    this.from[p] = from;
    this.to[p] = to;
  }
}

function coversWhole(
  shapes: SnapShapes,
  frames: Frames,
  k: number,
  from: number,
  to: number,
  other: number,
  otherFrom: number,
  otherTo: number,
): boolean {
  const axis = frames.axis[k] ?? 0;
  if (frames.gender[other] !== frames.gender[k] || frames.axis[other] !== axis) return false;
  const dimension = axisDimension(axis);
  const own = k * VECTOR_FLOATS;
  const theirs = other * VECTOR_FLOATS;
  for (let side = 1; side < VECTOR_FLOATS; side++) {
    const across = (dimension + side) % VECTOR_FLOATS;
    if (frames.origin[theirs + across] !== frames.origin[own + across]) return false;
  }
  const shift =
    ((frames.origin[theirs + dimension] ?? 0) - (frames.origin[own + dimension] ?? 0)) *
    extentSign(frames.gender[k] ?? 0, axis);
  if (from - shift < otherFrom || to - shift > otherTo) return false;
  return shapes.sameSectionsOver(
    frames.shape[k] ?? 0,
    from / SIXTEENTHS_PER_LDU,
    frames.shape[other] ?? 0,
    (from - shift) / SIXTEENTHS_PER_LDU,
    (to - from) / SIXTEENTHS_PER_LDU,
  );
}

function exposeUnlessCovered(
  shapes: SnapShapes,
  frames: Frames,
  matedInside: Uint8Array,
  pieces: OpenEndPieces,
  k: number,
  first: number,
  end: number,
  firstPiece: number,
  stretch: Float64Array,
): void {
  const from = stretch[STRETCH_FROM] ?? 0;
  const to = stretch[STRETCH_TO] ?? 0;
  for (let j = first; j < end; j++) {
    if (j === k || matedInside[j] === 1 || frames.axis[j] === AXIS_FREE) continue;
    const length = shapes.length(frames.shape[j] ?? 0) * SIXTEENTHS_PER_LDU;
    if (coversWhole(shapes, frames, k, from, to, j, 0, length)) return;
  }
  for (let p = firstPiece; p < pieces.count; p++) {
    const other = pieces.connector[p] ?? 0;
    if (coversWhole(shapes, frames, k, from, to, other, pieces.from[p] ?? 0, pieces.to[p] ?? 0)) {
      return;
    }
  }
  const closes = frames.gender[k] === GENDER_MALE ? CAP_ROOT : CAP_FAR;
  pieces.append(
    k,
    shapes.clipped(
      frames.shape[k] ?? 0,
      from / SIXTEENTHS_PER_LDU,
      to / SIXTEENTHS_PER_LDU,
      closes,
    ),
    from,
    to,
  );
}

function expose(
  exposed: Frames,
  n: number,
  frames: Frames,
  k: number,
  shape: number,
  from: number,
): void {
  exposed.shape[n] = shape;
  exposed.gender[n] = frames.gender[k] ?? 0;
  exposed.source[n] = frames.source[k] ?? 0;
  exposed.status[n] = frames.status[k] ?? 0;
  exposed.axis[n] = frames.axis[k] ?? 0;
  exposed.instance[n] = frames.instance[k] ?? 0;
  exposed.connector[n] = frames.connector[k] ?? 0;
  for (let v = 0; v < VECTOR_FLOATS; v++) {
    exposed.origin[n * VECTOR_FLOATS + v] = frames.origin[k * VECTOR_FLOATS + v] ?? 0;
  }
  const axis = frames.axis[k] ?? 0;
  const at = n * VECTOR_FLOATS + axisDimension(axis);
  exposed.origin[at] = (exposed.origin[at] ?? 0) + extentSign(frames.gender[k] ?? 0, axis) * from;
}
