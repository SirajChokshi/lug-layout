import type { IKeptModelResults, KernelShapes } from "@brr/domain";
const VERSION = 2;
const BUDGET_BYTES = 64 * 1024 * 1024;
const WRITE_DELAY_MS = 1000;
const RAW_CONNECTOR_FLOATS = 9;
const RAW_SHAPE = 7;
const RESULT_FLOATS = 11;
const RESULT_SHAPE = 6;
const MATRIX_FLOATS = 12;
const HEADER_FLOATS = 2;

interface Entry {
  readonly input: Float64Array;
  readonly result: Float64Array;
}

interface Normalized {
  readonly input: Float64Array;
  readonly shapes: number[];
  readonly local: Map<number, number>;
  readonly key: string;
}

function fingerprint(values: Float64Array): string {
  const words = new Uint32Array(values.buffer, values.byteOffset, values.byteLength / 4);
  let a = 2166136261;
  let b = 5381;
  for (let i = 0; i < words.length; i++) {
    const x = words[i] ?? 0;
    a = Math.imul(a ^ x, 16777619);
    b = Math.imul(b + x, 2246822519);
  }
  return `${values.length}:${a >>> 0}:${b >>> 0}`;
}

function same(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  const x = new Uint32Array(a.buffer, a.byteOffset, a.byteLength / 4);
  const y = new Uint32Array(b.buffer, b.byteOffset, b.byteLength / 4);
  for (let i = 0; i < x.length; i++) {
    if (x[i] !== y[i]) return false;
  }
  return true;
}

function normalize(raw: Float64Array, shapes: KernelShapes): Normalized | null {
  const instances = raw[0] ?? -1;
  const connectors = raw[1] ?? -1;
  const start = HEADER_FLOATS + instances * MATRIX_FLOATS;
  if (
    !Number.isInteger(instances) ||
    !Number.isInteger(connectors) ||
    instances < 0 ||
    connectors < 0 ||
    start + connectors * RAW_CONNECTOR_FLOATS !== raw.length
  ) {
    return null;
  }
  const local = new Map<number, number>();
  const actual: number[] = [];
  const normalized = raw.slice();
  for (let at = start; at < raw.length; at += RAW_CONNECTOR_FLOATS) {
    const shape = raw[at + RAW_SHAPE] ?? -1;
    let index = local.get(shape);
    if (index === undefined) {
      if (!Number.isInteger(shape) || shape < 0 || shape >= shapes.count) return null;
      index = actual.length;
      local.set(shape, index);
      actual.push(shape);
    }
    normalized[at + RAW_SHAPE] = index;
  }
  const definition: number[] = [];
  for (const shape of actual) {
    const group = shapes.groupName(shape);
    const first = shapes.firstSection(shape);
    const count = shapes.sectionCount(shape);
    definition.push(shapes.caps(shape), shapes.slides(shape) ? 1 : 0, count, group.length);
    for (let i = 0; i < group.length; i++) definition.push(group.charCodeAt(i));
    for (let s = first; s < first + count; s++) {
      definition.push(shapes.internedCode(s), shapes.internedSize(s), shapes.span(s));
    }
  }
  const input = new Float64Array(1 + definition.length + normalized.length);
  input[0] = definition.length;
  input.set(definition, 1);
  input.set(normalized, 1 + definition.length);
  return { input, shapes: actual, local, key: fingerprint(input) };
}

function sizeOf(entry: Entry): number {
  return entry.input.byteLength + entry.result.byteLength;
}

function encode(entries: ReadonlyMap<string, Entry>): Uint8Array<ArrayBuffer> {
  let length = HEADER_FLOATS;
  for (const entry of entries.values()) {
    length += HEADER_FLOATS + entry.input.length + entry.result.length;
  }
  const out = new Float64Array(length);
  out[0] = VERSION;
  out[1] = entries.size;
  let at = HEADER_FLOATS;
  for (const entry of entries.values()) {
    out[at++] = entry.input.length;
    out[at++] = entry.result.length;
    out.set(entry.input, at);
    at += entry.input.length;
    out.set(entry.result, at);
    at += entry.result.length;
  }
  return new Uint8Array(out.buffer);
}

