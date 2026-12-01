import { SIXTEENTHS_PER_LDU } from "@brr/math";
import type { LatticePose } from "./candidate-poses.ts";
import {
  AXIS_FREE,
  GENDER_FEMALE,
  GENDER_MALE,
  VECTOR_FLOATS,
  axisDimension,
  axisSign,
  oppositeAxis,
  type ConnectorTable,
} from "./connector-table.ts";
import { IntKeyMap, MISSING } from "./int-key-map.ts";
import {
  PLATE_SIXTEENTHS,
  checkPose,
  isLatticeStud,
  rotatedAxis,
  sixteenths,
  turnCos,
  turnSin,
} from "./lattice-frame.ts";
import type { SnapMating } from "./mating.ts";
import type { ModelConnectors } from "./model-connectors.ts";
import { SECTION_ROUND, type SnapShapes } from "./snap-shapes.ts";

export const NO_SHAFT = -1;
export const ROTATION_INTS = 9;

const X = 0;
const Y = 1;
const Z = 2;
const LINE_KEY_INTS = 3;
const NO_SLOT = MISSING;
const KIND_HOLE = 0;
const KIND_MALE = 1;
const INITIAL_SLOTS = 256;
const INITIAL_LINES = 256;
const INITIAL_BRIDGES = 16;
const NOT_COUNTED = 0;
const NO_GAP = Number.POSITIVE_INFINITY;
const ABUTTING = 0;
const FIRST_ORIENTATION = 0;
const FLIPPED = 1;
const ORIENTATIONS = 2;
const UNGRIPPED_RANK = 1;
const COUNTERBORE_SECTIONS = 3;
const IDENTITY_ROTATION = Int8Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1);

export type SkipOwner = (owner: number) => boolean;

const SKIP_NONE: SkipOwner = () => false;

export function isPinHole(shapes: SnapShapes, shape: number): boolean {
  if (!shapes.slides(shape)) return false;
  const first = shapes.firstSection(shape);
  const count = shapes.sectionCount(shape);
  if (count < COUNTERBORE_SECTIONS) return false;
  let narrowest = Number.POSITIVE_INFINITY;
  for (let s = first; s < first + count; s++) {
    if (shapes.internedCode(s) !== SECTION_ROUND) return false;
    if (s > first && s < first + count - 1) narrowest = Math.min(narrowest, shapes.internedSize(s));
  }
  return (
    narrowest < shapes.internedSize(first) && narrowest < shapes.internedSize(first + count - 1)
  );
}

export interface ShaftPair {
  readonly first: number;
  readonly second: number;
  readonly lambda: number;
}

export interface Shaft {
  readonly pairs: ReadonlyArray<ShaftPair>;
  readonly extent: number;
  readonly connectors: number;
}

function along(table: ConnectorTable, connector: number, dimension: number): number {
  return table.origin[connector * VECTOR_FLOATS + dimension] ?? 0;
}

function sameLine(table: ConnectorTable, a: number, b: number, dimension: number): boolean {
  for (let side = 1; side < VECTOR_FLOATS; side++) {
    const across = (dimension + side) % VECTOR_FLOATS;
    if (along(table, a, across) !== along(table, b, across)) return false;
  }
  return true;
}

export function shaftOf(table: ConnectorTable, shapes: SnapShapes): Shaft | null {
  if (table.count === 0) return null;
  const dimension = axisDimension(table.axis[0] ?? AXIS_FREE);
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (let c = 0; c < table.count; c++) {
    const axis = table.axis[c] ?? AXIS_FREE;
    if (axis === AXIS_FREE || axisDimension(axis) !== dimension) return null;
    if (!sameLine(table, 0, c, dimension)) return null;
    const at = along(table, c, dimension);
    const reach = shapes.length(table.shape[c] ?? 0) * SIXTEENTHS_PER_LDU * axisSign(axis);
    const end = table.gender[c] === GENDER_MALE ? at + reach : at - reach;
    low = Math.min(low, at, end);
    high = Math.max(high, at, end);
  }
  const pairs: ShaftPair[] = [];
  for (let a = 0; a < table.count; a++) {
    if (table.gender[a] !== GENDER_MALE) continue;
    for (let b = a + 1; b < table.count; b++) {
      if (table.gender[b] !== GENDER_MALE) continue;
      const axis = table.axis[a] ?? AXIS_FREE;
      if (table.axis[b] !== oppositeAxis(axis)) continue;
      const lambda = (along(table, b, dimension) - along(table, a, dimension)) * axisSign(axis);
      pairs.push({ first: a, second: b, lambda });
    }
  }
  if (pairs.length === 0) return null;
  return { pairs, extent: high - low, connectors: table.count };
}

