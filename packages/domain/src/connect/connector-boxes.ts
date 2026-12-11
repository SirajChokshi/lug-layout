import type { LatticePose } from "./candidate-poses.ts";
import { IntKeyMap, MISSING as INT_KEY_MISSING } from "./int-key-map.ts";
import type { ModelConnectors } from "./model-connectors.ts";
import { CHUNK_LDU, PLATE_LDU, SIXTEENTHS_PER_LDU, isRot90, rot90Cos, rot90Sin } from "@brr/math";

const BOX_INTS = 6;
const MIN_X = 0;
const MIN_Y = 1;
const MIN_Z = 2;
const MAX_X = 3;
const MAX_Y = 4;
const MAX_Z = 5;
const ORIGIN_INTS = 3;
const BUCKET_SIXTEENTHS = CHUNK_LDU * SIXTEENTHS_PER_LDU;
const PLATE_SIXTEENTHS = PLATE_LDU * SIXTEENTHS_PER_LDU;
const BUCKET_KEY_INTS = 2;
const NONE = -1;
const INITIAL_SLOTS = 64;
const INITIAL_ENTRIES = 128;
const INITIAL_CANDIDATES = 64;
const STAMP_LIMIT = 2 ** 30;

function bucketOf(sixteenths: number): number {
  return Math.floor(sixteenths / BUCKET_SIXTEENTHS);
}

function localBox(model: ModelConnectors): Int32Array {
  const box = new Int32Array(BOX_INTS);
  if (model.count === 0) {
    box[MIN_X] = 1;
    return box;
  }
  for (let d = 0; d < ORIGIN_INTS; d++) {
    box[MIN_X + d] = model.origin[d] ?? 0;
    box[MAX_X + d] = model.origin[d] ?? 0;
  }
  for (let c = 1; c < model.count; c++) {
    for (let d = 0; d < ORIGIN_INTS; d++) {
      const at = model.origin[c * ORIGIN_INTS + d] ?? 0;
      box[MIN_X + d] = Math.min(box[MIN_X + d] ?? at, at);
      box[MAX_X + d] = Math.max(box[MAX_X + d] ?? at, at);
    }
  }
  return box;
}

function grown(from: Int32Array, capacity: number): Int32Array<ArrayBuffer> {
  const to = new Int32Array(capacity);
  to.set(from);
  return to;
}

export class Candidates {
  list = new Int32Array(INITIAL_CANDIDATES);
  count = 0;

  push(owner: number): void {
    if (this.count === this.list.length) this.list = grown(this.list, this.count * 2);
    this.list[this.count++] = owner;
  }
}

export class ConnectorBoxes {
  private readonly local = new WeakMap<ModelConnectors, Int32Array>();
  private readonly slotOf = new Map<number, number>();
  private slotOwner = new Int32Array(INITIAL_SLOTS);
  private slotBox = new Int32Array(INITIAL_SLOTS * BOX_INTS);
  private slotFirst = new Int32Array(INITIAL_SLOTS);
  private slotStamp = new Int32Array(INITIAL_SLOTS);
  private slots = 0;
  private freeSlot = NONE;
  private readonly buckets = new IntKeyMap(BUCKET_KEY_INTS);
  private readonly key = new Int32Array(BUCKET_KEY_INTS);
  private entrySlot = new Int32Array(INITIAL_ENTRIES);
  private entryNext = new Int32Array(INITIAL_ENTRIES);
  private entryPrev = new Int32Array(INITIAL_ENTRIES);
  private entrySlotNext = new Int32Array(INITIAL_ENTRIES);
  private entryBucketX = new Int32Array(INITIAL_ENTRIES);
  private entryBucketZ = new Int32Array(INITIAL_ENTRIES);
  private entries = 0;
  private freeEntry = NONE;
  private stamp = 0;
  private readonly reached = new Int32Array(BOX_INTS);

