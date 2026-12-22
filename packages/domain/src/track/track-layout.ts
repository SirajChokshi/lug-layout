import {
  attachPose16,
  composePose16,
  pose16,
  zeta16,
  ZETA16_COEFFICIENT_COUNT,
  type Pose16,
} from "@brr/math";
import { BASE_LAYER_ID, LAYER_ID_MAX } from "@brr/schema/world";
import { isGroupTag } from "../world.ts";
import { WORLD_TRACK_FRAME, type TrackFrame } from "./end-gaps.ts";
import { endYPlatesOf, type PiecePlacement } from "./piece-ends.ts";

function grown<T extends { set(from: T): void }>(into: T, from: T): T {
  into.set(from);
  return into;
}

export interface TrackRoute {
  readonly from: number;
  readonly to: number;
}

export interface TrackPieceSpec {
  readonly connectors: ReadonlyArray<Pose16>;
  readonly routes: ReadonlyArray<TrackRoute>;
}

export interface TrackEndRef {
  readonly placement: number;
  readonly connector: number;
}

const INITIAL_CAPACITY = 64;
const INT64_BITS = 64;
const INT16_MIN = -(2 ** 15);
const INT16_MAX = 2 ** 15 - 1;
export const INT8_MIN = -(2 ** 7);
export const INT8_MAX = 2 ** 7 - 1;
const RAMP_CONNECTORS = 2;
const GROUPED = 1;
const OWN_COLOR = -1;
const INT32_MAX = 2 ** 31 - 1;

