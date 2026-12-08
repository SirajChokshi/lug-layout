import { crc32 } from "node:zlib";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const BIT_DEPTH = 8;
const COLOR_TYPE_RGBA = 6;
const IHDR_BYTES = 13;
const CHUNK_OVERHEAD_BYTES = 12;

export interface PngImage {
  readonly width: number;
  readonly height: number;
}

export function readPngHeader(bytes: Buffer, label: string): PngImage {
  if (bytes.length < SIGNATURE.length + CHUNK_OVERHEAD_BYTES + IHDR_BYTES) {
    throw new Error(`${label} is too short to be a PNG file`);
  }
  if (!bytes.subarray(0, SIGNATURE.length).equals(SIGNATURE)) {
    throw new Error(`${label} is not a PNG file`);
  }
  const ihdr = SIGNATURE.length;
  if (
    bytes.readUInt32BE(ihdr) !== IHDR_BYTES ||
    bytes.toString("ascii", ihdr + 4, ihdr + 8) !== "IHDR"
  ) {
    throw new Error(`${label} does not start with an IHDR chunk`);
  }
  const crcAt = ihdr + 8 + IHDR_BYTES;
  if (bytes.readUInt32BE(crcAt) !== crc32(bytes.subarray(ihdr + 4, crcAt))) {
    throw new Error(`${label} has a corrupt IHDR chunk`);
  }
  if (bytes[ihdr + 16] !== BIT_DEPTH || bytes[ihdr + 17] !== COLOR_TYPE_RGBA) {
    throw new Error(`${label} is not an 8-bit RGBA PNG`);
  }
  return { width: bytes.readUInt32BE(ihdr + 8), height: bytes.readUInt32BE(ihdr + 12) };
}
