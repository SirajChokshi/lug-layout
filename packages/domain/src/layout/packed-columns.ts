import type { StagedModel } from "./layout-protocol.ts";

const BYTE_CODES = 256;
const SHORT_CODES = 65536;
const ORIGIN_WORDS = 3;
const ATTRIBUTE_WORDS = 5;
const ATTRIBUTE_BYTES = 6;
export const ATTRIBUTE = { shape: 0, gender: 1, source: 2, status: 3, axis: 4 } as const;

type Codes = Uint8Array | Uint16Array;

interface Coded<T extends Int32Array | Float64Array> {
  readonly values: T;
  readonly codes: Codes;
}

interface Attributes {
  readonly table: Int32Array;
  readonly codes: Codes;
}

export interface PackedColumns {
  readonly attributes: Attributes | null;
  readonly origin: Coded<Int32Array> | null;
  readonly matrices: Coded<Float64Array> | null;
  readonly instancesFromStarts: boolean;
}

export const UNPACKED: PackedColumns = {
  attributes: null,
  origin: null,
  matrices: null,
  instancesFromStarts: false,
};

function hashOf(low: number, high: number): number {
  return Math.imul(low ^ Math.imul(high, 0x85ebca6b), 0x9e3779b1) >>> 7;
}

class Coder {
  private slots = new Int32Array(1024);
  private lows = new Uint32Array(512);
  private highs = new Uint32Array(512);
  firsts = new Int32Array(512);
  private codes = new Uint16Array(1024);
  distinct = 0;
  private limit = 0;
  private last = -1;

  begin(length: number, limit: number): void {
    this.slots.fill(0);
    this.distinct = 0;
    this.limit = Math.min(limit, SHORT_CODES);
    this.last = -1;
    if (this.codes.length < length) this.codes = new Uint16Array(length * 2);
  }

  add(at: number, low: number, high: number): boolean {
    const last = this.last;
    if (last >= 0 && this.lows[last] === low && this.highs[last] === high) {
      this.codes[at] = last;
      return true;
    }
    const mask = this.slots.length - 1;
    let slot = hashOf(low, high) & mask;
    for (;;) {
      const code = (this.slots[slot] ?? 0) - 1;
      if (code < 0) break;
      if (this.lows[code] === low && this.highs[code] === high) {
        this.codes[at] = code;
        this.last = code;
        return true;
      }
      slot = (slot + 1) & mask;
    }
    const code = this.distinct;
    if (code >= this.limit) return false;
    this.distinct++;
    this.lows[code] = low;
    this.highs[code] = high;
    this.firsts[code] = at;
    this.slots[slot] = code + 1;
    this.codes[at] = code;
    this.last = code;
    if (this.distinct === this.lows.length) this.grow();
    return true;
  }

  private grow(): void {
    const size = this.lows.length * 2;
    const lows = new Uint32Array(size);
    const highs = new Uint32Array(size);
    const firsts = new Int32Array(size);
    lows.set(this.lows);
    highs.set(this.highs);
    firsts.set(this.firsts);
    this.lows = lows;
    this.highs = highs;
    this.firsts = firsts;
    this.slots = new Int32Array(size * 2);
    const mask = this.slots.length - 1;
    for (let code = 0; code < this.distinct; code++) {
      let slot = hashOf(lows[code] ?? 0, highs[code] ?? 0) & mask;
      while (this.slots[slot] !== 0) slot = (slot + 1) & mask;
      this.slots[slot] = code + 1;
    }
  }

  finish(length: number): Codes {
    const used = this.codes.subarray(0, length);
    return this.distinct <= BYTE_CODES ? Uint8Array.from(used) : used.slice();
  }
}

const coder = new Coder();

function distinctLimit(length: number, width: number): number {
  return Math.floor((length * (width - 2)) / width);
}

function codeInts(column: Int32Array): Coded<Int32Array> | null {
  const limit = distinctLimit(column.length, Int32Array.BYTES_PER_ELEMENT);
  if (limit === 0) return null;
  coder.begin(column.length, limit);
  for (let i = 0; i < column.length; i++) {
    if (!coder.add(i, (column[i] ?? 0) >>> 0, 0)) return null;
  }
  const values = new Int32Array(coder.distinct);
  for (let k = 0; k < values.length; k++) values[k] = column[coder.firsts[k] ?? 0] ?? 0;
  return { values, codes: coder.finish(column.length) };
}