function isIntegerIn(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

function checkGroupTag(group: number | null): void {
  if (!isGroupTag(group)) throw new RangeError(`track group ${String(group)} is not a group id`);
}

function checkPiece(spec: TrackPieceSpec, index: number): void {
  const connectorCount = spec.connectors.length;
  if (connectorCount === 0) throw new Error(`track piece ${index} has no connectors`);
  for (const { from, to } of spec.routes) {
    const valid =
      Number.isInteger(from) &&
      Number.isInteger(to) &&
      from >= 0 &&
      to >= 0 &&
      from < connectorCount &&
      to < connectorCount &&
      from !== to;
    if (!valid)
      throw new Error(`track piece ${index} has route [${from}, ${to}] outside its connectors`);
  }
}

export class TrackLayout {
  private size = 0;
  private capacity = INITIAL_CAPACITY;
  private pieceOf = new Uint32Array(INITIAL_CAPACITY);
  private headingOf = new Uint8Array(INITIAL_CAPACITY);
  private yPlatesOf = new Int16Array(INITIAL_CAPACITY);
  private riseOf = new Int8Array(INITIAL_CAPACITY);
  private positionOf = new BigInt64Array(INITIAL_CAPACITY * ZETA16_COEFFICIENT_COUNT);
  private frameOf = new Uint32Array(INITIAL_CAPACITY);
  private layerOf = new Uint16Array(INITIAL_CAPACITY);
  private groupedOf = new Uint8Array(INITIAL_CAPACITY);
  private groupOf = new Uint32Array(INITIAL_CAPACITY);
  private colorOf = new Int32Array(INITIAL_CAPACITY);
  private readonly frames = new Map<number, TrackFrame>([
    [WORLD_TRACK_FRAME.id, WORLD_TRACK_FRAME],
  ]);

  constructor(readonly pieces: ReadonlyArray<TrackPieceSpec>) {
    pieces.forEach(checkPiece);
  }

  get count(): number {
    return this.size;
  }

  place(
    piece: number,
    placement: Pose16,
    yPlates: number,
    risePlates = 0,
    frame: TrackFrame = WORLD_TRACK_FRAME,
  ): number {
    return this.insert(this.size, piece, placement, yPlates, risePlates, frame);
  }

  insert(
    at: number,
    piece: number,
    placement: Pose16,
    yPlates: number,
    risePlates = 0,
    frame: TrackFrame = WORLD_TRACK_FRAME,
    layer = BASE_LAYER_ID,
    group: number | null = null,
    color: number | null = null,
  ): number {
    if (!isIntegerIn(at, 0, this.size)) {
      throw new RangeError(`track placement ${at} is outside 0-${this.size}`);
    }
    const spec = this.pieces[piece];
    if (!spec || !Number.isInteger(piece))
      throw new RangeError(`track piece ${piece} is not in the layout's piece table`);
    if (!isIntegerIn(yPlates, INT16_MIN, INT16_MAX)) {
      throw new RangeError(`track height ${yPlates} plates is not an int16`);
    }
    if (!isIntegerIn(risePlates, INT8_MIN, INT8_MAX)) {
      throw new RangeError(`track rise ${risePlates} plates is not an int8`);
    }
    if (risePlates !== 0 && spec.connectors.length !== RAMP_CONNECTORS) {
      throw new RangeError(
        `track piece ${piece} has ${spec.connectors.length} ends, so it can only be laid level`,
      );
    }
    if (!isIntegerIn(yPlates + risePlates, INT16_MIN, INT16_MAX)) {
      throw new RangeError(`track end height ${yPlates + risePlates} plates is not an int16`);
    }
    if (!isIntegerIn(layer, 0, LAYER_ID_MAX)) {
      throw new RangeError(`track layer ${layer} is not a layer id`);
    }
    checkGroupTag(group);
    if (color !== null && !isIntegerIn(color, 0, INT32_MAX)) {
      throw new RangeError(`track colour ${color} is not an LDraw colour code`);
    }
    for (const coefficient of placement.position) {
      if (BigInt.asIntN(INT64_BITS, coefficient) !== coefficient) {
        throw new RangeError(`track position coefficient ${coefficient} does not fit int64 studs`);
      }
    }
    const known = this.frames.get(frame.id);
    if (known && (known.xLdu !== frame.xLdu || known.zLdu !== frame.zLdu)) {
      throw new RangeError(`track frame ${frame.id} is already placed at another offset`);
    }
    if (!Number.isInteger(frame.id) || frame.id < 0) {
      throw new RangeError(`track frame ${frame.id} is not a non-negative integer`);
    }
    this.frames.set(frame.id, frame);
    if (this.size === this.capacity) this.grow();
    this.moveTail(at, at + 1);
    this.size++;
    this.frameOf[at] = frame.id;
    this.pieceOf[at] = piece;
    this.headingOf[at] = pose16(placement.position, placement.heading).heading;
    this.yPlatesOf[at] = yPlates;
    this.riseOf[at] = risePlates;
    this.layerOf[at] = layer;
    this.writeGroup(at, group);
    this.colorOf[at] = color ?? OWN_COLOR;
    this.positionOf.set(placement.position, at * ZETA16_COEFFICIENT_COUNT);
    return at;
  }

  remove(placement: number): void {
    this.checkPlacement(placement);
    const frame = this.frameOf[placement] ?? WORLD_TRACK_FRAME.id;
    this.moveTail(placement + 1, placement);
    this.size--;
    if (frame !== WORLD_TRACK_FRAME.id && !this.frameOf.subarray(0, this.size).includes(frame)) {
      this.frames.delete(frame);
    }
  }

  private moveTail(from: number, to: number): void {
    this.frameOf.copyWithin(to, from, this.size);
    this.pieceOf.copyWithin(to, from, this.size);
    this.headingOf.copyWithin(to, from, this.size);
    this.yPlatesOf.copyWithin(to, from, this.size);
    this.riseOf.copyWithin(to, from, this.size);
    this.layerOf.copyWithin(to, from, this.size);
    this.groupedOf.copyWithin(to, from, this.size);
    this.groupOf.copyWithin(to, from, this.size);
    this.colorOf.copyWithin(to, from, this.size);
    this.positionOf.copyWithin(
      to * ZETA16_COEFFICIENT_COUNT,
      from * ZETA16_COEFFICIENT_COUNT,
      this.size * ZETA16_COEFFICIENT_COUNT,
    );
  }

  attach(piece: number, connector: number, target: TrackEndRef): number {
    const local = this.pieces[piece]?.connectors[connector];
    if (!local) throw new RangeError(`track piece ${piece} has no connector ${connector}`);
    const placement = attachPose16(local, this.connectorPose(target.placement, target.connector));
    return this.place(
      piece,
      placement,
      this.endYPlates(target.placement, target.connector),
      0,
      this.frame(target.placement),
    );
  }

  piece(placement: number): number {
    this.checkPlacement(placement);
    return this.pieceOf[placement] ?? 0;
  }

  yPlates(placement: number): number {
    this.checkPlacement(placement);
    return this.yPlatesOf[placement] ?? 0;
  }

  frame(placement: number): TrackFrame {
    this.checkPlacement(placement);
    return this.frames.get(this.frameOf[placement] ?? WORLD_TRACK_FRAME.id) ?? WORLD_TRACK_FRAME;
  }

  rise(placement: number): number {
    this.checkPlacement(placement);
    return this.riseOf[placement] ?? 0;
  }

  layer(placement: number): number {
    this.checkPlacement(placement);
    return this.layerOf[placement] ?? BASE_LAYER_ID;
  }

  group(placement: number): number | null {
    this.checkPlacement(placement);
    return this.groupedOf[placement] === GROUPED ? (this.groupOf[placement] ?? 0) : null;
  }

  color(placement: number): number | null {
    this.checkPlacement(placement);
    const color = this.colorOf[placement] ?? OWN_COLOR;
    return color === OWN_COLOR ? null : color;
  }

  regroup(placement: number, group: number | null): void {
    this.checkPlacement(placement);
    checkGroupTag(group);
    this.writeGroup(placement, group);
  }

  private writeGroup(placement: number, group: number | null): void {
    this.groupedOf[placement] = group === null ? 0 : GROUPED;
    this.groupOf[placement] = group ?? 0;
  }

  endYPlates(placement: number, connector: number): number {
    const connectorCount = this.pieces[this.piece(placement)]?.connectors.length ?? 0;
    if (!isIntegerIn(connector, 0, connectorCount - 1)) {
      throw new RangeError(`placement ${placement} has no connector ${connector}`);
    }
    return endYPlatesOf(this.yPlates(placement), this.rise(placement), connector);
  }

  sameRow(placement: number, other: PiecePlacement): boolean {
    this.checkPlacement(placement);
    if (
      this.pieceOf[placement] !== other.piece ||
      this.headingOf[placement] !== other.pose.heading ||
      this.yPlatesOf[placement] !== other.yPlates ||
      this.riseOf[placement] !== other.rise
    ) {
      return false;
    }
    const frame = this.frames.get(this.frameOf[placement] ?? WORLD_TRACK_FRAME.id);
    if (
      frame?.id !== other.frame.id ||
      frame.xLdu !== other.frame.xLdu ||
      frame.zLdu !== other.frame.zLdu
    ) {
      return false;
    }
    const offset = placement * ZETA16_COEFFICIENT_COUNT;
    const position = other.pose.position;
    for (let k = 0; k < ZETA16_COEFFICIENT_COUNT; k++) {
      if (this.positionOf[offset + k] !== position[k]) return false;
    }
    return true;
  }

  copyPosition(placement: number, out: bigint[]): number {
    this.checkPlacement(placement);
    const offset = placement * ZETA16_COEFFICIENT_COUNT;
    for (let k = 0; k < ZETA16_COEFFICIENT_COUNT; k++) out[k] = this.positionOf[offset + k] ?? 0n;
    return this.headingOf[placement] ?? 0;
  }

  pose(placement: number): Pose16 {
    this.checkPlacement(placement);
    const offset = placement * ZETA16_COEFFICIENT_COUNT;
    return pose16(
      zeta16(Array.from(this.positionOf.subarray(offset, offset + ZETA16_COEFFICIENT_COUNT))),
      this.headingOf[placement] ?? 0,
    );
  }

  connectorPose(placement: number, connector: number): Pose16 {
    const local = this.pieces[this.piece(placement)]?.connectors[connector];
    if (!local) throw new RangeError(`placement ${placement} has no connector ${connector}`);
    return composePose16(this.pose(placement), local);
  }

  private checkPlacement(placement: number): void {
    if (!Number.isInteger(placement) || placement < 0 || placement >= this.size) {
      throw new RangeError(`track placement ${placement} does not exist`);
    }
  }

  private grow(): void {
    this.capacity *= 2;
    this.pieceOf = grown(new Uint32Array(this.capacity), this.pieceOf);
    this.headingOf = grown(new Uint8Array(this.capacity), this.headingOf);
    this.yPlatesOf = grown(new Int16Array(this.capacity), this.yPlatesOf);
    this.riseOf = grown(new Int8Array(this.capacity), this.riseOf);
    this.positionOf = grown(
      new BigInt64Array(this.capacity * ZETA16_COEFFICIENT_COUNT),
      this.positionOf,
    );
    this.frameOf = grown(new Uint32Array(this.capacity), this.frameOf);
    this.layerOf = grown(new Uint16Array(this.capacity), this.layerOf);
    this.groupedOf = grown(new Uint8Array(this.capacity), this.groupedOf);
    this.groupOf = grown(new Uint32Array(this.capacity), this.groupOf);
    this.colorOf = grown(new Int32Array(this.capacity), this.colorOf);
  }
}
