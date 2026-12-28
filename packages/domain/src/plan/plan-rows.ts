import { IdTable } from "../id-table.ts";
import { FACT_STRIDE, clearFacts } from "./plan-facts.ts";
import { BOX_STRIDE, type PlacementKey } from "./plan-rules.ts";
import { locatedLabel, locationText, type LocationArea } from "./location-text.ts";
import type { PlanRegion } from "./plan-region.ts";
import { NO_PLAN_SHAPE, ShapeTable, type PlanShape } from "./plan-shape.ts";
import { NO_MEETINGS } from "./seam-meetings.ts";
import { NOTHING_BESIDE } from "./seam-move-text.ts";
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
const MODULE_CELL_LDU = 640;
const MAX_MODULE_CELLS = 16;

const NO_MODULES: ReadonlyArray<number> = [];

interface ModuleIndex {
  readonly cells: Map<string, number[]>;
  readonly large: number[];
  readonly order: Map<number, number>;
  readonly keys: Map<string, number>;
}
const INITIAL_ROWS = 64;
const INITIAL_SLOTS = 128;

export function notHeld(held: number): boolean {
  return held === NOT_HELD || held === CARRIED_TRACK_NOT_HELD || held === HELD_BY_UNHELD;
}

export function placementLabel(kind: number, base: string, a: number): string {
  return kind === LABEL_NUMBERED ? `${base} #${a}` : base;
}

function grownInt32(
  array: Int32Array<ArrayBuffer>,
  length: number,
  fill = 0,
): Int32Array<ArrayBuffer> {
  const grown = new Int32Array(length).fill(fill);
  grown.set(array);
  return grown;
}

function grownInt16(array: Int16Array<ArrayBuffer>, length: number): Int16Array<ArrayBuffer> {
  const grown = new Int16Array(length);
  grown.set(array);
  return grown;
}

function grownUint8(array: Uint8Array<ArrayBuffer>, length: number): Uint8Array<ArrayBuffer> {
  const grown = new Uint8Array(length);
  grown.set(array);
  return grown;
}

