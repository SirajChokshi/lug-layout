import { STUD_LDU } from "@brr/math";
import { IdTable } from "../id-table.ts";
import { FACT_STRIDE, clearFacts } from "./plan-facts.ts";
import { BOX_STRIDE, type PlacementKey } from "./plan-rules.ts";
import { NO_PLAN_SHAPE, ShapeTable, type PlanShape } from "./plan-shape.ts";
import { NO_MEETINGS } from "./seam-meetings.ts";
import type { TrackOutline } from "./track-outline.ts";
import type { CarriedTrack, TrainBlock } from "./plan-rules.ts";

export const MODEL_SEGMENT = 0;
export const TRACK_SEGMENT = 1;
export const NO_ROW = -1;
export const HELD = 0;
export const NOT_HELD = 1;
export const CARRIED_TRACK_NOT_HELD = 2;
export const SUPPORT_UNMEASURED = 3;
export const HELD_BY_UNHELD = 4;
export const BOX_READ = 0;
export const BOX_Y_UNREADABLE = 1;
export const BOX_PLAN_UNREADABLE = 2;
export const LABEL_AT = 0;
export const LABEL_NUMBERED = 1;
export const LABEL_NAMED = 2;

const SEGMENTS = 2;
const INITIAL_ROWS = 64;
const INITIAL_SLOTS = 128;

export function notHeld(held: number): boolean {
  return held === NOT_HELD || held === CARRIED_TRACK_NOT_HELD || held === HELD_BY_UNHELD;
}

export function placementLabel(kind: number, base: string, a: number, b: number): string {
  if (kind === LABEL_NUMBERED) return `${base} #${a}`;
  if (kind === LABEL_NAMED) return base;
  return `${base} at stud ${a / STUD_LDU}, ${b / STUD_LDU}`;
}

function grown<T extends Int32Array | Int16Array | Uint8Array | Float64Array>(old: T, next: T): T {
  next.set(old);
  return next;
}

class StringTable {
  private readonly ids = new Map<string, number>();
  private readonly values: string[] = [];

  intern(value: string): number {
    const known = this.ids.get(value);
    if (known !== undefined) return known;
    const id = this.values.length;
    this.values.push(value);
    this.ids.set(value, id);
    return id;
  }

  value(id: number): string {
    return this.values[id] ?? "";
  }
}

export class RowList {
  prev: Int32Array<ArrayBuffer>;
  next: Int32Array<ArrayBuffer>;
  private readonly heads = new Int32Array(SEGMENTS).fill(NO_ROW);
  private readonly tails = new Int32Array(SEGMENTS).fill(NO_ROW);

  constructor(capacity: number) {
    this.prev = new Int32Array(capacity).fill(NO_ROW);
    this.next = new Int32Array(capacity).fill(NO_ROW);
  }

  grow(capacity: number): void {
    if (this.prev.length >= capacity) return;
    this.prev = grown(this.prev, new Int32Array(capacity).fill(NO_ROW));
    this.next = grown(this.next, new Int32Array(capacity).fill(NO_ROW));
  }

  clear(): void {
    this.heads.fill(NO_ROW);
    this.tails.fill(NO_ROW);
  }

  first(): number {
    const models = this.heads[MODEL_SEGMENT] ?? NO_ROW;
    return models === NO_ROW ? (this.heads[TRACK_SEGMENT] ?? NO_ROW) : models;
  }

  after(rows: PlanRows, row: number): number {
    const next = this.next[row] ?? NO_ROW;
    if (next !== NO_ROW || rows.segment[row] === TRACK_SEGMENT) return next;
    return this.heads[TRACK_SEGMENT] ?? NO_ROW;
  }

  link(rows: PlanRows, row: number): void {
    const segment = rows.segment[row] ?? MODEL_SEGMENT;
    const rank = rows.rank[row] ?? 0;
    let before = this.tails[segment] ?? NO_ROW;
    while (before !== NO_ROW && (rows.rank[before] ?? 0) > rank) {
      before = this.prev[before] ?? NO_ROW;
    }
    const after =
      before === NO_ROW ? (this.heads[segment] ?? NO_ROW) : (this.next[before] ?? NO_ROW);
    this.prev[row] = before;
    this.next[row] = after;
    if (before === NO_ROW) this.heads[segment] = row;
    else this.next[before] = row;
    if (after === NO_ROW) this.tails[segment] = row;
    else this.prev[after] = row;
  }