export interface ShaftPart {
  readonly table: ConnectorTable;
  readonly shaft: Shaft;
}

export class BridgeShafts {
  readonly count: number;
  readonly part: Int32Array;
  readonly first: Int32Array;
  readonly second: Int32Array;
  readonly lambda: Int32Array;

  constructor(readonly parts: ReadonlyArray<ShaftPart>) {
    const pairs = parts.flatMap((shaftPart, index) =>
      shaftPart.shaft.pairs.map((pair) => ({ index, pair })),
    );
    this.count = pairs.length;
    this.part = Int32Array.from(pairs, ({ index }) => index);
    this.first = Int32Array.from(pairs, ({ pair }) => pair.first);
    this.second = Int32Array.from(pairs, ({ pair }) => pair.second);
    this.lambda = Int32Array.from(pairs, ({ pair }) => pair.lambda);
  }

  table(pair: number): ConnectorTable {
    const shaftPart = this.parts[this.part[pair] ?? NO_SHAFT];
    if (!shaftPart) throw new RangeError(`bridge pair ${pair} names no shaft part`);
    return shaftPart.table;
  }

  shapeOf(pair: number, end: number): number {
    const table = this.table(pair);
    const connector = end === 0 ? (this.first[pair] ?? 0) : (this.second[pair] ?? 0);
    return table.shape[connector] ?? 0;
  }
}

export const NO_BRIDGE_SHAFTS = new BridgeShafts([]);

function unitAlong(axis: number, dimension: number): number {
  return axisDimension(axis) === dimension ? axisSign(axis) : 0;
}

export function rotationTaking(from: number, to: number, out: Int8Array): void {
  if (from === to) {
    out.set(IDENTITY_ROTATION);
    return;
  }
  out.fill(0);
  if (from === oppositeAxis(to)) {
    const pivot = (axisDimension(from) + 1) % VECTOR_FLOATS;
    for (let d = 0; d < VECTOR_FLOATS; d++) out[d * VECTOR_FLOATS + d] = d === pivot ? 1 : -1;
    return;
  }
  const fx = unitAlong(from, X);
  const fy = unitAlong(from, Y);
  const fz = unitAlong(from, Z);
  const tx = unitAlong(to, X);
  const ty = unitAlong(to, Y);
  const tz = unitAlong(to, Z);
  const ux = fy * tz - fz * ty;
  const uy = fz * tx - fx * tz;
  const uz = fx * ty - fy * tx;
  out[0] = ux * ux;
  out[1] = ux * uy - uz;
  out[2] = ux * uz + uy;
  out[3] = uy * ux + uz;
  out[4] = uy * uy;
  out[5] = uy * uz - ux;
  out[6] = uz * ux - uy;
  out[7] = uz * uy + ux;
  out[8] = uz * uz;
}

function grownInt32(array: Int32Array, length: number): Int32Array<ArrayBuffer> {
  const next = new Int32Array(length);
  next.set(array);
  return next;
}

function grownInt8(array: Int8Array, length: number): Int8Array<ArrayBuffer> {
  const next = new Int8Array(length);
  next.set(array);
  return next;
}

export class HoleBridgeReport {
  count = 0;
  heldConnector = new Int32Array(INITIAL_BRIDGES);
  owner = new Int32Array(INITIAL_BRIDGES);
  placedConnector = new Int32Array(INITIAL_BRIDGES);
  shaft = new Int32Array(INITIAL_BRIDGES);
  pair = new Int32Array(INITIAL_BRIDGES);
  flipped = new Int8Array(INITIAL_BRIDGES);
  offset = new Int32Array(INITIAL_BRIDGES);
  pin = new Int32Array(INITIAL_BRIDGES * VECTOR_FLOATS);
  rotation = new Int8Array(INITIAL_BRIDGES * ROTATION_INTS);

  clear(): void {
    this.count = 0;
  }

  get fitted(): number {
    let fitted = 0;
    for (let b = 0; b < this.count; b++) if (this.shaft[b] !== NO_SHAFT) fitted++;
    return fitted;
  }

