import type { Decoded } from "../decode/index.ts";

const CATALOG_PACK_MAGIC = "BRRPACK1";
const U16_BYTES = 2;
const U32_BYTES = 4;
const U16_LIMIT = 2 ** 16;
const U32_LIMIT = 2 ** 32;
const ASCII_LIMIT = 0x80;

export type CatalogPackFiles = ReadonlyMap<string, Uint8Array<ArrayBuffer>>;

function asciiBytes(text: string): Uint8Array {
  const bytes = Uint8Array.from(text, (character) => character.charCodeAt(0));
  if (bytes.length !== text.length || bytes.some((byte) => byte >= ASCII_LIMIT)) {
    throw new Error(`a catalog pack name must be ASCII, not "${text}"`);
  }
  return bytes;
}

const MAGIC = asciiBytes(CATALOG_PACK_MAGIC);

export function encodeCatalogPack(
  files: ReadonlyArray<readonly [string, Uint8Array]>,
): Uint8Array<ArrayBuffer> {
  if (new Set(files.map(([name]) => name)).size !== files.length) {
    throw new Error("a catalog pack can't hold two files of one name");
  }
  const names = files.map(([name]) => asciiBytes(name));
  const tableBytes = names.reduce((sum, name) => sum + U16_BYTES + name.length + U32_BYTES, 0);
  const headerBytes = MAGIC.length + U32_BYTES + tableBytes;
  const pack = new Uint8Array(files.reduce((sum, [, bytes]) => sum + bytes.length, headerBytes));
  const view = new DataView(pack.buffer);
  pack.set(MAGIC, 0);
  view.setUint32(MAGIC.length, files.length, true);
  let at = MAGIC.length + U32_BYTES;
  let body = headerBytes;
  files.forEach(([file, bytes], index) => {
    const name = names[index] ?? new Uint8Array();
    if (name.length === 0 || name.length >= U16_LIMIT) throw new Error(`can't pack "${file}"`);
    if (bytes.length >= U32_LIMIT) throw new Error(`${file} is too large to pack`);
    view.setUint16(at, name.length, true);
    pack.set(name, at + U16_BYTES);
    view.setUint32(at + U16_BYTES + name.length, bytes.length, true);
    at += U16_BYTES + name.length + U32_BYTES;
    pack.set(bytes, body);
    body += bytes.length;
  });
  return pack;
}

class CatalogPackFormatError extends Error {}

export function decodeCatalogPack(pack: Uint8Array<ArrayBuffer>): Decoded<CatalogPackFiles> {
  const view = new DataView(pack.buffer, pack.byteOffset, pack.byteLength);
  let at = 0;
  const skip = (count: number): number => {
    if (count > pack.length - at) throw new CatalogPackFormatError("the catalog pack ends early");
    at += count;
    return at - count;
  };
  const take = (count: number): Uint8Array<ArrayBuffer> => pack.subarray(skip(count), at);
  const u16 = (): number => view.getUint16(skip(U16_BYTES), true);
  const u32 = (): number => view.getUint32(skip(U32_BYTES), true);
  try {
    if (!take(MAGIC.length).every((byte, index) => byte === MAGIC[index])) {
      throw new CatalogPackFormatError(`the catalog pack doesn't start with ${CATALOG_PACK_MAGIC}`);
    }
    const entries: Array<readonly [string, number]> = [];
    for (let count = u32(); entries.length < count;) {
      const name = take(u16());
      if (name.length === 0 || name.some((byte) => byte >= ASCII_LIMIT)) {
        throw new CatalogPackFormatError("a catalog pack name must be ASCII and not empty");
      }
      entries.push([String.fromCharCode(...name), u32()]);
    }
    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    for (const [name, length] of entries) {
      if (files.has(name)) throw new CatalogPackFormatError(`the catalog pack holds ${name} twice`);
      files.set(name, take(length));
    }
    if (at !== pack.length) {
      throw new CatalogPackFormatError(
        `the catalog pack has ${pack.length - at} bytes after its last file`,
      );
    }
    return { ok: true, value: files };
  } catch (error) {
    if (!(error instanceof CatalogPackFormatError)) throw error;
    return { ok: false, issues: [{ path: "$", message: error.message }] };
  }
}