  unlink(rows: PlanRows, row: number): void {
    const segment = rows.segment[row] ?? MODEL_SEGMENT;
    const before = this.prev[row] ?? NO_ROW;
    const after = this.next[row] ?? NO_ROW;
    if (before === NO_ROW) this.heads[segment] = after;
    else this.next[before] = after;
    if (after === NO_ROW) this.tails[segment] = before;
    else this.prev[after] = before;
    this.prev[row] = NO_ROW;
    this.next[row] = NO_ROW;
  }
}

export class PlanRows {
  capacity = INITIAL_ROWS;
  count = 0;
  chunkKey = new Float64Array(INITIAL_ROWS);
  slot = new Int32Array(INITIAL_ROWS);
  ref = new Int32Array(INITIAL_ROWS);
  labelBase = new Int32Array(INITIAL_ROWS);
  labelKind = new Uint8Array(INITIAL_ROWS);
  labelA = new Float64Array(INITIAL_ROWS);
  labelB = new Float64Array(INITIAL_ROWS);
  box = new Float64Array(INITIAL_ROWS * BOX_STRIDE);
  segment = new Uint8Array(INITIAL_ROWS);
  source = new Int32Array(INITIAL_ROWS);
  rank = new Int32Array(INITIAL_ROWS);
  boxState = new Uint8Array(INITIAL_ROWS);
  unsupported = new Uint8Array(INITIAL_ROWS);
  clearanceNeed = new Int16Array(INITIAL_ROWS);
  clearanceHas = new Int16Array(INITIAL_ROWS);
  raisedPieces = new Int32Array(INITIAL_ROWS);
  clearanceTrain = "";
  shape = new Int32Array(INITIAL_ROWS).fill(NO_PLAN_SHAPE);
  facts = new Int32Array(INITIAL_ROWS * FACT_STRIDE);
  readonly outline: Array<TrackOutline | null> = Array.from({ length: INITIAL_ROWS }, () => null);
  readonly carried: Array<CarriedTrack | null> = Array.from({ length: INITIAL_ROWS }, () => null);
  readonly trainBlock: Array<TrainBlock | null> = Array.from({ length: INITIAL_ROWS }, () => null);
  readonly meetings: Float64Array[] = Array.from({ length: INITIAL_ROWS }, () => NO_MEETINGS);
  readonly shapes = new ShapeTable();
  readonly order = new RowList(INITIAL_ROWS);
  private free = new Int32Array(INITIAL_ROWS);
  private freeCount = 0;
  private allocated = 0;
  private readonly models = new IdTable(INITIAL_SLOTS);
  private trackRows = new Int32Array(INITIAL_ROWS).fill(NO_ROW);
  private readonly strings = new StringTable();

  add(segment: number, source: number, rank: number): number {
    const row = this.allocate();
    this.segment[row] = segment;
    this.source[row] = source;
    this.rank[row] = rank;
    this.unsupported[row] = 0;
    this.clearanceNeed[row] = 0;
    this.clearanceHas[row] = 0;
    this.raisedPieces[row] = 0;
    this.shape[row] = NO_PLAN_SHAPE;
    this.outline[row] = null;
    this.carried[row] = null;
    this.trainBlock[row] = null;
    this.meetings[row] = NO_MEETINGS;
    clearFacts(this.facts, row * FACT_STRIDE);
    if (segment === TRACK_SEGMENT) this.setTrackRow(source, row);
    else this.models.set(source, row);
    this.order.link(this, row);
    this.count++;
    return row;
  }

  remove(row: number): void {
    this.order.unlink(this, row);
    const source = this.source[row] ?? 0;
    if (this.segment[row] === TRACK_SEGMENT) this.trackRows[source] = NO_ROW;
    else this.models.delete(source);
    this.outline[row] = null;
    this.carried[row] = null;
    this.trainBlock[row] = null;
    this.meetings[row] = NO_MEETINGS;
    this.free[this.freeCount++] = row;
    this.count--;
  }

