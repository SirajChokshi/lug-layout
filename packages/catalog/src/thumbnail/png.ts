const SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const RGBA_CHANNELS = 4;
const BIT_DEPTH = 8;
const COLOR_TYPE_RGBA = 6;
const FILTER_NONE = 0;
const FILTER_SUB = 1;
const FILTER_UP = 2;
const FILTER_AVERAGE = 3;
const FILTER_PAETH = 4;
const FILTERS = [FILTER_NONE, FILTER_SUB, FILTER_UP, FILTER_AVERAGE, FILTER_PAETH] as const;
const IHDR_BYTES = 13;
const LENGTH_BYTES = 4;
const TYPE_BYTES = 4;
const CRC_BYTES = 4;
const BYTE = 256;
const SIGNED_BYTE_LIMIT = 128;
const CRC_POLYNOMIAL = 0xedb88320;
const CRC_INITIAL = 0xffffffff;
const BITS_PER_BYTE = 8;
const BYTE_MASK = 0xff;

export type Deflate = (bytes: Uint8Array<ArrayBuffer>) => Promise<Uint8Array>;

const CRC_TABLE = crcTable();

function crcTable(): Uint32Array {
  const table = new Uint32Array(BYTE);
  for (let n = 0; n < BYTE; n++) {
    let c = n;
    for (let k = 0; k < BITS_PER_BYTE; k++) c = c & 1 ? CRC_POLYNOMIAL ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
}

function crc32(bytes: Uint8Array): number {
  let c = CRC_INITIAL;
  for (const value of bytes) c = (CRC_TABLE[(c ^ value) & BYTE_MASK] ?? 0) ^ (c >>> BITS_PER_BYTE);
  return (c ^ CRC_INITIAL) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(LENGTH_BYTES + TYPE_BYTES + data.length + CRC_BYTES);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < TYPE_BYTES; i++) out[LENGTH_BYTES + i] = type.charCodeAt(i);
  out.set(data, LENGTH_BYTES + TYPE_BYTES);
  const crcAt = LENGTH_BYTES + TYPE_BYTES + data.length;
  view.setUint32(crcAt, crc32(out.subarray(LENGTH_BYTES, crcAt)));
  return out;
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const toLeft = Math.abs(estimate - left);
  const toUp = Math.abs(estimate - up);
  const toUpLeft = Math.abs(estimate - upLeft);
  if (toLeft <= toUp && toLeft <= toUpLeft) return left;
  return toUp <= toUpLeft ? up : upLeft;
}

function filtered(filter: number, raw: number, left: number, up: number, upLeft: number): number {
  switch (filter) {
    case FILTER_SUB:
      return (raw - left + BYTE) % BYTE;
    case FILTER_UP:
      return (raw - up + BYTE) % BYTE;
    case FILTER_AVERAGE:
      return (raw - Math.floor((left + up) / 2) + BYTE) % BYTE;
    case FILTER_PAETH:
      return (raw - paeth(left, up, upLeft) + BYTE) % BYTE;
    default:
      return raw;
  }
}

function filterRow(
  rgba: Uint8Array,
  width: number,
  y: number,
  filter: number,
  out: Uint8Array,
): void {
  const stride = width * RGBA_CHANNELS;
  const row = y * stride;
  const above = row - stride;
  for (let i = 0; i < stride; i++) {
    const left = i >= RGBA_CHANNELS ? (rgba[row + i - RGBA_CHANNELS] ?? 0) : 0;
    const up = y > 0 ? (rgba[above + i] ?? 0) : 0;
    const upLeft = y > 0 && i >= RGBA_CHANNELS ? (rgba[above + i - RGBA_CHANNELS] ?? 0) : 0;
    out[i] = filtered(filter, rgba[row + i] ?? 0, left, up, upLeft);
  }
}

function rowCost(row: Uint8Array): number {
  let cost = 0;
  for (const value of row) cost += value < SIGNED_BYTE_LIMIT ? value : BYTE - value;
  return cost;
}

function filteredScanlines(
  rgba: Uint8Array,
  width: number,
  height: number,
): Uint8Array<ArrayBuffer> {
  const stride = width * RGBA_CHANNELS;
  const out = new Uint8Array((stride + 1) * height);
  const candidate = new Uint8Array(stride);
  const best = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    let bestFilter: number = FILTER_NONE;
    let bestCost = Number.POSITIVE_INFINITY;
    for (const filter of FILTERS) {
      filterRow(rgba, width, y, filter, candidate);
      const cost = rowCost(candidate);
      if (cost < bestCost) {
        bestCost = cost;
        bestFilter = filter;
        best.set(candidate);
      }
    }
    out[y * (stride + 1)] = bestFilter;
    out.set(best, y * (stride + 1) + 1);
  }
  return out;
}

function concatenated(parts: ReadonlyArray<Uint8Array>): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export async function encodePng(
  width: number,
  height: number,
  rgba: Uint8Array,
  deflate: Deflate,
): Promise<Uint8Array> {
  if (rgba.length !== width * height * RGBA_CHANNELS) {
    throw new Error(
      `a ${width}×${height} RGBA image needs ${width * height * RGBA_CHANNELS} bytes`,
    );
  }
  const header = new Uint8Array(IHDR_BYTES);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(LENGTH_BYTES, height);
  header[2 * LENGTH_BYTES] = BIT_DEPTH;
  header[2 * LENGTH_BYTES + 1] = COLOR_TYPE_RGBA;
  const data = await deflate(filteredScanlines(rgba, width, height));
  return concatenated([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", data),
    chunk("IEND", new Uint8Array(0)),
  ]);
}
