import {
  connectorOriginLdu,
  AXIS_FREE,
  GENDER_MALE,
  VECTOR_FLOATS,
  axisDimension,
  axisSign,
  type ConnectorTable,
} from "./connector-table.ts";
import {
  PLATE_SIXTEENTHS,
  SIXTEENTHS_PER_LDU,
  ZETA16_COEFFICIENT_COUNT,
  type Pose16,
} from "@brr/math";
import { WORLD_TRACK_FRAME, type TrackEnd } from "../track/end-gaps.ts";
import { MatePairs } from "./mate-pairs.ts";
import type { LatticePose } from "./candidate-poses.ts";
import {
  MODEL_TABLE_CLIP_TO_END,
  readModelTable,
  stageModelTable,
  type KernelModelTable,
  type LayoutKernel,
} from "../layout-kernel.ts";
import { turnCos, turnSin } from "./lattice-frame.ts";
import type { SnapShapes } from "./snap-shapes.ts";
import {
  ALL_COORDINATES,
  IdentifiedPoint,
  TRANSFORM_FLOATS,
  identifyPoint,
  type PartInstances,
} from "./submodel-frames.ts";

export const NO_INSTANCE = -1;

export interface ModelTableBuilder {
  readonly kernel: Pick<LayoutKernel, "modelTable">;
  readonly shapes: SnapShapes;
}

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
const INT32_LIMIT = 2 ** 31;
const apartBox = new Float64Array(REGION_FLOATS);

function apart(b: Float64Array): boolean {
  const r = apartBox;
  for (let k = 0; k < VECTOR_FLOATS; k++)
    if ((b[k + VECTOR_FLOATS] ?? 0) < (r[k] ?? 0) || (b[k] ?? 0) > (r[k + VECTOR_FLOATS] ?? 0))
      return true;
  return false;
}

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

  static table(
    kernel: Pick<LayoutKernel, "modelTable">,
    parts: ReadonlyArray<ConnectorTable | null>,
    instances: PartInstances,
    shapes: SnapShapes,
  ): KernelModelTable {
    const staged = stageModelTable(parts, instances, shapes);
    return readModelTable(kernel.modelTable(staged), instances.count);
  }

  static fromParts(
    parts: ReadonlyArray<ConnectorTable | null>,
    instances: PartInstances,
    { kernel, shapes }: ModelTableBuilder,
    trackEnds: ReadonlyArray<TrackEnd> = [],
    trackPieces: ReadonlyArray<ModelTrackPiece> = [],
  ): ModelConnectors {
    const table = ModelConnectors.table(kernel, parts, instances, shapes);
    return ModelConnectors.fromTable(table, parts, instances, shapes, trackEnds, trackPieces);
  }

  static fromTable(
    table: KernelModelTable,
    parts: ReadonlyArray<ConnectorTable | null>,
    instances: Pick<PartInstances, "partIndex">,
    shapes: SnapShapes,
    trackEnds: ReadonlyArray<TrackEnd> = [],
    trackPieces: ReadonlyArray<ModelTrackPiece> = [],
  ): ModelConnectors {
    const n = table.count;
    const shape = new Uint16Array(n);
    const gender = new Uint8Array(n);
    const source = new Uint8Array(n);
    const status = new Uint8Array(n);
    for (let r = 0; r < n; r++) {
      const instance = table.instance[r] ?? 0;
      const part = parts[instances.partIndex[instance] ?? -1];
      if (!part)
        throw new RangeError(`connector ${r} names instance ${instance}, which has no part`);
      const c = table.connector[r] ?? 0;
      shape[r] = part.shape[c] ?? 0;
      gender[r] = part.gender[c] ?? 0;
      source[r] = part.source[c] ?? 0;
      status[r] = part.status[c] ?? 0;
    }
    for (let k = 0; k < table.clipRow.length; k++) {
      const r = table.clipRow[k] ?? 0;
      const whole = shape[r] ?? 0;
      const to = table.clipTo[k] ?? 0;
      shape[r] = shapes.clipped(
        whole,
        (table.clipFrom[k] ?? 0) / SIXTEENTHS_PER_LDU,
        to === MODEL_TABLE_CLIP_TO_END ? shapes.length(whole) : to / SIXTEENTHS_PER_LDU,
        table.clipCloses[k] ?? 0,
      );
    }
    const track = exactTrackEnds(trackEnds);
    return new ModelConnectors(
      n,
      shape,
      gender,
      source,
      status,
      table.origin,
      table.axis,
      table.instance,
      table.connector,
      new MatePairs(
        table.maleInstance,
        table.femaleInstance,
        table.maleConnector,
        table.femaleConnector,
        table.matePass,
        table.mateAxis,
        table.mateOffset,
      ),
      table.offLattice,
      trackEnds.length,
      track.heading,
      track.position,
      track.yPlates,
      track.instance,
      table.instanceStart,
      exactTrackPieces(trackPieces),
    );
  }
}

function extentSign(gender: number, axis: number): number {
  return gender === GENDER_MALE ? axisSign(axis) : -axisSign(axis);
}