  claim(): number {
    if (this.count === this.owner.length) {
      const length = this.count * 2;
      this.heldConnector = grownInt32(this.heldConnector, length);
      this.owner = grownInt32(this.owner, length);
      this.placedConnector = grownInt32(this.placedConnector, length);
      this.shaft = grownInt32(this.shaft, length);
      this.pair = grownInt32(this.pair, length);
      this.flipped = grownInt8(this.flipped, length);
      this.offset = grownInt32(this.offset, length);
      this.pin = grownInt32(this.pin, length * VECTOR_FLOATS);
      this.rotation = grownInt8(this.rotation, length * ROTATION_INTS);
    }
    return this.count++;
  }
}

class HeldFaces {
  readonly holes: Int32Array;
  readonly maleStart: Int32Array;
  readonly males: Int32Array;
  readonly target: Int32Array;
  readonly targetGap: Float64Array;

  constructor(model: ModelConnectors, shapes: SnapShapes) {
    const holes: number[] = [];
    const lines = new IntKeyMap(LINE_KEY_INTS);
    const key = new Int32Array(LINE_KEY_INTS);
    const malesOfLine: number[][] = [];
    for (let c = 0; c < model.count; c++) {
      const axis = model.axis[c] ?? AXIS_FREE;
      if (axis === AXIS_FREE) continue;
      const gender = model.gender[c];
      if (gender === GENDER_FEMALE && isPinHole(shapes, model.shape[c] ?? 0)) holes.push(c);
      if (gender !== GENDER_MALE || this.latticeStud(model, c, axis)) continue;
      lineKeyOf(model.origin, c, axis, key);
      let line = lines.get(key);
      if (line === MISSING) {
        line = malesOfLine.length;
        lines.set(key, line);
        malesOfLine.push([]);
      }
      malesOfLine[line]?.push(c);
    }
    this.holes = Int32Array.from(holes);
    const start: number[] = [0];
    const males: number[] = [];
    for (const hole of holes) {
      lineKeyOf(model.origin, hole, model.axis[hole] ?? AXIS_FREE, key);
      const line = lines.get(key);
      if (line !== MISSING) males.push(...(malesOfLine[line] ?? []));
      start.push(males.length);
    }
    this.maleStart = Int32Array.from(start);
    this.males = Int32Array.from(males);
    this.target = new Int32Array(holes.length);
    this.targetGap = new Float64Array(holes.length);
  }

  private latticeStud(model: ModelConnectors, c: number, axis: number): boolean {
    const o = c * VECTOR_FLOATS;
    return isLatticeStud(axis, model.origin[o + X] ?? 0, model.origin[o + Z] ?? 0);
  }
}

function lineKeyOf(origin: Int32Array, c: number, axis: number, key: Int32Array): void {
  const dimension = axisDimension(axis);
  const o = c * VECTOR_FLOATS;
  key[0] = dimension;
  key[1] = origin[o + ((dimension + 1) % VECTOR_FLOATS)] ?? 0;
  key[2] = origin[o + ((dimension + 2) % VECTOR_FLOATS)] ?? 0;
}

class Choice {
  found = false;
  shaft = NO_SHAFT;
  pair = 0;
  flipped = 0;
  offset = 0;
  grips = false;
  rank = 0;
  extent = 0;
  connectors = 0;

  reset(): void {
    this.found = false;
    this.shaft = NO_SHAFT;
  }

  beats(rank: number, extent: number, connectors: number, shaft: number): boolean {
    if (!this.found) return true;
    return (
      (rank - this.rank ||
        extent - this.extent ||
        connectors - this.connectors ||
        shaft - this.shaft) < 0
    );
  }
}