  clear(): void {
    this.order.clear();
    this.models.clear();
    this.trackRows.fill(NO_ROW);
    this.outline.fill(null);
    this.carried.fill(null);
    this.trainBlock.fill(null);
    this.meetings.fill(NO_MEETINGS);
    this.freeCount = 0;
    this.allocated = 0;
    this.count = 0;
  }

  find(segment: number, source: number): number {
    if (segment === TRACK_SEGMENT) return this.trackRows[source] ?? NO_ROW;
    return this.models.get(source);
  }

  first(): number {
    return this.order.first();
  }

  after(row: number): number {
    return this.order.after(this, row);
  }

  write(row: number, slot: number, ref: string, labelKind: number, labelBase: string): void {
    this.slot[row] = slot;
    this.ref[row] = this.strings.intern(ref);
    this.labelKind[row] = labelKind;
    this.labelBase[row] = this.strings.intern(labelBase);
  }

  shapeOf(row: number): PlanShape | null {
    return this.shapes.at(this.shape[row] ?? NO_PLAN_SHAPE);
  }

  refOf(row: number): string {
    return this.strings.value(this.ref[row] ?? 0);
  }

  nameOf(row: number): string {
    return this.strings.value(this.labelBase[row] ?? 0);
  }

  labelOf(row: number): string {
    return placementLabel(
      this.labelKind[row] ?? LABEL_AT,
      this.strings.value(this.labelBase[row] ?? 0),
      this.labelA[row] ?? 0,
      this.labelB[row] ?? 0,
    );
  }

  keyOf(row: number): PlacementKey {
    return { chunkKey: this.chunkKey[row] ?? 0, slot: this.slot[row] ?? 0 };
  }

  private allocate(): number {
    if (this.freeCount > 0) return this.free[--this.freeCount] ?? NO_ROW;
    if (this.allocated === this.capacity) this.grow(this.capacity * 2);
    return this.allocated++;
  }

  private grow(capacity: number): void {
    this.chunkKey = grown(this.chunkKey, new Float64Array(capacity));
    this.slot = grown(this.slot, new Int32Array(capacity));
    this.ref = grown(this.ref, new Int32Array(capacity));
    this.labelBase = grown(this.labelBase, new Int32Array(capacity));
    this.labelKind = grown(this.labelKind, new Uint8Array(capacity));
    this.labelA = grown(this.labelA, new Float64Array(capacity));
    this.labelB = grown(this.labelB, new Float64Array(capacity));
    this.box = grown(this.box, new Float64Array(capacity * BOX_STRIDE));
    this.segment = grown(this.segment, new Uint8Array(capacity));
    this.source = grown(this.source, new Int32Array(capacity));
    this.rank = grown(this.rank, new Int32Array(capacity));
    this.boxState = grown(this.boxState, new Uint8Array(capacity));
    this.unsupported = grown(this.unsupported, new Uint8Array(capacity));
    this.clearanceNeed = grown(this.clearanceNeed, new Int16Array(capacity));
    this.clearanceHas = grown(this.clearanceHas, new Int16Array(capacity));
    this.raisedPieces = grown(this.raisedPieces, new Int32Array(capacity));
    this.shape = grown(this.shape, new Int32Array(capacity).fill(NO_PLAN_SHAPE));
    this.facts = grown(this.facts, new Int32Array(capacity * FACT_STRIDE));
    for (let row = this.outline.length; row < capacity; row++) this.outline.push(null);
    for (let row = this.carried.length; row < capacity; row++) this.carried.push(null);
    for (let row = this.trainBlock.length; row < capacity; row++) this.trainBlock.push(null);
    for (let row = this.meetings.length; row < capacity; row++) this.meetings.push(NO_MEETINGS);
    this.free = grown(this.free, new Int32Array(capacity));
    this.order.grow(capacity);
    this.capacity = capacity;
  }

  private setTrackRow(index: number, row: number): void {
    if (index >= this.trackRows.length) {
      let length = this.trackRows.length;
      while (length <= index) length *= 2;
      this.trackRows = grown(this.trackRows, new Int32Array(length).fill(NO_ROW));
    }
    this.trackRows[index] = row;
  }
}
