import { SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import {
  CELL_BOX_INTS,
  HEIGHT_BOX_INTS,
  NO_PART_INSTANCE,
  turnedCellBox,
  type CellVolumes,
  type OwnerFilter,
  type PartOverlaps,
  type PlacedPartIndex,
  type PlacedPartVisitor,
} from "../volume-index.ts";
import type { LatticePose } from "./candidate-poses.ts";
import { AXIS_POS_Y, GENDER_MALE, VECTOR_FLOATS } from "./connector-table.ts";
import { IntKeyMap, MISSING } from "./int-key-map.ts";
import { PLATE_SIXTEENTHS, turnCos, turnSin } from "./lattice-frame.ts";
import type { ModelConnectors } from "./model-connectors.ts";

export interface PlacedConnectors {
  readonly model: ModelConnectors;
  readonly pose: LatticePose;
}

export type ConnectorsOf = (owner: number) => PlacedConnectors | undefined;

export const NO_STUD_TOP = -1;

const PAIR_INTS = 3;
const PAIR_OWNER = 0;
const PAIR_HELD = 1;
const PAIR_PLACED = 2;
const MEETING_INTS = 2;
const OVERLAPS = 1;
const INITIAL_PAIRS = 64;
const INITIAL_HELD_PARTS = 64;
const CELL_SIXTEENTHS = STUD_LDU * SIXTEENTHS_PER_LDU;
const BOX_X0 = 0;
const BOX_Z0 = 1;
const BOX_X1 = 2;
const BOX_Z1 = 3;
const BOTTOM = 0;
const ORIGIN_X = 0;
const ORIGIN_Y = 1;
const ORIGIN_Z = 2;
const NO_LIFT = 0x3fffffff;

function widened(values: Int32Array<ArrayBuffer>, needed: number): Int32Array<ArrayBuffer> {
  if (needed <= values.length) return values;
  const next = new Int32Array(Math.max(needed, values.length * 2));
  next.set(values);
  return next;
}

export class StudTopLift implements PartOverlaps, PlacedPartVisitor {
  private readonly seen = new IntKeyMap(PAIR_INTS);
  private readonly key = new Int32Array(PAIR_INTS);
  private readonly meets = new IntKeyMap(MEETING_INTS);
  private readonly meeting = new Int32Array(MEETING_INTS);
  private held: CellVolumes | null = null;
  private heldCell = 0;
  private readonly box = new Int32Array(CELL_BOX_INTS);
  private pairs = new Int32Array(INITIAL_PAIRS * PAIR_INTS);
  private pairCount = 0;
  private stamp = new Int32Array(INITIAL_HELD_PARTS);
  private x0 = new Int32Array(INITIAL_HELD_PARTS);
  private z0 = new Int32Array(INITIAL_HELD_PARTS);
  private x1 = new Int32Array(INITIAL_HELD_PARTS);
  private z1 = new Int32Array(INITIAL_HELD_PARTS);
  private bottom = new Int32Array(INITIAL_HELD_PARTS);
  private generation = 0;

  lowestPlates(
    held: CellVolumes,
    bodies: PlacedPartIndex,
    ignore: OwnerFilter,
    connectorsOf: ConnectorsOf,
  ): number {
    this.seen.clear();
    this.meets.clear();
    this.pairCount = 0;
    this.generation++;
    for (let c = 0; c < held.count; c++) {
      if ((held.topLdu[c] ?? 0) <= (held.bottomLdu[c] ?? 0)) continue;
      this.spanParts(held, c);
      bodies.overlappingParts(held.cellX[c] ?? 0, held.cellZ[c] ?? 0, held, c, ignore, this);
    }
    this.held = held;
    for (let c = 0; c < held.count; c++) {
      if ((held.topLdu[c] ?? 0) <= (held.bottomLdu[c] ?? 0)) continue;
      this.heldCell = c;
      bodies.placedPartsAt(held.cellX[c] ?? 0, held.cellZ[c] ?? 0, c, ignore, this);
    }
    this.held = null;
    let lowest = NO_LIFT;
    for (let k = 0; k < this.pairCount; k++) {
      const at = k * PAIR_INTS;
      const placed = connectorsOf(this.pairs[at + PAIR_OWNER] ?? 0);
      if (!placed) continue;
      lowest = this.lowestStudAbove(
        placed,
        this.pairs[at + PAIR_PLACED] ?? NO_PART_INSTANCE,
        this.pairs[at + PAIR_HELD] ?? NO_PART_INSTANCE,
        lowest,
      );
    }
    return lowest === NO_LIFT ? NO_STUD_TOP : Math.floor(lowest / PLATE_SIXTEENTHS);
  }

  add(owner: number, heldInstance: number, placedInstance: number): void {
    if (heldInstance === NO_PART_INSTANCE || placedInstance === NO_PART_INSTANCE) return;
    const meeting = this.meeting;
    meeting[0] = owner;
    meeting[1] = heldInstance;
    this.meets.set(meeting, OVERLAPS);
  }

  part(owner: number, placedInstance: number): void {
    const held = this.held;
    if (!held || placedInstance === NO_PART_INSTANCE) return;
    const at = held.partsAt[this.heldCell] ?? NO_PART_INSTANCE;
    if (at < 0) return;
    const parts = held.parts;
    const meeting = this.meeting;
    meeting[0] = owner;
    for (let h = parts.start[at] ?? 0; h < (parts.start[at + 1] ?? 0); h++) {
      const heldInstance = parts.instance[h] ?? NO_PART_INSTANCE;
      if (heldInstance === NO_PART_INSTANCE) continue;
      meeting[1] = heldInstance;
      if (this.meets.get(meeting) === MISSING) continue;
      this.keep(owner, heldInstance, placedInstance);
    }
  }

  private keep(owner: number, heldInstance: number, placedInstance: number): void {
    const key = this.key;
    key[PAIR_OWNER] = owner;
    key[PAIR_HELD] = heldInstance;
    key[PAIR_PLACED] = placedInstance;
    if (this.seen.get(key) !== MISSING) return;
    this.seen.set(key, this.pairCount);
    this.pairs = widened(this.pairs, (this.pairCount + 1) * PAIR_INTS);
    this.pairs.set(key, this.pairCount * PAIR_INTS);
    this.pairCount++;
  }

  private spanParts(held: CellVolumes, cell: number): void {
    const at = held.partsAt[cell] ?? NO_PART_INSTANCE;
    if (at < 0) return;
    const parts = held.parts;
    const cellX = (held.cellX[cell] ?? 0) * CELL_SIXTEENTHS;
    const cellZ = (held.cellZ[cell] ?? 0) * CELL_SIXTEENTHS;
    const box = this.box;
    for (let h = parts.start[at] ?? 0; h < (parts.start[at + 1] ?? 0); h++) {
      const instance = parts.instance[h] ?? NO_PART_INSTANCE;
      if (instance === NO_PART_INSTANCE) continue;
      this.hold(instance + 1);
      turnedCellBox(parts.cellBox, h, held.turn, box);
      const x0 = cellX + (box[BOX_X0] ?? 0);
      const z0 = cellZ + (box[BOX_Z0] ?? 0);
      const x1 = cellX + (box[BOX_X1] ?? 0);
      const z1 = cellZ + (box[BOX_Z1] ?? 0);
      const bottom = (parts.heightBox[h * HEIGHT_BOX_INTS + BOTTOM] ?? 0) + held.sixteenthsUp;
      if (this.stamp[instance] !== this.generation) {
        this.stamp[instance] = this.generation;
        this.x0[instance] = x0;
        this.z0[instance] = z0;
        this.x1[instance] = x1;
        this.z1[instance] = z1;
        this.bottom[instance] = bottom;
        continue;
      }
      this.x0[instance] = Math.min(this.x0[instance] ?? x0, x0);
      this.z0[instance] = Math.min(this.z0[instance] ?? z0, z0);
      this.x1[instance] = Math.max(this.x1[instance] ?? x1, x1);
      this.z1[instance] = Math.max(this.z1[instance] ?? z1, z1);
      this.bottom[instance] = Math.min(this.bottom[instance] ?? bottom, bottom);
    }
  }

  private hold(parts: number): void {
    if (parts <= this.stamp.length) return;
    this.stamp = widened(this.stamp, parts);
    this.x0 = widened(this.x0, parts);
    this.z0 = widened(this.z0, parts);
    this.x1 = widened(this.x1, parts);
    this.z1 = widened(this.z1, parts);
    this.bottom = widened(this.bottom, parts);
  }

  private lowestStudAbove(
    placed: PlacedConnectors,
    placedInstance: number,
    heldInstance: number,
    below: number,
  ): number {
    const x0 = this.x0[heldInstance] ?? 0;
    const z0 = this.z0[heldInstance] ?? 0;
    const x1 = this.x1[heldInstance] ?? 0;
    const z1 = this.z1[heldInstance] ?? 0;
    const heldBottom = this.bottom[heldInstance] ?? 0;
    const { model, pose } = placed;
    const cos = turnCos(pose.rot);
    const sin = turnSin(pose.rot);
    const poseX = pose.x * SIXTEENTHS_PER_LDU;
    const poseY = pose.yPlates * PLATE_SIXTEENTHS;
    const poseZ = pose.z * SIXTEENTHS_PER_LDU;
    const origin = model.origin;
    let lowest = below;
    const end = model.instanceStart[placedInstance + 1] ?? 0;
    for (let c = model.instanceStart[placedInstance] ?? 0; c < end; c++) {
      if (model.gender[c] !== GENDER_MALE || model.axis[c] !== AXIS_POS_Y) continue;
      const at = c * VECTOR_FLOATS;
      const lift = (origin[at + ORIGIN_Y] ?? 0) + poseY - heldBottom;
      if (lift <= 0 || lift >= lowest) continue;
      const localX = origin[at + ORIGIN_X] ?? 0;
      const localZ = origin[at + ORIGIN_Z] ?? 0;
      const x = poseX + cos * localX + sin * localZ;
      const z = poseZ - sin * localX + cos * localZ;
      if (x < x0 || x > x1 || z < z0 || z > z1) continue;
      lowest = lift;
    }
    return lowest;
  }
}