  add(owner: number, model: ModelConnectors, pose: LatticePose): void {
    if (this.slotOf.has(owner)) throw new RangeError(`placement ${owner} already has a box`);
    const slot = this.allocateSlot();
    this.slotOf.set(owner, slot);
    this.slotOwner[slot] = owner;
    this.slotStamp[slot] = 0;
    this.slotFirst[slot] = NONE;
    this.measure(model, pose, slot * BOX_INTS);
    const b = slot * BOX_INTS;
    if ((this.slotBox[b + MIN_X] ?? 0) > (this.slotBox[b + MAX_X] ?? 0)) return;
    const bx1 = bucketOf(this.slotBox[b + MAX_X] ?? 0);
    const bz1 = bucketOf(this.slotBox[b + MAX_Z] ?? 0);
    for (let bx = bucketOf(this.slotBox[b + MIN_X] ?? 0); bx <= bx1; bx++) {
      for (let bz = bucketOf(this.slotBox[b + MIN_Z] ?? 0); bz <= bz1; bz++) {
        this.link(slot, bx, bz);
      }
    }
  }

  remove(owner: number): void {
    const slot = this.slotOf.get(owner);
    if (slot === undefined) throw new RangeError(`placement ${owner} has no box`);
    for (let entry = this.slotFirst[slot] ?? NONE; entry !== NONE;) {
      const next = this.entrySlotNext[entry] ?? NONE;
      this.unlink(entry);
      entry = next;
    }
    this.slotOf.delete(owner);
    this.slotFirst[slot] = this.freeSlot;
    this.freeSlot = slot;
  }

  clear(): void {
    this.slotOf.clear();
    this.buckets.clear();
    this.slots = 0;
    this.freeSlot = NONE;
    this.entries = 0;
    this.freeEntry = NONE;
  }

  beginCollecting(): void {
    if (this.stamp >= STAMP_LIMIT) {
      this.slotStamp.fill(0);
      this.stamp = 0;
    }
    this.stamp++;
  }

  collectReaching(owner: number, reach: number, skip: ReadonlySet<number>, out: Candidates): void {
    const slot = this.slotOf.get(owner);
    if (slot === undefined) return;
    this.slotStamp[slot] = this.stamp;
    const b = slot * BOX_INTS;
    if ((this.slotBox[b + MIN_X] ?? 0) > (this.slotBox[b + MAX_X] ?? 0)) return;
    const reached = this.reached;
    for (let d = 0; d < ORIGIN_INTS; d++) {
      reached[MIN_X + d] = (this.slotBox[b + MIN_X + d] ?? 0) - reach;
      reached[MAX_X + d] = (this.slotBox[b + MAX_X + d] ?? 0) + reach;
    }
    const bx1 = bucketOf(reached[MAX_X] ?? 0);
    const bz1 = bucketOf(reached[MAX_Z] ?? 0);
    for (let bx = bucketOf(reached[MIN_X] ?? 0); bx <= bx1; bx++) {
      for (let bz = bucketOf(reached[MIN_Z] ?? 0); bz <= bz1; bz++) {
        this.key[0] = bx;
        this.key[1] = bz;
        for (
          let entry = this.buckets.get(this.key);
          entry !== INT_KEY_MISSING && entry !== NONE;
          entry = this.entryNext[entry] ?? NONE
        ) {
          const other = this.entrySlot[entry] ?? NONE;
          if (this.slotStamp[other] === this.stamp || !this.meetsReached(other)) continue;
          this.slotStamp[other] = this.stamp;
          const placement = this.slotOwner[other] ?? NONE;
          if (!skip.has(placement)) out.push(placement);
        }
      }
    }
  }

  collect(owner: number, skip: ReadonlySet<number>, out: Candidates): void {
    if (skip.has(owner)) return;
    const slot = this.slotOf.get(owner);
    if (slot === undefined || this.slotStamp[slot] === this.stamp) return;
    this.slotStamp[slot] = this.stamp;
    out.push(owner);
  }

  private meetsReached(slot: number): boolean {
    const b = slot * BOX_INTS;
    const reached = this.reached;
    for (let d = 0; d < ORIGIN_INTS; d++) {
      if ((this.slotBox[b + MAX_X + d] ?? 0) < (reached[MIN_X + d] ?? 0)) return false;
      if ((this.slotBox[b + MIN_X + d] ?? 0) > (reached[MAX_X + d] ?? 0)) return false;
    }
    return true;
  }