export class HoleBridges {
  private shafts = NO_BRIDGE_SHAFTS;
  private readonly heldFaces = new WeakMap<ModelConnectors, HeldFaces>();
  private readonly lines = new IntKeyMap(LINE_KEY_INTS);
  private readonly key = new Int32Array(LINE_KEY_INTS);
  private lineHead = new Int32Array(INITIAL_LINES).fill(NO_SLOT);
  private lineCount = 0;
  private readonly ownerSlots = new Map<number, Int32Array>();
  private slots = 0;
  private freeSlot = NO_SLOT;
  private slotKind = new Int8Array(INITIAL_SLOTS);
  private slotAxis = new Int8Array(INITIAL_SLOTS);
  private slotAlong = new Int32Array(INITIAL_SLOTS);
  private slotShape = new Int32Array(INITIAL_SLOTS);
  private slotOwner = new Int32Array(INITIAL_SLOTS);
  private slotConnector = new Int32Array(INITIAL_SLOTS);
  private slotLine = new Int32Array(INITIAL_SLOTS);
  private slotNext = new Int32Array(INITIAL_SLOTS).fill(NO_SLOT);
  private slotPrev = new Int32Array(INITIAL_SLOTS).fill(NO_SLOT);
  private claimStamp = new Int32Array(INITIAL_SLOTS);
  private claimHole = new Int32Array(INITIAL_SLOTS);
  private stamp = 0;
  private readonly world = new Int32Array(VECTOR_FLOATS);
  private readonly choice = new Choice();
  private readonly rotation = new Int8Array(ROTATION_INTS);

  constructor(private readonly mating: SnapMating) {}

  useShafts(shafts: BridgeShafts): void {
    this.shafts = shafts;
  }

  get shaftParts(): BridgeShafts {
    return this.shafts;
  }

  insert(model: ModelConnectors, pose: LatticePose, owner: number): void {
    checkPose(pose);
    if (this.ownerSlots.has(owner)) throw new RangeError(`placement ${owner} is already bridged`);
    const shapes = this.mating.shapes;
    const taken: number[] = [];
    for (let c = 0; c < model.count; c++) {
      const local = model.axis[c] ?? AXIS_FREE;
      if (local === AXIS_FREE) continue;
      const gender = model.gender[c];
      const shape = model.shape[c] ?? 0;
      const hole = gender === GENDER_FEMALE && isPinHole(shapes, shape);
      if (!hole && gender !== GENDER_MALE) continue;
      const axis = rotatedAxis(local, pose.rot);
      this.place(model, c, pose, this.world);
      const world = this.world;
      if (!hole && isLatticeStud(axis, world[X] ?? 0, world[Z] ?? 0)) continue;
      taken.push(this.link(axis, shape, owner, c, hole ? KIND_HOLE : KIND_MALE));
    }
    this.ownerSlots.set(owner, Int32Array.from(taken));
  }

  remove(owner: number): void {
    const taken = this.ownerSlots.get(owner);
    if (!taken) throw new RangeError(`placement ${owner} is not bridged`);
    for (let k = 0; k < taken.length; k++) this.unlink(taken[k] ?? NO_SLOT);
    this.ownerSlots.delete(owner);
  }

  clear(): void {
    this.lines.clear();
    this.lineHead.fill(NO_SLOT);
    this.lineCount = 0;
    this.ownerSlots.clear();
    this.slots = 0;
    this.freeSlot = NO_SLOT;
  }

  count(model: ModelConnectors, pose: LatticePose, skip: SkipOwner = SKIP_NONE): number {
    return this.scan(model, pose, skip, null);
  }

  report(
    model: ModelConnectors,
    pose: LatticePose,
    out: HoleBridgeReport,
    skip: SkipOwner = SKIP_NONE,
  ): void {
    out.clear();
    this.scan(model, pose, skip, out);
  }

  private scan(
    model: ModelConnectors,
    pose: LatticePose,
    skip: SkipOwner,
    out: HoleBridgeReport | null,
  ): number {
    if (this.lineCount === 0 || this.shafts === NO_BRIDGE_SHAFTS) return 0;
    const held = this.held(model);
    const holes = held.holes;
    if (holes.length === 0) return 0;
    this.stamp++;
    for (let k = 0; k < holes.length; k++) this.target(model, pose, held, k, skip);
    let bridged = 0;
    for (let k = 0; k < holes.length; k++) {
      const g = held.target[k] ?? NO_SLOT;
      if (g === NO_SLOT || this.claimHole[g] !== k) continue;
      if (this.takenAtPose(model, pose, held, k, g, skip)) continue;
      const gap = held.targetGap[k] ?? 0;
      const hole = holes[k] ?? 0;
      const holeShape = model.shape[hole] ?? 0;
      const placedShape = this.slotShape[g] ?? 0;
      if (out === null) {
        if (this.anyFits(holeShape, placedShape, gap)) bridged++;
        continue;
      }
      this.choose(holeShape, placedShape, gap);
      if (this.choice.found) bridged++;
      this.record(model, pose, hole, g, out);
    }
    return bridged;
  }