function decode(bytes: Uint8Array | undefined): Map<string, Entry> {
  const entries = new Map<string, Entry>();
  if (bytes === undefined || bytes.byteLength < HEADER_FLOATS * 8 || bytes.byteLength % 8 !== 0) {
    return entries;
  }
  const copy = bytes.slice();
  const values = new Float64Array(copy.buffer);
  const count = values[1] ?? -1;
  if (values[0] !== VERSION || !Number.isInteger(count) || count < 0) return entries;
  let at = HEADER_FLOATS;
  for (let i = 0; i < count; i++) {
    const inputLength = values[at++] ?? -1;
    const resultLength = values[at++] ?? -1;
    if (
      !Number.isInteger(inputLength) ||
      !Number.isInteger(resultLength) ||
      inputLength < 0 ||
      resultLength < 0 ||
      resultLength % RESULT_FLOATS !== 0 ||
      at + inputLength + resultLength > values.length
    ) {
      return new Map();
    }
    const input = values.subarray(at, at + inputLength);
    at += inputLength;
    const result = values.subarray(at, at + resultLength);
    at += resultLength;
    entries.set(fingerprint(input), { input, result });
  }
  return at === values.length ? entries : new Map();
}

export class KeptModelResults implements IKeptModelResults {
  private readonly entries = new Map<string, Entry>();
  private readonly unwritten = new Map<string, Entry>();
  private bytes = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly prefix: string;

  constructor(
    digest: string,
    stored: ReadonlyArray<Uint8Array<ArrayBuffer>>,
    private readonly write: (key: string, bytes: Uint8Array<ArrayBuffer>) => void,
  ) {
    this.prefix = `model-results/${VERSION}/${digest}/`;
    for (const bytes of stored) {
      for (const [id, entry] of decode(bytes)) this.remember(id, entry);
    }
  }

  resolve(
    raw: Float64Array,
    shapes: KernelShapes,
    compute: (raw: Float64Array) => Float64Array,
  ): Float64Array {
    const normalized = normalize(raw, shapes);
    if (normalized === null) return compute(raw);
    const kept = this.entries.get(normalized.key);
    if (kept !== undefined && same(kept.input, normalized.input)) {
      const result = kept.result.slice();
      for (let at = RESULT_SHAPE; at < result.length; at += RESULT_FLOATS) {
        const shape = normalized.shapes[result[at] ?? -1];
        if (shape === undefined) return compute(raw);
        result[at] = shape;
      }
      this.entries.delete(normalized.key);
      this.entries.set(normalized.key, kept);
      return result;
    }
    const result = compute(raw);
    const stored = result.slice();
    for (let at = RESULT_SHAPE; at < stored.length; at += RESULT_FLOATS) {
      const index = normalized.local.get(stored[at] ?? -1);
      if (index === undefined) return result;
      stored[at] = index;
    }
    const entry = { input: normalized.input, result: stored };
    this.remember(normalized.key, entry);
    if (sizeOf(entry) <= BUDGET_BYTES) {
      this.unwritten.set(normalized.key, entry);
      this.timer ??= setTimeout(() => {
        this.timer = undefined;
        const bytes = encode(this.unwritten);
        this.unwritten.clear();
        this.write(`${this.prefix}${crypto.randomUUID()}`, bytes);
      }, WRITE_DELAY_MS);
    }
    return result;
  }

  private remember(key: string, entry: Entry): void {
    const previous = this.entries.get(key);
    if (previous !== undefined) {
      this.bytes -= sizeOf(previous);
      this.entries.delete(key);
    }
    const size = sizeOf(entry);
    if (size > BUDGET_BYTES) return;
    this.entries.set(key, entry);
    this.bytes += size;
    for (const [id, oldest] of this.entries) {
      if (this.bytes <= BUDGET_BYTES) break;
      this.entries.delete(id);
      this.unwritten.delete(id);
      this.bytes -= sizeOf(oldest);
    }
  }
}