  private measure(model: ModelConnectors, pose: LatticePose, b: number): void {
    let box = this.local.get(model);
    if (!box) {
      box = localBox(model);
      this.local.set(model, box);
    }
    const lx0 = box[MIN_X] ?? 0;
    const lx1 = box[MAX_X] ?? 0;
    const lz0 = box[MIN_Z] ?? 0;
    const lz1 = box[MAX_Z] ?? 0;
    if (lx0 > lx1) {
      this.slotBox[b + MIN_X] = 1;
      this.slotBox[b + MAX_X] = 0;
      return;
    }
    const rot = isRot90(pose.rot) ? pose.rot : 0;
    const cos = rot90Cos(rot);
    const sin = rot90Sin(rot);
    const x = pose.x * SIXTEENTHS_PER_LDU;
    const y = pose.yPlates * PLATE_SIXTEENTHS;
    const z = pose.z * SIXTEENTHS_PER_LDU;
    this.slotBox[b + MIN_X] = Math.min(cos * lx0, cos * lx1) + Math.min(sin * lz0, sin * lz1) + x;
    this.slotBox[b + MAX_X] = Math.max(cos * lx0, cos * lx1) + Math.max(sin * lz0, sin * lz1) + x;
    this.slotBox[b + MIN_Z] = Math.min(-sin * lx0, -sin * lx1) + Math.min(cos * lz0, cos * lz1) + z;
    this.slotBox[b + MAX_Z] = Math.max(-sin * lx0, -sin * lx1) + Math.max(cos * lz0, cos * lz1) + z;
    this.slotBox[b + MIN_Y] = (box[MIN_Y] ?? 0) + y;
    this.slotBox[b + MAX_Y] = (box[MAX_Y] ?? 0) + y;
  }

  private allocateSlot(): number {
    if (this.freeSlot !== NONE) {
      const slot = this.freeSlot;
      this.freeSlot = this.slotFirst[slot] ?? NONE;
      return slot;
    }
    if (this.slots === this.slotOwner.length) {
      const capacity = this.slots * 2;
      this.slotOwner = grown(this.slotOwner, capacity);
      this.slotBox = grown(this.slotBox, capacity * BOX_INTS);
      this.slotFirst = grown(this.slotFirst, capacity);
      this.slotStamp = grown(this.slotStamp, capacity);
    }
    return this.slots++;
  }

  private link(slot: number, bx: number, bz: number): void {
    const entry = this.allocateEntry();
    this.key[0] = bx;
    this.key[1] = bz;
    const found = this.buckets.get(this.key);
    const head = found === INT_KEY_MISSING ? NONE : found;
    this.entrySlot[entry] = slot;
    this.entryBucketX[entry] = bx;
    this.entryBucketZ[entry] = bz;
    this.entryPrev[entry] = NONE;
    this.entryNext[entry] = head;
    if (head !== NONE) this.entryPrev[head] = entry;
    this.buckets.set(this.key, entry);
    this.entrySlotNext[entry] = this.slotFirst[slot] ?? NONE;
    this.slotFirst[slot] = entry;
  }

  private unlink(entry: number): void {
    const previous = this.entryPrev[entry] ?? NONE;
    const next = this.entryNext[entry] ?? NONE;
    if (previous === NONE) {
      this.key[0] = this.entryBucketX[entry] ?? 0;
      this.key[1] = this.entryBucketZ[entry] ?? 0;
      this.buckets.set(this.key, next);
    } else {
      this.entryNext[previous] = next;
    }
    if (next !== NONE) this.entryPrev[next] = previous;
    this.entryNext[entry] = this.freeEntry;
    this.freeEntry = entry;
  }

  private allocateEntry(): number {
    if (this.freeEntry !== NONE) {
      const entry = this.freeEntry;
      this.freeEntry = this.entryNext[entry] ?? NONE;
      return entry;
    }
    if (this.entries === this.entrySlot.length) {
      const capacity = this.entries * 2;
      this.entrySlot = grown(this.entrySlot, capacity);
      this.entryNext = grown(this.entryNext, capacity);
      this.entryPrev = grown(this.entryPrev, capacity);
      this.entrySlotNext = grown(this.entrySlotNext, capacity);
      this.entryBucketX = grown(this.entryBucketX, capacity);
      this.entryBucketZ = grown(this.entryBucketZ, capacity);
    }
    return this.entries++;
  }
}