  private target(
    model: ModelConnectors,
    pose: LatticePose,
    held: HeldFaces,
    k: number,
    skip: SkipOwner,
  ): void {
    held.target[k] = NO_SLOT;
    const hole = held.holes[k] ?? 0;
    const axis = rotatedAxis(model.axis[hole] ?? AXIS_FREE, pose.rot);
    this.place(model, hole, pose, this.world);
    const line = this.lineOf(axis, this.world);
    if (line === MISSING) return;
    const dimension = axisDimension(axis);
    const sign = axisSign(axis);
    const at = this.world[dimension] ?? 0;
    const facing = oppositeAxis(axis);
    let best = NO_SLOT;
    let bestGap = NO_GAP;
    for (let s = this.lineHead[line] ?? NO_SLOT; s !== NO_SLOT; s = this.slotNext[s] ?? NO_SLOT) {
      if (this.slotKind[s] !== KIND_HOLE || this.slotAxis[s] !== facing) continue;
      if (skip(this.slotOwner[s] ?? NO_SLOT)) continue;
      const gap = ((this.slotAlong[s] ?? 0) - at) * sign;
      if (gap !== ABUTTING || gap >= bestGap) continue;
      best = s;
      bestGap = gap;
    }
    if (best === NO_SLOT) return;
    held.target[k] = best;
    held.targetGap[k] = bestGap;
    if (this.claimStamp[best] === this.stamp) {
      const rival = this.claimHole[best] ?? 0;
      if ((held.targetGap[rival] ?? NO_GAP) <= bestGap) return;
    }
    this.claimStamp[best] = this.stamp;
    this.claimHole[best] = k;
  }

  private takenAtPose(
    model: ModelConnectors,
    pose: LatticePose,
    held: HeldFaces,
    k: number,
    g: number,
    skip: SkipOwner,
  ): boolean {
    const hole = held.holes[k] ?? 0;
    const axis = rotatedAxis(model.axis[hole] ?? AXIS_FREE, pose.rot);
    this.place(model, hole, pose, this.world);
    const at = this.world[axisDimension(axis)] ?? 0;
    const line = this.slotLine[g] ?? NO_SLOT;
    if (this.placedMaleTakes(line, axis, at, model.shape[hole] ?? 0, skip)) return true;
    const placedAxis = this.slotAxis[g] ?? AXIS_FREE;
    const placedAt = this.slotAlong[g] ?? 0;
    const placedShape = this.slotShape[g] ?? 0;
    if (this.placedMaleTakes(line, placedAxis, placedAt, placedShape, skip)) return true;
    const dimension = axisDimension(axis);
    for (let m = held.maleStart[k] ?? 0; m < (held.maleStart[k + 1] ?? 0); m++) {
      const male = held.males[m] ?? 0;
      const maleAxis = rotatedAxis(model.axis[male] ?? AXIS_FREE, pose.rot);
      if (maleAxis !== oppositeAxis(placedAxis)) continue;
      this.place(model, male, pose, this.world);
      const offset = (placedAt - (this.world[dimension] ?? 0)) * axisSign(maleAxis);
      if (this.mating.engages(model.shape[male] ?? 0, placedShape, offset)) return true;
    }
    return false;
  }

  private placedMaleTakes(
    line: number,
    holeAxis: number,
    holeAt: number,
    holeShape: number,
    skip: SkipOwner,
  ): boolean {
    const maleAxis = oppositeAxis(holeAxis);
    const sign = axisSign(maleAxis);
    for (let s = this.lineHead[line] ?? NO_SLOT; s !== NO_SLOT; s = this.slotNext[s] ?? NO_SLOT) {
      if (this.slotKind[s] !== KIND_MALE || this.slotAxis[s] !== maleAxis) continue;
      if (skip(this.slotOwner[s] ?? NO_SLOT)) continue;
      const offset = (holeAt - (this.slotAlong[s] ?? 0)) * sign;
      if (this.mating.engages(this.slotShape[s] ?? 0, holeShape, offset)) return true;
    }
    return false;
  }

  private anyFits(holeShape: number, placedShape: number, gap: number): boolean {
    const shafts = this.shafts;
    for (let p = 0; p < shafts.count; p++) {
      for (let flip = FIRST_ORIENTATION; flip < ORIENTATIONS; flip++) {
        if (!Number.isNaN(this.seat(p, flip, holeShape, placedShape, gap))) return true;
      }
    }
    return false;
  }