function grownFloat64(array: Float64Array<ArrayBuffer>, length: number): Float64Array<ArrayBuffer> {
  const grown = new Float64Array(length);
  grown.set(array);
  return grown;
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
    this.prev = grownInt32(this.prev, capacity, NO_ROW);
    this.next = grownInt32(this.next, capacity, NO_ROW);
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
  readonly beside: Float64Array[] = Array.from({ length: INITIAL_ROWS }, () => NOTHING_BESIDE);
  readonly shapes = new ShapeTable();
  readonly order = new RowList(INITIAL_ROWS);
  private free = new Int32Array(INITIAL_ROWS);
  private freeCount = 0;
  private allocated = 0;
  private readonly models = new IdTable(INITIAL_SLOTS);
  private moduleIndex: ModuleIndex | null = null;
  private trackRows = new Int32Array(INITIAL_ROWS).fill(NO_ROW);
  private readonly strings = new StringTable();

  add(segment: number, source: number, rank: number): number {
    this.moduleIndex = null;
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
    this.beside[row] = NOTHING_BESIDE;
    clearFacts(this.facts, row * FACT_STRIDE);
    if (segment === TRACK_SEGMENT) this.setTrackRow(source, row);
    else this.models.set(source, row);
    this.order.link(this, row);
    this.count++;
    return row;
  }

  remove(row: number): void {
    this.moduleIndex = null;
    this.order.unlink(this, row);
    const source = this.source[row] ?? 0;
    if (this.segment[row] === TRACK_SEGMENT) this.trackRows[source] = NO_ROW;
    else this.models.delete(source);
    this.outline[row] = null;
    this.carried[row] = null;
    this.trainBlock[row] = null;
    this.meetings[row] = NO_MEETINGS;
    this.beside[row] = NOTHING_BESIDE;
    this.free[this.freeCount++] = row;
    this.count--;
  }

  clear(): void {
    this.moduleIndex = null;
    this.order.clear();
    this.models.clear();
    this.trackRows.fill(NO_ROW);
    this.outline.fill(null);
    this.carried.fill(null);
    this.trainBlock.fill(null);
    this.meetings.fill(NO_MEETINGS);
    this.beside.fill(NOTHING_BESIDE);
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
    this.moduleIndex = null;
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
    );
  }

  areaOf(row: number): LocationArea {
    if (this.boxState[row] === BOX_PLAN_UNREADABLE) {
      return {
        name: this.nameOf(row),
        minX: Number.NaN,
        minZ: Number.NaN,
        maxX: Number.NaN,
        maxZ: Number.NaN,
      };
    }
    const at = row * BOX_STRIDE;
    return {
      name: this.nameOf(row),
      minX: this.box[at] ?? Number.NaN,
      minZ: this.box[at + 2] ?? Number.NaN,
      maxX: this.box[at + 3] ?? Number.NaN,
      maxZ: this.box[at + 5] ?? Number.NaN,
    };
  }

  private modules(): ModuleIndex {
    if (this.moduleIndex !== null) return this.moduleIndex;
    const cells = new Map<string, number[]>();
    const large: number[] = [];
    const order = new Map<number, number>();
    const keys = new Map<string, number>();
    for (let row = this.first(); row !== NO_ROW; row = this.after(row)) {
      if (this.segment[row] !== MODEL_SEGMENT) break;
      order.set(row, order.size);
      keys.set(`${this.chunkKey[row] ?? 0}:${this.slot[row] ?? 0}`, row);
      if (this.boxState[row] === BOX_PLAN_UNREADABLE) continue;
      const at = row * BOX_STRIDE;
      const minX = Math.floor((this.box[at] ?? Number.NaN) / MODULE_CELL_LDU);
      const minZ = Math.floor((this.box[at + 2] ?? Number.NaN) / MODULE_CELL_LDU);
      const maxX = Math.floor((this.box[at + 3] ?? Number.NaN) / MODULE_CELL_LDU);
      const maxZ = Math.floor((this.box[at + 5] ?? Number.NaN) / MODULE_CELL_LDU);
      const count = (maxX - minX + 1) * (maxZ - minZ + 1);
      if (!(count <= MAX_MODULE_CELLS)) {
        if (Number.isFinite(count)) large.push(row);
        continue;
      }
      for (let cx = minX; cx <= maxX; cx++) {
        for (let cz = minZ; cz <= maxZ; cz++) {
          const key = `${cx}:${cz}`;
          const cell = cells.get(key);
          if (cell === undefined) cells.set(key, [row]);
          else cell.push(row);
        }
      }
    }
    this.moduleIndex = { cells, large, order, keys };
    return this.moduleIndex;
  }

  moduleAt(
    x: number,
    z: number,
    self = NO_ROW,
    bottom = Number.POSITIVE_INFINITY,
  ): LocationArea | null {
    const index = this.modules();
    let found = NO_ROW;
    let foundArea = -1;
    let foundBottom = Number.POSITIVE_INFINITY;
    const cell =
      index.cells.get(`${Math.floor(x / MODULE_CELL_LDU)}:${Math.floor(z / MODULE_CELL_LDU)}`) ??
      NO_MODULES;
    for (const candidates of [cell, index.large]) {
      for (const row of candidates) {
        if (row === self) continue;
        const at = row * BOX_STRIDE;
        const minX = this.box[at] ?? Number.NaN;
        const minY =
          this.boxState[row] === BOX_READ ? (this.box[at + 1] ?? Number.NaN) : Number.NaN;
        const minZ = this.box[at + 2] ?? Number.NaN;
        const maxX = this.box[at + 3] ?? Number.NaN;
        const maxZ = this.box[at + 5] ?? Number.NaN;
        if (!(x >= minX && x <= maxX && z >= minZ && z <= maxZ && minY < bottom)) continue;
        const area = (maxX - minX) * (maxZ - minZ);
        const earlier =
          found !== NO_ROW && (index.order.get(row) ?? 0) < (index.order.get(found) ?? 0);
        if (
          minY < foundBottom ||
          (minY === foundBottom && (area > foundArea || (area === foundArea && earlier)))
        ) {
          found = row;
          foundArea = area;
          foundBottom = minY;
        }
      }
    }
    return found === NO_ROW ? null : this.areaOf(found);
  }

  locatedLabelOf(row: number, regions: ReadonlyArray<PlanRegion>): string {
    if (this.labelKind[row] !== LABEL_AT) return this.labelOf(row);
    const area = this.areaOf(row);
    const visible = Number.isFinite(area.minX) && Number.isFinite(area.minZ);
    const x = visible ? area.minX : (this.labelA[row] ?? Number.NaN);
    const z = visible ? area.minZ : (this.labelB[row] ?? Number.NaN);
    const bottom =
      this.boxState[row] === BOX_READ ? (this.box[row * BOX_STRIDE + 1] ?? Number.NaN) : Number.NaN;
    return locatedLabel(
      this.nameOf(row),
      locationText(x, z, regions, (px, pz) =>
        this.moduleAt(px, pz, row, Number.isFinite(bottom) ? bottom : Number.NEGATIVE_INFINITY),
      ),
    );
  }

  modelAtKey(chunkKey: number, slot: number): number {
    return this.modules().keys.get(`${chunkKey}:${slot}`) ?? NO_ROW;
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
    this.chunkKey = grownFloat64(this.chunkKey, capacity);
    this.slot = grownInt32(this.slot, capacity);
    this.ref = grownInt32(this.ref, capacity);
    this.labelBase = grownInt32(this.labelBase, capacity);
    this.labelKind = grownUint8(this.labelKind, capacity);
    this.labelA = grownFloat64(this.labelA, capacity);
    this.labelB = grownFloat64(this.labelB, capacity);
    this.box = grownFloat64(this.box, capacity * BOX_STRIDE);
    this.segment = grownUint8(this.segment, capacity);
    this.source = grownInt32(this.source, capacity);
    this.rank = grownInt32(this.rank, capacity);
    this.boxState = grownUint8(this.boxState, capacity);
    this.unsupported = grownUint8(this.unsupported, capacity);
    this.clearanceNeed = grownInt16(this.clearanceNeed, capacity);
    this.clearanceHas = grownInt16(this.clearanceHas, capacity);
    this.raisedPieces = grownInt32(this.raisedPieces, capacity);
    this.shape = grownInt32(this.shape, capacity, NO_PLAN_SHAPE);
    this.facts = grownInt32(this.facts, capacity * FACT_STRIDE);
    for (let row = this.outline.length; row < capacity; row++) this.outline.push(null);
    for (let row = this.carried.length; row < capacity; row++) this.carried.push(null);
    for (let row = this.trainBlock.length; row < capacity; row++) this.trainBlock.push(null);
    for (let row = this.meetings.length; row < capacity; row++) this.meetings.push(NO_MEETINGS);
    for (let row = this.beside.length; row < capacity; row++) this.beside.push(NOTHING_BESIDE);
    this.free = grownInt32(this.free, capacity);
    this.order.grow(capacity);
    this.capacity = capacity;
  }

  private setTrackRow(index: number, row: number): void {
    if (index >= this.trackRows.length) {
      let length = this.trackRows.length;
      while (length <= index) length *= 2;
      this.trackRows = grownInt32(this.trackRows, length, NO_ROW);
    }
    this.trackRows[index] = row;
  }
}
