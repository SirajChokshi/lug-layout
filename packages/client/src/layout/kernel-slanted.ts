import type { ConnectorTable } from "@brr/domain";
import { SIXTEENTHS_PER_LDU } from "@brr/math";
import type { Placeable } from "../edit/placeable.ts";

export const SLANTED_CONNECTOR_FLOATS = 11;
export const SLANTED_JOINT_FLOATS = 7;
const SLANTED_PART_FLOATS = 13;
const SEAT_HEADER_FLOATS = 13;
const PLACED_POSE_FLOATS = 7;
const MODEL_HEADER_FLOATS = 2;
const MATRIX_FLOATS = 12;
const RAW_CONNECTOR_FLOATS = 9;
const FREE_AXIS = -1;
const SLANTED_FLAG = 10;
const GENDER = 7;
const FEMALE = 1;
export const SEAT_TURN = 0;
export const SEAT_SHIFT = 9;
export const SEAT_POSE = 12;
export const SEAT_WRAPPED = 19;
export const SEAT_WRAPPER_SHIFT = 20;
export const SETTLE_FOLDED = 0;
export const SETTLE_POSE = 3;
export const SETTLE_MOVED = 7;
const SOURCE_SHIFT_FLOATS = 3;
const SETTLE_INPUT_FLOATS = 10;

const AXIS_VECTORS = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
] as const;

export interface SlantedSource {
  readonly count: number;
  readonly partIndex: ArrayLike<number>;
  readonly matrices: Float64Array;
}

export function rawSlanted(
  tables: ReadonlyArray<ConnectorTable | null>,
  instances: SlantedSource,
): Float64Array {
  let connectors = 0;
  for (let i = 0; i < instances.count; i++) {
    connectors += tables[instances.partIndex[i] ?? -1]?.count ?? 0;
  }
  const out = new Float64Array(
    MODEL_HEADER_FLOATS + instances.count * MATRIX_FLOATS + connectors * RAW_CONNECTOR_FLOATS,
  );
  out[0] = instances.count;
  out[1] = connectors;
  out.set(instances.matrices.subarray(0, instances.count * MATRIX_FLOATS), MODEL_HEADER_FLOATS);
  let at = MODEL_HEADER_FLOATS + instances.count * MATRIX_FLOATS;
  for (let i = 0; i < instances.count; i++) {
    const table = tables[instances.partIndex[i] ?? -1];
    if (!table) continue;
    for (let c = 0; c < table.count; c++, at += RAW_CONNECTOR_FLOATS) {
      const code = table.axis[c] ?? FREE_AXIS;
      const free = code === FREE_AXIS;
      const axis = free ? null : AXIS_VECTORS[code];
      out[at] = i;
      for (let k = 0; k < 3; k++) {
        const v = c * 3 + k;
        out[at + 1 + k] = free
          ? (table.originFree[v] ?? 0)
          : (table.origin[v] ?? 0) / SIXTEENTHS_PER_LDU;
        out[at + 4 + k] = free ? (table.axisFree[v] ?? 0) : (axis?.[k] ?? 0);
      }
      out[at + 7] = table.shape[c] ?? 0;
      out[at + 8] = table.gender[c] ?? 0;
    }
  }
  return out;
}

export function posedParts({
  partTransforms: { count, partIndex, matrices },
}: Pick<Placeable, "partTransforms">): Float64Array {
  const parts = new Float64Array(1 + count * SLANTED_PART_FLOATS);
  parts[0] = count;
  for (let i = 0; i < count; i++) {
    const at = 1 + i * SLANTED_PART_FLOATS;
    parts[at] = partIndex[i] ?? 0;
    parts.set(matrices.subarray(i * MATRIX_FLOATS, (i + 1) * MATRIX_FLOATS), at + 1);
  }
  return parts;
}

export function rawHasSlanted(raw: Float64Array): boolean {
  const instances = raw[0] ?? 0;
  const connectors = raw[1] ?? 0;
  const matrices = MODEL_HEADER_FLOATS;
  let at = matrices + instances * MATRIX_FLOATS;
  for (let c = 0; c < connectors; c++, at += RAW_CONNECTOR_FLOATS) {
    const m = matrices + (raw[at] ?? 0) * MATRIX_FLOATS;
    let axes = 0;
    for (let r = 0; r < 3; r++) {
      const v =
        (raw[m + r * 4] ?? 0) * (raw[at + 4] ?? 0) +
        (raw[m + r * 4 + 1] ?? 0) * (raw[at + 5] ?? 0) +
        (raw[m + r * 4 + 2] ?? 0) * (raw[at + 6] ?? 0);
      if (Math.abs(v) > 1e-6) axes++;
    }
    if (axes > 1) return true;
  }
  return false;
}