function codeFloats(column: Float64Array): Coded<Float64Array> | null {
  const limit = distinctLimit(column.length, Float64Array.BYTES_PER_ELEMENT);
  if (limit === 0) return null;
  const bits = new Uint32Array(column.buffer, column.byteOffset, column.length * 2);
  coder.begin(column.length, limit);
  for (let i = 0; i < column.length; i++) {
    if (!coder.add(i, bits[i * 2] ?? 0, bits[i * 2 + 1] ?? 0)) return null;
  }
  const distinct = new Uint32Array(coder.distinct * 2);
  for (let k = 0; k < coder.distinct; k++) {
    const i = coder.firsts[k] ?? 0;
    distinct[k * 2] = bits[i * 2] ?? 0;
    distinct[k * 2 + 1] = bits[i * 2 + 1] ?? 0;
  }
  return { values: new Float64Array(distinct.buffer), codes: coder.finish(column.length) };
}

function codeAttributes(model: StagedModel): Attributes | null {
  const { count, shape, gender, source, status, axis } = model;
  if (
    shape.length !== count ||
    gender.length !== count ||
    source.length !== count ||
    status.length !== count ||
    axis.length !== count
  )
    return null;
  const limit = Math.floor((count * (ATTRIBUTE_BYTES - 2)) / (ATTRIBUTE_WORDS * 4));
  if (limit === 0) return null;
  coder.begin(count, limit);
  for (let i = 0; i < count; i++) {
    const low =
      (((gender[i] ?? 0) << 24) |
        ((source[i] ?? 0) << 16) |
        ((status[i] ?? 0) << 8) |
        ((axis[i] ?? 0) & 0xff)) >>>
      0;
    if (!coder.add(i, low, shape[i] ?? 0)) return null;
  }
  const table = new Int32Array(coder.distinct * ATTRIBUTE_WORDS);
  for (let k = 0; k < coder.distinct; k++) {
    const i = coder.firsts[k] ?? 0;
    const at = k * ATTRIBUTE_WORDS;
    table[at + ATTRIBUTE.shape] = shape[i] ?? 0;
    table[at + ATTRIBUTE.gender] = gender[i] ?? 0;
    table[at + ATTRIBUTE.source] = source[i] ?? 0;
    table[at + ATTRIBUTE.status] = status[i] ?? 0;
    table[at + ATTRIBUTE.axis] = axis[i] ?? 0;
  }
  return { table, codes: coder.finish(count) };
}

function followsStarts(model: StagedModel): boolean {
  const { count, instance, instanceStart } = model;
  const instances = instanceStart.length - 1;
  if (count === 0 || instance.length !== count || instances < 1) return false;
  if (instanceStart[0] !== 0 || instanceStart[instances] !== count) return false;
  for (let s = 0; s < instances; s++) {
    const from = instanceStart[s] ?? 0;
    const to = instanceStart[s + 1] ?? 0;
    if (to < from || to > count) return false;
    for (let c = from; c < to; c++) if (instance[c] !== s) return false;
  }
  return true;
}

export function packColumns(model: StagedModel): PackedColumns | null {
  const attributes = codeAttributes(model);
  const origin = model.origin.length === model.count * ORIGIN_WORDS ? codeInts(model.origin) : null;
  const matrices = model.matrices ? codeFloats(model.matrices) : null;
  const instancesFromStarts = followsStarts(model);
  if (!attributes && !origin && !matrices && !instancesFromStarts) return null;
  return { attributes, origin, matrices, instancesFromStarts };
}

const NO_SHAPES = new Uint16Array(0);
const NO_BYTES = new Uint8Array(0);
const NO_AXES = new Int8Array(0);
const NO_ORIGINS = new Int32Array(0);
const NO_INSTANCES = new Uint32Array(0);

export function withoutPacked(packed: PackedColumns, model: StagedModel): StagedModel {
  const { matrices, ...columns } = model;
  return {
    ...columns,
    ...(packed.attributes
      ? { shape: NO_SHAPES, gender: NO_BYTES, source: NO_BYTES, status: NO_BYTES, axis: NO_AXES }
      : {}),
    ...(packed.origin ? { origin: NO_ORIGINS } : {}),
    ...(packed.instancesFromStarts ? { instance: NO_INSTANCES } : {}),
    ...(matrices && !packed.matrices ? { matrices } : {}),
  };
}

export function packedAttribute(
  attributes: Attributes,
  connector: number,
  word: number,
): number | undefined {
  const code = attributes.codes[connector];
  return code === undefined ? undefined : attributes.table[code * ATTRIBUTE_WORDS + word];
}