  private choose(holeShape: number, placedShape: number, gap: number): void {
    const shafts = this.shafts;
    const choice = this.choice;
    choice.reset();
    for (let p = 0; p < shafts.count; p++) {
      const shaft = shafts.part[p] ?? NO_SHAFT;
      const shaftPart = shafts.parts[shaft];
      if (!shaftPart) continue;
      for (let flip = FIRST_ORIENTATION; flip < ORIENTATIONS; flip++) {
        const offset = this.seat(p, flip, holeShape, placedShape, gap);
        if (Number.isNaN(offset)) continue;
        const into = flip === FLIPPED ? 1 : 0;
        const lambda = shafts.lambda[p] ?? 0;
        const grips =
          this.mating.grips(shafts.shapeOf(p, into), holeShape, offset) &&
          this.mating.grips(shafts.shapeOf(p, 1 - into), placedShape, gap + lambda - offset);
        const rank = grips ? 0 : UNGRIPPED_RANK;
        const { extent, connectors } = shaftPart.shaft;
        if (!choice.beats(rank, extent, connectors, shaft)) continue;
        choice.found = true;
        choice.shaft = shaft;
        choice.pair = p;
        choice.flipped = flip;
        choice.offset = offset;
        choice.grips = grips;
        choice.rank = rank;
        choice.extent = extent;
        choice.connectors = connectors;
      }
    }
  }

  private seat(
    pair: number,
    flip: number,
    holeShape: number,
    placedShape: number,
    gap: number,
  ): number {
    const shafts = this.shafts;
    const into = shafts.shapeOf(pair, flip === FLIPPED ? 1 : 0);
    const across = shafts.shapeOf(pair, flip === FLIPPED ? 0 : 1);
    const reach = gap + (shafts.lambda[pair] ?? 0);
    const near = this.mating.ranges(into, holeShape);
    const far = this.mating.ranges(across, placedShape);
    const nearDeepest = this.deepest(into, holeShape);
    const farDeepest = this.deepest(across, placedShape);
    let best = Number.NaN;
    for (let i = 0; i < near.length; i += 2) {
      for (let j = 0; j < far.length; j += 2) {
        const farLow = Math.max(far[j] ?? 0, 0);
        const farHigh = Math.min(far[j + 1] ?? 0, farDeepest);
        const low = Math.max(near[i] ?? 0, 0, reach - farHigh);
        const high = Math.min(near[i + 1] ?? 0, nearDeepest, reach - farLow);
        if (low > high) continue;
        const centred = Math.min(high, Math.max(low, Math.floor(reach / 2)));
        if (Number.isNaN(best) || Math.abs(2 * centred - reach) < Math.abs(2 * best - reach)) {
          best = centred;
        }
      }
    }
    return best;
  }

  private deepest(male: number, female: number): number {
    const shapes = this.mating.shapes;
    return (shapes.length(male) - shapes.length(female)) * SIXTEENTHS_PER_LDU;
  }

  private record(
    model: ModelConnectors,
    pose: LatticePose,
    hole: number,
    g: number,
    out: HoleBridgeReport,
  ): void {
    const b = out.claim();
    const choice = this.choice;
    out.heldConnector[b] = hole;
    out.owner[b] = this.slotOwner[g] ?? NO_SLOT;
    out.placedConnector[b] = this.slotConnector[g] ?? NO_SLOT;
    out.shaft[b] = choice.found ? choice.shaft : NO_SHAFT;
    out.pair[b] = choice.pair;
    out.flipped[b] = choice.flipped;
    out.offset[b] = choice.offset;
    if (!choice.found) return;
    const shafts = this.shafts;
    const table = shafts.table(choice.pair);
    const into =
      choice.flipped === FLIPPED
        ? (shafts.second[choice.pair] ?? 0)
        : (shafts.first[choice.pair] ?? 0);
    const holeAxis = rotatedAxis(model.axis[hole] ?? AXIS_FREE, pose.rot);
    rotationTaking(table.axis[into] ?? AXIS_FREE, oppositeAxis(holeAxis), this.rotation);
    out.rotation.set(this.rotation, b * ROTATION_INTS);
    this.place(model, hole, pose, this.world);
    const dimension = axisDimension(holeAxis);
    const step = choice.offset * axisSign(holeAxis);
    for (let d = 0; d < VECTOR_FLOATS; d++) {
      let turned = 0;
      for (let e = 0; e < VECTOR_FLOATS; e++) {
        turned +=
          (this.rotation[d * VECTOR_FLOATS + e] ?? 0) *
          (table.origin[into * VECTOR_FLOATS + e] ?? 0);
      }
      const entrance = (this.world[d] ?? 0) + (d === dimension ? step : 0);
      out.pin[b * VECTOR_FLOATS + d] = entrance - turned;
    }
  }