export function hasSlanted(connectors: Float64Array): boolean {
  for (let at = SLANTED_FLAG; at < connectors.length; at += SLANTED_CONNECTOR_FLOATS) {
    if (connectors[at] === 1) return true;
  }
  return false;
}

export interface SlantedEngine {
  slantedSeat(staged: Float64Array): Float64Array | null;
  slantedSettle(staged: Float64Array): Float64Array;
}

export class SlantedSeatQuery {
  private staged = new Float64Array(SEAT_HEADER_FLOATS);
  private readonly settleInput = new Float64Array(SETTLE_INPUT_FLOATS);
  private at = SEAT_HEADER_FLOATS;
  private groups = 0;
  private held: Float64Array = new Float64Array(0);
  slantedNear = false;

  begin(
    held: Float64Array,
    body: readonly [number, number],
    heldRot: number,
    ray: ArrayLike<number>,
    reach: number,
  ): void {
    this.reserve(SEAT_HEADER_FLOATS + SOURCE_SHIFT_FLOATS);
    const out = this.staged;
    out[0] = 0;
    out[1] = 0;
    out[2] = heldRot & 3;
    out[3] = reach;
    for (let k = 0; k < 6; k++) out[4 + k] = ray[k] ?? 0;
    out[10] = body[0];
    out[11] = body[1] >>> 0;
    out[12] = Math.floor(body[1] / 2 ** 32);
    this.held = held;
    this.at = SEAT_HEADER_FLOATS;
    this.groups = 0;
    this.slantedNear = false;
  }

  place(
    owner: number,
    body: readonly [number, number],
    x: number,
    y: number,
    z: number,
    rot: number,
  ): void {
    this.reserve(this.at + PLACED_POSE_FLOATS + SOURCE_SHIFT_FLOATS);
    const out = this.staged;
    const at = this.at;
    out[at] = owner;
    out[at + 1] = body[1] >>> 0;
    out[at + 2] = Math.floor(body[1] / 2 ** 32);
    out[at + 3] = x;
    out[at + 4] = y;
    out[at + 5] = z;
    out[at + 6] = rot;
    this.at = at + PLACED_POSE_FLOATS;
    this.groups++;
    out[1] = this.groups;
    this.slantedNear = true;
  }

  seat(
    kernel: SlantedEngine,
    sourceShift: ArrayLike<number>,
    seatOffset: ArrayLike<number> | null = null,
  ): Float64Array | null {
    if (!this.slantedNear || this.groups === 0 || this.heldStandsOn()) return null;
    this.reserve(this.at + SOURCE_SHIFT_FLOATS);
    const out = this.staged;
    const shift = this.at;
    for (let k = 0; k < SOURCE_SHIFT_FLOATS; k++)
      out[shift + k] = (sourceShift[k] ?? 0) + (seatOffset?.[k] ?? 0);
    return kernel.slantedSeat(out);
  }

  private heldStandsOn(): boolean {
    const held = this.held;
    for (let at = 0; at < held.length; at += SLANTED_CONNECTOR_FLOATS) {
      if (
        held[at + GENDER] === FEMALE &&
        held[at + SLANTED_FLAG] !== 1 &&
        (held[at + 4] ?? 0) < 0 &&
        held[at + 3] === 0 &&
        held[at + 5] === 0
      )
        return true;
    }
    return false;
  }

  settle(
    kernel: SlantedEngine,
    pose: ArrayLike<number>,
    variantShift: ArrayLike<number>,
    folded: ArrayLike<number>,
  ): Float64Array {
    const input = this.settleInput;
    for (let k = 0; k < 4; k++) input[k] = pose[k] ?? 0;
    for (let k = 0; k < 3; k++) {
      input[4 + k] = variantShift[k] ?? 0;
      input[7 + k] = folded[k] ?? 0;
    }
    return kernel.slantedSettle(input);
  }

  private reserve(length: number): void {
    if (this.staged.length >= length) return;
    const grown = new Float64Array(Math.max(length, this.staged.length * 2));
    grown.set(this.staged);
    this.staged = grown;
  }
}