export function startedInstance(instanceStart: Int32Array, connector: number): number | undefined {
  const instances = instanceStart.length - 1;
  if (connector < 0 || connector >= (instanceStart[instances] ?? 0)) return undefined;
  let low = 0;
  let high = instances - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if ((instanceStart[mid] ?? 0) <= connector) low = mid;
    else high = mid - 1;
  }
  return low;
}

export function unpackColumns(packed: PackedColumns, model: StagedModel): StagedModel {
  const count = model.count;
  let { shape, gender, source, status, axis, origin, instance } = model;
  const attributes = packed.attributes;
  if (attributes) {
    const { table, codes } = attributes;
    shape = new Uint16Array(count);
    gender = new Uint8Array(count);
    source = new Uint8Array(count);
    status = new Uint8Array(count);
    axis = new Int8Array(count);
    for (let i = 0; i < count; i++) {
      const at = (codes[i] ?? 0) * ATTRIBUTE_WORDS;
      shape[i] = table[at + ATTRIBUTE.shape] ?? 0;
      gender[i] = table[at + ATTRIBUTE.gender] ?? 0;
      source[i] = table[at + ATTRIBUTE.source] ?? 0;
      status[i] = table[at + ATTRIBUTE.status] ?? 0;
      axis[i] = table[at + ATTRIBUTE.axis] ?? 0;
    }
  }
  if (packed.origin) {
    const { values, codes } = packed.origin;
    origin = new Int32Array(codes.length);
    for (let i = 0; i < codes.length; i++) origin[i] = values[codes[i] ?? 0] ?? 0;
  }
  if (packed.instancesFromStarts) {
    const starts = model.instanceStart;
    instance = new Uint32Array(count);
    for (let s = 0; s + 1 < starts.length; s++)
      instance.fill(s, starts[s] ?? 0, starts[s + 1] ?? 0);
  }
  return { ...model, shape, gender, source, status, axis, origin, instance };
}

let matrixScratch = new Uint32Array(0);

export function scratchMatrices(coded: Coded<Float64Array>): Float64Array {
  const { values, codes } = coded;
  const words = codes.length * 2;
  if (matrixScratch.length < words) matrixScratch = new Uint32Array(words * 2);
  const from = new Uint32Array(values.buffer, values.byteOffset, values.length * 2);
  const to = matrixScratch;
  for (let i = 0; i < codes.length; i++) {
    const at = (codes[i] ?? 0) * 2;
    to[i * 2] = from[at] ?? 0;
    to[i * 2 + 1] = from[at + 1] ?? 0;
  }
  return new Float64Array(to.buffer, 0, codes.length);
}

export function subsetColumns(
  packed: PackedColumns,
  model: StagedModel,
  kept: ReadonlyArray<number>,
): StagedModel {
  const n = kept.length;
  const shape = new Uint16Array(n);
  const gender = new Uint8Array(n);
  const source = new Uint8Array(n);
  const status = new Uint8Array(n);
  const axis = new Int8Array(n);
  const origin = new Int32Array(n * ORIGIN_WORDS);
  const instance = new Uint32Array(n);
  const attributes = packed.attributes;
  const origins = packed.origin;
  for (let k = 0; k < n; k++) {
    const i = kept[k] ?? 0;
    if (attributes) {
      const at = (attributes.codes[i] ?? 0) * ATTRIBUTE_WORDS;
      shape[k] = attributes.table[at + ATTRIBUTE.shape] ?? 0;
      gender[k] = attributes.table[at + ATTRIBUTE.gender] ?? 0;
      source[k] = attributes.table[at + ATTRIBUTE.source] ?? 0;
      status[k] = attributes.table[at + ATTRIBUTE.status] ?? 0;
      axis[k] = attributes.table[at + ATTRIBUTE.axis] ?? 0;
    } else {
      shape[k] = model.shape[i] ?? 0;
      gender[k] = model.gender[i] ?? 0;
      source[k] = model.source[i] ?? 0;
      status[k] = model.status[i] ?? 0;
      axis[k] = model.axis[i] ?? 0;
    }
    for (let d = 0; d < ORIGIN_WORDS; d++) {
      const from = i * ORIGIN_WORDS + d;
      origin[k * ORIGIN_WORDS + d] = origins
        ? (origins.values[origins.codes[from] ?? 0] ?? 0)
        : (model.origin[from] ?? 0);
    }
    instance[k] = packed.instancesFromStarts
      ? (startedInstance(model.instanceStart, i) ?? 0)
      : (model.instance[i] ?? 0);
  }
  return { ...model, count: n, shape, gender, source, status, axis, origin, instance };
}