  private held(model: ModelConnectors): HeldFaces {
    let held = this.heldFaces.get(model);
    if (!held) {
      held = new HeldFaces(model, this.mating.shapes);
      this.heldFaces.set(model, held);
    }
    return held;
  }

  private place(model: ModelConnectors, c: number, pose: LatticePose, out: Int32Array): void {
    const o = c * VECTOR_FLOATS;
    const mx = model.origin[o + X] ?? 0;
    const mz = model.origin[o + Z] ?? 0;
    const cos = turnCos(pose.rot);
    const sin = turnSin(pose.rot);
    out[X] = cos * mx + sin * mz + sixteenths(pose.x);
    out[Y] = (model.origin[o + Y] ?? 0) + pose.yPlates * PLATE_SIXTEENTHS;
    out[Z] = -sin * mx + cos * mz + sixteenths(pose.z);
  }

  private lineOf(axis: number, world: Int32Array): number {
    const dimension = axisDimension(axis);
    this.key[0] = dimension;
    this.key[1] = world[(dimension + 1) % VECTOR_FLOATS] ?? 0;
    this.key[2] = world[(dimension + 2) % VECTOR_FLOATS] ?? 0;
    return this.lines.get(this.key);
  }

  private link(
    axis: number,
    shape: number,
    owner: number,
    connector: number,
    kind: number,
  ): number {
    let line = this.lineOf(axis, this.world);
    if (line === MISSING) {
      line = this.lineCount++;
      if (line === this.lineHead.length) {
        const heads = new Int32Array(this.lineHead.length * 2).fill(NO_SLOT);
        heads.set(this.lineHead);
        this.lineHead = heads;
      }
      this.lines.set(this.key, line);
    }
    const slot = this.allocate();
    this.slotKind[slot] = kind;
    this.slotAxis[slot] = axis;
    this.slotAlong[slot] = this.world[axisDimension(axis)] ?? 0;
    this.slotShape[slot] = shape;
    this.slotOwner[slot] = owner;
    this.slotConnector[slot] = connector;
    this.slotLine[slot] = line;
    const head = this.lineHead[line] ?? NO_SLOT;
    this.slotNext[slot] = head;
    this.slotPrev[slot] = NO_SLOT;
    if (head !== NO_SLOT) this.slotPrev[head] = slot;
    this.lineHead[line] = slot;
    return slot;
  }

  private unlink(slot: number): void {
    const next = this.slotNext[slot] ?? NO_SLOT;
    const prev = this.slotPrev[slot] ?? NO_SLOT;
    if (prev === NO_SLOT) this.lineHead[this.slotLine[slot] ?? 0] = next;
    else this.slotNext[prev] = next;
    if (next !== NO_SLOT) this.slotPrev[next] = prev;
    this.claimStamp[slot] = NOT_COUNTED;
    this.slotNext[slot] = this.freeSlot;
    this.freeSlot = slot;
  }

  private allocate(): number {
    if (this.freeSlot !== NO_SLOT) {
      const slot = this.freeSlot;
      this.freeSlot = this.slotNext[slot] ?? NO_SLOT;
      return slot;
    }
    if (this.slots === this.slotKind.length) this.grow();
    return this.slots++;
  }

  private grow(): void {
    const length = this.slotKind.length * 2;
    this.slotKind = grownInt8(this.slotKind, length);
    this.slotAxis = grownInt8(this.slotAxis, length);
    this.slotAlong = grownInt32(this.slotAlong, length);
    this.slotShape = grownInt32(this.slotShape, length);
    this.slotOwner = grownInt32(this.slotOwner, length);
    this.slotConnector = grownInt32(this.slotConnector, length);
    this.slotLine = grownInt32(this.slotLine, length);
    this.slotNext = grownInt32(this.slotNext, length);
    this.slotPrev = grownInt32(this.slotPrev, length);
    this.claimStamp = grownInt32(this.claimStamp, length);
    this.claimHole = grownInt32(this.claimHole, length);
  }
}
